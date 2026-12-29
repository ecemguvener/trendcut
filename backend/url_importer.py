from pathlib import Path
from typing import Any, Dict, List
from datetime import datetime, timezone
import re

import yt_dlp

from video_engine import probe_media


class SkippedDownloadError(RuntimeError):
    pass


def _remove_download_files(dest_dir: Path, feed_id: str) -> None:
    for path in dest_dir.glob(f"{feed_id}.*"):
        path.unlink(missing_ok=True)


def _ensure_video_stream(path: Path, dest_dir: Path, feed_id: str) -> None:
    try:
        has_video = bool(probe_media(path).get("video_codec"))
    except Exception:
        _remove_download_files(dest_dir, feed_id)
        raise
    if not has_video:
        _remove_download_files(dest_dir, feed_id)
        raise SkippedDownloadError("Downloaded media has no video stream.")


def _is_skippable_download_error(exc: Exception) -> bool:
    message = str(exc).casefold()
    return any(
        marker in message
        for marker in (
            "this video is not available",
            "this video is unavailable",
            "requested format is not available",
            "no video formats found",
        )
    )


TRENDING_CREATOR_CHANNELS: Dict[str, List[str]] = {
    "AI & Coding": [
        "https://www.youtube.com/@Fireship/shorts",
        "https://www.youtube.com/@NetworkChuck/shorts",
    ],
    "Motivation": [
        "https://www.youtube.com/@AlexHormozi/shorts",
        "https://www.youtube.com/@chriswillx/shorts",
    ],
    "Content Creation": [
        "https://www.youtube.com/@aliabdaal/shorts",
        "https://www.youtube.com/@colinandsamir/shorts",
    ],
    "Hardware & Silicon": [
        "https://www.youtube.com/@mkbhd/shorts",
        "https://www.youtube.com/@Dave2D/shorts",
    ],
}


def discover_trending_urls(niche: str = "All", creator_handle: str = "", limit: int = 4) -> List[Dict[str, str]]:
    """Fetch real public vertical Short URLs from top creators (or a user-specified @handle) without login."""
    sources: List[tuple[str, str]] = []
    clean_handle = creator_handle.strip().lstrip("@")
    if clean_handle:
        sources.append((niche if niche != "All" else "External Import", f"https://www.youtube.com/@{clean_handle}/shorts"))
    elif niche in TRENDING_CREATOR_CHANNELS:
        for url in TRENDING_CREATOR_CHANNELS[niche]:
            sources.append((niche, url))
    else:
        for cat, urls in TRENDING_CREATOR_CHANNELS.items():
            sources.append((cat, urls[0]))

    results: List[Dict[str, str]] = []
    per_source = max(1, (limit + len(sources) - 1) // max(1, len(sources)))
    ydl_opts: Dict[str, Any] = {
        "extract_flat": True,
        "playlistend": per_source + 2,
        "quiet": True,
        "no_warnings": True,
        "socket_timeout": 20,
    }
    with yt_dlp.YoutubeDL(ydl_opts) as ydl:
        for cat, channel_url in sources:
            try:
                info = ydl.extract_info(channel_url, download=False)
                entries = (info or {}).get("entries") or []
                added = 0
                for e in entries:
                    vid_id = e.get("id")
                    if not vid_id:
                        continue
                    results.append({
                        "url": f"https://www.youtube.com/shorts/{vid_id}",
                        "niche": cat,
                    })
                    added += 1
                    if added >= per_source or len(results) >= limit:
                        break
            except Exception:
                continue
            if len(results) >= limit:
                break
    return results[:limit]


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
        "format": "bv*+ba/b[vcodec!=none]",
        "merge_output_format": "mp4",
        "noplaylist": True,
        "max_filesize": 80 * 1024 * 1024,
        "quiet": True,
        "no_warnings": True,
        "socket_timeout": 25,
    }

    try:
        with yt_dlp.YoutubeDL(ydl_opts) as ydl:
            info = ydl.extract_info(url, download=True)
            if not info:
                raise RuntimeError("Could not extract video metadata from URL.")
            if "entries" in info and info["entries"]:
                info = info["entries"][0]
    except Exception as exc:
        if _is_skippable_download_error(exc):
            _remove_download_files(dest_dir, feed_id)
            raise SkippedDownloadError("Video is unavailable or has no video format.") from exc
        raise

    # Locate the downloaded file
    mp4_path = dest_dir / f"{feed_id}.mp4"
    if not mp4_path.exists():
        matches = list(dest_dir.glob(f"{feed_id}.*"))
        if not matches:
            raise RuntimeError("Video download completed but output file was not found.")
        mp4_path = matches[0]

    _ensure_video_stream(mp4_path, dest_dir, feed_id)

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
    shares = int(info.get("repost_count") or info.get("share_count") or 0)
    saves = int(info.get("save_count") or info.get("collect_count") or 0)
    published_at = None
    timestamp = info.get("timestamp")
    if timestamp:
        try:
            published_at = datetime.fromtimestamp(
                float(timestamp), timezone.utc
            ).isoformat()
        except (TypeError, ValueError, OSError):
            published_at = None
    if not published_at and info.get("upload_date"):
        try:
            published_at = datetime.strptime(
                str(info["upload_date"]), "%Y%m%d"
            ).replace(tzinfo=timezone.utc).isoformat()
        except (TypeError, ValueError):
            published_at = None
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
        "views": views,
        "likes": likes,
        "shares": shares,
        "saves": saves,
        "duration": float(info.get("duration") or 0.0),
        "published_at": published_at,
    }
