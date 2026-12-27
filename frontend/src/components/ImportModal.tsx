import React, { useState } from 'react';
import { Link2, Upload, X, Sparkles, Loader2 } from 'lucide-react';
import type { AppConfig, AudioTrack, FeedVideo, TrendModelState } from '../types';
import { api } from '../api';

interface ImportModalProps {
  config: AppConfig;
  audioTracks: AudioTrack[];
  onClose: () => void;
  onImported: (item: FeedVideo, model: TrendModelState) => void;
}

export const ImportModal: React.FC<ImportModalProps> = ({
  config,
  audioTracks,
  onClose,
  onImported,
}) => {
  const [mode, setMode] = useState<'url' | 'video'>('url');
  const [title, setTitle] = useState('');
  const [creator, setCreator] = useState('');
  const [niche, setNiche] = useState('AI & Coding');
  const [sourceUrl, setSourceUrl] = useState('');
  const [hookText, setHookText] = useState('');
  const [fontId, setFontId] = useState(config.fonts[0]?.id || 'condensed-bold');
  const [filterPreset, setFilterPreset] = useState('none');
  const audioId = audioTracks[0]?.id || 'track_cyber_pulse';
  const [videoFile, setVideoFile] = useState<File | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (mode === 'url' && !sourceUrl.trim()) {
      setError('Paste a public Instagram Reel, TikTok, or YouTube Shorts URL.');
      return;
    }
    if (mode === 'video' && !videoFile) {
      setError('Select a reference video file (.mp4 / .mov) to analyze.');
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const fd = new FormData();
      fd.append('title', title.trim());
      fd.append('creator', creator.trim());
      fd.append('niche', niche);
      fd.append('source_url', mode === 'url' ? sourceUrl.trim() : '');
      fd.append('hook_text', hookText.trim());
      fd.append('font_id', fontId);
      fd.append('filter_preset', filterPreset);
      fd.append('audio_id', audioId);
      if (mode === 'video' && videoFile) {
        fd.append('file', videoFile);
      }
      const res = await api.importTemplate(fd);
      onImported(res.item, res.trend_model);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Import failed');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 backdrop-blur-sm p-4">
      <div className="w-full max-w-lg rounded-2xl border border-zinc-800 bg-[#111118] shadow-2xl overflow-hidden">
        <div className="flex items-center justify-between border-b border-zinc-800 px-5 py-4">
          <div className="flex items-center gap-2">
            <Sparkles className="h-5 w-5 text-violet-400" />
            <h2 className="text-base font-semibold text-white">Import Real Video & Extract Template</h2>
          </div>
          <button
            onClick={onClose}
            className="rounded-lg p-1 text-zinc-400 hover:bg-zinc-800 hover:text-white"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-5 space-y-4">
          <div className="grid grid-cols-2 gap-2 rounded-xl bg-zinc-900 p-1">
            <button
              type="button"
              onClick={() => setMode('url')}
              className={`flex items-center justify-center gap-2 rounded-lg py-2 text-xs font-medium transition ${
                mode === 'url' ? 'bg-violet-600 text-white' : 'text-zinc-400 hover:text-zinc-200'
              }`}
            >
              <Link2 className="h-4 w-4" />
              Real IG / TikTok / YT URL
            </button>
            <button
              type="button"
              onClick={() => setMode('video')}
              className={`flex items-center justify-center gap-2 rounded-lg py-2 text-xs font-medium transition ${
                mode === 'video' ? 'bg-violet-600 text-white' : 'text-zinc-400 hover:text-zinc-200'
              }`}
            >
              <Upload className="h-4 w-4" />
              Upload Reference Video
            </button>
          </div>

          {mode === 'url' ? (
            <div>
              <label className="block text-xs font-medium text-zinc-300 mb-1">
                Public Instagram Reel, TikTok, or YouTube Shorts URL
              </label>
              <input
                type="url"
                required
                value={sourceUrl}
                onChange={(e) => setSourceUrl(e.target.value)}
                placeholder="https://www.instagram.com/reel/... or https://youtube.com/shorts/..."
                className="w-full rounded-xl border border-zinc-800 bg-zinc-900/90 px-3 py-2.5 text-sm text-white placeholder-zinc-500 focus:border-violet-500 focus:outline-none"
              />
              <p className="mt-1 text-[11px] text-zinc-500">
                Downloads the real video, extracts its audio & scene cuts via FFmpeg, pulls real views/likes, and retrains Trend AI.
              </p>
            </div>
          ) : (
            <div>
              <label className="block text-xs font-medium text-zinc-300 mb-1">
                Reference Video (.mp4 / .mov — auto-detects scene cuts & extracts exact audio)
              </label>
              <label className="flex cursor-pointer flex-col items-center justify-center rounded-xl border border-dashed border-zinc-700 bg-zinc-900/60 p-4 hover:border-violet-500 transition">
                <Upload className="h-5 w-5 text-violet-400 mb-1" />
                <span className="text-xs text-zinc-300">
                  {videoFile ? videoFile.name : 'Click to choose reference reel (.mp4 / .mov)'}
                </span>
                <input
                  type="file"
                  accept="video/mp4,video/quicktime,video/webm"
                  className="hidden"
                  onChange={(e) => setVideoFile(e.target.files?.[0] || null)}
                />
              </label>
            </div>
          )}

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-medium text-zinc-400 mb-1">
                Title (optional — auto-filled)
              </label>
              <input
                type="text"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="Auto-detected from video"
                className="w-full rounded-xl border border-zinc-800 bg-zinc-900 px-3 py-2 text-xs text-white placeholder-zinc-500 focus:border-violet-500 focus:outline-none"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-zinc-400 mb-1">Niche</label>
              <select
                value={niche}
                onChange={(e) => setNiche(e.target.value)}
                className="w-full rounded-xl border border-zinc-800 bg-zinc-900 px-3 py-2 text-xs text-white focus:border-violet-500 focus:outline-none"
              >
                {config.niches
                  .filter((n) => n !== 'All')
                  .map((n) => (
                    <option key={n} value={n}>
                      {n}
                    </option>
                  ))}
              </select>
            </div>
          </div>

          <div className="grid grid-cols-3 gap-2">
            <div>
              <label className="block text-xs font-medium text-zinc-400 mb-1">Creator (opt.)</label>
              <input
                type="text"
                value={creator}
                onChange={(e) => setCreator(e.target.value)}
                placeholder="@auto"
                className="w-full rounded-xl border border-zinc-800 bg-zinc-900 px-2.5 py-2 text-xs text-white placeholder-zinc-500"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-zinc-400 mb-1">Template Font</label>
              <select
                value={fontId}
                onChange={(e) => setFontId(e.target.value)}
                className="w-full rounded-xl border border-zinc-800 bg-zinc-900 px-2.5 py-2 text-xs text-white"
              >
                {config.fonts.map((f) => (
                  <option key={f.id} value={f.id}>
                    {f.label}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-xs font-medium text-zinc-400 mb-1">Color Grade</label>
              <select
                value={filterPreset}
                onChange={(e) => setFilterPreset(e.target.value)}
                className="w-full rounded-xl border border-zinc-800 bg-zinc-900 px-2.5 py-2 text-xs text-white"
              >
                {config.filters.map((f) => (
                  <option key={f.id} value={f.id}>
                    {f.label}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div>
            <label className="block text-xs font-medium text-zinc-400 mb-1">
              Custom Hook Caption (optional)
            </label>
            <input
              type="text"
              value={hookText}
              onChange={(e) => setHookText(e.target.value)}
              placeholder="Leave blank to use video title"
              className="w-full rounded-xl border border-zinc-800 bg-zinc-900 px-3 py-2 text-xs text-white placeholder-zinc-500 focus:border-violet-500 focus:outline-none"
            />
          </div>

          {error && (
            <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-300 leading-relaxed">
              {error}
            </div>
          )}

          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={onClose}
              className="rounded-xl border border-zinc-700 px-4 py-2 text-xs font-medium text-zinc-300 hover:bg-zinc-800"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={loading}
              className="flex items-center gap-2 rounded-xl bg-gradient-to-r from-violet-600 to-fuchsia-600 px-4 py-2 text-xs font-semibold text-white hover:opacity-95 disabled:opacity-50"
            >
              {loading ? <Loader2 className="h-4 w-4 animate-spin" /> : <Sparkles className="h-4 w-4" />}
              {loading ? 'Downloading & Extracting Cuts...' : 'Import Real Video'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
