import React, { useEffect, useState } from 'react';
import {
  Camera,
  Check,
  Copy,
  ExternalLink,
  Loader2,
  LogOut,
  RefreshCw,
  Settings2,
  X,
} from 'lucide-react';
import type { InstagramStatus, TrendModelState } from '../types';
import { api } from '../api';

interface InstagramModalProps {
  status: InstagramStatus | null;
  onClose: () => void;
  onStatusChange: (status: InstagramStatus) => void;
  onSynced: (model: TrendModelState, count: number) => void;
}

export const InstagramModal: React.FC<InstagramModalProps> = ({
  status,
  onClose,
  onStatusChange,
  onSynced,
}) => {
  const [appId, setAppId] = useState(status?.app_id || '');
  const [appSecret, setAppSecret] = useState('');
  const [redirectUri, setRedirectUri] = useState(
    status?.redirect_uri || `${window.location.origin}/api/instagram/callback`
  );
  const [showSetup, setShowSetup] = useState(!status?.configured);
  const [copied, setCopied] = useState(false);
  const [busy, setBusy] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (status) {
      setAppId(status.app_id || '');
      if (status.redirect_uri) setRedirectUri(status.redirect_uri);
    }
  }, [status]);

  const copyRedirect = () => {
    navigator.clipboard?.writeText(redirectUri).catch(() => {});
    setCopied(true);
    setTimeout(() => setCopied(false), 1800);
  };

  const handleSaveConfig = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!appId.trim()) {
      setError('Enter your Meta Instagram App ID.');
      return;
    }
    setBusy(true);
    setError(null);
    setMsg(null);
    try {
      const updated = await api.saveInstagramConfig({
        app_id: appId.trim(),
        app_secret: appSecret.trim(),
        redirect_uri: redirectUri.trim(),
      });
      onStatusChange(updated);
      setAppSecret('');
      setShowSetup(false);
      setMsg('Meta App credentials saved. Click "Sign in with Instagram" to connect.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save credentials');
    } finally {
      setBusy(false);
    }
  };

  const handleConnect = async () => {
    setBusy(true);
    setError(null);
    try {
      const { auth_url } = await api.getInstagramLoginUrl();
      window.location.href = auth_url;
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not start Instagram sign-in');
      setShowSetup(true);
      setBusy(false);
    }
  };

  const handleSync = async () => {
    setSyncing(true);
    setError(null);
    setMsg(null);
    try {
      const res = await api.syncInstagramReels();
      const updated = await api.getInstagramStatus();
      onStatusChange(updated);
      onSynced(res.trend_model, res.synced_count);
      setMsg(`Synced ${res.synced_count} real Reel${res.synced_count === 1 ? '' : 's'} & retrained Trend AI!`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Sync failed');
    } finally {
      setSyncing(false);
    }
  };

  const handleDisconnect = async () => {
    setBusy(true);
    try {
      const updated = await api.disconnectInstagram();
      onStatusChange(updated);
      setMsg('Instagram account disconnected.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 backdrop-blur-sm p-4">
      <div className="w-full max-w-lg rounded-2xl border border-zinc-800 bg-[#111118] shadow-2xl overflow-hidden">
        <div className="flex items-center justify-between border-b border-zinc-800 px-5 py-4">
          <div className="flex items-center gap-2.5">
            <div className="flex h-8 w-8 items-center justify-center rounded-xl bg-gradient-to-br from-pink-500 via-rose-500 to-amber-500">
              <Camera className="h-4 w-4 text-white" />
            </div>
            <div>
              <h2 className="text-sm font-bold text-white">Instagram OAuth Connection</h2>
              <p className="text-[11px] text-zinc-400">
                Sync your Business / Creator Reels & real insights into TrendCut
              </p>
            </div>
          </div>
          <button
            onClick={onClose}
            className="rounded-lg p-1 text-zinc-400 hover:bg-zinc-800 hover:text-white"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="p-5 space-y-4">
          {/* Connected State */}
          {status?.connected && status.account ? (
            <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-4 space-y-3">
              <div className="flex items-center justify-between">
                <div>
                  <div className="text-xs font-bold text-emerald-300">
                    Connected as @{status.account.username}
                  </div>
                  <div className="text-[11px] text-zinc-400">
                    {status.account.account_type} • {status.account.synced_count} reels synced
                  </div>
                </div>
                <button
                  onClick={handleDisconnect}
                  disabled={busy}
                  className="flex items-center gap-1 rounded-lg border border-zinc-700 bg-zinc-900 px-2.5 py-1.5 text-[11px] text-zinc-300 hover:text-white"
                >
                  <LogOut className="h-3.5 w-3.5" />
                  Disconnect
                </button>
              </div>

              <button
                onClick={handleSync}
                disabled={syncing}
                className="flex w-full items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-pink-600 via-fuchsia-600 to-violet-600 py-2.5 text-xs font-bold text-white hover:opacity-95 disabled:opacity-50"
              >
                {syncing ? <Loader2 className="h-4 w-4 animate-spin" /> : <RefreshCw className="h-4 w-4" />}
                {syncing ? 'Downloading Reels & Extracting Cuts...' : 'Sync My Instagram Reels Now'}
              </button>
            </div>
          ) : (
            <div className="rounded-xl border border-zinc-800 bg-zinc-900/60 p-4 space-y-3">
              <p className="text-xs text-zinc-300 leading-relaxed">
                Sign in with your Instagram Business or Creator account to pull your real Reels,
                extract their scene cuts & audio, and train the Trend AI model on your real plays,
                saves, and shares.
              </p>
              <button
                onClick={handleConnect}
                disabled={busy || !status?.configured}
                className="flex w-full items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-pink-600 via-rose-500 to-amber-500 py-2.5 text-xs font-bold text-white shadow-lg shadow-pink-600/20 hover:opacity-95 disabled:opacity-40 transition"
              >
                {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Camera className="h-4 w-4" />}
                Sign in with Instagram
              </button>
              {!status?.configured && (
                <p className="text-[11px] text-amber-300 text-center">
                  Add your Meta Instagram App ID & Secret below first to enable OAuth login.
                </p>
              )}
            </div>
          )}

          {/* Toggle Credentials Setup */}
          <div>
            <button
              type="button"
              onClick={() => setShowSetup((s) => !s)}
              className="flex items-center gap-1.5 text-xs font-semibold text-zinc-400 hover:text-zinc-200"
            >
              <Settings2 className="h-3.5 w-3.5" />
              {showSetup ? 'Hide Meta App Credentials' : 'Configure Meta App Credentials'}
            </button>

            {showSetup && (
              <form
                onSubmit={handleSaveConfig}
                className="mt-3 space-y-3 rounded-xl border border-zinc-800 bg-zinc-900/50 p-4"
              >
                <div className="text-[11px] text-zinc-400 space-y-1">
                  <div className="font-semibold text-zinc-200">Quick Meta Developer Setup:</div>
                  <div>
                    1. Create an app at{' '}
                    <a
                      href="https://developers.facebook.com/apps/"
                      target="_blank"
                      rel="noreferrer"
                      className="text-violet-400 underline inline-flex items-center gap-0.5"
                    >
                      developers.facebook.com <ExternalLink className="h-2.5 w-2.5" />
                    </a>{' '}
                    and add <strong>Instagram API with Instagram Login</strong>.
                  </div>
                  <div>2. Paste this OAuth Redirect URI in your Meta App settings:</div>
                  <div className="flex items-center gap-1.5 pt-1">
                    <code className="flex-1 truncate rounded-lg bg-zinc-950 border border-zinc-800 px-2.5 py-1.5 text-[10px] text-cyan-300">
                      {redirectUri}
                    </code>
                    <button
                      type="button"
                      onClick={copyRedirect}
                      className="rounded-lg border border-zinc-700 bg-zinc-800 px-2 py-1.5 text-[10px] text-zinc-200 hover:bg-zinc-700 flex items-center gap-1"
                    >
                      {copied ? <Check className="h-3 w-3 text-emerald-400" /> : <Copy className="h-3 w-3" />}
                      {copied ? 'Copied' : 'Copy'}
                    </button>
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-2.5">
                  <div>
                    <label className="block text-[11px] font-medium text-zinc-400 mb-1">
                      Instagram App ID
                    </label>
                    <input
                      type="text"
                      value={appId}
                      onChange={(e) => setAppId(e.target.value)}
                      placeholder="123456789012345"
                      className="w-full rounded-lg border border-zinc-800 bg-zinc-950 px-2.5 py-1.5 text-xs text-white"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-medium text-zinc-400 mb-1">
                      Instagram App Secret {status?.has_secret ? '(saved)' : ''}
                    </label>
                    <input
                      type="password"
                      value={appSecret}
                      onChange={(e) => setAppSecret(e.target.value)}
                      placeholder={status?.has_secret ? '••••••••••••' : 'Enter App Secret'}
                      className="w-full rounded-lg border border-zinc-800 bg-zinc-950 px-2.5 py-1.5 text-xs text-white"
                    />
                  </div>
                </div>

                <button
                  type="submit"
                  disabled={busy}
                  className="w-full rounded-xl bg-violet-600 py-2 text-xs font-semibold text-white hover:bg-violet-500 disabled:opacity-50"
                >
                  Save Credentials
                </button>
              </form>
            )}
          </div>

          {msg && (
            <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-300">
              {msg}
            </div>
          )}
          {error && (
            <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">
              {error}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
