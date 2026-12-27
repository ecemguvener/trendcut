# TrendCut

**Live app:** [https://trendcut.onrender.com](https://trendcut.onrender.com)

Camera Roll to Reels studio — browse or import viral short-form templates (Instagram, TikTok, YouTube Shorts), drop your photos and videos, customize text/timing/brand/music, and export 9:16 HD MP4s.

## Features

- **Explore Templates & Feed**: Hover-to-preview 9:16 templates, vertical reel feed, public URL importer (`yt-dlp`), and official Instagram OAuth sync for Business/Creator accounts.
- **Vision-Board Flash Montages**: Auto-detects rapid cuts down to `0.12s` (up to 48 scenes) with extracted audio, Fit-on-Black framing, and 1-tap **Flash 0.15s** mode.
- **Roll Studio**: Instant auto-play preview, **Shuffle**, **Beat Sync**, **Brand Kit**, **IG/TikTok Safe Zone**, drag-to-position & inline caption editing, drag-to-reorder timeline, Undo/Redo, and FFmpeg MP4 export.
- **Smart Camera Roll & Trend AI**: Auto-tags uploaded photos/videos by brightness, color mood, orientation, and length for instant search, plus a scikit-learn trend scoring model.
- **Installable PWA**: Add to iPhone Home Screen (Safari → Share → Add to Home Screen) or Mac Dock (Safari → File → Add to Dock).

## Run Locally

```bash
# 1. Build frontend
cd frontend && npm install && npm run build && cd ..

# 2. Start backend + UI (requires Python 3.10+ and ffmpeg)
pip install -r backend/requirements.txt
python3 -m uvicorn main:app --app-dir backend --host 0.0.0.0 --port 8080
```

Open `http://localhost:8080`.

## Deploy on Render

[![Deploy to Render](https://render.com/images/deploy-to-render-button.svg)](https://render.com/deploy?repo=https://github.com/ecemguvener/trendcut)

1. Click **Deploy to Render** above (or connect `ecemguvener/trendcut` on [render.com](https://render.com) — it auto-detects `render.yaml` and `Dockerfile`).
2. Open your deployed URL. You can add it to your iPhone Home Screen or Mac Dock.
