import type {
  AppConfig,
  AudioTrack,
  BrandKit,
  FeedVideo,
  InstagramStatus,
  MediaAsset,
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

  getFeed: (niche = 'All', sort = 'trending') =>
    jsonFetch<{ items: FeedVideo[] }>(
      `/api/feed?niche=${encodeURIComponent(niche)}&sort=${encodeURIComponent(sort)}`
    ),

  interactFeed: (videoId: string, action: 'like' | 'save' | 'share' | 'view') =>
    jsonFetch<{ item: FeedVideo; trend_model: TrendModelState }>(
      `/api/feed/${encodeURIComponent(videoId)}/interact`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action }),
      }
    ),

  importTemplate: (formData: FormData) =>
    jsonFetch<{ item: FeedVideo; trend_model: TrendModelState }>('/api/feed/import', {
      method: 'POST',
      body: formData,
    }),

  getTrendModel: () => jsonFetch<TrendModelState>('/api/trend-model'),

  retrainTrendModel: () =>
    jsonFetch<TrendModelState>('/api/trend-model/train', { method: 'POST' }),

  getMedia: () => jsonFetch<{ items: MediaAsset[] }>('/api/media'),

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
    prefer_user_media?: boolean;
    apply_brand_kit?: boolean;
  }) =>
    jsonFetch<{ project: VideoProject }>('/api/projects/auto-create', {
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
    }>(`/api/projects/${encodeURIComponent(projectId)}/render`, {
      method: 'POST',
    }),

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
