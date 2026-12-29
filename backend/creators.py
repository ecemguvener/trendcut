import re
import threading
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
from typing import Any, Dict, List, Optional, Tuple

import yt_dlp
from yt_dlp.networking.impersonate import ImpersonateTarget

from config import FEED_DIR
from db import get_conn, utc_now
from url_importer import SkippedDownloadError

_HANDLE_RE = re.compile(r"^[A-Za-z0-9._]+$")
_INSTAGRAM_RE = re.compile(r"(?:https?://)?(?:www\.)?instagram\.com/([^/?#\s)]+)", re.I)
_MARKDOWN_RE = re.compile(r"\[([^\]]+)\]\((https?://[^)]+)\)", re.I)
_SKIPPED_PATHS = {"reels", "reel", "p", "tv", "explore", "stories", "accounts"}

pull_status: Dict[str, Any] = {
    "running": False,
    "total": 0,
    "done": 0,
    "imported": 0,
    "skipped": 0,
    "current_handle": None,
    "errors": [],
    "started_at": None,
    "finished_at": None,
}
_status_lock = threading.Lock()


def parse_creator_list(text: str) -> List[Tuple[str, str]]:
    lines = [line.strip() for line in text.splitlines()]
    parsed: List[Tuple[str, str]] = []
    seen = set()

    def line_handle(line: str) -> Optional[Tuple[str, bool]]:
        markdown = _MARKDOWN_RE.search(line)
        candidate = markdown.group(1) if markdown else line
        is_explicit = bool(markdown)
        if markdown:
            instagram_match = _INSTAGRAM_RE.search(markdown.group(2))
            if instagram_match:
                candidate = instagram_match.group(1)
            else:
                candidate = markdown.group(1)
        else:
            instagram_match = _INSTAGRAM_RE.search(line)
            if instagram_match:
                candidate = instagram_match.group(1)
                is_explicit = True
            else:
                candidate = line.strip()
                if candidate.startswith("@"):
                    candidate = candidate[1:]
                    is_explicit = True

        candidate = candidate.strip().strip("/").split("/", 1)[0]
        if not candidate or not _HANDLE_RE.fullmatch(candidate):
            return None
        if candidate.lower() in _SKIPPED_PATHS:
            return None
        return candidate.lower(), is_explicit

    index = 0
    while index < len(lines):
        line = lines[index]
        if not line:
            index += 1
            continue
        found = line_handle(line)
        if not found:
            index += 1
            continue

        handle, explicit = found
        if handle in seen:
            index += 1
            continue

        display_name = handle
        if index + 1 < len(lines) and lines[index + 1]:
            next_found = line_handle(lines[index + 1])
            next_line = lines[index + 1]
            is_display_text = not next_found or (
                explicit and not next_found[1]
            )
            if is_display_text:
                display_name = next_line[:80]
                index += 1

        parsed.append((handle, display_name))
        seen.add(handle)
        index += 1
    return parsed


def _extract_profile_info(url: str, playlistend: int = 1) -> Dict[str, Any]:
    options: Dict[str, Any] = {
        "extract_flat": True,
        "playlistend": playlistend,
        "quiet": True,
        "no_warnings": True,
        "socket_timeout": 20,
        "impersonate": ImpersonateTarget.from_str("chrome"),
    }
    with yt_dlp.YoutubeDL(options) as ydl:
        info = ydl.extract_info(url, download=False)
    return info or {}


def _extract_profile_entries(url: str, playlistend: int = 1) -> List[Dict[str, Any]]:
    return list(_extract_profile_info(url, playlistend).get("entries") or [])


def resolve_sources(handle: str) -> Dict[str, Optional[str]]:
    sources: Dict[str, Optional[str]] = {
        "youtube_url": None,
        "tiktok_url": None,
        "avatar_url": None,
    }
    clean_handle = handle.strip().lstrip("@").lower()

    tiktok_url = f"https://www.tiktok.com/@{clean_handle}"
    try:
        tiktok_info = _extract_profile_info(tiktok_url, playlistend=1)
        if tiktok_info.get("entries"):
            sources["tiktok_url"] = tiktok_url
            sources["avatar_url"] = (
                tiktok_info.get("uploader_thumbnail")
                or tiktok_info.get("channel_thumbnail")
                or tiktok_info.get("thumbnail")
            )
    except Exception:
        pass

    variants = [
        clean_handle,
        clean_handle.replace(".", ""),
        clean_handle.replace(".", "_"),
        clean_handle.rstrip("_"),
        f"{clean_handle}_",
    ]
    seen = set()
    for variant in variants:
        if not variant or variant in seen:
            continue
        seen.add(variant)
        youtube_url = f"https://www.youtube.com/@{variant}/shorts"
        try:
            youtube_info = _extract_profile_info(youtube_url, playlistend=1)
            if youtube_info.get("entries"):
                sources["youtube_url"] = youtube_url
                sources["avatar_url"] = (
                    youtube_info.get("uploader_thumbnail")
                    or youtube_info.get("channel_thumbnail")
                    or youtube_info.get("thumbnail")
                    or sources["avatar_url"]
                )
                break
        except Exception:
            continue
    return sources


def get_pull_status() -> Dict[str, Any]:
    with _status_lock:
        return {**pull_status, "errors": list(pull_status["errors"])}


