import { type CSSProperties, type PointerEvent as ReactPointerEvent, type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  Bell,
  Bookmark,
  Camera,
  Check,
  ChevronDown,
  ChevronRight,
  CirclePlay,
  Clock3,
  Crop,
  Download,
  Ellipsis,
  Film,
  Folder,
  Grid2X2,
  Heart,
  ImagePlus,
  Loader2,
  MoreHorizontal,
  Music2,
  Pause,
  Play,
  Plus,
  RotateCcw,
  Search,
  Send,
  Shuffle,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  Type,
  Upload,
  User,
  UserPlus,
  Zap,
  Volume2,
  VolumeX,
  WandSparkles,
  X,
} from 'lucide-react';
import { api } from './api';
import type {
  AppConfig,
  AudioTrack,
  BrandKit,
  Creator,
  CreatorPullStatus,
  FeedVideo,
  InstagramStatus,
  MediaAsset,
  MediaSearchItem,
  TextOverlay,
  TimelineSlot,
  TrendModelState,
  VideoProject,
} from './types';

type MainTab = 'feed' | 'search' | 'drafts' | 'profile';
type View = MainTab | 'creator' | 'template' | 'camera' | 'brand' | 'editor' | 'suggestions' | 'processing' | 'export';
type Snapshot = Pick<VideoProject, 'title' | 'audio_id' | 'audio_volume' | 'filter_preset' | 'slots' | 'text_overlays'>;

const DEFAULT_BRAND: BrandKit = {
  font_id: 'clean-sans-bold',
  text_color: '#FFFFFF',
  bg_color: 'none',
  font_size: 46,
  apply_by_default: false,
  stroke_enabled: false,
  stroke_color: '#000000',
};

const NICHES = [
  'All',
  'Mindset',
  'Motivational',
  'Aspirational',
  'Tech',
  'AI',
  'Coding',
  'Business',
  'Startups',
  'Money',
  'Fitness',
  'Health',
  'Lifestyle',
  'Productivity',
  'Study',
  'Content Creation',
];

const cx = (...classes: Array<string | false | null | undefined>) => classes.filter(Boolean).join(' ');
const count = (n: number) => Intl.NumberFormat('en', { notation: n > 9999 ? 'compact' : 'standard' }).format(n || 0);
const timeLabel = (seconds: number) => `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, '0')}`;
const relativeTime = (value: string) => {
  const seconds = Math.max(0, (Date.now() - new Date(value).getTime()) / 1000);
  if (seconds < 60) return 'Just now';
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m ago`;
  if (seconds < 86400) return `${Math.floor(seconds / 3600)}h ago`;
  return `${Math.floor(seconds / 86400)}d ago`;
};
const hslHex = (h: number, s: number, l: number) => {
  const saturation = s / 100;
  const lightness = l / 100;
  const chroma = (1 - Math.abs(2 * lightness - 1)) * saturation;
  const x = chroma * (1 - Math.abs((h / 60) % 2 - 1));
  const m = lightness - chroma / 2;
  const parts = h < 60 ? [chroma, x, 0] : h < 120 ? [x, chroma, 0] : h < 180 ? [0, chroma, x] : h < 240 ? [0, x, chroma] : h < 300 ? [x, 0, chroma] : [chroma, 0, x];
  return `#${parts.map((value) => Math.round((value + m) * 255).toString(16).padStart(2, '0')).join('')}`;
};

function useMediaQuery(query: string) {
  const [matches, setMatches] = useState(() => window.matchMedia(query).matches);
  useEffect(() => {
    const mediaQuery = window.matchMedia(query);
    const update = () => setMatches(mediaQuery.matches);
    update();
    mediaQuery.addEventListener('change', update);
    return () => mediaQuery.removeEventListener('change', update);
  }, [query]);
  return matches;
}

