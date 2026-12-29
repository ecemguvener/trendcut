export interface FontOption {
  id: string;
  label: string;
  css_family: string;
  path: string;
}

export interface FilterOption {
  id: string;
  label: string;
  css: string;
  ffmpeg: string;
}

export interface AppConfig {
  fonts: FontOption[];
  filters: FilterOption[];
  niches: string[];
}

export interface AudioTrack {
  id: string;
  title: string;
  artist: string;
  bpm: number;
  mood: string;
  duration: number;
  url: string;
}

export interface MediaAsset {
  id: string;
  title: string;
  media_type: 'image' | 'video';
  tags: string[];
  duration: number;
  width: number;
  height: number;
  url: string;
  thumb_url: string;
  is_sample: boolean;
  kind: 'user' | 'sample' | 'template';
  created_at: string;
}

export interface MediaSearchItem extends MediaAsset {
  score: number;
}

export interface MediaSearchResult {
  items: MediaSearchItem[];
  engine: 'clip' | 'fallback';
}

export interface TimelineSlot {
  id: string;
  role: string;
  label: string;
  duration: number;
  preferred_type: 'video' | 'image' | 'any';
  motion: 'zoom-in' | 'zoom-out' | 'pan-left' | 'pan-right' | 'static';
  fit?: 'cover' | 'contain';
  media_id?: string;
  trim_start: number;
  source_start?: number;
  beat_drop?: boolean;
  original_media_id?: string;
  original_trim_start?: number;
  match_score?: number;
  match_label?: string;
  blank?: boolean;
}

export interface TextOverlay {
  id: string;
  text: string;
  start: number;
  end: number;
  font_id: string;
  font_size: number;
  color: string;
  bg_color: string;
  y_pct: number;
  stroke_enabled?: boolean;
  stroke_color?: string;
}

export interface FeedVideo {
  id: string;
  creator: string;
  creator_name: string;
  niche: string;
  source_platform: string;
  source_url: string;
  title: string;
  caption: string;
  tags: string[];
  scene_count: number;
  video_url: string;
  thumb_url: string;
  audio_id: string;
  audio?: AudioTrack;
  filter_preset: string;
  font_id: string;
  slots: TimelineSlot[];
  text_overlays: TextOverlay[];
  total_duration: number;
  views: number;
  likes: number;
  shares: number;
  saves: number;
  published_at?: string;
  feed_score?: number;
  completion_rate: number;
  velocity_24h: number;
  trend_score: number;
  user_liked: boolean;
  user_saved: boolean;
  created_at: string;
}

export interface Creator {
  handle: string;
  display_name: string;
  instagram_url: string | null;
  youtube_url: string | null;
  tiktok_url: string | null;
  resolved: number;
  last_pulled_at: string | null;
  video_count: number;
  total_views: number;
  avatar_url: string;
  cover_url: string;
  niche_tags: string[];
}

export interface CreatorPullStatus {
  running: boolean;
  total: number;
  done: number;
  imported: number;
  current_handle: string | null;
  errors: string[];
  started_at: string | null;
  finished_at: string | null;
}

export interface RenderVerify {
  width: number;
  height: number;
  fps: number;
  video_duration: number;
  audio_duration: number;
  frame_count: number;
  video_codec?: string | null;
  pixel_format?: string | null;
  audio_codec?: string | null;
  audio_bitrate?: number;
  audio_channels?: number;
  strip_url?: string;
}

export interface VideoProject {
  id: string;
  title: string;
  source_template_id?: string;
  source_template_title?: string;
  audio_id: string;
  audio_volume: number;
  filter_preset: string;
  slots: TimelineSlot[];
  text_overlays: TextOverlay[];
  total_duration: number;
  export_url?: string | null;
  export_size?: number;
  export_duration?: number;
  verify?: RenderVerify;
  created_at: string;
  updated_at: string;
}

export interface TrendFeature {
  key: string;
  label: string;
  weight: number;
  importance_pct: number;
  direction: 'positive' | 'negative';
}

export interface TrendModelState {
  model_type: string;
  sample_count: number;
  r2_score: number;
  trained_at: string;
  optimal_formula?: {
    hook_duration_sec: number;
    avg_cut_sec: number;
    target_bpm: number;
    top_niche: string;
    top_font: string;
  };
  features: TrendFeature[];
  insights: string[];
}

export interface InstagramAccount {
  ig_user_id: string;
  username: string;
  account_type: string;
  expires_at?: string | null;
  last_synced_at?: string | null;
  synced_count: number;
  connected_at: string;
}

export interface InstagramStatus {
  configured: boolean;
  app_id: string;
  has_secret: boolean;
  redirect_uri: string;
  connected: boolean;
  account: InstagramAccount | null;
}

export interface BrandKit {
  font_id: string;
  text_color: string;
  bg_color: string;
  font_size: number;
  apply_by_default: boolean;
  stroke_enabled: boolean;
  stroke_color: string;
}
