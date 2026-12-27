import math
import subprocess
import wave
from pathlib import Path
from typing import Dict, List, Tuple

import numpy as np
from PIL import Image, ImageDraw, ImageFilter, ImageFont

from config import AUDIO_DIR, FEED_DIR, FONTS, MEDIA_DIR, THUMBS_DIR
from video_engine import generate_thumbnail, render_project_to_mp4

SAMPLE_RATE = 22050


def _write_wav_to_mp3(samples: np.ndarray, out_mp3: Path) -> None:
    if out_mp3.exists():
        return
    tmp_wav = out_mp3.with_suffix(".wav")
    clipped = np.clip(samples, -0.95, 0.95)
    pcm = (clipped * 32767).astype(np.int16)
    with wave.open(str(tmp_wav), "wb") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(SAMPLE_RATE)
        wf.writeframes(pcm.tobytes())
    subprocess.run(
        ["ffmpeg", "-y", "-i", str(tmp_wav), "-c:a", "libmp3lame", "-b:a", "128k", str(out_mp3)],
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
        check=True,
    )
    tmp_wav.unlink(missing_ok=True)


def generate_audio_tracks() -> List[Dict]:
    tracks = [
        {
            "id": "track_cyber_pulse",
            "title": "Cyber Pulse 128",
            "artist": "TrendCut Synth",
            "bpm": 128,
            "mood": "tech-hype",
            "duration": 14.0,
            "file": AUDIO_DIR / "track_cyber_pulse.mp3",
            "root": 110.0,
            "arp": [220.0, 261.63, 329.63, 392.0, 329.63, 261.63],
        },
        {
            "id": "track_deep_focus",
            "title": "Deep Work Lo-Fi",
            "artist": "Late Night Ship",
            "bpm": 96,
            "mood": "calm-focus",
            "duration": 14.0,
            "file": AUDIO_DIR / "track_deep_focus.mp3",
            "root": 98.0,
            "arp": [196.0, 246.94, 293.66, 369.99],
        },
        {
            "id": "track_founder_drive",
            "title": "Founder Mode Phonk",
            "artist": "Velocity Lab",
            "bpm": 136,
            "mood": "motivation",
            "duration": 14.0,
            "file": AUDIO_DIR / "track_founder_drive.mp3",
            "root": 82.41,
            "arp": [164.81, 196.0, 220.0, 246.94, 196.0, 164.81],
        },
        {
            "id": "track_minimal_code",
            "title": "Minimal Code Groove",
            "artist": "Kernel Beats",
            "bpm": 114,
            "mood": "creator-clean",
            "duration": 14.0,
            "file": AUDIO_DIR / "track_minimal_code.mp3",
            "root": 130.81,
            "arp": [261.63, 329.63, 392.0, 493.88],
        },
    ]

    rng = np.random.default_rng(42)
    for tr in tracks:
        if tr["file"].exists():
            continue
        dur = tr["duration"]
        n = int(SAMPLE_RATE * dur)
        t = np.linspace(0, dur, n, endpoint=False)
        beat_sec = 60.0 / tr["bpm"]
        beat_pos = (t % beat_sec) / beat_sec
        step_sec = beat_sec / 2.0
        step_idx = (t / step_sec).astype(int)

        # Punchy kick on every beat
        kick_env = np.exp(-beat_pos * 14.0)
        kick_freq = 48.0 + 95.0 * np.exp(-beat_pos * 26.0)
        kick = 0.42 * kick_env * np.sin(2 * np.pi * np.cumsum(kick_freq) / SAMPLE_RATE)

        # Hi-hat on off-beats
        hat_pos = ((t + beat_sec / 2.0) % beat_sec) / beat_sec
        hat_env = np.exp(-hat_pos * 42.0)
        noise = rng.uniform(-1.0, 1.0, n)
        hat = 0.08 * hat_env * noise

        # Warm bassline
        bass_notes = [tr["root"], tr["root"], tr["root"] * 1.189, tr["root"] * 1.335]
        bar_idx = ((t / (beat_sec * 4.0)).astype(int)) % len(bass_notes)
        bass_freq = np.array([bass_notes[i] for i in bar_idx])
        bass_env = 0.55 + 0.45 * np.exp(-beat_pos * 5.0)
        bass = 0.28 * bass_env * np.tanh(1.8 * np.sin(2 * np.pi * np.cumsum(bass_freq) / SAMPLE_RATE))

        # Plucky synth arpeggio
        arp_freqs = np.array([tr["arp"][i % len(tr["arp"])] for i in step_idx])
        step_pos = (t % step_sec) / step_sec
        arp_env = np.exp(-step_pos * 6.5)
        arp = 0.16 * arp_env * (
            np.sin(2 * np.pi * np.cumsum(arp_freqs) / SAMPLE_RATE)
            + 0.35 * np.sin(4 * np.pi * np.cumsum(arp_freqs) / SAMPLE_RATE)
        )

        # Soft pad chord
        pad = 0.08 * (
            np.sin(2 * np.pi * tr["root"] * 2 * t)
            + np.sin(2 * np.pi * tr["root"] * 2.5 * t)
            + np.sin(2 * np.pi * tr["root"] * 3.0 * t)
        )

        mix = kick + hat + bass + arp + pad
        # Gentle fade in/out
        fade = int(SAMPLE_RATE * 0.2)
        mix[:fade] *= np.linspace(0, 1, fade)
        mix[-fade:] *= np.linspace(1, 0, fade)
        _write_wav_to_mp3(mix, tr["file"])

    return tracks


