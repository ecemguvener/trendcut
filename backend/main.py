import copy
import json
import math
import re
import shutil
import statistics
import tempfile
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, List, Literal, Optional
from urllib.parse import unquote, urlsplit

import numpy as np
from fastapi import FastAPI, File, Form, HTTPException, Request, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, RedirectResponse, Response
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel

from config import (
    AUDIO_DIR,
    DATA_DIR,
    EXPORTS_DIR,
    FEED_DIR,
    FILTER_PRESETS,
    FONTS,
    MEDIA_DIR,
    THUMBS_DIR,
)
from db import (
    derive_feed_tags,
    get_conn,
    init_db,
    row_to_feed_dict,
    row_to_media_dict,
    row_to_project_dict,
    seed_db_if_empty,
    utc_now,
)
from creators import get_pull_status, parse_creator_list, start_pull
from instagram_oauth import (
    build_login_url,
    disconnect_instagram,
    get_instagram_status,
    handle_oauth_callback,
    save_instagram_config,
    sync_instagram_reels,
)
from semantic import (
    best_zero_shot_label,
    embed_texts,
    ensure_media_vectors,
    ensure_scene_vectors,
    extract_video_frame as extract_semantic_frame,
    embed_images,
    get_scene_vector,
    normalize,
    search_media_vectors,
    start_feed_tagging,
    start_media_embedding,
    start_semantic_background,
)
from trend_model import get_trend_model_state, train_trend_model
from url_importer import discover_trending_urls, download_video_from_url
from video_engine import (
    analyze_visual_tags,
    detect_beat_drop,
    detect_scene_cuts,
    extract_audio_from_video,
    extract_frame_strip,
    generate_thumbnail,
    image_quality,
    is_rapid_cut,
    make_contact_sheet,
    mark_beat_drop,
    probe_media,
    probe_render_output,
    render_image_preview,
    render_project_to_mp4,
    extract_video_frame,
)

app = FastAPI(title="TrendCut API", version="1.0.0")

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

app.mount("/static", StaticFiles(directory=str(DATA_DIR)), name="static")


@app.on_event("startup")
def on_startup() -> None:
    init_db()
    seed_db_if_empty()
    conn = get_conn()
    for row in conn.execute(
        "SELECT id, title, caption, niche FROM feed_videos"
    ).fetchall():
        conn.execute(
            "UPDATE feed_videos SET tags_json = ? WHERE id = ?",
            (
                json.dumps(
                    derive_feed_tags(row["title"], row["caption"], row["niche"])
                ),
                row["id"],
            ),
        )
    rows = conn.execute(
        "SELECT id, file_path, tags_json FROM media_assets WHERE kind = 'user' AND media_type = 'image'"
    ).fetchall()
    for row in rows:
        tags = json.loads(row["tags_json"])
        if any(tag in tags for tag in ("sharp", "blurry", "low-res")):
            continue
        quality = image_quality(Path(row["file_path"]))
        if quality["short_side"] < 720:
            tags.append("low-res")
        if quality["sharpness"] < 60:
            tags.append("blurry")
        else:
            tags.append("sharp")
        conn.execute(
            "UPDATE media_assets SET tags_json = ? WHERE id = ?",
            (json.dumps(list(dict.fromkeys(tags))), row["id"]),
        )
    conn.commit()
    conn.close()
    train_trend_model()
    start_semantic_background()
    start_feed_tagging()


def _get_audio_map(conn) -> Dict[str, Dict[str, Any]]:
    rows = conn.execute("SELECT * FROM audio_tracks ORDER BY created_at DESC").fetchall()
    return {
        r["id"]: {
            "id": r["id"],
            "title": r["title"],
            "artist": r["artist"],
            "bpm": r["bpm"],
            "mood": r["mood"],
            "duration": r["duration"],
            "file_path": r["file_path"],
            "url": r["url"],
        }
        for r in rows
    }


@app.get("/api/health")
def health() -> Dict[str, str]:
    return {"status": "ok"}


@app.get("/api/fonts/{font_id}")
def serve_font(font_id: str):
    font = FONTS.get(font_id)
    if not font:
        raise HTTPException(status_code=404, detail="Font not found")
    path = Path(font["path"])
    if not path.exists():
        raise HTTPException(status_code=404, detail="Font file missing")
    return FileResponse(path, media_type="font/ttf")


@app.get("/api/config")
def get_config() -> Dict[str, Any]:
    return {
        "fonts": list(FONTS.values()),
        "filters": list(FILTER_PRESETS.values()),
        "niches": [
            "All",
            "My Creators",
            "AI & Coding",
            "Motivation",
            "Content Creation",
            "Hardware & Silicon",
            "External Import",
        ],
    }


def _creator_list(conn) -> List[Dict[str, Any]]:
    rows = conn.execute(
        """
        SELECT c.handle, c.display_name, c.instagram_url, c.youtube_url, c.tiktok_url,
               c.resolved, c.last_pulled_at, c.avatar_url,
               COUNT(f.id) AS video_count, COALESCE(SUM(f.views), 0) AS total_views
        FROM creators c
        LEFT JOIN feed_videos f ON lower(f.creator) = lower('@' || c.handle)
            AND COALESCE(f.hidden, 0) = 0
        GROUP BY c.handle
        ORDER BY c.display_name COLLATE NOCASE
        """
    ).fetchall()
    creators = []
    for row in rows:
        creator = dict(row)
        videos = conn.execute(
            """
            SELECT niche, thumb_url FROM feed_videos
            WHERE lower(creator) = lower(?) AND COALESCE(hidden, 0) = 0
            ORDER BY created_at DESC
            """,
            ("@" + row["handle"],),
        ).fetchall()
        creator["cover_url"] = videos[0]["thumb_url"] if videos else ""
        creator["avatar_url"] = creator.get("avatar_url") or creator["cover_url"]
        niche_counts: Dict[str, int] = {}
        for video in videos:
            niche = str(video["niche"] or "").strip()
            if niche:
                niche_counts[niche] = niche_counts.get(niche, 0) + 1
        creator["niche_tags"] = [
            niche for niche, _ in sorted(niche_counts.items(), key=lambda item: (-item[1], item[0]))[:3]
        ]
        creators.append(creator)
    return creators


@app.get("/api/creators")
def list_creators() -> Dict[str, Any]:
    conn = get_conn()
    creators = _creator_list(conn)
    conn.close()
    return {"creators": creators}


class CreatorImportPayload(BaseModel):
    text: str
    per_creator: int = 12


@app.post("/api/creators/import")
def import_creators(payload: CreatorImportPayload) -> Dict[str, Any]:
    parsed = parse_creator_list(payload.text)
    conn = get_conn()
    added_handles: List[str] = []
    now = utc_now()
    for handle, display_name in parsed:
        existing = conn.execute(
            "SELECT handle FROM creators WHERE handle = ?", (handle,)
        ).fetchone()
        if not existing:
            added_handles.append(handle)
        conn.execute(
            """
            INSERT INTO creators (handle, display_name, instagram_url, created_at)
            VALUES (?, ?, ?, ?)
            ON CONFLICT(handle) DO UPDATE SET
                display_name = CASE
                    WHEN excluded.display_name IS NOT NULL AND excluded.display_name != ''
                    THEN excluded.display_name ELSE creators.display_name END,
                instagram_url = COALESCE(creators.instagram_url, excluded.instagram_url)
            """,
            (handle, display_name, f"https://www.instagram.com/{handle}/", now),
        )
    conn.commit()
    creators = _creator_list(conn)
    conn.close()
    pull_started = start_pull(added_handles or None, max(1, min(12, int(payload.per_creator))))
    return {
        "added": len(added_handles),
        "total": len(creators),
        "creators": creators,
        "pull_started": pull_started,
    }


class CreatorPullPayload(BaseModel):
    handle: Optional[str] = None
    per_creator: int = 12


@app.post("/api/creators/pull")
def pull_creators(payload: CreatorPullPayload) -> Dict[str, Any]:
    per_creator = max(1, min(12, int(payload.per_creator)))
    handles = None
    if payload.handle:
        handle = payload.handle.strip().lstrip("@").lower()
        conn = get_conn()
        exists = conn.execute("SELECT 1 FROM creators WHERE handle = ?", (handle,)).fetchone()
        conn.close()
        if not exists:
            raise HTTPException(status_code=404, detail=f"Creator @{handle} was not found")
        handles = [handle]
    if not start_pull(handles, per_creator):
        raise HTTPException(status_code=409, detail="A creator pull is already running")
    return get_pull_status()


@app.get("/api/creators/pull/status")
def creator_pull_status() -> Dict[str, Any]:
    return get_pull_status()


@app.delete("/api/creators/{handle}")
def delete_creator(handle: str) -> Dict[str, str]:
    conn = get_conn()
    conn.execute("DELETE FROM creators WHERE handle = ?", (handle.lstrip("@").lower(),))
    conn.commit()
    conn.close()
    return {"deleted": handle}


@app.get("/api/creators/{handle}")
def get_creator(handle: str) -> Dict[str, Any]:
    clean_handle = handle.strip().lstrip("@").lower()
    conn = get_conn()
    creator = next(
        (item for item in _creator_list(conn) if item["handle"].lower() == clean_handle),
        None,
    )
    if creator is None:
        conn.close()
        raise HTTPException(status_code=404, detail="Creator not found")
    audio_map = _get_audio_map(conn)
    rows = conn.execute(
        "SELECT * FROM feed_videos WHERE lower(creator) = lower(?) AND COALESCE(hidden, 0) = 0 ORDER BY created_at DESC",
        ("@" + clean_handle,),
    ).fetchall()
    conn.close()
    return {"creator": creator, "items": [row_to_feed_dict(row, audio_map) for row in rows]}


