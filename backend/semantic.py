import json
import logging
import re
import subprocess
import threading
import tempfile
from pathlib import Path
from typing import Any, Dict, List, Optional

import numpy as np
from PIL import Image, ImageOps

from config import FEED_DIR, THUMBS_DIR
from db import derive_feed_tags, get_conn, utc_now

MODEL_ID = "ViT-B-32/laion2b_s34b_b79k"
LABELS = [
    "studying",
    "reading",
    "books",
    "notes",
    "laptop",
    "coding",
    "desk setup",
    "office",
    "coffee",
    "cafe",
    "gym",
    "workout",
    "running",
    "yoga",
    "healthy food",
    "cooking",
    "restaurant",
    "friends",
    "party",
    "selfie",
    "mirror selfie",
    "outfit",
    "makeup",
    "skincare",
    "city",
    "street",
    "night city",
    "travel",
    "airport",
    "plane window",
    "beach",
    "ocean",
    "mountains",
    "nature",
    "sunset",
    "car",
    "driving",
    "home",
    "bedroom",
    "journaling",
    "planner",
    "phone",
    "podcast mic",
    "camera",
    "concert",
    "shopping",
    "money",
    "luxury",
    "dog",
    "cat",
    "family",
    "graduation",
    "presentation",
    "meeting",
    "whiteboard",
    "art",
    "music",
    "sports",
]

logger = logging.getLogger(__name__)
_model_lock = threading.Lock()
_background_lock = threading.Lock()
_feed_tagging_lock = threading.Lock()
_media_jobs_lock = threading.Lock()
_model = None
_preprocess = None
_tokenizer = None
_torch = None
_load_failed = False
_label_vectors: Optional[np.ndarray] = None
_background_started = False
_feed_tag_prompts = [
    ("Tech", "a video about technology and coding"),
    ("Fitness", "a fitness workout video"),
    ("Business", "a business and entrepreneurship video"),
    ("Mindset", "a motivational mindset video"),
    ("Lifestyle", "a lifestyle vlog"),
    ("Productivity", "a study and productivity video"),
    ("Content Creation", "a content creation tips video"),
    ("AI Tools", "an AI tools video"),
    ("Travel", "a travel video"),
    ("Fashion & Beauty", "a fashion and beauty video"),
]


def _get_model():
    global _model, _preprocess, _tokenizer, _torch, _load_failed
    if _model is not None:
        return _model, _preprocess, _tokenizer, _torch
    if _load_failed:
        return None
    with _model_lock:
        if _model is not None:
            return _model, _preprocess, _tokenizer, _torch
        if _load_failed:
            return None
        try:
            import open_clip
            import torch

            model, _, preprocess = open_clip.create_model_and_transforms(
                "ViT-B-32",
                pretrained="laion2b_s34b_b79k",
                device="cpu",
            )
            model.eval()
            _model = model
            _preprocess = preprocess
            _tokenizer = open_clip.get_tokenizer("ViT-B-32")
            _torch = torch
            return _model, _preprocess, _tokenizer, _torch
        except Exception:
            _load_failed = True
            logger.exception("CLIP model could not be loaded; semantic features are disabled")
            return None


def warm_model() -> bool:
    return _get_model() is not None


def normalize(vector: np.ndarray) -> np.ndarray:
    values = np.asarray(vector, dtype=np.float32)
    norms = np.linalg.norm(values, axis=-1, keepdims=True)
    return values / np.maximum(norms, 1e-12)


def embed_images(paths: List[Path]) -> Optional[np.ndarray]:
    loaded = _get_model()
    if loaded is None:
        return None
    if not paths:
        return np.empty((0, 512), dtype=np.float32)

    model, preprocess, _, torch = loaded
    try:
        images = []
        for path in paths:
            with Image.open(path) as image:
                images.append(preprocess(ImageOps.exif_transpose(image).convert("RGB")))
        outputs = []
        for start in range(0, len(images), 16):
            batch = torch.stack(images[start : start + 16]).to("cpu")
            with torch.no_grad():
                features = model.encode_image(batch)
                features = features / features.norm(dim=-1, keepdim=True).clamp(min=1e-12)
            outputs.append(features.cpu().numpy().astype(np.float32))
        return normalize(np.concatenate(outputs, axis=0))
    except Exception:
        logger.exception("CLIP image embedding failed")
        return None


