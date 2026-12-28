import React, { useEffect, useRef, useState } from 'react';
import {
  Bookmark,
  Check,
  ChevronDown,
  ChevronUp,
  Film,
  Flame,
  Heart,
  Image as ImageIcon,
  LayoutGrid,
  Loader2,
  Music2,
  Play,
  Plus,
  Search,
  Share2,
  Smartphone,
  Upload,
  Volume2,
  VolumeX,
  Wand2,
  X,
} from 'lucide-react';
import type {
  AppConfig,
  AudioTrack,
  Creator,
  CreatorPullStatus,
  FeedVideo,
  MediaAsset,
  TrendModelState,
  VideoProject,
} from '../types';
import { api } from '../api';
import { ImportModal } from './ImportModal';

interface FeedViewProps {
  config: AppConfig;
  feed: FeedVideo[];
  media: MediaAsset[];
  audioTracks: AudioTrack[];
  activeNiche: string;
  activeSort: string;
  onFilterChange: (niche: string, sort: string) => void;
  onFeedItemUpdated: (item: FeedVideo, model: TrendModelState) => void;
  onImported: (item: FeedVideo, model: TrendModelState) => void;
  onMediaAdded: (items: MediaAsset[]) => void;
  onProjectCreated: (project: VideoProject) => void;
}