# ---------------------------------------------------------------------------
# FEED & INTERACTIONS
# ---------------------------------------------------------------------------


def _feed_time(value: Any) -> datetime:
    if not value:
        return datetime.now(timezone.utc)
    try:
        parsed = datetime.fromisoformat(str(value).replace("Z", "+00:00"))
        return parsed.replace(tzinfo=timezone.utc) if parsed.tzinfo is None else parsed
    except (TypeError, ValueError):
        return datetime.now(timezone.utc)


def _minmax(values: List[float]) -> List[float]:
    if not values:
        return []
    low, high = min(values), max(values)
    if high <= low:
        return [0.0] * len(values)
    return [(value - low) / (high - low) for value in values]


def _suggested_feed_items(rows: List[Any], audio_map: Dict[str, Dict[str, Any]]) -> List[Dict[str, Any]]:
    now = datetime.now(timezone.utc)
    reach = [math.log10(max(0, int(row["views"] or 0)) + 1) for row in rows]
    engagement = [
        min(
            0.25,
            max(
                0.0,
                (int(row["likes"] or 0) + 2 * int(row["shares"] or 0) + 2 * int(row["saves"] or 0))
                / max(int(row["views"] or 0), 1),
            ),
        )
        for row in rows
    ]
    ages = [
        max(0.0, (now - _feed_time(row["published_at"] or row["created_at"])).total_seconds() / 86400)
        for row in rows
    ]
    normalized_reach = _minmax(reach)
    normalized_engagement = _minmax(engagement)
    items = []
    for index, row in enumerate(rows):
        item = row_to_feed_dict(row, audio_map)
        item["feed_score"] = round(
            0.55 * normalized_reach[index]
            + 0.30 * normalized_engagement[index]
            + 0.15 * math.exp(-ages[index] / 30.0),
            8,
        )
        items.append(item)
    return sorted(items, key=lambda item: (-item["feed_score"], item["id"]))


@app.get("/api/feed")
def list_feed(
    niche: Optional[str] = None,
    sort: str = "suggested",
    creator: Optional[str] = None,
) -> Dict[str, Any]:
    conn = get_conn()
    audio_map = _get_audio_map(conn)
    query = """
        SELECT f.* FROM feed_videos f
        WHERE COALESCE(f.hidden, 0) = 0 AND (
            EXISTS (
                SELECT 1 FROM creators c
                WHERE lower(c.handle) = lower(trim(substr(f.creator, 2)))
            )
            OR f.user_imported = 1
            OR f.source_platform = 'Instagram Reels'
        )
    """
    params: List[Any] = []
    if niche and niche != "All":
        query += " AND f.niche = ?"
        params.append(niche)
    if creator:
        query += " AND lower(f.creator) = lower(?)"
        params.append("@" + creator.strip().lstrip("@"))

    if sort in {"following", "newest"}:
        query += " ORDER BY f.created_at DESC"
    elif sort == "views":
        query += " ORDER BY f.views DESC"

    rows = conn.execute(query, params).fetchall()
    conn.close()
    if sort not in {"following", "newest", "views"}:
        return {"items": _suggested_feed_items(rows, audio_map)}
    return {"items": [row_to_feed_dict(r, audio_map) for r in rows]}


class InteractPayload(BaseModel):
    action: str  # like | save | share | view


@app.post("/api/feed/{video_id}/interact")
def interact_feed(video_id: str, payload: InteractPayload) -> Dict[str, Any]:
    conn = get_conn()
    row = conn.execute("SELECT * FROM feed_videos WHERE id = ?", (video_id,)).fetchone()
    if not row:
        conn.close()
        raise HTTPException(status_code=404, detail="Feed video not found")

    action = payload.action.lower()
    if action == "like":
        if row["user_liked"]:
            conn.execute(
                "UPDATE feed_videos SET user_liked = 0, likes = MAX(0, likes - 1) WHERE id = ?",
                (video_id,),
            )
        else:
            conn.execute(
                "UPDATE feed_videos SET user_liked = 1, likes = likes + 1 WHERE id = ?",
                (video_id,),
            )
    elif action == "save":
        if row["user_saved"]:
            conn.execute(
                "UPDATE feed_videos SET user_saved = 0, saves = MAX(0, saves - 1) WHERE id = ?",
                (video_id,),
            )
        else:
            conn.execute(
                "UPDATE feed_videos SET user_saved = 1, saves = saves + 1 WHERE id = ?",
                (video_id,),
            )
    elif action == "share":
        conn.execute("UPDATE feed_videos SET shares = shares + 1 WHERE id = ?", (video_id,))
    elif action == "view":
        conn.execute("UPDATE feed_videos SET views = views + 1 WHERE id = ?", (video_id,))
    else:
        conn.close()
        raise HTTPException(status_code=400, detail="Unsupported action")

    conn.commit()
    conn.close()

    # Retrain lightweight model so user interactions immediately inform trend ranking
    model_state = train_trend_model()

    conn = get_conn()
    audio_map = _get_audio_map(conn)
    updated = conn.execute("SELECT * FROM feed_videos WHERE id = ?", (video_id,)).fetchone()
    conn.close()
    return {"item": row_to_feed_dict(updated, audio_map), "trend_model": model_state}


@app.delete("/api/feed/{video_id}")
def remove_feed_item(video_id: str) -> Dict[str, str]:
    conn = get_conn()
    row = conn.execute(
        "SELECT video_url, thumb_url FROM feed_videos WHERE id = ?", (video_id,)
    ).fetchone()
    if not row:
        conn.close()
        raise HTTPException(status_code=404, detail="Feed video not found")
    referenced = conn.execute(
        "SELECT 1 FROM projects WHERE source_template_id = ? LIMIT 1", (video_id,)
    ).fetchone()
    if not referenced:
        for directory, url in ((FEED_DIR, row["video_url"]), (THUMBS_DIR, row["thumb_url"])):
            path = (directory / Path(urlsplit(str(url)).path).name).resolve()
            try:
                path.relative_to(directory.resolve())
            except ValueError:
                continue
            path.unlink(missing_ok=True)
    has_scene_embeddings = conn.execute(
        "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'scene_embeddings'"
    ).fetchone()
    if has_scene_embeddings:
        conn.execute("DELETE FROM scene_embeddings WHERE feed_id = ?", (video_id,))
    conn.execute("DELETE FROM feed_videos WHERE id = ?", (video_id,))
    conn.commit()
    conn.close()
    return {"deleted": video_id}


class DiscoverTrendingPayload(BaseModel):
    niche: str = "All"
    creator_handle: str = ""
    limit: int = 4


def _import_single_public_url(
    conn,
    url: str,
    niche: str,
    now: str,
    creator_override: Optional[str] = None,
    creator_name_override: Optional[str] = None,
) -> Optional[Dict[str, Any]]:
    youtube_id = re.search(r"(?:/shorts/|/embed/|[?&]v=)([A-Za-z0-9_-]{11})(?:[?&#/]|$)", url)
    tiktok_id = re.search(r"/video/(\d+)", url)
    platform_video_id = youtube_id.group(1) if youtube_id else (tiktok_id.group(1) if tiktok_id else None)
    if platform_video_id:
        existing = conn.execute(
            "SELECT id FROM feed_videos WHERE source_url LIKE ?",
            (f"%{platform_video_id}%",),
        ).fetchone()
    else:
        existing = conn.execute(
            "SELECT id FROM feed_videos WHERE source_url = ?",
            (url,),
        ).fetchone()
    if existing:
        return None

    feed_id = f"feed_{uuid.uuid4().hex[:8]}"
    final_video_path = FEED_DIR / f"{feed_id}.mp4"
    thumb_path = THUMBS_DIR / f"{feed_id}.jpg"

    dl = download_video_from_url(url, FEED_DIR, feed_id)
    downloaded_path = Path(dl["video_path"])
    if downloaded_path != final_video_path:
        shutil.move(str(downloaded_path), str(final_video_path))

    slots = detect_scene_cuts(final_video_path, max_slots=48)
    generate_thumbnail(final_video_path, thumb_path, "video")

    audio_map = _get_audio_map(conn)
    extracted_audio_id = next(iter(audio_map.keys()))
    extracted_audio = AUDIO_DIR / f"audio_{feed_id}.m4a"
    if extract_audio_from_video(final_video_path, extracted_audio):
        extracted_audio_id = f"audio_{feed_id}"
        a_meta = probe_media(extracted_audio)
        conn.execute(
            """
            INSERT INTO audio_tracks (id, title, artist, bpm, mood, duration, file_path, url, created_at)
            VALUES (?, ?, ?, 124, 'extracted', ?, ?, ?, ?)
            """,
            (
                extracted_audio_id,
                f"{dl['platform']}: {dl['title'][:24]}",
                dl["creator"],
                float(a_meta.get("duration") or 10.0),
                str(extracted_audio),
                f"/static/audio/{extracted_audio.name}",
                now,
            ),
        )

    total_dur = round(sum(float(s["duration"]) for s in slots), 2)
    is_flash = is_rapid_cut(slots)
    font_id = "condensed-bold" if is_flash else "clean-sans-bold"
    filter_preset = "none"
    overlays = []
    if is_flash:
        overlays.append(
            {
                "id": "txt_1",
                "text": dl["title"][:44],
                "start": 0.0,
                "end": total_dur,
                "font_id": font_id,
                "font_size": 34,
                "color": "#FFFFFF",
                "bg_color": "none",
                "y_pct": 48,
            }
        )

    conn.execute(
        """
        INSERT INTO feed_videos
        (id, creator, creator_name, niche, source_platform, source_url, title, caption,
         video_url, thumb_url, audio_id, filter_preset, font_id, slots_json, text_overlays_json,
         views, likes, shares, saves, tags_json, completion_rate, velocity_24h, trend_score, created_at, published_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0.88, 0.90, 86.0, ?, ?)
        """,
        (
            feed_id,
            creator_override if creator_override is not None else dl["creator"],
            creator_name_override if creator_name_override is not None else dl["creator_name"],
            niche,
            dl["platform"],
            dl["webpage_url"],
            dl["title"],
            dl["caption"],
            f"/static/feed/{final_video_path.name}",
            f"/static/thumbs/{thumb_path.name}",
            extracted_audio_id,
            filter_preset,
            font_id,
            json.dumps(slots),
            json.dumps(overlays),
            dl["views"],
            dl["likes"],
            dl["shares"],
            dl["saves"],
            json.dumps(derive_feed_tags(dl["title"], dl["caption"], niche)),
            now,
            dl.get("published_at") or now,
        ),
    )
    conn.commit()
    start_feed_tagging([feed_id])
    return {"id": feed_id, "title": dl["title"]}