def embed_texts(texts: List[str]) -> Optional[np.ndarray]:
    loaded = _get_model()
    if loaded is None:
        return None
    if not texts:
        return np.empty((0, 512), dtype=np.float32)

    model, _, tokenizer, torch = loaded
    try:
        prompts = [f"a photo of {text}" for text in texts]
        outputs = []
        for start in range(0, len(prompts), 32):
            tokens = tokenizer(prompts[start : start + 32]).to("cpu")
            with torch.no_grad():
                features = model.encode_text(tokens)
                features = features / features.norm(dim=-1, keepdim=True).clamp(min=1e-12)
            outputs.append(features.cpu().numpy().astype(np.float32))
        return normalize(np.concatenate(outputs, axis=0))
    except Exception:
        logger.exception("CLIP text embedding failed")
        return None


def _get_label_vectors() -> Optional[np.ndarray]:
    global _label_vectors
    if _label_vectors is None:
        vectors = embed_texts(LABELS)
        if vectors is None:
            return None
        _label_vectors = vectors
    return _label_vectors


def zero_shot_labels(vectors: np.ndarray) -> Optional[List[str]]:
    label_vectors = _get_label_vectors()
    if label_vectors is None:
        return None
    image_vector = normalize(np.mean(np.asarray(vectors, dtype=np.float32), axis=0))
    logits = image_vector @ label_vectors.T * 100.0
    logits = logits - np.max(logits)
    probabilities = np.exp(logits)
    probabilities /= max(float(np.sum(probabilities)), 1e-12)
    ranked = np.argsort(probabilities)[::-1]
    return [
        LABELS[int(idx)]
        for idx in ranked[:3]
        if float(probabilities[idx]) >= 0.25
    ]


def best_zero_shot_label(vector: np.ndarray) -> Optional[str]:
    label_vectors = _get_label_vectors()
    if label_vectors is None:
        return None
    scores = normalize(vector) @ label_vectors.T
    return LABELS[int(np.argmax(scores))]


def feed_thumbnail_tags(path: Path) -> Optional[List[str]]:
    loaded = _get_model()
    if loaded is None or not path.is_file():
        return None
    model, preprocess, tokenizer, torch = loaded
    try:
        with Image.open(path) as image:
            pixels = preprocess(ImageOps.exif_transpose(image).convert("RGB")).unsqueeze(0)
        tokens = tokenizer([prompt for _, prompt in _feed_tag_prompts])
        with torch.no_grad():
            image_vector = normalize(model.encode_image(pixels).cpu().numpy())[0]
            text_vectors = normalize(model.encode_text(tokens).cpu().numpy())
        logits = image_vector @ text_vectors.T * 100.0
        probabilities = np.exp(logits - np.max(logits))
        probabilities /= max(float(np.sum(probabilities)), 1e-12)
        ranked = np.argsort(probabilities)[::-1]
        selected = [int(i) for i in ranked if float(probabilities[i]) >= 0.2][:3]
        if not selected:
            selected = [int(ranked[0])]
        return [_feed_tag_prompts[index][0] for index in selected]
    except Exception:
        logger.exception("Feed thumbnail classification failed for %s", path)
        return None


def start_feed_tagging(feed_ids: Optional[List[str]] = None) -> None:
    threading.Thread(
        target=_tag_feed_rows,
        args=(list(feed_ids) if feed_ids else None,),
        name="feed-thumbnail-tags",
        daemon=True,
    ).start()


def _tag_feed_rows(feed_ids: Optional[List[str]]) -> None:
    with _feed_tagging_lock:
        conn = get_conn()
        try:
            if feed_ids:
                placeholders = ",".join("?" for _ in feed_ids)
                rows = conn.execute(
                    f"SELECT id, title, caption, niche, thumb_url FROM feed_videos WHERE id IN ({placeholders})",
                    feed_ids,
                ).fetchall()
            else:
                rows = conn.execute(
                    "SELECT id, title, caption, niche, thumb_url FROM feed_videos WHERE hidden = 0"
                ).fetchall()
        finally:
            conn.close()

        tag_updates = []
        for row in rows:
            clip_tags = feed_thumbnail_tags(THUMBS_DIR / Path(row["thumb_url"]).name)
            tags = clip_tags or derive_feed_tags(row["title"], row["caption"], row["niche"])
            if not tags:
                tags = ["Lifestyle"]
            tag_updates.append(
                (json.dumps(list(dict.fromkeys(tags))[:3]), row["id"])
            )

        conn = get_conn()
        try:
            conn.executemany(
                "UPDATE feed_videos SET tags_json = ? WHERE id = ?", tag_updates
            )
            conn.commit()
            if feed_ids:
                _deduplicate_feed_rows(conn)
            else:
                migration = "feed_duplicate_backfill_v1"
                if not conn.execute(
                    "SELECT 1 FROM schema_migrations WHERE name = ?", (migration,)
                ).fetchone():
                    _deduplicate_feed_rows(conn)
                    conn.execute(
                        "INSERT INTO schema_migrations (name, applied_at) VALUES (?, ?)",
                        (migration, utc_now()),
                    )
            conn.commit()
        finally:
            conn.close()


