import React, { useEffect, useState } from 'react';
import {
  Film,
  Image as ImageIcon,
  Loader2,
  Music2,
  Search,
  Trash2,
  Upload,
} from 'lucide-react';
import type { AudioTrack, MediaAsset, MediaSearchItem } from '../types';
import { api } from '../api';

interface MediaVaultViewProps {
  media: MediaAsset[];
  audioTracks: AudioTrack[];
  onMediaAdded: (items: MediaAsset[]) => void;
  onMediaDeleted: (id: string) => void;
  onAudioAdded: (item: AudioTrack) => void;
}

export const MediaVaultView: React.FC<MediaVaultViewProps> = ({
  media,
  audioTracks,
  onMediaAdded,
  onMediaDeleted,
  onAudioAdded,
}) => {
  const [tab, setTab] = useState<'visuals' | 'audio'>('visuals');
  const [filter, setFilter] = useState<'all' | 'mine' | 'image' | 'video'>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [uploading, setUploading] = useState(false);
  const [dragOver, setDragOver] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Audio upload state
  const [audioTitle, setAudioTitle] = useState('');
  const [audioArtist, setAudioArtist] = useState('');
  const [audioBpm, setAudioBpm] = useState(124);
  const [audioFile, setAudioFile] = useState<File | null>(null);
  const [playingAudioId, setPlayingAudioId] = useState<string | null>(null);
  const [searchResults, setSearchResults] = useState<MediaSearchItem[] | null>(null);

  useEffect(() => {
    const query = searchQuery.trim();
    if (!query || tab !== 'visuals') {
      setSearchResults(null);
      return;
    }
    setSearchResults(null);
    let active = true;
    const timer = window.setTimeout(() => {
      api
        .searchMedia(query, 40)
        .then(({ items }) => {
          if (active) setSearchResults(items);
        })
        .catch(() => {
          if (active) setSearchResults(null);
        });
    }, 250);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [searchQuery, tab]);

  const handleVisualUpload = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    setUploading(true);
    setError(null);
    try {
      const res = await api.uploadMedia(files, '');
      onMediaAdded(res.items);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Upload failed');
    } finally {
      setUploading(false);
    }
  };

  const handleAudioUpload = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!audioFile) return;
    setUploading(true);
    setError(null);
    try {
      const res = await api.uploadAudio(
        audioFile,
        audioTitle || audioFile.name.replace(/\.[^.]+$/, ''),
        audioArtist || 'Custom Track',
        audioBpm
      );
      onAudioAdded(res.item);
      setAudioFile(null);
      setAudioTitle('');
      setAudioArtist('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Audio upload failed');
    } finally {
      setUploading(false);
    }
  };

  const handleDelete = async (id: string) => {
    try {
      await api.deleteMedia(id);
      onMediaDeleted(id);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not delete item');
    }
  };

  const availableMedia = media.filter((m) => m.kind !== 'template');
  const passesFilter = (m: MediaAsset) => {
    if (filter === 'mine' && m.is_sample) return false;
    if (filter === 'image' && m.media_type !== 'image') return false;
    if (filter === 'video' && m.media_type !== 'video') return false;
    return true;
  };
  const filteredMedia = searchResults
    ? searchResults.filter(passesFilter)
    : availableMedia.filter((m) => {
        if (!passesFilter(m)) return false;
        const q = searchQuery.trim().toLowerCase();
        if (q) {
          return (
            m.title.toLowerCase().includes(q) ||
            m.media_type.toLowerCase().includes(q) ||
            m.tags.some((t) => t.toLowerCase().includes(q))
          );
        }
        return true;
      });

  const userCount = availableMedia.filter((m) => !m.is_sample).length;

  return (
    <div className="flex h-full flex-col overflow-hidden bg-[#08080c]">
      <header className="flex items-center justify-between gap-3 border-b border-white/[0.06] px-6 py-4">
        <div>
          <h1 className="text-base font-bold text-white">Camera Roll</h1>
          <p className="text-xs text-zinc-400">
            Drop photos, video clips, or songs — auto-analyzed for instant Roll search & scene matching.
          </p>
        </div>

        <div className="flex items-center gap-1 rounded-xl bg-white/[0.04] p-1 border border-white/[0.06]">
          <button
            onClick={() => setTab('visuals')}
            className={`flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition ${
              tab === 'visuals' ? 'bg-white text-zinc-950' : 'text-zinc-400 hover:text-zinc-200'
            }`}
          >
            <ImageIcon className="h-3.5 w-3.5" />
            Photos & Videos
          </button>
          <button
            onClick={() => setTab('audio')}
            className={`flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition ${
              tab === 'audio' ? 'bg-white text-zinc-950' : 'text-zinc-400 hover:text-zinc-200'
            }`}
          >
            <Music2 className="h-3.5 w-3.5" />
            Audio
          </button>
        </div>
      </header>

      <div className="flex-1 overflow-y-auto p-6 space-y-6">
        {error && (
          <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 px-4 py-2.5 text-xs text-rose-300">
            {error}
          </div>
        )}

        {tab === 'visuals' ? (
          <>
            {/* Drag & Drop Upload Zone */}
            <label
              onDragOver={(e) => {
                e.preventDefault();
                setDragOver(true);
              }}
              onDragLeave={() => setDragOver(false)}
              onDrop={(e) => {
                e.preventDefault();
                setDragOver(false);
                handleVisualUpload(e.dataTransfer.files);
              }}
              className={`flex cursor-pointer flex-col items-center justify-center gap-2 rounded-3xl border border-dashed py-8 px-6 text-center transition-all duration-150 ${
                dragOver
                  ? 'border-violet-400 bg-violet-500/15'
                  : 'border-white/[0.12] bg-[#101016] hover:border-violet-500/50 hover:bg-white/[0.03]'
              }`}
            >
              <div className="flex h-11 w-11 items-center justify-center rounded-2xl bg-violet-600/15 text-violet-300">
                {uploading ? (
                  <Loader2 className="h-5 w-5 animate-spin" />
                ) : (
                  <Upload className="h-5 w-5" />
                )}
              </div>
              <div className="text-sm font-semibold text-white">
                {uploading ? 'Uploading your files...' : 'Drop photos & videos here, or click to upload'}
              </div>
              <div className="text-xs text-zinc-500">
                JPG, PNG, WEBP, GIF, MP4, MOV, WEBM · Select multiple at once
              </div>
              <input
                type="file"
                multiple
                accept="image/*,video/*"
                className="hidden"
                onChange={(e) => {
                  handleVisualUpload(e.target.files);
                  e.target.value = '';
                }}
              />
            </label>

            {/* Filter Pills + Instant Search */}
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-1.5">
                {[
                  { id: 'all', label: `All (${availableMedia.length})` },
                  { id: 'mine', label: `My Uploads (${userCount})` },
                  { id: 'video', label: `Videos (${availableMedia.filter((m) => m.media_type === 'video').length})` },
                  { id: 'image', label: `Photos (${availableMedia.filter((m) => m.media_type === 'image').length})` },
                ].map((f) => (
                  <button
                    key={f.id}
                    onClick={() => setFilter(f.id as typeof filter)}
                    className={`rounded-full px-3.5 py-1.5 text-xs font-medium transition ${
                      filter === f.id
                        ? 'bg-white text-zinc-950'
                        : 'text-zinc-400 hover:bg-white/[0.06] hover:text-zinc-200'
                    }`}
                  >
                    {f.label}
                  </button>
                ))}
              </div>

              <div className="relative w-64">
                <Search className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-zinc-500" />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Search by meaning (studying, coffee, beach...)"
                  className="w-full rounded-xl border border-white/[0.08] bg-white/[0.03] pl-8 pr-3 py-1.5 text-xs text-white placeholder-zinc-500 focus:border-violet-500 focus:outline-none"
                />
              </div>
            </div>

            {/* Clean Gallery Grid */}
            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 gap-4">
              {filteredMedia.map((item) => {
                const qualityBadge = item.tags.includes('blurry')
                  ? 'Blurry'
                  : item.tags.includes('low-res')
                  ? 'Low-res'
                  : null;
                return (
                  <div
                    key={item.id}
                    className="group relative overflow-hidden rounded-2xl border border-white/[0.07] bg-[#101016]"
                  >
                  <div className="relative aspect-[9/14] w-full overflow-hidden bg-zinc-950">
                    <img
                      src={item.thumb_url}
                      alt={item.title}
                      className="h-full w-full object-cover transition duration-300 group-hover:scale-105"
                    />
                    <div className="absolute left-2.5 top-2.5 flex items-center gap-1 rounded-full bg-black/60 backdrop-blur-md px-2 py-0.5 text-[10px] font-medium text-white">
                      {item.media_type === 'video' ? (
                        <>
                          <Film className="h-3 w-3 text-cyan-400" />
                          {item.duration}s
                        </>
                      ) : (
                        <>
                          <ImageIcon className="h-3 w-3 text-violet-400" />
                          Photo
                        </>
                      )}
                    </div>
                    {qualityBadge && (
                      <span className="absolute right-2.5 bottom-11 rounded bg-amber-400 px-1.5 py-0.5 text-[9px] font-bold text-zinc-950">
                        {qualityBadge}
                      </span>
                    )}
                    {!item.is_sample ? (
                      <button
                        onClick={() => handleDelete(item.id)}
                        className="absolute right-2.5 top-2.5 opacity-0 group-hover:opacity-100 rounded-full bg-black/70 p-1.5 text-zinc-200 hover:bg-rose-600 hover:text-white transition"
                        title="Delete"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    ) : (
                      <span className="absolute right-2.5 top-2.5 rounded-full bg-black/55 backdrop-blur-md px-2 py-0.5 text-[10px] text-zinc-300">
                        Starter
                      </span>
                    )}
                    <div className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/80 to-transparent px-3 py-2.5">
                      <div className="truncate text-xs font-medium text-white">{item.title}</div>
                    </div>
                  </div>
                  </div>
                );
              })}
            </div>
          </>
        ) : (
          <div className="space-y-6">
            <form
              onSubmit={handleAudioUpload}
              className="rounded-3xl border border-white/[0.07] bg-[#101016] p-5 grid grid-cols-1 md:grid-cols-5 gap-3 items-end"
            >
              <div>
                <label className="block text-[11px] font-medium text-zinc-400 mb-1">Song Title</label>
                <input
                  type="text"
                  value={audioTitle}
                  onChange={(e) => setAudioTitle(e.target.value)}
                  placeholder="Track name"
                  className="w-full rounded-xl border border-white/[0.08] bg-white/[0.03] px-3 py-2 text-xs text-white focus:border-violet-500 focus:outline-none"
                />
              </div>
              <div>
                <label className="block text-[11px] font-medium text-zinc-400 mb-1">Artist</label>
                <input
                  type="text"
                  value={audioArtist}
                  onChange={(e) => setAudioArtist(e.target.value)}
                  placeholder="Artist"
                  className="w-full rounded-xl border border-white/[0.08] bg-white/[0.03] px-3 py-2 text-xs text-white focus:border-violet-500 focus:outline-none"
                />
              </div>
              <div>
                <label className="block text-[11px] font-medium text-zinc-400 mb-1">BPM</label>
                <input
                  type="number"
                  min={60}
                  max={200}
                  value={audioBpm}
                  onChange={(e) => setAudioBpm(Number(e.target.value))}
                  className="w-full rounded-xl border border-white/[0.08] bg-white/[0.03] px-3 py-2 text-xs text-white focus:border-violet-500 focus:outline-none"
                />
              </div>
              <div>
                <label className="block text-[11px] font-medium text-zinc-400 mb-1">Audio File</label>
                <input
                  type="file"
                  accept="audio/*"
                  onChange={(e) => setAudioFile(e.target.files?.[0] || null)}
                  className="w-full text-xs text-zinc-300 file:mr-2 file:rounded-lg file:border-0 file:bg-white/10 file:px-2.5 file:py-1.5 file:text-xs file:text-white"
                />
              </div>
              <button
                type="submit"
                disabled={!audioFile || uploading}
                className="flex items-center justify-center gap-2 rounded-xl bg-violet-600 px-4 py-2 text-xs font-semibold text-white hover:bg-violet-500 disabled:opacity-40 transition"
              >
                <Upload className="h-3.5 w-3.5" />
                Add Song
              </button>
            </form>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              {audioTracks.map((tr) => (
                <div
                  key={tr.id}
                  className="flex items-center justify-between gap-4 rounded-2xl border border-white/[0.07] bg-[#101016] p-4"
                >
                  <div className="flex items-center gap-3 min-w-0">
                    <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-violet-600/15 text-violet-400">
                      <Music2 className="h-5 w-5" />
                    </div>
                    <div className="min-w-0">
                      <div className="truncate text-sm font-semibold text-white">{tr.title}</div>
                      <div className="text-xs text-zinc-400">
                        {tr.artist} · {tr.bpm} BPM
                      </div>
                    </div>
                  </div>
                  <audio
                    controls
                    src={tr.url}
                    onPlay={() => setPlayingAudioId(tr.id)}
                    className={`h-8 w-44 ${playingAudioId === tr.id ? 'opacity-100' : 'opacity-80'}`}
                  />
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