@app.post("/api/feed/discover")
def discover_trending_feed(payload: DiscoverTrendingPayload) -> Dict[str, Any]:
    """Pull real trending vertical videos from top creators (no Instagram OAuth required)."""
    limit = max(1, min(6, int(payload.limit or 4)))
    candidates = discover_trending_urls(
        niche=payload.niche,
        creator_handle=payload.creator_handle,
        limit=limit + 2,
    )
    if not candidates:
        raise HTTPException(
            status_code=400,
            detail="Could not find public Shorts for that creator or niche. Try another @handle or paste a Reel URL directly.",
        )

    now = utc_now()
    conn = get_conn()
    imported_ids: List[str] = []
    for cand in candidates:
        if len(imported_ids) >= limit:
            break
        try:
            res = _import_single_public_url(conn, cand["url"], cand["niche"], now)
            if res:
                imported_ids.append(res["id"])
        except Exception:
            continue
    conn.close()

    model_state = train_trend_model()
    conn = get_conn()
    audio_map = _get_audio_map(conn)
    items = []
    for fid in imported_ids:
        row = conn.execute("SELECT * FROM feed_videos WHERE id = ?", (fid,)).fetchone()
        if row:
            items.append(row_to_feed_dict(row, audio_map))
    conn.close()
    return {"items": items, "imported_count": len(items), "trend_model": model_state}


@app.post("/api/feed/import")
async def import_external_template(
    title: str = Form(""),
    creator: str = Form(""),
    niche: str = Form("External Import"),
    source_platform: str = Form("Instagram Reels"),
    source_url: str = Form(""),
    font_id: str = Form("condensed-bold"),
    filter_preset: str = Form("cyber-dark"),
    audio_id: str = Form("track_cyber_pulse"),
    hook_text: str = Form(""),
    file: Optional[UploadFile] = File(None),
) -> Dict[str, Any]:
    feed_id = f"feed_{uuid.uuid4().hex[:8]}"
    now = utc_now()
    conn = get_conn()
    audio_map = _get_audio_map(conn)

    if font_id not in FONTS:
        font_id = "condensed-bold"
    if filter_preset not in FILTER_PRESETS:
        filter_preset = "cyber-dark"
    if audio_id not in audio_map:
        audio_id = next(iter(audio_map.keys()))

    final_video_path = FEED_DIR / f"{feed_id}.mp4"
    thumb_path = THUMBS_DIR / f"{feed_id}.jpg"
    extracted_audio_id = audio_id
    views = likes = shares = saves = 0
    published_at = now
    final_title = title.strip()
    final_creator = creator.strip()
    final_platform = source_platform
    final_caption = f"Imported from {source_platform}. Ready to auto-remix with your vault media."

    if file and file.filename:
        ext = Path(file.filename).suffix.lower() or ".mp4"
        raw_path = FEED_DIR / f"{feed_id}_raw{ext}"
        with raw_path.open("wb") as f:
            shutil.copyfileobj(file.file, f)
        try:
            slots = detect_scene_cuts(raw_path, max_slots=48)
            extracted_audio = AUDIO_DIR / f"audio_{feed_id}.m4a"
            if extract_audio_from_video(raw_path, extracted_audio):
                extracted_audio_id = f"audio_{feed_id}"
                a_meta = probe_media(extracted_audio)
                conn.execute(
                    """
                    INSERT INTO audio_tracks (id, title, artist, bpm, mood, duration, file_path, url, created_at)
                    VALUES (?, ?, ?, 124, 'extracted', ?, ?, ?, ?)
                    """,
                    (
                        extracted_audio_id,
                        f"Extracted: {(final_title or file.filename)[:28]}",
                        final_creator or "@creator",
                        float(a_meta.get("duration") or 10.0),
                        str(extracted_audio),
                        f"/static/audio/{extracted_audio.name}",
                        now,
                    ),
                )
            shutil.move(str(raw_path), str(final_video_path))
            generate_thumbnail(final_video_path, thumb_path, "video")
        except Exception as exc:
            raw_path.unlink(missing_ok=True)
            conn.close()
            raise HTTPException(status_code=400, detail=f"Failed to analyze uploaded video: {exc}")
    elif source_url.strip():
        # Real video download via yt-dlp (supports public Instagram Reels, TikTok, YouTube Shorts)
        try:
            dl = download_video_from_url(source_url.strip(), FEED_DIR, feed_id)
        except Exception as exc:
            conn.close()
            raise HTTPException(
                status_code=400,
                detail=(
                    f"Could not download video from that URL ({str(exc)[:180]}). "
                    "Make sure the link is a public Instagram Reel, TikTok, or YouTube Short — "
                    "or switch to 'Upload Reference Video' to drop the .mp4 directly."
                ),
            )

        downloaded_path = Path(dl["video_path"])
        if downloaded_path != final_video_path:
            shutil.move(str(downloaded_path), str(final_video_path))

        final_title = final_title or dl["title"]
        final_creator = final_creator or dl["creator"]
        final_platform = dl["platform"]
        final_caption = dl["caption"]
        views, likes, shares, saves = dl["views"], dl["likes"], dl["shares"], dl["saves"]
        published_at = dl.get("published_at") or now

        slots = detect_scene_cuts(final_video_path, max_slots=48)
        generate_thumbnail(final_video_path, thumb_path, "video")
        extracted_audio = AUDIO_DIR / f"audio_{feed_id}.m4a"
        if extract_audio_from_video(final_video_path, extracted_audio):
            extracted_audio_id = f"audio_{feed_id}"
            a_meta = probe_media(extracted_audio)
            conn.execute(
                """
                INSERT INTO audio_tracks (id, title, artist, bpm, mood, duration, file_path, url, created_at)
                VALUES (?, ?, ?, 124, 'extracted', ?, ?, ?, ?)
                """,
                (
                    extracted_audio_id,
                    f"{final_platform}: {final_title[:24]}",
                    final_creator,
                    float(a_meta.get("duration") or 10.0),
                    str(extracted_audio),
                    f"/static/audio/{extracted_audio.name}",
                    now,
                ),
            )
    else:
        conn.close()
        raise HTTPException(
            status_code=400,
            detail="Provide a public Instagram/TikTok/YouTube URL or upload a reference video file.",
        )

    final_title = final_title or "Imported Reel Template"
    clean_creator = (final_creator or "@creator").strip()
    if not clean_creator.startswith("@"):
        clean_creator = "@" + clean_creator

    # Build editable text overlays aligned to detected scene cuts
    total_dur = round(sum(float(s["duration"]) for s in slots), 2)
    is_flash_montage = is_rapid_cut(slots)
    overlays = []

    if is_flash_montage:
        # Vision-board flash montage: single persistent centered clean white caption across the whole reel
        filter_preset = "none"
        font_id = "condensed-bold"
        caption_text = hook_text.strip() or "Work hard so 2027\nlooks like this"
        overlays.append(
            {
                "id": "txt_1",
                "text": caption_text,
                "start": 0.0,
                "end": total_dur,
                "font_id": font_id,
                "font_size": 34,
                "color": "#FFFFFF",
                "bg_color": "none",
                "y_pct": 48,
            }
        )

    conn.execute(
        """
        INSERT INTO feed_videos
        (id, creator, creator_name, niche, source_platform, source_url, title, caption,
         video_url, thumb_url, audio_id, filter_preset, font_id, slots_json, text_overlays_json,
         views, likes, shares, saves, tags_json, user_imported, published_at, completion_rate, velocity_24h, trend_score, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, 0.88, 0.90, 86.0, ?)
        """,
        (
            feed_id,
            clean_creator,
            clean_creator.lstrip("@").replace(".", " ").title(),
            niche,
            final_platform,
            source_url.strip(),
            final_title,
            final_caption,
            f"/static/feed/{final_video_path.name}",
            f"/static/thumbs/{thumb_path.name}",
            extracted_audio_id,
            filter_preset,
            font_id,
            json.dumps(slots),
            json.dumps(overlays),
            views,
            likes,
            shares,
            saves,
            json.dumps(derive_feed_tags(final_title, final_caption, niche)),
            published_at,
            now,
        ),
    )
    conn.commit()
    conn.close()
    start_feed_tagging([feed_id])

    model_state = train_trend_model()

    conn = get_conn()
    audio_map = _get_audio_map(conn)
    row = conn.execute("SELECT * FROM feed_videos WHERE id = ?", (feed_id,)).fetchone()
    conn.close()
    return {"item": row_to_feed_dict(row, audio_map), "trend_model": model_state}


# ---------------------------------------------------------------------------
# OFFICIAL INSTAGRAM OAUTH & REELS SYNC
# ---------------------------------------------------------------------------


def _request_origin(request: Request) -> str:
    proto = request.headers.get("x-forwarded-proto") or request.url.scheme
    host = request.headers.get("x-forwarded-host") or request.headers.get("host") or request.url.netloc
    return f"{proto}://{host}"