export default function RollApp() {
  const [view, setView] = useState<View>('feed');
  const [feed, setFeed] = useState<FeedVideo[]>([]);
  const [media, setMedia] = useState<MediaAsset[]>([]);
  const [audio, setAudio] = useState<AudioTrack[]>([]);
  const [projects, setProjects] = useState<VideoProject[]>([]);
  const [creators, setCreators] = useState<Creator[]>([]);
  const [config, setConfig] = useState<AppConfig>({ fonts: [], filters: [], niches: NICHES });
  const [brand, setBrand] = useState<BrandKit>(DEFAULT_BRAND);
  const [ig, setIg] = useState<InstagramStatus | null>(null);
  const [trend, setTrend] = useState<TrendModelState | null>(null);
  const [pullStatus, setPullStatus] = useState<CreatorPullStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [tab, setTab] = useState<MainTab>('feed');
  const [sort, setSort] = useState<'suggested' | 'following'>('suggested');
  const [niche, setNiche] = useState('All');
  const [creatorHandle, setCreatorHandle] = useState('');
  const [creatorItems, setCreatorItems] = useState<FeedVideo[]>([]);
  const [selectedTemplate, setSelectedTemplate] = useState<FeedVideo | null>(null);
  const [projectId, setProjectId] = useState('');
  const [suggestionSlot, setSuggestionSlot] = useState(0);
  const [exportProject, setExportProject] = useState<VideoProject | null>(null);
  const [showUseTemplate, setShowUseTemplate] = useState(false);
  const [selectedMediaIds, setSelectedMediaIds] = useState<string[]>([]);
  const [processingStage, setProcessingStage] = useState(0);
  const [processingError, setProcessingError] = useState('');
  const [toast, setToast] = useState('');
  const [showIgModal, setShowIgModal] = useState(false);
  const [showAddCreators, setShowAddCreators] = useState(false);
  const [creatorText, setCreatorText] = useState('');
  const [creatorBusy, setCreatorBusy] = useState(false);
  const isDesktop = useMediaQuery('(min-width: 601px)');
  const userMedia = useMemo(() => media.filter((item) => item.kind !== 'template' && !item.is_sample), [media]);
  const currentProject = useMemo(() => projects.find((item) => item.id === projectId) || null, [projects, projectId]);

  const refreshFeed = useCallback(async (nextNiche = niche, nextSort = sort, creator = '') => {
    const result = await api.getFeed(nextNiche, nextSort, creator || undefined);
    setFeed(result.items);
  }, [niche, sort]);

  const refreshCreators = useCallback(async () => {
    const result = await api.getCreators();
    setCreators(result.creators);
  }, []);

  useEffect(() => {
    let active = true;
    Promise.all([
      api.getConfig(),
      api.getFeed('All', 'suggested'),
      api.getMedia(),
      api.getAudio(),
      api.getProjects(),
      api.getCreators(),
      api.getTrendModel(),
      api.getInstagramStatus().catch(() => null),
      api.getBrandKit().catch(() => DEFAULT_BRAND),
      api.getCreatorPullStatus().catch(() => null),
    ]).then(([cfg, f, m, a, p, c, t, i, b, pull]) => {
      if (!active) return;
      setConfig(cfg);
      setFeed(f.items);
      setMedia(m.items);
      setAudio(a.items);
      setProjects(p.items);
      setCreators(c.creators);
      setTrend(t);
      setIg(i);
      setBrand(b || DEFAULT_BRAND);
      setPullStatus(pull);
    }).catch((err) => {
      if (active) setError(err instanceof Error ? err.message : 'Could not connect to TrendCut');
    }).finally(() => {
      if (active) setLoading(false);
    });
    return () => { active = false; };
  }, []);

  useEffect(() => {
    if (!toast) return;
    const timer = window.setTimeout(() => setToast(''), 2400);
    return () => window.clearTimeout(timer);
  }, [toast]);

  const chooseTab = (next: MainTab) => {
    setTab(next);
    setView(next);
  };

  const openCreator = async (handle: string) => {
    setCreatorHandle(handle.replace(/^@/, ''));
    setView('creator');
    try {
      const result = await api.getCreator(handle);
      setCreatorItems(result.items);
    } catch {
      setCreatorItems([]);
    }
  };

  const openEditor = (project: VideoProject) => {
    setProjectId(project.id);
    setProjects((previous) => [project, ...previous.filter((item) => item.id !== project.id)]);
    setView('editor');
  };

  const updateProject = (project: VideoProject) => {
    setProjects((previous) => [project, ...previous.filter((item) => item.id !== project.id)]);
  };

  const addMedia = (items: MediaAsset[]) => setMedia((previous) => [...items, ...previous.filter((m) => !items.some((item) => item.id === m.id))]);

  const createProject = async (mode: 'original' | 'my_media', ids: string[] = [], templateOverride?: FeedVideo) => {
    const template = templateOverride || selectedTemplate;
    if (!template) return;
    setShowUseTemplate(false);
    setView('processing');
    setProcessingError('');
    setProcessingStage(0);
    const firstTimer = window.setTimeout(() => setProcessingStage(1), 650);
    const secondTimer = window.setTimeout(() => setProcessingStage(2), 1350);
    try {
      const result = await api.autoCreateProject({
        template_video_id: template.id,
        mode,
        ...(ids.length ? { selected_media_ids: ids } : {}),
        prefer_user_media: true,
      });
      window.clearTimeout(firstTimer);
      window.clearTimeout(secondTimer);
      setProcessingStage(2);
      updateProject(result.project);
      setProjectId(result.project.id);
      window.setTimeout(() => setView('editor'), 350);
    } catch (err) {
      window.clearTimeout(firstTimer);
      window.clearTimeout(secondTimer);
      setProcessingError(err instanceof Error ? err.message : 'Could not roll this template');
    }
  };

  const startProject = (item: FeedVideo) => {
    setSelectedTemplate(item);
    setSelectedMediaIds([]);
    setShowUseTemplate(true);
  };

  const handleImport = async (url: string) => {
    const form = new FormData();
    form.append('source_url', url);
    form.append('source_platform', url.includes('instagram') ? 'Instagram Reels' : url.includes('tiktok') ? 'TikTok' : 'YouTube Shorts');
    form.append('niche', 'Content Creation');
    const result = await api.importTemplate(form);
    setFeed((previous) => [result.item, ...previous.filter((item) => item.id !== result.item.id)]);
    setTrend(result.trend_model);
    setShowUseTemplate(false);
    setToast('Added to your feed');
  };

  const removeFeedItem = async (item: FeedVideo) => {
    try {
      await api.removeFeed(item.id);
      setFeed((previous) => previous.filter((video) => video.id !== item.id));
      setToast('Removed from feed');
    } catch (err) {
      setToast(err instanceof Error ? err.message : 'Could not remove video');
    }
  };

  const pullAllCreators = async () => {
    try {
      const status = await api.pullCreators({ per_creator: 12 });
      setPullStatus(status);
      setToast('Pull started');
    } catch (err) {
      setToast(err instanceof Error ? err.message : 'Could not start pull');
    }
  };

  const importCreators = async () => {
    if (!creatorText.trim()) return;
    setCreatorBusy(true);
    try {
      const result = await api.importCreators(creatorText, 12);
      setCreators(result.creators);
      setCreatorText('');
      setShowAddCreators(false);
      setToast(result.pull_started ? 'Creators added' : 'Creators saved');
    } catch (err) {
      setToast(err instanceof Error ? err.message : 'Could not add creators');
    } finally {
      setCreatorBusy(false);
    }
  };

  if (loading) return <div className="grid h-[100dvh] place-items-center bg-black text-white"><Loader2 className="animate-spin" /></div>;
  if (error) return <div className="grid h-[100dvh] place-items-center bg-black px-8 text-center text-sm text-white">{error}</div>;

  return (
    <div className="flex h-[100dvh] w-full items-center justify-center overflow-hidden bg-[#0b0b0d] text-white" style={{ fontFamily: 'Inter, ui-sans-serif, system-ui, sans-serif' }}>
      <main className={cx('relative flex h-full w-full flex-col overflow-hidden bg-black', isDesktop && 'h-[100dvh] max-w-[440px] rounded-[28px] border border-[#2a2a30] shadow-2xl')}>
        {view === 'feed' && (
          <FeedScreen
            feed={feed}
            niche={niche}
            sort={sort}
            onFilter={(newNiche, newSort) => {
              setNiche(newNiche);
              setSort(newSort);
              void refreshFeed(newNiche, newSort);
            }}
            onUse={startProject}
            onImport={handleImport}
            onOpenCreator={openCreator}
            onOpenSearch={() => chooseTab('search')}
            pullStatus={pullStatus}
            onPull={pullAllCreators}
            onUpdateItem={(item) => setFeed((previous) => previous.map((old) => old.id === item.id ? item : old))}
            onRemove={removeFeedItem}
            onEditOriginal={(item) => {
              setSelectedTemplate(item);
              void createProject('original', [], item);
            }}
          />
        )}
        {view === 'search' && (
          <SearchScreen
            feed={feed}
            creators={creators}
            onOpenCreator={openCreator}
            onOpenTemplate={(item) => { setSelectedTemplate(item); setView('template'); }}
          />
        )}
        {view === 'template' && selectedTemplate && (
          <TemplateViewer item={selectedTemplate} onBack={() => setView('search')} onUse={() => startProject(selectedTemplate)} onOpenCreator={openCreator} />
        )}
        {view === 'creator' && (
          <CreatorScreen
            creator={creators.find((item) => item.handle.toLowerCase() === creatorHandle.toLowerCase())}
            items={creatorItems}
            onBack={() => setView('search')}
            onUse={startProject}
            onRemove={async () => {
              try {
                await api.deleteCreator(creatorHandle);
                await refreshCreators();
                setView('search');
              } catch (err) {
                setToast(err instanceof Error ? err.message : 'Could not remove creator');
              }
            }}
            onPull={async () => {
              try {
                setPullStatus(await api.pullCreators({ handle: creatorHandle, per_creator: 12 }));
                setToast('Pull started');
              } catch (err) {
                setToast(err instanceof Error ? err.message : 'Could not start pull');
              }
            }}
          />
        )}
        {view === 'drafts' && (
          <DraftsScreen projects={projects} media={media} onOpen={openEditor} onDelete={async (project) => {
            await api.deleteProject(project.id);
            setProjects((previous) => previous.filter((item) => item.id !== project.id));
          }} onFind={() => chooseTab('feed')} />
        )}
        {view === 'profile' && (
          <ProfileScreen
            userMedia={userMedia}
            creators={creators}
            trend={trend}
            ig={ig}
            onCamera={() => setView('camera')}
            onBrand={() => setView('brand')}
            onCreators={() => setView('profile')}
            onAddCreators={() => setShowAddCreators(true)}
            onPull={pullAllCreators}
            onInstagram={() => setShowIgModal(true)}
            onTrain={async () => {
              try {
                setTrend(await api.retrainTrendModel());
                setToast('Trend model trained');
              } catch (err) {
                setToast(err instanceof Error ? err.message : 'Could not train model');
              }
            }}
          />
        )}
        {view === 'camera' && (
          <CameraRollScreen media={media} onBack={() => setView('profile')} onUpload={async (files) => {
            const result = await api.uploadMedia(files);
            addMedia(result.items);
            setToast(`Added ${result.items.length} to Camera Roll`);
          }} onDelete={async (id) => {
            await api.deleteMedia(id);
            setMedia((previous) => previous.filter((item) => item.id !== id));
          }} />
        )}
        {view === 'brand' && <BrandKitScreen config={config} brand={brand} onBack={() => setView('profile')} onSave={async (next) => {
          const saved = await api.saveBrandKit(next);
          setBrand(saved);
          setToast('Brand Kit saved');
        }} />}
        {view === 'processing' && <ProcessingScreen stage={processingStage} error={processingError} onBack={() => setView('feed')} onUpload={() => setView('camera')} />}
        {view === 'editor' && currentProject && (
          <RollEditor
            key={currentProject.id}
            project={currentProject}
            media={media}
            audio={audio}
            config={config}
            brand={brand}
            onClose={() => setView('drafts')}
            onProjectSaved={updateProject}
            onReplace={(index) => { setSuggestionSlot(index); setView('suggestions'); }}
            onExport={(project) => { setExportProject(project); setView('export'); }}
            onMediaAdded={addMedia}
          />
        )}
        {view === 'suggestions' && currentProject && (
          <SuggestionsScreen
            project={currentProject}
            slotIndex={suggestionSlot}
            media={media}
            onUpload={async (files) => {
              const result = await api.uploadMedia(files);
              addMedia(result.items);
              setToast(`Added ${result.items.length} to Camera Roll`);
            }}
            onBack={() => setView('editor')}
            onReplace={async (item) => {
              const slots = currentProject.slots.map((slot, index) => index === suggestionSlot ? { ...slot, media_id: item.id, trim_start: 0, blank: false } : slot);
              const saved = await api.updateProject(currentProject.id, { title: currentProject.title, audio_id: currentProject.audio_id, audio_volume: currentProject.audio_volume, filter_preset: currentProject.filter_preset, slots, text_overlays: currentProject.text_overlays });
              updateProject(saved.project);
              setView('editor');
            }}
          />
        )}
        {view === 'export' && exportProject && <ExportScreen project={exportProject} onBack={() => setView('editor')} />}

        {view !== 'editor' && view !== 'suggestions' && view !== 'processing' && view !== 'export' && view !== 'brand' && view !== 'camera' && view !== 'template' && (
          <nav className="absolute inset-x-0 bottom-0 z-30 flex h-[66px] items-center justify-around border-t border-[#2a2a30] bg-black/95 pb-[env(safe-area-inset-bottom)]">
            {([
              ['feed', CirclePlay],
              ['search', Search],
              ['drafts', Folder],
              ['profile', User],
            ] as const).map(([id, Icon]) => (
              <button key={id} aria-label={id} onClick={() => chooseTab(id)} className="grid h-12 w-14 place-items-center">
                <Icon className={cx('h-[23px] w-[23px]', tab === id ? 'text-white' : 'text-[#6e6e78]')} strokeWidth={1.8} />
              </button>
            ))}
          </nav>
        )}
        {showUseTemplate && selectedTemplate && (
          <UseTemplateSheet
            media={userMedia}
            selected={selectedMediaIds}
            onToggle={(id) => setSelectedMediaIds((previous) => previous.includes(id) ? previous.filter((value) => value !== id) : [...previous, id])}
            onClose={() => setShowUseTemplate(false)}
            onRoll={() => void createProject(selectedMediaIds.length ? 'my_media' : 'my_media', selectedMediaIds)}
            onOriginal={() => void createProject('original')}
            onUpload={async (files) => {
              const result = await api.uploadMedia(files);
              addMedia(result.items);
              setSelectedMediaIds((previous) => [...result.items.map((item) => item.id), ...previous]);
            }}
          />
        )}
        {showAddCreators && (
          <div className="absolute inset-0 z-50 flex items-end bg-black/70">
            <div className="w-full rounded-t-[24px] border-t border-[#2a2a30] bg-[#141416] p-5 pb-8">
              <div className="mb-4 flex items-center justify-between"><h2 className="text-lg font-semibold">Add creators</h2><button onClick={() => setShowAddCreators(false)}><X size={20} /></button></div>
              <textarea value={creatorText} onChange={(event) => setCreatorText(event.target.value)} placeholder="Paste Instagram handles or profile links" className="h-28 w-full rounded-xl bg-[#1e1e22] p-3 text-sm outline-none" />
              <button onClick={() => void importCreators()} disabled={creatorBusy || !creatorText.trim()} className="mt-4 h-12 w-full rounded-xl bg-[#5b45f0] font-semibold">{creatorBusy ? 'Adding…' : 'Add creators'}</button>
            </div>
          </div>
        )}
        {showIgModal && (
          <div className="absolute inset-0 z-50 flex items-end bg-black/70">
            <div className="w-full rounded-t-[24px] bg-[#141416] p-5 pb-8">
              <div className="mb-4 flex items-center justify-between"><h2 className="text-lg font-semibold">Instagram account</h2><button onClick={() => setShowIgModal(false)}><X size={20} /></button></div>
              <p className="mb-4 text-sm text-[#9b9ba5]">{ig?.connected ? `Connected as @${ig.account?.username}` : 'Connect Instagram to sync your Reels.'}</p>
              <button onClick={async () => {
                const result = await api.getInstagramLoginUrl();
                window.location.href = result.auth_url;
              }} className="h-12 w-full rounded-xl bg-[#5b45f0] font-semibold">{ig?.connected ? 'Reconnect Instagram' : 'Connect Instagram'}</button>
            </div>
          </div>
        )}
        {toast && <div className="absolute bottom-[78px] left-1/2 z-[70] -translate-x-1/2 rounded-xl bg-[#1e1e22] px-4 py-2 text-xs shadow-lg">{toast}</div>}
      </main>
    </div>
  );
}