def _add_error(message: str) -> None:
    with _status_lock:
        pull_status["errors"].append(message[:220])


def _set_status(**values: Any) -> None:
    with _status_lock:
        pull_status.update(values)


def _increment_status(name: str) -> None:
    with _status_lock:
        pull_status[name] = int(pull_status.get(name) or 0) + 1


def _pull_thread(handles: Optional[List[str]], per_creator: int) -> None:
    conn = None
    try:
        conn = get_conn()
        if handles is None:
            handles = [
                row["handle"]
                for row in conn.execute(
                    "SELECT handle FROM creators ORDER BY display_name"
                ).fetchall()
            ]
            _set_status(total=len(handles))
        unresolved = [
            row["handle"]
            for row in conn.execute(
                f"SELECT handle FROM creators WHERE resolved = 0 AND handle IN ({','.join('?' for _ in handles)})",
                handles,
            ).fetchall()
        ] if handles else []

        with ThreadPoolExecutor(max_workers=8) as executor:
            resolved_sources = list(executor.map(resolve_sources, unresolved))
        for handle, sources in zip(unresolved, resolved_sources):
            conn.execute(
                """
                UPDATE creators
                SET youtube_url = ?, tiktok_url = ?, avatar_url = ?, resolved = 1
                WHERE handle = ?
                """,
                (
                    sources["youtube_url"],
                    sources["tiktok_url"],
                    sources["avatar_url"],
                    handle,
                ),
            )
        conn.commit()

        for handle in handles:
            _set_status(current_handle=f"@{handle}")
            creator = conn.execute(
                "SELECT * FROM creators WHERE handle = ?", (handle,)
            ).fetchone()
            if not creator:
                _add_error(f"@{handle}: creator not found")
                _set_status(done=get_pull_status()["done"] + 1)
                continue

            source_urls = list(
                dict.fromkeys(
                    url
                    for url in (creator["tiktok_url"], creator["youtube_url"])
                    if url
                )
            )
            if not source_urls:
                _set_status(done=get_pull_status()["done"] + 1)
                continue

            added_for_creator = 0
            for source_url in source_urls:
                if added_for_creator >= per_creator:
                    break
                try:
                    entries = _extract_profile_entries(
                        source_url, playlistend=per_creator + 4
                    )
                except Exception as exc:
                    _add_error(f"@{handle}: {str(exc) or type(exc).__name__}")
                    continue

                for entry in entries:
                    if added_for_creator >= per_creator:
                        break
                    duration = entry.get("duration")
                    try:
                        if duration is not None and float(duration) > 90:
                            continue
                    except (TypeError, ValueError):
                        pass

                    video_id = str(entry.get("id") or "")
                    entry_url = entry.get("webpage_url") or entry.get("url")
                    if source_url.startswith("https://www.tiktok.com/"):
                        if entry_url and str(entry_url).startswith(("http://", "https://")):
                            video_url = str(entry_url)
                        elif video_id:
                            video_url = f"https://www.tiktok.com/@{handle}/video/{video_id}"
                        else:
                            continue
                    else:
                        if entry_url and str(entry_url).startswith(("http://", "https://")):
                            video_url = str(entry_url)
                        elif video_id:
                            video_url = f"https://www.youtube.com/shorts/{video_id}"
                        else:
                            continue

                    try:
                        from main import _import_single_public_url

                        imported = _import_single_public_url(
                            conn,
                            video_url,
                            "My Creators",
                            utc_now(),
                            creator_override=f"@{handle}",
                            creator_name_override=creator["display_name"] or handle,
                        )
                        if imported:
                            added_for_creator += 1
                            _set_status(imported=get_pull_status()["imported"] + 1)
                    except SkippedDownloadError:
                        _increment_status("skipped")
                    except Exception as exc:
                        _add_error(f"@{handle}: {str(exc) or type(exc).__name__}")

            conn.execute(
                "UPDATE creators SET last_pulled_at = ? WHERE handle = ?",
                (utc_now(), handle),
            )
            conn.commit()
            _set_status(done=get_pull_status()["done"] + 1)

    except Exception as exc:
        _add_error(f"Pull job: {str(exc) or type(exc).__name__}")
    finally:
        if conn is not None:
            conn.close()
        try:
            train_from_worker()
        except Exception as exc:
            _add_error(f"Trend model: {str(exc) or type(exc).__name__}")
        _set_status(
            running=False,
            current_handle=None,
            finished_at=datetime.now(timezone.utc).isoformat(),
        )


def train_from_worker() -> None:
    from trend_model import train_trend_model

    train_trend_model()


def start_pull(handles: Optional[List[str]], per_creator: int) -> bool:
    with _status_lock:
        if pull_status["running"]:
            return False

        if handles is None:
            selected = None
        else:
            selected = list(dict.fromkeys(handle.strip().lstrip("@").lower() for handle in handles))

        pull_status.update(
            {
                "running": True,
                "total": len(selected) if selected is not None else 0,
                "done": 0,
                "imported": 0,
                "skipped": 0,
                "current_handle": None,
                "errors": [],
                "started_at": datetime.now(timezone.utc).isoformat(),
                "finished_at": None,
            }
        )
    thread = threading.Thread(target=_pull_thread, args=(selected, per_creator), daemon=True)
    thread.start()
    return True