class InstagramConfigPayload(BaseModel):
    app_id: str
    app_secret: str = ""
    redirect_uri: str = ""


@app.get("/api/instagram/status")
def instagram_status(request: Request) -> Dict[str, Any]:
    return get_instagram_status(_request_origin(request))


@app.post("/api/instagram/config")
def instagram_save_config(payload: InstagramConfigPayload, request: Request) -> Dict[str, Any]:
    redirect = payload.redirect_uri.strip() or f"{_request_origin(request)}/api/instagram/callback"
    save_instagram_config(payload.app_id, payload.app_secret, redirect)
    return get_instagram_status(_request_origin(request))


@app.get("/api/instagram/login")
def instagram_login(request: Request) -> Dict[str, str]:
    try:
        url = build_login_url(_request_origin(request))
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    return {"auth_url": url}


@app.get("/api/instagram/callback")
async def instagram_callback(
    request: Request,
    code: Optional[str] = None,
    state: Optional[str] = None,
    error: Optional[str] = None,
    error_description: Optional[str] = None,
):
    if error:
        return RedirectResponse(url=f"/?ig_error={error_description or error}")
    if not code or not state:
        return RedirectResponse(url="/?ig_error=missing_code_or_state")
    try:
        await handle_oauth_callback(code, state, _request_origin(request))
        return RedirectResponse(url="/?ig_connected=1")
    except Exception as exc:
        return RedirectResponse(url=f"/?ig_error={str(exc)[:180]}")


@app.post("/api/instagram/sync")
async def instagram_sync() -> Dict[str, Any]:
    try:
        return await sync_instagram_reels(limit=12)
    except Exception as exc:
        raise HTTPException(status_code=400, detail=str(exc))


@app.post("/api/instagram/disconnect")
def instagram_disconnect(request: Request) -> Dict[str, Any]:
    disconnect_instagram()
    return get_instagram_status(_request_origin(request))


# ---------------------------------------------------------------------------
# BRAND KIT (Personal Font, Colors & Sizing)
# ---------------------------------------------------------------------------


class BrandKitPayload(BaseModel):
    font_id: str = "clean-sans-bold"
    text_color: str = "#FFFFFF"
    bg_color: str = "#09090D"
    font_size: int = 46
    apply_by_default: bool = False
    stroke_enabled: bool = False
    stroke_color: str = "#000000"


def _get_brand_kit_dict(conn) -> Dict[str, Any]:
    row = conn.execute("SELECT * FROM brand_kit WHERE id = 1").fetchone()
    if not row:
        return {
            "font_id": "clean-sans-bold",
            "text_color": "#FFFFFF",
            "bg_color": "#09090D",
            "font_size": 46,
            "apply_by_default": False,
            "stroke_enabled": False,
            "stroke_color": "#000000",
        }
    return {
        "font_id": row["font_id"],
        "text_color": row["text_color"],
        "bg_color": row["bg_color"],
        "font_size": int(row["font_size"]),
        "apply_by_default": bool(row["apply_by_default"]),
        "stroke_enabled": bool(row["stroke_enabled"]),
        "stroke_color": row["stroke_color"],
    }


@app.get("/api/brand-kit")
def read_brand_kit() -> Dict[str, Any]:
    conn = get_conn()
    kit = _get_brand_kit_dict(conn)
    conn.close()
    return kit


@app.put("/api/brand-kit")
def save_brand_kit(payload: BrandKitPayload) -> Dict[str, Any]:
    now = utc_now()
    conn = get_conn()
    conn.execute(
        """
        INSERT INTO brand_kit
            (id, font_id, text_color, bg_color, font_size, apply_by_default, stroke_enabled, stroke_color, updated_at)
        VALUES (1, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
            font_id = excluded.font_id,
            text_color = excluded.text_color,
            bg_color = excluded.bg_color,
            font_size = excluded.font_size,
            apply_by_default = excluded.apply_by_default,
            stroke_enabled = excluded.stroke_enabled,
            stroke_color = excluded.stroke_color,
            updated_at = excluded.updated_at
        """,
        (
            payload.font_id,
            payload.text_color,
            payload.bg_color,
            max(24, min(76, int(payload.font_size))),
            1 if payload.apply_by_default else 0,
            1 if payload.stroke_enabled else 0,
            payload.stroke_color,
            now,
        ),
    )
    conn.commit()
    kit = _get_brand_kit_dict(conn)
    conn.close()
    return kit


# ---------------------------------------------------------------------------
# TREND MODEL
# ---------------------------------------------------------------------------


@app.get("/api/trend-model")
def read_trend_model() -> Dict[str, Any]:
    return get_trend_model_state()


@app.post("/api/trend-model/train")
def retrain_trend_model() -> Dict[str, Any]:
    return train_trend_model()


# ---------------------------------------------------------------------------
# MEDIA VAULT & AUDIO LIBRARY
# ---------------------------------------------------------------------------


@app.get("/api/media")
def list_media() -> Dict[str, Any]:
    conn = get_conn()
    rows = conn.execute("SELECT * FROM media_assets ORDER BY is_sample ASC, created_at DESC").fetchall()
    conn.close()
    return {"items": [row_to_media_dict(r) for r in rows]}


@app.get("/api/media/search")
def search_media(q: str = "", limit: int = 40) -> Dict[str, Any]:
    query = q.strip()
    limit = max(1, min(40, int(limit)))
    conn = get_conn()
    rows = conn.execute(
        """
        SELECT * FROM media_assets
        WHERE kind = 'user' AND is_sample = 0
        ORDER BY created_at DESC
        """
    ).fetchall()
    items = [row_to_media_dict(row) for row in rows]
    if not query:
        conn.close()
        return {"items": [], "engine": "clip"}

    text_vectors = embed_texts([query])
    media_vectors = ensure_media_vectors(conn, items) if text_vectors is not None else None
    if text_vectors is not None and media_vectors is not None:
        ranked = search_media_vectors(conn, text_vectors[0])
        by_id = {item["id"]: item for item in items}
        results = []
        for media_id, score in ranked:
            item = by_id.get(media_id)
            if item:
                results.append({**item, "score": round(score, 3)})
        conn.commit()
        conn.close()
        return {"items": results[:limit], "engine": "clip"}

    lowered = query.lower()
    matches = [
        {**item, "score": 0.0}
        for item in items
        if lowered in item["title"].lower()
        or lowered in item["media_type"].lower()
        or any(lowered in tag.lower() for tag in item["tags"])
    ]
    conn.close()
    return {"items": matches[:limit], "engine": "fallback"}


@app.post("/api/media/upload")
async def upload_media(
    files: List[UploadFile] = File(...),
    tags: str = Form(""),
) -> Dict[str, Any]:
    tag_list = [t.strip().lower() for t in re.split(r"[,#\s]+", tags) if t.strip()]
    created = []
    now = utc_now()
    conn = get_conn()

    for up in files:
        if not up.filename:
            continue
        ext = Path(up.filename).suffix.lower()
        if ext not in {
            ".jpg",
            ".jpeg",
            ".png",
            ".webp",
            ".gif",
            ".bmp",
            ".mp4",
            ".mov",
            ".webm",
            ".m4v",
            ".mkv",
            ".avi",
        }:
            continue
        media_id = f"media_{uuid.uuid4().hex[:8]}"
        dest = MEDIA_DIR / f"{media_id}{ext}"
        with dest.open("wb") as f:
            shutil.copyfileobj(up.file, f)

        try:
            meta = probe_media(dest)
            thumb = THUMBS_DIR / f"{media_id}.jpg"
            generate_thumbnail(dest, thumb, meta["media_type"])
        except Exception:
            dest.unlink(missing_ok=True)
            continue

        stem = Path(up.filename).stem.replace("_", " ").replace("-", " ").strip()
        visual_tags = analyze_visual_tags(thumb, meta)
        if meta["media_type"] == "image":
            quality = image_quality(dest)
            if quality["short_side"] < 720:
                visual_tags.append("low-res")
            if quality["sharpness"] < 60:
                visual_tags.append("blurry")
            else:
                visual_tags.append("sharp")
        auto_tags = list(
            dict.fromkeys(
                tag_list
                + [w.lower() for w in stem.split() if len(w) > 2][:4]
                + visual_tags
            )
        )
        conn.execute(
            """
            INSERT INTO media_assets
            (id, title, media_type, tags_json, duration, width, height, file_path, url, thumb_url, is_sample, kind, created_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 'user', ?)
            """,
            (
                media_id,
                stem[:48] or media_id,
                meta["media_type"],
                json.dumps(auto_tags),
                meta["duration"],
                meta["width"],
                meta["height"],
                str(dest),
                f"/static/media/{dest.name}",
                f"/static/thumbs/{thumb.name}",
                now,
            ),
        )
        row = conn.execute("SELECT * FROM media_assets WHERE id = ?", (media_id,)).fetchone()
        created.append(row_to_media_dict(row))

    conn.commit()
    conn.close()
    if not created:
        raise HTTPException(status_code=400, detail="No supported photo/video files were uploaded.")
    start_media_embedding([item["id"] for item in created])
    return {"items": created}


@app.delete("/api/media/{media_id}")
def delete_media(media_id: str) -> Dict[str, Any]:
    conn = get_conn()
    row = conn.execute("SELECT * FROM media_assets WHERE id = ?", (media_id,)).fetchone()
    if not row:
        conn.close()
        raise HTTPException(status_code=404, detail="Media asset not found")
    if row["is_sample"]:
        conn.close()
        raise HTTPException(status_code=400, detail="Built-in sample assets cannot be deleted.")
    Path(row["file_path"]).unlink(missing_ok=True)
    conn.execute("DELETE FROM media_embeddings WHERE media_id = ?", (media_id,))
    conn.execute("DELETE FROM media_assets WHERE id = ?", (media_id,))
    conn.commit()
    conn.close()
    return {"deleted": media_id}