def _feed_duration(row) -> float:
    try:
        slots = json.loads(row["slots_json"] or "[]")
        return sum(float(slot.get("duration") or 0.0) for slot in slots)
    except (TypeError, ValueError, json.JSONDecodeError):
        return 0.0


def _deduplicate_feed_rows(conn) -> None:
    rows = conn.execute(
        "SELECT * FROM feed_videos WHERE hidden = 0 ORDER BY views DESC, created_at DESC, id"
    ).fetchall()
    groups: Dict[str, List[Any]] = {}
    for row in rows:
        groups.setdefault(str(row["creator"]).casefold(), []).append(row)
    vectors: Dict[str, Optional[np.ndarray]] = {}
    duplicates = []
    for group in groups.values():
        kept = []
        for row in group:
            title = re.sub(r"[^a-z0-9]+", "", str(row["title"]).casefold())
            duplicate = None
            for prior in kept:
                prior_title = re.sub(r"[^a-z0-9]+", "", str(prior["title"]).casefold())
                same_title = bool(title and title == prior_title)
                close_duration = abs(_feed_duration(row) - _feed_duration(prior)) <= 0.5
                if not same_title and close_duration:
                    for candidate in (prior, row):
                        if candidate["id"] not in vectors:
                            path = THUMBS_DIR / Path(candidate["thumb_url"]).name
                            image_vectors = embed_images([path]) if path.is_file() else None
                            vectors[candidate["id"]] = (
                                image_vectors[0] if image_vectors is not None else None
                            )
                    first, second = vectors.get(prior["id"]), vectors.get(row["id"])
                    if first is not None and second is not None and float(first @ second) >= 0.95:
                        duplicate = prior
                        break
                elif same_title:
                    duplicate = prior
                    break
            if duplicate is None:
                kept.append(row)
                continue
            duplicates.append(row)

    for row in duplicates:
        referenced = conn.execute(
            "SELECT 1 FROM projects WHERE source_template_id = ? LIMIT 1",
            (row["id"],),
        ).fetchone()
        if referenced:
            conn.execute("UPDATE feed_videos SET hidden = 1 WHERE id = ?", (row["id"],))
        else:
            for directory, field in ((FEED_DIR, "video_url"), (THUMBS_DIR, "thumb_url")):
                path = (directory / Path(str(row[field]).split("?", 1)[0]).name).resolve()
                try:
                    path.relative_to(directory.resolve())
                except ValueError:
                    continue
                path.unlink(missing_ok=True)
            conn.execute("DELETE FROM scene_embeddings WHERE feed_id = ?", (row["id"],))
            conn.execute("DELETE FROM feed_videos WHERE id = ?", (row["id"],))


def extract_video_frame(path: Path, seconds: float) -> Optional[Image.Image]:
    try:
        with tempfile.TemporaryDirectory(prefix="trendcut_frame_") as tmp:
            frame_path = Path(tmp) / "frame.jpg"
            subprocess.run(
                [
                    "ffmpeg",
                    "-hide_banner",
                    "-loglevel",
                    "error",
                    "-ss",
                    str(max(0.0, float(seconds))),
                    "-i",
                    str(path),
                    "-frames:v",
                    "1",
                    "-q:v",
                    "2",
                    "-y",
                    str(frame_path),
                ],
                check=True,
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,
                timeout=30,
            )
            with Image.open(frame_path) as image:
                return image.convert("RGB").copy()
    except (OSError, subprocess.SubprocessError):
        logger.warning("Could not extract semantic frame at %.3fs from %s", seconds, path)
        return None


def _video_frame_paths(path: Path, duration: float, directory: Path) -> List[Path]:
    frames: List[Path] = []
    for index, fraction in enumerate((0.1, 0.5, 0.9)):
        frame = extract_video_frame(path, max(0.0, duration * fraction))
        if frame is None:
            continue
        frame_path = directory / f"frame_{index:02d}.jpg"
        frame.save(frame_path, format="JPEG", quality=92)
        frames.append(frame_path)
    return frames


