import json
import math
import re
import subprocess
import tempfile
from pathlib import Path
from typing import Any, Dict, List, Optional

from PIL import Image, ImageOps

from config import FILTER_PRESETS, FONTS

WIDTH = 720
HEIGHT = 1280
FPS = 30


def run_cmd(cmd: List[str], timeout: int = 180) -> subprocess.CompletedProcess:
    proc = subprocess.run(
        cmd,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
        timeout=timeout,
    )
    if proc.returncode != 0:
        raise RuntimeError(
            f"Command failed ({proc.returncode}): {' '.join(cmd[:8])}\n{proc.stderr[-1200:]}"
        )
    return proc


def probe_media(path: Path) -> Dict[str, Any]:
    ext = path.suffix.lower()
    if ext in {".jpg", ".jpeg", ".png", ".webp", ".bmp", ".gif"}:
        with Image.open(path) as img:
            img = ImageOps.exif_transpose(img)
            w, h = img.size
        return {
            "media_type": "image",
            "width": w,
            "height": h,
            "duration": 0.0,
            "has_audio": False,
        }

    cmd = [
        "ffprobe",
        "-v",
        "quiet",
        "-print_format",
        "json",
        "-show_format",
        "-show_streams",
        str(path),
    ]
    proc = run_cmd(cmd, timeout=30)
    info = json.loads(proc.stdout)
    streams = info.get("streams", [])
    fmt = info.get("format", {})
    v_stream = next((s for s in streams if s.get("codec_type") == "video"), None)
    a_stream = next((s for s in streams if s.get("codec_type") == "audio"), None)
    duration = float(fmt.get("duration") or (v_stream.get("duration") if v_stream else 0) or 0)
    width = int(v_stream.get("width", 720)) if v_stream else 0
    height = int(v_stream.get("height", 1280)) if v_stream else 0
    media_type = "video" if v_stream else "audio"
    return {
        "media_type": media_type,
        "width": width,
        "height": height,
        "duration": round(duration, 2),
        "has_audio": a_stream is not None,
    }


def generate_thumbnail(src_path: Path, thumb_path: Path, media_type: str) -> None:
    thumb_path.parent.mkdir(parents=True, exist_ok=True)
    if media_type == "image":
        with Image.open(src_path) as img:
            img = ImageOps.exif_transpose(img).convert("RGB")
            img.thumbnail((360, 640))
            img.save(thumb_path, "JPEG", quality=86)
        return

    cmd = [
        "ffmpeg",
        "-y",
        "-ss",
        "0.2",
        "-i",
        str(src_path),
        "-vframes",
        "1",
        "-vf",
        "scale=360:-2",
        str(thumb_path),
    ]
    try:
        run_cmd(cmd, timeout=30)
    except Exception:
        cmd[3] = "0"
        run_cmd(cmd, timeout=30)


def analyze_visual_tags(thumb_path: Path, meta: Dict[str, Any]) -> List[str]:
    """Analyze thumbnail brightness, color mood, orientation, and clip length for Camera Roll search."""
    tags: List[str] = []
    mtype = meta.get("media_type", "image")
    tags.append("video" if mtype == "video" else "photo")

    w = int(meta.get("width") or 720)
    h = int(meta.get("height") or 1280)
    if h > w * 1.1:
        tags.append("vertical")
    elif w > h * 1.1:
        tags.append("horizontal")
    else:
        tags.append("square")

    if mtype == "video":
        dur = float(meta.get("duration") or 0)
        if dur <= 3.5:
            tags.append("short-clip")
        elif dur >= 10:
            tags.append("long-clip")

    try:
        with Image.open(thumb_path) as img:
            small = img.convert("RGB").resize((48, 48))
            pixels = list(small.getdata())
            n = max(1, len(pixels))
            avg_r = sum(p[0] for p in pixels) / n
            avg_g = sum(p[1] for p in pixels) / n
            avg_b = sum(p[2] for p in pixels) / n
            luma = 0.299 * avg_r + 0.587 * avg_g + 0.114 * avg_b

            if luma < 85:
                tags.append("dark")
            elif luma > 175:
                tags.append("bright")

            if avg_r > avg_b + 24:
                tags.append("warm")
            elif avg_b > avg_r + 24:
                tags.append("cool")

            sat = sum(max(p) - min(p) for p in pixels) / n
            if sat > 65:
                tags.append("vibrant")
            elif sat < 28:
                tags.append("minimal")
    except Exception:
        pass

    return list(dict.fromkeys(tags))