@app.get("/api/audio")
def list_audio() -> Dict[str, Any]:
    conn = get_conn()
    audio_map = _get_audio_map(conn)
    conn.close()
    return {"items": list(audio_map.values())}


@app.post("/api/audio/upload")
async def upload_audio(
    file: UploadFile = File(...),
    title: str = Form(""),
    artist: str = Form("Custom Audio"),
    bpm: int = Form(120),
) -> Dict[str, Any]:
    ext = Path(file.filename or "audio.mp3").suffix.lower()
    if ext not in {".mp3", ".wav", ".m4a", ".aac", ".ogg"}:
        raise HTTPException(status_code=400, detail="Unsupported audio format.")
    audio_id = f"audio_{uuid.uuid4().hex[:8]}"
    dest = AUDIO_DIR / f"{audio_id}{ext}"
    with dest.open("wb") as f:
        shutil.copyfileobj(file.file, f)
    meta = probe_media(dest)
    now = utc_now()
    clean_title = title.strip() or Path(file.filename or audio_id).stem
    conn = get_conn()
    conn.execute(
        """
        INSERT INTO audio_tracks (id, title, artist, bpm, mood, duration, file_path, url, created_at)
        VALUES (?, ?, ?, ?, 'custom', ?, ?, ?, ?)
        """,
        (
            audio_id,
            clean_title[:48],
            artist.strip() or "Custom",
            max(60, min(200, int(bpm))),
            float(meta.get("duration") or 12.0),
            str(dest),
            f"/static/audio/{dest.name}",
            now,
        ),
    )
    conn.commit()
    audio_map = _get_audio_map(conn)
    conn.close()
    return {"item": audio_map[audio_id]}


# ---------------------------------------------------------------------------
# AUTO-CREATOR & VIDEO PROJECTS EDITOR
# ---------------------------------------------------------------------------


def _ensure_template_media(conn, feed_row) -> str:
    media_id = f"tplsrc_{feed_row['id']}"
    video_url = str(feed_row["video_url"])
    video_path = unquote(urlsplit(video_url).path)

    if video_path.startswith("/static/"):
        relative_path = Path(video_path.removeprefix("/static/"))
        source_path = (DATA_DIR / relative_path).resolve()
        try:
            source_path.relative_to(DATA_DIR.resolve())
        except ValueError as exc:
            raise ValueError("Template video URL points outside the static data directory") from exc
    elif Path(video_path).is_absolute() and Path(video_path).is_file():
        source_path = Path(video_path).resolve()
    else:
        source_path = (FEED_DIR / Path(video_path).name).resolve()

    if not source_path.is_file():
        raise ValueError(f"Template video file not found: {source_path}")
    metadata = probe_media(source_path)
    if metadata["media_type"] != "video":
        raise ValueError("Template source is not a video")

    conn.execute(
        """
        INSERT OR IGNORE INTO media_assets
        (id, title, media_type, tags_json, duration, width, height, file_path,
         url, thumb_url, is_sample, kind, created_at)
        VALUES (?, ?, 'video', ?, ?, ?, ?, ?, ?, ?, 1, 'template', ?)
        """,
        (
            media_id,
            f"Original: {feed_row['title'][:40]}",
            json.dumps(["original"]),
            metadata["duration"],
            metadata["width"],
            metadata["height"],
            str(source_path),
            video_url,
            feed_row["thumb_url"],
            utc_now(),
        ),
    )
    return media_id


class AutoCreatePayload(BaseModel):
    template_video_id: str
    title: Optional[str] = None
    topic: Optional[str] = None
    selected_media_ids: Optional[List[str]] = None
    mode: Literal["original", "my_media"] = "original"
    prefer_user_media: bool = True
    apply_brand_kit: Optional[bool] = None


def _rapid_slot_groups(
    slots: List[Dict[str, Any]], group_count: int
) -> List[Dict[str, Any]]:
    if group_count >= len(slots):
        groups = copy.deepcopy(slots)
        for idx, slot in enumerate(groups):
            slot["_member_indices"] = [idx]
        return groups
    if group_count <= 0:
        return []
    if group_count == 1:
        group = copy.deepcopy(slots[0])
        group["label"] = "Scene 1"
        group["duration"] = sum(float(slot.get("duration", 0.0)) for slot in slots)
        group["source_start"] = float(slots[0].get("source_start", 0.0))
        group["beat_drop"] = any(slot.get("beat_drop") for slot in slots)
        group["_member_indices"] = list(range(len(slots)))
        if group["beat_drop"]:
            group["role"] = "hero"
        return [group]

    beat_idx = next(
        (idx for idx, slot in enumerate(slots) if slot.get("beat_drop")),
        None,
    )
    boundaries = [
        round(idx * len(slots) / group_count)
        for idx in range(1, group_count)
    ]
    if beat_idx is not None and beat_idx > 0 and beat_idx not in boundaries:
        replace_idx = min(
            range(len(boundaries)),
            key=lambda idx: abs(boundaries[idx] - beat_idx),
        )
        boundaries[replace_idx] = beat_idx
    boundaries = sorted(boundaries)

    starts = [0, *boundaries]
    ends = [*boundaries, len(slots)]
    grouped: List[Dict[str, Any]] = []
    for group_idx, (start, end) in enumerate(zip(starts, ends), start=1):
        members = slots[start:end]
        group = copy.deepcopy(members[0])
        group["label"] = f"Scene {group_idx}"
        group["duration"] = sum(float(slot.get("duration", 0.0)) for slot in members)
        group["source_start"] = float(members[0].get("source_start", 0.0))
        group["beat_drop"] = any(slot.get("beat_drop") for slot in members)
        group["_member_indices"] = list(range(start, end))
        if group["beat_drop"]:
            group["role"] = "hero"
        grouped.append(group)
    return grouped


def _semantic_assign_media(
    slots: List[Dict[str, Any]],
    candidates: List[Dict[str, Any]],
    slot_vectors: List[np.ndarray],
    slot_labels: List[Optional[str]],
    media_vectors: Dict[str, np.ndarray],
    rapid: bool = False,
    quality_scores: Optional[Dict[str, float]] = None,
) -> Optional[tuple[List[Dict[str, Any]], float]]:
    if not slots or not candidates or len(slot_vectors) != len(slots):
        return None

    scores = np.zeros((len(slots), len(candidates)), dtype=np.float32)
    for slot_idx, slot in enumerate(slots):
        preferred_type = slot.get("preferred_type", "any")
        for media_idx, media in enumerate(candidates):
            vectors = media_vectors.get(media["id"])
            if vectors is None or not len(vectors):
                return None
            score = float(np.max(vectors @ slot_vectors[slot_idx]))
            if preferred_type != "any" and media["media_type"] == preferred_type:
                score += 0.03
            scores[slot_idx, media_idx] = score

    if len(candidates) >= len(slots):
        from scipy.optimize import linear_sum_assignment

        rows, cols = linear_sum_assignment(-scores)
        assignments = [-1] * len(slots)
        for row_idx, media_idx in zip(rows.tolist(), cols.tolist()):
            assignments[row_idx] = media_idx
    else:
        assignments = []
        for slot_idx in range(len(slots)):
            ranked = np.argsort(scores[slot_idx])[::-1].tolist()
            previous = assignments[-1] if assignments else None
            chosen = next((idx for idx in ranked if idx != previous), ranked[0])
            assignments.append(chosen)

    if rapid:
        beat_idx = next(
            (idx for idx, slot in enumerate(slots) if slot.get("beat_drop")),
            None,
        )
        if beat_idx is not None:
            top_indices = np.argsort(scores[beat_idx])[::-1][:3].tolist()
            quality_scores = quality_scores or {}
            hero_idx = max(
                top_indices,
                key=lambda idx: quality_scores.get(candidates[idx]["id"], 0.0),
            )
            current_idx = assignments[beat_idx]
            assigned_idx = next(
                (idx for idx, media_idx in enumerate(assignments) if media_idx == hero_idx),
                None,
            )
            assignments[beat_idx] = hero_idx
            if assigned_idx is not None and assigned_idx != beat_idx:
                assignments[assigned_idx] = current_idx

    assigned = []
    assigned_scores = []
    for slot_idx, media_idx in enumerate(assignments):
        if media_idx < 0:
            return None
        slot = copy.deepcopy(slots[slot_idx])
        media = candidates[media_idx]
        slot["media_id"] = media["id"]
        slot["trim_start"] = 0.0
        slot["match_score"] = round(float(scores[slot_idx, media_idx]), 3)
        if slot_idx < len(slot_labels) and slot_labels[slot_idx]:
            slot["match_label"] = slot_labels[slot_idx]
        slot.pop("_member_indices", None)
        assigned.append(slot)
        assigned_scores.append(float(scores[slot_idx, media_idx]))
    return assigned, float(np.mean(assigned_scores))


def _rapid_quality_candidates(
    candidates: List[Dict[str, Any]],
) -> tuple[List[Dict[str, Any]], int, Dict[str, float]]:
    quality: Dict[str, Dict[str, Any]] = {}
    image_scores: List[float] = []
    for candidate in candidates:
        if candidate["media_type"] != "image":
            continue
        measured = image_quality(Path(candidate["file_path"]))
        score = float(measured["sharpness"]) * int(measured["short_side"])
        quality[candidate["id"]] = measured
        image_scores.append(score)

    video_score = statistics.median(image_scores) if image_scores else 0.0
    scores: Dict[str, float] = {}
    keep: List[Dict[str, Any]] = []
    for candidate in candidates:
        if candidate["media_type"] == "image":
            measured = quality[candidate["id"]]
            score = float(measured["sharpness"]) * int(measured["short_side"])
            is_low_quality = (
                int(measured["short_side"]) < 720
                or float(measured["sharpness"]) < 60
            )
        else:
            score = float(video_score)
            is_low_quality = False
        scores[candidate["id"]] = score
        if not is_low_quality:
            keep.append(candidate)

    dropped = len(candidates) - len(keep)
    if not keep:
        return candidates, 0, scores
    return keep, dropped, scores