def embed_media_path(
    path: Path,
    media_type: str,
    duration: float = 0.0,
) -> Optional[np.ndarray]:
    if media_type == "image":
        return embed_images([path])
    try:
        with tempfile.TemporaryDirectory(prefix="trendcut_clip_") as tmp:
            frame_paths = _video_frame_paths(path, duration, Path(tmp))
            if not frame_paths:
                return None
            return embed_images(frame_paths)
    except Exception:
        logger.exception("Could not extract video frames for CLIP")
        return None


def _read_vectors(row) -> Optional[np.ndarray]:
    if not row or row["model"] != MODEL_ID or int(row["n"]) < 1:
        return None
    values = np.frombuffer(row["vectors"], dtype=np.float32)
    if values.size != int(row["n"]) * 512:
        return None
    return values.reshape(int(row["n"]), 512).copy()


def get_media_vectors(conn, media_id: str) -> Optional[np.ndarray]:
    row = conn.execute(
        "SELECT model, vectors, n FROM media_embeddings WHERE media_id = ?",
        (media_id,),
    ).fetchone()
    return _read_vectors(row)


def _save_media_vectors(conn, media_id: str, vectors: np.ndarray) -> None:
    normalized = normalize(vectors).astype(np.float32)
    conn.execute(
        """
        INSERT OR REPLACE INTO media_embeddings (media_id, model, vectors, n, created_at)
        VALUES (?, ?, ?, ?, ?)
        """,
        (
            media_id,
            MODEL_ID,
            normalized.tobytes(),
            int(normalized.shape[0]),
            utc_now(),
        ),
    )


def ensure_media_vectors(conn, media_rows: List[Dict[str, Any]]) -> Optional[Dict[str, np.ndarray]]:
    if _get_model() is None:
        return None
    vectors_by_id: Dict[str, np.ndarray] = {}
    for media in media_rows:
        media_id = str(media["id"])
        vectors = get_media_vectors(conn, media_id)
        if vectors is None:
            vectors = embed_media_path(
                Path(media["file_path"]),
                str(media["media_type"]),
                float(media.get("duration") or 0.0),
            )
            if vectors is None or len(vectors) == 0:
                return None
            _save_media_vectors(conn, media_id, vectors)
            tags = list(media.get("tags") or [])
            new_tags = zero_shot_labels(vectors) or []
            tags_json = json.loads(
                conn.execute(
                    "SELECT tags_json FROM media_assets WHERE id = ?", (media_id,)
                ).fetchone()["tags_json"]
            )
            tags = list(dict.fromkeys(tags_json + new_tags))
            conn.execute(
                "UPDATE media_assets SET tags_json = ? WHERE id = ?",
                (json.dumps(tags), media_id),
            )
            conn.commit()
        vectors_by_id[media_id] = vectors
    return vectors_by_id


def get_scene_vector(conn, feed_id: str, slot_idx: int) -> Optional[np.ndarray]:
    row = conn.execute(
        """
        SELECT model, vector FROM scene_embeddings
        WHERE feed_id = ? AND slot_idx = ?
        """,
        (feed_id, slot_idx),
    ).fetchone()
    if not row or row["model"] != MODEL_ID:
        return None
    values = np.frombuffer(row["vector"], dtype=np.float32)
    if values.size != 512:
        return None
    return normalize(values)


def _save_scene_vector(conn, feed_id: str, slot_idx: int, vector: np.ndarray) -> None:
    normalized = normalize(vector).astype(np.float32)
    conn.execute(
        """
        INSERT OR REPLACE INTO scene_embeddings (feed_id, slot_idx, model, vector)
        VALUES (?, ?, ?, ?)
        """,
        (feed_id, slot_idx, MODEL_ID, normalized.tobytes()),
    )