def _make_gradient_bg(w: int, h: int, top: Tuple[int, int, int], bottom: Tuple[int, int, int]) -> Image.Image:
    arr = np.zeros((h, w, 3), dtype=np.uint8)
    for c in range(3):
        arr[:, :, c] = np.linspace(top[c], bottom[c], h, dtype=np.uint8)[:, None]
    return Image.fromarray(arr, mode="RGB")


def _draw_glow_orb(img: Image.Image, cx: int, cy: int, radius: int, color: Tuple[int, int, int], alpha: int = 120) -> Image.Image:
    overlay = Image.new("RGBA", img.size, (0, 0, 0, 0))
    draw = ImageDraw.Draw(overlay)
    draw.ellipse((cx - radius, cy - radius, cx + radius, cy + radius), fill=(*color, alpha))
    overlay = overlay.filter(ImageFilter.GaussianBlur(radius // 2))
    return Image.alpha_composite(img.convert("RGBA"), overlay).convert("RGB")


def _generate_stylized_photo(out_path: Path, style: str) -> None:
    if out_path.exists():
        return
    w, h = 720, 1280
    mono_font = ImageFont.truetype(FONTS["jetbrains-extrabold"]["path"], 24)
    small_font = ImageFont.truetype(FONTS["clean-sans-bold"]["path"], 20)

    if style == "neon-code":
        img = _make_gradient_bg(w, h, (10, 14, 30), (18, 8, 36))
        img = _draw_glow_orb(img, 540, 320, 260, (124, 58, 237), 130)
        img = _draw_glow_orb(img, 180, 960, 240, (6, 182, 212), 115)
        draw = ImageDraw.Draw(img)
        # Terminal card
        draw.rounded_rectangle((64, 240, 656, 1020), radius=28, fill=(15, 18, 30), outline=(99, 102, 241), width=2)
        for i, c in enumerate([(239, 68, 68), (245, 158, 11), (34, 197, 94)]):
            draw.ellipse((94 + i * 28, 272, 110 + i * 28, 288), fill=c)
        lines = [
            "async def ship_product():",
            "  model = TrendNet.train(feed)",
            "  viral = model.top_patterns()",
            "  cuts  = beat_sync(bpm=128)",
            "  reel  = assemble(vault, cuts)",
            "  return reel.export('9:16')",
            "",
            "> latency: 42ms | fps: 60",
            "> retention_pred: 94.2%",
            "> status: SHIPPING_LIVE",
        ]
        y = 340
        for idx, line in enumerate(lines):
            col = (56, 189, 248) if line.startswith(">") else (226, 232, 240) if idx % 2 == 0 else (167, 139, 250)
            draw.text((96, y), line, font=mono_font, fill=col)
            y += 56

    elif style == "founder-desk":
        img = _make_gradient_bg(w, h, (20, 14, 12), (9, 12, 22))
        img = _draw_glow_orb(img, 360, 420, 280, (249, 115, 22), 120)
        img = _draw_glow_orb(img, 580, 960, 220, (234, 179, 8), 90)
        draw = ImageDraw.Draw(img)
        # Architectural grid lines
        for gx in range(0, w, 60):
            draw.line((gx, 0, gx, h), fill=(38, 32, 40), width=1)
        for gy in range(0, h, 60):
            draw.line((0, gy, w, gy), fill=(38, 32, 40), width=1)
        # Minimal laptop silhouette + warm screen glow
        draw.rounded_rectangle((110, 400, 610, 740), radius=22, fill=(24, 24, 32), outline=(251, 146, 60), width=3)
        draw.rounded_rectangle((136, 426, 584, 714), radius=14, fill=(32, 24, 22))
        draw.text((168, 470), "05:30 AM // BUILD LOG", font=mono_font, fill=(253, 186, 116))
        draw.rectangle((168, 530, 520, 554), fill=(249, 115, 22))
        draw.rectangle((168, 574, 450, 594), fill=(120, 113, 108))
        draw.rectangle((168, 614, 490, 634), fill=(120, 113, 108))
        draw.polygon([(60, 770), (660, 770), (700, 810), (20, 810)], fill=(45, 45, 58))

    elif style == "ai-neural":
        img = _make_gradient_bg(w, h, (6, 20, 28), (12, 10, 32))
        img = _draw_glow_orb(img, 360, 600, 300, (16, 185, 129), 125)
        img = _draw_glow_orb(img, 180, 300, 220, (59, 130, 246), 115)
        draw = ImageDraw.Draw(img)
        nodes = [
            (160, 340), (360, 280), (560, 360),
            (140, 620), (360, 580), (580, 640),
            (200, 920), (360, 860), (540, 940),
        ]
        for i in range(len(nodes)):
            for j in range(i + 1, len(nodes)):
                if abs(nodes[i][1] - nodes[j][1]) < 360:
                    draw.line((nodes[i], nodes[j]), fill=(45, 212, 191), width=2)
        for nx, ny in nodes:
            draw.ellipse((nx - 22, ny - 22, nx + 22, ny + 22), fill=(15, 23, 42), outline=(52, 211, 153), width=4)
            draw.ellipse((nx - 8, ny - 8, nx + 8, ny + 8), fill=(110, 231, 183))

    elif style == "hardware-glow":
        img = _make_gradient_bg(w, h, (16, 10, 28), (8, 16, 28))
        img = _draw_glow_orb(img, 360, 620, 310, (236, 72, 153), 120)
        img = _draw_glow_orb(img, 360, 620, 170, (139, 92, 246), 150)
        draw = ImageDraw.Draw(img)
        # Microchip silicon aesthetic
        draw.rounded_rectangle((170, 430, 550, 810), radius=32, fill=(18, 18, 28), outline=(244, 114, 182), width=3)
        draw.rounded_rectangle((225, 485, 495, 755), radius=20, fill=(28, 22, 46), outline=(167, 139, 250), width=2)
        for p in range(210, 520, 38):
            draw.line((p, 380, p, 430), fill=(244, 114, 182), width=5)
            draw.line((p, 810, p, 860), fill=(244, 114, 182), width=5)
        draw.text((262, 600), "NPU // 4.8x", font=mono_font, fill=(249, 168, 212))

    else:  # momentum-sunrise
        img = _make_gradient_bg(w, h, (30, 12, 36), (12, 16, 30))
        img = _draw_glow_orb(img, 360, 540, 320, (244, 63, 94), 130)
        img = _draw_glow_orb(img, 360, 720, 260, (251, 146, 60), 115)
        draw = ImageDraw.Draw(img)
        # Horizon synth rings
        for r in range(110, 460, 45):
            draw.arc((360 - r, 540 - r, 360 + r, 540 + r), 180, 360, fill=(251, 113, 133), width=3)
        for gy in range(620, 1220, 44):
            draw.line((0, gy, w, gy), fill=(76, 29, 68), width=2)
        draw.text((195, 980), "CONSISTENCY > HYPE", font=small_font, fill=(253, 164, 175))

    img.save(out_path, "JPEG", quality=90)


def _generate_motion_clip(out_path: Path, variant: str) -> None:
    if out_path.exists():
        return
    # Fast, clean FFmpeg synthetic 9:16 tech motion clips (4 seconds each)
    if variant == "cyber-grid":
        vf = (
            "geq=r='clip(18+40*sin(X/35+T*3)+30*cos(Y/40-T*2),0,255)':"
            "g='clip(12+25*sin(Y/30+T*2),0,255)':"
            "b='clip(65+95*sin((X+Y)/50+T*4),0,255)',format=yuv420p"
        )
    elif variant == "emerald-pulse":
        vf = (
            "geq=r='clip(10+20*sin(Y/50+T*2),0,255)':"
            "g='clip(45+95*sin(hypot(X-360,Y-640)/35-T*5),0,255)':"
            "b='clip(55+80*cos(X/45+T*3),0,255)',format=yuv420p"
        )
    else:  # amber-wave
        vf = (
            "geq=r='clip(60+110*sin(X/45-T*3.5),0,255)':"
            "g='clip(30+65*cos(Y/55+T*2.5),0,255)':"
            "b='clip(22+35*sin((X-Y)/60+T*2),0,255)',format=yuv420p"
        )
    cmd = [
        "ffmpeg",
        "-y",
        "-f",
        "lavfi",
        "-i",
        "color=c=black:s=360x640:r=24:d=4",
        "-vf",
        f"{vf},scale=720:1280:flags=bilinear,setsar=1",
        "-c:v",
        "libx264",
        "-preset",
        "ultrafast",
        "-crf",
        "23",
        "-pix_fmt",
        "yuv420p",
        str(out_path),
    ]
    subprocess.run(cmd, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, check=True)


def generate_sample_media() -> List[Dict]:
    items = [
        {
            "id": "media_neon_code",
            "title": "Neon Code Terminal",
            "media_type": "image",
            "tags": ["code", "tech", "ai", "terminal", "dark"],
            "file": MEDIA_DIR / "sample_neon_code.jpg",
            "thumb": THUMBS_DIR / "sample_neon_code.jpg",
            "style": "neon-code",
            "duration": 0.0,
        },
        {
            "id": "media_founder_desk",
            "title": "5:30 AM Founder Desk",
            "media_type": "image",
            "tags": ["motivation", "founder", "desk", "morning", "work"],
            "file": MEDIA_DIR / "sample_founder_desk.jpg",
            "thumb": THUMBS_DIR / "sample_founder_desk.jpg",
            "style": "founder-desk",
            "duration": 0.0,
        },
        {
            "id": "media_ai_neural",
            "title": "Neural Architecture Map",
            "media_type": "image",
            "tags": ["ai", "ml", "tech", "data", "network"],
            "file": MEDIA_DIR / "sample_ai_neural.jpg",
            "thumb": THUMBS_DIR / "sample_ai_neural.jpg",
            "style": "ai-neural",
            "duration": 0.0,
        },
        {
            "id": "media_hardware_glow",
            "title": "Silicon NPU Prototype",
            "media_type": "image",
            "tags": ["hardware", "chip", "tech", "product", "neon"],
            "file": MEDIA_DIR / "sample_hardware_glow.jpg",
            "thumb": THUMBS_DIR / "sample_hardware_glow.jpg",
            "style": "hardware-glow",
            "duration": 0.0,
        },
        {
            "id": "media_momentum_sunrise",
            "title": "Consistency Horizon",
            "media_type": "image",
            "tags": ["motivation", "creator", "mindset", "growth"],
            "file": MEDIA_DIR / "sample_momentum_sunrise.jpg",
            "thumb": THUMBS_DIR / "sample_momentum_sunrise.jpg",
            "style": "momentum-sunrise",
            "duration": 0.0,
        },
        {
            "id": "media_clip_cyber",
            "title": "Cyber Wave Motion Clip",
            "media_type": "video",
            "tags": ["tech", "motion", "cyber", "b-roll", "hook"],
            "file": MEDIA_DIR / "sample_clip_cyber.mp4",
            "thumb": THUMBS_DIR / "sample_clip_cyber.jpg",
            "variant": "cyber-grid",
            "duration": 4.0,
        },
        {
            "id": "media_clip_emerald",
            "title": "AI Pulse Motion Clip",
            "media_type": "video",
            "tags": ["ai", "motion", "reveal", "b-roll", "tech"],
            "file": MEDIA_DIR / "sample_clip_emerald.mp4",
            "thumb": THUMBS_DIR / "sample_clip_emerald.jpg",
            "variant": "emerald-pulse",
            "duration": 4.0,
        },
        {
            "id": "media_clip_amber",
            "title": "Energy Gradient Clip",
            "media_type": "video",
            "tags": ["motivation", "creator", "motion", "energy"],
            "file": MEDIA_DIR / "sample_clip_amber.mp4",
            "thumb": THUMBS_DIR / "sample_clip_amber.jpg",
            "variant": "amber-wave",
            "duration": 4.0,
        },
    ]

    for item in items:
        if item["media_type"] == "image":
            _generate_stylized_photo(item["file"], item["style"])
        else:
            _generate_motion_clip(item["file"], item["variant"])
        if not item["thumb"].exists():
            generate_thumbnail(item["file"], item["thumb"], item["media_type"])
    return items


def get_seed_feed_definitions() -> List[Dict]:
    return [
        {
            "id": "feed_01",
            "creator": "@aria.builds",
            "creator_name": "Aria Chen",
            "niche": "AI & Coding",
            "source_platform": "TrendCut Native",
            "source_url": "",
            "title": "3 AI Habits That 10x Your Shipping Speed",
            "caption": "Stop over-engineering v1. Ship ugly, measure fast, iterate daily. #tech #ai #buildinpublic",
            "views": 482000,
            "likes": 54800,
            "shares": 9120,
            "saves": 18400,
            "completion_rate": 0.89,
            "velocity_24h": 0.94,
            "audio_id": "track_cyber_pulse",
            "filter_preset": "cyber-dark",
            "font_id": "jetbrains-extrabold",
            "slots": [
                {"id": "slot_1", "role": "hook", "label": "Hook", "duration": 1.6, "preferred_type": "video", "motion": "zoom-in", "media_id": "media_clip_cyber", "trim_start": 0.0},
                {"id": "slot_2", "role": "setup", "label": "Workflow", "duration": 2.0, "preferred_type": "image", "motion": "zoom-in", "media_id": "media_neon_code", "trim_start": 0.0},
                {"id": "slot_3", "role": "reveal", "label": "AI Stack", "duration": 2.0, "preferred_type": "image", "motion": "pan-right", "media_id": "media_ai_neural", "trim_start": 0.0},
                {"id": "slot_4", "role": "cta", "label": "Payoff", "duration": 1.8, "preferred_type": "video", "motion": "zoom-out", "media_id": "media_clip_emerald", "trim_start": 0.4},
            ],
            "text_overlays": [
                {"id": "txt_1", "text": "3 AI HABITS THAT 10X YOUR SPEED", "start": 0.0, "end": 1.6, "font_id": "jetbrains-extrabold", "font_size": 46, "color": "#FFFFFF", "bg_color": "#7C3AED", "y_pct": 42},
                {"id": "txt_2", "text": "1. Automate the boring glue code", "start": 1.6, "end": 3.6, "font_id": "jetbrains-extrabold", "font_size": 40, "color": "#38BDF8", "bg_color": "#09090D", "y_pct": 74},
                {"id": "txt_3", "text": "2. Prototype in 20 min, not 2 weeks", "start": 3.6, "end": 5.6, "font_id": "jetbrains-extrabold", "font_size": 40, "color": "#34D399", "bg_color": "#09090D", "y_pct": 74},
                {"id": "txt_4", "text": "SAVE THIS TEMPLATE & SHIP TODAY", "start": 5.6, "end": 7.4, "font_id": "jetbrains-extrabold", "font_size": 42, "color": "#FFFFFF", "bg_color": "#7C3AED", "y_pct": 50},
            ],
        },
        {
            "id": "feed_02",
            "creator": "@dev.kaizen",
            "creator_name": "Marcus Cole",
            "niche": "Motivation",
            "source_platform": "Instagram Reels",
            "source_url": "https://instagram.com/reel/kaizen-5am-build",
            "title": "5:30 AM Founder Routine — No Excuses",
            "caption": "Nobody sees the 100 quiet mornings before the overnight launch. #founder #motivation #tech",
            "views": 715000,
            "likes": 89200,
            "shares": 16400,
            "saves": 31200,
            "completion_rate": 0.92,
            "velocity_24h": 0.97,
            "audio_id": "track_founder_drive",
            "filter_preset": "warm-film",
            "font_id": "condensed-bold",
            "slots": [
                {"id": "slot_1", "role": "hook", "label": "5:30 AM Hook", "duration": 1.4, "preferred_type": "image", "motion": "zoom-in", "media_id": "media_founder_desk", "trim_start": 0.0},
                {"id": "slot_2", "role": "b-roll", "label": "Energy Cut", "duration": 1.5, "preferred_type": "video", "motion": "static", "media_id": "media_clip_amber", "trim_start": 0.0},
                {"id": "slot_3", "role": "proof", "label": "Deep Work", "duration": 1.8, "preferred_type": "image", "motion": "zoom-out", "media_id": "media_neon_code", "trim_start": 0.0},
                {"id": "slot_4", "role": "cta", "label": "Mindset Close", "duration": 1.8, "preferred_type": "image", "motion": "zoom-in", "media_id": "media_momentum_sunrise", "trim_start": 0.0},
            ],
            "text_overlays": [
                {"id": "txt_1", "text": "THEY SLEEP. YOU BUILD.", "start": 0.0, "end": 1.4, "font_id": "condensed-bold", "font_size": 58, "color": "#FDBA74", "bg_color": "#09090D", "y_pct": 46},
                {"id": "txt_2", "text": "90 MINUTES OF ZERO DISTRACTION", "start": 1.4, "end": 2.9, "font_id": "condensed-bold", "font_size": 50, "color": "#FFFFFF", "bg_color": "none", "y_pct": 52},
                {"id": "txt_3", "text": "ONE COMMIT EVERY SINGLE DAY", "start": 2.9, "end": 4.7, "font_id": "condensed-bold", "font_size": 50, "color": "#FDE047", "bg_color": "#09090D", "y_pct": 72},
                {"id": "txt_4", "text": "LOCK IN FOR 90 DAYS.", "start": 4.7, "end": 6.5, "font_id": "condensed-bold", "font_size": 56, "color": "#FFFFFF", "bg_color": "#EA580C", "y_pct": 48},
            ],
        },
        {
            "id": "feed_03",
            "creator": "@mira.creates",
            "creator_name": "Mira Patel",
            "niche": "Content Creation",
            "source_platform": "TikTok",
            "source_url": "https://tiktok.com/@mira.creates/video/739201",
            "title": "Why Your Tech Reels Stop at 200 Views",
            "caption": "It is almost never the algorithm—it is your first 1.3 seconds and cut cadence. #contentcreation #creators",
            "views": 340000,
            "likes": 41200,
            "shares": 7800,
            "saves": 19500,
            "completion_rate": 0.86,
            "velocity_24h": 0.88,
            "audio_id": "track_minimal_code",
            "filter_preset": "clean-tech",
            "font_id": "clean-sans-bold",
            "slots": [
                {"id": "slot_1", "role": "hook", "label": "Pattern Interrupt", "duration": 1.5, "preferred_type": "image", "motion": "zoom-in", "media_id": "media_hardware_glow", "trim_start": 0.0},
                {"id": "slot_2", "role": "setup", "label": "Visual Proof", "duration": 1.8, "preferred_type": "video", "motion": "static", "media_id": "media_clip_cyber", "trim_start": 0.5},
                {"id": "slot_3", "role": "reveal", "label": "Cut Formula", "duration": 2.0, "preferred_type": "image", "motion": "pan-left", "media_id": "media_ai_neural", "trim_start": 0.0},
                {"id": "slot_4", "role": "cta", "label": "Steal Template", "duration": 1.7, "preferred_type": "image", "motion": "zoom-out", "media_id": "media_momentum_sunrise", "trim_start": 0.0},
            ],
            "text_overlays": [
                {"id": "txt_1", "text": "STUCK AT 200 VIEWS?", "start": 0.0, "end": 1.5, "font_id": "clean-sans-bold", "font_size": 50, "color": "#FFFFFF", "bg_color": "#DB2777", "y_pct": 40},
                {"id": "txt_2", "text": "Cut every 1.6s on the beat", "start": 1.5, "end": 3.3, "font_id": "clean-sans-bold", "font_size": 42, "color": "#FFFFFF", "bg_color": "#09090D", "y_pct": 70},
                {"id": "txt_3", "text": "Put the visual payoff FIRST", "start": 3.3, "end": 5.3, "font_id": "clean-sans-bold", "font_size": 42, "color": "#A78BFA", "bg_color": "#09090D", "y_pct": 70},
                {"id": "txt_4", "text": "Use this exact template now", "start": 5.3, "end": 7.0, "font_id": "clean-sans-bold", "font_size": 42, "color": "#FFFFFF", "bg_color": "#7C3AED", "y_pct": 48},
            ],
        },
        {
            "id": "feed_04",
            "creator": "@silicon.vibe",
            "creator_name": "Leo Vance",
            "niche": "Hardware & Silicon",
            "source_platform": "TrendCut Native",
            "source_url": "",
            "title": "Next-Gen Edge AI Chips Explained in 7s",
            "caption": "Local inference is about to change every creator workflow on your laptop. #hardware #ai #silicon",
            "views": 265000,
            "likes": 29400,
            "shares": 4300,
            "saves": 11200,
            "completion_rate": 0.84,
            "velocity_24h": 0.81,
            "audio_id": "track_deep_focus",
            "filter_preset": "high-contrast",
            "font_id": "editorial-serif-bold",
            "slots": [
                {"id": "slot_1", "role": "hook", "label": "Chip Macro", "duration": 2.0, "preferred_type": "image", "motion": "zoom-in", "media_id": "media_hardware_glow", "trim_start": 0.0},
                {"id": "slot_2", "role": "reveal", "label": "Architecture", "duration": 2.2, "preferred_type": "video", "motion": "static", "media_id": "media_clip_emerald", "trim_start": 0.0},
                {"id": "slot_3", "role": "cta", "label": "Takeaway", "duration": 2.0, "preferred_type": "image", "motion": "zoom-out", "media_id": "media_ai_neural", "trim_start": 0.0},
            ],
            "text_overlays": [
                {"id": "txt_1", "text": "LOCAL AI JUST HIT 4.8X", "start": 0.0, "end": 2.0, "font_id": "editorial-serif-bold", "font_size": 46, "color": "#F9A8D4", "bg_color": "#09090D", "y_pct": 44},
                {"id": "txt_2", "text": "Zero cloud latency. Full privacy.", "start": 2.0, "end": 4.2, "font_id": "editorial-serif-bold", "font_size": 40, "color": "#FFFFFF", "bg_color": "#09090D", "y_pct": 74},
                {"id": "txt_3", "text": "The future runs on-device.", "start": 4.2, "end": 6.2, "font_id": "editorial-serif-bold", "font_size": 44, "color": "#6EE7B7", "bg_color": "#09090D", "y_pct": 50},
            ],
        },
        {
            "id": "feed_05",
            "creator": "@ship.daily",
            "creator_name": "Kira Novak",
            "niche": "AI & Coding",
            "source_platform": "Instagram Reels",
            "source_url": "https://instagram.com/reel/ship-daily-stack",
            "title": "My Solo Founder Tech Stack for 2026",
            "caption": "FastAPI + React + FFmpeg + one great distribution loop. Keep it lean. #indiehacker #coding",
            "views": 188000,
            "likes": 19100,
            "shares": 3100,
            "saves": 9800,
            "completion_rate": 0.81,
            "velocity_24h": 0.76,
            "audio_id": "track_minimal_code",
            "filter_preset": "cyber-dark",
            "font_id": "jetbrains-extrabold",
            "slots": [
                {"id": "slot_1", "role": "hook", "label": "Stack Reveal", "duration": 1.8, "preferred_type": "image", "motion": "zoom-in", "media_id": "media_neon_code", "trim_start": 0.0},
                {"id": "slot_2", "role": "b-roll", "label": "Demo Flow", "duration": 2.0, "preferred_type": "video", "motion": "static", "media_id": "media_clip_cyber", "trim_start": 1.0},
                {"id": "slot_3", "role": "cta", "label": "Ship Note", "duration": 2.0, "preferred_type": "image", "motion": "pan-right", "media_id": "media_founder_desk", "trim_start": 0.0},
            ],
            "text_overlays": [
                {"id": "txt_1", "text": "SOLO FOUNDER STACK // 2026", "start": 0.0, "end": 1.8, "font_id": "jetbrains-extrabold", "font_size": 42, "color": "#38BDF8", "bg_color": "#09090D", "y_pct": 42},
                {"id": "txt_2", "text": "Keep your stack boring & fast", "start": 1.8, "end": 3.8, "font_id": "jetbrains-extrabold", "font_size": 40, "color": "#FFFFFF", "bg_color": "#09090D", "y_pct": 72},
                {"id": "txt_3", "text": "Users care about output, not hype", "start": 3.8, "end": 5.8, "font_id": "jetbrains-extrabold", "font_size": 38, "color": "#FDBA74", "bg_color": "#09090D", "y_pct": 52},
            ],
        },
        {
            "id": "feed_06",
            "creator": "@quant.mind",
            "creator_name": "Devon Park",
            "niche": "Motivation",
            "source_platform": "TikTok",
            "source_url": "https://tiktok.com/@quant.mind/video/904112",
            "title": "The 1% Compounding Rule for Creators",
            "caption": "Post 30 iterations before you judge your style. Data beats perfectionism. #motivation #contentcreation",
            "views": 529000,
            "likes": 67400,
            "shares": 12900,
            "saves": 24100,
            "completion_rate": 0.90,
            "velocity_24h": 0.93,
            "audio_id": "track_founder_drive",
            "filter_preset": "warm-film",
            "font_id": "condensed-bold",
            "slots": [
                {"id": "slot_1", "role": "hook", "label": "Big Hook", "duration": 1.5, "preferred_type": "image", "motion": "zoom-in", "media_id": "media_momentum_sunrise", "trim_start": 0.0},
                {"id": "slot_2", "role": "setup", "label": "Kinetic Beat", "duration": 1.6, "preferred_type": "video", "motion": "static", "media_id": "media_clip_amber", "trim_start": 0.6},
                {"id": "slot_3", "role": "proof", "label": "Data Loop", "duration": 1.7, "preferred_type": "image", "motion": "zoom-in", "media_id": "media_ai_neural", "trim_start": 0.0},
                {"id": "slot_4", "role": "cta", "label": "Action", "duration": 1.7, "preferred_type": "image", "motion": "zoom-out", "media_id": "media_founder_desk", "trim_start": 0.0},
            ],
            "text_overlays": [
                {"id": "txt_1", "text": "30 REELS CHANGES EVERYTHING", "start": 0.0, "end": 1.5, "font_id": "condensed-bold", "font_size": 52, "color": "#FFFFFF", "bg_color": "#E11D48", "y_pct": 45},
                {"id": "txt_2", "text": "STOP WAITING FOR PERFECT", "start": 1.5, "end": 3.1, "font_id": "condensed-bold", "font_size": 50, "color": "#FDE047", "bg_color": "#09090D", "y_pct": 54},
                {"id": "txt_3", "text": "TRACK WHAT HOLDS ATTENTION", "start": 3.1, "end": 4.8, "font_id": "condensed-bold", "font_size": 48, "color": "#6EE7B7", "bg_color": "#09090D", "y_pct": 72},
                {"id": "txt_4", "text": "REMIX THIS & HIT POST", "start": 4.8, "end": 6.5, "font_id": "condensed-bold", "font_size": 52, "color": "#FFFFFF", "bg_color": "#7C3AED", "y_pct": 48},
            ],
        },
    ]


def ensure_seed_assets() -> Dict:
    tracks = generate_audio_tracks()
    media = generate_sample_media()
    media_lookup = {
        m["id"]: {
            "id": m["id"],
            "media_type": m["media_type"],
            "file_path": str(m["file"]),
        }
        for m in media
    }
    audio_lookup = {t["id"]: t["file"] for t in tracks}
    feed_defs = get_seed_feed_definitions()

    for fdef in feed_defs:
        out_mp4 = FEED_DIR / f"{fdef['id']}.mp4"
        thumb = THUMBS_DIR / f"{fdef['id']}.jpg"
        if not out_mp4.exists():
            render_project_to_mp4(
                slots=fdef["slots"],
                text_overlays=fdef["text_overlays"],
                filter_preset=fdef["filter_preset"],
                media_lookup=media_lookup,
                audio_path=audio_lookup.get(fdef["audio_id"]),
                audio_volume=0.82,
                output_path=out_mp4,
            )
        if not thumb.exists():
            generate_thumbnail(out_mp4, thumb, "video")

    return {"tracks": tracks, "media": media, "feed": feed_defs}


if __name__ == "__main__":
    res = ensure_seed_assets()
    print(
        f"Seeded {len(res['tracks'])} audio tracks, {len(res['media'])} media items, {len(res['feed'])} feed videos."
    )