function FeedScreen(props: {
  feed: FeedVideo[];
  niche: string;
  sort: 'suggested' | 'following';
  onFilter: (niche: string, sort: 'suggested' | 'following') => void;
  onUse: (item: FeedVideo) => void;
  onImport: (url: string) => Promise<void>;
  onOpenCreator: (handle: string) => void;
  onOpenSearch: () => void;
  pullStatus: CreatorPullStatus | null;
  onPull: () => void;
  onUpdateItem: (item: FeedVideo) => void;
  onRemove: (item: FeedVideo) => void;
  onEditOriginal: (item: FeedVideo) => void;
}) {
  const [sound, setSound] = useState(() => localStorage.getItem('trendcut-sound') === 'on');
  const [filterOpen, setFilterOpen] = useState(false);
  const [bellOpen, setBellOpen] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  const [moreItem, setMoreItem] = useState<FeedVideo | null>(null);
  const [url, setUrl] = useState('');
  const [importing, setImporting] = useState(false);
  const [activeId, setActiveId] = useState('');
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    const observer = new IntersectionObserver((entries) => {
      const visible = entries.filter((entry) => entry.isIntersecting && entry.intersectionRatio >= 0.7).sort((a, b) => b.intersectionRatio - a.intersectionRatio)[0];
      if (visible) setActiveId((visible.target as HTMLElement).dataset.id || '');
    }, { root, threshold: [0.7, 0.85, 1] });
    root.querySelectorAll('.roll-feed-card').forEach((node) => observer.observe(node));
    return () => observer.disconnect();
  }, [props.feed]);

  const toggleSound = () => setSound((previous) => {
    localStorage.setItem('trendcut-sound', previous ? 'off' : 'on');
    return !previous;
  });

  return (
    <div ref={rootRef} className="relative h-full flex-1 snap-y snap-mandatory overflow-y-auto overscroll-contain bg-black pb-[66px]">
      <div className="pointer-events-none absolute inset-x-0 top-0 z-20 flex items-center justify-between px-4 pt-[max(16px,env(safe-area-inset-top))]">
        <button onClick={() => setFilterOpen((value) => !value)} className="pointer-events-auto flex items-center gap-1 rounded-full bg-black/45 px-3 py-2 text-[13px] font-semibold backdrop-blur"><span>{props.sort === 'suggested' ? 'Suggested' : 'Following'}</span><ChevronDown size={15} /></button>
        <div className="pointer-events-auto flex items-center gap-3">
          <button aria-label="Import video" onClick={() => setImportOpen(true)} className="grid h-9 w-9 place-items-center rounded-full bg-black/35"><Plus size={22} /></button>
          <button aria-label="Creator updates" onClick={() => setBellOpen(true)} className="relative grid h-9 w-9 place-items-center rounded-full bg-black/35"><Bell size={19} />{props.pullStatus?.imported ? <i className="absolute right-1 top-1 h-2 w-2 rounded-full bg-red-500" /> : null}</button>
          <button aria-label="Toggle sound" onClick={toggleSound} className="grid h-9 w-9 place-items-center rounded-full bg-black/35">{sound ? <Volume2 size={19} /> : <VolumeX size={19} />}</button>
        </div>
      </div>
      {props.feed.length === 0 ? (
        <div className="grid h-full place-items-center px-8 pb-16 text-center text-sm text-[#9b9ba5]">Follow creators or import a public Reel to start your feed.</div>
      ) : props.feed.map((item) => (
        <FeedCard
          key={item.id}
          item={item}
          active={activeId === item.id}
          muted={!sound}
          onOpenCreator={() => props.onOpenCreator(item.creator)}
          onUse={() => props.onUse(item)}
          onMore={() => setMoreItem(item)}
          onUpdate={props.onUpdateItem}
          onShare={() => { void navigator.share?.({ url: item.source_url, title: item.title }).catch(() => navigator.clipboard?.writeText(item.source_url)); }}
        />
      ))}
      {filterOpen && (
        <div className="absolute left-3 top-[62px] z-40 max-h-[70vh] w-60 overflow-y-auto rounded-2xl border border-[#2a2a30] bg-[#141416] p-2 shadow-2xl">
          <div className="grid grid-cols-2 gap-1 border-b border-[#2a2a30] pb-2">
            {(['suggested', 'following'] as const).map((value) => <button key={value} onClick={() => { props.onFilter(props.niche, value); setFilterOpen(false); }} className={cx('rounded-lg px-3 py-2 text-xs capitalize', props.sort === value ? 'bg-[#5b45f0] text-white' : 'text-[#9b9ba5]')}>{value}</button>)}
          </div>
          {NICHES.map((value) => <button key={value} onClick={() => { props.onFilter(value, props.sort); setFilterOpen(false); }} className={cx('block w-full rounded-lg px-3 py-2 text-left text-xs', props.niche === value ? 'text-white' : 'text-[#9b9ba5]')}>{value}</button>)}
          <button onClick={() => { setFilterOpen(false); props.onOpenSearch(); }} className="mt-1 flex w-full items-center gap-2 border-t border-[#2a2a30] px-3 py-3 text-left text-xs text-[#9b9ba5]"><Search size={14} />Search creators</button>
        </div>
      )}
      {bellOpen && (
        <Sheet onClose={() => setBellOpen(false)} title="Creator updates">
          <p className="mb-4 text-sm text-[#9b9ba5]">{props.pullStatus?.running ? `Pulling @${props.pullStatus.current_handle || 'your creators'}…` : 'Get the latest videos from creators you follow.'}</p>
          <button onClick={() => { setBellOpen(false); props.onPull(); }} className="h-12 w-full rounded-xl bg-[#5b45f0] text-sm font-semibold">Pull latest from my creators</button>
        </Sheet>
      )}
      {importOpen && (
        <Sheet onClose={() => setImportOpen(false)} title="Import a video">
          <p className="mb-3 text-xs text-[#9b9ba5]">Paste an Instagram, TikTok, or YouTube link.</p>
          <input value={url} onChange={(event) => setUrl(event.target.value)} placeholder="https://…" className="h-12 w-full rounded-xl bg-[#1e1e22] px-3 text-sm outline-none" />
          <button disabled={importing || !url.trim()} onClick={async () => { setImporting(true); try { await props.onImport(url); setUrl(''); setImportOpen(false); } finally { setImporting(false); } }} className="mt-3 h-12 w-full rounded-xl bg-[#5b45f0] text-sm font-semibold">{importing ? 'Importing…' : 'Add to feed'}</button>
        </Sheet>
      )}
      {moreItem && (
        <Sheet onClose={() => setMoreItem(null)} title={moreItem.title}>
          <button onClick={() => { const item = moreItem; setMoreItem(null); props.onEditOriginal(item); }} className="w-full py-3 text-left text-sm">Edit original video</button>
          <button onClick={() => { window.open(moreItem.source_url, '_blank', 'noopener,noreferrer'); setMoreItem(null); }} className="w-full border-t border-[#2a2a30] py-3 text-left text-sm">Open on platform</button>
          <button onClick={() => { props.onRemove(moreItem); setMoreItem(null); }} className="w-full border-t border-[#2a2a30] py-3 text-left text-sm text-red-300">Remove from feed</button>
        </Sheet>
      )}
    </div>
  );
}

function FeedCard(props: { item: FeedVideo; active: boolean; muted: boolean; onOpenCreator: () => void; onUse: () => void; onMore: () => void; onUpdate: (item: FeedVideo) => void; onShare: () => void }) {
  const [paused, setPaused] = useState(true);
  const videoRef = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    video.muted = props.muted;
    if (props.active) video.play().then(() => setPaused(false)).catch(() => setPaused(true));
    else { video.pause(); setPaused(true); }
  }, [props.active, props.muted]);
  const toggle = () => {
    const video = videoRef.current;
    if (!video) return;
    if (video.paused) video.play().catch(() => {}); else video.pause();
    setPaused(video.paused);
  };
  const interact = async (action: 'like' | 'save') => {
    const result = await api.interactFeed(props.item.id, action);
    props.onUpdate(result.item);
  };
  return (
    <article data-id={props.item.id} className="roll-feed-card relative h-[calc(100dvh-66px)] min-h-[600px] snap-start overflow-hidden bg-[#141416]">
      <video ref={videoRef} src={props.item.video_url} poster={props.item.thumb_url} muted={props.muted} loop playsInline preload={props.active ? 'auto' : 'none'} onClick={toggle} className="absolute inset-0 h-full w-full object-cover" />
      {paused && <button onClick={toggle} aria-label="Play video" className="absolute left-1/2 top-1/2 z-10 -translate-x-1/2 -translate-y-1/2 rounded-full bg-black/25 p-5 text-white/80"><Play fill="white" size={28} /></button>}
      <div className="pointer-events-none absolute inset-0 bg-gradient-to-t from-black/85 via-transparent to-black/25" />
      <div className="absolute right-3 bottom-[144px] z-10 flex flex-col items-center gap-5">
        <button onClick={() => void interact('like')} className="flex flex-col items-center gap-1"><Heart size={26} fill={props.item.user_liked ? '#ff3b5f' : 'none'} className={props.item.user_liked ? 'text-[#ff3b5f]' : 'text-white'} /><small className="text-[10px] font-semibold">{count(props.item.likes)}</small></button>
        <div className="flex flex-col items-center gap-1"><Play size={24} fill="white" /><small className="text-[10px] font-semibold">{count(props.item.views)}</small></div>
        <button onClick={props.onShare} className="flex flex-col items-center gap-1"><Send size={25} /><small className="text-[10px] font-semibold">{count(props.item.shares)}</small></button>
        <button onClick={props.onMore} className="grid h-7 w-7 place-items-center"><MoreHorizontal size={25} /></button>
        <button onClick={() => void interact('save')} aria-label="Save" className="grid h-7 w-7 place-items-center"><Bookmark size={24} fill={props.item.user_saved ? 'white' : 'none'} /></button>
      </div>
      <div className="absolute inset-x-0 bottom-0 z-10 px-4 pb-[78px] pr-[62px]">
        <button onClick={props.onOpenCreator} className="mb-2 flex items-center gap-2 text-left">
          <img src={props.item.thumb_url} className="h-9 w-9 rounded-full border border-white/60 object-cover" />
          <span className="text-sm font-semibold">{props.item.creator}</span>
        </button>
        <div className="mb-1 flex items-center gap-1 text-[11px] text-white/85"><Music2 size={12} />{props.item.audio?.title || props.item.title}</div>
        <div className="mb-3 flex flex-wrap gap-1.5"><span className="rounded-lg bg-white/15 px-2.5 py-1 text-[11px] font-semibold">{props.item.scene_count} Scenes</span>{(props.item.tags || []).slice(0, 3).map((tag) => <span key={tag} className="rounded-lg bg-white/15 px-2.5 py-1 text-[11px] font-semibold">{tag}</span>)}</div>
        <button onClick={props.onUse} className="h-12 w-full rounded-xl bg-[#5b45f0] text-[14px] font-semibold">Use Template</button>
      </div>
    </article>
  );
}

function Sheet(props: { title: string; onClose: () => void; children: ReactNode }) {
  return <div className="absolute inset-0 z-50 flex items-end bg-black/65" onClick={props.onClose}><section onClick={(event) => event.stopPropagation()} className="w-full rounded-t-[24px] border-t border-[#2a2a30] bg-[#141416] px-5 pb-[max(28px,env(safe-area-inset-bottom))] pt-5"><div className="mb-4 flex items-center justify-between"><h2 className="text-[17px] font-semibold">{props.title}</h2><button onClick={props.onClose} className="grid h-8 w-8 place-items-center rounded-full bg-[#1e1e22]"><X size={18} /></button></div>{props.children}</section></div>;
}

