import json
import os
import secrets
import uuid
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Dict, List, Optional
from urllib.parse import urlencode

import httpx

from config import AUDIO_DIR, FEED_DIR, THUMBS_DIR
from db import get_conn, utc_now
from trend_model import train_trend_model
from video_engine import (
    detect_scene_cuts,
    extract_audio_from_video,
    generate_thumbnail,
    probe_media,
)

# In-memory CSRF state tokens for active OAuth handshakes
_OAUTH_STATES: Dict[str, float] = {}

IG_AUTH_URL = "https://www.instagram.com/oauth/authorize"
IG_TOKEN_URL = "https://api.instagram.com/oauth/access_token"
IG_GRAPH_BASE = "https://graph.instagram.com"
IG_SCOPES = "instagram_business_basic,instagram_business_manage_insights"


def get_instagram_config(default_origin: str = "") -> Dict[str, Any]:
    env_id = os.getenv("INSTAGRAM_APP_ID", "").strip()
    env_secret = os.getenv("INSTAGRAM_APP_SECRET", "").strip()
    env_redirect = os.getenv("INSTAGRAM_REDIRECT_URI", "").strip()

    conn = get_conn()
    row = conn.execute("SELECT * FROM instagram_config WHERE id = 1").fetchone()
    conn.close()

    app_id = env_id or (row["app_id"] if row else "")
    app_secret = env_secret or (row["app_secret"] if row else "")
    redirect_uri = (
        env_redirect
        or (row["redirect_uri"] if row and row["redirect_uri"] else "")
        or (f"{default_origin.rstrip('/')}/api/instagram/callback" if default_origin else "")
    )
    return {
        "app_id": app_id,
        "app_secret": app_secret,
        "redirect_uri": redirect_uri,
        "configured": bool(app_id and app_secret),
        "from_env": bool(env_id and env_secret),
    }


def save_instagram_config(app_id: str, app_secret: str, redirect_uri: str) -> Dict[str, Any]:
    now = utc_now()
    conn = get_conn()
    existing = conn.execute("SELECT app_secret FROM instagram_config WHERE id = 1").fetchone()
    # Keep existing secret if user left secret blank while updating other fields
    final_secret = app_secret.strip() or (existing["app_secret"] if existing else "")
    conn.execute(
        """
        INSERT INTO instagram_config (id, app_id, app_secret, redirect_uri, updated_at)
        VALUES (1, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
            app_id = excluded.app_id,
            app_secret = excluded.app_secret,
            redirect_uri = excluded.redirect_uri,
            updated_at = excluded.updated_at
        """,
        (app_id.strip(), final_secret, redirect_uri.strip(), now),
    )
    conn.commit()
    conn.close()
    return get_instagram_config()


def get_instagram_status(default_origin: str = "") -> Dict[str, Any]:
    cfg = get_instagram_config(default_origin)
    conn = get_conn()
    auth = conn.execute("SELECT * FROM instagram_auth WHERE id = 1").fetchone()
    conn.close()

    account = None
    if auth:
        account = {
            "ig_user_id": auth["ig_user_id"],
            "username": auth["username"],
            "account_type": auth["account_type"],
            "expires_at": auth["expires_at"],
            "last_synced_at": auth["last_synced_at"],
            "synced_count": auth["synced_count"],
            "connected_at": auth["connected_at"],
        }

    return {
        "configured": cfg["configured"],
        "app_id": cfg["app_id"],
        "has_secret": bool(cfg["app_secret"]),
        "redirect_uri": cfg["redirect_uri"],
        "connected": account is not None,
        "account": account,
    }


def build_login_url(default_origin: str) -> str:
    cfg = get_instagram_config(default_origin)
    if not cfg["configured"]:
        raise ValueError(
            "Instagram App ID and App Secret are not configured yet. Add them in the Connect Instagram modal."
        )
    state = secrets.token_urlsafe(24)
    _OAUTH_STATES[state] = datetime.now(timezone.utc).timestamp() + 600
    params = {
        "enable_fb_login": "0",
        "force_authentication": "1",
        "client_id": cfg["app_id"],
        "redirect_uri": cfg["redirect_uri"],
        "response_type": "code",
        "scope": IG_SCOPES,
        "state": state,
    }
    return f"{IG_AUTH_URL}?{urlencode(params)}"