def detect_scene_cuts(video_path: Path, max_slots: int = 48) -> List[Dict[str, Any]]:
    meta = probe_media(video_path)
    total_dur = round(min(90.0, max(0.12, float(meta.get("duration") or 8.0))), 3)

    cmd = [
        "ffmpeg",
        "-i",
        str(video_path),
        "-filter:v",
        "select='gt(scene,0.22)',showinfo",
        "-f",
        "null",
        "-",
    ]
    proc = subprocess.run(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, timeout=60)
    raw_cuts = [0.0]
    for match in re.finditer(r"pts_time:([0-9]+\.[0-9]+|[0-9]+)", proc.stderr):
        t = round(float(match.group(1)), 3)
        if t - raw_cuts[-1] >= 0.12 and t < total_dur - 0.08:
            raw_cuts.append(t)
    raw_cuts.append(total_dur)

    num_raw = len(raw_cuts) - 1
    avg_raw = total_dur / max(1, num_raw)
    is_flash_montage = num_raw >= 8 and avg_raw <= 0.45

    if is_flash_montage:
        pts_times = raw_cuts[:max_slots] + [total_dur] if num_raw > max_slots else raw_cuts
        slots: List[Dict[str, Any]] = []
        for i in range(len(pts_times) - 1):
            dur = round(pts_times[i + 1] - pts_times[i], 3)
            slots.append(
                {
                    "id": f"slot_{i+1}",
                    "role": "hook" if i == 0 else ("cta" if i == len(pts_times) - 2 else "flash"),
                    "label": f"Flash {i + 1}",
                    "duration": dur,
                    "source_start": pts_times[i],
                    "preferred_type": "image",
                    "motion": "static",
                    "fit": "contain",
                    "trim_start": 0.0,
                }
            )
        return slots

    # Standard creator template pacing (filter out micro-glitches < 0.65s)
    pts_times = [0.0]
    for t in raw_cuts[1:-1]:
        if t - pts_times[-1] >= 0.65 and t < total_dur - 0.45:
            pts_times.append(round(t, 3))
    pts_times.append(total_dur)

    if len(pts_times) < 3:
        target_cuts = max(1, min(6, int(round(total_dur / 1.8))))
        step = total_dur / target_cuts
        pts_times = [round(i * step, 3) for i in range(target_cuts)] + [total_dur]

    std_cap = min(max_slots, 30)
    if len(pts_times) - 1 > std_cap:
        pts_times = pts_times[:std_cap] + [total_dur]

    roles = ["hook", "setup", "b-roll", "reveal", "proof", "cta"]
    motions = ["zoom-in", "pan-left", "zoom-out", "pan-right", "zoom-in", "static"]
    slots = []
    for i in range(len(pts_times) - 1):
        dur = round(pts_times[i + 1] - pts_times[i], 3)
        role = roles[i] if i < len(roles) else "b-roll"
        if i == len(pts_times) - 2 and len(pts_times) > 2:
            role = "cta"
        slots.append(
            {
                "id": f"slot_{i+1}",
                "role": role,
                "label": role.replace("-", " ").title(),
                "duration": dur,
                "source_start": pts_times[i],
                "preferred_type": "video" if i % 2 == 0 else "any",
                "motion": motions[i % len(motions)],
                "fit": "cover",
                "trim_start": 0.0,
            }
        )
    return slots


def extract_audio_from_video(video_path: Path, out_mp3: Path) -> bool:
    meta = probe_media(video_path)
    if not meta.get("has_audio"):
        return False
    cmd = [
        "ffmpeg",
        "-y",
        "-i",
        str(video_path),
        "-vn",
        "-acodec",
        "libmp3lame",
        "-q:a",
        "4",
        str(out_mp3),
    ]
    run_cmd(cmd, timeout=60)
    return out_mp3.exists()


def _escape_drawtext(text: str) -> str:
    # Escape characters special to FFmpeg drawtext filter
    text = text.replace("\\", "\\\\")
    text = text.replace(":", "\\:")
    text = text.replace("'", "'\\\\\\''")
    text = text.replace("%", "\\%")
    return text


def _hex_to_ffmpeg_color(hex_color: str, alpha: float = 1.0) -> str:
    c = (hex_color or "#FFFFFF").strip().lstrip("#")
    if len(c) == 3:
        c = "".join(ch * 2 for ch in c)
    if len(c) != 6:
        c = "FFFFFF"
    if alpha < 1.0:
        return f"0x{c}@{alpha:.2f}"
    return f"0x{c}"


