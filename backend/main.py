import copy
import json
import re
import shutil
import uuid
from pathlib import Path
from typing import Any, Dict, List, Optional

from fastapi import FastAPI, File, Form, HTTPException, Request, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, RedirectResponse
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
    get_conn,
    init_db,
    row_to_feed_dict,
    row_to_media_dict,
    row_to_project_dict,
    seed_db_if_empty,
    utc_now,
)
from instagram_oauth import (
    build_login_url,
    disconnect_instagram,
    get_instagram_status,
    handle_oauth_callback,
    save_instagram_config,
    sync_instagram_reels,
)
from trend_model import get_trend_model_state, train_trend_model
from url_importer import download_video_from_url
from video_engine import (
    analyze_visual_tags,
    detect_scene_cuts,
    extract_audio_from_video,
    generate_thumbnail,
    probe_media,
    render_project_to_mp4,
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
    train_trend_model()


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
            "Instagram Sync",
            "AI & Coding",
            "Motivation",
            "Content Creation",
            "Hardware & Silicon",
            "External Import",
        ],
    }


# ---------------------------------------------------------------------------
# FEED & INTERACTIONS
# ---------------------------------------------------------------------------


@app.get("/api/feed")
def list_feed(niche: Optional[str] = None, sort: str = "trending") -> Dict[str, Any]:
    conn = get_conn()
    audio_map = _get_audio_map(conn)
    query = "SELECT * FROM feed_videos"
    params: List[Any] = []
    if niche and niche != "All":
        query += " WHERE niche = ?"
        params.append(niche)

    if sort == "views":
        query += " ORDER BY views DESC"
    elif sort == "newest":
        query += " ORDER BY created_at DESC"
    else:
        query += " ORDER BY trend_score DESC, views DESC"

    rows = conn.execute(query, params).fetchall()
    conn.close()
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
    views, likes, shares, saves = 125000, 16800, 3400, 7900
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
            extracted_mp3 = AUDIO_DIR / f"audio_{feed_id}.mp3"
            if extract_audio_from_video(raw_path, extracted_mp3):
                extracted_audio_id = f"audio_{feed_id}"
                a_meta = probe_media(extracted_mp3)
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
                        str(extracted_mp3),
                        f"/static/audio/{extracted_mp3.name}",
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

        slots = detect_scene_cuts(final_video_path, max_slots=48)
        generate_thumbnail(final_video_path, thumb_path, "video")
        extracted_mp3 = AUDIO_DIR / f"audio_{feed_id}.mp3"
        if extract_audio_from_video(final_video_path, extracted_mp3):
            extracted_audio_id = f"audio_{feed_id}"
            a_meta = probe_media(extracted_mp3)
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
                    str(extracted_mp3),
                    f"/static/audio/{extracted_mp3.name}",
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
    is_flash_montage = len(slots) >= 8 and (total_dur / max(1, len(slots))) <= 0.45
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
    else:
        cursor = 0.0
        prompts = [
            hook_text.strip() or final_title.upper()[:36],
            "KEY VISUAL BEAT",
            "SHOW THE PROCESS",
            "THE FINAL RESULT",
            "SAVE & REMIX THIS",
        ]
        for idx, slot in enumerate(slots):
            end_t = round(cursor + float(slot["duration"]), 2)
            overlays.append(
                {
                    "id": f"txt_{idx+1}",
                    "text": prompts[idx % len(prompts)],
                    "start": round(cursor, 2),
                    "end": end_t,
                    "font_id": font_id,
                    "font_size": 48 if idx == 0 else 42,
                    "color": "#FFFFFF",
                    "bg_color": "#7C3AED" if idx in (0, len(slots) - 1) else "#09090D",
                    "y_pct": 44 if idx == 0 else 72,
                }
            )
            cursor = end_t

    conn.execute(
        """
        INSERT INTO feed_videos
        (id, creator, creator_name, niche, source_platform, source_url, title, caption,
         video_url, thumb_url, audio_id, filter_preset, font_id, slots_json, text_overlays_json,
         views, likes, shares, saves, completion_rate, velocity_24h, trend_score, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0.88, 0.90, 86.0, ?)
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
            now,
        ),
    )
    conn.commit()
    conn.close()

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


def _get_brand_kit_dict(conn) -> Dict[str, Any]:
    row = conn.execute("SELECT * FROM brand_kit WHERE id = 1").fetchone()
    if not row:
        return {
            "font_id": "clean-sans-bold",
            "text_color": "#FFFFFF",
            "bg_color": "#09090D",
            "font_size": 46,
            "apply_by_default": False,
        }
    return {
        "font_id": row["font_id"],
        "text_color": row["text_color"],
        "bg_color": row["bg_color"],
        "font_size": int(row["font_size"]),
        "apply_by_default": bool(row["apply_by_default"]),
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
        INSERT INTO brand_kit (id, font_id, text_color, bg_color, font_size, apply_by_default, updated_at)
        VALUES (1, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
            font_id = excluded.font_id,
            text_color = excluded.text_color,
            bg_color = excluded.bg_color,
            font_size = excluded.font_size,
            apply_by_default = excluded.apply_by_default,
            updated_at = excluded.updated_at
        """,
        (
            payload.font_id,
            payload.text_color,
            payload.bg_color,
            max(24, min(76, int(payload.font_size))),
            1 if payload.apply_by_default else 0,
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
            (id, title, media_type, tags_json, duration, width, height, file_path, url, thumb_url, is_sample, created_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?)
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


class AutoCreatePayload(BaseModel):
    template_video_id: str
    title: Optional[str] = None
    topic: Optional[str] = None
    selected_media_ids: Optional[List[str]] = None
    prefer_user_media: bool = True
    apply_brand_kit: Optional[bool] = None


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

    all_media_rows = conn.execute(
        "SELECT * FROM media_assets ORDER BY is_sample ASC, created_at DESC"
    ).fetchall()
    all_media = [row_to_media_dict(r) for r in all_media_rows]
    if not all_media:
        conn.close()
        raise HTTPException(status_code=400, detail="Media Vault is empty. Upload photos or videos first.")

    if payload.selected_media_ids:
        by_id = {m["id"]: m for m in all_media}
        ordered_selected = [by_id[mid] for mid in payload.selected_media_ids if mid in by_id]
        candidates = ordered_selected or all_media
    else:
        ordered_selected = []
        candidates = all_media

    tpl_slots = json.loads(tpl_row["slots_json"])
    tpl_overlays = json.loads(tpl_row["text_overlays_json"])

    niche_keywords = [
        w.lower()
        for w in re.split(r"[^a-zA-Z0-9]+", f"{tpl_row['niche']} {tpl_row['title']} {payload.topic or ''}")
        if len(w) > 2
    ]

    if ordered_selected:
        assigned_slots = []
        for idx, slot in enumerate(tpl_slots):
            chosen = ordered_selected[idx % len(ordered_selected)]
            new_slot = copy.deepcopy(slot)
            new_slot["media_id"] = chosen["id"]
            new_slot["trim_start"] = 0.0
            assigned_slots.append(new_slot)
    else:
        assigned_slots = _pick_media_for_slots(
            slots=tpl_slots,
            candidates=candidates,
            niche_keywords=niche_keywords,
            prefer_user_media=payload.prefer_user_media,
        )

    # Preserve exact fonts, sizes, colors, pill styles & timings; optionally apply Brand Kit
    overlays = copy.deepcopy(tpl_overlays)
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

    if payload.topic and payload.topic.strip() and overlays:
        overlays[0]["text"] = payload.topic.strip().upper()[:46]

    project_id = f"proj_{uuid.uuid4().hex[:8]}"
    now = utc_now()
    proj_title = (payload.title or "").strip() or (
        f"{payload.topic.strip()} — Remix" if payload.topic and payload.topic.strip() else f"Remix: {tpl_row['title']}"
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
            tpl_row["filter_preset"],
            json.dumps(assigned_slots),
            json.dumps(overlays),
            now,
            now,
        ),
    )
    conn.commit()
    row = conn.execute("SELECT * FROM projects WHERE id = ?", (project_id,)).fetchone()
    conn.close()
    return {"project": row_to_project_dict(row)}


@app.get("/api/projects")
def list_projects() -> Dict[str, Any]:
    conn = get_conn()
    rows = conn.execute("SELECT * FROM projects ORDER BY updated_at DESC").fetchall()
    conn.close()
    return {"items": [row_to_project_dict(r) for r in rows]}


@app.get("/api/projects/{project_id}")
def get_project(project_id: str) -> Dict[str, Any]:
    conn = get_conn()
    row = conn.execute("SELECT * FROM projects WHERE id = ?", (project_id,)).fetchone()
    conn.close()
    if not row:
        raise HTTPException(status_code=404, detail="Project not found")
    return {"project": row_to_project_dict(row)}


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
    except Exception as exc:
        conn.close()
        raise HTTPException(status_code=500, detail=f"FFmpeg render error: {exc}")

    export_url = f"/static/exports/{out_name}"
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
        "project": row_to_project_dict(updated),
        "export_url": export_url,
        "duration": result["duration"],
        "size_bytes": result["size_bytes"],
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
         views, likes, shares, saves, completion_rate, velocity_24h, trend_score, created_at)
        VALUES (?, ?, 'You', ?, 'Created in TrendCut', '', ?, 'Created with TrendCut Studio — ready to remix.',
                ?, ?, ?, ?, ?, ?, ?, 12400, 1950, 420, 890, 0.91, 0.89, 88.0, ?)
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
            now,
        ),
    )
    conn.commit()
    conn.close()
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

