import React, { useState } from 'react';
import { Check, Loader2, Palette, X } from 'lucide-react';
import type { AppConfig, BrandKit } from '../types';
import { api } from '../api';

interface BrandKitModalProps {
  config: AppConfig;
  brandKit: BrandKit;
  onClose: () => void;
  onSaved: (kit: BrandKit) => void;
}

const TEXT_COLORS = ['#FFFFFF', '#FDE047', '#38BDF8', '#34D399', '#FDBA74', '#F9A8D4', '#A78BFA'];
const BG_COLORS = ['none', '#09090D', '#7C3AED', '#DB2777', '#EA580C', '#0284C7', '#059669'];

export const BrandKitModal: React.FC<BrandKitModalProps> = ({
  config,
  brandKit,
  onClose,
  onSaved,
}) => {
  const [fontId, setFontId] = useState(brandKit.font_id);
  const [textColor, setTextColor] = useState(brandKit.text_color);
  const [bgColor, setBgColor] = useState(brandKit.bg_color);
  const [fontSize, setFontSize] = useState(brandKit.font_size);
  const [applyByDefault, setApplyByDefault] = useState(brandKit.apply_by_default);
  const [saving, setSaving] = useState(false);

  const fontObj = config.fonts.find((f) => f.id === fontId);
  const hasBg = bgColor && bgColor !== 'none';

  const handleSave = async () => {
    setSaving(true);
    try {
      const updated = await api.saveBrandKit({
        font_id: fontId,
        text_color: textColor,
        bg_color: bgColor,
        font_size: fontSize,
        apply_by_default: applyByDefault,
      });
      onSaved(updated);
      onClose();
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 backdrop-blur-sm p-4">
      <div className="w-full max-w-md rounded-3xl border border-white/[0.08] bg-[#101016] shadow-2xl overflow-hidden">
        <div className="flex items-center justify-between border-b border-white/[0.06] px-5 py-4">
          <div className="flex items-center gap-2.5">
            <div className="flex h-8 w-8 items-center justify-center rounded-xl bg-violet-600/20 text-violet-300">
              <Palette className="h-4 w-4" />
            </div>
            <div>
              <h2 className="text-sm font-bold text-white">Your Brand Kit</h2>
              <p className="text-[11px] text-zinc-400">Personal font, colors & sizing for your reels</p>
            </div>
          </div>
          <button
            onClick={onClose}
            className="rounded-lg p-1.5 text-zinc-400 hover:bg-white/[0.06] hover:text-white"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="p-5 space-y-5">
          {/* Live Preview */}
          <div className="flex h-28 items-center justify-center rounded-2xl bg-gradient-to-br from-zinc-900 via-[#141420] to-zinc-950 border border-white/[0.06]">
            <span
              style={{
                fontFamily: fontObj?.css_family || 'sans-serif',
                fontSize: `${Math.max(14, Math.round(fontSize * 0.45))}px`,
                color: textColor,
                backgroundColor: hasBg ? `${bgColor}CC` : 'transparent',
                padding: hasBg ? '6px 14px' : '2px 4px',
                borderRadius: hasBg ? '8px' : '0px',
                textShadow: '0 2px 6px rgba(0,0,0,0.6)',
              }}
            >
              YOUR REEL HOOK TEXT
            </span>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-[11px] font-medium text-zinc-400 mb-1.5">Font</label>
              <select
                value={fontId}
                onChange={(e) => setFontId(e.target.value)}
                className="w-full rounded-xl border border-white/[0.08] bg-white/[0.03] px-3 py-2 text-xs text-white focus:border-violet-500 focus:outline-none"
              >
                {config.fonts.map((f) => (
                  <option key={f.id} value={f.id} className="bg-zinc-900">
                    {f.label}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-[11px] font-medium text-zinc-400 mb-1.5">
                Size ({fontSize}px)
              </label>
              <input
                type="range"
                min={28}
                max={68}
                value={fontSize}
                onChange={(e) => setFontSize(Number(e.target.value))}
                className="w-full accent-violet-500 mt-2.5"
              />
            </div>
          </div>

          <div>
            <label className="block text-[11px] font-medium text-zinc-400 mb-2">Text Color</label>
            <div className="flex items-center gap-2">
              {TEXT_COLORS.map((c) => (
                <button
                  key={c}
                  onClick={() => setTextColor(c)}
                  className={`h-7 w-7 rounded-full border-2 transition ${
                    textColor === c ? 'border-violet-400 scale-110' : 'border-white/15'
                  }`}
                  style={{ backgroundColor: c }}
                />
              ))}
            </div>
          </div>

          <div>
            <label className="block text-[11px] font-medium text-zinc-400 mb-2">Highlight Pill</label>
            <div className="flex items-center gap-2">
              {BG_COLORS.map((c) => (
                <button
                  key={c}
                  onClick={() => setBgColor(c)}
                  className={`h-7 w-7 rounded-full border-2 text-[10px] flex items-center justify-center transition ${
                    bgColor === c ? 'border-violet-400 scale-110' : 'border-white/15'
                  }`}
                  style={{ backgroundColor: c === 'none' ? 'transparent' : c }}
                >
                  {c === 'none' ? '×' : ''}
                </button>
              ))}
            </div>
          </div>

          <label className="flex items-center justify-between rounded-2xl border border-white/[0.06] bg-white/[0.02] px-4 py-3 cursor-pointer">
            <div>
              <div className="text-xs font-medium text-white">Auto-apply on Instant Previews</div>
              <div className="text-[11px] text-zinc-500">
                Use your brand font & colors instead of the template's
              </div>
            </div>
            <input
              type="checkbox"
              checked={applyByDefault}
              onChange={(e) => setApplyByDefault(e.target.checked)}
              className="h-4 w-4 accent-violet-500"
            />
          </label>

          <button
            onClick={handleSave}
            disabled={saving}
            className="flex w-full items-center justify-center gap-2 rounded-2xl bg-gradient-to-r from-violet-600 to-fuchsia-600 py-3 text-xs font-semibold text-white hover:opacity-95 disabled:opacity-50 transition"
          >
            {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : <Check className="h-4 w-4" />}
            Save Brand Kit
          </button>
        </div>
      </div>
    </div>
  );
};
