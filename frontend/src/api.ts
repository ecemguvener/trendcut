import type {
  AppConfig,
  AudioTrack,
  BrandKit,
  Creator,
  CreatorPullStatus,
  FeedVideo,
  InstagramStatus,
  MediaAsset,
  MediaSearchResult,
  RenderVerify,
  TextOverlay,
  TimelineSlot,
  TrendModelState,
  VideoProject,
} from './types';

async function jsonFetch<T>(url: string, options?: RequestInit): Promise<T> {
  const res = await fetch(url, options);
  if (!res.ok) {
    let msg = `Request failed (${res.status})`;
    try {
      const err = await res.json();
      if (err?.detail) msg = String(err.detail);
    } catch {
      // ignore
    }
    throw new Error(msg);
  }
  return res.json();
}

export const api = {
  getConfig: () => jsonFetch<AppConfig>('/api/config'),

  getFeed: (niche = 'All', sort = 'suggested', creator?: string) =>
    jsonFetch<{ items: FeedVideo[] }>(
      `/api/feed?niche=${encodeURIComponent(niche)}&sort=${encodeURIComponent(sort)}${
        creator ? `&creator=${encodeURIComponent(creator)}` : ''
      }`
    ),

  getCreators: () => jsonFetch<{ creators: Creator[] }>('/api/creators'),

  getCreator: (handle: string) =>
    jsonFetch<{ creator: Creator; items: FeedVideo[] }>(
      `/api/creators/${encodeURIComponent(handle.replace(/^@/, ''))}`
    ),

  importCreators: (text: string, per_creator = 2) =>
    jsonFetch<{
      added: number;
      total: number;
      creators: Creator[];
      pull_started: boolean;
    }>('/api/creators/import', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text, per_creator }),
    }),

  pullCreators: (payload: { handle?: string; per_creator?: number } = {}) =>
    jsonFetch<CreatorPullStatus>('/api/creators/pull', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    }),

  getCreatorPullStatus: () => jsonFetch<CreatorPullStatus>('/api/creators/pull/status'),

  deleteCreator: (handle: string) =>
    jsonFetch<{ deleted: string }>(`/api/creators/${encodeURIComponent(handle)}`, {
      method: 'DELETE',
    }),

  interactFeed: (videoId: string, action: 'like' | 'save' | 'share' | 'view') =>
    jsonFetch<{ item: FeedVideo; trend_model: TrendModelState }>(
      `/api/feed/${encodeURIComponent(videoId)}/interact`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action }),
      }
    ),

  removeFeed: (videoId: string) =>
    jsonFetch<{ deleted: string }>(`/api/feed/${encodeURIComponent(videoId)}`, {
      method: 'DELETE',
    }),

  importTemplate: (formData: FormData) =>
    jsonFetch<{ item: FeedVideo; trend_model: TrendModelState }>('/api/feed/import', {
      method: 'POST',
      body: formData,
    }),

  discoverTrending: (payload: { niche?: string; creator_handle?: string; limit?: number }) =>
    jsonFetch<{ items: FeedVideo[]; imported_count: number; trend_model: TrendModelState }>(
      '/api/feed/discover',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      }
    ),

  getTrendModel: () => jsonFetch<TrendModelState>('/api/trend-model'),

  retrainTrendModel: () =>
    jsonFetch<TrendModelState>('/api/trend-model/train', { method: 'POST' }),

  getMedia: () => jsonFetch<{ items: MediaAsset[] }>('/api/media'),

  searchMedia: (query: string, limit = 40) =>
    jsonFetch<MediaSearchResult>(
      `/api/media/search?q=${encodeURIComponent(query)}&limit=${limit}`
    ),

  getSlotMatches: (projectId: string, slotIdx: number, limit = 12) =>
    jsonFetch<MediaSearchResult>(
      `/api/projects/${encodeURIComponent(projectId)}/slots/${slotIdx}/matches?limit=${limit}`
    ),

  uploadMedia: (files: FileList | File[], tags = '') => {
    const fd = new FormData();
    Array.from(files).forEach((f) => fd.append('files', f));
    fd.append('tags', tags);
    return jsonFetch<{ items: MediaAsset[] }>('/api/media/upload', {
      method: 'POST',
      body: fd,
    });
  },

  deleteMedia: (mediaId: string) =>
    jsonFetch<{ deleted: string }>(`/api/media/${encodeURIComponent(mediaId)}`, {
      method: 'DELETE',
    }),

  getAudio: () => jsonFetch<{ items: AudioTrack[] }>('/api/audio'),

  uploadAudio: (file: File, title: string, artist: string, bpm: number) => {
    const fd = new FormData();
    fd.append('file', file);
    fd.append('title', title);
    fd.append('artist', artist);
    fd.append('bpm', String(bpm));
    return jsonFetch<{ item: AudioTrack }>('/api/audio/upload', {
      method: 'POST',
      body: fd,
    });
  },

  getProjects: () => jsonFetch<{ items: VideoProject[] }>('/api/projects'),

  autoCreateProject: (payload: {
    template_video_id: string;
    title?: string;
    topic?: string;
    selected_media_ids?: string[];
    mode?: 'original' | 'my_media';
    prefer_user_media?: boolean;
    apply_brand_kit?: boolean;
  }) =>
    jsonFetch<{
      project: VideoProject;
      rapid_cut?: {
        used: number;
        slots: number;
        merged: boolean;
        dropped_low_quality: number;
        beat_drop: number | null;
      };
      matching?: {
        engine: 'clip' | 'fallback';
        avg_score: number;
      };
    }>('/api/projects/auto-create', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    }),

  updateProject: (
    projectId: string,
    payload: {
      title: string;
      audio_id: string;
      audio_volume: number;
      filter_preset: string;
      slots: TimelineSlot[];
      text_overlays: TextOverlay[];
    }
  ) =>
    jsonFetch<{ project: VideoProject }>(`/api/projects/${encodeURIComponent(projectId)}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    }),

  deleteProject: (projectId: string) =>
    jsonFetch<{ deleted: string }>(`/api/projects/${encodeURIComponent(projectId)}`, {
      method: 'DELETE',
    }),

  renderProject: (projectId: string) =>
    jsonFetch<{
      project: VideoProject;
      export_url: string;
      duration: number;
      size_bytes: number;
      verify: RenderVerify;
    }>(`/api/projects/${encodeURIComponent(projectId)}/render`, {
      method: 'POST',
    }),

  contactSheetUrl: (projectId: string) =>
    `/api/projects/${encodeURIComponent(projectId)}/contact-sheet`,

  publishProject: (projectId: string, niche: string, creator: string) => {
    const fd = new FormData();
    fd.append('niche', niche);
    fd.append('creator', creator);
    return jsonFetch<{ item: FeedVideo; trend_model: TrendModelState }>(
      `/api/projects/${encodeURIComponent(projectId)}/publish`,
      { method: 'POST', body: fd }
    );
  },

  getInstagramStatus: () => jsonFetch<InstagramStatus>('/api/instagram/status'),

  saveInstagramConfig: (payload: { app_id: string; app_secret: string; redirect_uri: string }) =>
    jsonFetch<InstagramStatus>('/api/instagram/config', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    }),

  getInstagramLoginUrl: () => jsonFetch<{ auth_url: string }>('/api/instagram/login'),

  syncInstagramReels: () =>
    jsonFetch<{ synced_count: number; synced_ids: string[]; trend_model: TrendModelState }>(
      '/api/instagram/sync',
      { method: 'POST' }
    ),

  disconnectInstagram: () =>
    jsonFetch<InstagramStatus>('/api/instagram/disconnect', { method: 'POST' }),

  getBrandKit: () => jsonFetch<BrandKit>('/api/brand-kit'),

  saveBrandKit: (payload: BrandKit) =>
    jsonFetch<BrandKit>('/api/brand-kit', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    }),
};