def _pick_media_for_slots(
    slots: List[Dict[str, Any]],
    candidates: List[Dict[str, Any]],
    niche_keywords: List[str],
    prefer_user_media: bool,
) -> List[Dict[str, Any]]:
    used_counts: Dict[str, int] = {}
    assigned_slots = []

    for slot in slots:
        pref = slot.get("preferred_type", "any")
        role = (slot.get("role") or "").lower()
        slot_dur = float(slot.get("duration", 1.8))

        best = None
        best_score = -1e9
        for cand in candidates:
            score = 0.0
            if prefer_user_media and not cand["is_sample"]:
                score += 60.0
            if pref == "any" or cand["media_type"] == pref:
                score += 22.0
            elif pref == "video" and cand["media_type"] == "image":
                score += 6.0
            if cand["media_type"] == "video" and cand["duration"] >= slot_dur:
                score += 8.0
            tags = set(cand.get("tags", []))
            if role and role in tags:
                score += 12.0
            score += 4.0 * len(tags.intersection(niche_keywords))
            # Strongly encourage variety across slots
            score -= 35.0 * used_counts.get(cand["id"], 0)

            if score > best_score:
                best_score = score
                best = cand

        chosen = best or candidates[0]
        used_counts[chosen["id"]] = used_counts.get(chosen["id"], 0) + 1
        new_slot = copy.deepcopy(slot)
        new_slot["media_id"] = chosen["id"]
        new_slot["trim_start"] = 0.0
        assigned_slots.append(new_slot)

    return assigned_slots


@app.post("/api/projects/auto-create")
def auto_create_project(payload: AutoCreatePayload) -> Dict[str, Any]:
    conn = get_conn()
    tpl_row = conn.execute(
        "SELECT * FROM feed_videos WHERE id = ?", (payload.template_video_id,)
    ).fetchone()
    if not tpl_row:
        conn.close()
        raise HTTPException(status_code=404, detail="Template video not found")

    try:
        template_media_id = _ensure_template_media(conn, tpl_row)
    except (OSError, RuntimeError, ValueError) as exc:
        conn.close()
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    template_media = conn.execute(
        "SELECT * FROM media_assets WHERE id = ?", (template_media_id,)
    ).fetchone()
    template_duration = float(template_media["duration"] or 0.0)
    template_path = Path(template_media["file_path"])
    tpl_slots = json.loads(tpl_row["slots_json"])
    needs_redetection = (
        not tpl_slots
        or any(
            not isinstance(slot, dict) or "source_start" not in slot
            for slot in tpl_slots
        )
        or sum(float(slot.get("duration", 0.0)) for slot in tpl_slots)
        < template_duration - 0.5
    )
    if needs_redetection:
        try:
            tpl_slots = detect_scene_cuts(template_path, max_slots=48)
        except Exception as exc:
            conn.close()
            raise HTTPException(
                status_code=500, detail=f"Could not detect source scenes: {exc}"
            ) from exc
        conn.execute(
            "UPDATE feed_videos SET slots_json = ? WHERE id = ?",
            (json.dumps(tpl_slots), tpl_row["id"]),
        )

    rapid_template = is_rapid_cut(tpl_slots)
    if rapid_template and any("beat_drop" not in slot for slot in tpl_slots):
        tpl_slots = mark_beat_drop(tpl_slots, template_path)
        conn.execute(
            "UPDATE feed_videos SET slots_json = ? WHERE id = ?",
            (json.dumps(tpl_slots), tpl_row["id"]),
        )
    beat_drop_time = detect_beat_drop(template_path) if rapid_template else None
    template_slot_count = len(tpl_slots)

    all_media_rows = conn.execute(
        "SELECT * FROM media_assets ORDER BY is_sample ASC, created_at DESC"
    ).fetchall()
    all_media = [row_to_media_dict(r) for r in all_media_rows]
    available_media = [item for item in all_media if item["kind"] != "template"]
    tpl_overlays = json.loads(tpl_row["text_overlays_json"])

    niche_keywords = [
        w.lower()
        for w in re.split(r"[^a-zA-Z0-9]+", f"{tpl_row['niche']} {tpl_row['title']} {payload.topic or ''}")
        if len(w) > 2
    ]

    rapid_info: Optional[Dict[str, Any]] = None
    matching_info: Optional[Dict[str, Any]] = None
    assigned_slots: Optional[List[Dict[str, Any]]] = None
    ordered_selected: List[Dict[str, Any]] = []
    candidates = available_media

    if payload.mode == "my_media":
        if not available_media:
            conn.close()
            raise HTTPException(status_code=400, detail="Media Vault is empty. Upload photos or videos first.")

        if rapid_template:
            user_media = [item for item in available_media if not item["is_sample"]]
            if payload.selected_media_ids:
                by_id = {item["id"]: item for item in user_media}
                seen_ids = set()
                ordered_selected = []
                for media_id in payload.selected_media_ids:
                    item = by_id.get(media_id)
                    if item and media_id not in seen_ids:
                        ordered_selected.append(item)
                        seen_ids.add(media_id)
                candidates = ordered_selected
            else:
                candidates = user_media
            if not candidates:
                conn.close()
                raise HTTPException(
                    status_code=400,
                    detail="Upload your own photos or videos first — rapid-cut reels use your real media only.",
                )

            candidates, dropped_low_quality, quality_scores = _rapid_quality_candidates(candidates)
            group_count = min(len(candidates), len(tpl_slots))
            assigned_source_slots = _rapid_slot_groups(tpl_slots, group_count)
            conn.commit()
            scene_data = ensure_scene_vectors(
                conn,
                tpl_row["id"],
                template_path,
                tpl_slots,
                tpl_overlays,
            )
            media_vectors = ensure_media_vectors(conn, candidates)
            if scene_data and media_vectors:
                base_vectors, _ = scene_data
                group_vectors = [
                    normalize(
                        np.mean(
                            np.stack([base_vectors[idx] for idx in slot["_member_indices"]]),
                            axis=0,
                        )
                    )
                    for slot in assigned_source_slots
                ]
                group_labels = [best_zero_shot_label(vector) for vector in group_vectors]
                semantic_result = _semantic_assign_media(
                    assigned_source_slots,
                    candidates,
                    group_vectors,
                    group_labels,
                    media_vectors,
                    rapid=True,
                    quality_scores=quality_scores,
                )
                if semantic_result:
                    assigned_slots, average_score = semantic_result
                    matching_info = {
                        "engine": "clip",
                        "avg_score": round(average_score, 3),
                    }

            if assigned_slots is None:
                used_items = candidates[:group_count]
                beat_slot_idx = next(
                    (
                        idx
                        for idx, slot in enumerate(assigned_source_slots)
                        if slot.get("beat_drop")
                    ),
                    None,
                )
                if beat_slot_idx is not None and used_items:
                    hero = max(used_items, key=lambda item: quality_scores.get(item["id"], 0.0))
                    remaining = [item for item in used_items if item["id"] != hero["id"]]
                    assigned_items: List[Dict[str, Any]] = []
                    remaining_idx = 0
                    for idx in range(len(assigned_source_slots)):
                        if idx == beat_slot_idx:
                            assigned_items.append(hero)
                        else:
                            assigned_items.append(remaining[remaining_idx])
                            remaining_idx += 1
                else:
                    assigned_items = used_items

                assigned_slots = []
                for idx, (slot, item) in enumerate(zip(assigned_source_slots, assigned_items)):
                    source_start = float(slot.get("source_start", 0.0))
                    new_slot = copy.deepcopy(slot)
                    new_slot.pop("_member_indices", None)
                    new_slot.update(
                        {
                            "label": f"Scene {idx + 1}",
                            "original_media_id": template_media_id,
                            "original_trim_start": source_start,
                            "media_id": item["id"],
                            "trim_start": 0.0,
                            "fit": "cover",
                            "motion": "static",
                        }
                    )
                    assigned_slots.append(new_slot)
                matching_info = {"engine": "fallback", "avg_score": 0.0}

            for idx, slot in enumerate(assigned_slots):
                source_start = float(assigned_source_slots[idx].get("source_start", 0.0))
                slot.update(
                    {
                        "label": f"Scene {idx + 1}",
                        "original_media_id": template_media_id,
                        "original_trim_start": source_start,
                        "fit": "cover",
                        "motion": "static",
                    }
                )
                slot.pop("_member_indices", None)
            rapid_info = {
                "used": group_count,
                "slots": len(assigned_slots),
                "merged": len(assigned_slots) < template_slot_count,
                "dropped_low_quality": dropped_low_quality,
                "beat_drop": round(beat_drop_time, 3) if beat_drop_time is not None else None,
            }
        else:
            if payload.selected_media_ids:
                by_id = {item["id"]: item for item in available_media}
                seen_ids = set()
                ordered_selected = []
                for media_id in payload.selected_media_ids:
                    item = by_id.get(media_id)
                    if item and media_id not in seen_ids:
                        ordered_selected.append(item)
                        seen_ids.add(media_id)
            candidates = ordered_selected or available_media
            source_slots = []
            for idx, slot in enumerate(tpl_slots):
                source_slot = copy.deepcopy(slot)
                source_slot.update(
                    {
                        "label": f"Scene {idx + 1}",
                        "original_media_id": template_media_id,
                        "original_trim_start": float(slot.get("source_start", 0.0)),
                    }
                )
                source_slots.append(source_slot)

            conn.commit()
            scene_data = ensure_scene_vectors(
                conn,
                tpl_row["id"],
                template_path,
                tpl_slots,
                tpl_overlays,
            )
            media_vectors = ensure_media_vectors(conn, candidates)
            if scene_data and media_vectors:
                base_vectors, scene_labels = scene_data
                semantic_result = _semantic_assign_media(
                    source_slots,
                    candidates,
                    base_vectors,
                    scene_labels,
                    media_vectors,
                )
                if semantic_result:
                    assigned_slots, average_score = semantic_result
                    for idx, slot in enumerate(assigned_slots):
                        slot["original_media_id"] = template_media_id
                        slot["original_trim_start"] = float(
                            source_slots[idx]["original_trim_start"]
                        )
                    matching_info = {
                        "engine": "clip",
                        "avg_score": round(average_score, 3),
                    }
            if assigned_slots is None:
                if ordered_selected:
                    assigned_slots = []
                    for idx, slot in enumerate(source_slots):
                        chosen = ordered_selected[idx % len(ordered_selected)]
                        new_slot = copy.deepcopy(slot)
                        new_slot["media_id"] = chosen["id"]
                        new_slot["trim_start"] = 0.0
                        assigned_slots.append(new_slot)
                else:
                    assigned_slots = _pick_media_for_slots(
                        slots=source_slots,
                        candidates=candidates,
                        niche_keywords=niche_keywords,
                        prefer_user_media=payload.prefer_user_media,
                    )
                matching_info = {"engine": "fallback", "avg_score": 0.0}

    if payload.mode == "original":
        assigned_slots = []
        for slot in tpl_slots:
            new_slot = copy.deepcopy(slot)
            new_slot.update(
                {
                    "media_id": template_media_id,
                    "trim_start": float(slot["source_start"]),
                    "fit": "cover",
                    "motion": "static",
                }
            )
            assigned_slots.append(new_slot)

    # Preserve exact fonts, sizes, colors, pill styles & timings; optionally apply Brand Kit
    overlays = [] if payload.mode == "original" else copy.deepcopy(tpl_overlays)
    if payload.mode == "my_media":
        brand_kit = _get_brand_kit_dict(conn)
        use_brand = (
            payload.apply_brand_kit
            if payload.apply_brand_kit is not None
            else bool(brand_kit.get("apply_by_default"))
        )
        if use_brand:
            for ov in overlays:
                ov["font_id"] = brand_kit["font_id"]
                ov["color"] = brand_kit["text_color"]
                ov["bg_color"] = brand_kit["bg_color"]
                ov["font_size"] = brand_kit["font_size"]
                ov["stroke_enabled"] = brand_kit["stroke_enabled"]
                ov["stroke_color"] = brand_kit["stroke_color"]

        if payload.topic and payload.topic.strip() and overlays:
            overlays[0]["text"] = payload.topic.strip().upper()[:46]

    project_id = f"proj_{uuid.uuid4().hex[:8]}"
    now = utc_now()
    default_title = (
        f"Edit: {tpl_row['title']}"
        if payload.mode == "original"
        else (
            f"{payload.topic.strip()} — Remix"
            if payload.topic and payload.topic.strip()
            else f"Remix: {tpl_row['title']}"
        )
    )
    proj_title = (payload.title or "").strip() or default_title

    project_filter = (
        "none"
        if payload.mode == "original"
        else "warm-film"
        if rapid_template
        else tpl_row["filter_preset"]
    )
    conn.execute(
        """
        INSERT INTO projects
        (id, title, source_template_id, source_template_title, audio_id, audio_volume,
         filter_preset, slots_json, text_overlays_json, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, 0.85, ?, ?, ?, ?, ?)
        """,
        (
            project_id,
            proj_title[:72],
            tpl_row["id"],
            tpl_row["title"],
            tpl_row["audio_id"],
            project_filter,
            json.dumps(assigned_slots),
            json.dumps(overlays),
            now,
            now,
        ),
    )
    conn.commit()
    row = conn.execute("SELECT * FROM projects WHERE id = ?", (project_id,)).fetchone()
    conn.close()
    response = {"project": row_to_project_dict(row)}
    if rapid_info is not None:
        response["rapid_cut"] = rapid_info
    if matching_info is not None:
        response["matching"] = matching_info
    return response


