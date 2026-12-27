import json
from typing import Any, Dict, List

import numpy as np
from sklearn.linear_model import Ridge
from sklearn.preprocessing import StandardScaler

from db import get_conn, utc_now

FEATURE_SPECS = [
    ("hook_speed", "Hook Speed (fast opening cut)"),
    ("cut_cadence", "Cut Cadence (cuts per 10s)"),
    ("audio_bpm", "Audio Tempo (BPM)"),
    ("caption_density", "Caption Pace (overlays / 10s)"),
    ("save_ratio", "Save-to-Like Ratio"),
    ("share_rate", "Share Virality Rate"),
    ("completion_rate", "Watch-Through Rate"),
    ("velocity_24h", "24h Engagement Velocity"),
]


def _extract_features(row: Dict[str, Any], bpm: int) -> List[float]:
    slots = json.loads(row["slots_json"])
    overlays = json.loads(row["text_overlays_json"])
    total_dur = max(1.0, sum(float(s.get("duration", 1.8)) for s in slots))
    hook_dur = max(0.6, float(slots[0].get("duration", 1.8))) if slots else 1.8
    hook_speed = 1.0 / hook_dur
    cut_cadence = (len(slots) / total_dur) * 10.0
    caption_density = (len(overlays) / total_dur) * 10.0
    views = max(1, int(row["views"]))
    likes = max(1, int(row["likes"]))
    saves = int(row["saves"])
    shares = int(row["shares"])
    save_ratio = saves / likes
    share_rate = (shares / views) * 100.0
    completion_rate = float(row["completion_rate"])
    velocity_24h = float(row["velocity_24h"])
    return [
        hook_speed,
        cut_cadence,
        float(bpm),
        caption_density,
        save_ratio,
        share_rate,
        completion_rate,
        velocity_24h,
    ]


def _target_virality(row: Dict[str, Any]) -> float:
    # Composite virality target (0-100) combining completion, velocity, save/share intent, and user signals
    views = max(1, int(row["views"]))
    eng_rate = (int(row["likes"]) + 2.5 * int(row["saves"]) + 3.0 * int(row["shares"])) / views
    user_boost = (3.5 if row["user_liked"] else 0.0) + (5.0 if row["user_saved"] else 0.0)
    raw = (
        34.0 * float(row["completion_rate"])
        + 32.0 * float(row["velocity_24h"])
        + 100.0 * min(0.32, eng_rate)
        + user_boost
    )
    return float(max(30.0, min(99.5, raw)))


def train_trend_model() -> Dict[str, Any]:
    conn = get_conn()
    cur = conn.cursor()
    audio_rows = cur.execute("SELECT id, bpm FROM audio_tracks").fetchall()
    bpm_map = {r["id"]: int(r["bpm"]) for r in audio_rows}
    feed_rows = [dict(r) for r in cur.execute("SELECT * FROM feed_videos").fetchall()]

    if not feed_rows:
        conn.close()
        return {"sample_count": 0, "r2_score": 0.0, "features": [], "insights": []}

    X = np.array([_extract_features(r, bpm_map.get(r["audio_id"], 120)) for r in feed_rows], dtype=float)
    y = np.array([_target_virality(r) for r in feed_rows], dtype=float)

    if len(feed_rows) >= 3:
        scaler = StandardScaler()
        X_scaled = scaler.fit_transform(X)
        model = Ridge(alpha=1.2)
        model.fit(X_scaled, y)
        preds = np.clip(model.predict(X_scaled), 35.0, 99.4)
        # Blend model prediction with observed signal so interactive likes/saves reflect immediately
        final_scores = 0.65 * preds + 0.35 * y
        r2 = float(model.score(X_scaled, y))
        coefs = model.coef_
    else:
        final_scores = y
        r2 = 1.0
        coefs = np.ones(len(FEATURE_SPECS))

    # Persist updated trend scores back into feed_videos
    for row, score in zip(feed_rows, final_scores):
        cur.execute(
            "UPDATE feed_videos SET trend_score = ? WHERE id = ?",
            (round(float(score), 1), row["id"]),
        )

    abs_sum = float(np.sum(np.abs(coefs))) or 1.0
    features = []
    for (key, label), w in zip(FEATURE_SPECS, coefs):
        features.append(
            {
                "key": key,
                "label": label,
                "weight": round(float(w), 3),
                "importance_pct": round(abs(float(w)) / abs_sum * 100.0, 1),
                "direction": "positive" if w >= 0 else "negative",
            }
        )
    features.sort(key=lambda f: f["importance_pct"], reverse=True)

    # Derive actionable winning template insights from top 50% trending videos
    ranked = sorted(zip(feed_rows, final_scores), key=lambda pair: pair[1], reverse=True)
    top_k = ranked[: max(1, len(ranked) // 2)]

    top_hooks = []
    top_cuts = []
    top_bpms = []
    font_counts: Dict[str, int] = {}
    niche_scores: Dict[str, List[float]] = {}

    for r, sc in top_k:
        slots = json.loads(r["slots_json"])
        total_d = max(1.0, sum(float(s.get("duration", 1.8)) for s in slots))
        top_hooks.append(float(slots[0].get("duration", 1.6)) if slots else 1.6)
        top_cuts.append(total_d / max(1, len(slots)))
        top_bpms.append(bpm_map.get(r["audio_id"], 120))
        font_counts[r["font_id"]] = font_counts.get(r["font_id"], 0) + 1

    for r, sc in ranked:
        niche_scores.setdefault(r["niche"], []).append(float(sc))

    best_niche = max(niche_scores.items(), key=lambda kv: sum(kv[1]) / len(kv[1]))[0]
    best_font = max(font_counts.items(), key=lambda kv: kv[1])[0]
    avg_hook = round(sum(top_hooks) / len(top_hooks), 2)
    avg_cut = round(sum(top_cuts) / len(top_cuts), 2)
    avg_bpm = int(round(sum(top_bpms) / len(top_bpms)))

    insights = [
        f"Optimal opening hook averages {avg_hook}s across top-trending templates.",
        f"Winning shot cadence cuts every {avg_cut}s synced near {avg_bpm} BPM.",
        f"'{best_niche}' currently leads average trend score ({round(sum(niche_scores[best_niche])/len(niche_scores[best_niche]), 1)}/100).",
        f"Top-performing typography style: {best_font.replace('-', ' ').title()}.",
    ]

    payload = {
        "model_type": "Ridge Regression (scikit-learn) + StandardScaler",
        "sample_count": len(feed_rows),
        "r2_score": round(max(0.0, min(1.0, r2)), 3),
        "trained_at": utc_now(),
        "optimal_formula": {
            "hook_duration_sec": avg_hook,
            "avg_cut_sec": avg_cut,
            "target_bpm": avg_bpm,
            "top_niche": best_niche,
            "top_font": best_font,
        },
        "features": features,
        "insights": insights,
    }

    cur.execute(
        """
        INSERT INTO trend_model_state (id, payload_json, updated_at)
        VALUES (1, ?, ?)
        ON CONFLICT(id) DO UPDATE SET payload_json = excluded.payload_json, updated_at = excluded.updated_at
        """,
        (json.dumps(payload), payload["trained_at"]),
    )
    conn.commit()
    conn.close()
    return payload


def get_trend_model_state() -> Dict[str, Any]:
    conn = get_conn()
    row = conn.execute("SELECT payload_json FROM trend_model_state WHERE id = 1").fetchone()
    conn.close()
    if row:
        return json.loads(row["payload_json"])
    return train_trend_model()
