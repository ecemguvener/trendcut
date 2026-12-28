import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  Check,
  Download,
  Film,
  GripVertical,
  Loader2,
  Music2,
  Palette,
  Pause,
  Play,
  Plus,
  Redo2,
  RotateCcw,
  Save,
  Search,
  Send,
  Shuffle,
  Sliders,
  Smartphone,
  Sparkles,
  Trash2,
  Type,
  Undo2,
  Upload,
  Volume2,
  VolumeX,
  Zap,
} from 'lucide-react';
import type {
  AppConfig,
  AudioTrack,
  BrandKit,
  FeedVideo,
  MediaAsset,
  MediaSearchItem,
  RenderVerify,
  TextOverlay,
  TimelineSlot,
  TrendModelState,
  VideoProject,
} from '../types';
import { api } from '../api';

interface EditorViewProps {
  config: AppConfig;
  brandKit: BrandKit;
  projects: VideoProject[];
  activeProjectId: string | null;
  media: MediaAsset[];
  audioTracks: AudioTrack[];
  onSelectProject: (id: string) => void;
  onProjectSaved: (project: VideoProject) => void;
  onMediaAdded: (items: MediaAsset[]) => void;
  onPublishedToFeed: (item: FeedVideo, model: TrendModelState) => void;
  onGoToFeed: () => void;
}

const COLOR_SWATCHES = ['#FFFFFF', '#FDE047', '#38BDF8', '#34D399', '#FDBA74', '#F9A8D4', '#A78BFA'];
const BG_SWATCHES = ['none', '#09090D', '#7C3AED', '#DB2777', '#EA580C', '#0284C7', '#059669'];
const RENDER_WIDTH = 720;

function formatTimelineTime(seconds: number): string {
  const totalTenths = Math.max(0, Math.round(seconds * 10));
  const minutes = Math.floor(totalTenths / 600);
  const remaining = ((totalTenths % 600) / 10).toFixed(1).padStart(4, '0');
  return `${String(minutes).padStart(2, '0')}:${remaining}`;
}