function SearchScreen(props: { feed: FeedVideo[]; creators: Creator[]; onOpenCreator: (handle: string) => void; onOpenTemplate: (item: FeedVideo) => void }) {
  const [query, setQuery] = useState('');
  const lowered = query.trim().toLowerCase();
  const creators = props.creators.filter((item) => !lowered || `${item.handle} ${item.display_name}`.toLowerCase().includes(lowered));
  const videos = props.feed.filter((item) => !lowered || `${item.title} ${item.caption} ${item.creator} ${(item.tags || []).join(' ')}`.toLowerCase().includes(lowered));
  return (
    <section className="h-full overflow-y-auto px-4 pb-[80px] pt-[max(16px,env(safe-area-inset-top))]">
      <div className="mb-5 flex items-center justify-between"><h1 className="text-[22px] font-bold tracking-tight">TrendCut</h1><button className="relative h-9 w-9 rounded-full bg-[#141416]"><Bell size={18} className="mx-auto" /><i className="absolute right-1.5 top-1.5 h-2 w-2 rounded-full bg-red-500" /></button></div>
      <label className="mb-7 flex h-12 items-center gap-2 rounded-xl bg-[#1e1e22] px-3"><Search size={18} className="text-[#9b9ba5]" /><input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search creators and templates" className="w-full bg-transparent text-sm outline-none placeholder:text-[#777780]" />{query && <button onClick={() => setQuery('')}><X size={16} /></button>}</label>
      <div className="mb-7">
        <div className="mb-3 flex items-center justify-between"><h2 className="text-[15px] font-semibold">Creators <span className="ml-1 text-xs text-[#9b9ba5]">{creators.length} found</span></h2></div>
        <div className="flex gap-3 overflow-x-auto pb-1">
          {creators.slice(0, 20).map((creator) => <button key={creator.handle} onClick={() => props.onOpenCreator(creator.handle)} className="relative h-[210px] w-[150px] shrink-0 overflow-hidden rounded-2xl bg-[#1e1e22] text-left">
            <img src={creator.cover_url || creator.avatar_url} className="absolute inset-0 h-full w-full object-cover opacity-75" />
            <div className="absolute inset-0 bg-gradient-to-t from-black via-black/20 to-transparent" />
            <img src={creator.avatar_url || creator.cover_url} className="absolute left-3 top-3 h-9 w-9 rounded-full border border-white object-cover" />
            <div className="absolute inset-x-3 bottom-3"><p className="truncate text-xs font-bold">{creator.display_name}</p><p className="mb-2 text-[10px] text-white/70">@{creator.handle}</p><div className="flex gap-1"><span className="rounded-md bg-white/15 px-1.5 py-1 text-[9px]">{count(creator.video_count)} templates</span><span className="rounded-md bg-white/15 px-1.5 py-1 text-[9px]">{count(creator.total_views)} views</span></div></div>
          </button>)}
        </div>
      </div>
      <div className="mb-3 flex items-center justify-between"><h2 className="text-[15px] font-semibold">Templates <span className="ml-1 text-xs text-[#9b9ba5]">{videos.length} found</span></h2><button className="text-[#9b9ba5]"><SlidersHorizontal size={17} /></button></div>
      <div className="grid grid-cols-3 gap-1.5">
        {videos.map((item) => <button key={item.id} onClick={() => props.onOpenTemplate(item)} className="relative aspect-[9/15] overflow-hidden rounded-lg bg-[#1e1e22] text-left"><img src={item.thumb_url} className="h-full w-full object-cover" /><div className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/90 p-2"><span className="line-clamp-2 text-[10px] font-semibold">{item.title}</span><span className="mt-1 flex items-center gap-1 text-[9px] text-white/70"><Play size={9} fill="white" />{count(item.views)} <Film size={9} />{item.scene_count}</span></div></button>)}
      </div>
    </section>
  );
}

function TemplateViewer(props: { item: FeedVideo; onBack: () => void; onUse: () => void; onOpenCreator: (handle: string) => void }) {
  const video = useRef<HTMLVideoElement>(null);
  const [paused, setPaused] = useState(true);
  useEffect(() => { video.current?.play().then(() => setPaused(false)).catch(() => {}); }, []);
  return <div className="relative h-full bg-black"><video ref={video} src={props.item.video_url} poster={props.item.thumb_url} muted loop playsInline onClick={() => { if (video.current?.paused) video.current.play(); else video.current?.pause(); setPaused(video.current?.paused || false); }} className="h-full w-full object-cover" /><button onClick={props.onBack} className="absolute left-4 top-[max(16px,env(safe-area-inset-top))] grid h-10 w-10 place-items-center rounded-full bg-black/45"><ArrowLeft /></button>{paused && <Play className="absolute left-1/2 top-1/2" fill="white" /> }<div className="absolute inset-x-4 bottom-5"><button onClick={() => props.onOpenCreator(props.item.creator)} className="mb-3 text-sm font-semibold">{props.item.creator}</button><button onClick={props.onUse} className="h-12 w-full rounded-xl bg-[#5b45f0] font-semibold">Use Template</button></div></div>;
}

function CreatorScreen(props: { creator?: Creator; items: FeedVideo[]; onBack: () => void; onUse: (item: FeedVideo) => void; onRemove: () => void; onPull: () => void }) {
  const [menu, setMenu] = useState(false);
  if (!props.creator) return <div className="h-full p-4"><button onClick={props.onBack}><ArrowLeft /></button><p className="mt-8 text-sm text-[#9b9ba5]">Creator not found.</p></div>;
  const creator = props.creator;
  return <section className="h-full overflow-y-auto pb-[80px]"><header className="sticky top-0 z-10 flex h-12 items-center justify-between bg-black/80 px-4 backdrop-blur"><button onClick={props.onBack}><ArrowLeft /></button><b className="text-sm">@{creator.handle}</b><button onClick={() => setMenu((value) => !value)}><Ellipsis /></button></header>{menu && <div className="absolute right-3 top-12 z-20 rounded-xl bg-[#1e1e22] p-2 shadow-xl"><button onClick={() => { props.onPull(); setMenu(false); }} className="block px-3 py-2 text-left text-xs">Pull this creator</button><button onClick={() => { props.onRemove(); setMenu(false); }} className="block px-3 py-2 text-left text-xs text-red-300">Remove creator</button></div>}<div className="px-5 pb-5 pt-7"><div className="flex items-center gap-4"><img src={creator.avatar_url || creator.cover_url} className="h-[84px] w-[84px] rounded-full object-cover" /><div><h1 className="text-lg font-bold">{creator.display_name}</h1><p className="text-sm text-[#9b9ba5]">@{creator.handle}</p><div className="mt-2 flex gap-2 text-[10px]"><span className="rounded-lg bg-[#1e1e22] px-2 py-1">{count(creator.video_count)} templates</span><span className="rounded-lg bg-[#1e1e22] px-2 py-1">{count(creator.total_views)} views</span></div></div></div><p className="mt-4 text-xs text-[#9b9ba5]">{creator.niche_tags.map((tag) => `#${tag.replace(/\s+/g, '')}`).join('  ')}</p><div className="mt-4 flex gap-2"><button onClick={props.onPull} className="h-10 flex-1 rounded-xl bg-[#1e1e22] text-xs font-semibold">Pull latest</button><button className="h-10 flex-1 rounded-xl bg-[#1e1e22] text-xs font-semibold">Instagram</button><button className="h-10 flex-1 rounded-xl bg-[#1e1e22] text-xs font-semibold">YouTube</button></div></div><div className="border-b border-[#2a2a30] px-5"><span className="inline-block border-b-2 border-white px-1 pb-3 text-sm font-semibold">Templates</span></div><div className="grid grid-cols-3 gap-1.5 p-2">{props.items.map((item) => <button key={item.id} onClick={() => props.onUse(item)} className="relative aspect-[9/15] overflow-hidden rounded-lg"><img src={item.thumb_url} className="h-full w-full object-cover" /><span className="absolute bottom-1 left-1 rounded bg-black/60 px-1.5 py-1 text-[9px]">{count(item.views)} views</span></button>)}</div></section>;
}

function DraftsScreen(props: { projects: VideoProject[]; media: MediaAsset[]; onOpen: (project: VideoProject) => void; onDelete: (project: VideoProject) => void; onFind: () => void }) {
  const [menuId, setMenuId] = useState('');
  if (!props.projects.length) return <section className="grid h-full place-items-center px-8 pb-16 text-center"><div><div className="mx-auto mb-4 grid h-16 w-16 place-items-center rounded-full bg-[#141416]"><Folder size={26} /></div><h1 className="mb-2 text-xl font-bold">No drafts yet</h1><p className="mb-5 text-sm text-[#9b9ba5]">Find a template to start your first video.</p><button onClick={props.onFind} className="h-12 rounded-xl bg-[#5b45f0] px-6 font-semibold">Find a template</button></div></section>;
  return <section className="h-full overflow-y-auto px-4 pb-[80px] pt-[max(20px,env(safe-area-inset-top))]"><h1 className="mb-5 text-[22px] font-bold">Drafts</h1><div className="grid grid-cols-2 gap-3">{props.projects.map((project) => { const first = project.slots[0]; const item = props.media.find((asset) => asset.id === first?.media_id); return <article key={project.id} className="relative overflow-hidden rounded-xl bg-[#141416]"><button onClick={() => props.onOpen(project)} className="block w-full text-left"><div className="relative aspect-[9/15]"><img src={item?.thumb_url || ''} className="h-full w-full object-cover" /><span className="absolute bottom-2 left-2 rounded-md bg-black/55 px-2 py-1 text-[10px]">{timeLabel(project.total_duration)}</span></div><div className="p-2.5"><p className="truncate text-xs font-semibold">{project.title}</p><p className="mt-1 text-[10px] text-[#9b9ba5]">{relativeTime(project.updated_at)}</p></div></button><button onClick={() => setMenuId(menuId === project.id ? '' : project.id)} className="absolute right-2 top-2 grid h-8 w-8 place-items-center rounded-full bg-black/55"><MoreHorizontal size={17} /></button>{menuId === project.id && <button onClick={() => props.onDelete(project)} className="absolute right-2 top-10 rounded-lg bg-[#1e1e22] px-3 py-2 text-xs text-red-300">Delete draft</button>}</article>; })}</div></section>;
}

function ProfileScreen(props: { userMedia: MediaAsset[]; creators: Creator[]; trend: TrendModelState | null; ig: InstagramStatus | null; onCamera: () => void; onBrand: () => void; onCreators: () => void; onAddCreators: () => void; onPull: () => void; onInstagram: () => void; onTrain: () => void }) {
  return <section className="h-full overflow-y-auto px-4 pb-[80px] pt-[max(20px,env(safe-area-inset-top))]"><h1 className="mb-6 text-[22px] font-bold">Profile</h1><button onClick={props.onCamera} className="mb-3 flex w-full items-center gap-3 rounded-2xl bg-[#141416] p-4 text-left"><div className="grid h-11 w-11 place-items-center rounded-xl bg-[#1e1e22]"><Camera /></div><div className="flex-1"><b className="text-sm">Camera Roll</b><p className="mt-1 text-xs text-[#9b9ba5]">{props.userMedia.length} photos and videos</p></div><ChevronRight size={18} className="text-[#9b9ba5]" /></button><button onClick={props.onBrand} className="mb-3 flex w-full items-center gap-3 rounded-2xl bg-[#141416] p-4 text-left"><div className="grid h-11 w-11 place-items-center rounded-xl bg-[#1e1e22]"><Sparkles /></div><div className="flex-1"><b className="text-sm">Brand Kit</b><p className="mt-1 text-xs text-[#9b9ba5]">Caption style, font and colors</p></div><ChevronRight size={18} className="text-[#9b9ba5]" /></button><div className="mb-3 rounded-2xl bg-[#141416] p-4"><div className="mb-3 flex items-center gap-3"><div className="grid h-11 w-11 place-items-center rounded-xl bg-[#1e1e22]"><UserPlus /></div><div className="flex-1"><b className="text-sm">My Creators</b><p className="mt-1 text-xs text-[#9b9ba5]">{props.creators.length} creators · {count(props.creators.reduce((sum, c) => sum + c.video_count, 0))} templates</p></div></div><div className="flex gap-2"><button onClick={props.onAddCreators} className="h-10 flex-1 rounded-xl bg-[#1e1e22] text-xs font-semibold">Add creators</button><button onClick={props.onPull} className="h-10 flex-1 rounded-xl bg-[#5b45f0] text-xs font-semibold">Pull latest</button></div></div><button onClick={props.onInstagram} className="mb-3 flex w-full items-center gap-3 rounded-2xl bg-[#141416] p-4 text-left"><div className="grid h-11 w-11 place-items-center rounded-xl bg-[#1e1e22]"><Camera /></div><div className="flex-1"><b className="text-sm">Instagram account</b><p className="mt-1 text-xs text-[#9b9ba5]">{props.ig?.connected ? `@${props.ig.account?.username}` : 'Connect to sync your Reels'}</p></div><ChevronRight size={18} className="text-[#9b9ba5]" /></button><div className="rounded-2xl bg-[#141416] p-4"><div className="mb-2 flex items-center justify-between"><b className="text-sm">Trend model</b><button onClick={props.onTrain} className="text-xs text-[#aaa0ff]">Train</button></div><p className="text-xs text-[#9b9ba5]">{props.trend?.sample_count || 0} samples · R² {Number(props.trend?.r2_score || 0).toFixed(2)}</p><div className="mt-3 h-1.5 overflow-hidden rounded-full bg-[#2a2a30]"><div className="h-full w-[64%] rounded-full bg-[#5b45f0]" /></div></div></section>;
}

function CameraRollScreen(props: { media: MediaAsset[]; onBack: () => void; onUpload: (files: FileList) => Promise<void>; onDelete: (id: string) => Promise<void> }) {
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<MediaSearchItem[] | null>(null);
  const [busy, setBusy] = useState(false);
  const items = props.media.filter((item) => item.kind !== 'template' && !item.is_sample);
  useEffect(() => {
    if (!query.trim()) { setResults(null); return; }
    let active = true;
    const timer = window.setTimeout(() => api.searchMedia(query, 40).then((result) => { if (active) setResults(result.items); }).catch(() => { if (active) setResults([]); }), 250);
    return () => { active = false; window.clearTimeout(timer); };
  }, [query]);
  const visible = results || items.filter((item) => !query || `${item.title} ${item.tags.join(' ')}`.toLowerCase().includes(query.toLowerCase()));
  return <section className="h-full overflow-y-auto px-4 pb-5 pt-[max(14px,env(safe-area-inset-top))]"><header className="mb-4 flex items-center gap-4"><button onClick={props.onBack}><ArrowLeft /></button><h1 className="text-[19px] font-semibold">Camera Roll</h1></header><label className="mb-4 flex h-11 items-center gap-2 rounded-xl bg-[#1e1e22] px-3"><Search size={17} className="text-[#9b9ba5]" /><input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search by meaning" className="w-full bg-transparent text-xs outline-none" /></label><label className="mb-4 flex h-11 cursor-pointer items-center justify-center gap-2 rounded-xl border border-dashed border-[#494951] text-xs font-semibold text-[#d5d5dc]">{busy ? <Loader2 size={15} className="animate-spin" /> : <ImagePlus size={16} />}Upload photos & videos<input type="file" multiple accept="image/*,video/*" className="hidden" onChange={async (event) => { if (!event.target.files) return; setBusy(true); try { await props.onUpload(event.target.files); } finally { setBusy(false); event.target.value = ''; } }} /></label><div className="mb-2 flex items-center justify-between text-xs text-[#9b9ba5]"><span>{visible.length} items</span><span>All media</span></div><div className="grid grid-cols-3 gap-1.5">{visible.map((item) => <div key={item.id} className="group relative aspect-square overflow-hidden rounded-lg bg-[#141416]"><img src={item.thumb_url} className="h-full w-full object-cover" />{item.media_type === 'video' && <span className="absolute left-1 top-1 rounded bg-black/60 px-1.5 py-1 text-[9px]">{timeLabel(item.duration)}</span>}{item.tags.includes('blurry') && <span className="absolute right-1 top-1 rounded bg-amber-300 px-1 text-[8px] font-bold text-black">BLURRY</span>}{item.tags.includes('low-res') && <span className="absolute bottom-1 left-1 rounded bg-amber-300 px-1 text-[8px] font-bold text-black">LOW RES</span>}<button onClick={() => void props.onDelete(item.id)} className="absolute right-1 bottom-1 grid h-7 w-7 place-items-center rounded-full bg-black/70 text-white"><Trash2 size={13} /></button></div>)}</div></section>;
}

function BrandKitScreen(props: { config: AppConfig; brand: BrandKit; onBack: () => void; onSave: (kit: BrandKit) => Promise<void> }) {
  const [brand, setBrand] = useState(props.brand);
  const [section, setSection] = useState<'Font' | 'Style' | 'Color'>('Font');
  const [target, setTarget] = useState<'Text' | 'Stroke'>('Text');
  const [hue, setHue] = useState(260);
  const [saturation, setSaturation] = useState(85);
  const [brightness, setBrightness] = useState(55);
  const [saving, setSaving] = useState(false);
  const font = props.config.fonts.find((item) => item.id === brand.font_id);
  const swatches = ['#FFFFFF', '#000000', '#FF3B30', '#FF9500', '#FFD60A', '#34C759', '#32D7F5', '#007AFF', '#5B45F0', '#FF2D55'];
  const setActiveColor = (value: string) => {
    const match = value.match(/^hsl\((\d+)\s+(\d+)%\s+(\d+)%\)$/);
    const color = match ? hslHex(Number(match[1]), Number(match[2]), Number(match[3])) : value;
    setBrand((old) => target === 'Text' ? { ...old, text_color: color } : { ...old, stroke_color: color });
  };
  return <section className="flex h-full flex-col overflow-y-auto px-4 pb-5 pt-[max(14px,env(safe-area-inset-top))]">
    <header className="mb-4 flex items-center gap-4"><button onClick={props.onBack}><ArrowLeft /></button><h1 className="text-[19px] font-semibold">Brand Kit</h1></header>
    <div className="mb-5 flex h-[150px] items-center justify-center rounded-2xl bg-gradient-to-br from-[#24202d] via-[#101013] to-[#362057] px-7 text-center"><span style={{ fontFamily: font?.css_family || 'Inter', fontSize: `${Math.max(16, brand.font_size * .45)}px`, color: brand.text_color, background: brand.bg_color === 'none' ? 'transparent' : `${brand.bg_color}CC`, WebkitTextStroke: brand.stroke_enabled ? '1px ' + brand.stroke_color : undefined, paintOrder: 'stroke fill' } as CSSProperties} className="font-black">CONFIGURE YOUR BRAND’S CAPTION STYLE</span></div>
    <div className="mb-5 grid grid-cols-3 rounded-xl bg-[#141416] p-1">{(['Font', 'Style', 'Color'] as const).map((item) => <button key={item} onClick={() => setSection(item)} className={cx('h-9 rounded-lg text-xs font-semibold', section === item ? 'bg-[#2a2a30] text-white' : 'text-[#9b9ba5]')}>{item}</button>)}</div>
    {section === 'Font' && <div className="grid gap-2">{props.config.fonts.map((item) => <button key={item.id} onClick={() => setBrand((old) => ({ ...old, font_id: item.id }))} className={cx('flex h-14 items-center justify-between rounded-xl border px-4 text-left', brand.font_id === item.id ? 'border-[#5b45f0] bg-[#5b45f0]/10' : 'border-[#2a2a30] bg-[#141416]')}><span style={{ fontFamily: item.css_family }} className="text-[15px]">{item.label}</span>{brand.font_id === item.id && <Check size={18} className="text-[#8d7fff]" />}</button>)}</div>}
    {section === 'Style' && <div className="space-y-5 rounded-2xl bg-[#141416] p-4"><label className="block text-xs text-[#9b9ba5]">Size <span className="float-right text-white">{brand.font_size}px</span><input type="range" min={24} max={76} value={brand.font_size} onChange={(event) => setBrand((old) => ({ ...old, font_size: Number(event.target.value) }))} className="mt-3 w-full accent-[#5b45f0]" /></label><div className="flex items-center justify-between"><span className="text-sm">Text stroke</span><button aria-label="Toggle text stroke" onClick={() => setBrand((old) => ({ ...old, stroke_enabled: !old.stroke_enabled }))} className={cx('h-7 w-12 rounded-full p-1', brand.stroke_enabled ? 'bg-[#5b45f0]' : 'bg-[#333]')}><i className={cx('block h-5 w-5 rounded-full bg-white transition', brand.stroke_enabled && 'translate-x-5')} /></button></div><div><p className="mb-2 text-sm">Highlight pill</p><div className="flex flex-wrap gap-2">{['none', '#000000', '#5B45F0', '#FF3B30', '#FF9500'].map((color) => <button key={color} onClick={() => setBrand((old) => ({ ...old, bg_color: color }))} className="h-8 rounded-lg border border-[#444] px-3 text-[10px]" style={{ backgroundColor: color === 'none' ? '#222' : color }}>{color === 'none' ? 'None' : ''}</button>)}</div></div></div>}
    {section === 'Color' && <div className="rounded-2xl bg-[#141416] p-4"><div className="mb-4 flex gap-2">{(['Text', 'Stroke'] as const).map((item) => <button key={item} onClick={() => setTarget(item)} className={cx('rounded-lg px-4 py-2 text-xs font-semibold', target === item ? 'bg-[#5b45f0]' : 'bg-[#1e1e22] text-[#9b9ba5]')}>{item}</button>)}</div><div className="grid grid-cols-5 gap-3">{swatches.map((color) => <button key={color} aria-label={color} onClick={() => setActiveColor(color)} className="h-10 rounded-full border-2 border-transparent" style={{ backgroundColor: color }} />)}</div><label className="mt-5 block text-xs text-[#9b9ba5]">Hue<input type="range" min={0} max={360} value={hue} onChange={(event) => { const next = Number(event.target.value); setHue(next); setActiveColor(hslHex(next, saturation, brightness)); }} className="mt-2 w-full accent-[#5b45f0]" /></label><label className="mt-3 block text-xs text-[#9b9ba5]">Saturation<input type="range" min={0} max={100} value={saturation} onChange={(event) => { const next = Number(event.target.value); setSaturation(next); setActiveColor(hslHex(hue, next, brightness)); }} className="mt-2 w-full accent-[#5b45f0]" /></label><label className="mt-3 block text-xs text-[#9b9ba5]">Brightness<input type="range" min={10} max={95} value={brightness} onChange={(event) => { const next = Number(event.target.value); setBrightness(next); setActiveColor(hslHex(hue, saturation, next)); }} className="mt-2 w-full accent-[#5b45f0]" /></label></div>}
    <button onClick={async () => { setSaving(true); try { await props.onSave(brand); props.onBack(); } finally { setSaving(false); } }} className="mt-auto h-12 w-full rounded-xl bg-[#5b45f0] text-sm font-semibold">{saving ? 'Saving…' : 'Save'}</button><p className="mt-3 text-center text-[11px] text-[#9b9ba5]">Changes apply to all new drafts.</p>
  </section>;
}

function UseTemplateSheet(props: { media: MediaAsset[]; selected: string[]; onToggle: (id: string) => void; onClose: () => void; onRoll: () => void; onOriginal: () => void; onUpload: (files: FileList) => Promise<void> }) {
  const [pick, setPick] = useState(false);
  const [uploading, setUploading] = useState(false);
  return <Sheet title="Use this template" onClose={props.onClose}><button onClick={() => setPick(false)} className={cx('mb-3 flex w-full items-center gap-3 rounded-xl p-3 text-left', !pick ? 'bg-[#1e1e22]' : '')}><Sparkles className="text-[#8f7bff]" /><span className="flex-1"><b className="text-sm">Match my whole Camera Roll</b><small className="mt-1 block text-xs text-[#9b9ba5]">AI finds the best clips for every scene</small></span>{!pick && <Check size={18} />}</button><button onClick={() => setPick(true)} className={cx('mb-3 flex w-full items-center gap-3 rounded-xl p-3 text-left', pick ? 'bg-[#1e1e22]' : '')}><Grid2X2 /><span className="flex-1"><b className="text-sm">Pick clips</b><small className="mt-1 block text-xs text-[#9b9ba5]">Choose the moments you want to use</small></span>{pick && <Check size={18} />}</button>{pick && <div className="mb-3 grid max-h-44 grid-cols-4 gap-1 overflow-y-auto">{props.media.map((item) => <button key={item.id} onClick={() => props.onToggle(item.id)} className="relative aspect-square overflow-hidden rounded-md"><img src={item.thumb_url} className="h-full w-full object-cover" />{props.selected.includes(item.id) && <span className="absolute inset-0 grid place-items-center bg-[#5b45f0]/55"><Check size={18} /></span>}</button>)}</div>}<label className="mb-3 flex h-11 cursor-pointer items-center justify-center gap-2 rounded-xl border border-[#2a2a30] text-xs font-semibold">{uploading ? <Loader2 className="animate-spin" size={15} /> : <Upload size={15} />}Upload photos & videos<input type="file" multiple accept="image/*,video/*" className="hidden" onChange={async (event) => { if (event.target.files) { setUploading(true); try { await props.onUpload(event.target.files); } finally { setUploading(false); } } }} /></label><button onClick={props.onRoll} className="h-12 w-full rounded-xl bg-[#5b45f0] font-semibold">Roll it</button><button onClick={props.onOriginal} className="mt-3 w-full text-xs text-[#9b9ba5]">Edit the original video</button></Sheet>;
}

function ProcessingScreen(props: { stage: number; error: string; onBack: () => void; onUpload: () => void }) {
  const steps = ['Splitting scenes', 'Matching your camera roll', 'Applying your brand'];
  return <div className="relative flex h-full flex-col items-center justify-center overflow-hidden bg-[#111] px-8 text-center"><div className="absolute inset-0 scale-110 bg-[radial-gradient(circle_at_50%_30%,#3b2a7a,transparent_55%)] blur-3xl" /><div className="relative"><div className="mx-auto mb-6 grid h-16 w-16 place-items-center rounded-2xl bg-[#5b45f0]/25"><WandSparkles className="h-8 w-8 text-[#b3a7ff]" /></div><h1 className="mb-2 text-xl font-bold">{props.error ? 'Couldn’t roll this template' : 'Rolling your preview…'}</h1><p className="mb-8 text-sm text-[#9b9ba5]">{props.error || 'Finding the moments that fit your story.'}</p>{props.error ? <><button onClick={props.onBack} className="mb-3 h-12 w-full rounded-xl bg-[#5b45f0] font-semibold">Back to feed</button>{/media|photo|video|upload/i.test(props.error) && <button onClick={props.onUpload} className="h-11 w-full rounded-xl bg-[#1e1e22] text-sm">Upload photos & videos</button>}</> : <div className="space-y-4 text-left">{steps.map((step, index) => <div key={step} className="flex items-center gap-3 text-sm"><span className={cx('grid h-6 w-6 place-items-center rounded-full', index <= props.stage ? 'bg-[#5b45f0]' : 'bg-[#25252a]')}>{index < props.stage ? <Check size={14} /> : <span className={cx('h-2 w-2 rounded-full', index === props.stage ? 'animate-pulse bg-white' : 'bg-[#6e6e78]')} />}</span><span className={index <= props.stage ? 'text-white' : 'text-[#777780]'}>{step}</span></div>)}</div>}</div></div>;
}

function SuggestionsScreen(props: { project: VideoProject; slotIndex: number; media: MediaAsset[]; onBack: () => void; onReplace: (item: MediaAsset) => Promise<void>; onUpload: (files: File[]) => Promise<void> }) {
  const [items, setItems] = useState<MediaAsset[]>([]);
  const [query, setQuery] = useState(props.project.slots[props.slotIndex]?.match_label || '');
  const [grid, setGrid] = useState(false);
  const [selected, setSelected] = useState<MediaAsset | null>(null);
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  useEffect(() => { let active = true; api.getSlotMatches(props.project.id, props.slotIndex, 12).then((result) => { if (active) setItems(result.items); }).finally(() => { if (active) setLoading(false); }); return () => { active = false; }; }, [props.project.id, props.slotIndex]);
  useEffect(() => {
    if (!query.trim()) return;
    let active = true;
    const timer = window.setTimeout(() => api.searchMedia(query, 12).then((result) => { if (active) setItems(result.items); }).catch(() => {}), 250);
    return () => { active = false; window.clearTimeout(timer); };
  }, [query]);
  const mediaMap = useMemo(() => new Map(props.media.map((item) => [item.id, item])), [props.media]);
  const original = mediaMap.get(props.project.slots[props.slotIndex]?.original_media_id || '');
  const visible = [
    ...(original ? [{ ...original, title: 'Original' }] : []),
    ...items.map((item) => mediaMap.get(item.id) || item).filter((item) => item.kind !== 'template' && item.id !== original?.id),
  ];
  const score = (item: MediaAsset & { score?: number }) => item.score == null ? null : Math.max(1, Math.min(100, Math.round(((item.score - 0.12) / 0.22) * 100)));
  useEffect(() => { if (!selected && visible.length) setSelected(visible[0]); }, [selected, visible]);
  return <section className="flex h-full flex-col bg-black"><header className="flex h-12 items-center justify-between px-4"><button onClick={props.onBack}><ArrowLeft /></button><h1 className="text-sm font-semibold">⚡ Roll Suggestions</h1><div className="flex gap-3"><button aria-label="Grid view" onClick={() => setGrid((value) => !value)}><Grid2X2 size={18} /></button><label aria-label="Upload to Camera Roll" className="cursor-pointer"><ImagePlus size={18} /><input type="file" accept="image/*,video/*" multiple className="hidden" onChange={async (event) => { const files = Array.from(event.target.files || []); if (files.length) { await props.onUpload(files); const result = await api.searchMedia(query || 'all', 12); setItems(result.items); } event.target.value = ''; }} /></label></div></header><label className="mx-4 mb-3 flex h-10 items-center gap-2 rounded-xl bg-[#1e1e22] px-3"><Search size={15} className="text-[#9b9ba5]" /><input value={query} onChange={(event) => setQuery(event.target.value)} className="w-full bg-transparent text-xs outline-none" /><button onClick={() => setQuery('')}><RotateCcw size={14} /></button></label>{loading ? <div className="grid flex-1 place-items-center"><Loader2 className="animate-spin" /></div> : <div className={cx('min-h-0 flex-1 pb-3', grid ? 'grid grid-cols-3 content-start gap-1 overflow-y-auto px-2' : 'flex snap-x snap-mandatory gap-3 overflow-x-auto px-[12vw]')}>{visible.map((item) => <article key={item.id} onClick={() => setSelected(item)} className={cx('relative overflow-hidden rounded-2xl bg-[#141416]', grid ? 'aspect-square rounded-lg' : 'h-[48vh] w-[72vw] shrink-0 snap-center self-center')}><div className="h-full w-full">{item.media_type === 'video' ? <video src={item.url} poster={item.thumb_url} muted loop playsInline autoPlay={selected?.id === item.id} className={cx('w-full object-cover', grid ? 'h-full' : 'aspect-[9/13]')} /> : <img src={item.thumb_url} className={cx('w-full object-cover', grid ? 'h-full' : 'aspect-[9/13]')} />}</div><span className="absolute left-2 top-2 flex items-center gap-1 rounded-full bg-[#5b45f0] px-2 py-1 text-[10px] font-bold text-[#ffc400]">{item.id === original?.id ? 'Original' : <><Zap size={11} fill="#ffc400" />{score(item) ?? 80}</>}</span>{grid && selected?.id !== item.id && <button className="absolute inset-0" aria-label={`Select ${item.title}`} />}</article>)}</div>}<button disabled={!selected || busy} onClick={async () => { if (!selected) return; setBusy(true); try { await props.onReplace(selected); } finally { setBusy(false); } }} className="mx-4 mb-3 h-12 shrink-0 rounded-xl bg-[#5b45f0] text-sm font-semibold">{busy ? 'Replacing…' : 'Use this clip'}</button></section>;
}

function RollEditor(props: {
  project: VideoProject;
  media: MediaAsset[];
  audio: AudioTrack[];
  config: AppConfig;
  brand: BrandKit;
  onClose: () => void;
  onProjectSaved: (project: VideoProject) => void;
  onReplace: (index: number) => void;
  onExport: (project: VideoProject) => void;
  onMediaAdded: (items: MediaAsset[]) => void;
}) {
  const [draft, setDraft] = useState<Snapshot>(() => ({
    title: props.project.title,
    audio_id: props.project.audio_id,
    audio_volume: props.project.audio_volume ?? 0.85,
    filter_preset: props.project.filter_preset || 'none',
    slots: props.project.slots.map((slot) => ({ ...slot })),
    text_overlays: props.project.text_overlays.map((overlay) => ({ ...overlay })),
  }));
  const [selectedSlot, setSelectedSlot] = useState(0);
  const [selectedText, setSelectedText] = useState<number | null>(null);
  const [playhead, setPlayhead] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [saving, setSaving] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [rendering, setRendering] = useState(false);
  const [tool, setTool] = useState<'scene' | 'text' | 'audio' | 'more'>('scene');
  const [showSlip, setShowSlip] = useState(false);
  const [safeZone, setSafeZone] = useState(false);
  const [scale, setScale] = useState(60);
  const [stageWidth, setStageWidth] = useState(0);
  const [status, setStatus] = useState('');
  const editRevision = useRef(0);
  const stageRef = useRef<HTMLDivElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const audioRef = useRef<HTMLAudioElement>(null);
  const lastTime = useRef(0);
  const raf = useRef<number>(0);
  const timelineRef = useRef<HTMLDivElement>(null);
  const history = useRef<Snapshot[]>([]);
  const future = useRef<Snapshot[]>([]);
  const drag = useRef<{ kind: 'move' | 'start' | 'end'; index: number; x: number; start: number; end: number } | null>(null);
  const mediaMap = useMemo(() => new Map(props.media.map((item) => [item.id, item])), [props.media]);
  const slotRanges = useMemo(() => {
    let cursor = 0;
    return draft.slots.map((slot) => {
      const duration = Math.max(0.12, Number(slot.duration) || 1.5);
      const range = { start: cursor, end: cursor + duration, duration, slot };
      cursor += duration;
      return range;
    });
  }, [draft.slots]);
  const totalDuration = slotRanges.at(-1)?.end || 0;
  const activeIndex = (() => {
    const found = slotRanges.findIndex((range) => playhead >= range.start && playhead < range.end);
    return found < 0 ? Math.max(0, slotRanges.length - 1) : found;
  })();
  const activeRange = slotRanges[activeIndex];
  const activeMedia = activeRange?.slot.blank ? null : mediaMap.get(activeRange?.slot.media_id || '');
  const chosenAudio = props.audio.find((track) => track.id === draft.audio_id);
  const markDirty = useCallback(() => {
    editRevision.current += 1;
    setDirty(true);
  }, []);
  const checkpoint = () => {
    history.current = [...history.current.slice(-29), {
      ...draft,
      slots: draft.slots.map((slot) => ({ ...slot })),
      text_overlays: draft.text_overlays.map((overlay) => ({ ...overlay })),
    }];
    future.current = [];
  };
  const change = (patch: Partial<Snapshot>) => {
    setDraft((old) => ({ ...old, ...patch }));
    markDirty();
  };
  const changeSlot = (index: number, patch: Partial<TimelineSlot>) => {
    checkpoint();
    change({ slots: draft.slots.map((slot, i) => i === index ? { ...slot, ...patch } : slot) });
  };
  const changeOverlay = (index: number, patch: Partial<TextOverlay>) => {
    checkpoint();
    change({ text_overlays: draft.text_overlays.map((overlay, i) => i === index ? { ...overlay, ...patch } : overlay) });
  };
  const persist = useCallback(async () => {
    const revision = editRevision.current;
    const snapshot: Snapshot = {
      ...draft,
      slots: draft.slots.map((slot) => ({ ...slot })),
      text_overlays: draft.text_overlays.map((overlay) => ({ ...overlay })),
    };
    setSaving(true);
    try {
      const result = await api.updateProject(props.project.id, snapshot);
      props.onProjectSaved(result.project);
      setDirty(editRevision.current !== revision);
      return result.project;
    } catch (err) {
      setStatus(err instanceof Error ? err.message : 'Could not save draft');
      return null;
    } finally {
      setSaving(false);
    }
  }, [draft, props]);
  useEffect(() => {
    if (!dirty || saving || rendering || !props.project) return;
    const timer = window.setTimeout(() => { void persist(); }, 900);
    return () => window.clearTimeout(timer);
  }, [dirty, saving, rendering, draft, persist, props.project]);
  useEffect(() => {
    const node = stageRef.current;
    if (!node) return;
    const observer = new ResizeObserver((entries) => setStageWidth(entries[0]?.contentRect.width || 0));
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    if (draft.slots.length && selectedSlot >= draft.slots.length) setSelectedSlot(draft.slots.length - 1);
  }, [draft.slots.length, selectedSlot]);
  useEffect(() => {
    if (!playing || totalDuration <= 0) {
      cancelAnimationFrame(raf.current);
      audioRef.current?.pause();
      videoRef.current?.pause();
      return;
    }
    const audioElement = audioRef.current;
    if (audioElement && chosenAudio) {
      audioElement.volume = Math.max(0, Math.min(1, draft.audio_volume));
      audioElement.currentTime = playhead % Math.max(1, chosenAudio.duration);
      audioElement.play().catch(() => {});
    }
    lastTime.current = performance.now();
    const tick = (now: number) => {
      const delta = (now - lastTime.current) / 1000;
      lastTime.current = now;
      setPlayhead((old) => old + delta >= totalDuration ? 0 : old + delta);
      raf.current = requestAnimationFrame(tick);
    };
    raf.current = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf.current);
  }, [playing, totalDuration, chosenAudio?.url]);
  useEffect(() => {
    const video = videoRef.current;
    if (!video || !activeMedia || activeMedia.media_type !== 'video' || !activeRange) return;
    const targetTime = (activeRange.slot.trim_start || 0) + Math.max(0, playhead - activeRange.start);
    if (Math.abs(video.currentTime - targetTime) > (playing ? 0.8 : 0.12)) video.currentTime = Math.min(targetTime, Math.max(0, activeMedia.duration - 0.05));
    if (playing) video.play().catch(() => {}); else video.pause();
  }, [activeRange?.start, activeRange?.slot.id, activeMedia?.id, playhead, playing]);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement) return;
      if (event.code === 'Space') { event.preventDefault(); setPlaying((old) => !old); }
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'z') {
        event.preventDefault();
        const next = event.shiftKey ? future.current.shift() : history.current.pop();
        if (!next) return;
        if (event.shiftKey) history.current.push(draft);
        else future.current.unshift(draft);
        setDraft(next);
        markDirty();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [draft, markDirty]);
  useEffect(() => {
    const onMove = (event: PointerEvent) => {
      if (!drag.current) return;
      const active = drag.current;
      const delta = (event.clientX - active.x) / scale;
      const minDuration = 0.5;
      const next = draft.text_overlays.map((overlay, index) => {
        if (index !== active.index) return overlay;
        if (active.kind === 'move') {
          const length = active.end - active.start;
          const start = Math.max(0, Math.min(totalDuration - length, active.start + delta));
          return { ...overlay, start, end: start + length };
        }
        if (active.kind === 'start') return { ...overlay, start: Math.max(0, Math.min(active.end - minDuration, active.start + delta)) };
        return { ...overlay, end: Math.max(active.start + minDuration, Math.min(totalDuration, active.end + delta)) };
      });
      setDraft((old) => ({ ...old, text_overlays: next }));
      markDirty();
    };
    const onUp = () => { drag.current = null; };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    return () => { window.removeEventListener('pointermove', onMove); window.removeEventListener('pointerup', onUp); };
  }, [draft.text_overlays, scale, totalDuration, markDirty]);

  const undo = () => {
    const previous = history.current.pop();
    if (!previous) return;
    future.current.unshift(draft);
    setDraft(previous);
    markDirty();
  };
  const redo = () => {
    const next = future.current.shift();
    if (!next) return;
    history.current.push(draft);
    setDraft(next);
    markDirty();
  };
  const addText = () => {
    const start = Math.min(playhead, Math.max(0, totalDuration - 1));
    const overlay: TextOverlay = { id: `text_${Date.now()}`, text: 'Your caption', start, end: Math.min(totalDuration, start + 2), font_id: props.brand.font_id, font_size: props.brand.font_size, color: props.brand.text_color, bg_color: props.brand.bg_color, y_pct: 50, stroke_enabled: props.brand.stroke_enabled, stroke_color: props.brand.stroke_color };
    change({ text_overlays: [...draft.text_overlays, overlay] });
    setSelectedText(draft.text_overlays.length);
    setTool('text');
  };
  const handleExport = async () => {
    setPlaying(false);
    setRendering(true);
    setStatus('Saving your latest edits…');
    const saved = await persist();
    if (!saved) {
      setStatus('Export cancelled because your edits could not be saved.');
      setRendering(false);
      return;
    }
    setStatus('Rendering…');
    try {
      const result = await api.renderProject(props.project.id);
      const verified = { ...result.project, verify: result.verify };
      props.onProjectSaved(verified);
      props.onExport(verified);
    } catch (err) {
      setStatus(err instanceof Error ? err.message : 'Export failed');
      setRendering(false);
    }
  };
  const handleTimelineScroll = () => {
    const node = timelineRef.current;
    if (!node) return;
    setPlayhead(Math.max(0, Math.min(totalDuration, (node.scrollLeft + node.clientWidth / 2) / scale)));
  };
  const activeOverlays = draft.text_overlays.filter((overlay) => playhead >= overlay.start && playhead <= overlay.end);
  const stageFontScale = stageWidth / 1080;
  const filterCss = props.config.filters.find((item) => item.id === draft.filter_preset)?.css || 'none';
  const startOverlayDrag = (event: ReactPointerEvent, index: number, kind: 'move' | 'start' | 'end') => {
    event.preventDefault();
    const overlay = draft.text_overlays[index];
    drag.current = { kind, index, x: event.clientX, start: overlay.start, end: overlay.end };
    setSelectedText(index);
    setTool('text');
  };
  const rulerSteps = [1, 2, 4, 8, 15, 30, 60, 150, 300];
  const rulerStep = rulerSteps.find((step) => step / 30 * scale >= 48) ?? 300;
  const minorStep = Math.max(1, Math.floor(rulerStep / 5));
  const activeSlot = draft.slots[selectedSlot];
  const activeSlotRange = slotRanges[selectedSlot];
  const doRestore = () => {
    checkpoint();
    change({ slots: draft.slots.map((slot) => slot.original_media_id ? { ...slot, media_id: slot.original_media_id, trim_start: slot.original_trim_start ?? slot.source_start ?? 0, blank: false, fit: 'cover', motion: 'static' } : slot) });
  };
  const setToolAndCloseMore = (next: 'scene' | 'text' | 'audio' | 'more') => setTool(next);
  return (
    <div className="relative flex h-full flex-col bg-black">
      {chosenAudio && <audio ref={audioRef} src={chosenAudio.url} loop preload="auto" />}
      <header className="flex h-12 shrink-0 items-center justify-between border-b border-[#2a2a30] px-3"><button onClick={props.onClose} aria-label="Back to Drafts"><X size={20} /></button><input value={draft.title} onChange={(event) => change({ title: event.target.value })} className="mx-2 min-w-0 flex-1 bg-transparent text-center text-sm font-semibold outline-none" /><ChevronRight size={16} className="mr-2 shrink-0 text-[#8b8b94]" /><button onClick={() => void handleExport()} disabled={rendering} className="rounded-full bg-[#1e1e22] px-4 py-2 text-xs font-semibold text-white">{rendering ? <Loader2 size={14} className="animate-spin" /> : 'Export'}</button></header>
      <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-2 px-3 py-2">
        <div ref={stageRef} onClick={() => setPlaying((old) => !old)} className="relative mx-auto overflow-hidden rounded-2xl bg-black" style={{ height: 'min(48vh, 430px)', aspectRatio: '9 / 16', maxWidth: '100%' }}>
          {activeSlot?.blank ? <div className="absolute inset-0 bg-black" /> : activeMedia?.media_type === 'video' ? <video ref={videoRef} key={activeMedia.id} src={activeMedia.url} muted playsInline className={cx('h-full w-full', activeSlot?.fit === 'contain' ? 'object-contain' : 'object-cover')} style={{ filter: filterCss }} /> : activeMedia ? <img src={activeMedia.url} className={cx('h-full w-full', activeSlot?.fit === 'contain' ? 'object-contain' : 'object-cover')} style={{ filter: filterCss }} /> : <div className="absolute inset-0 bg-black" />}
          {safeZone && <div className="pointer-events-none absolute inset-[12%] border border-dashed border-white/55" />}
          {activeOverlays.map((overlay) => <div key={overlay.id} onPointerDown={(event) => { event.stopPropagation(); const index = draft.text_overlays.findIndex((item) => item.id === overlay.id); startOverlayDrag(event, index, 'move'); }} style={{ position: 'absolute', left: '5%', right: '5%', top: `${overlay.y_pct}%`, transform: 'translateY(-50%)', textAlign: 'center', color: overlay.color, fontFamily: props.config.fonts.find((font) => font.id === overlay.font_id)?.css_family || 'Inter', fontSize: `${Math.max(10, overlay.font_size * stageFontScale)}px`, background: overlay.bg_color === 'none' ? 'transparent' : `${overlay.bg_color}CC`, WebkitTextStroke: overlay.stroke_enabled ? `${Math.max(1, Math.round(overlay.font_size * stageFontScale * .06))}px ${overlay.stroke_color || '#000'}` : undefined, paintOrder: 'stroke fill', textShadow: '0 2px 6px #0009', padding: overlay.bg_color === 'none' ? '2px' : '4px 10px', borderRadius: 8, whiteSpace: 'pre-wrap' } as CSSProperties}>{overlay.text}</div>)}
          {!playing && <div className="pointer-events-none absolute inset-0 grid place-items-center"><span className="rounded-full bg-black/30 p-4"><Play fill="white" /></span></div>}
        </div>
        <div className="flex h-9 w-full items-center justify-between px-2 text-xs text-[#9b9ba5]"><span>{timeLabel(playhead)} / {timeLabel(totalDuration)}</span><div className="flex gap-4"><button onClick={undo} aria-label="Undo"><RotateCcw size={16} /></button><button onClick={() => setPlaying((old) => !old)} aria-label="Play/pause" className="text-white">{playing ? <Pause size={19} /> : <Play size={19} fill="white" />}</button><button onClick={redo} aria-label="Redo"><RotateCcw size={16} className="scale-x-[-1]" /></button><span className={dirty ? 'text-[#c2b9ff]' : ''}>{saving ? 'Saving…' : dirty ? 'Edited' : 'Saved'}</span></div></div>
      </div>
      <div className="relative h-[245px] shrink-0 border-t border-[#2a2a30] bg-[#101012]">
        <div className="absolute left-3 right-3 top-1 z-20 flex h-5 items-center justify-between text-[9px] font-semibold text-[#bcbcc4]"><span>Scene {selectedSlot + 1}</span><span>{timeLabel(activeSlotRange?.start || 0)} – {timeLabel(activeSlotRange?.end || 0)}</span></div>
        <div ref={timelineRef} onScroll={handleTimelineScroll} className="absolute inset-x-0 bottom-0 top-6 overflow-auto pb-2">
          <div className="relative min-w-full" style={{ width: `${Math.max(380, totalDuration * scale + 300)}px`, paddingLeft: 40, paddingRight: 160 }}>
            <div className="relative flex h-7 items-center border-b border-[#2a2a30] text-[8px] text-[#777780]">{Array.from({ length: Math.ceil(totalDuration * 30 / minorStep) + 1 }, (_, index) => { const frame = index * minorStep; const label = frame % rulerStep === 0; return <span key={frame} className="absolute top-0 h-full border-l border-[#34343a]" style={{ left: 40 + frame / 30 * scale }}>{label && <span className="absolute left-1 top-2 whitespace-nowrap border-0">{frame}f</span>}</span>; })}</div>
            <div className="relative h-[35px] border-b border-[#242428]"><span className="absolute left-1 top-2 text-[#777780]"><Type size={13} /></span>{draft.text_overlays.map((overlay, index) => <div key={overlay.id} className={cx('absolute top-2 h-5 rounded-md border text-[8px] leading-[18px] text-white', selectedText === index ? 'border-[#ffc400] bg-[#5b45f0]' : 'border-[#7163b6] bg-[#433684]')} style={{ left: 40 + overlay.start * scale, width: Math.max(28, (overlay.end - overlay.start) * scale) }} onPointerDown={(event) => startOverlayDrag(event, index, 'move')}><button onPointerDown={(event) => startOverlayDrag(event, index, 'start')} className="absolute left-0 top-0 h-full w-2 cursor-ew-resize" /><span className="block truncate px-2">{overlay.text}</span><button onPointerDown={(event) => startOverlayDrag(event, index, 'end')} className="absolute right-0 top-0 h-full w-2 cursor-ew-resize" /></div>)}</div>
            <div className="relative h-[31px] border-b border-[#242428]"><span className="absolute left-1 top-2 text-[#777780]"><Music2 size={13} /></span><div className="absolute top-2 flex h-5 items-center rounded bg-[#36313f] px-2 text-[8px] text-[#c8c0df]" style={{ left: 40, width: `${totalDuration * scale}px` }}>{chosenAudio?.title || 'Original audio'}</div></div>
            <div className="relative min-h-[70px] border-b border-[#242428]"><span className="absolute left-1 top-2 text-[#777780]"><Film size={13} /></span><div className="flex gap-[2px] pt-2" style={{ marginLeft: 40 }}>{draft.slots.map((slot, index) => { const item = mediaMap.get(slot.media_id || ''); const width = Math.max(30, slot.duration * scale); return <button key={slot.id} draggable onDragStart={(event) => event.dataTransfer.setData('scene-index', String(index))} onDragOver={(event) => event.preventDefault()} onDrop={(event) => { const from = Number(event.dataTransfer.getData('scene-index')); if (from === index) return; const next = [...draft.slots]; const [move] = next.splice(from, 1); next.splice(index, 0, move); checkpoint(); change({ slots: next }); }} onClick={() => { setSelectedSlot(index); setPlayhead(slotRanges[index]?.start || 0); setSelectedText(null); setTool('scene'); }} className={cx('relative h-[56px] shrink-0 overflow-hidden rounded-md border-2', selectedSlot === index ? 'border-[#ffc400]' : 'border-transparent')} style={{ width }}><img src={item?.thumb_url} className="h-full w-full object-cover" />{slot.blank && <span className="absolute inset-0 bg-black" />}{slot.duration > 1.5 && <span className="absolute bottom-0 left-1 bg-black/55 px-1 text-[8px]">{index + 1}</span>}<span onPointerDown={(event) => { event.stopPropagation(); const startX = event.clientX; const base = slot.duration; const onMove = (moveEvent: PointerEvent) => { const nextDuration = Math.max(.12, base + (moveEvent.clientX - startX) / scale); setDraft((old) => ({ ...old, slots: old.slots.map((s, i) => i === index ? { ...s, duration: nextDuration } : s) })); markDirty(); }; const onUp = () => { window.removeEventListener('pointermove', onMove); window.removeEventListener('pointerup', onUp); }; window.addEventListener('pointermove', onMove); window.addEventListener('pointerup', onUp); }} className="absolute right-0 top-0 h-full w-2 cursor-ew-resize bg-white/25" /></button>; })}</div></div>
          </div>
        </div>
        <div className="pointer-events-none absolute bottom-2 top-7 left-1/2 z-10 w-px bg-[#ffc400]" />
        <div className="pointer-events-none absolute left-1/2 top-5 z-10 -translate-x-1/2 border-x-[5px] border-t-[7px] border-x-transparent border-t-[#ffc400]" />
      </div>
      <div className="flex h-[74px] shrink-0 items-center gap-1 overflow-x-auto border-t border-[#2a2a30] bg-black px-2 pb-[env(safe-area-inset-bottom)]">
        {selectedText !== null ? (
          <>{[['Edit', <Type size={17} />], ['Style', <Sparkles size={17} />], ['Duplicate', <Plus size={17} />], ['Delete', <Trash2 size={17} />]].map(([label, icon]) => <button key={String(label)} onClick={() => { if (label === 'Edit') { const value = window.prompt('Caption text', draft.text_overlays[selectedText]?.text); if (value !== null) changeOverlay(selectedText, { text: value }); } else if (label === 'Style') setTool('text'); else if (label === 'Duplicate') { const copy = { ...draft.text_overlays[selectedText], id: `text_${Date.now()}`, start: Math.min(totalDuration - .5, draft.text_overlays[selectedText].end), end: Math.min(totalDuration, draft.text_overlays[selectedText].end + (draft.text_overlays[selectedText].end - draft.text_overlays[selectedText].start)) }; change({ text_overlays: [...draft.text_overlays, copy] }); } else { change({ text_overlays: draft.text_overlays.filter((_, index) => index !== selectedText) }); setSelectedText(null); } }} className="flex min-w-[58px] flex-col items-center gap-1 text-[9px] text-[#d4d4d8]">{icon}<span>{label}</span></button>)}</>
        ) : (
          <>{[['Replace', <ImagePlus size={17} />], ['Slip', <Crop size={17} />], ['Crop', <Crop size={17} />], ['Volume', <Volume2 size={17} />], ['Make Blank', <Film size={17} />], ['Duration', <Clock3 size={17} />], ['Duplicate', <Plus size={17} />], ['Delete', <Trash2 size={17} />], ['Filter', <Sparkles size={17} />], ['Text', <Type size={17} />], ['Audio', <Music2 size={17} />], ['Brand', <Sparkles size={17} />], ['Shuffle', <Shuffle size={17} />], ['Beat Sync', <Clock3 size={17} />], ['More', <MoreHorizontal size={17} />]].map(([label, icon]) => <button key={String(label)} onClick={() => {
            if (!activeSlot) return;
            if (label === 'Replace') props.onReplace(selectedSlot);
            else if (label === 'Slip') setShowSlip(true);
            else if (label === 'Crop') changeSlot(selectedSlot, { fit: activeSlot.fit === 'contain' ? 'cover' : 'contain' });
            else if (label === 'Make Blank') changeSlot(selectedSlot, { blank: !activeSlot.blank });
            else if (label === 'Duration') { const value = window.prompt('Scene duration in seconds', String(activeSlot.duration)); if (value) changeSlot(selectedSlot, { duration: Math.max(.12, Number(value)) }); }
            else if (label === 'Duplicate') change({ slots: [...draft.slots.slice(0, selectedSlot + 1), { ...activeSlot, id: `slot_${Date.now()}` }, ...draft.slots.slice(selectedSlot + 1)] });
            else if (label === 'Delete') { if (draft.slots.length > 1) change({ slots: draft.slots.filter((_, index) => index !== selectedSlot) }); }
            else if (label === 'Filter') { const filters = props.config.filters; const index = Math.max(0, filters.findIndex((item) => item.id === draft.filter_preset)); change({ filter_preset: filters[(index + 1) % filters.length]?.id || 'none' }); }
            else if (label === 'Text') addText();
            else if (label === 'Audio') setToolAndCloseMore('audio');
            else if (label === 'Brand') { change({ text_overlays: draft.text_overlays.map((overlay) => ({ ...overlay, font_id: props.brand.font_id, font_size: props.brand.font_size, color: props.brand.text_color, bg_color: props.brand.bg_color, stroke_enabled: props.brand.stroke_enabled, stroke_color: props.brand.stroke_color })) }); }
            else if (label === 'Shuffle') { const pool = props.media.filter((item) => item.kind !== 'template'); if (pool.length) change({ slots: draft.slots.map((slot) => ({ ...slot, media_id: pool[Math.floor(Math.random() * pool.length)].id, trim_start: 0, blank: false })) }); }
            else if (label === 'Beat Sync') { const bpm = chosenAudio?.bpm || 120; const duration = Number((60 / bpm * 4).toFixed(2)); change({ slots: draft.slots.map((slot) => ({ ...slot, duration })) }); }
            else if (label === 'More') setTool('more');
            else if (label === 'Volume') { const value = window.prompt('Audio volume (0–1)', String(draft.audio_volume)); if (value) change({ audio_volume: Math.max(0, Math.min(1, Number(value))) }); }
          }} className="flex min-w-[56px] flex-col items-center gap-1 text-[9px] text-[#d4d4d8]">{icon}<span>{label}</span></button>)}</>
        )}
      </div>
      {tool === 'audio' && <Sheet title="Audio" onClose={() => setTool('scene')}>{props.audio.map((track) => <button key={track.id} onClick={() => { change({ audio_id: track.id }); setTool('scene'); }} className="flex w-full items-center justify-between border-b border-[#2a2a30] py-3 text-left text-sm">{track.title}<span className="text-xs text-[#9b9ba5]">{track.bpm} BPM</span></button>)}</Sheet>}
      {tool === 'more' && <Sheet title="More tools" onClose={() => setTool('scene')}><button onClick={doRestore} className="w-full py-3 text-left text-sm">Restore original</button><button onClick={() => setSafeZone((value) => !value)} className="w-full border-t border-[#2a2a30] py-3 text-left text-sm">{safeZone ? 'Hide safe zone' : 'Safe zone'}</button><button onClick={() => window.open(api.contactSheetUrl(props.project.id), '_blank', 'noopener,noreferrer')} className="w-full border-t border-[#2a2a30] py-3 text-left text-sm">Contact sheet</button><label className="mt-2 block text-xs text-[#9b9ba5]">Timeline zoom <input type="range" min={30} max={120} value={scale} onChange={(event) => setScale(Number(event.target.value))} className="mt-2 w-full accent-[#5b45f0]" /></label></Sheet>}
      {showSlip && activeSlot && <Sheet title="Slip scene" onClose={() => setShowSlip(false)}><p className="mb-3 text-xs text-[#9b9ba5]">Move the source trim while keeping the scene duration.</p><input type="range" min={0} max={Math.max(.1, (activeMedia?.duration || 4) - activeSlot.duration)} step={1 / 30} value={activeSlot.trim_start || 0} disabled={activeMedia?.media_type !== 'video'} onChange={(event) => changeSlot(selectedSlot, { trim_start: Number(event.target.value) })} className="w-full accent-[#5b45f0]" /><button onClick={() => setShowSlip(false)} className="mt-4 h-11 w-full rounded-xl bg-[#5b45f0] text-sm font-semibold">Done</button></Sheet>}
      {status && <div className="absolute left-1/2 top-14 z-50 -translate-x-1/2 rounded-lg bg-[#1e1e22] px-3 py-2 text-[10px]">{status}</div>}
    </div>
  );
}

function ExportScreen(props: { project: VideoProject; onBack: () => void }) {
  const [details, setDetails] = useState(false);
  const scenes = props.project.slots.length;
  const savedMinutes = 5 + scenes * 2.5;
  const saved = savedMinutes >= 60 ? `${Math.floor(savedMinutes / 60)}h ${Math.round(savedMinutes % 60)}m` : `${Math.round(savedMinutes)}m`;
  const exportUrl = props.project.export_url || '';
  const share = async () => {
    if (!exportUrl) return;
    try {
      const response = await fetch(exportUrl);
      const blob = await response.blob();
      const file = new File([blob], `${props.project.title || 'TrendCut'}.mp4`, { type: 'video/mp4' });
      if (navigator.canShare?.({ files: [file] })) await navigator.share({ files: [file], title: props.project.title });
      else if (navigator.share) await navigator.share({ url: exportUrl, title: props.project.title });
      else window.location.href = exportUrl;
    } catch {
      window.location.href = exportUrl;
    }
  };
  return <section className="relative flex h-full flex-col overflow-y-auto bg-[#0b0b0d] px-5 pb-6 pt-[max(18px,env(safe-area-inset-top))] text-center"><div className="pointer-events-none absolute inset-x-0 top-0 h-40 overflow-hidden">{Array.from({ length: 28 }, (_, index) => <i key={index} className="absolute top-0 h-2 w-2 animate-bounce rounded-sm" style={{ left: `${(index * 37) % 100}%`, backgroundColor: ['#5b45f0', '#ffc400', '#ff6488', '#fff'][index % 4], animationDelay: `${index * 35}ms`, transform: `rotate(${index * 23}deg)` }} />)}</div><h1 className="relative mt-7 text-2xl font-bold">Your Reel is ready</h1><p className="mt-2 text-sm text-[#9b9ba5]">TrendCut saved you <b className="text-white">{saved}</b> of editing</p>{exportUrl && <video src={exportUrl} controls playsInline className="mx-auto mt-6 aspect-[9/14] max-h-[42vh] rounded-2xl bg-black object-contain" />}<div className="mt-5 grid grid-cols-2 gap-3"><a href={exportUrl} download className="flex h-12 items-center justify-center gap-2 rounded-xl bg-[#1e1e22] text-sm font-semibold"><Download size={17} />Download</a><button onClick={() => void share()} className="h-12 rounded-xl bg-[#5b45f0] text-sm font-semibold">Share</button></div><p className="mt-3 text-[11px] text-[#9b9ba5]">Your video is ready to post anywhere.</p><button onClick={() => setDetails((value) => !value)} className="mt-5 flex w-full items-center justify-between border-t border-[#2a2a30] py-4 text-left text-xs">Details <ChevronDown size={15} /></button>{details && <div className="rounded-xl bg-[#141416] p-3 text-left text-[10px] text-[#bcbcc4]"><p>Rendered and verified · {props.project.verify?.width}×{props.project.verify?.height} · {props.project.verify?.fps} fps</p><p className="mt-1">Video {props.project.verify?.video_duration?.toFixed(2)}s · Audio {props.project.verify?.audio_duration?.toFixed(2)}s</p>{props.project.verify?.strip_url && <button onClick={() => window.open(props.project.verify?.strip_url, '_blank', 'noopener,noreferrer')} className="mt-2 text-[#aaa0ff]">Frame check</button>}</div>}<button onClick={props.onBack} className="mt-auto h-11 text-xs text-[#9b9ba5]">Back to editor</button></section>;
}
