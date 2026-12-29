import json
import math
import re
import subprocess
import tempfile
from fractions import Fraction
from functools import lru_cache
from pathlib import Path
from typing import Any, Dict, List, Optional

import numpy as np
from PIL import Image, ImageColor, ImageDraw, ImageFilter, ImageFont, ImageOps, ImageStat

from config import FILTER_PRESETS, FONTS

try:
    import cv2
except ImportError:
    cv2 = None

WIDTH = 1080
HEIGHT = 1920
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


def _parse_frame_rate(value: Any) -> float:
    try:
        rate = float(Fraction(str(value)))
        return rate if math.isfinite(rate) and rate > 0 else 30.0
    except (ValueError, ZeroDivisionError, TypeError):
        return 30.0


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
            "fps": 30.0,
            "audio_codec": None,
            "video_codec": None,
            "audio_duration": 0.0,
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
    duration = float(
        ((v_stream or {}).get("duration") or fmt.get("duration") or 0)
    )
    width = int(v_stream.get("width", 720)) if v_stream else 0
    height = int(v_stream.get("height", 1280)) if v_stream else 0
    media_type = "video" if v_stream else "audio"
    try:
        audio_duration = float(
            ((a_stream or {}).get("duration") or fmt.get("duration") or 0)
        )
    except (ValueError, TypeError):
        audio_duration = 0.0
    fps = _parse_frame_rate(
        (v_stream or {}).get("avg_frame_rate") or (v_stream or {}).get("r_frame_rate")
    )
    return {
        "media_type": media_type,
        "width": width,
        "height": height,
        "duration": round(duration, 6),
        "has_audio": a_stream is not None,
        "fps": fps,
        "audio_codec": a_stream.get("codec_name") if a_stream else None,
        "video_codec": v_stream.get("codec_name") if v_stream else None,
        "audio_duration": audio_duration,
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


@lru_cache(maxsize=512)
def _image_focus_cached(path_str: str, mtime_ns: int) -> tuple[float, float]:
    if cv2 is None:
        return 0.5, 0.42
    try:
        with Image.open(path_str) as image:
            image = ImageOps.exif_transpose(image).convert("RGB")
            image.thumbnail((800, 800), Image.Resampling.LANCZOS)
            gray = cv2.cvtColor(np.asarray(image), cv2.COLOR_RGB2GRAY)
        cascade = cv2.CascadeClassifier(
            str(Path(cv2.data.haarcascades) / "haarcascade_frontalface_default.xml")
        )
        if cascade.empty():
            return 0.5, 0.42
        faces = cascade.detectMultiScale(gray, scaleFactor=1.1, minNeighbors=5)
        if len(faces) == 0:
            return 0.5, 0.42
        x1 = min(int(face[0]) for face in faces)
        y1 = min(int(face[1]) for face in faces)
        x2 = max(int(face[0] + face[2]) for face in faces)
        y2 = max(int(face[1] + face[3]) for face in faces)
        return (x1 + x2) / (2 * gray.shape[1]), (y1 + y2) / (2 * gray.shape[0])
    except Exception:
        return 0.5, 0.42


def image_focus(path: Path) -> tuple[float, float]:
    try:
        stat = path.stat()
    except OSError:
        return 0.5, 0.42
    return _image_focus_cached(str(path.resolve()), stat.st_mtime_ns)


def image_quality(path: Path) -> Dict[str, Any]:
    try:
        with Image.open(path) as image:
            image = ImageOps.exif_transpose(image).convert("RGB")
            short_side = min(image.size)
            gray_image = image.convert("L")
            target_short = 720
            scale = target_short / max(1, short_side)
            resized = gray_image.resize(
                (
                    max(1, int(round(gray_image.width * scale))),
                    max(1, int(round(gray_image.height * scale))),
                ),
                Image.Resampling.LANCZOS,
            )
            if cv2 is not None:
                sharpness = float(
                    cv2.Laplacian(np.asarray(resized), cv2.CV_64F).var()
                )
            else:
                sharpness = float(
                    ImageStat.Stat(resized.filter(ImageFilter.FIND_EDGES)).var[0]
                )
        return {"sharpness": sharpness, "short_side": int(short_side)}
    except Exception:
        return {"sharpness": 0.0, "short_side": 0}


def is_rapid_cut(slots: List[Dict[str, Any]]) -> bool:
    return bool(slots) and len(slots) >= 8 and (
        sum(float(slot.get("duration", 0.0)) for slot in slots) / len(slots) <= 0.45
    )


def detect_beat_drop(media_path: Path) -> Optional[float]:
    try:
        meta = probe_media(media_path)
        duration = float(meta.get("duration") or 0.0)
        if duration < 1.0 or not meta.get("has_audio"):
            return None
        proc = subprocess.run(
            [
                "ffmpeg",
                "-v",
                "error",
                "-i",
                str(media_path),
                "-vn",
                "-ac",
                "1",
                "-ar",
                "22050",
                "-f",
                "f32le",
                "pipe:1",
            ],
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            timeout=60,
        )
        if proc.returncode != 0:
            return None
        samples = np.frombuffer(proc.stdout, dtype=np.float32)
        hop = 1024
        if samples.size < hop:
            return None
        usable = samples[: samples.size // hop * hop].reshape(-1, hop)
        rms = np.sqrt(np.mean(np.square(usable, dtype=np.float64), axis=1))
        if rms.size < 4:
            return None
        log_rms = np.log(rms + 1e-6)
        smoothed_log = np.convolve(log_rms, np.ones(3) / 3.0, mode="same")
        smoothed_rms = np.exp(smoothed_log)
        hop_rate = 22050 / hop
        first = max(0, int(round(0.5 * hop_rate)))
        last = min(len(smoothed_rms), int(round((duration - 0.5) * hop_rate)))
        lookback = max(1, int(round(1.0 * hop_rate)))
        lookahead = max(1, int(round(0.5 * hop_rate)))
        best_ratio = 0.0
        best_time: Optional[float] = None
        for index in range(first, last):
            before = smoothed_rms[max(0, index - lookback) : index]
            after = smoothed_rms[index : min(len(smoothed_rms), index + lookahead)]
            if before.size == 0 or after.size == 0:
                continue
            ratio = float(np.mean(after) / (np.mean(before) + 1e-6))
            if ratio > best_ratio:
                best_ratio = ratio
                best_time = index / hop_rate
        return best_time if best_ratio >= 1.6 else None
    except Exception:
        return None


def mark_beat_drop(slots: List[Dict[str, Any]], media_path: Path) -> List[Dict[str, Any]]:
    for slot in slots:
        slot["beat_drop"] = False
    drop_time = detect_beat_drop(media_path)
    if drop_time is None or not slots:
        return slots
    nearest = min(
        range(len(slots)),
        key=lambda idx: abs(float(slots[idx].get("source_start", 0.0)) - drop_time),
    )
    if abs(float(slots[nearest].get("source_start", 0.0)) - drop_time) <= 0.25:
        slots[nearest]["beat_drop"] = True
        slots[nearest]["role"] = "hero"
    return slots


def detect_scene_cuts(video_path: Path, max_slots: int = 48) -> List[Dict[str, Any]]:
    meta = probe_media(video_path)
    source_fps = float(meta.get("fps") or 30.0)
    total_frames = max(1, round(min(90.0, max(0.12, float(meta.get("duration") or 8.0))) * source_fps))
    total_dur = total_frames / source_fps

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
        t = round(float(match.group(1)) * source_fps) / source_fps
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
            dur = round(pts_times[i + 1] - pts_times[i], 6)
            slots.append(
                {
                    "id": f"slot_{i+1}",
                    "role": "hook" if i == 0 else ("cta" if i == len(pts_times) - 2 else "flash"),
                    "label": f"Flash {i + 1}",
                    "duration": dur,
                    "source_start": round(pts_times[i], 6),
                    "preferred_type": "image",
                    "motion": "static",
                    "fit": "cover",
                    "trim_start": 0.0,
                }
            )
        return mark_beat_drop(slots, video_path)

    # Standard creator template pacing (filter out micro-glitches < 0.65s)
    pts_times = [0.0]
    for t in raw_cuts[1:-1]:
        if t - pts_times[-1] >= 0.65 and t < total_dur - 0.45:
            snapped_t = round(t * source_fps) / source_fps
            if snapped_t - pts_times[-1] >= 0.65 and snapped_t < total_dur - 0.45:
                pts_times.append(snapped_t)
    pts_times.append(total_dur)

    if len(pts_times) < 3:
        target_cuts = max(1, min(6, int(round(total_dur / 1.8))))
        step = total_dur / target_cuts
        pts_times = [round(i * step * source_fps) / source_fps for i in range(target_cuts)] + [total_dur]

    std_cap = min(max_slots, 30)
    if len(pts_times) - 1 > std_cap:
        pts_times = pts_times[:std_cap] + [total_dur]

    roles = ["hook", "setup", "b-roll", "reveal", "proof", "cta"]
    motions = ["zoom-in", "pan-left", "zoom-out", "pan-right", "zoom-in", "static"]
    slots = []
    for i in range(len(pts_times) - 1):
        dur = round(pts_times[i + 1] - pts_times[i], 6)
        role = roles[i] if i < len(roles) else "b-roll"
        if i == len(pts_times) - 2 and len(pts_times) > 2:
            role = "cta"
        slots.append(
            {
                "id": f"slot_{i+1}",
                "role": role,
                "label": role.replace("-", " ").title(),
                "duration": dur,
                "source_start": round(pts_times[i], 6),
                "preferred_type": "video" if i % 2 == 0 else "any",
                "motion": motions[i % len(motions)],
                "fit": "cover",
                "trim_start": 0.0,
            }
        )
    return slots


def extract_audio_from_video(video_path: Path, out_m4a: Path) -> bool:
    meta = probe_media(video_path)
    if not meta.get("has_audio"):
        return False
    cmd = ["ffmpeg", "-y", "-i", str(video_path), "-vn"]
    if meta.get("audio_codec") == "aac":
        cmd.extend(["-c:a", "copy"])
    else:
        cmd.extend(["-c:a", "aac", "-b:a", "192k"])
    cmd.append(str(out_m4a))
    run_cmd(cmd, timeout=60)
    return out_m4a.exists()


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


def _cover_scaled_dimensions(
    width: int, height: int, out_width: int, out_height: int
) -> tuple[int, int]:
    factor = max(out_width / max(1, width), out_height / max(1, height))
    scaled_width = max(out_width, int(math.ceil(width * factor / 2) * 2))
    scaled_height = max(out_height, int(math.ceil(height * factor / 2) * 2))
    return scaled_width, scaled_height


def _cover_crop(
    width: int,
    height: int,
    focus: tuple[float, float],
    out_width: int,
    out_height: int,
) -> tuple[int, int, int, int]:
    scaled_width, scaled_height = _cover_scaled_dimensions(
        width, height, out_width, out_height
    )
    fx, fy = focus
    x = max(0, min(scaled_width - out_width, round(fx * scaled_width - out_width / 2)))
    y = max(0, min(scaled_height - out_height, round(fy * scaled_height - 0.40 * out_height)))
    return scaled_width, scaled_height, int(x), int(y)


def render_image_preview(
    src_path: Path,
    out_path: Path,
    fit: str = "cover",
    size: tuple[int, int] = (180, 320),
) -> None:
    out_width, out_height = size
    with Image.open(src_path) as image:
        image = ImageOps.exif_transpose(image).convert("RGB")
        if fit == "contain":
            image.thumbnail((out_width, out_height), Image.Resampling.LANCZOS)
            canvas = Image.new("RGB", size, "black")
            canvas.paste(image, ((out_width - image.width) // 2, (out_height - image.height) // 2))
        else:
            focus = image_focus(src_path)
            scaled_width, scaled_height, x, y = _cover_crop(
                image.width, image.height, focus, out_width, out_height
            )
            resized = image.resize(
                (scaled_width, scaled_height), Image.Resampling.LANCZOS
            )
            canvas = resized.crop((x, y, x + out_width, y + out_height))
    out_path.parent.mkdir(parents=True, exist_ok=True)
    canvas.save(out_path, "JPEG", quality=90)


def extract_video_frame(
    video_path: Path, at_time: float, out_path: Path, fit: str = "cover"
) -> None:
    frame_filter = (
        "scale=180:320:force_original_aspect_ratio=decrease,"
        "pad=180:320:(ow-iw)/2:(oh-ih)/2:black,setsar=1"
        if fit == "contain"
        else "scale=180:320:force_original_aspect_ratio=increase,crop=180:320,setsar=1"
    )
    run_cmd(
        [
            "ffmpeg",
            "-y",
            "-i",
            str(video_path),
            "-ss",
            f"{max(0.0, float(at_time)):.3f}",
            "-frames:v",
            "1",
            "-vf",
            frame_filter,
            "-q:v",
            "2",
            str(out_path),
        ],
        timeout=60,
    )


def make_contact_sheet(
    frames: List[Path], out: Path, labels: List[str], cols: int = 8
) -> Path:
    tile_width, tile_height, gap, label_height = 180, 320, 8, 20
    cols = max(1, int(cols))
    rows = max(1, math.ceil(len(frames) / cols))
    sheet = Image.new(
        "RGB",
        (cols * tile_width + (cols + 1) * gap, rows * (tile_height + label_height) + (rows + 1) * gap),
        "#101014",
    )
    draw = ImageDraw.Draw(sheet)
    font = ImageFont.load_default()
    for idx, frame_path in enumerate(frames):
        with Image.open(frame_path) as image:
            tile = ImageOps.fit(
                ImageOps.exif_transpose(image).convert("RGB"),
                (tile_width, tile_height),
                method=Image.Resampling.LANCZOS,
            )
        x = gap + (idx % cols) * (tile_width + gap)
        y = gap + (idx // cols) * (tile_height + label_height + gap)
        sheet.paste(tile, (x, y))
        label = labels[idx] if idx < len(labels) else f"Scene {idx + 1}"
        draw.text((x + 4, y + 4), label[:42], font=font, fill="white", stroke_width=1, stroke_fill="#111111")
    out.parent.mkdir(parents=True, exist_ok=True)
    sheet.save(out, "JPEG", quality=90, optimize=True)
    return out


def probe_render_output(path: Path) -> Dict[str, Any]:
    proc = run_cmd(
        [
            "ffprobe",
            "-v",
            "quiet",
            "-print_format",
            "json",
            "-show_format",
            "-show_streams",
            str(path),
        ],
        timeout=30,
    )
    info = json.loads(proc.stdout)
    streams = info.get("streams", [])
    video = next((s for s in streams if s.get("codec_type") == "video"), {})
    audio = next((s for s in streams if s.get("codec_type") == "audio"), {})
    format_info = info.get("format", {})
    video_duration = float(video.get("duration") or format_info.get("duration") or 0)
    try:
        audio_duration = float(audio.get("duration") or 0)
    except (TypeError, ValueError):
        audio_duration = 0.0
    fps = _parse_frame_rate(video.get("avg_frame_rate") or video.get("r_frame_rate"))
    try:
        frame_count = int(video.get("nb_frames") or round(video_duration * fps))
    except (ValueError, TypeError):
        frame_count = round(video_duration * fps)
    return {
        "width": int(video.get("width") or 0),
        "height": int(video.get("height") or 0),
        "fps": round(fps, 3),
        "video_duration": round(video_duration, 3),
        "audio_duration": round(audio_duration, 3) if audio else 0.0,
        "frame_count": frame_count,
        "video_codec": video.get("codec_name"),
        "pixel_format": video.get("pix_fmt"),
        "audio_codec": audio.get("codec_name"),
        "audio_bitrate": (
            int(audio.get("bit_rate") or 0)
            if audio and str(audio.get("bit_rate") or "").isdigit()
            else 0
        ),
        "audio_channels": int(audio.get("channels") or 0) if audio else 0,
    }


def extract_frame_strip(video_path: Path, out_path: Path) -> Path:
    meta = probe_render_output(video_path)
    duration = float(meta["video_duration"])
    frame_count = int(meta["frame_count"])
    with tempfile.TemporaryDirectory(prefix="trendcut_strip_") as tmpdir:
        tmp = Path(tmpdir)
        frames: List[Path] = []
        labels: List[str] = []
        last_time = max(0.0, duration - 0.5)
        for idx in range(12):
            frame_path = tmp / f"frame_{idx:02d}.jpg"
            time = idx * last_time / 11 if duration > 0 else 0.0
            extract_video_frame(video_path, time, frame_path)
            frames.append(frame_path)
            labels.append(f"{idx + 1} · {time:.2f}s / {frame_count}f")
        return make_contact_sheet(frames, out_path, labels)


def _render_slot_segment(
    src_path: Path,
    media_type: str,
    duration: float,
    frame_count: int,
    trim_start: float,
    motion: str,
    out_path: Path,
    fit: str = "cover",
) -> None:
    duration = max(0.12, min(90.0, float(duration)))
    trim_start = max(0.0, float(trim_start or 0.0))
    frame_count = max(1, int(frame_count))
    frames = frame_count

    if fit == "contain":
        frame_vf = (
            f"scale={WIDTH}:{HEIGHT}:force_original_aspect_ratio=decrease,"
            f"pad={WIDTH}:{HEIGHT}:(ow-iw)/2:(oh-ih)/2:black,setsar=1"
        )
    elif media_type == "image":
        meta = probe_media(src_path)
        fx, fy = image_focus(src_path)
        scaled_width, scaled_height, crop_x, crop_y = _cover_crop(
            int(meta["width"]), int(meta["height"]), (fx, fy), WIDTH, HEIGHT
        )
        frame_vf = (
            f"scale={WIDTH}:{HEIGHT}:force_original_aspect_ratio=increase:force_divisible_by=2,"
            f"crop={WIDTH}:{HEIGHT}:{crop_x}:{crop_y},setsar=1"
        )
    else:
        frame_vf = (
            f"scale={WIDTH}:{HEIGHT}:force_original_aspect_ratio=increase,"
            f"crop={WIDTH}:{HEIGHT},setsar=1"
        )

    if media_type == "image":
        render_src_path = src_path
        oriented_path: Optional[Path] = None
        try:
            with Image.open(src_path) as image:
                if image.getexif().get(274, 1) not in (None, 1):
                    oriented_path = out_path.with_suffix(".oriented.png")
                    ImageOps.exif_transpose(image).convert("RGB").save(oriented_path, "PNG")
                    render_src_path = oriented_path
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
                str(render_src_path),
                "-vf",
                vf,
                "-t",
                f"{duration:.6f}",
                "-frames:v",
                str(frame_count),
                "-r",
                str(FPS),
                "-c:v",
                "libx264",
                "-preset",
                "veryfast",
                "-crf",
                "16",
                "-pix_fmt",
                "yuv420p",
                "-an",
                str(out_path),
            ]
            run_cmd(cmd, timeout=max(90, int(6 * duration + 60)))
        finally:
            if oriented_path:
                oriented_path.unlink(missing_ok=True)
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
            f"{duration:.6f}",
            "-frames:v",
            str(frame_count),
            "-vf",
            vf,
            "-r",
            str(FPS),
            "-c:v",
            "libx264",
            "-preset",
            "veryfast",
            "-crf",
            "16",
            "-pix_fmt",
            "yuv420p",
            "-an",
            str(out_path),
        ]
        run_cmd(cmd, timeout=max(240, int(6 * duration + 60)))


def _render_stroke_overlay(overlay: Dict[str, Any], path: Path) -> None:
    scale = WIDTH / 720
    font_size = int(round(float(overlay.get("font_size", 46)) * scale))
    font_info = FONTS.get(overlay.get("font_id", "clean-sans-bold"), FONTS["clean-sans-bold"])
    try:
        font = ImageFont.truetype(font_info["path"], font_size)
    except OSError:
        font = ImageFont.load_default()
    stroke_width = max(2, round(font_size * 0.06))
    lines = _wrap_text(str(overlay.get("text") or "").strip(), max_chars=max(12, round(600 * scale / max(14, font_size * 0.58))))
    line_height = int(round(font_size * 1.32))
    probe = ImageDraw.Draw(Image.new("RGBA", (1, 1)))
    boxes = [probe.textbbox((0, 0), line, font=font, stroke_width=stroke_width) for line in lines]
    text_width = max((box[2] - box[0] for box in boxes), default=0)
    padding = max(1, round(14 * scale))
    block_height = line_height * len(lines)
    y_center = int(max(8, min(92, float(overlay.get("y_pct", 50)))) / 100 * HEIGHT)
    left = max(0, (WIDTH - text_width) // 2)
    top = max(0, min(HEIGHT - block_height, y_center - block_height // 2))
    canvas = Image.new("RGBA", (WIDTH, HEIGHT), (0, 0, 0, 0))
    draw = ImageDraw.Draw(canvas)
    bg_color = str(overlay.get("bg_color") or "none")
    if bg_color.lower() != "none":
        rgba = ImageColor.getcolor(bg_color, "RGBA")
        draw.rounded_rectangle(
            (left - padding, top - padding, min(WIDTH, left + text_width + padding), min(HEIGHT, top + block_height + padding)),
            radius=max(1, round(8 * scale)),
            fill=(*rgba[:3], round(rgba[3] * 0.78)),
        )
    fill = ImageColor.getcolor(str(overlay.get("color") or "#FFFFFF"), "RGBA")
    stroke = ImageColor.getcolor(str(overlay.get("stroke_color") or "#000000"), "RGBA")
    for index, line in enumerate(lines):
        box = boxes[index]
        text_width_line = box[2] - box[0]
        x = (WIDTH - text_width_line) // 2 - box[0]
        y = top + index * line_height - box[1]
        draw.text(
            (x, y),
            line,
            font=font,
            fill=fill,
            stroke_width=stroke_width,
            stroke_fill=stroke,
        )
    canvas.save(path, "PNG")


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
    durations = [max(0.12, float(slot.get("duration", 2.0))) for slot in slots]
    total_duration = sum(durations)
    boundaries = [round(sum(durations[:i]) * FPS) for i in range(len(durations) + 1)]
    frame_counts = [max(1, boundaries[i + 1] - boundaries[i]) for i in range(len(durations))]
    total_frames = round(total_duration * FPS)

    with tempfile.TemporaryDirectory(prefix="trendcut_render_") as tmpdir:
        tmp = Path(tmpdir)
        seg_files: List[Path] = []
        for idx, slot in enumerate(slots):
            seg_path = tmp / f"seg_{idx:03d}.mp4"
            if slot.get("blank"):
                run_cmd(
                    [
                        "ffmpeg", "-y", "-f", "lavfi", "-i",
                        f"color=c=black:s={WIDTH}x{HEIGHT}:r={FPS}:d={durations[idx]:.6f}",
                        "-frames:v", str(frame_counts[idx]), "-r", str(FPS),
                        "-c:v", "libx264", "-preset", "veryfast", "-crf", "16",
                        "-pix_fmt", "yuv420p", "-an", str(seg_path),
                    ],
                    timeout=max(90, int(6 * durations[idx] + 60)),
                )
                seg_files.append(seg_path)
                continue
            media_id = slot.get("media_id")
            media = media_lookup.get(media_id) if media_id else None
            if not media:
                raise ValueError(f"Missing media asset for slot {idx + 1}")
            src_path = Path(media["file_path"])
            if not src_path.exists():
                raise ValueError(f"Media file not found on disk: {src_path}")
            _render_slot_segment(
                src_path=src_path,
                media_type=media["media_type"],
                duration=durations[idx],
                frame_count=frame_counts[idx],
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
        stroke_overlays: List[tuple[Path, float, float]] = []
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
            scale = WIDTH / 720
            font_size = int(round(float(ov.get("font_size", 46)) * scale))
            color = _hex_to_ffmpeg_color(ov.get("color", "#FFFFFF"))
            bg_color = ov.get("bg_color", "")
            start = max(0.0, float(ov.get("start", 0.0)))
            end = max(start + 0.1, float(ov.get("end", total_duration)))
            y_pct = max(8.0, min(92.0, float(ov.get("y_pct", 50.0))))
            if ov.get("stroke_enabled"):
                overlay_path = tmp / f"overlay_{len(stroke_overlays):03d}.png"
                _render_stroke_overlay(ov, overlay_path)
                stroke_overlays.append((overlay_path, start, end))
                continue

            wrap_width = 600 * scale
            approx_chars = max(12, int(wrap_width / max(14, font_size * 0.58)))
            lines = _wrap_text(raw_text, max_chars=approx_chars)
            line_height = int(round(float(ov.get("font_size", 46)) * 1.32 * scale))
            base_y = int((y_pct / 100.0) * HEIGHT - ((len(lines) - 1) * line_height) / 2)

            for li, line in enumerate(lines):
                escaped = _escape_drawtext(line)
                y_pos = max(round(40 * scale), min(HEIGHT - round(80 * scale), base_y + li * line_height))
                dt = (
                    f"drawtext=fontfile='{font_path}':text='{escaped}':"
                    f"fontsize={font_size}:fontcolor={color}:"
                    f"x=(w-text_w)/2:y={y_pos}:"
                    f"shadowcolor=0x000000@0.35:shadowx=0:shadowy={round(2 * scale)}:"
                    f"enable='between(t,{start:.2f},{end:.2f})'"
                )
                if bg_color and bg_color.lower() != "none":
                    box_col = _hex_to_ffmpeg_color(bg_color, alpha=0.78)
                    dt += f":box=1:boxcolor={box_col}:boxborderw={round(14 * scale)}"
                v_filters.append(dt)

        cmd = ["ffmpeg", "-y", "-i", str(raw_concat)]
        for overlay_path, _, _ in stroke_overlays:
            cmd.extend(["-loop", "1", "-framerate", str(FPS), "-i", str(overlay_path)])
        audio_input_index = 1 + len(stroke_overlays)
        if audio_path and audio_path.exists():
            cmd.extend(["-i", str(audio_path)])

        if stroke_overlays:
            base = ",".join(v_filters) or "null"
            graph = [f"[0:v]{base}[base0]"]
            for index, (_, start, end) in enumerate(stroke_overlays):
                previous = f"base{index}"
                output = "vout" if index == len(stroke_overlays) - 1 else f"base{index + 1}"
                graph.append(
                    f"[{previous}][{index + 1}:v]overlay=0:0:format=auto:eof_action=pass:"
                    f"enable='between(t,{start:.2f},{end:.2f})'[{output}]"
                )
            cmd.extend(["-filter_complex", ";".join(graph)])
        elif v_filters:
            cmd.extend(["-vf", ",".join(v_filters)])

        cmd.extend(
            [
                "-t",
                f"{total_duration:.6f}",
                "-r",
                str(FPS),
                "-c:v",
                "libx264",
                "-preset",
                "fast",
                "-crf",
                "18",
                "-pix_fmt",
                "yuv420p",
                "-movflags",
                "+faststart",
            ]
        )

        if audio_path and audio_path.exists():
            vol = max(0.0, min(1.5, float(audio_volume if audio_volume is not None else 0.85)))
            audio_meta = probe_media(audio_path)
            audio_duration = float(
                audio_meta.get("audio_duration") or audio_meta.get("duration") or 0.0
            )
            audio_filters = ["asetpts=PTS-STARTPTS", f"volume={vol:.2f}"]
            if audio_duration > total_duration + 0.3:
                fade_duration = min(0.6, total_duration)
                fade_start = max(0.0, total_duration - fade_duration)
                audio_filters.append(
                    f"afade=t=out:st={fade_start:.6f}:d={fade_duration:.6f}"
                )
            audio_filters.extend(
                [
                    f"apad=pad_dur={total_duration:.6f}",
                    f"atrim=duration={total_duration:.6f}",
                    "asetpts=PTS-STARTPTS",
                ]
            )
            cmd.extend(
                [
                    "-map",
                    "[vout]" if stroke_overlays else "0:v:0",
                    "-map",
                    f"{audio_input_index}:a:0",
                    "-af",
                    ",".join(audio_filters),
                    "-c:a",
                    "aac",
                    "-b:a",
                    "192k",
                    "-ac",
                    "2",
                ]
            )
        else:
            if stroke_overlays:
                cmd.extend(["-map", "[vout]"])
            cmd.append("-an")

        cmd.append(str(output_path))
        run_cmd(cmd, timeout=max(180, int(6 * total_duration + 60)))

    size_bytes = output_path.stat().st_size if output_path.exists() else 0
    verification = probe_render_output(output_path)
    return {
        "duration": round(total_duration, 3),
        "size_bytes": size_bytes,
        "width": WIDTH,
        "height": HEIGHT,
        "frame_count": total_frames,
        "verify": verification,
    }
