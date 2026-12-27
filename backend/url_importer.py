from pathlib import Path
from typing import Any, Dict
import re

import yt_dlp


def _detect_platform(url: str) -> str:
    u = url.lower()
    if "instagram.com" in u or "instagr.am" in u:
        return "Instagram Reels"
    if "tiktok.com" in u:
        return "TikTok"
    if "youtube.com" in u or "youtu.be" in u:
        return "YouTube Shorts"
    return "External Video"


def download_video_from_url(url: str, dest_dir: Path, feed_id: str) -> Dict[str, Any]:
    """Download a single public short-form video (IG Reel / TikTok / YT Short) using yt-dlp."""
    dest_dir.mkdir(parents=True, exist_ok=True)
    out_tmpl = str(dest_dir / f"{feed_id}.%(ext)s")

    ydl_opts: Dict[str, Any] = {
        "outtmpl": out_tmpl,
        "format": "bv*[ext=mp4][height<=1080]+ba[ext=m4a]/b[ext=mp4][height<=1080]/best[ext=mp4]/best",
        "merge_output_format": "mp4",
        "noplaylist": True,
        "max_filesize": 80 * 1024 * 1024,
        "quiet": True,
        "no_warnings": True,
        "socket_timeout": 25,
    }

    with yt_dlp.YoutubeDL(ydl_opts) as ydl:
        info = ydl.extract_info(url, download=True)
        if not info:
            raise RuntimeError("Could not extract video metadata from URL.")
        if "entries" in info and info["entries"]:
            info = info["entries"][0]

    # Locate the downloaded file
    mp4_path = dest_dir / f"{feed_id}.mp4"
    if not mp4_path.exists():
        matches = list(dest_dir.glob(f"{feed_id}.*"))
        if not matches:
            raise RuntimeError("Video download completed but output file was not found.")
        mp4_path = matches[0]

    raw_uploader = (
        info.get("uploader_id")
        or info.get("channel")
        or info.get("uploader")
        or info.get("creator")
        or "creator"
    )
    handle = "@" + re.sub(r"[^a-zA-Z0-9._]", "", str(raw_uploader).lstrip("@"))[:28]
    if handle == "@":
        handle = "@creator"

    views = int(info.get("view_count") or 0)
    likes = int(info.get("like_count") or 0)
    shares = int(info.get("repost_count") or max(0, likes // 8))
    saves = max(0, likes // 4)
    title = str(info.get("title") or info.get("description") or "Imported Reel").strip().splitlines()[0][:72]
    caption = str(info.get("description") or title).strip()[:240]

    return {
        "video_path": mp4_path,
        "title": title,
        "caption": caption,
        "creator": handle,
        "creator_name": str(info.get("uploader") or handle.lstrip("@"))[:40],
        "platform": _detect_platform(url),
        "webpage_url": str(info.get("webpage_url") or url),
        "views": views if views > 0 else 15000,
        "likes": likes if likes > 0 else 1800,
        "shares": shares if shares > 0 else 240,
        "saves": saves if saves > 0 else 450,
        "duration": float(info.get("duration") or 0.0),
    }
