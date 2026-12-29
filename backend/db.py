import json
import re
import sqlite3
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, List, Optional

from config import AUDIO_DIR, DB_PATH, FEED_DIR, MEDIA_DIR, THUMBS_DIR
from seed_assets import ensure_seed_assets


def get_conn() -> sqlite3.Connection:
    conn = sqlite3.connect(str(DB_PATH), timeout=30)
    conn.execute("PRAGMA busy_timeout=30000")
    conn.row_factory = sqlite3.Row
    return conn


def utc_now() -> str:
    return datetime.now(timezone.utc).isoformat()


_FEED_TAG_KEYWORDS = {
    "Mindset": ("mindset", "growth mindset", "discipline", "self belief"),
    "Motivational": ("motivation", "motivational", "inspire", "hustle", "hard work"),
    "Aspirational": ("goal", "dream", "success", "future", "aspirational"),
    "Tech": ("tech", "technology", "phone", "gadget", "software", "hardware"),
    "AI": ("ai", "artificial intelligence", "machine learning", "llm", "prompt"),
    "Coding": ("code", "coding", "developer", "programming", "linux", "javascript", "python"),
    "Business": ("business", "entrepreneur", "company", "founder", "capital"),
    "Startups": ("startup", "start-up", "launch", "building in public"),
    "Money": ("money", "finance", "invest", "wealth", "capital"),
    "Fitness": ("fitness", "workout", "gym", "run", "running", "exercise"),
    "Health": ("health", "nutrition", "wellness", "sleep", "mental health"),
    "Lifestyle": ("lifestyle", "routine", "travel", "daily life", "life update"),
    "Productivity": ("productivity", "focus", "habits", "workflow", "time management"),
    "Study": ("study", "studying", "learn", "student", "school", "education"),
    "Content Creation": ("creator", "content", "video", "reel", "filming", "camera"),
    "Travel": ("travel", "vacation", "trip", "airport", "hotel", "destination"),
    "Fashion & Beauty": ("fashion", "beauty", "outfit", "style", "makeup", "skincare"),
    "AI Tools": ("ai tool", "ai tools", "chatgpt", "claude", "generative ai"),
    "Study": ("study", "studying", "learn", "student", "school", "education", "exam"),
}


def derive_feed_tags(title: str, caption: str, niche: str) -> List[str]:
    text = f"{title} {caption} {niche}".lower()
    matches: List[str] = []
    for tag, keywords in _FEED_TAG_KEYWORDS.items():
        if any(
            re.search(r"(?<!\w)" + re.escape(keyword) + r"(?!\w)", text)
            for keyword in keywords
        ):
            matches.append(tag)
    if not matches:
        niche_tag = next(
            (tag for tag in _FEED_TAG_KEYWORDS if tag.casefold() == niche.casefold()),
            "Lifestyle",
        )
        matches.append(niche_tag)
    return matches[:3]


