import React, { useState } from 'react';
import {
  Activity,
  Brain,
  Flame,
  Loader2,
  RefreshCw,
  Sparkles,
  TrendingUp,
  Wand2,
} from 'lucide-react';
import type { FeedVideo, TrendModelState, VideoProject } from '../types';
import { api } from '../api';

interface TrendLabViewProps {
  trendModel: TrendModelState | null;
  feed: FeedVideo[];
  onModelUpdated: (model: TrendModelState) => void;
  onProjectCreated: (project: VideoProject) => void;
}

export const TrendLabView: React.FC<TrendLabViewProps> = ({
  trendModel,
  feed,
  onModelUpdated,
  onProjectCreated,
}) => {
  const [training, setTraining] = useState(false);
  const [creatingId, setCreatingId] = useState<string | null>(null);

  const handleRetrain = async () => {
    setTraining(true);
    try {
      const updated = await api.retrainTrendModel();
      onModelUpdated(updated);
    } finally {
      setTraining(false);
    }
  };

  const handleRemix = async (video: FeedVideo) => {
    setCreatingId(video.id);
    try {
      const res = await api.autoCreateProject({
        template_video_id: video.id,
        prefer_user_media: true,
      });
      onProjectCreated(res.project);
    } finally {
      setCreatingId(null);
    }
  };

  const sortedFeed = [...feed].sort((a, b) => b.trend_score - a.trend_score);

  return (
    <div className="flex h-full flex-col overflow-hidden bg-[#08080c]">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/[0.06] px-6 py-4">
        <div>
          <div className="flex items-center gap-2">
            <Brain className="h-4 w-4 text-violet-400" />
            <h1 className="text-base font-bold text-white">Trend AI</h1>
          </div>
          <p className="text-xs text-zinc-400">
            Learns from your feed engagement, pacing, hooks, and audio to rank winning templates.
          </p>
        </div>

        <button
          onClick={handleRetrain}
          disabled={training}
          className="flex items-center gap-2 rounded-xl bg-white/[0.08] px-3.5 py-2 text-xs font-medium text-white hover:bg-white/[0.14] disabled:opacity-50 transition"
        >
          {training ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />}
          {training ? 'Training...' : 'Retrain'}
        </button>
      </div>

      <div className="flex-1 overflow-y-auto p-6 space-y-6">
        {/* Top Metrics */}
        {trendModel && (
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
            <div className="rounded-2xl border border-zinc-800 bg-[#111118] p-4">
              <div className="text-xs text-zinc-400">Model Fit (R²)</div>
              <div className="mt-1 text-2xl font-bold text-emerald-400">
                {(trendModel.r2_score * 100).toFixed(1)}%
              </div>
              <div className="mt-1 text-[11px] text-zinc-500 truncate">{trendModel.model_type}</div>
            </div>

            <div className="rounded-2xl border border-zinc-800 bg-[#111118] p-4">
              <div className="text-xs text-zinc-400">Training Dataset</div>
              <div className="mt-1 text-2xl font-bold text-white">
                {trendModel.sample_count} reels
              </div>
              <div className="mt-1 text-[11px] text-zinc-500">Auto-updates on likes, saves & imports</div>
            </div>

            <div className="rounded-2xl border border-zinc-800 bg-[#111118] p-4">
              <div className="text-xs text-zinc-400">Optimal Opening Hook</div>
              <div className="mt-1 text-2xl font-bold text-violet-300">
                {trendModel.optimal_formula?.hook_duration_sec ?? 1.5}s
              </div>
              <div className="mt-1 text-[11px] text-zinc-500">
                Cut every {trendModel.optimal_formula?.avg_cut_sec ?? 1.7}s
              </div>
            </div>

            <div className="rounded-2xl border border-zinc-800 bg-[#111118] p-4">
              <div className="text-xs text-zinc-400">Winning Tempo & Niche</div>
              <div className="mt-1 text-2xl font-bold text-amber-300">
                {trendModel.optimal_formula?.target_bpm ?? 128} BPM
              </div>
              <div className="mt-1 text-[11px] text-zinc-500 truncate">
                Top: {trendModel.optimal_formula?.top_niche ?? 'Motivation'}
              </div>
            </div>
          </div>
        )}

        {/* Feature Weights + Actionable Insights */}
        {trendModel && (
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
            <div className="lg:col-span-2 rounded-2xl border border-zinc-800 bg-[#111118] p-5 space-y-4">
              <div className="flex items-center justify-between">
                <h2 className="flex items-center gap-2 text-sm font-bold text-white">
                  <Activity className="h-4 w-4 text-cyan-400" />
                  Learned Feature Importance
                </h2>
                <span className="text-[11px] text-zinc-500">Standardized Ridge coefficients</span>
              </div>
              <div className="space-y-3">
                {trendModel.features.map((feat) => (
                  <div key={feat.key} className="space-y-1">
                    <div className="flex items-center justify-between text-xs">
                      <span className="text-zinc-200 font-medium">{feat.label}</span>
                      <span
                        className={`font-mono text-[11px] ${
                          feat.direction === 'positive' ? 'text-emerald-400' : 'text-rose-400'
                        }`}
                      >
                        {feat.weight >= 0 ? '+' : ''}
                        {feat.weight} ({feat.importance_pct}%)
                      </span>
                    </div>
                    <div className="h-2 w-full rounded-full bg-zinc-900 overflow-hidden">
                      <div
                        className={`h-full rounded-full transition-all duration-500 ${
                          feat.direction === 'positive'
                            ? 'bg-gradient-to-r from-violet-500 to-cyan-400'
                            : 'bg-gradient-to-r from-rose-500 to-amber-500'
                        }`}
                        style={{ width: `${Math.max(4, Math.min(100, feat.importance_pct * 2.5))}%` }}
                      />
                    </div>
                  </div>
                ))}
              </div>
            </div>

            <div className="rounded-2xl border border-zinc-800 bg-[#111118] p-5 space-y-3">
              <h2 className="flex items-center gap-2 text-sm font-bold text-white">
                <Sparkles className="h-4 w-4 text-amber-400" />
                Discovered Viral Patterns
              </h2>
              <div className="space-y-2.5">
                {trendModel.insights.map((line, i) => (
                  <div
                    key={i}
                    className="rounded-xl border border-zinc-800/80 bg-zinc-900/60 p-3 text-xs text-zinc-200 leading-relaxed"
                  >
                    {line}
                  </div>
                ))}
              </div>
            </div>
          </div>
        )}

        {/* Trending Templates Leaderboard */}
        <div className="rounded-2xl border border-zinc-800 bg-[#111118] overflow-hidden">
          <div className="flex items-center justify-between border-b border-zinc-800 px-5 py-3.5">
            <h2 className="flex items-center gap-2 text-sm font-bold text-white">
              <TrendingUp className="h-4 w-4 text-violet-400" />
              Ranked Trending Templates
            </h2>
            <span className="text-xs text-zinc-500">Click any template to auto-create with your media</span>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-zinc-900/70 text-[11px] uppercase text-zinc-400">
                <tr>
                  <th className="px-4 py-3">Rank</th>
                  <th className="px-4 py-3">Template</th>
                  <th className="px-4 py-3">Niche</th>
                  <th className="px-4 py-3">Hook / Cuts</th>
                  <th className="px-4 py-3">Watch-Through</th>
                  <th className="px-4 py-3">Trend Score</th>
                  <th className="px-4 py-3 text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-800/70">
                {sortedFeed.map((item, idx) => (
                  <tr key={item.id} className="hover:bg-zinc-900/40 transition">
                    <td className="px-4 py-3 font-mono text-zinc-400">#{idx + 1}</td>
                    <td className="px-4 py-3">
                      <div className="flex items-center gap-3">
                        <img
                          src={item.thumb_url}
                          alt={item.title}
                          className="h-11 w-7 rounded-md object-cover border border-zinc-700"
                        />
                        <div>
                          <div className="font-semibold text-white">{item.title}</div>
                          <div className="text-[11px] text-zinc-500">
                            {item.creator} • {item.source_platform}
                          </div>
                        </div>
                      </div>
                    </td>
                    <td className="px-4 py-3">
                      <span className="rounded-full bg-zinc-800 px-2.5 py-1 text-[11px] text-zinc-300">
                        {item.niche}
                      </span>
                    </td>
                    <td className="px-4 py-3 text-zinc-300">
                      {item.slots[0]?.duration ?? 1.5}s hook • {item.slots.length} clips
                    </td>
                    <td className="px-4 py-3 text-emerald-400 font-semibold">
                      {Math.round(item.completion_rate * 100)}%
                    </td>
                    <td className="px-4 py-3">
                      <span className="inline-flex items-center gap-1 rounded-full bg-amber-500/15 px-2.5 py-1 font-bold text-amber-300">
                        <Flame className="h-3.5 w-3.5 fill-amber-400 text-amber-400" />
                        {item.trend_score}
                      </span>
                    </td>
                    <td className="px-4 py-3 text-right">
                      <button
                        onClick={() => handleRemix(item)}
                        disabled={creatingId === item.id}
                        className="inline-flex items-center gap-1.5 rounded-xl bg-violet-600/20 border border-violet-500/40 px-3 py-1.5 text-xs font-semibold text-violet-200 hover:bg-violet-600 hover:text-white transition"
                      >
                        {creatingId === item.id ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <Wand2 className="h-3.5 w-3.5" />
                        )}
                        Auto-Create
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    </div>
  );
};
