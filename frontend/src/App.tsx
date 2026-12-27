import { useEffect, useState } from 'react';
import {
  Brain,
  Camera,
  Clapperboard,
  Flame,
  FolderKanban,
  Loader2,
  Palette,
  Sparkles,
} from 'lucide-react';
import { api } from './api';
import type {
  AppConfig,
  AudioTrack,
  BrandKit,
  FeedVideo,
  InstagramStatus,
  MediaAsset,
  TrendModelState,
  VideoProject,
} from './types';
import { FeedView } from './components/FeedView';
import { EditorView } from './components/EditorView';
import { MediaVaultView } from './components/MediaVaultView';
import { TrendLabView } from './components/TrendLabView';
import { InstagramModal } from './components/InstagramModal';
import { BrandKitModal } from './components/BrandKitModal';

type TabId = 'feed' | 'editor' | 'vault' | 'trend';

export default function App() {
  const [tab, setTab] = useState<TabId>('feed');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [config, setConfig] = useState<AppConfig>({
    fonts: [],
    filters: [],
    niches: ['All'],
  });
  const [feed, setFeed] = useState<FeedVideo[]>([]);
  const [media, setMedia] = useState<MediaAsset[]>([]);
  const [audioTracks, setAudioTracks] = useState<AudioTrack[]>([]);
  const [projects, setProjects] = useState<VideoProject[]>([]);
  const [activeProjectId, setActiveProjectId] = useState<string | null>(null);
  const [trendModel, setTrendModel] = useState<TrendModelState | null>(null);
  const [igStatus, setIgStatus] = useState<InstagramStatus | null>(null);
  const [showIgModal, setShowIgModal] = useState(false);
  const [brandKit, setBrandKit] = useState<BrandKit>({
    font_id: 'clean-sans-bold',
    text_color: '#FFFFFF',
    bg_color: '#09090D',
    font_size: 46,
    apply_by_default: false,
  });
  const [showBrandModal, setShowBrandModal] = useState(false);

  const [activeNiche, setActiveNiche] = useState('All');
  const [activeSort, setActiveSort] = useState('trending');

  useEffect(() => {
    const boot = async () => {
      try {
        const [cfg, feedRes, mediaRes, audioRes, projRes, modelRes, igRes, kitRes] = await Promise.all([
          api.getConfig(),
          api.getFeed('All', 'trending'),
          api.getMedia(),
          api.getAudio(),
          api.getProjects(),
          api.getTrendModel(),
          api.getInstagramStatus().catch(() => null),
          api.getBrandKit().catch(() => null),
        ]);
        setConfig(cfg);
        setFeed(feedRes.items);
        setMedia(mediaRes.items);
        setAudioTracks(audioRes.items);
        setProjects(projRes.items);
        if (projRes.items[0]) {
          setActiveProjectId(projRes.items[0].id);
        }
        setTrendModel(modelRes);
        setIgStatus(igRes);
        if (kitRes) setBrandKit(kitRes);

        const params = new URLSearchParams(window.location.search);
        if (params.get('ig_connected') === '1' || params.get('ig_error')) {
          setShowIgModal(true);
          window.history.replaceState({}, '', window.location.pathname);
        }
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Failed to connect to TrendCut API');
      } finally {
        setLoading(false);
      }
    };
    boot();
  }, []);

  const refreshFeed = async (niche: string, sort: string) => {
    setActiveNiche(niche);
    setActiveSort(sort);
    try {
      const res = await api.getFeed(niche, sort);
      setFeed(res.items);
    } catch {
      // ignore
    }
  };

  const handleFeedItemUpdated = (item: FeedVideo, model: TrendModelState) => {
    setFeed((prev) => prev.map((f) => (f.id === item.id ? item : f)));
    setTrendModel(model);
  };

  const handleImported = async (item: FeedVideo, model: TrendModelState) => {
    setTrendModel(model);
    const audioRes = await api.getAudio();
    setAudioTracks(audioRes.items);
    setFeed((prev) => [item, ...prev.filter((f) => f.id !== item.id)]);
  };

  const handleProjectCreated = (project: VideoProject) => {
    setProjects((prev) => [project, ...prev.filter((p) => p.id !== project.id)]);
    setActiveProjectId(project.id);
    setTab('editor');
  };

  const handleProjectSaved = (project: VideoProject) => {
    setProjects((prev) => prev.map((p) => (p.id === project.id ? project : p)));
  };

  const handlePublishedToFeed = (item: FeedVideo, model: TrendModelState) => {
    setFeed((prev) => [item, ...prev]);
    setTrendModel(model);
  };

  if (loading) {
    return (
      <div className="flex h-screen w-screen items-center justify-center bg-[#09090d] text-zinc-300">
        <div className="flex items-center gap-3">
          <Loader2 className="h-5 w-5 animate-spin text-violet-400" />
          <span className="text-sm font-medium">Loading TrendCut Studio...</span>
        </div>
      </div>
    );
  }

  if (error) {
    return (
      <div className="flex h-screen w-screen items-center justify-center bg-[#09090d] p-6">
        <div className="max-w-md rounded-2xl border border-rose-500/30 bg-rose-500/10 p-6 text-center space-y-2">
          <h2 className="text-base font-bold text-white">Backend Connection Error</h2>
          <p className="text-xs text-rose-200">{error}</p>
        </div>
      </div>
    );
  }

  const userMediaCount = media.filter((m) => m.kind !== 'template' && !m.is_sample).length;

  const navItems: { id: TabId; label: string; icon: typeof Flame; badge?: number | string }[] = [
    { id: 'feed', label: 'Templates', icon: Flame },
    { id: 'editor', label: 'Roll Studio', icon: Clapperboard, badge: projects.length || undefined },
    {
      id: 'vault',
      label: 'Camera Roll',
      icon: FolderKanban,
      badge: userMediaCount > 0 ? userMediaCount : undefined,
    },
    { id: 'trend', label: 'Trend AI', icon: Brain },
  ];

  return (
    <div className="flex h-[100dvh] w-screen flex-col md:flex-row overflow-hidden bg-[#08080c] text-zinc-100">
      {/* Desktop Left Sidebar */}
      <aside className="hidden md:flex w-52 shrink-0 flex-col border-r border-white/[0.06] bg-[#0b0b10]">
        <div className="flex items-center gap-2.5 px-5 py-5">
          <div className="flex h-8 w-8 items-center justify-center rounded-xl bg-gradient-to-br from-violet-500 to-fuchsia-600 shadow-md shadow-violet-600/20">
            <Sparkles className="h-4 w-4 text-white" />
          </div>
          <div className="text-sm font-bold tracking-tight text-white">TrendCut</div>
        </div>

        <nav className="flex-1 px-3 pt-1 space-y-1">
          {navItems.map((item) => {
            const Icon = item.icon;
            const active = tab === item.id;
            return (
              <button
                key={item.id}
                onClick={() => setTab(item.id)}
                className={`flex w-full items-center justify-between rounded-xl px-3 py-2.5 text-[13px] font-medium transition-all duration-150 ${
                  active
                    ? 'bg-white/[0.08] text-white'
                    : 'text-zinc-400 hover:bg-white/[0.04] hover:text-zinc-200'
                }`}
              >
                <span className="flex items-center gap-2.5">
                  <Icon className={`h-4 w-4 ${active ? 'text-violet-400' : 'text-zinc-500'}`} />
                  {item.label}
                </span>
                {item.badge !== undefined && (
                  <span
                    className={`rounded-full px-1.5 py-0.5 text-[10px] font-semibold ${
                      active ? 'bg-violet-500/25 text-violet-200' : 'bg-white/[0.06] text-zinc-400'
                    }`}
                  >
                    {item.badge}
                  </span>
                )}
              </button>
            );
          })}
        </nav>

        <div className="p-3 space-y-1.5">
          <button
            onClick={() => setShowBrandModal(true)}
            className="flex w-full items-center justify-between rounded-xl px-3 py-2 text-xs font-medium transition-all duration-150 border border-white/[0.08] bg-white/[0.03] text-zinc-300 hover:bg-white/[0.07] hover:text-white"
          >
            <span className="flex items-center gap-2">
              <Palette className="h-3.5 w-3.5 text-violet-400" />
              Brand Kit
            </span>
            <span
              className="h-2.5 w-2.5 rounded-full border border-white/25"
              style={{
                backgroundColor:
                  brandKit.bg_color !== 'none' ? brandKit.bg_color : brandKit.text_color,
              }}
            />
          </button>

          <button
            onClick={() => setShowIgModal(true)}
            className={`flex w-full items-center justify-between rounded-xl px-3 py-2.5 text-xs font-medium transition-all duration-150 border ${
              igStatus?.connected
                ? 'border-emerald-500/25 bg-emerald-500/10 text-emerald-300 hover:bg-emerald-500/15'
                : 'border-white/[0.08] bg-white/[0.03] text-zinc-300 hover:bg-white/[0.07] hover:text-white'
            }`}
          >
            <span className="flex items-center gap-2 truncate">
              <Camera className="h-3.5 w-3.5 shrink-0 text-pink-400" />
              <span className="truncate">
                {igStatus?.connected && igStatus.account
                  ? `@${igStatus.account.username}`
                  : 'Pull Reels'}
              </span>
            </span>
            <span className="text-[10px] text-zinc-500">
              {igStatus?.connected ? 'Sync' : 'IG / YT'}
            </span>
          </button>
        </div>
      </aside>

      {/* Main Content Area */}
      <main className="flex-1 min-w-0 min-h-0 overflow-hidden">
        {tab === 'feed' && (
          <FeedView
            config={config}
            feed={feed}
            media={media}
            audioTracks={audioTracks}
            activeNiche={activeNiche}
            activeSort={activeSort}
            onFilterChange={refreshFeed}
            onFeedItemUpdated={handleFeedItemUpdated}
            onImported={handleImported}
            onMediaAdded={(items) => setMedia((prev) => [...items, ...prev])}
            onProjectCreated={handleProjectCreated}
          />
        )}

        {tab === 'editor' && (
          <EditorView
            config={config}
            brandKit={brandKit}
            projects={projects}
            activeProjectId={activeProjectId}
            media={media}
            audioTracks={audioTracks}
            onSelectProject={setActiveProjectId}
            onProjectSaved={handleProjectSaved}
            onMediaAdded={(items) => setMedia((prev) => [...items, ...prev])}
            onPublishedToFeed={handlePublishedToFeed}
            onGoToFeed={() => setTab('feed')}
          />
        )}

        {tab === 'vault' && (
          <MediaVaultView
            media={media}
            audioTracks={audioTracks}
            onMediaAdded={(items) => setMedia((prev) => [...items, ...prev])}
            onMediaDeleted={(id) => setMedia((prev) => prev.filter((m) => m.id !== id))}
            onAudioAdded={(item) => setAudioTracks((prev) => [item, ...prev])}
          />
        )}

        {tab === 'trend' && (
          <TrendLabView
            trendModel={trendModel}
            feed={feed}
            onModelUpdated={(m) => {
              setTrendModel(m);
              refreshFeed(activeNiche, activeSort);
            }}
            onProjectCreated={handleProjectCreated}
          />
        )}
      </main>

      {/* Mobile Native-Style Bottom Tab Bar */}
      <nav className="flex md:hidden items-center justify-around border-t border-white/[0.08] bg-[#0b0b10]/95 backdrop-blur-md px-2 py-2 pb-[max(0.5rem,env(safe-area-inset-bottom))]">
        {navItems.map((item) => {
          const Icon = item.icon;
          const active = tab === item.id;
          return (
            <button
              key={item.id}
              onClick={() => setTab(item.id)}
              className={`flex flex-col items-center gap-0.5 rounded-xl px-3 py-1 text-[10px] font-medium transition ${
                active ? 'text-violet-400' : 'text-zinc-500'
              }`}
            >
              <Icon className="h-5 w-5" />
              <span>{item.label}</span>
            </button>
          );
        })}
        <button
          onClick={() => setShowBrandModal(true)}
          className="flex flex-col items-center gap-0.5 rounded-xl px-3 py-1 text-[10px] font-medium text-zinc-500"
        >
          <Palette className="h-5 w-5 text-fuchsia-400" />
          <span>Brand</span>
        </button>
      </nav>

      {showBrandModal && (
        <BrandKitModal
          config={config}
          brandKit={brandKit}
          onClose={() => setShowBrandModal(false)}
          onSaved={setBrandKit}
        />
      )}

      {showIgModal && (
        <InstagramModal
          status={igStatus}
          onClose={() => setShowIgModal(false)}
          onStatusChange={setIgStatus}
          onSynced={async (model) => {
            setTrendModel(model);
            await refreshFeed(activeNiche, activeSort);
            const audioRes = await api.getAudio();
            setAudioTracks(audioRes.items);
          }}
        />
      )}
    </div>
  );
}