def init_db() -> None:
    conn = get_conn()
    conn.execute("PRAGMA journal_mode=WAL")
    cur = conn.cursor()

    cur.executescript(
        """
        CREATE TABLE IF NOT EXISTS audio_tracks (
            id TEXT PRIMARY KEY,
            title TEXT NOT NULL,
            artist TEXT NOT NULL,
            bpm INTEGER NOT NULL DEFAULT 120,
            mood TEXT NOT NULL DEFAULT 'tech',
            duration REAL NOT NULL DEFAULT 14.0,
            file_path TEXT NOT NULL,
            url TEXT NOT NULL,
            created_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS media_assets (
            id TEXT PRIMARY KEY,
            title TEXT NOT NULL,
            media_type TEXT NOT NULL,
            tags_json TEXT NOT NULL DEFAULT '[]',
            duration REAL NOT NULL DEFAULT 0.0,
            width INTEGER NOT NULL DEFAULT 720,
            height INTEGER NOT NULL DEFAULT 1280,
            file_path TEXT NOT NULL,
            url TEXT NOT NULL,
            thumb_url TEXT NOT NULL,
            is_sample INTEGER NOT NULL DEFAULT 0,
            kind TEXT NOT NULL DEFAULT 'user',
            created_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS media_embeddings (
            media_id TEXT PRIMARY KEY,
            model TEXT NOT NULL,
            vectors BLOB NOT NULL,
            n INTEGER NOT NULL,
            created_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS scene_embeddings (
            feed_id TEXT NOT NULL,
            slot_idx INTEGER NOT NULL,
            model TEXT NOT NULL,
            vector BLOB NOT NULL,
            PRIMARY KEY(feed_id, slot_idx)
        );

        CREATE TABLE IF NOT EXISTS feed_videos (
            id TEXT PRIMARY KEY,
            creator TEXT NOT NULL,
            creator_name TEXT NOT NULL,
            niche TEXT NOT NULL,
            source_platform TEXT NOT NULL DEFAULT 'TrendCut Native',
            source_url TEXT NOT NULL DEFAULT '',
            title TEXT NOT NULL,
            caption TEXT NOT NULL DEFAULT '',
            video_url TEXT NOT NULL,
            thumb_url TEXT NOT NULL,
            audio_id TEXT NOT NULL,
            filter_preset TEXT NOT NULL DEFAULT 'cyber-dark',
            font_id TEXT NOT NULL DEFAULT 'jetbrains-extrabold',
            slots_json TEXT NOT NULL,
            text_overlays_json TEXT NOT NULL,
            views INTEGER NOT NULL DEFAULT 0,
            likes INTEGER NOT NULL DEFAULT 0,
            shares INTEGER NOT NULL DEFAULT 0,
            saves INTEGER NOT NULL DEFAULT 0,
            tags_json TEXT NOT NULL DEFAULT '[]',
            user_imported INTEGER NOT NULL DEFAULT 0,
            published_at TEXT,
            hidden INTEGER NOT NULL DEFAULT 0,
            completion_rate REAL NOT NULL DEFAULT 0.80,
            velocity_24h REAL NOT NULL DEFAULT 0.70,
            trend_score REAL NOT NULL DEFAULT 75.0,
            user_liked INTEGER NOT NULL DEFAULT 0,
            user_saved INTEGER NOT NULL DEFAULT 0,
            created_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS creators (
            handle TEXT PRIMARY KEY,
            display_name TEXT,
            instagram_url TEXT,
            youtube_url TEXT,
            tiktok_url TEXT,
            avatar_url TEXT,
            resolved INTEGER NOT NULL DEFAULT 0,
            last_pulled_at TEXT,
            created_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS projects (
            id TEXT PRIMARY KEY,
            title TEXT NOT NULL,
            source_template_id TEXT,
            source_template_title TEXT,
            audio_id TEXT NOT NULL,
            audio_volume REAL NOT NULL DEFAULT 0.85,
            filter_preset TEXT NOT NULL DEFAULT 'cyber-dark',
            slots_json TEXT NOT NULL,
            text_overlays_json TEXT NOT NULL,
            export_url TEXT,
            export_size INTEGER DEFAULT 0,
            export_duration REAL DEFAULT 0.0,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS trend_model_state (
            id INTEGER PRIMARY KEY CHECK (id = 1),
            payload_json TEXT NOT NULL,
            updated_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS instagram_config (
            id INTEGER PRIMARY KEY CHECK (id = 1),
            app_id TEXT NOT NULL DEFAULT '',
            app_secret TEXT NOT NULL DEFAULT '',
            redirect_uri TEXT NOT NULL DEFAULT '',
            updated_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS instagram_auth (
            id INTEGER PRIMARY KEY CHECK (id = 1),
            ig_user_id TEXT NOT NULL,
            username TEXT NOT NULL,
            account_type TEXT NOT NULL DEFAULT 'CREATOR',
            access_token TEXT NOT NULL,
            expires_at TEXT,
            last_synced_at TEXT,
            synced_count INTEGER NOT NULL DEFAULT 0,
            connected_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS brand_kit (
            id INTEGER PRIMARY KEY CHECK (id = 1),
            font_id TEXT NOT NULL DEFAULT 'clean-sans-bold',
            text_color TEXT NOT NULL DEFAULT '#FFFFFF',
            bg_color TEXT NOT NULL DEFAULT '#09090D',
            font_size INTEGER NOT NULL DEFAULT 46,
            apply_by_default INTEGER NOT NULL DEFAULT 0,
            stroke_enabled INTEGER NOT NULL DEFAULT 0,
            stroke_color TEXT NOT NULL DEFAULT '#000000',
            updated_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS schema_migrations (
            name TEXT PRIMARY KEY,
            applied_at TEXT NOT NULL
        );
        """
    )

    media_columns = {
        row["name"] for row in cur.execute("PRAGMA table_info(media_assets)").fetchall()
    }
    if "kind" not in media_columns:
        cur.execute(
            "ALTER TABLE media_assets ADD COLUMN kind TEXT NOT NULL DEFAULT 'user'"
        )
    cur.execute(
        "UPDATE media_assets SET kind = 'sample' WHERE is_sample = 1 AND kind = 'user'"
    )

    feed_columns = {
        row["name"] for row in cur.execute("PRAGMA table_info(feed_videos)").fetchall()
    }
    if "tags_json" not in feed_columns:
        cur.execute("ALTER TABLE feed_videos ADD COLUMN tags_json TEXT NOT NULL DEFAULT '[]'")
    if "user_imported" not in feed_columns:
        cur.execute(
            "ALTER TABLE feed_videos ADD COLUMN user_imported INTEGER NOT NULL DEFAULT 0"
        )
    if "published_at" not in feed_columns:
        cur.execute("ALTER TABLE feed_videos ADD COLUMN published_at TEXT")
    if "hidden" not in feed_columns:
        cur.execute(
            "ALTER TABLE feed_videos ADD COLUMN hidden INTEGER NOT NULL DEFAULT 0"
        )
    cur.execute(
        "UPDATE feed_videos SET published_at = created_at WHERE published_at IS NULL OR published_at = ''"
    )
    cur.execute(
        "UPDATE feed_videos SET user_imported = 1 WHERE source_platform = 'Instagram Reels'"
    )

    fake_stats_migration = "zero_fabricated_feed_stats_v2"
    if not cur.execute(
        "SELECT 1 FROM schema_migrations WHERE name = ?", (fake_stats_migration,)
    ).fetchone():
        cur.execute(
            "UPDATE feed_videos SET shares = 0 WHERE shares = 240 OR (likes > 0 AND shares = likes / 8)"
        )
        cur.execute(
            "UPDATE feed_videos SET saves = 0 WHERE saves = 450 OR (likes > 0 AND saves = likes / 4)"
        )
        cur.execute("UPDATE feed_videos SET views = 0 WHERE views = 15000")
        cur.execute("UPDATE feed_videos SET likes = 0 WHERE likes = 1800")
        cur.execute(
            "INSERT INTO schema_migrations (name, applied_at) VALUES (?, ?)",
            (fake_stats_migration, utc_now()),
        )

    creator_columns = {
        row["name"] for row in cur.execute("PRAGMA table_info(creators)").fetchall()
    }
    if "avatar_url" not in creator_columns:
        cur.execute("ALTER TABLE creators ADD COLUMN avatar_url TEXT")

    brand_columns = {
        row["name"] for row in cur.execute("PRAGMA table_info(brand_kit)").fetchall()
    }
    if "stroke_enabled" not in brand_columns:
        cur.execute(
            "ALTER TABLE brand_kit ADD COLUMN stroke_enabled INTEGER NOT NULL DEFAULT 0"
        )
    if "stroke_color" not in brand_columns:
        cur.execute(
            "ALTER TABLE brand_kit ADD COLUMN stroke_color TEXT NOT NULL DEFAULT '#000000'"
        )

    seed_feed_migration = "remove_non_creator_seed_feed_rows_v1"
    if not cur.execute(
        "SELECT 1 FROM schema_migrations WHERE name = ?", (seed_feed_migration,)
    ).fetchone():
        seed_handles = ("@aliabdaal", "@fireship", "@mkbhd", "@alexhormozi")
        placeholders = ",".join("?" for _ in seed_handles)
        target_rows = cur.execute(
            f"SELECT id, video_url, thumb_url, audio_id FROM feed_videos "
            f"WHERE lower(creator) IN ({placeholders})",
            tuple(handle.lower() for handle in seed_handles),
        ).fetchall()
        for row in target_rows:
            if cur.execute(
                "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'scene_embeddings'"
            ).fetchone():
                cur.execute("DELETE FROM scene_embeddings WHERE feed_id = ?", (row["id"],))
            project_ref = cur.execute(
                "SELECT 1 FROM projects WHERE source_template_id = ? LIMIT 1",
                (row["id"],),
            ).fetchone()
            if not project_ref:
                for directory, url in (
                    (FEED_DIR, row["video_url"]),
                    (THUMBS_DIR, row["thumb_url"]),
                ):
                    name = Path(str(url or "").split("?", 1)[0]).name
                    candidate = (directory / name).resolve()
                    try:
                        candidate.relative_to(directory.resolve())
                    except ValueError:
                        continue
                    candidate.unlink(missing_ok=True)

            audio_id = row["audio_id"]
            if audio_id and str(audio_id).startswith(f"audio_feed_{row['id']}"):
                audio = cur.execute(
                    "SELECT file_path FROM audio_tracks WHERE id = ?", (audio_id,)
                ).fetchone()
                used_by_project = cur.execute(
                    "SELECT 1 FROM projects WHERE audio_id = ? LIMIT 1", (audio_id,)
                ).fetchone()
                if audio and not used_by_project:
                    audio_path = Path(audio["file_path"]).resolve()
                    try:
                        audio_path.relative_to(AUDIO_DIR.resolve())
                    except ValueError:
                        pass
                    else:
                        audio_path.unlink(missing_ok=True)
                        cur.execute("DELETE FROM audio_tracks WHERE id = ?", (audio_id,))
            cur.execute("DELETE FROM feed_videos WHERE id = ?", (row["id"],))
        cur.execute(
            "INSERT INTO schema_migrations (name, applied_at) VALUES (?, ?)",
            (seed_feed_migration, utc_now()),
        )

    overlay_migration = "remove_legacy_import_scene_overlays_v1"
    migration_applied = cur.execute(
        "SELECT 1 FROM schema_migrations WHERE name = ?", (overlay_migration,)
    ).fetchone()
    if not migration_applied:
        feed_rows = cur.execute(
            "SELECT id, title, text_overlays_json FROM feed_videos"
        ).fetchall()
        for row in feed_rows:
            try:
                overlays = json.loads(row["text_overlays_json"])
            except (TypeError, json.JSONDecodeError):
                continue
            if not isinstance(overlays, list):
                continue
            title_caption = str(row["title"]).upper()[:36]
            cleaned = [
                overlay
                for overlay in overlays
                if not (
                    isinstance(overlay, dict)
                    and isinstance(overlay.get("text"), str)
                    and (
                        re.fullmatch(r"SCENE \d+", overlay["text"])
                        or (
                            overlay.get("bg_color") == "#09090D"
                            and overlay["text"] == title_caption
                        )
                    )
                )
            ]
            if len(cleaned) != len(overlays):
                cur.execute(
                    "UPDATE feed_videos SET text_overlays_json = ? WHERE id = ?",
                    (json.dumps(cleaned), row["id"]),
                )
        cur.execute(
            "INSERT INTO schema_migrations (name, applied_at) VALUES (?, ?)",
            (overlay_migration, utc_now()),
        )

    conn.commit()
    conn.close()