async def handle_oauth_callback(code: str, state: str, default_origin: str) -> Dict[str, Any]:
    exp = _OAUTH_STATES.pop(state, None)
    if not exp or exp < datetime.now(timezone.utc).timestamp():
        raise ValueError("Invalid or expired Instagram OAuth state. Please try connecting again.")

    cfg = get_instagram_config(default_origin)
    if not cfg["configured"]:
        raise ValueError("Instagram OAuth credentials are not configured.")

    # Instagram appends #_ to codes sometimes
    clean_code = code.split("#")[0].strip()

    async with httpx.AsyncClient(timeout=25.0) as client:
        # 1. Exchange code for short-lived token
        tok_resp = await client.post(
            IG_TOKEN_URL,
            data={
                "client_id": cfg["app_id"],
                "client_secret": cfg["app_secret"],
                "grant_type": "authorization_code",
                "redirect_uri": cfg["redirect_uri"],
                "code": clean_code,
            },
        )
        if tok_resp.status_code != 200:
            raise RuntimeError(f"Instagram token exchange failed: {tok_resp.text[:300]}")
        tok_data = tok_resp.json()
        short_token = tok_data.get("access_token")
        ig_user_id = str(tok_data.get("user_id") or "")
        if not short_token:
            raise RuntimeError("Instagram did not return an access_token.")

        # 2. Exchange for 60-day long-lived token
        access_token = short_token
        expires_in = 3600
        ll_resp = await client.get(
            f"{IG_GRAPH_BASE}/access_token",
            params={
                "grant_type": "ig_exchange_token",
                "client_secret": cfg["app_secret"],
                "access_token": short_token,
            },
        )
        if ll_resp.status_code == 200:
            ll_data = ll_resp.json()
            if ll_data.get("access_token"):
                access_token = ll_data["access_token"]
                expires_in = int(ll_data.get("expires_in") or 5184000)

        # 3. Fetch profile details
        me_resp = await client.get(
            f"{IG_GRAPH_BASE}/v21.0/me",
            params={
                "fields": "user_id,username,account_type,media_count",
                "access_token": access_token,
            },
        )
        me_data = me_resp.json() if me_resp.status_code == 200 else {}
        username = str(me_data.get("username") or "instagram_user")
        ig_user_id = str(me_data.get("user_id") or ig_user_id or username)
        account_type = str(me_data.get("account_type") or "CREATOR")

    now = utc_now()
    expires_at = (datetime.now(timezone.utc) + timedelta(seconds=expires_in)).isoformat()

    conn = get_conn()
    conn.execute(
        """
        INSERT INTO instagram_auth (id, ig_user_id, username, account_type, access_token, expires_at, connected_at)
        VALUES (1, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
            ig_user_id = excluded.ig_user_id,
            username = excluded.username,
            account_type = excluded.account_type,
            access_token = excluded.access_token,
            expires_at = excluded.expires_at,
            connected_at = excluded.connected_at
        """,
        (ig_user_id, username, account_type, access_token, expires_at, now),
    )
    conn.commit()
    conn.close()
    return {"username": username, "ig_user_id": ig_user_id, "account_type": account_type}


def disconnect_instagram() -> None:
    conn = get_conn()
    conn.execute("DELETE FROM instagram_auth WHERE id = 1")
    conn.commit()
    conn.close()