@app.get("/api/projects/{project_id}/slots/{slot_idx}/matches")
def match_media_to_slot(project_id: str, slot_idx: int, limit: int = 12) -> Dict[str, Any]:
    limit = max(1, min(12, int(limit)))
    conn = get_conn()
    project = conn.execute(
        "SELECT * FROM projects WHERE id = ?", (project_id,)
    ).fetchone()
    if not project:
        conn.close()
        raise HTTPException(status_code=404, detail="Project not found")
    slots = json.loads(project["slots_json"])
    if slot_idx < 0 or slot_idx >= len(slots):
        conn.close()
        raise HTTPException(status_code=404, detail="Project scene not found")
    slot = slots[slot_idx]
    feed_row = conn.execute(
        "SELECT * FROM feed_videos WHERE id = ?", (project["source_template_id"],)
    ).fetchone()
    if not feed_row:
        conn.close()
        raise HTTPException(status_code=404, detail="Template scene not found")

    original_id = slot.get("original_media_id")
    source_media = (
        conn.execute("SELECT * FROM media_assets WHERE id = ?", (original_id,)).fetchone()
        if original_id
        else None
    )
    if not source_media or source_media["media_type"] != "video":
        current_media = (
            conn.execute(
                "SELECT * FROM media_assets WHERE id = ?", (slot.get("media_id"),)
            ).fetchone()
            if slot.get("media_id")
            else None
        )
        if current_media and current_media["kind"] == "template":
            source_media = current_media
        else:
            template_media_id = _ensure_template_media(conn, feed_row)
            source_media = conn.execute(
                "SELECT * FROM media_assets WHERE id = ?", (template_media_id,)
            ).fetchone()

    source_start = float(
        slot.get(
            "original_trim_start",
            slot.get("source_start", slot.get("trim_start", 0.0)),
        )
        or 0.0
    )
    source_time = source_start + float(slot.get("duration", 1.5)) / 2.0
    scene_vector = None
    base_slots = json.loads(feed_row["slots_json"])
    if slot_idx < len(base_slots):
        base_slot = base_slots[slot_idx]
        base_start = float(base_slot.get("source_start", 0.0))
        base_duration = float(base_slot.get("duration", 1.5))
        if (
            abs(base_start - source_start) < 0.01
            and abs(base_duration - float(slot.get("duration", 1.5))) < 0.01
        ):
            scene_vector = get_scene_vector(conn, feed_row["id"], slot_idx)

    overlays = json.loads(feed_row["text_overlays_json"])
    caption = next(
        (
            str(overlay.get("text", "")).strip()
            for overlay in overlays
            if float(overlay.get("start", 0.0))
            <= source_time
            <= float(overlay.get("end", 0.0))
            and str(overlay.get("text", "")).strip()
        ),
        "",
    )
    if scene_vector is None:
        frame = extract_semantic_frame(Path(source_media["file_path"]), source_time)
        if frame is not None:
            with tempfile.TemporaryDirectory(prefix="trendcut_match_") as tmp:
                frame_path = Path(tmp) / "scene.jpg"
                frame.save(frame_path, format="JPEG", quality=95)
                image_vectors = embed_images([frame_path])
            if image_vectors is not None and len(image_vectors):
                scene_vector = image_vectors[0]
                if caption:
                    text_vectors = embed_texts([caption])
                    if text_vectors is not None and len(text_vectors):
                        scene_vector = normalize(scene_vector + 0.35 * text_vectors[0])

    media_rows = conn.execute(
        """
        SELECT * FROM media_assets
        WHERE kind = 'user' AND is_sample = 0
        ORDER BY created_at DESC
        """
    ).fetchall()
    media = [row_to_media_dict(row) for row in media_rows]
    media_vectors = ensure_media_vectors(conn, media) if scene_vector is not None else None
    if scene_vector is not None and media_vectors is not None:
        ranked = search_media_vectors(conn, scene_vector)
        by_id = {item["id"]: item for item in media}
        results = [
            {**by_id[media_id], "score": round(score, 3)}
            for media_id, score in ranked
            if media_id in by_id
        ][:limit]
        conn.commit()
        conn.close()
        return {"items": results, "engine": "clip"}

    query = str(slot.get("match_label") or caption or slot.get("role") or "").lower()
    results = [
        {**item, "score": 0.0}
        for item in media
        if query
        and (
            query in item["title"].lower()
            or query in item["media_type"].lower()
            or any(query in tag.lower() for tag in item["tags"])
        )
    ]
    conn.close()
    return {"items": results[:limit], "engine": "fallback"}


@app.get("/api/projects")
def list_projects() -> Dict[str, Any]:
    conn = get_conn()
    rows = conn.execute("SELECT * FROM projects ORDER BY updated_at DESC").fetchall()
    conn.close()
    return {"items": [row_to_project_dict(r) for r in rows]}


def _project_with_verify(project: Dict[str, Any]) -> Dict[str, Any]:
    export_url = project.get("export_url")
    if not export_url:
        return project
    export_path = EXPORTS_DIR / Path(urlsplit(export_url).path).name
    if not export_path.is_file():
        return project
    try:
        verify = probe_render_output(export_path)
    except Exception:
        return project
    strip_path = EXPORTS_DIR / f"{export_path.stem}_strip.jpg"
    if strip_path.is_file():
        verify["strip_url"] = f"/static/exports/{strip_path.name}"
    project["verify"] = verify
    return project


@app.get("/api/projects/{project_id}")
def get_project(project_id: str) -> Dict[str, Any]:
    conn = get_conn()
    row = conn.execute("SELECT * FROM projects WHERE id = ?", (project_id,)).fetchone()
    conn.close()
    if not row:
        raise HTTPException(status_code=404, detail="Project not found")
    return {"project": _project_with_verify(row_to_project_dict(row))}