def seed_db_if_empty() -> None:
    assets = ensure_seed_assets()
    conn = get_conn()
    cur = conn.cursor()
    now = utc_now()

    # Seed audio tracks
    for tr in assets["tracks"]:
        cur.execute("SELECT id FROM audio_tracks WHERE id = ?", (tr["id"],))
        if not cur.fetchone():
            cur.execute(
                """
                INSERT INTO audio_tracks (id, title, artist, bpm, mood, duration, file_path, url, created_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    tr["id"],
                    tr["title"],
                    tr["artist"],
                    tr["bpm"],
                    tr["mood"],
                    tr["duration"],
                    str(tr["file"]),
                    f"/static/audio/{tr['file'].name}",
                    now,
                ),
            )

    # Seed sample media assets
    for m in assets["media"]:
        cur.execute("SELECT id FROM media_assets WHERE id = ?", (m["id"],))
        if not cur.fetchone():
            cur.execute(
                """
                INSERT INTO media_assets
                (id, title, media_type, tags_json, duration, width, height, file_path, url, thumb_url, is_sample, kind, created_at)
                VALUES (?, ?, ?, ?, ?, 720, 1280, ?, ?, ?, 1, 'sample', ?)
                """,
                (
                    m["id"],
                    m["title"],
                    m["media_type"],
                    json.dumps(m["tags"]),
                    m["duration"],
                    str(m["file"]),
                    f"/static/media/{m['file'].name}",
                    f"/static/thumbs/{m['thumb'].name}",
                    now,
                ),
            )

    conn.commit()
    conn.close()


def row_to_feed_dict(row: sqlite3.Row, audio_map: Dict[str, Dict[str, Any]]) -> Dict[str, Any]:
    slots = json.loads(row["slots_json"])
    overlays = json.loads(row["text_overlays_json"])
    total_dur = round(sum(float(s.get("duration", 1.5)) for s in slots), 2)
    audio = audio_map.get(row["audio_id"])
    return {
        "id": row["id"],
        "creator": row["creator"],
        "creator_name": row["creator_name"],
        "niche": row["niche"],
        "source_platform": row["source_platform"],
        "source_url": row["source_url"],
        "title": row["title"],
        "caption": row["caption"],
        "video_url": row["video_url"],
        "thumb_url": row["thumb_url"],
        "audio_id": row["audio_id"],
        "audio": audio,
        "filter_preset": row["filter_preset"],
        "font_id": row["font_id"],
        "slots": slots,
        "text_overlays": overlays,
        "total_duration": total_dur,
        "views": row["views"],
        "likes": row["likes"],
        "shares": row["shares"],
        "saves": row["saves"],
        "tags": json.loads(row["tags_json"] or "[]") if "tags_json" in row.keys() else [],
        "scene_count": len(slots),
        "completion_rate": row["completion_rate"],
        "velocity_24h": row["velocity_24h"],
        "trend_score": round(float(row["trend_score"]), 1),
        "user_liked": bool(row["user_liked"]),
        "user_saved": bool(row["user_saved"]),
        "created_at": row["created_at"],
        "published_at": row["published_at"] or row["created_at"],
    }


def row_to_media_dict(row: sqlite3.Row) -> Dict[str, Any]:
    return {
        "id": row["id"],
        "title": row["title"],
        "media_type": row["media_type"],
        "tags": json.loads(row["tags_json"]),
        "duration": row["duration"],
        "width": row["width"],
        "height": row["height"],
        "file_path": row["file_path"],
        "url": row["url"],
        "thumb_url": row["thumb_url"],
        "is_sample": bool(row["is_sample"]),
        "kind": row["kind"],
        "created_at": row["created_at"],
    }


def row_to_project_dict(row: sqlite3.Row) -> Dict[str, Any]:
    slots = json.loads(row["slots_json"])
    overlays = json.loads(row["text_overlays_json"])
    total_dur = round(sum(float(s.get("duration", 1.5)) for s in slots), 2)
    return {
        "id": row["id"],
        "title": row["title"],
        "source_template_id": row["source_template_id"],
        "source_template_title": row["source_template_title"],
        "audio_id": row["audio_id"],
        "audio_volume": row["audio_volume"],
        "filter_preset": row["filter_preset"],
        "slots": slots,
        "text_overlays": overlays,
        "total_duration": total_dur,
        "export_url": row["export_url"],
        "export_size": row["export_size"],
        "export_duration": row["export_duration"],
        "created_at": row["created_at"],
        "updated_at": row["updated_at"],
    }
