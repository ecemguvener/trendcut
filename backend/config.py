from pathlib import Path

BASE_DIR = Path(__file__).resolve().parent
DATA_DIR = BASE_DIR / "data"
MEDIA_DIR = DATA_DIR / "media"
AUDIO_DIR = DATA_DIR / "audio"
EXPORTS_DIR = DATA_DIR / "exports"
FEED_DIR = DATA_DIR / "feed"
THUMBS_DIR = DATA_DIR / "thumbs"
DB_PATH = DATA_DIR / "trendcut.db"

for d in [DATA_DIR, MEDIA_DIR, AUDIO_DIR, EXPORTS_DIR, FEED_DIR, THUMBS_DIR]:
    d.mkdir(parents=True, exist_ok=True)

FONTS = {
    "jetbrains-extrabold": {
        "id": "jetbrains-extrabold",
        "label": "JetBrains Mono Bold",
        "css_family": "JetBrainsMonoExtraBold",
        "path": "/usr/share/fonts/truetype/jetbrains-mono/JetBrainsMono-ExtraBold.ttf",
    },
    "condensed-bold": {
        "id": "condensed-bold",
        "label": "Condensed Impact",
        "css_family": "CondensedImpact",
        "path": "/usr/share/fonts/truetype/liberation/LiberationSansNarrow-Bold.ttf",
    },
    "clean-sans-bold": {
        "id": "clean-sans-bold",
        "label": "Clean Sans Bold",
        "css_family": "CleanSansBold",
        "path": "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf",
    },
    "editorial-serif-bold": {
        "id": "editorial-serif-bold",
        "label": "Editorial Serif",
        "css_family": "EditorialSerifBold",
        "path": "/usr/share/fonts/truetype/dejavu/DejaVuSerif-Bold.ttf",
    },
}

FILTER_PRESETS = {
    "none": {
        "id": "none",
        "label": "Original",
        "css": "none",
        "ffmpeg": "",
    },
    "cyber-dark": {
        "id": "cyber-dark",
        "label": "Cyber Dark",
        "css": "contrast(1.16) saturate(1.22) brightness(0.95)",
        "ffmpeg": "eq=contrast=1.14:saturation=1.22:brightness=-0.03",
    },
    "clean-tech": {
        "id": "clean-tech",
        "label": "Clean Tech",
        "css": "contrast(1.08) saturate(1.08) brightness(1.03)",
        "ffmpeg": "eq=contrast=1.08:saturation=1.08:brightness=0.02",
    },
    "warm-film": {
        "id": "warm-film",
        "label": "Warm Film",
        "css": "contrast(1.06) sepia(0.18) saturate(1.15)",
        "ffmpeg": "eq=contrast=1.06:saturation=1.12,colorbalance=rs=0.06:gs=0.02:bs=-0.06",
    },
    "high-contrast": {
        "id": "high-contrast",
        "label": "High Contrast",
        "css": "contrast(1.28) saturate(0.92)",
        "ffmpeg": "eq=contrast=1.26:saturation=0.92",
    },
}