async def sync_instagram_reels(limit: int = 12) -> Dict[str, Any]:
    conn = get_conn()
    auth = conn.execute("SELECT * FROM instagram_auth WHERE id = 1").fetchone()
    conn.close()
    if not auth:
        raise ValueError("No Instagram account is connected.")

    access_token = auth["access_token"]
    username = auth["username"]
    synced_ids: List[str] = []

    async with httpx.AsyncClient(timeout=45.0, follow_redirects=True) as client:
        media_resp = await client.get(
            f"{IG_GRAPH_BASE}/v21.0/me/media",
            params={
                "fields": "id,caption,media_type,media_product_type,media_url,thumbnail_url,permalink,timestamp,like_count,comments_count",
                "limit": str(limit),
                "access_token": access_token,
            },
        )
        if media_resp.status_code != 200:
            raise RuntimeError(f"Failed to fetch Instagram media: {media_resp.text[:300]}")
        items = media_resp.json().get("data", [])

        video_items = [
            m
            for m in items
            if m.get("media_type") == "VIDEO" or m.get("media_product_type") == "REELS"
        ]

        conn = get_conn()
        now = utc_now()

        for m in video_items:
            ig_media_id = str(m["id"])
            feed_id = f"ig_{ig_media_id[:16]}"
            media_url = m.get("media_url")
            if not media_url:
                continue

            # Pull real Reel insights if granted
            plays = 0
            saves = 0
            shares = 0
            try:
                ins_resp = await client.get(
                    f"{IG_GRAPH_BASE}/v21.0/{ig_media_id}/insights",
                    params={"metric": "plays,saved,shares", "access_token": access_token},
                )
                if ins_resp.status_code == 200:
                    for metric in ins_resp.json().get("data", []):
                        val = int((metric.get("values") or [{}])[0].get("value") or 0)
                        if metric.get("name") == "plays":
                            plays = val
                        elif metric.get("name") == "saved":
                            saves = val
                        elif metric.get("name") == "shares":
                            shares = val
            except Exception:
                pass

            likes = int(m.get("like_count") or 0)
            views = max(plays, likes * 8, 500)
            saves = max(saves, likes // 5)
            shares = max(shares, likes // 10)

            out_mp4 = FEED_DIR / f"{feed_id}.mp4"
            thumb_jpg = THUMBS_DIR / f"{feed_id}.jpg"

            if not out_mp4.exists():
                dl = await client.get(media_url)
                if dl.status_code != 200:
                    continue
                out_mp4.write_bytes(dl.content)

            if not thumb_jpg.exists():
                generate_thumbnail(out_mp4, thumb_jpg, "video")

            slots = detect_scene_cuts(out_mp4, max_slots=6)
            audio_id = "track_cyber_pulse"
            ext_audio = AUDIO_DIR / f"audio_{feed_id}.m4a"
            if extract_audio_from_video(out_mp4, ext_audio):
                audio_id = f"audio_{feed_id}"
                a_meta = probe_media(ext_audio)
                conn.execute(
                    """
                    INSERT OR REPLACE INTO audio_tracks
                    (id, title, artist, bpm, mood, duration, file_path, url, created_at)
                    VALUES (?, ?, ?, 124, 'instagram', ?, ?, ?, ?)
                    """,
                    (
                        audio_id,
                        f"IG Audio ({username})",
                        f"@{username}",
                        float(a_meta.get("duration") or 10.0),
                        str(ext_audio),
                        f"/static/audio/{ext_audio.name}",
                        now,
                    ),
                )

            caption = str(m.get("caption") or f"Reel by @{username}").strip()
            title = caption.splitlines()[0][:64] if caption else f"Instagram Reel {ig_media_id[:6]}"
            overlays = []
            cursor = 0.0
            for idx, s in enumerate(slots):
                end_t = round(cursor + float(s["duration"]), 2)
                overlays.append(
                    {
                        "id": f"txt_{idx+1}",
                        "text": title.upper()[:38] if idx == 0 else f"SCENE {idx+1}",
                        "start": round(cursor, 2),
                        "end": end_t,
                        "font_id": "condensed-bold",
                        "font_size": 46 if idx == 0 else 40,
                        "color": "#FFFFFF",
                        "bg_color": "#7C3AED" if idx == 0 else "#09090D",
                        "y_pct": 44 if idx == 0 else 72,
                    }
                )
                cursor = end_t

            conn.execute(
                """
                INSERT OR REPLACE INTO feed_videos
                (id, creator, creator_name, niche, source_platform, source_url, title, caption,
                 video_url, thumb_url, audio_id, filter_preset, font_id, slots_json, text_overlays_json,
                 views, likes, shares, saves, completion_rate, velocity_24h, trend_score, created_at)
                VALUES (?, ?, ?, 'Instagram Sync', 'Instagram Reels', ?, ?, ?, ?, ?, ?, 'none', 'condensed-bold',
                        ?, ?, ?, ?, ?, ?, 0.87, 0.85, 85.0, ?)
                """,
                (
                    feed_id,
                    f"@{username}",
                    username,
                    str(m.get("permalink") or ""),
                    title,
                    caption[:240],
                    f"/static/feed/{out_mp4.name}",
                    f"/static/thumbs/{thumb_jpg.name}",
                    audio_id,
                    json.dumps(slots),
                    json.dumps(overlays),
                    views,
                    likes,
                    shares,
                    saves,
                    now,
                ),
            )
            synced_ids.append(feed_id)

        conn.execute(
            "UPDATE instagram_auth SET last_synced_at = ?, synced_count = synced_count + ? WHERE id = 1",
            (now, len(synced_ids)),
        )
        conn.commit()
        conn.close()

    model_state = train_trend_model()
    return {
        "synced_count": len(synced_ids),
        "synced_ids": synced_ids,
        "trend_model": model_state,
    }