def ensure_scene_vectors(
    conn,
    feed_id: str,
    video_path: Path,
    slots: List[Dict[str, Any]],
    overlays: List[Dict[str, Any]],
) -> Optional[tuple[List[np.ndarray], List[Optional[str]]]]:
    if _get_model() is None:
        return None
    vectors: List[Optional[np.ndarray]] = [None] * len(slots)
    missing_indices = []
    for idx in range(len(slots)):
        cached = get_scene_vector(conn, feed_id, idx)
        if cached is None:
            missing_indices.append(idx)
        else:
            vectors[idx] = cached

    if missing_indices:
        frames = []
        captions = []
        for idx in missing_indices:
            slot = slots[idx]
            midpoint = float(slot.get("source_start", 0.0)) + float(
                slot.get("duration", 1.5)
            ) / 2.0
            frame = extract_video_frame(video_path, midpoint)
            if frame is None:
                return None
            frames.append(frame)
            captions.append(
                next(
                    (
                        str(overlay.get("text", "")).strip()
                        for overlay in overlays
                        if float(overlay.get("start", 0.0))
                        <= midpoint
                        <= float(overlay.get("end", 0.0))
                        and str(overlay.get("text", "")).strip()
                    ),
                    "",
                )
            )
        with tempfile.TemporaryDirectory(prefix="trendcut_scene_") as tmp:
            frame_paths = []
            for idx, frame in enumerate(frames):
                frame_path = Path(tmp) / f"scene_{idx:03d}.jpg"
                frame.save(frame_path, format="JPEG", quality=95)
                frame_paths.append(frame_path)
            image_vectors = embed_images(frame_paths)
        if image_vectors is None:
            return None
        caption_indices = [idx for idx, text in enumerate(captions) if text]
        caption_vectors = None
        if caption_indices:
            caption_vectors = embed_texts([captions[idx] for idx in caption_indices])
            if caption_vectors is None:
                return None
        caption_map = {
            idx: caption_vectors[position]
            for position, idx in enumerate(caption_indices)
        }
        for position, idx in enumerate(missing_indices):
            image_vector = image_vectors[position]
            caption_vector = caption_map.get(position)
            scene_vector = normalize(
                image_vector + 0.35 * caption_vector
                if caption_vector is not None
                else image_vector
            )
            vectors[idx] = scene_vector
            _save_scene_vector(conn, feed_id, idx, scene_vector)

    if any(vector is None for vector in vectors):
        return None
    final_vectors = [vector for vector in vectors if vector is not None]
    labels = [best_zero_shot_label(vector) for vector in final_vectors]
    return final_vectors, labels


def search_media_vectors(conn, query_vector: np.ndarray) -> List[tuple[str, float]]:
    rows = conn.execute(
        """
        SELECT e.media_id, e.model, e.vectors, e.n
        FROM media_embeddings e
        JOIN media_assets m ON m.id = e.media_id
        WHERE m.kind = 'user' AND m.is_sample = 0 AND e.model = ?
        """,
        (MODEL_ID,),
    ).fetchall()
    ranked = []
    for row in rows:
        vectors = _read_vectors(row)
        if vectors is None:
            continue
        score = float(np.max(vectors @ normalize(query_vector)))
        ranked.append((row["media_id"], score))
    ranked.sort(key=lambda item: item[1], reverse=True)
    return ranked


def start_media_embedding(media_ids: List[str]) -> None:
    if not media_ids:
        return
    thread = threading.Thread(
        target=_embed_media_ids,
        args=(list(dict.fromkeys(media_ids)),),
        name="semantic-media-embeddings",
        daemon=True,
    )
    thread.start()


def _embed_media_ids(media_ids: List[str]) -> None:
    with _media_jobs_lock:
        if _get_model() is None:
            return
        for media_id in media_ids:
            conn = get_conn()
            row = conn.execute(
                "SELECT * FROM media_assets WHERE id = ? AND kind != 'template'",
                (media_id,),
            ).fetchone()
            existing = get_media_vectors(conn, media_id)
            conn.close()
            if not row or existing is not None:
                continue
            vectors = embed_media_path(
                Path(row["file_path"]),
                row["media_type"],
                float(row["duration"] or 0.0),
            )
            if vectors is None or len(vectors) == 0:
                continue
            conn = get_conn()
            current = conn.execute(
                "SELECT tags_json FROM media_assets WHERE id = ?", (media_id,)
            ).fetchone()
            if not current:
                conn.close()
                continue
            _save_media_vectors(conn, media_id, vectors)
            try:
                tags = json.loads(current["tags_json"])
            except (TypeError, json.JSONDecodeError):
                tags = []
            labels = zero_shot_labels(vectors) or []
            conn.execute(
                "UPDATE media_assets SET tags_json = ? WHERE id = ?",
                (json.dumps(list(dict.fromkeys(tags + labels))), media_id),
            )
            conn.commit()
            conn.close()


def _startup_backfill() -> None:
    if _get_model() is None:
        return
    conn = get_conn()
    rows = conn.execute(
        """
        SELECT m.id FROM media_assets m
        LEFT JOIN media_embeddings e ON e.media_id = m.id AND e.model = ?
        WHERE m.kind != 'template' AND e.media_id IS NULL
        """,
        (MODEL_ID,),
    ).fetchall()
    conn.close()
    _embed_media_ids([row["id"] for row in rows])


def start_semantic_background() -> None:
    global _background_started
    with _background_lock:
        if _background_started:
            return
        _background_started = True
    thread = threading.Thread(
        target=_startup_backfill,
        name="semantic-startup-backfill",
        daemon=True,
    )
    thread.start()