def _wrap_text(text: str, max_chars: int = 24) -> List[str]:
    paragraphs = [p.strip() for p in text.replace("\r\n", "\n").split("\n") if p.strip()]
    if not paragraphs:
        return []
    lines: List[str] = []
    for para in paragraphs:
        words = para.split()
        if not words:
            continue
        cur = words[0]
        for w in words[1:]:
            if len(cur) + 1 + len(w) <= max_chars:
                cur += " " + w
            else:
                lines.append(cur)
                cur = w
        lines.append(cur)
    return lines[:5]


def _render_slot_segment(
    src_path: Path,
    media_type: str,
    duration: float,
    trim_start: float,
    motion: str,
    out_path: Path,
    fit: str = "cover",
) -> None:
    duration = max(0.12, min(90.0, float(duration)))
    trim_start = max(0.0, float(trim_start or 0.0))
    frames = max(2, int(round(duration * FPS)))

    if fit == "contain":
        frame_vf = (
            f"scale={WIDTH}:{HEIGHT}:force_original_aspect_ratio=decrease,"
            f"pad={WIDTH}:{HEIGHT}:(ow-iw)/2:(oh-ih)/2:black,setsar=1"
        )
    else:
        frame_vf = (
            f"scale={WIDTH}:{HEIGHT}:force_original_aspect_ratio=increase,"
            f"crop={WIDTH}:{HEIGHT},setsar=1"
        )

    if media_type == "image":
        # Fast path for flash-cut montages or static framing (10x faster, zero jitter)
        if motion == "static" or duration <= 0.45 or fit == "contain":
            vf = f"{frame_vf},fps={FPS},format=yuv420p"
        else:
            if motion == "zoom-in":
                zp = f"zoompan=z='min(1.0+0.14*on/{frames},1.16)':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d={frames}:s={WIDTH}x{HEIGHT}:fps={FPS}"
            elif motion == "zoom-out":
                zp = f"zoompan=z='max(1.16-0.14*on/{frames},1.0)':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d={frames}:s={WIDTH}x{HEIGHT}:fps={FPS}"
            elif motion == "pan-left":
                zp = f"zoompan=z='1.12':x='(iw-iw/zoom)*(1-on/{frames})':y='ih/2-(ih/zoom/2)':d={frames}:s={WIDTH}x{HEIGHT}:fps={FPS}"
            elif motion == "pan-right":
                zp = f"zoompan=z='1.12':x='(iw-iw/zoom)*(on/{frames})':y='ih/2-(ih/zoom/2)':d={frames}:s={WIDTH}x{HEIGHT}:fps={FPS}"
            else:
                zp = f"zoompan=z='1.0':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d={frames}:s={WIDTH}x{HEIGHT}:fps={FPS}"
            vf = f"{frame_vf},{zp},format=yuv420p"

        cmd = [
            "ffmpeg",
            "-y",
            "-loop",
            "1",
            "-i",
            str(src_path),
            "-vf",
            vf,
            "-t",
            f"{duration:.3f}",
            "-r",
            str(FPS),
            "-c:v",
            "libx264",
            "-preset",
            "veryfast",
            "-crf",
            "22",
            "-an",
            str(out_path),
        ]
        run_cmd(cmd, timeout=90)
    else:
        vf = f"{frame_vf},fps={FPS},format=yuv420p"
        cmd = [
            "ffmpeg",
            "-y",
            "-stream_loop",
            "-1",
            "-ss",
            f"{trim_start:.3f}",
            "-i",
            str(src_path),
            "-t",
            f"{duration:.3f}",
            "-vf",
            vf,
            "-r",
            str(FPS),
            "-c:v",
            "libx264",
            "-preset",
            "veryfast",
            "-crf",
            "22",
            "-an",
            str(out_path),
        ]
        run_cmd(cmd, timeout=240)