export const EditorView: React.FC<EditorViewProps> = ({
  config,
  brandKit,
  projects,
  activeProjectId,
  media,
  audioTracks,
  onSelectProject,
  onProjectSaved,
  onMediaAdded,
  onPublishedToFeed,
  onGoToFeed,
}) => {
  const project = useMemo(
    () => projects.find((p) => p.id === activeProjectId) || projects[0] || null,
    [projects, activeProjectId]
  );

  const [title, setTitle] = useState('');
  const [slots, setSlots] = useState<TimelineSlot[]>([]);
  const [overlays, setOverlays] = useState<TextOverlay[]>([]);
  const [audioId, setAudioId] = useState('');
  const [audioVolume, setAudioVolume] = useState(0.85);
  const [filterPreset, setFilterPreset] = useState('cyber-dark');

  const [selectedSlotIdx, setSelectedSlotIdx] = useState(0);
  const [selectedOverlayIdx, setSelectedOverlayIdx] = useState(0);
  const [inspectorTab, setInspectorTab] = useState<'clip' | 'text' | 'audio' | 'export'>('clip');

  // Playback state
  const [isPlaying, setIsPlaying] = useState(false);
  const [playhead, setPlayhead] = useState(0);
  const [muted, setMuted] = useState(false);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const previewVideoRef = useRef<HTMLVideoElement | null>(null);
  const rafRef = useRef<number | null>(null);
  const lastFrameRef = useRef<number>(0);

  // Action states
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const editRevRef = useRef(0);
  const [rendering, setRendering] = useState(false);
  const [publishing, setPublishing] = useState(false);
  const [uploadingQuick, setUploadingQuick] = useState(false);
  const [clipDragOver, setClipDragOver] = useState(false);
  const [mediaQuery, setMediaQuery] = useState('');
  const [bestMatches, setBestMatches] = useState<MediaSearchItem[]>([]);
  const [searchResults, setSearchResults] = useState<MediaSearchItem[] | null>(null);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [exportUrl, setExportUrl] = useState<string | null>(null);
  const [exportSize, setExportSize] = useState<number>(0);
  const [verify, setVerify] = useState<RenderVerify | null>(null);

  // Pro Roll UX states
  const [showSafeZone, setShowSafeZone] = useState(false);
  const [draggedSlotIdx, setDraggedSlotIdx] = useState<number | null>(null);
  const [dropTargetIdx, setDropTargetIdx] = useState<number | null>(null);
  const [editingOverlayId, setEditingOverlayId] = useState<string | null>(null);
  const [draggingOverlayIdx, setDraggingOverlayIdx] = useState<number | null>(null);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const [stageWidth, setStageWidth] = useState(0);
  const previousPreviewRangeRef = useRef(-1);
  const isScrubbingRef = useRef(false);
  const statusTimerRef = useRef<number | null>(null);

  useEffect(() => {
    if (!project || !slots[selectedSlotIdx]) {
      setBestMatches([]);
      return;
    }
    let active = true;
    api
      .getSlotMatches(project.id, selectedSlotIdx, 12)
      .then(({ items }) => {
        if (active) setBestMatches(items);
      })
      .catch(() => {
        if (active) setBestMatches([]);
      });
    return () => {
      active = false;
    };
  }, [
    project?.id,
    selectedSlotIdx,
    slots[selectedSlotIdx]?.original_trim_start,
    slots[selectedSlotIdx]?.source_start,
    slots[selectedSlotIdx]?.duration,
  ]);

  useEffect(() => {
    const query = mediaQuery.trim();
    if (!query) {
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
  }, [mediaQuery]);

  const markDirty = () => {
    editRevRef.current += 1;
    setDirty(true);
  };

  // Undo / Redo snapshot history
  type EditorSnapshot = {
    slots: TimelineSlot[];
    overlays: TextOverlay[];
    audioId: string;
    filterPreset: string;
  };
  const [history, setHistory] = useState<EditorSnapshot[]>([]);
  const [future, setFuture] = useState<EditorSnapshot[]>([]);

  const flashStatus = (msg: string) => {
    setStatusMsg(msg);
    if (statusTimerRef.current) window.clearTimeout(statusTimerRef.current);
    statusTimerRef.current = window.setTimeout(() => setStatusMsg(null), 2800);
  };

  const pushHistory = () => {
    setHistory((prev) => [
      ...prev.slice(-24),
      {
        slots: slots.map((s) => ({ ...s })),
        overlays: overlays.map((o) => ({ ...o })),
        audioId,
        filterPreset,
      },
    ]);
    setFuture([]);
  };

  const handleUndo = () => {
    if (history.length === 0) return;
    const prevSnap = history[history.length - 1];
    setFuture((f) => [
      {
        slots: slots.map((s) => ({ ...s })),
        overlays: overlays.map((o) => ({ ...o })),
        audioId,
        filterPreset,
      },
      ...f.slice(0, 24),
    ]);
    setHistory((h) => h.slice(0, -1));
    setSlots(prevSnap.slots);
    setOverlays(prevSnap.overlays);
    setAudioId(prevSnap.audioId);
    setFilterPreset(prevSnap.filterPreset);
    markDirty();
    flashStatus('Undid last change');
  };

  const handleRedo = () => {
    if (future.length === 0) return;
    const nextSnap = future[0];
    setHistory((h) => [
      ...h.slice(-24),
      {
        slots: slots.map((s) => ({ ...s })),
        overlays: overlays.map((o) => ({ ...o })),
        audioId,
        filterPreset,
      },
    ]);
    setFuture((f) => f.slice(1));
    setSlots(nextSnap.slots);
    setOverlays(nextSnap.overlays);
    setAudioId(nextSnap.audioId);
    setFilterPreset(nextSnap.filterPreset);
    markDirty();
    flashStatus('Redid change');
  };

  // Hydrate editor state whenever active project changes (auto-play Instant Preview)
  useEffect(() => {
    if (!project) return;
    setTitle(project.title);
    setSlots(project.slots);
    setOverlays(project.text_overlays);
    setAudioId(project.audio_id);
    setAudioVolume(project.audio_volume ?? 0.85);
    setFilterPreset(project.filter_preset || 'none');
    setExportUrl(project.export_url || null);
    setExportSize(project.export_size || 0);
    setVerify(project.verify || null);
    setSelectedSlotIdx(0);
    setSelectedOverlayIdx(0);
    setPlayhead(0);
    setHistory([]);
    setFuture([]);
    editRevRef.current = 0;
    setDirty(false);
    setIsPlaying(true);
  }, [project?.id]);

  const mediaMap = useMemo(() => {
    const m: Record<string, MediaAsset> = {};
    media.forEach((item) => {
      m[item.id] = item;
    });
    return m;
  }, [media]);
  const requestedTemplateMediaRef = useRef(new Set<string>());

  useEffect(() => {
    const templateIds = Array.from(
      new Set((project?.slots || []).map((slot) => slot.original_media_id).filter(Boolean))
    ) as string[];
    const missingIds = templateIds.filter(
      (id) => !mediaMap[id] && !requestedTemplateMediaRef.current.has(id)
    );
    if (missingIds.length === 0) return;
    missingIds.forEach((id) => requestedTemplateMediaRef.current.add(id));

    api
      .getMedia()
      .then(({ items }) => {
        const templates = items.filter(
          (item) => item.kind === 'template' && missingIds.includes(item.id)
        );
        const foundIds = new Set(templates.map((item) => item.id));
        missingIds
          .filter((id) => !foundIds.has(id))
          .forEach((id) => requestedTemplateMediaRef.current.delete(id));
        if (templates.length > 0) onMediaAdded(templates);
      })
      .catch(() => {
        missingIds.forEach((id) => requestedTemplateMediaRef.current.delete(id));
      });
  }, [project?.id, mediaMap, onMediaAdded]);

  const audioTrack = useMemo(
    () => audioTracks.find((t) => t.id === audioId) || audioTracks[0],
    [audioTracks, audioId]
  );

  useEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;
    const observer = new ResizeObserver((entries) => {
      const width = entries[0]?.contentRect.width ?? 0;
      setStageWidth((current) => (Math.abs(current - width) > 0.5 ? width : current));
    });
    observer.observe(stage);
    return () => observer.disconnect();
  }, [project?.id]);

  // Compute cumulative timeline ranges for each slot (supports 0.12s flash cuts)
  const slotRanges = useMemo(() => {
    let cursor = 0;
    return slots.map((s) => {
      const start = cursor;
      const dur = Math.max(0.12, Number(s.duration) || 1.5);
      cursor += dur;
      return { slot: s, start, end: cursor, duration: dur };
    });
  }, [slots]);

  const totalDuration = slotRanges.length > 0 ? slotRanges[slotRanges.length - 1].end : 0;

  // Active slot at playhead
  const activeRangeIdx = useMemo(() => {
    if (slotRanges.length === 0) return -1;
    const idx = slotRanges.findIndex((r) => playhead >= r.start && playhead < r.end);
    return idx === -1 ? slotRanges.length - 1 : idx;
  }, [slotRanges, playhead]);

  const activeRange = activeRangeIdx >= 0 ? slotRanges[activeRangeIdx] : null;
  const activeMedia = activeRange?.slot.media_id ? mediaMap[activeRange.slot.media_id] : null;
  const slotProgress = activeRange
    ? Math.max(0, Math.min(1, (playhead - activeRange.start) / Math.max(0.1, activeRange.duration)))
    : 0;

  // Playback animation loop
  useEffect(() => {
    if (!isPlaying || totalDuration <= 0) {
      if (rafRef.current) cancelAnimationFrame(rafRef.current);
      if (audioRef.current) audioRef.current.pause();
      if (previewVideoRef.current) previewVideoRef.current.pause();
      return;
    }

    if (audioRef.current) {
      audioRef.current.volume = muted ? 0 : Math.min(1, audioVolume);
      audioRef.current.currentTime = playhead % (audioTrack?.duration || 14);
      audioRef.current.play().catch(() => {});
    }

    lastFrameRef.current = performance.now();
    const tick = (now: number) => {
      const dt = (now - lastFrameRef.current) / 1000;
      lastFrameRef.current = now;
      setPlayhead((prev) => {
        const next = prev + dt;
        if (next >= totalDuration) {
          if (audioRef.current) audioRef.current.currentTime = 0;
          return 0;
        }
        return next;
      });
      rafRef.current = requestAnimationFrame(tick);
    };
    rafRef.current = requestAnimationFrame(tick);

    return () => {
      if (rafRef.current) cancelAnimationFrame(rafRef.current);
    };
  }, [isPlaying, totalDuration, audioTrack?.url]);

  // Keep audio volume/mute synced live
  useEffect(() => {
    if (audioRef.current) {
      audioRef.current.volume = muted ? 0 : Math.min(1, audioVolume);
    }
  }, [muted, audioVolume]);

  // Keep preview video element synced to active video slot
  useEffect(() => {
    const v = previewVideoRef.current;
    if (!v || !activeMedia || activeMedia.media_type !== 'video' || !activeRange) return;
    const targetTime = (activeRange.slot.trim_start || 0) + (playhead - activeRange.start);
    const modTime = activeMedia.duration > 0 ? targetTime % activeMedia.duration : targetTime;
    const enteredNewSlot = previousPreviewRangeRef.current !== activeRangeIdx;
    previousPreviewRangeRef.current = activeRangeIdx;
    if (
      enteredNewSlot ||
      isScrubbingRef.current ||
      !isPlaying ||
      Math.abs(v.currentTime - modTime) > 0.35
    ) {
      v.currentTime = modTime;
    }
    if (isPlaying && v.paused) {
      v.play().catch(() => {});
    } else if (!isPlaying && !v.paused) {
      v.pause();
    }
  }, [activeMedia?.id, activeRangeIdx, activeRange?.start, activeRange?.slot.trim_start, isPlaying, playhead]);

  // Keyboard shortcuts: Space to play/pause, Ctrl/Cmd+Z undo, Ctrl/Cmd+Shift+Z redo
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (
        e.target instanceof HTMLInputElement ||
        e.target instanceof HTMLTextAreaElement ||
        e.target instanceof HTMLSelectElement
      ) {
        return;
      }
      if (e.code === 'Space') {
        e.preventDefault();
        setIsPlaying((p) => !p);
      } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        if (e.shiftKey) handleRedo();
        else handleUndo();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  });

  // Debounced auto-save so edits are never lost
  useEffect(() => {
    if (!dirty || !project || saving || rendering) return;
    const t = window.setTimeout(() => {
      persistProject();
    }, 1500);
    return () => window.clearTimeout(t);
  }, [dirty, title, slots, overlays, audioId, audioVolume, filterPreset, saving, rendering, project?.id]);

  // Dragging text overlay vertically on the 9:16 stage
  useEffect(() => {
    if (draggingOverlayIdx === null) return;
    const onMove = (e: PointerEvent) => {
      if (!stageRef.current) return;
      const rect = stageRef.current.getBoundingClientRect();
      const pct = Math.round(Math.max(12, Math.min(88, ((e.clientY - rect.top) / rect.height) * 100)));
      setOverlays((prev) =>
        prev.map((o, i) => (i === draggingOverlayIdx ? { ...o, y_pct: pct } : o))
      );
      markDirty();
    };
    const onUp = () => setDraggingOverlayIdx(null);
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    return () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
  }, [draggingOverlayIdx]);

  const updateSlot = (idx: number, patch: Partial<TimelineSlot>) => {
    pushHistory();
    setSlots((prev) => prev.map((s, i) => (i === idx ? { ...s, ...patch } : s)));
    markDirty();
  };

  const reorderSlot = (fromIdx: number, toIdx: number) => {
    if (fromIdx === toIdx || fromIdx < 0 || toIdx < 0 || fromIdx >= slots.length || toIdx >= slots.length) {
      return;
    }
    pushHistory();
    setSlots((prev) => {
      const next = [...prev];
      const [item] = next.splice(fromIdx, 1);
      next.splice(toIdx, 0, item);
      return next;
    });
    setSelectedSlotIdx(toIdx);
    markDirty();
    flashStatus(`Moved Scene ${fromIdx + 1} → ${toIdx + 1}`);
  };

  const moveSlot = (idx: number, dir: -1 | 1) => {
    reorderSlot(idx, idx + dir);
  };

  const addSlot = () => {
    const fallback = media.find((item) => item.kind !== 'template');
    const newSlot: TimelineSlot = {
      id: `slot_${Date.now()}`,
      role: 'b-roll',
      label: `Clip ${slots.length + 1}`,
      duration: 1.8,
      preferred_type: 'any',
      motion: 'zoom-in',
      media_id: fallback?.id,
      trim_start: 0,
    };
    setSlots((prev) => [...prev, newSlot]);
    setSelectedSlotIdx(slots.length);
    markDirty();
  };

  const removeSlot = (idx: number) => {
    if (slots.length <= 1) return;
    setSlots((prev) => prev.filter((_, i) => i !== idx));
    setSelectedSlotIdx(Math.max(0, idx - 1));
    markDirty();
  };

  const updateOverlay = (idx: number, patch: Partial<TextOverlay>) => {
    setOverlays((prev) => prev.map((o, i) => (i === idx ? { ...o, ...patch } : o)));
    markDirty();
  };

  const addOverlay = () => {
    const start = Number(playhead.toFixed(1));
    const end = Number(Math.min(totalDuration || 6, start + 1.8).toFixed(1));
    const baseFont = overlays[0]?.font_id || config.fonts[0]?.id || 'jetbrains-extrabold';
    const next: TextOverlay = {
      id: `txt_${Date.now()}`,
      text: 'NEW CAPTION TEXT',
      start,
      end: Math.max(start + 0.5, end),
      font_id: baseFont,
      font_size: 44,
      color: '#FFFFFF',
      bg_color: '#7C3AED',
      y_pct: 52,
    };
    setOverlays((prev) => [...prev, next]);
    setSelectedOverlayIdx(overlays.length);
    setInspectorTab('text');
    markDirty();
  };

  const removeOverlay = (idx: number) => {
    setOverlays((prev) => prev.filter((_, i) => i !== idx));
    setSelectedOverlayIdx(Math.max(0, idx - 1));
    markDirty();
  };

  const persistProject = async (): Promise<VideoProject | null> => {
    if (!project) return null;
    const capturedRev = editRevRef.current;
    const snapshot = {
      title,
      audio_id: audioId,
      audio_volume: audioVolume,
      filter_preset: filterPreset,
      slots: slots.map((slot) => ({ ...slot })),
      text_overlays: overlays.map((overlay) => ({ ...overlay })),
    };
    setSaving(true);
    try {
      const res = await api.updateProject(project.id, snapshot);
      onProjectSaved(res.project);
      setDirty(editRevRef.current !== capturedRev);
      return res.project;
    } catch (err) {
      setStatusMsg(err instanceof Error ? err.message : 'Save failed');
      return null;
    } finally {
      setSaving(false);
    }
  };

  const handleRenderMp4 = async () => {
    if (!project) return;
    setIsPlaying(false);
    setRendering(true);
    setStatusMsg('Rendering 9:16 HD MP4 with FFmpeg...');
    try {
      const savedProject = await persistProject();
      if (!savedProject) {
        setStatusMsg('Export cancelled because the latest edits could not be saved.');
        return;
      }
      const res = await api.renderProject(project.id);
      onProjectSaved(res.project);
      setExportUrl(res.export_url);
      setExportSize(res.size_bytes);
      setVerify(res.verify);
      setInspectorTab('export');
      setStatusMsg('MP4 ready to download or publish!');
    } catch (err) {
      setStatusMsg(err instanceof Error ? err.message : 'Render failed');
    } finally {
      setRendering(false);
    }
  };

  const handlePublish = async () => {
    if (!project || !exportUrl) return;
    setPublishing(true);
    try {
      const res = await api.publishProject(project.id, 'AI & Coding', '@you.builds');
      onPublishedToFeed(res.item, res.trend_model);
      setStatusMsg('Published to Tech Feed & added to Trend AI!');
    } catch (err) {
      setStatusMsg(err instanceof Error ? err.message : 'Publish failed');
    } finally {
      setPublishing(false);
    }
  };

  const handleQuickUpload = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    setUploadingQuick(true);
    try {
      const res = await api.uploadMedia(files, 'custom');
      onMediaAdded(res.items);
      if (res.items[0]) {
        updateSlot(selectedSlotIdx, { media_id: res.items[0].id, trim_start: 0 });
      }
    } finally {
      setUploadingQuick(false);
    }
  };

  const handleShuffleClips = () => {
    const availableMedia = media.filter((m) => m.kind !== 'template');
    const userPool = availableMedia.filter((m) => !m.is_sample);
    const pool = userPool.length >= 2 ? userPool : availableMedia;
    if (pool.length === 0) return;
    pushHistory();
    const shuffled = [...pool].sort(() => Math.random() - 0.5);
    setSlots((prev) =>
      prev.map((s, idx) => ({
        ...s,
        media_id: shuffled[idx % shuffled.length].id,
        trim_start: 0,
      }))
    );
    markDirty();
    flashStatus('Shuffled scenes from Camera Roll');
  };

  const handleRestoreOriginal = () => {
    if (!slots.some((slot) => slot.original_media_id)) return;
    pushHistory();
    setSlots((prev) =>
      prev.map((slot) =>
        slot.original_media_id
          ? {
              ...slot,
              media_id: slot.original_media_id,
              trim_start: slot.original_trim_start ?? slot.source_start ?? 0,
              fit: 'cover',
              motion: 'static',
            }
          : slot
      )
    );
    markDirty();
    flashStatus('Restored original scenes');
  };

  const handleApplyBrand = () => {
    pushHistory();
    setOverlays((prev) =>
      prev.map((ov) => ({
        ...ov,
        font_id: brandKit.font_id,
        color: brandKit.text_color,
        bg_color: brandKit.bg_color,
        font_size: brandKit.font_size,
      }))
    );
    markDirty();
    flashStatus('Applied your Brand Kit');
  };

  const handleBeatSync = () => {
    const bpm = audioTrack?.bpm || 124;
    const rawBar = (60 / bpm) * 4;
    const beatDur = Number(Math.max(0.9, Math.min(2.4, rawBar)).toFixed(2));
    pushHistory();
    setSlots((prev) => prev.map((s) => ({ ...s, duration: beatDur })));
    setOverlays((prev) =>
      prev.map((ov, i) => ({
        ...ov,
        start: Number((i * beatDur).toFixed(2)),
        end: Number(((i + 1) * beatDur).toFixed(2)),
      }))
    );
    setPlayhead(0);
    markDirty();
    flashStatus(`Synced all scenes to ${bpm} BPM (${beatDur}s/cut)`);
  };

  const handleFlashMontage = () => {
    const availableMedia = media.filter((m) => m.kind !== 'template');
    const userPool = availableMedia.filter((m) => !m.is_sample);
    const pool = userPool.length > 0 ? userPool : availableMedia;
    if (pool.length === 0) return;
    pushHistory();
    const cutDur = 0.15;
    const targetCount = Math.max(24, Math.min(44, Math.max(slots.length, pool.length * 3)));
    const nextSlots: TimelineSlot[] = Array.from({ length: targetCount }, (_, i) => ({
      id: `slot_flash_${i + 1}_${Date.now()}`,
      role: i === 0 ? 'hook' : i === targetCount - 1 ? 'cta' : 'flash',
      label: `Flash ${i + 1}`,
      duration: cutDur,
      preferred_type: 'image',
      motion: 'static',
      fit: 'contain',
      media_id: pool[i % pool.length].id,
      trim_start: 0,
    }));
    const newTotal = Number((targetCount * cutDur).toFixed(2));
    const currentText = overlays[0]?.text?.trim() || 'Work hard so 2027\nlooks like this';
    setSlots(nextSlots);
    setOverlays([
      {
        id: `txt_flash_${Date.now()}`,
        text: currentText,
        start: 0,
        end: newTotal,
        font_id: 'condensed-bold',
        font_size: 34,
        color: '#FFFFFF',
        bg_color: 'none',
        y_pct: 48,
      },
    ]);
    setFilterPreset('none');
    setSelectedSlotIdx(0);
    setSelectedOverlayIdx(0);
    setPlayhead(0);
    setIsPlaying(true);
    markDirty();
    flashStatus(`Vision-board Flash Mode: ${targetCount} cuts @ 0.15s`);
  };

  const filteredSwapMedia = useMemo(() => {
    const q = mediaQuery.trim().toLowerCase();
    const availableMedia = media.filter((m) => m.kind !== 'template');
    if (!q) return availableMedia;
    return availableMedia.filter(
      (m) =>
        m.title.toLowerCase().includes(q) ||
        m.media_type.toLowerCase().includes(q) ||
        m.tags.some((t) => t.toLowerCase().includes(q))
    );
  }, [media, mediaQuery]);
  const searchBestMatches = bestMatches.filter(
    (item) => item.kind === 'user' && !item.is_sample
  );
  const bestMatchIds = new Set(searchBestMatches.map((item) => item.id));
  const restSwapMedia = (searchResults || filteredSwapMedia).filter(
    (item) => !bestMatchIds.has(item.id)
  );

  if (!project) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-4 p-8 text-center">
        <div className="flex h-14 w-14 items-center justify-center rounded-2xl bg-violet-600/15 text-violet-400">
          <Sparkles className="h-7 w-7" />
        </div>
        <h2 className="text-lg font-bold text-white">No Video Projects Yet</h2>
        <p className="max-w-md text-xs text-zinc-400">
          Scroll the Tech Feed, pick any trending video you like, and click{' '}
          <span className="text-violet-300 font-semibold">Use Template & Auto-Create Video</span> to
          automatically build an editable video from your photos and clips.
        </p>
        <button
          onClick={onGoToFeed}
          className="rounded-xl bg-violet-600 px-5 py-2.5 text-xs font-semibold text-white hover:bg-violet-500 transition"
        >
          Browse Tech Feed Templates
        </button>
      </div>
    );
  }

  const selectedSlot = slots[selectedSlotIdx];
  const selectedOverlay = overlays[selectedOverlayIdx];
  const selectedRange = slotRanges[selectedSlotIdx];
  const originalMedia = selectedSlot?.original_media_id
    ? mediaMap[selectedSlot.original_media_id]
    : null;
  const hasOriginalSlots = slots.some((slot) => slot.original_media_id);
  const activeFilterCss = config.filters.find((f) => f.id === filterPreset)?.css || 'none';

  // Compute subtle Ken Burns transform for live image preview
  const getMotionStyle = (motion: string, p: number): React.CSSProperties => {
    if (motion === 'zoom-in') {
      return { transform: `scale(${(1 + p * 0.14).toFixed(3)})` };
    }
    if (motion === 'zoom-out') {
      return { transform: `scale(${(1.14 - p * 0.14).toFixed(3)})` };
    }
    if (motion === 'pan-left') {
      return { transform: `scale(1.12) translateX(${((0.5 - p) * 6).toFixed(2)}%)` };
    }
    if (motion === 'pan-right') {
      return { transform: `scale(1.12) translateX(${((p - 0.5) * 6).toFixed(2)}%)` };
    }
    return {};
  };

  const activeOverlays = overlays.filter((o) => playhead >= o.start && playhead <= o.end);

  const renderSwapMediaItem = (m: MediaAsset) => {
    const active = selectedSlot?.media_id === m.id;
    const qualityBadge = m.tags.includes('blurry')
      ? 'Blurry'
      : m.tags.includes('low-res')
      ? 'Low-res'
      : null;
    return (
      <button
        key={m.id}
        onClick={() => updateSlot(selectedSlotIdx, { media_id: m.id, trim_start: 0 })}
        className={`group relative overflow-hidden rounded-xl border text-left transition ${
          active
            ? 'border-violet-500 ring-2 ring-violet-500/40'
            : 'border-zinc-800 hover:border-zinc-600'
        }`}
      >
        <img
          src={m.thumb_url}
          alt={m.title}
          className="h-24 w-full object-cover"
        />
        {qualityBadge && (
          <span className="absolute bottom-6 right-1 rounded bg-amber-400 px-1 py-0.5 text-[8px] font-bold leading-none text-zinc-950">
            {qualityBadge}
          </span>
        )}
        {active && (
          <div className="absolute right-1.5 top-1.5 flex h-5 w-5 items-center justify-center rounded-full bg-violet-600 text-white">
            <Check className="h-3 w-3" />
          </div>
        )}
        <div className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/90 to-transparent px-1.5 py-1">
          <div className="truncate text-[10px] font-medium text-white">{m.title}</div>
        </div>
      </button>
    );
  };

  return (
    <div className="flex h-full flex-col overflow-hidden bg-[#08080c]">
      {audioTrack && <audio ref={audioRef} src={audioTrack.url} loop preload="auto" />}

      {/* Top Studio Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/[0.06] bg-[#0b0b10] px-5 py-3">
        <div className="flex items-center gap-3 min-w-0">
          <select
            value={project.id}
            onChange={(e) => onSelectProject(e.target.value)}
            className="rounded-xl border border-white/[0.08] bg-white/[0.03] px-3 py-1.5 text-xs font-medium text-zinc-200 max-w-[200px]"
          >
            {projects.map((p) => (
              <option key={p.id} value={p.id} className="bg-zinc-900">
                {p.title}
              </option>
            ))}
          </select>

          <input
            type="text"
            value={title}
            onChange={(e) => {
              setTitle(e.target.value);
              markDirty();
            }}
            className="rounded-xl border border-transparent bg-transparent px-2.5 py-1 text-sm font-bold text-white hover:border-white/[0.08] focus:border-violet-500 focus:bg-white/[0.04] focus:outline-none w-60"
          />
        </div>

        <div className="flex items-center gap-2">
          {statusMsg && (
            <span className="rounded-full bg-violet-500/15 border border-violet-500/25 px-3 py-1 text-[11px] font-medium text-violet-200 mr-1">
              {statusMsg}
            </span>
          )}
          <div className="flex items-center rounded-xl border border-white/[0.08] bg-white/[0.03] p-0.5">
            <button
              onClick={handleUndo}
              disabled={history.length === 0}
              className="rounded-lg p-1.5 text-zinc-300 hover:bg-white/[0.08] hover:text-white disabled:opacity-25 transition"
              title="Undo (Ctrl+Z)"
            >
              <Undo2 className="h-3.5 w-3.5" />
            </button>
            <button
              onClick={handleRedo}
              disabled={future.length === 0}
              className="rounded-lg p-1.5 text-zinc-300 hover:bg-white/[0.08] hover:text-white disabled:opacity-25 transition"
              title="Redo (Ctrl+Shift+Z)"
            >
              <Redo2 className="h-3.5 w-3.5" />
            </button>
          </div>
          <button
            onClick={persistProject}
            disabled={saving || !dirty}
            className="flex items-center gap-1.5 rounded-xl border border-white/[0.08] bg-white/[0.04] px-3.5 py-1.5 text-xs font-medium text-zinc-200 hover:bg-white/[0.08] disabled:opacity-45 transition"
          >
            {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Save className="h-3.5 w-3.5" />}
            {saving ? 'Saving...' : dirty ? 'Save' : 'Saved'}
          </button>

          <button
            onClick={handleRenderMp4}
            disabled={rendering}
            className="flex items-center gap-1.5 rounded-xl bg-gradient-to-r from-violet-600 to-fuchsia-600 px-4 py-1.5 text-xs font-semibold text-white shadow-md shadow-violet-600/20 hover:opacity-95 disabled:opacity-50 transition"
          >
            {rendering ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Download className="h-3.5 w-3.5" />}
            {rendering ? 'Rendering...' : 'Export MP4'}
          </button>
          <button
            onClick={() =>
              window.open(
                `${api.contactSheetUrl(project.id)}?t=${Date.now()}`,
                '_blank',
                'noopener,noreferrer'
              )
            }
            className="flex items-center gap-1.5 rounded-xl border border-white/[0.08] bg-white/[0.04] px-3 py-1.5 text-xs font-medium text-zinc-200 hover:bg-white/[0.1] transition"
          >
            <Film className="h-3.5 w-3.5" />
            Contact sheet
          </button>
        </div>
      </div>

      {/* Main Workspace: Preview Stage + Right Inspector */}
      <div className="flex flex-1 min-h-0 overflow-hidden">
        {/* Left: 9:16 Live Preview + Transport */}
        <div className="relative flex min-h-0 flex-1 flex-col items-center bg-[#060609] p-4 min-w-0">
          <div className="pointer-events-none absolute h-80 w-80 rounded-full bg-violet-600/10 blur-[100px]" />
          <div className="relative flex min-h-0 w-full flex-1 items-center justify-center">
            <div
              ref={stageRef}
              className="relative overflow-hidden rounded-[26px] border border-white/[0.1] bg-black shadow-2xl shadow-black/80"
              style={{ height: 'min(100%, 78vh)', aspectRatio: '9 / 16', maxWidth: '100%' }}
            >
            {/* Active visual clip/image */}
            {activeMedia ? (
              activeMedia.media_type === 'video' ? (
                <video
                  ref={previewVideoRef}
                  key={activeMedia.id}
                  src={activeMedia.url}
                  muted
                  loop
                  playsInline
                  className={`h-full w-full ${
                    activeRange?.slot.fit === 'contain' ? 'object-contain bg-black' : 'object-cover'
                  }`}
                  style={{ filter: activeFilterCss }}
                />
              ) : (
                <img
                  src={activeMedia.url}
                  alt={activeMedia.title}
                  className={`h-full w-full transition-transform duration-75 ${
                    activeRange?.slot.fit === 'contain' ? 'object-contain bg-black' : 'object-cover'
                  }`}
                  style={{
                    filter: activeFilterCss,
                    ...(activeRange?.slot.fit === 'contain'
                      ? {}
                      : getMotionStyle(activeRange?.slot.motion || 'zoom-in', slotProgress)),
                  }}
                />
              )
            ) : (
              <div className="flex h-full items-center justify-center text-xs text-zinc-600">
                Select media for this slot
              </div>
            )}

            {/* Live synced exact-font text overlays (drag vertically or double-click to edit inline) */}
            {activeOverlays.map((ov) => {
              const idx = overlays.findIndex((o) => o.id === ov.id);
              const fontObj = config.fonts.find((f) => f.id === ov.font_id);
              const scaledSize = Math.max(
                1,
                Math.round(ov.font_size * ((stageWidth || 294) / RENDER_WIDTH))
              );
              const hasBg = ov.bg_color && ov.bg_color.toLowerCase() !== 'none';
              const isEditing = editingOverlayId === ov.id;
              return (
                <div
                  key={ov.id}
                  onPointerDown={(e) => {
                    if (isEditing) return;
                    e.stopPropagation();
                    if (idx >= 0) {
                      setSelectedOverlayIdx(idx);
                      setInspectorTab('text');
                      setDraggingOverlayIdx(idx);
                    }
                  }}
                  onDoubleClick={(e) => {
                    e.stopPropagation();
                    setIsPlaying(false);
                    setEditingOverlayId(ov.id);
                  }}
                  title="Drag up/down to reposition · Double-click to edit text"
                  className={`absolute left-1/2 -translate-x-1/2 -translate-y-1/2 select-none whitespace-pre-line text-center max-w-[90%] leading-tight ${
                    isEditing ? 'cursor-text' : 'cursor-ns-resize hover:ring-1 hover:ring-violet-400/70'
                  }`}
                  style={{
                    top: `${ov.y_pct}%`,
                    fontFamily: fontObj?.css_family || 'sans-serif',
                    fontSize: `${scaledSize}px`,
                    color: ov.color,
                    backgroundColor: hasBg ? `${ov.bg_color}CC` : 'transparent',
                    padding: hasBg ? '5px 10px' : '2px 4px',
                    borderRadius: hasBg ? '6px' : '0px',
                    textShadow: '0 2px 6px rgba(0,0,0,0.75)',
                  }}
                >
                  {isEditing ? (
                    <input
                      autoFocus
                      value={ov.text}
                      onChange={(e) => idx >= 0 && updateOverlay(idx, { text: e.target.value })}
                      onBlur={() => setEditingOverlayId(null)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === 'Escape') setEditingOverlayId(null);
                      }}
                      className="w-full min-w-[140px] bg-transparent text-center outline-none"
                      style={{ color: ov.color, fontFamily: fontObj?.css_family || 'sans-serif' }}
                    />
                  ) : (
                    ov.text
                  )}
                </div>
              );
            })}

            {/* Optional IG Reels / TikTok UI Safe-Zone Guide */}
            {showSafeZone && (
              <div className="pointer-events-none absolute inset-0 z-10">
                <div className="absolute inset-x-0 top-0 h-14 border-b border-dashed border-amber-400/50 bg-amber-500/10 flex items-end justify-center pb-1">
                  <span className="text-[9px] font-semibold uppercase tracking-wider text-amber-300/90">
                    Top UI Safe Zone
                  </span>
                </div>
                <div className="absolute right-0 top-14 bottom-24 w-12 border-l border-dashed border-amber-400/50 bg-amber-500/10 flex flex-col items-center justify-end gap-3 pb-4">
                  <div className="h-6 w-6 rounded-full border border-white/30 bg-white/10" />
                  <div className="h-6 w-6 rounded-full border border-white/30 bg-white/10" />
                  <div className="h-6 w-6 rounded-full border border-white/30 bg-white/10" />
                </div>
                <div className="absolute inset-x-0 bottom-0 h-24 border-t border-dashed border-amber-400/50 bg-amber-500/10 flex items-start justify-center pt-1.5">
                  <span className="text-[9px] font-semibold uppercase tracking-wider text-amber-300/90">
                    IG / TikTok Caption Zone
                  </span>
                </div>
              </div>
            )}

            {/* Active slot badge */}
            {activeRange && (
              <div className="pointer-events-none absolute left-2.5 top-2.5 rounded-full bg-black/60 backdrop-blur-sm px-2 py-0.5 text-[10px] font-medium text-zinc-200">
                Scene {activeRangeIdx + 1} · {formatTimelineTime(activeRange.start)}–
                {formatTimelineTime(activeRange.end)}
              </div>
            )}
          </div>
          </div>

          {/* Playback Transport & 1-Tap Roll Controls */}
          <div className="mt-3.5 flex flex-wrap items-center justify-center gap-2">
            <button
              onClick={() => {
                setPlayhead(0);
                if (audioRef.current) audioRef.current.currentTime = 0;
              }}
              className="rounded-xl border border-white/[0.08] bg-white/[0.04] p-2 text-zinc-300 hover:bg-white/[0.08] hover:text-white transition"
              title="Restart"
            >
              <RotateCcw className="h-3.5 w-3.5" />
            </button>
            <button
              onClick={() => setIsPlaying((p) => !p)}
              className="flex items-center gap-1.5 rounded-xl bg-white px-4 py-1.5 text-xs font-bold text-zinc-950 hover:bg-zinc-200 transition"
              title="Play / Pause (Space)"
            >
              {isPlaying ? <Pause className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5 fill-zinc-950" />}
              {isPlaying ? 'Pause' : 'Preview'}
            </button>
            <button
              onClick={() => setMuted((m) => !m)}
              className="rounded-xl border border-white/[0.08] bg-white/[0.04] p-2 text-zinc-300 hover:bg-white/[0.08] hover:text-white transition"
              title={muted ? 'Unmute' : 'Mute'}
            >
              {muted ? <VolumeX className="h-3.5 w-3.5" /> : <Volume2 className="h-3.5 w-3.5" />}
            </button>
            <span className="font-mono text-xs text-zinc-400 px-1">
              {playhead.toFixed(1)}s / {totalDuration.toFixed(1)}s
            </span>
            <button
              onClick={handleShuffleClips}
              className="flex items-center gap-1.5 rounded-xl border border-white/[0.08] bg-white/[0.04] px-3 py-1.5 text-xs font-medium text-zinc-200 hover:bg-white/[0.1] transition"
              title="Re-roll scenes from your Camera Roll"
            >
              <Shuffle className="h-3.5 w-3.5 text-violet-400" />
              Shuffle
            </button>
            {hasOriginalSlots && (
              <button
                onClick={handleRestoreOriginal}
                className="flex items-center gap-1.5 rounded-xl border border-cyan-500/30 bg-cyan-500/10 px-3 py-1.5 text-xs font-medium text-cyan-200 hover:bg-cyan-500/20 transition"
                title="Restore all source scenes"
              >
                <RotateCcw className="h-3.5 w-3.5" />
                Restore original
              </button>
            )}
            <button
              onClick={handleBeatSync}
              className="flex items-center gap-1.5 rounded-xl border border-white/[0.08] bg-white/[0.04] px-3 py-1.5 text-xs font-medium text-zinc-200 hover:bg-white/[0.1] transition"
              title="Snap all scene cuts to the song's BPM"
            >
              <Zap className="h-3.5 w-3.5 text-amber-400" />
              Beat Sync
            </button>
            <button
              onClick={handleFlashMontage}
              className="flex items-center gap-1.5 rounded-xl border border-violet-500/35 bg-violet-600/15 px-3 py-1.5 text-xs font-semibold text-violet-200 hover:bg-violet-600/30 transition"
              title="Turn your photos into a rapid 0.15s Vision-Board Flash Montage"
            >
              <Sparkles className="h-3.5 w-3.5 text-violet-300" />
              Flash 0.15s
            </button>
            <button
              onClick={handleApplyBrand}
              className="flex items-center gap-1.5 rounded-xl border border-white/[0.08] bg-white/[0.04] px-3 py-1.5 text-xs font-medium text-zinc-200 hover:bg-white/[0.1] transition"
              title="Apply your saved Brand Kit font & colors"
            >
              <Palette className="h-3.5 w-3.5 text-fuchsia-400" />
              My Brand
            </button>
            <button
              onClick={() => setShowSafeZone((s) => !s)}
              className={`flex items-center gap-1.5 rounded-xl border px-3 py-1.5 text-xs font-medium transition ${
                showSafeZone
                  ? 'border-amber-400/50 bg-amber-500/15 text-amber-200'
                  : 'border-white/[0.08] bg-white/[0.04] text-zinc-300 hover:bg-white/[0.1]'
              }`}
              title="Preview Instagram Reels & TikTok UI safe zones"
            >
              <Smartphone className="h-3.5 w-3.5" />
              Safe Zone
            </button>
          </div>
        </div>

        {/* Right Inspector Panel */}
        <div className="flex w-[400px] shrink-0 flex-col border-l border-zinc-800 bg-[#101017]">
          <div className="grid grid-cols-4 border-b border-zinc-800 p-1.5 gap-1">
            {[
              { id: 'clip', label: 'Clip', icon: Film },
              { id: 'text', label: 'Text', icon: Type },
              { id: 'audio', label: 'Audio', icon: Music2 },
              { id: 'export', label: 'Export', icon: Download },
            ].map((t) => {
              const Icon = t.icon;
              return (
                <button
                  key={t.id}
                  onClick={() => setInspectorTab(t.id as typeof inspectorTab)}
                  className={`flex items-center justify-center gap-1.5 rounded-lg py-2 text-xs font-semibold transition ${
                    inspectorTab === t.id
                      ? 'bg-violet-600 text-white'
                      : 'text-zinc-400 hover:bg-zinc-900 hover:text-zinc-200'
                  }`}
                >
                  <Icon className="h-3.5 w-3.5" />
                  {t.label}
                </button>
              );
            })}
          </div>

          <div className="flex-1 overflow-y-auto p-4 space-y-4">
            {/* TAB 1: CLIP SWAPPER & DURATION */}
            {inspectorTab === 'clip' && selectedSlot && (
              <>
                <div className="flex items-center justify-between">
                  <div>
                    <div className="text-xs font-bold text-white">
                      Scene {selectedSlotIdx + 1}
                    </div>
                    <div className="text-[11px] text-zinc-500">
                      {selectedRange
                        ? `${formatTimelineTime(selectedRange.start)}–${formatTimelineTime(selectedRange.end)}`
                        : ''}
                      {' · '}Swap clip/photo, adjust duration, trim, or motion
                    </div>
                  </div>
                  <div className="flex items-center gap-1">
                    <button
                      onClick={() => moveSlot(selectedSlotIdx, -1)}
                      disabled={selectedSlotIdx === 0}
                      className="rounded-lg border border-zinc-800 bg-zinc-900 p-1.5 text-zinc-300 disabled:opacity-30"
                      title="Move earlier"
                    >
                      <ArrowLeft className="h-3.5 w-3.5" />
                    </button>
                    <button
                      onClick={() => moveSlot(selectedSlotIdx, 1)}
                      disabled={selectedSlotIdx === slots.length - 1}
                      className="rounded-lg border border-zinc-800 bg-zinc-900 p-1.5 text-zinc-300 disabled:opacity-30"
                      title="Move later"
                    >
                      <ArrowRight className="h-3.5 w-3.5" />
                    </button>
                    <button
                      onClick={() => removeSlot(selectedSlotIdx)}
                      disabled={slots.length <= 1}
                      className="rounded-lg border border-zinc-800 bg-zinc-900 p-1.5 text-rose-400 hover:bg-rose-500/15 disabled:opacity-30"
                      title="Remove slot"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>

                {/* Duration Control */}
                <div className="rounded-xl border border-zinc-800 bg-zinc-900/60 p-3 space-y-2">
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-medium text-zinc-300">Clip Duration</span>
                    <span className="font-mono font-bold text-violet-300">
                      {Number(selectedSlot.duration).toFixed(2)}s
                    </span>
                  </div>
                  <input
                    type="range"
                    min={0.12}
                    max={8}
                    step={0.02}
                    value={selectedSlot.duration}
                    onChange={(e) =>
                      updateSlot(selectedSlotIdx, { duration: parseFloat(e.target.value) })
                    }
                    className="w-full accent-violet-500"
                  />

                  {/* Frame Fit: Full Bleed vs Aesthetic Fit-on-Black */}
                  <div className="pt-2 border-t border-zinc-800 flex items-center justify-between gap-2">
                    <span className="text-[11px] font-medium text-zinc-400">Framing</span>
                    <div className="flex items-center gap-1">
                      {(['cover', 'contain'] as const).map((mode) => {
                        const active = (selectedSlot.fit || 'cover') === mode;
                        return (
                          <button
                            key={mode}
                            onClick={() => updateSlot(selectedSlotIdx, { fit: mode })}
                            className={`rounded-lg px-2.5 py-1 text-[10px] font-semibold transition ${
                              active
                                ? 'bg-violet-600 text-white'
                                : 'bg-zinc-900 text-zinc-400 hover:text-zinc-200'
                            }`}
                          >
                            {mode === 'contain' ? 'Fit (Black BG)' : 'Full Bleed'}
                          </button>
                        );
                      })}
                      <button
                        onClick={() => {
                          const mode = selectedSlot.fit || 'cover';
                          pushHistory();
                          setSlots((prev) => prev.map((s) => ({ ...s, fit: mode })));
                          markDirty();
                          flashStatus(`Applied ${mode === 'contain' ? 'Fit (Black BG)' : 'Full Bleed'} to all scenes`);
                        }}
                        className="rounded-lg bg-white/[0.06] px-2 py-1 text-[10px] font-medium text-zinc-300 hover:bg-white/[0.12]"
                        title="Apply framing to every scene"
                      >
                        All
                      </button>
                    </div>
                  </div>

                  {/* Trim Start for video clips */}
                  {selectedSlot.media_id && mediaMap[selectedSlot.media_id]?.media_type === 'video' && (
                    <div className="pt-2 border-t border-zinc-800 space-y-1">
                      <div className="flex items-center justify-between text-xs">
                        <span className="text-zinc-400">Video Trim Start</span>
                        <span className="font-mono text-cyan-300">
                          {Number(selectedSlot.trim_start || 0).toFixed(1)}s
                        </span>
                      </div>
                      <input
                        type="range"
                        min={0}
                        max={Math.max(0.5, (mediaMap[selectedSlot.media_id]?.duration || 4) - 0.5)}
                        step={0.1}
                        value={selectedSlot.trim_start || 0}
                        onChange={(e) =>
                          updateSlot(selectedSlotIdx, { trim_start: parseFloat(e.target.value) })
                        }
                        className="w-full accent-cyan-500"
                      />
                    </div>
                  )}

                  {/* Motion Preset */}
                  <div className="pt-2 border-t border-zinc-800">
                    <label className="block text-[11px] font-medium text-zinc-400 mb-1.5">
                      Camera Motion
                    </label>
                    <div className="grid grid-cols-5 gap-1">
                      {(['zoom-in', 'zoom-out', 'pan-left', 'pan-right', 'static'] as const).map(
                        (m) => (
                          <button
                            key={m}
                            onClick={() => updateSlot(selectedSlotIdx, { motion: m })}
                            className={`rounded-lg py-1.5 text-[10px] font-semibold capitalize transition ${
                              selectedSlot.motion === m
                                ? 'bg-violet-600 text-white'
                                : 'bg-zinc-900 text-zinc-400 hover:text-zinc-200'
                            }`}
                          >
                            {m.replace('-', ' ')}
                          </button>
                        )
                      )}
                    </div>
                  </div>
                </div>

                {/* Swap Media Picker + Drag & Drop Upload */}
                <div className="space-y-2.5">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-semibold text-zinc-200">
                      Swap Clip / Photo
                    </span>
                    <span className="text-[11px] text-zinc-500">
                      {media.filter((m) => m.kind !== 'template' && !m.is_sample).length} yours
                    </span>
                  </div>

                  <label
                    onDragOver={(e) => {
                      e.preventDefault();
                      setClipDragOver(true);
                    }}
                    onDragLeave={() => setClipDragOver(false)}
                    onDrop={(e) => {
                      e.preventDefault();
                      setClipDragOver(false);
                      handleQuickUpload(e.dataTransfer.files);
                    }}
                    className={`flex cursor-pointer items-center justify-center gap-2 rounded-xl border border-dashed py-3 px-3 text-xs font-medium transition ${
                      clipDragOver
                        ? 'border-violet-400 bg-violet-500/15 text-violet-200'
                        : 'border-white/[0.12] bg-white/[0.02] text-zinc-300 hover:border-violet-500/50 hover:text-white'
                    }`}
                  >
                    {uploadingQuick ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin text-violet-400" />
                    ) : (
                      <Upload className="h-3.5 w-3.5 text-violet-400" />
                    )}
                    {uploadingQuick ? 'Uploading...' : 'Drop or upload photos & videos'}
                    <input
                      type="file"
                      multiple
                      accept="image/*,video/*"
                      className="hidden"
                      onChange={(e) => {
                        handleQuickUpload(e.target.files);
                        e.target.value = '';
                      }}
                    />
                  </label>

                  {/* Instant Camera Roll Search */}
                  <div className="relative">
                    <Search className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-zinc-500" />
                    <input
                      type="text"
                      value={mediaQuery}
                      onChange={(e) => setMediaQuery(e.target.value)}
                      placeholder="Search by meaning (e.g. studying, beach, coffee)..."
                      className="w-full rounded-xl border border-white/[0.08] bg-white/[0.03] pl-8 pr-3 py-2 text-xs text-white placeholder-zinc-500 focus:border-violet-500 focus:outline-none"
                    />
                  </div>

                  {searchBestMatches.length > 0 && (
                    <div className="space-y-2">
                      <div className="text-[10px] font-semibold uppercase tracking-wide text-violet-300">
                        Best matches for this scene
                      </div>
                      <div className="grid grid-cols-3 gap-2">
                        {searchBestMatches.map(renderSwapMediaItem)}
                      </div>
                    </div>
                  )}

                  <div className="grid grid-cols-3 gap-2">
                    {originalMedia && (
                      <button
                        key={`original-${originalMedia.id}`}
                        onClick={() =>
                          updateSlot(selectedSlotIdx, {
                            media_id: originalMedia.id,
                            trim_start:
                              selectedSlot.original_trim_start ??
                              selectedSlot.source_start ??
                              0,
                            fit: 'cover',
                            motion: 'static',
                          })
                        }
                        className={`group relative overflow-hidden rounded-xl border text-left transition ${
                          selectedSlot.media_id === originalMedia.id
                            ? 'border-cyan-500 ring-2 ring-cyan-500/40'
                            : 'border-zinc-800 hover:border-cyan-500/60'
                        }`}
                        title="Restore this scene from the original video"
                      >
                        <img
                          src={originalMedia.thumb_url}
                          alt="Original video"
                          className="h-24 w-full object-cover"
                        />
                        {selectedSlot.media_id === originalMedia.id && (
                          <div className="absolute right-1.5 top-1.5 flex h-5 w-5 items-center justify-center rounded-full bg-cyan-600 text-white">
                            <Check className="h-3 w-3" />
                          </div>
                        )}
                        <div className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/90 to-transparent px-1.5 py-1">
                          <div className="truncate text-[10px] font-medium text-cyan-100">
                            Original
                          </div>
                        </div>
                      </button>
                    )}
                    {restSwapMedia.map(renderSwapMediaItem)}
                  </div>
                </div>
              </>
            )}

            {/* TAB 2: TEXT & EXACT FONTS */}
            {inspectorTab === 'text' && (
              <>
                <div className="flex items-center justify-between">
                  <span className="text-xs font-bold text-white">
                    Text Overlays ({overlays.length})
                  </span>
                  <button
                    onClick={addOverlay}
                    className="flex items-center gap-1 rounded-lg bg-violet-600 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-violet-500"
                  >
                    <Plus className="h-3 w-3" />
                    Add Text
                  </button>
                </div>

                {/* Overlay pills */}
                <div className="flex flex-wrap gap-1.5">
                  {overlays.map((ov, idx) => (
                    <button
                      key={ov.id}
                      onClick={() => {
                        setSelectedOverlayIdx(idx);
                        setPlayhead(ov.start + 0.05);
                      }}
                      className={`max-w-[160px] truncate rounded-lg px-2.5 py-1.5 text-[11px] font-medium border transition ${
                        selectedOverlayIdx === idx
                          ? 'border-violet-500 bg-violet-600/25 text-white'
                          : 'border-zinc-800 bg-zinc-900 text-zinc-400 hover:text-zinc-200'
                      }`}
                    >
                      {idx + 1}. {ov.text || 'Empty'}
                    </button>
                  ))}
                </div>

                {selectedOverlay ? (
                  <div className="space-y-3 rounded-xl border border-zinc-800 bg-zinc-900/60 p-3.5">
                    <div>
                      <label className="block text-[11px] font-medium text-zinc-400 mb-1">
                        Caption Text
                      </label>
                      <textarea
                        rows={2}
                        value={selectedOverlay.text}
                        onChange={(e) =>
                          updateOverlay(selectedOverlayIdx, { text: e.target.value })
                        }
                        className="w-full rounded-xl border border-zinc-800 bg-zinc-950 px-3 py-2 text-xs text-white focus:border-violet-500 focus:outline-none"
                      />
                    </div>

                    <div className="grid grid-cols-2 gap-2.5">
                      <div>
                        <label className="block text-[11px] font-medium text-zinc-400 mb-1">
                          Font Family
                        </label>
                        <select
                          value={selectedOverlay.font_id}
                          onChange={(e) =>
                            updateOverlay(selectedOverlayIdx, { font_id: e.target.value })
                          }
                          className="w-full rounded-lg border border-zinc-800 bg-zinc-950 px-2.5 py-1.5 text-xs text-white"
                        >
                          {config.fonts.map((f) => (
                            <option key={f.id} value={f.id}>
                              {f.label}
                            </option>
                          ))}
                        </select>
                      </div>
                      <div>
                        <label className="block text-[11px] font-medium text-zinc-400 mb-1">
                          Size ({selectedOverlay.font_size}px)
                        </label>
                        <input
                          type="range"
                          min={24}
                          max={76}
                          value={selectedOverlay.font_size}
                          onChange={(e) =>
                            updateOverlay(selectedOverlayIdx, {
                              font_size: Number(e.target.value),
                            })
                          }
                          className="w-full accent-violet-500 mt-2"
                        />
                      </div>
                    </div>

                    <div className="grid grid-cols-2 gap-2.5">
                      <div>
                        <label className="block text-[11px] font-medium text-zinc-400 mb-1">
                          Start (s)
                        </label>
                        <input
                          type="number"
                          step={0.1}
                          min={0}
                          max={totalDuration}
                          value={selectedOverlay.start}
                          onChange={(e) =>
                            updateOverlay(selectedOverlayIdx, {
                              start: Math.max(0, parseFloat(e.target.value) || 0),
                            })
                          }
                          className="w-full rounded-lg border border-zinc-800 bg-zinc-950 px-2.5 py-1.5 text-xs text-white"
                        />
                      </div>
                      <div>
                        <label className="block text-[11px] font-medium text-zinc-400 mb-1">
                          End (s)
                        </label>
                        <input
                          type="number"
                          step={0.1}
                          min={0.1}
                          max={totalDuration + 5}
                          value={selectedOverlay.end}
                          onChange={(e) =>
                            updateOverlay(selectedOverlayIdx, {
                              end: Math.max(0.2, parseFloat(e.target.value) || 1),
                            })
                          }
                          className="w-full rounded-lg border border-zinc-800 bg-zinc-950 px-2.5 py-1.5 text-xs text-white"
                        />
                      </div>
                    </div>

                    <div>
                      <div className="flex justify-between text-[11px] text-zinc-400 mb-1">
                        <span>Vertical Position</span>
                        <span>{selectedOverlay.y_pct}%</span>
                      </div>
                      <input
                        type="range"
                        min={15}
                        max={85}
                        value={selectedOverlay.y_pct}
                        onChange={(e) =>
                          updateOverlay(selectedOverlayIdx, { y_pct: Number(e.target.value) })
                        }
                        className="w-full accent-violet-500"
                      />
                    </div>

                    <div>
                      <label className="block text-[11px] font-medium text-zinc-400 mb-1.5">
                        Text Color
                      </label>
                      <div className="flex items-center gap-2">
                        {COLOR_SWATCHES.map((c) => (
                          <button
                            key={c}
                            onClick={() => updateOverlay(selectedOverlayIdx, { color: c })}
                            className={`h-6 w-6 rounded-full border-2 ${
                              selectedOverlay.color === c ? 'border-violet-400 scale-110' : 'border-zinc-700'
                            }`}
                            style={{ backgroundColor: c }}
                          />
                        ))}
                      </div>
                    </div>

                    <div>
                      <label className="block text-[11px] font-medium text-zinc-400 mb-1.5">
                        Background Pill
                      </label>
                      <div className="flex items-center gap-2">
                        {BG_SWATCHES.map((c) => (
                          <button
                            key={c}
                            onClick={() => updateOverlay(selectedOverlayIdx, { bg_color: c })}
                            className={`h-6 w-6 rounded-full border-2 text-[9px] flex items-center justify-center ${
                              selectedOverlay.bg_color === c ? 'border-violet-400 scale-110' : 'border-zinc-700'
                            }`}
                            style={{ backgroundColor: c === 'none' ? 'transparent' : c }}
                            title={c === 'none' ? 'No background' : c}
                          >
                            {c === 'none' ? '×' : ''}
                          </button>
                        ))}
                      </div>
                    </div>

                    <button
                      onClick={() => removeOverlay(selectedOverlayIdx)}
                      className="flex w-full items-center justify-center gap-1.5 rounded-lg border border-rose-500/30 bg-rose-500/10 py-1.5 text-xs font-medium text-rose-300 hover:bg-rose-500/20"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                      Remove This Text
                    </button>
                  </div>
                ) : (
                  <div className="text-xs text-zinc-500">Click "Add Text" to add captions.</div>
                )}
              </>
            )}

            {/* TAB 3: AUDIO & COLOR LOOK */}
            {inspectorTab === 'audio' && (
              <div className="space-y-4">
                <div className="space-y-2">
                  <label className="text-xs font-bold text-white flex items-center gap-1.5">
                    <Music2 className="h-3.5 w-3.5 text-violet-400" />
                    Soundtrack / Song
                  </label>
                  <div className="space-y-1.5">
                    {audioTracks.map((tr) => {
                      const active = tr.id === audioId;
                      return (
                        <button
                          key={tr.id}
                          onClick={() => {
                            setAudioId(tr.id);
                            markDirty();
                          }}
                          className={`flex w-full items-center justify-between rounded-xl border px-3 py-2.5 text-left transition ${
                            active
                              ? 'border-violet-500 bg-violet-600/20 text-white'
                              : 'border-zinc-800 bg-zinc-900/60 text-zinc-300 hover:border-zinc-700'
                          }`}
                        >
                          <div>
                            <div className="text-xs font-semibold">{tr.title}</div>
                            <div className="text-[11px] text-zinc-400">
                              {tr.artist} • {tr.bpm} BPM
                            </div>
                          </div>
                          {active && <Check className="h-4 w-4 text-violet-400" />}
                        </button>
                      );
                    })}
                  </div>
                </div>

                <div className="rounded-xl border border-zinc-800 bg-zinc-900/60 p-3 space-y-2">
                  <div className="flex justify-between text-xs">
                    <span className="text-zinc-300">Music Volume</span>
                    <span className="font-mono text-violet-300">{Math.round(audioVolume * 100)}%</span>
                  </div>
                  <input
                    type="range"
                    min={0}
                    max={1.2}
                    step={0.05}
                    value={audioVolume}
                    onChange={(e) => {
                      setAudioVolume(parseFloat(e.target.value));
                      markDirty();
                    }}
                    className="w-full accent-violet-500"
                  />
                </div>

                <div className="space-y-2">
                  <label className="text-xs font-bold text-white flex items-center gap-1.5">
                    <Sliders className="h-3.5 w-3.5 text-cyan-400" />
                    Color Grade Preset
                  </label>
                  <div className="grid grid-cols-2 gap-2">
                    {config.filters.map((f) => (
                      <button
                        key={f.id}
                        onClick={() => {
                          setFilterPreset(f.id);
                          markDirty();
                        }}
                        className={`rounded-xl border px-3 py-2 text-xs font-semibold transition ${
                          filterPreset === f.id
                            ? 'border-violet-500 bg-violet-600/20 text-white'
                            : 'border-zinc-800 bg-zinc-900/60 text-zinc-400 hover:text-zinc-200'
                        }`}
                      >
                        {f.label}
                      </button>
                    ))}
                  </div>
                </div>
              </div>
            )}

            {/* TAB 4: RENDER & EXPORT MP4 */}
            {inspectorTab === 'export' && (
              <div className="space-y-4">
                <div className="rounded-xl border border-zinc-800 bg-zinc-900/60 p-4 space-y-2">
                  <div className="text-xs font-bold text-white">9:16 Vertical HD Render (FFmpeg)</div>
                  <p className="text-[11px] text-zinc-400 leading-relaxed">
                    Burns in your exact chosen clips, durations, motion effects, TTF fonts, color grade, and soundtrack into a real H.264/AAC `.mp4` file ready for Instagram Reels or TikTok.
                  </p>
                  <button
                    onClick={handleRenderMp4}
                    disabled={rendering}
                    className="mt-2 flex w-full items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-violet-600 to-fuchsia-600 py-2.5 text-xs font-bold text-white hover:opacity-95 disabled:opacity-50"
                  >
                    {rendering ? (
                      <Loader2 className="h-4 w-4 animate-spin" />
                    ) : (
                      <Sparkles className="h-4 w-4" />
                    )}
                    {rendering ? 'Rendering MP4...' : exportUrl ? 'Re-Render Latest Edits' : 'Render Final MP4'}
                  </button>
                </div>

                {exportUrl && (
                  <div className="space-y-3 rounded-xl border border-emerald-500/30 bg-emerald-500/5 p-4">
                    <div className="flex items-center justify-between text-xs">
                      <span className="font-bold text-emerald-300">Rendered MP4 Ready</span>
                      {exportSize > 0 && (
                        <span className="font-mono text-[11px] text-zinc-400">
                          {(exportSize / (1024 * 1024)).toFixed(2)} MB
                        </span>
                      )}
                    </div>
                    <video
                      key={exportUrl}
                      src={exportUrl}
                      controls
                      className="mx-auto h-64 rounded-xl border border-zinc-800 bg-black"
                    />
                    <div className="grid grid-cols-2 gap-2">
                      <a
                        href={exportUrl}
                        download={`${title.replace(/[^a-z0-9]+/gi, '_').toLowerCase()}.mp4`}
                        className="flex items-center justify-center gap-1.5 rounded-xl bg-white py-2 text-xs font-bold text-zinc-950 hover:bg-zinc-200 transition"
                      >
                        <Download className="h-3.5 w-3.5" />
                        Download MP4
                      </a>
                      <button
                        onClick={handlePublish}
                        disabled={publishing}
                        className="flex items-center justify-center gap-1.5 rounded-xl border border-violet-500/40 bg-violet-600/20 py-2 text-xs font-bold text-violet-200 hover:bg-violet-600 hover:text-white transition"
                      >
                        {publishing ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <Send className="h-3.5 w-3.5" />
                        )}
                        Publish to Feed
                      </button>
                    </div>
                    {verify && (
                      <div className="space-y-1 text-[10px] text-zinc-400">
                        <div>
                          {verify.width}×{verify.height} · {verify.fps} fps · video{' '}
                          {verify.video_duration.toFixed(2)}s · audio{' '}
                          {verify.audio_duration.toFixed(2)}s
                        </div>
                        {verify.strip_url && (
                          <a
                            href={verify.strip_url}
                            target="_blank"
                            rel="noreferrer"
                            className="inline-block font-semibold text-amber-300 hover:text-amber-200"
                          >
                            Frame check
                          </a>
                        )}
                      </div>
                    )}
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Bottom Interactive Timeline */}
      <div className="border-t border-white/[0.07] bg-[#0b0b11] px-5 py-3 space-y-2">
        {/* Scrubber */}
        <div className="flex items-center gap-3">
          <span className="text-[11px] font-semibold uppercase tracking-wider text-zinc-500 w-16">
            Timeline
          </span>
          <input
            type="range"
            min={0}
            max={Math.max(0.1, totalDuration)}
            step={0.05}
            value={playhead}
            onPointerDown={() => {
              isScrubbingRef.current = true;
            }}
            onPointerUp={() => {
              isScrubbingRef.current = false;
            }}
            onPointerCancel={() => {
              isScrubbingRef.current = false;
            }}
            onChange={(e) => {
              setPlayhead(parseFloat(e.target.value));
            }}
            className="flex-1 accent-violet-500"
          />
          <button
            onClick={addSlot}
            className="flex items-center gap-1 rounded-lg border border-white/[0.1] bg-white/[0.04] px-2.5 py-1 text-[11px] font-semibold text-zinc-200 hover:border-violet-500 transition"
          >
            <Plus className="h-3 w-3" />
            Add Scene
          </button>
        </div>

        {/* Clips Track (drag to reorder + live playhead needle) */}
        <div className="flex items-center gap-3">
          <span className="text-[10px] font-semibold uppercase text-zinc-500 w-16">Scenes</span>
          <div className="relative flex flex-1 gap-1.5 overflow-x-auto pb-0.5">
            {totalDuration > 0 && (
              <div
                className="pointer-events-none absolute top-0 bottom-0 z-20 w-0.5 bg-white shadow-[0_0_8px_rgba(255,255,255,0.9)]"
                style={{ left: `${Math.min(100, (playhead / totalDuration) * 100)}%` }}
              />
            )}
            {slotRanges.map((r, idx) => {
              const m = r.slot.media_id ? mediaMap[r.slot.media_id] : null;
              const isSelected = selectedSlotIdx === idx;
              const isDropTarget = dropTargetIdx === idx && draggedSlotIdx !== idx;
              return (
                <button
                  key={r.slot.id}
                  draggable
                  onDragStart={() => setDraggedSlotIdx(idx)}
                  onDragOver={(e) => {
                    e.preventDefault();
                    setDropTargetIdx(idx);
                  }}
                  onDragLeave={() => setDropTargetIdx(null)}
                  onDrop={(e) => {
                    e.preventDefault();
                    if (draggedSlotIdx !== null) reorderSlot(draggedSlotIdx, idx);
                    setDraggedSlotIdx(null);
                    setDropTargetIdx(null);
                  }}
                  onDragEnd={() => {
                    setDraggedSlotIdx(null);
                    setDropTargetIdx(null);
                  }}
                  onClick={() => {
                    setSelectedSlotIdx(idx);
                    setInspectorTab('clip');
                    setPlayhead(r.start + 0.02);
                  }}
                  style={{ flexGrow: Math.max(1, r.duration) }}
                  className={`relative flex h-13 min-w-[96px] items-center gap-2 overflow-hidden rounded-xl border px-2 text-left transition cursor-grab active:cursor-grabbing ${
                    isDropTarget
                      ? 'border-fuchsia-400 bg-fuchsia-500/20 scale-[1.02]'
                      : isSelected
                      ? 'border-violet-500 bg-violet-600/20 ring-1 ring-violet-500/40'
                      : 'border-white/[0.07] bg-[#13131b] hover:border-white/20'
                  }`}
                >
                  <GripVertical className="h-3.5 w-3.5 shrink-0 text-zinc-600" />
                  {m && (
                    <img
                      src={m.thumb_url}
                      alt={m.title}
                      className="h-9 w-6 shrink-0 rounded-md object-cover border border-white/15"
                    />
                  )}
                  <div className="min-w-0">
                    <div className="truncate text-[11px] font-semibold text-white">
                      Scene {idx + 1}
                      {r.slot.match_label && (
                        <span className="ml-1 text-[9px] font-medium text-violet-300">
                          · {r.slot.match_label}
                        </span>
                      )}
                    </div>
                    <div className="text-[10px] font-mono text-zinc-400">
                      {formatTimelineTime(r.start)}–{formatTimelineTime(r.end)}
                    </div>
                  </div>
                </button>
              );
            })}
          </div>
        </div>

        {/* Text Overlays Track */}
        <div className="flex items-center gap-3">
          <span className="text-[10px] font-semibold uppercase text-zinc-500 w-16">Text</span>
          <div className="relative h-7 flex-1 rounded-lg bg-[#13131b] border border-white/[0.07] overflow-hidden">
            {totalDuration > 0 && (
              <div
                className="pointer-events-none absolute top-0 bottom-0 z-20 w-0.5 bg-white/80"
                style={{ left: `${Math.min(100, (playhead / totalDuration) * 100)}%` }}
              />
            )}
            {overlays.map((ov, idx) => {
              const leftPct = totalDuration > 0 ? (ov.start / totalDuration) * 100 : 0;
              const widthPct =
                totalDuration > 0
                  ? Math.max(6, ((ov.end - ov.start) / totalDuration) * 100)
                  : 20;
              return (
                <button
                  key={ov.id}
                  onClick={() => {
                    setSelectedOverlayIdx(idx);
                    setInspectorTab('text');
                    setPlayhead(ov.start + 0.05);
                  }}
                  style={{ left: `${leftPct}%`, width: `${Math.min(100 - leftPct, widthPct)}%` }}
                  className={`absolute top-1 bottom-1 truncate rounded-md px-2 text-[10px] font-semibold transition ${
                    selectedOverlayIdx === idx && inspectorTab === 'text'
                      ? 'bg-fuchsia-500 text-white'
                      : 'bg-violet-600/50 text-violet-100 hover:bg-violet-600/80'
                  }`}
                >
                  {ov.text}
                </button>
              );
            })}
          </div>
        </div>

        {/* Soundtrack Track */}
        <div className="flex items-center gap-3">
          <span className="text-[10px] font-semibold uppercase text-zinc-500 w-16">Audio</span>
          <button
            type="button"
            onClick={() => setInspectorTab('audio')}
            className="relative flex h-6 flex-1 items-center justify-between overflow-hidden rounded-lg border border-emerald-500/20 bg-emerald-500/[0.07] px-2.5 text-left hover:border-emerald-400/40 transition"
          >
            <span className="flex items-center gap-1.5 text-[10px] font-semibold text-emerald-300 truncate">
              <Music2 className="h-3 w-3 shrink-0" />
              {audioTrack ? `${audioTrack.title} · ${audioTrack.bpm} BPM` : 'Select soundtrack'}
            </span>
            <span className="text-[10px] font-mono text-emerald-400/80">
              {Math.round(audioVolume * 100)}%
            </span>
          </button>
        </div>
      </div>
    </div>
  );
};