function formatCount(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`;
  return String(n);
}

const TemplateCard: React.FC<{
  item: FeedVideo;
  creating: boolean;
  activeCount: number;
  onRollPreview: () => void;
  onOpenInFeed: () => void;
}> = ({ item, creating, activeCount, onRollPreview, onOpenInFeed }) => {
  const vidRef = useRef<HTMLVideoElement | null>(null);

  return (
    <div
      onMouseEnter={() => vidRef.current?.play().catch(() => {})}
      onMouseLeave={() => {
        if (vidRef.current) {
          vidRef.current.pause();
          vidRef.current.currentTime = 0;
        }
      }}
      className="group relative flex flex-col overflow-hidden rounded-[22px] border border-white/[0.07] bg-[#101016] transition-all duration-200 hover:-translate-y-0.5 hover:border-violet-500/40 hover:shadow-xl hover:shadow-violet-950/30"
    >
      <div
        onClick={onOpenInFeed}
        className="relative aspect-[9/15] w-full cursor-pointer overflow-hidden bg-black"
      >
        <video
          ref={vidRef}
          src={item.video_url}
          poster={item.thumb_url}
          muted
          loop
          playsInline
          preload="metadata"
          className="h-full w-full object-cover transition duration-300 group-hover:scale-[1.04]"
        />
        <div className="pointer-events-none absolute inset-x-0 top-0 flex items-center justify-between bg-gradient-to-b from-black/70 to-transparent p-3">
          <span className="rounded-full bg-black/55 backdrop-blur-md px-2 py-0.5 text-[10px] font-semibold text-white">
            {item.slots.length} Scenes · {item.total_duration}s
          </span>
          <span className="inline-flex items-center gap-1 rounded-full bg-black/55 backdrop-blur-md px-2 py-0.5 text-[10px] font-semibold text-amber-300">
            <Flame className="h-2.5 w-2.5 fill-amber-400 text-amber-400" />
            {item.trend_score}
          </span>
        </div>

        <div className="pointer-events-none absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/95 via-black/55 to-transparent p-3.5 pt-12">
          <div className="truncate text-xs font-bold text-white">{item.title}</div>
          <div className="mt-0.5 flex items-center gap-1.5 text-[11px] text-zinc-300">
            <span>{formatCount(item.views)} views</span>
            <span>·</span>
            <span className="truncate">{item.niche}</span>
          </div>
          {item.audio?.title && (
            <div className="mt-1 flex items-center gap-1 text-[10px] text-violet-300/90 opacity-0 transition-opacity duration-200 group-hover:opacity-100">
              <Music2 className="h-2.5 w-2.5 shrink-0" />
              <span className="truncate">{item.audio.title}</span>
            </div>
          )}
        </div>
      </div>

      <div className="p-2.5">
        <button
          onClick={onRollPreview}
          disabled={creating}
          className="flex w-full items-center justify-center gap-1.5 rounded-xl bg-white py-2 text-xs font-semibold text-zinc-950 hover:bg-violet-100 disabled:opacity-50 transition"
        >
          {creating ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
          ) : (
            <Wand2 className="h-3.5 w-3.5" />
          )}
          {creating
            ? 'Building...'
            : activeCount > 0
            ? `Roll with my ${activeCount}`
            : 'Edit this video'}
        </button>
      </div>
    </div>
  );
};

export const FeedView: React.FC<FeedViewProps> = ({
  config,
  feed,
  media,
  audioTracks,
  activeNiche,
  activeSort,
  onFilterChange,
  onFeedItemUpdated,
  onImported,
  onMediaAdded,
  onProjectCreated,
}) => {
  const [viewMode, setViewMode] = useState<'grid' | 'feed'>('grid');
  const [activeIndex, setActiveIndex] = useState(0);
  const [muted, setMuted] = useState(true);
  const [paused, setPaused] = useState(false);
  const [customTopic, setCustomTopic] = useState('');
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [uploading, setUploading] = useState(false);
  const [dragOver, setDragOver] = useState(false);
  const [creatingId, setCreatingId] = useState<string | null>(null);
  const [showImport, setShowImport] = useState(false);
  const [pullingTrending, setPullingTrending] = useState(false);
  const [templateQuery, setTemplateQuery] = useState('');
  const [toast, setToast] = useState<string | null>(null);
  const [creators, setCreators] = useState<Creator[]>([]);
  const [creatorPullStatus, setCreatorPullStatus] = useState<CreatorPullStatus | null>(null);
  const [creatorHandleFilter, setCreatorHandleFilter] = useState<string | null>(null);
  const [showCreatorModal, setShowCreatorModal] = useState(false);
  const [creatorText, setCreatorText] = useState('');
  const [importingCreators, setImportingCreators] = useState(false);

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const wheelLockRef = useRef<number>(0);
  const previousCreatorPullRef = useRef<CreatorPullStatus | null>(null);
  const startedCreatorPullRef = useRef(false);

  const userMedia = media.filter((m) => m.kind !== 'template' && !m.is_sample);

  const visibleFeed = feed.filter((item) => {
    const q = templateQuery.trim().toLowerCase();
    const matchesQuery =
      !q ||
      item.title.toLowerCase().includes(q) ||
      item.niche.toLowerCase().includes(q) ||
      item.creator.toLowerCase().includes(q) ||
      (item.audio?.title || '').toLowerCase().includes(q);
    const matchesCreator =
      activeNiche !== 'My Creators' ||
      !creatorHandleFilter ||
      item.creator.toLowerCase() === `@${creatorHandleFilter}`;
    return matchesQuery && matchesCreator;
  });

  useEffect(() => {
    setActiveIndex(0);
  }, [activeNiche, activeSort]);

  useEffect(() => {
    const valid = new Set(media.filter((m) => m.kind !== 'template').map((m) => m.id));
    setSelectedIds((prev) => prev.filter((id) => valid.has(id)));
  }, [media]);

  useEffect(() => {
    if (activeNiche !== 'My Creators') return;
    let active = true;
    const refreshCreatorList = async () => {
      try {
        const result = await api.getCreators();
        if (active) setCreators(result.creators);
      } catch {
        // keep the current creator list available while the API reconnects
      }
    };
    const pollStatus = async () => {
      try {
        const status = await api.getCreatorPullStatus();
        if (!active) return;
        const previous = previousCreatorPullRef.current;
        if (status.imported > (previous?.imported ?? 0)) {
          onFilterChange(activeNiche, activeSort);
          void refreshCreatorList();
        }
        const finished =
          (previous?.running && !status.running) ||
          (!previous && startedCreatorPullRef.current && !status.running && status.finished_at);
        if (finished) {
          onFilterChange(activeNiche, activeSort);
          void refreshCreatorList();
          if (status.imported > 0) {
            showToast(`Added ${status.imported} new videos from your creators`);
          }
          startedCreatorPullRef.current = false;
        }
        previousCreatorPullRef.current = status;
        setCreatorPullStatus(status);
      } catch {
        // status polling is retried on the next interval
      }
    };

    void refreshCreatorList();
    void pollStatus();
    const interval = window.setInterval(pollStatus, 2000);
    return () => {
      active = false;
      window.clearInterval(interval);
    };
  }, [activeNiche, activeSort, onFilterChange]);

  const current = feed[activeIndex] || feed[0];

  useEffect(() => {
    setPaused(false);
    if (viewMode === 'feed' && videoRef.current) {
      videoRef.current.currentTime = 0;
      videoRef.current.play().catch(() => {});
    }
  }, [current?.id, viewMode]);

  useEffect(() => {
    if (viewMode !== 'feed') return;
    const onKey = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
      if (e.key === 'ArrowDown' && activeIndex < feed.length - 1) {
        setActiveIndex((i) => i + 1);
      } else if (e.key === 'ArrowUp' && activeIndex > 0) {
        setActiveIndex((i) => i - 1);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [activeIndex, feed.length, viewMode]);

  const showToast = (msg: string) => {
    setToast(msg);
    setTimeout(() => setToast(null), 2600);
  };

  const handleReelWheel = (e: React.WheelEvent) => {
    const now = Date.now();
    if (now - wheelLockRef.current < 360) return;
    if (Math.abs(e.deltaY) < 28) return;
    wheelLockRef.current = now;
    if (e.deltaY > 0 && activeIndex < feed.length - 1) {
      setActiveIndex((i) => i + 1);
    } else if (e.deltaY < 0 && activeIndex > 0) {
      setActiveIndex((i) => i - 1);
    }
  };

  const togglePlay = () => {
    const v = videoRef.current;
    if (!v) return;
    if (v.paused) {
      v.play().catch(() => {});
      setPaused(false);
    } else {
      v.pause();
      setPaused(true);
    }
  };

  const handleInteract = async (action: 'like' | 'save' | 'share') => {
    if (!current) return;
    try {
      const res = await api.interactFeed(current.id, action);
      onFeedItemUpdated(res.item, res.trend_model);
      if (action === 'share') showToast('Saved trend signal');
    } catch {
      // ignore
    }
  };

  const handleMediaFiles = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    setUploading(true);
    try {
      const res = await api.uploadMedia(files, '');
      onMediaAdded(res.items);
      const newIds = res.items.map((i) => i.id);
      setSelectedIds((prev) => [...newIds, ...prev.filter((id) => !newIds.includes(id))]);
      showToast(`Added ${res.items.length} file${res.items.length > 1 ? 's' : ''} to Camera Roll`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Upload failed');
    } finally {
      setUploading(false);
    }
  };

  const handlePullTrending = async () => {
    setPullingTrending(true);
    try {
      const res = await api.discoverTrending({
        niche: activeNiche === 'My Creators' || activeNiche === 'External Import' ? 'All' : activeNiche,
        limit: 3,
      });
      onFilterChange(activeNiche, activeSort);
      showToast(
        res.imported_count > 0
          ? `Pulled ${res.imported_count} fresh real trending videos!`
          : 'Feed is already up to date with latest trending videos'
      );
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Could not pull trending videos');
    } finally {
      setPullingTrending(false);
    }
  };

  const handleImportCreators = async () => {
    if (!creatorText.trim()) return;
    setImportingCreators(true);
    previousCreatorPullRef.current = null;
    startedCreatorPullRef.current = true;
    try {
      const result = await api.importCreators(creatorText);
      setCreators(result.creators);
      setCreatorText('');
      setShowCreatorModal(false);
      if (!result.pull_started) startedCreatorPullRef.current = false;
      if (!result.pull_started) showToast('A creator pull is already running');
    } catch (err) {
      startedCreatorPullRef.current = false;
      showToast(err instanceof Error ? err.message : 'Could not add creators');
    } finally {
      setImportingCreators(false);
    }
  };

  const handlePullCreators = async () => {
    previousCreatorPullRef.current = null;
    startedCreatorPullRef.current = true;
    try {
      const status = await api.pullCreators({ per_creator: 2 });
      setCreatorPullStatus(status);
    } catch (err) {
      startedCreatorPullRef.current = false;
      showToast(err instanceof Error ? err.message : 'Could not start creator pull');
    }
  };

  const toggleSelect = (id: string) => {
    setSelectedIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]
    );
  };

  const handleRollPreview = async (template: FeedVideo, topic?: string) => {
    setCreatingId(template.id);
    try {
      const res = await api.autoCreateProject({
        template_video_id: template.id,
        topic: topic?.trim() || undefined,
        mode: selectedIds.length > 0 ? 'my_media' : 'original',
        ...(selectedIds.length > 0 ? { selected_media_ids: selectedIds } : {}),
        prefer_user_media: true,
      });
      setCustomTopic('');
      const status = res.rapid_cut &&
        (res.rapid_cut.merged || res.rapid_cut.dropped_low_quality > 0)
        ? `Used ${res.rapid_cut.used} real media items once each (no repeats)${
            res.rapid_cut.dropped_low_quality > 0
              ? ` — ${res.rapid_cut.dropped_low_quality} low-quality item${res.rapid_cut.dropped_low_quality === 1 ? '' : 's'} skipped`
              : ''
          }.`
        : null;
      if (status) {
        showToast(status);
        window.setTimeout(() => onProjectCreated(res.project), 1100);
      } else {
        onProjectCreated(res.project);
      }
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Could not create preview');
    } finally {
      setCreatingId(null);
    }
  };

  const fontLabel =
    config.fonts.find((f) => f.id === current?.font_id)?.label || current?.font_id || 'Bold Sans';

  const activeCount = selectedIds.length;

  return (
    <div className="flex h-full flex-col overflow-hidden bg-[#08080c]">
      {/* Minimal Top Bar */}
      <header className="flex items-center justify-between gap-3 border-b border-white/[0.06] px-6 py-3">
        <div className="relative flex-1 min-w-0">
          <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar pr-6">
            {config.niches.map((niche) => (
              <button
                key={niche}
                onClick={() => onFilterChange(niche, activeSort)}
                className={`whitespace-nowrap rounded-full px-3 py-1.5 text-xs font-medium transition-all duration-150 ${
                  activeNiche === niche
                    ? 'bg-white text-zinc-950'
                    : 'text-zinc-400 hover:bg-white/[0.06] hover:text-zinc-200'
                }`}
              >
                {niche}
              </button>
            ))}
          </div>
          <div className="pointer-events-none absolute inset-y-0 right-0 w-8 bg-gradient-to-l from-[#08080c] to-transparent" />
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {viewMode === 'grid' && (
            <>
              <div className="relative hidden md:block">
                <Search className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-zinc-500" />
                <input
                  type="text"
                  value={templateQuery}
                  onChange={(e) => setTemplateQuery(e.target.value)}
                  placeholder="Search templates..."
                  className="w-40 rounded-xl border border-white/[0.08] bg-white/[0.03] pl-8 pr-7 py-1.5 text-xs text-white placeholder-zinc-500 focus:border-violet-500 focus:w-52 focus:outline-none transition-all"
                />
                {templateQuery && (
                  <button
                    onClick={() => setTemplateQuery('')}
                    className="absolute right-2 top-1/2 -translate-y-1/2 text-zinc-500 hover:text-white"
                  >
                    <X className="h-3 w-3" />
                  </button>
                )}
              </div>

              <select
                value={activeSort}
                onChange={(e) => onFilterChange(activeNiche, e.target.value)}
                className="rounded-xl border border-white/[0.08] bg-white/[0.03] px-2.5 py-1.5 text-xs font-medium text-zinc-300 focus:border-violet-500 focus:outline-none"
                title="Sort templates"
              >
                <option value="trending" className="bg-zinc-900">Trending</option>
                <option value="views" className="bg-zinc-900">Most Views</option>
                <option value="newest" className="bg-zinc-900">Newest</option>
              </select>
            </>
          )}

          {/* Grid vs Reel Feed toggle */}
          <div className="flex items-center rounded-xl border border-white/[0.08] bg-white/[0.03] p-0.5">
            <button
              onClick={() => setViewMode('grid')}
              className={`flex items-center gap-1 rounded-lg px-2.5 py-1 text-xs font-medium transition ${
                viewMode === 'grid' ? 'bg-white text-zinc-950' : 'text-zinc-400 hover:text-white'
              }`}
              title="Explore Templates Grid"
            >
              <LayoutGrid className="h-3.5 w-3.5" />
              Explore
            </button>
            <button
              onClick={() => setViewMode('feed')}
              className={`flex items-center gap-1 rounded-lg px-2.5 py-1 text-xs font-medium transition ${
                viewMode === 'feed' ? 'bg-white text-zinc-950' : 'text-zinc-400 hover:text-white'
              }`}
              title="Vertical Reel Feed"
            >
              <Smartphone className="h-3.5 w-3.5" />
              Feed
            </button>
          </div>

          <button
            onClick={handlePullTrending}
            disabled={pullingTrending}
            className="flex items-center gap-1.5 rounded-xl border border-white/[0.1] bg-white/[0.04] px-3 py-1.5 text-xs font-semibold text-zinc-200 hover:bg-white/[0.08] disabled:opacity-50 transition"
            title="Pull real viral vertical Shorts from top creators (no login needed)"
          >
            {pullingTrending ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin text-violet-400" />
            ) : (
              <Flame className="h-3.5 w-3.5 text-amber-400" />
            )}
            <span className="hidden sm:inline">{pullingTrending ? 'Pulling...' : 'Pull Trending'}</span>
          </button>

          <button
            onClick={() => setShowImport(true)}
            className="flex items-center gap-1.5 rounded-xl bg-violet-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-violet-500 transition"
          >
            <Plus className="h-3.5 w-3.5" />
            Import Reel
          </button>
        </div>
      </header>

      {/* EXPLORE GRID VIEW (Roll Style) */}
      {viewMode === 'grid' ? (
        <div className="flex-1 overflow-y-auto p-6 space-y-6">
          {activeNiche === 'My Creators' && (
            <section className="rounded-2xl border border-white/[0.07] bg-[#101016] p-4 sm:p-5">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <h2 className="text-sm font-semibold text-white">My Creators</h2>
                  <p className="mt-1 text-xs text-zinc-500">
                    Follow their public Shorts and TikToks without connecting Instagram.
                  </p>
                  {creatorPullStatus?.running && (
                    <p className="mt-2 flex items-center gap-1.5 text-xs text-violet-300">
                      <Loader2 className="h-3 w-3 animate-spin" />
                      Pulling {creatorPullStatus.done}/{creatorPullStatus.total}
                      {creatorPullStatus.current_handle && ` · ${creatorPullStatus.current_handle}`}
                    </p>
                  )}
                </div>
                <div className="flex items-center gap-2">
                  <button
                    onClick={handlePullCreators}
                    disabled={creatorPullStatus?.running || creators.length === 0}
                    className="flex items-center gap-1.5 rounded-xl border border-white/[0.1] bg-white/[0.04] px-3 py-2 text-xs font-semibold text-zinc-200 hover:bg-white/[0.08] disabled:opacity-50 transition"
                  >
                    {creatorPullStatus?.running ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin text-violet-400" />
                    ) : (
                      <Flame className="h-3.5 w-3.5 text-amber-400" />
                    )}
                    Pull latest
                  </button>
                  {creators.length > 0 && (
                    <button
                      onClick={() => setShowCreatorModal(true)}
                      className="flex items-center gap-1.5 rounded-xl bg-violet-600 px-3 py-2 text-xs font-semibold text-white hover:bg-violet-500 transition"
                    >
                      <Plus className="h-3.5 w-3.5" />
                      Add creators
                    </button>
                  )}
                </div>
              </div>

              {creators.length === 0 ? (
                <div className="mt-4 rounded-xl border border-dashed border-white/[0.1] bg-white/[0.02] p-4">
                  <p className="mb-3 text-xs text-zinc-400">
                    Paste your Instagram following list or @handles to get started.
                  </p>
                  <textarea
                    value={creatorText}
                    onChange={(e) => setCreatorText(e.target.value)}
                    placeholder="Paste your Instagram following list or @handles"
                    rows={4}
                    className="w-full resize-y rounded-xl border border-white/[0.08] bg-black/30 px-3 py-2.5 text-xs text-white placeholder-zinc-500 focus:border-violet-500 focus:outline-none"
                  />
                  <button
                    onClick={handleImportCreators}
                    disabled={importingCreators || !creatorText.trim()}
                    className="mt-3 rounded-xl bg-violet-600 px-4 py-2 text-xs font-semibold text-white hover:bg-violet-500 disabled:opacity-50 transition"
                  >
                    {importingCreators ? 'Adding creators...' : 'Import creators'}
                  </button>
                </div>
              ) : (
                <>
                  <div className="no-scrollbar mt-4 flex gap-2 overflow-x-auto pb-1">
                    <button
                      onClick={() => setCreatorHandleFilter(null)}
                      className={`flex shrink-0 items-center gap-2 rounded-xl border px-3 py-2 text-left transition ${
                        creatorHandleFilter === null
                          ? 'border-violet-500/50 bg-violet-500/10'
                          : 'border-white/[0.07] bg-white/[0.02] hover:bg-white/[0.05]'
                      }`}
                    >
                      <span className="text-xs font-semibold text-zinc-200">All creators</span>
                    </button>
                    {creators.map((creator) => {
                      const source = creator.tiktok_url
                        ? 'TikTok'
                        : creator.youtube_url
                        ? 'YouTube'
                        : 'IG only';
                      return (
                        <button
                          key={creator.handle}
                          onClick={() => {
                            setCreatorHandleFilter((current) =>
                              current === creator.handle ? null : creator.handle
                            );
                            if (source === 'IG only' && creator.instagram_url) {
                              window.open(creator.instagram_url, '_blank', 'noopener,noreferrer');
                              showToast('Paste their Reel links via Import Reel');
                            }
                          }}
                          className={`flex shrink-0 items-center gap-2.5 rounded-xl border px-3 py-2 text-left transition ${
                            creatorHandleFilter === creator.handle
                              ? 'border-violet-500/50 bg-violet-500/10'
                              : 'border-white/[0.07] bg-white/[0.02] hover:bg-white/[0.05]'
                          }`}
                        >
                          <span className="flex h-8 w-8 items-center justify-center rounded-full bg-gradient-to-br from-violet-500/30 to-fuchsia-500/20 text-xs font-bold text-violet-200">
                            {creator.handle.charAt(0).toUpperCase()}
                          </span>
                          <span className="flex min-w-0 flex-col">
                            <span className="text-xs font-semibold text-zinc-100">
                              @{creator.handle}
                            </span>
                            <span className="mt-0.5 flex items-center gap-1.5 text-[10px] text-zinc-500">
                              <span className="rounded-full bg-white/[0.06] px-1.5 py-0.5 text-zinc-300">
                                {source}
                              </span>
                              {creator.video_count} videos
                            </span>
                          </span>
                        </button>
                      );
                    })}
                  </div>
                  {creatorHandleFilter &&
                    !creators.find((creator) => creator.handle === creatorHandleFilter)?.tiktok_url &&
                    !creators.find((creator) => creator.handle === creatorHandleFilter)?.youtube_url && (
                      <p className="mt-2 text-[11px] text-zinc-500">
                        Paste their Reel links via Import Reel.
                      </p>
                    )}
                </>
              )}
            </section>
          )}

          {/* Interactive Camera Roll Drop & Selection Bar */}
          <div
            onDragOver={(e) => {
              e.preventDefault();
              setDragOver(true);
            }}
            onDragLeave={() => setDragOver(false)}
            onDrop={(e) => {
              e.preventDefault();
              setDragOver(false);
              handleMediaFiles(e.dataTransfer.files);
            }}
            className={`flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-dashed px-5 py-3.5 transition-all duration-150 ${
              dragOver
                ? 'border-violet-400 bg-violet-500/15'
                : 'border-white/[0.1] bg-[#101016] hover:border-violet-500/40'
            }`}
          >
            <label className="flex cursor-pointer items-center gap-3 min-w-0">
              <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-violet-600/15 text-violet-300">
                {uploading ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <Upload className="h-4 w-4" />
                )}
              </div>
              <div className="min-w-0">
                <div className="text-xs font-semibold text-white truncate">
                  {uploading
                    ? 'Analyzing & adding to your Camera Roll...'
                    : userMedia.length > 0
                    ? `Camera Roll (${userMedia.length}) — select clips to remix or drop more`
                    : 'Drop your photos & videos here to build reels in 1 tap'}
                </div>
                <div className="text-[11px] text-zinc-500">
                  JPG, PNG, WEBP, MP4, MOV · Tap any template below for an Instant Preview
                </div>
              </div>
              <input
                type="file"
                multiple
                accept="image/*,video/*"
                className="hidden"
                onChange={(e) => {
                  handleMediaFiles(e.target.files);
                  e.target.value = '';
                }}
              />
            </label>

            <div className="flex items-center gap-2 flex-wrap">
              {userMedia.slice(0, 8).map((m) => {
                const orderIdx = selectedIds.indexOf(m.id);
                const isSelected = orderIdx !== -1;
                const qualityBadge = m.tags.includes('blurry')
                  ? 'Blurry'
                  : m.tags.includes('low-res')
                  ? 'Low-res'
                  : null;
                return (
                  <button
                    key={m.id}
                    type="button"
                    onClick={() => toggleSelect(m.id)}
                    title={`${m.title} (click to select order)`}
                    className={`relative h-10 w-8 overflow-hidden rounded-lg border transition-all ${
                      orderIdx !== -1
                        ? 'border-violet-400 ring-2 ring-violet-500/40 scale-105'
                        : isSelected
                        ? 'border-white/20 opacity-95 hover:opacity-100'
                        : 'border-white/[0.06] opacity-40 hover:opacity-80'
                    }`}
                  >
                    <img src={m.thumb_url} alt={m.title} className="h-full w-full object-cover" />
                    {qualityBadge && (
                      <span className="absolute bottom-0 left-0 right-0 truncate bg-amber-400 px-0.5 text-center text-[7px] font-bold leading-3 text-zinc-950">
                        {qualityBadge}
                      </span>
                    )}
                    {orderIdx !== -1 && (
                      <span className="absolute right-0.5 top-0.5 flex h-3.5 min-w-[14px] items-center justify-center rounded-full bg-violet-600 px-0.5 text-[8px] font-bold text-white">
                        {orderIdx + 1}
                      </span>
                    )}
                  </button>
                );
              })}
              {selectedIds.length > 0 && (
                <button
                  type="button"
                  onClick={() => setSelectedIds([])}
                  className="rounded-xl px-2 py-1.5 text-[11px] text-zinc-400 hover:text-white transition"
                >
                  Reset
                </button>
              )}
              <label className="cursor-pointer rounded-xl bg-white/[0.08] hover:bg-white/[0.14] px-3 py-1.5 text-xs font-medium text-white transition">
                + Add Media
                <input
                  type="file"
                  multiple
                  accept="image/*,video/*"
                  className="hidden"
                  onChange={(e) => {
                    handleMediaFiles(e.target.files);
                    e.target.value = '';
                  }}
                />
              </label>
            </div>
          </div>

          {/* Templates Grid */}
          {visibleFeed.length === 0 ? (
            <div className="flex flex-col items-center justify-center gap-3 py-20 text-center">
              <p className="text-sm text-zinc-400">
                {templateQuery
                  ? `No templates matching "${templateQuery}".`
                  : activeNiche === 'My Creators'
                  ? 'No videos from these creators yet. Pull latest to check for new Shorts and TikToks.'
                  : 'No templates in this category yet.'}
              </p>
              <button
                onClick={() =>
                  templateQuery
                    ? setTemplateQuery('')
                    : activeNiche === 'My Creators'
                    ? setShowCreatorModal(true)
                    : setShowImport(true)
                }
                className="rounded-xl bg-violet-600 px-4 py-2 text-xs font-semibold text-white"
              >
                {templateQuery
                  ? 'Clear Search'
                  : activeNiche === 'My Creators'
                  ? 'Add creators'
                  : 'Import Instagram / TikTok / YouTube Reel'}
              </button>
            </div>
          ) : (
            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 gap-4">
              {visibleFeed.map((item) => {
                const feedIdx = feed.findIndex((f) => f.id === item.id);
                return (
                  <TemplateCard
                    key={item.id}
                    item={item}
                    creating={creatingId === item.id}
                    activeCount={activeCount}
                    onRollPreview={() => handleRollPreview(item)}
                    onOpenInFeed={() => {
                      setActiveIndex(feedIdx >= 0 ? feedIdx : 0);
                      setViewMode('feed');
                    }}
                  />
                );
              })}
            </div>
          )}
        </div>
      ) : !current ? (
        <div className="flex flex-1 items-center justify-center text-sm text-zinc-400">
          No videos in this category yet.
        </div>
      ) : (
        /* VERTICAL REEL FEED VIEW */
        <div
          onWheel={handleReelWheel}
          className="flex flex-1 items-center justify-center gap-10 overflow-y-auto px-8 py-6"
        >
          <div className="flex flex-col items-center gap-2.5">
            <button
              onClick={() => setActiveIndex((i) => Math.max(0, i - 1))}
              disabled={activeIndex === 0}
              className="flex h-9 w-9 items-center justify-center rounded-full border border-white/[0.08] bg-white/[0.03] text-zinc-400 hover:bg-white/[0.08] hover:text-white disabled:opacity-25 transition"
            >
              <ChevronUp className="h-4 w-4" />
            </button>
            <div className="flex flex-col items-center gap-1.5 py-1">
              {feed.map((item, idx) => (
                <button
                  key={item.id}
                  onClick={() => setActiveIndex(idx)}
                  className={`w-1 rounded-full transition-all duration-200 ${
                    idx === activeIndex ? 'h-5 bg-white' : 'h-1.5 bg-zinc-700 hover:bg-zinc-500'
                  }`}
                />
              ))}
            </div>
            <button
              onClick={() => setActiveIndex((i) => Math.min(feed.length - 1, i + 1))}
              disabled={activeIndex >= feed.length - 1}
              className="flex h-9 w-9 items-center justify-center rounded-full border border-white/[0.08] bg-white/[0.03] text-zinc-400 hover:bg-white/[0.08] hover:text-white disabled:opacity-25 transition"
            >
              <ChevronDown className="h-4 w-4" />
            </button>
          </div>

          <div
            key={current.id}
            className="animate-reel relative h-[640px] w-[360px] shrink-0 overflow-hidden rounded-[28px] border border-white/[0.08] bg-black shadow-2xl shadow-black/60"
          >
            <video
              ref={videoRef}
              src={current.video_url}
              poster={current.thumb_url}
              className="h-full w-full cursor-pointer object-cover"
              autoPlay
              loop
              playsInline
              muted={muted}
              onClick={togglePlay}
            />

            <div className="pointer-events-none absolute inset-x-0 top-0 flex items-center justify-between bg-gradient-to-b from-black/60 to-transparent p-4">
              <span className="inline-flex items-center gap-1 rounded-full bg-black/50 backdrop-blur-md px-2.5 py-1 text-[11px] font-semibold text-amber-300">
                <Flame className="h-3 w-3 fill-amber-400 text-amber-400" />
                {current.trend_score}
              </span>
              <button
                onClick={() => setMuted((m) => !m)}
                className="pointer-events-auto flex h-8 w-8 items-center justify-center rounded-full bg-black/50 backdrop-blur-md text-white hover:bg-black/75 transition"
              >
                {muted ? <VolumeX className="h-3.5 w-3.5" /> : <Volume2 className="h-3.5 w-3.5" />}
              </button>
            </div>

            {paused && (
              <div
                onClick={togglePlay}
                className="absolute inset-0 flex cursor-pointer items-center justify-center bg-black/20"
              >
                <div className="flex h-14 w-14 items-center justify-center rounded-full bg-black/60 backdrop-blur-md text-white">
                  <Play className="h-6 w-6 fill-white ml-0.5" />
                </div>
              </div>
            )}

            <div className="absolute bottom-24 right-3 flex flex-col items-center gap-3.5">
              <button onClick={() => handleInteract('like')} className="flex flex-col items-center gap-1">
                <div
                  className={`flex h-10 w-10 items-center justify-center rounded-full backdrop-blur-md transition ${
                    current.user_liked ? 'bg-rose-500 text-white' : 'bg-black/45 text-white hover:bg-black/70'
                  }`}
                >
                  <Heart className={`h-4 w-4 ${current.user_liked ? 'fill-white' : ''}`} />
                </div>
                <span className="text-[10px] font-semibold text-white/90">{formatCount(current.likes)}</span>
              </button>

              <button onClick={() => handleInteract('save')} className="flex flex-col items-center gap-1">
                <div
                  className={`flex h-10 w-10 items-center justify-center rounded-full backdrop-blur-md transition ${
                    current.user_saved ? 'bg-amber-500 text-white' : 'bg-black/45 text-white hover:bg-black/70'
                  }`}
                >
                  <Bookmark className={`h-4 w-4 ${current.user_saved ? 'fill-white' : ''}`} />
                </div>
                <span className="text-[10px] font-semibold text-white/90">{formatCount(current.saves)}</span>
              </button>

              <button onClick={() => handleInteract('share')} className="flex flex-col items-center gap-1">
                <div className="flex h-10 w-10 items-center justify-center rounded-full bg-black/45 backdrop-blur-md text-white hover:bg-black/70 transition">
                  <Share2 className="h-4 w-4" />
                </div>
                <span className="text-[10px] font-semibold text-white/90">{formatCount(current.shares)}</span>
              </button>
            </div>

            <div className="pointer-events-none absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/85 via-black/40 to-transparent p-4 pt-12">
              <div className="flex items-center gap-2 mb-1">
                <span className="text-[13px] font-semibold text-white">{current.creator}</span>
                <span className="text-[11px] text-zinc-400">· {current.source_platform}</span>
              </div>
              <p className="text-xs text-zinc-200 line-clamp-2 pr-12">{current.caption}</p>
              <div className="mt-2 flex items-center gap-1.5 text-[11px] text-zinc-300">
                <Music2 className="h-3 w-3 text-violet-400 shrink-0" />
                <span className="truncate">{current.audio?.title || 'Original Audio'}</span>
              </div>
            </div>
          </div>

          <div className="flex w-[390px] max-w-full flex-col gap-5 rounded-3xl border border-white/[0.07] bg-[#101016] p-6">
            <div className="space-y-1.5">
              <h2 className="text-lg font-bold text-white leading-snug">{current.title}</h2>
              <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-zinc-400">
                <span>{current.slots.length} scenes</span>
                <span>·</span>
                <span>{current.total_duration}s</span>
                <span>·</span>
                <span>{fontLabel}</span>
                <span>·</span>
                <span>{formatCount(current.views)} views</span>
              </div>
            </div>

            <div className="space-y-2.5">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-zinc-200">Your Camera Roll</span>
                {userMedia.length > 0 && (
                  <span className="text-[11px] text-zinc-400">{activeCount} selected</span>
                )}
              </div>

              <label
                onDragOver={(e) => {
                  e.preventDefault();
                  setDragOver(true);
                }}
                onDragLeave={() => setDragOver(false)}
                onDrop={(e) => {
                  e.preventDefault();
                  setDragOver(false);
                  handleMediaFiles(e.dataTransfer.files);
                }}
                className={`flex cursor-pointer flex-col items-center justify-center gap-1.5 rounded-2xl border border-dashed px-4 py-5 text-center transition-all duration-150 ${
                  dragOver
                    ? 'border-violet-400 bg-violet-500/15'
                    : 'border-white/[0.12] bg-white/[0.02] hover:border-violet-500/50 hover:bg-white/[0.04]'
                }`}
              >
                {uploading ? (
                  <Loader2 className="h-5 w-5 animate-spin text-violet-400" />
                ) : (
                  <Upload className="h-5 w-5 text-zinc-400" />
                )}
                <div className="text-xs font-medium text-zinc-200">
                  {uploading ? 'Analyzing your media...' : 'Drop pictures or videos here'}
                </div>
                <div className="text-[11px] text-zinc-500">or click to choose · JPG, PNG, MP4, MOV</div>
                <input
                  type="file"
                  multiple
                  accept="image/*,video/*"
                  className="hidden"
                  onChange={(e) => {
                    handleMediaFiles(e.target.files);
                    e.target.value = '';
                  }}
                />
              </label>

              {userMedia.length > 0 && (
                <div className="grid grid-cols-4 gap-2 max-h-40 overflow-y-auto pt-0.5">
                  {userMedia.map((m) => {
                    const orderIdx = selectedIds.indexOf(m.id);
                    const isSelected = orderIdx !== -1;
                    const qualityBadge = m.tags.includes('blurry')
                      ? 'Blurry'
                      : m.tags.includes('low-res')
                      ? 'Low-res'
                      : null;
                    return (
                      <button
                        key={m.id}
                        type="button"
                        onClick={() => toggleSelect(m.id)}
                        className={`relative aspect-[3/4] overflow-hidden rounded-xl border transition-all ${
                          orderIdx !== -1
                            ? 'border-violet-500 ring-2 ring-violet-500/35'
                            : isSelected
                            ? 'border-white/20 opacity-95'
                            : 'border-white/[0.06] opacity-45 hover:opacity-80'
                        }`}
                        title={m.title}
                      >
                        <img src={m.thumb_url} alt={m.title} className="h-full w-full object-cover" />
                        {qualityBadge && (
                          <span className="absolute bottom-1 right-1 rounded bg-amber-400 px-1 py-0.5 text-[8px] font-bold leading-none text-zinc-950">
                            {qualityBadge}
                          </span>
                        )}
                        <div className="absolute left-1 bottom-1 flex h-4 w-4 items-center justify-center rounded-full bg-black/65 text-white">
                          {m.media_type === 'video' ? (
                            <Film className="h-2.5 w-2.5" />
                          ) : (
                            <ImageIcon className="h-2.5 w-2.5" />
                          )}
                        </div>
                        {orderIdx !== -1 ? (
                          <div className="absolute right-1 top-1 flex h-4 min-w-[16px] items-center justify-center rounded-full bg-violet-600 px-1 text-[9px] font-bold text-white">
                            {orderIdx + 1}
                          </div>
                        ) : selectedIds.length === 0 ? (
                          <div className="absolute right-1 top-1 flex h-4 w-4 items-center justify-center rounded-full bg-black/55 text-white/90">
                            <Check className="h-2.5 w-2.5" />
                          </div>
                        ) : null}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>

            <input
              type="text"
              value={customTopic}
              onChange={(e) => setCustomTopic(e.target.value)}
              placeholder="Custom opening text (optional)"
              className="w-full rounded-xl border border-white/[0.08] bg-white/[0.03] px-3.5 py-2.5 text-xs text-white placeholder-zinc-500 focus:border-violet-500 focus:outline-none transition"
            />

            <button
              onClick={() => handleRollPreview(current, customTopic)}
              disabled={creatingId === current.id || uploading}
              className="flex w-full items-center justify-center gap-2 rounded-2xl bg-gradient-to-r from-violet-600 to-fuchsia-600 py-3.5 text-sm font-semibold text-white shadow-lg shadow-violet-600/20 hover:opacity-95 disabled:opacity-50 transition"
            >
              {creatingId === current.id ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <Wand2 className="h-4 w-4" />
              )}
              {creatingId === current.id
                ? 'Building Roll Preview...'
                : activeCount > 0
                ? `Roll with my ${activeCount}`
                : 'Edit this video'}
            </button>
          </div>
        </div>
      )}

      {toast && (
        <div className="fixed bottom-6 left-1/2 -translate-x-1/2 z-50 rounded-full border border-white/10 bg-zinc-900/95 backdrop-blur-md px-4 py-2 text-xs font-medium text-white shadow-xl">
          {toast}
        </div>
      )}

      {showCreatorModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm">
          <div className="w-full max-w-lg rounded-2xl border border-white/[0.1] bg-[#111116] p-5 shadow-2xl">
            <div className="mb-4 flex items-start justify-between gap-4">
              <div>
                <h2 className="text-sm font-semibold text-white">Add creators</h2>
                <p className="mt-1 text-xs text-zinc-500">
                  Paste your Instagram following list or @handles.
                </p>
              </div>
              <button
                onClick={() => setShowCreatorModal(false)}
                className="rounded-lg p-1.5 text-zinc-400 hover:bg-white/[0.06] hover:text-white"
                aria-label="Close"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <textarea
              value={creatorText}
              onChange={(e) => setCreatorText(e.target.value)}
              placeholder="Paste your Instagram following list or @handles"
              rows={7}
              className="w-full resize-y rounded-xl border border-white/[0.08] bg-black/30 px-3 py-2.5 text-xs text-white placeholder-zinc-500 focus:border-violet-500 focus:outline-none"
            />
            <div className="mt-4 flex justify-end gap-2">
              <button
                onClick={() => setShowCreatorModal(false)}
                className="rounded-xl border border-white/[0.08] px-4 py-2 text-xs font-medium text-zinc-300 hover:bg-white/[0.05]"
              >
                Cancel
              </button>
              <button
                onClick={handleImportCreators}
                disabled={importingCreators || !creatorText.trim()}
                className="rounded-xl bg-violet-600 px-4 py-2 text-xs font-semibold text-white hover:bg-violet-500 disabled:opacity-50 transition"
              >
                {importingCreators ? 'Adding creators...' : 'Import creators'}
              </button>
            </div>
          </div>
        </div>
      )}

      {showImport && (
        <ImportModal
          config={config}
          audioTracks={audioTracks}
          onClose={() => setShowImport(false)}
          onImported={(item, model) => {
            onImported(item, model);
            handleRollPreview(item);
          }}
        />
      )}
    </div>
  );
};