def render_project_to_mp4(
    slots: List[Dict[str, Any]],
    text_overlays: List[Dict[str, Any]],
    filter_preset: str,
    media_lookup: Dict[str, Dict[str, Any]],
    audio_path: Optional[Path],
    audio_volume: float,
    output_path: Path,
) -> Dict[str, Any]:
    if not slots:
        raise ValueError("Project has no timeline slots to render.")

    output_path.parent.mkdir(parents=True, exist_ok=True)
    total_duration = sum(max(0.12, float(s.get("duration", 2.0))) for s in slots)

    with tempfile.TemporaryDirectory(prefix="trendcut_render_") as tmpdir:
        tmp = Path(tmpdir)
        seg_files: List[Path] = []
        for idx, slot in enumerate(slots):
            media_id = slot.get("media_id")
            media = media_lookup.get(media_id) if media_id else None
            if not media:
                raise ValueError(f"Missing media asset for slot {idx + 1}")
            src_path = Path(media["file_path"])
            if not src_path.exists():
                raise ValueError(f"Media file not found on disk: {src_path}")
            seg_path = tmp / f"seg_{idx:03d}.mp4"
            _render_slot_segment(
                src_path=src_path,
                media_type=media["media_type"],
                duration=float(slot.get("duration", 2.0)),
                trim_start=float(slot.get("trim_start", 0.0)),
                motion=slot.get("motion", "zoom-in"),
                out_path=seg_path,
                fit=slot.get("fit", "cover"),
            )
            seg_files.append(seg_path)

        concat_list = tmp / "concat.txt"
        concat_list.write_text(
            "\n".join(f"file '{p.as_posix()}'" for p in seg_files) + "\n",
            encoding="utf-8",
        )
        raw_concat = tmp / "concat.mp4"
        run_cmd(
            [
                "ffmpeg",
                "-y",
                "-f",
                "concat",
                "-safe",
                "0",
                "-i",
                str(concat_list),
                "-c",
                "copy",
                str(raw_concat),
            ],
            timeout=90,
        )

        # Build video filter chain: color filter + drawtext overlays
        v_filters: List[str] = []
        preset_cfg = FILTER_PRESETS.get(filter_preset or "none", FILTER_PRESETS["none"])
        if preset_cfg["ffmpeg"]:
            v_filters.append(preset_cfg["ffmpeg"])

        for ov in text_overlays or []:
            raw_text = (ov.get("text") or "").strip()
            if not raw_text:
                continue
            font_id = ov.get("font_id", "clean-sans-bold")
            font_info = FONTS.get(font_id, FONTS["clean-sans-bold"])
            font_path = font_info["path"]
            font_size = int(ov.get("font_size", 46))
            color = _hex_to_ffmpeg_color(ov.get("color", "#FFFFFF"))
            bg_color = ov.get("bg_color", "")
            start = max(0.0, float(ov.get("start", 0.0)))
            end = max(start + 0.1, float(ov.get("end", total_duration)))
            y_pct = max(8.0, min(92.0, float(ov.get("y_pct", 50.0))))

            # Wrap lines so text stays safely inside 720px vertical frame
            approx_chars = max(12, int(600 / max(14, font_size * 0.58)))
            lines = _wrap_text(raw_text, max_chars=approx_chars)
            line_height = int(font_size * 1.32)
            base_y = int((y_pct / 100.0) * HEIGHT - ((len(lines) - 1) * line_height) / 2)

            for li, line in enumerate(lines):
                escaped = _escape_drawtext(line)
                y_pos = max(40, min(HEIGHT - 80, base_y + li * line_height))
                dt = (
                    f"drawtext=fontfile='{font_path}':text='{escaped}':"
                    f"fontsize={font_size}:fontcolor={color}:"
                    f"x=(w-text_w)/2:y={y_pos}:"
                    f"shadowcolor=0x000000@0.65:shadowx=2:shadowy=3:"
                    f"enable='between(t,{start:.2f},{end:.2f})'"
                )
                if bg_color and bg_color.lower() != "none":
                    box_col = _hex_to_ffmpeg_color(bg_color, alpha=0.78)
                    dt += f":box=1:boxcolor={box_col}:boxborderw=14"
                v_filters.append(dt)

        cmd = ["ffmpeg", "-y", "-i", str(raw_concat)]
        if audio_path and audio_path.exists():
            cmd.extend(["-stream_loop", "-1", "-i", str(audio_path)])

        if v_filters:
            cmd.extend(["-vf", ",".join(v_filters)])

        cmd.extend(
            [
                "-t",
                f"{total_duration:.3f}",
                "-c:v",
                "libx264",
                "-preset",
                "veryfast",
                "-crf",
                "21",
                "-pix_fmt",
                "yuv420p",
                "-movflags",
                "+faststart",
            ]
        )

        if audio_path and audio_path.exists():
            vol = max(0.0, min(1.5, float(audio_volume if audio_volume is not None else 0.85)))
            fade_start = max(0.0, total_duration - 0.6)
            cmd.extend(
                [
                    "-map",
                    "0:v:0",
                    "-map",
                    "1:a:0",
                    "-af",
                    f"volume={vol:.2f},afade=t=out:st={fade_start:.2f}:d=0.6",
                    "-c:a",
                    "aac",
                    "-b:a",
                    "128k",
                    "-shortest",
                ]
            )
        else:
            cmd.append("-an")

        cmd.append(str(output_path))
        run_cmd(cmd, timeout=180)

    size_bytes = output_path.stat().st_size if output_path.exists() else 0
    return {
        "duration": round(total_duration, 2),
        "size_bytes": size_bytes,
        "width": WIDTH,
        "height": HEIGHT,
    }