@app.get("/api/projects/{project_id}/contact-sheet")
def project_contact_sheet(project_id: str):
    conn = get_conn()
    row = conn.execute("SELECT * FROM projects WHERE id = ?", (project_id,)).fetchone()
    if not row:
        conn.close()
        raise HTTPException(status_code=404, detail="Project not found")
    project = row_to_project_dict(row)
    media_rows = conn.execute("SELECT * FROM media_assets").fetchall()
    media_lookup = {media["id"]: row_to_media_dict(media) for media in media_rows}
    conn.close()

    with tempfile.TemporaryDirectory(prefix="trendcut_contact_") as tmpdir:
        tmp = Path(tmpdir)
        frames: List[Path] = []
        labels: List[str] = []
        cursor = 0.0
        for idx, slot in enumerate(project["slots"]):
            media = media_lookup.get(slot.get("media_id"))
            if not media:
                raise HTTPException(status_code=400, detail=f"Missing media for scene {idx + 1}")
            source_path = Path(media["file_path"])
            if not source_path.is_file():
                raise HTTPException(status_code=400, detail=f"Media file missing for scene {idx + 1}")
            frame_path = tmp / f"scene_{idx + 1:03d}.jpg"
            if media["media_type"] == "image":
                render_image_preview(source_path, frame_path, slot.get("fit", "cover"))
            else:
                extract_video_frame(
                    source_path,
                    float(slot.get("trim_start", 0.0)),
                    frame_path,
                    slot.get("fit", "cover"),
                )
            frames.append(frame_path)
            end = cursor + float(slot.get("duration", 0.0))
            labels.append(
                f"Scene {idx + 1} · {cursor:.2f}–{end:.2f}s"
            )
            cursor = end
        output_path = tmp / "contact-sheet.jpg"
        make_contact_sheet(frames, output_path, labels)
        content = output_path.read_bytes()
    return Response(content=content, media_type="image/jpeg")


class ProjectUpdatePayload(BaseModel):
    title: str
    audio_id: str
    audio_volume: float = 0.85
    filter_preset: str = "cyber-dark"
    slots: List[Dict[str, Any]]
    text_overlays: List[Dict[str, Any]]


@app.put("/api/projects/{project_id}")
def update_project(project_id: str, payload: ProjectUpdatePayload) -> Dict[str, Any]:
    conn = get_conn()
    existing = conn.execute("SELECT id FROM projects WHERE id = ?", (project_id,)).fetchone()
    if not existing:
        conn.close()
        raise HTTPException(status_code=404, detail="Project not found")
    now = utc_now()
    conn.execute(
        """
        UPDATE projects
        SET title = ?, audio_id = ?, audio_volume = ?, filter_preset = ?,
            slots_json = ?, text_overlays_json = ?, updated_at = ?
        WHERE id = ?
        """,
        (
            payload.title.strip() or "Untitled Video",
            payload.audio_id,
            max(0.0, min(1.5, float(payload.audio_volume))),
            payload.filter_preset,
            json.dumps(payload.slots),
            json.dumps(payload.text_overlays),
            now,
            project_id,
        ),
    )
    conn.commit()
    row = conn.execute("SELECT * FROM projects WHERE id = ?", (project_id,)).fetchone()
    conn.close()
    return {"project": row_to_project_dict(row)}


@app.delete("/api/projects/{project_id}")
def delete_project(project_id: str) -> Dict[str, Any]:
    conn = get_conn()
    conn.execute("DELETE FROM projects WHERE id = ?", (project_id,))
    conn.commit()
    conn.close()
    return {"deleted": project_id}


@app.post("/api/projects/{project_id}/render")
def render_project(project_id: str) -> Dict[str, Any]:
    conn = get_conn()
    row = conn.execute("SELECT * FROM projects WHERE id = ?", (project_id,)).fetchone()
    if not row:
        conn.close()
        raise HTTPException(status_code=404, detail="Project not found")

    project = row_to_project_dict(row)
    media_rows = conn.execute("SELECT * FROM media_assets").fetchall()
    media_lookup = {r["id"]: row_to_media_dict(r) for r in media_rows}
    audio_map = _get_audio_map(conn)
    audio = audio_map.get(project["audio_id"])
    audio_path = Path(audio["file_path"]) if audio else None

    out_name = f"{project_id}_{uuid.uuid4().hex[:6]}.mp4"
    out_path = EXPORTS_DIR / out_name
    try:
        result = render_project_to_mp4(
            slots=project["slots"],
            text_overlays=project["text_overlays"],
            filter_preset=project["filter_preset"],
            media_lookup=media_lookup,
            audio_path=audio_path,
            audio_volume=project["audio_volume"],
            output_path=out_path,
        )
        strip_path = EXPORTS_DIR / f"{out_path.stem}_strip.jpg"
        extract_frame_strip(out_path, strip_path)
    except Exception as exc:
        conn.close()
        raise HTTPException(status_code=500, detail=f"FFmpeg render error: {exc}")

    export_url = f"/static/exports/{out_name}"
    verify = result["verify"]
    verify["strip_url"] = f"/static/exports/{strip_path.name}"
    now = utc_now()
    conn.execute(
        """
        UPDATE projects
        SET export_url = ?, export_size = ?, export_duration = ?, updated_at = ?
        WHERE id = ?
        """,
        (export_url, result["size_bytes"], result["duration"], now, project_id),
    )
    conn.commit()
    updated = conn.execute("SELECT * FROM projects WHERE id = ?", (project_id,)).fetchone()
    conn.close()
    return {
        "project": _project_with_verify(row_to_project_dict(updated)),
        "export_url": export_url,
        "duration": result["duration"],
        "size_bytes": result["size_bytes"],
        "verify": verify,
    }


@app.post("/api/projects/{project_id}/publish")
def publish_project_to_feed(
    project_id: str,
    niche: str = Form("AI & Coding"),
    creator: str = Form("@you.builds"),
) -> Dict[str, Any]:
    conn = get_conn()
    row = conn.execute("SELECT * FROM projects WHERE id = ?", (project_id,)).fetchone()
    if not row:
        conn.close()
        raise HTTPException(status_code=404, detail="Project not found")
    project = row_to_project_dict(row)
    if not project.get("export_url"):
        conn.close()
        raise HTTPException(status_code=400, detail="Export the video to MP4 first before publishing.")

    export_file = DATA_DIR / project["export_url"].lstrip("/static/")
    if not export_file.exists():
        # Try direct filename under EXPORTS_DIR
        export_file = EXPORTS_DIR / Path(project["export_url"]).name
    if not export_file.exists():
        conn.close()
        raise HTTPException(status_code=404, detail="Exported MP4 file missing.")

    feed_id = f"feed_{uuid.uuid4().hex[:8]}"
    feed_mp4 = FEED_DIR / f"{feed_id}.mp4"
    thumb_jpg = THUMBS_DIR / f"{feed_id}.jpg"
    shutil.copy2(export_file, feed_mp4)
    generate_thumbnail(feed_mp4, thumb_jpg, "video")

    font_id = (
        project["text_overlays"][0].get("font_id", "jetbrains-extrabold")
        if project["text_overlays"]
        else "jetbrains-extrabold"
    )
    now = utc_now()
    clean_creator = creator if creator.startswith("@") else f"@{creator}"
    conn.execute(
        """
        INSERT INTO feed_videos
        (id, creator, creator_name, niche, source_platform, source_url, title, caption,
         video_url, thumb_url, audio_id, filter_preset, font_id, slots_json, text_overlays_json,
         views, likes, shares, saves, tags_json, completion_rate, velocity_24h, trend_score, created_at, published_at)
        VALUES (?, ?, 'You', ?, 'Created in TrendCut', '', ?, 'Created with TrendCut Studio — ready to remix.',
                ?, ?, ?, ?, ?, ?, ?, 0, 0, 0, 0, ?, 0.91, 0.89, 88.0, ?, ?)
        """,
        (
            feed_id,
            clean_creator,
            niche,
            project["title"],
            f"/static/feed/{feed_mp4.name}",
            f"/static/thumbs/{thumb_jpg.name}",
            project["audio_id"],
            project["filter_preset"],
            font_id,
            json.dumps(project["slots"]),
            json.dumps(project["text_overlays"]),
            json.dumps(derive_feed_tags(project["title"], "Created with TrendCut Studio", niche)),
            now,
            now,
        ),
    )
    conn.commit()
    conn.close()
    start_feed_tagging([feed_id])
    model_state = train_trend_model()

    conn = get_conn()
    audio_map = _get_audio_map(conn)
    new_row = conn.execute("SELECT * FROM feed_videos WHERE id = ?", (feed_id,)).fetchone()
    conn.close()
    return {"item": row_to_feed_dict(new_row, audio_map), "trend_model": model_state}


# ---------------------------------------------------------------------------
# PRODUCTION FRONTEND STATIC SERVING (frontend/dist)
# ---------------------------------------------------------------------------

FRONTEND_DIST = Path(__file__).resolve().parent.parent / "frontend" / "dist"
if (FRONTEND_DIST / "assets").exists():
    app.mount("/assets", StaticFiles(directory=str(FRONTEND_DIST / "assets")), name="frontend_assets")


@app.get("/{full_path:path}")
def serve_spa(full_path: str):
    if full_path.startswith("api/") or full_path.startswith("static/"):
        raise HTTPException(status_code=404, detail="Not found")
    candidate = FRONTEND_DIST / full_path
    if full_path and candidate.is_file():
        return FileResponse(candidate)
    index_file = FRONTEND_DIST / "index.html"
    if index_file.exists():
        return FileResponse(index_file)
    raise HTTPException(status_code=404, detail="Frontend build not found. Run npm run build in frontend/.")
