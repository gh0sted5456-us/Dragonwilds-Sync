import { Shield, Play, CheckCircle2, AlertTriangle, Loader2 } from "lucide-react";
import type { ProfileRecord } from "../types";
import { STORE_SHORT } from "../types";

export interface SplashState {
  profileId: string;
  profile: ProfileRecord | null;
  percent: number;
  stage: string;
  detail: string;
  ready: boolean;
  error: string | null;
  launching: boolean;
}

interface ProfileSplashModalProps {
  splash: SplashState;
  onEnterGame: () => void;
  onRetry: () => void;
  onOpenWorkspace: () => void;
}

export function ProfileSplashModal({
  splash,
  onEnterGame,
  onRetry,
  onOpenWorkspace,
}: ProfileSplashModalProps) {
  const storeBadge = splash.profile
    ? STORE_SHORT[splash.profile.storePlatform]
    : "DRAGONWILDS";

  return (
    <div className="fixed inset-0 z-50 bg-zinc-950/95 backdrop-blur-md flex flex-col items-center justify-center p-6 select-none">
      <div className="w-full max-w-md rounded-2xl border border-zinc-800 bg-zinc-900/90 shadow-2xl p-8 flex flex-col items-center text-center space-y-6">
        {/* Emblem + Profile Badge */}
        <div className="relative">
          <div className="w-20 h-20 rounded-2xl bg-gradient-to-br from-amber-500/25 to-amber-600/5 border border-amber-500/40 flex items-center justify-center text-amber-400 shadow-lg">
            <Shield className="w-10 h-10" />
          </div>
          <span
            className={`absolute -bottom-2 -right-3 px-2 py-0.5 rounded-full text-[10px] font-bold border shadow-md ${
              splash.profile?.isServerProfile
                ? "bg-emerald-500 text-zinc-950 border-emerald-300"
                : splash.profile?.storePlatform === "gamepass"
                ? "bg-emerald-500 text-zinc-950 border-emerald-300"
                : splash.profile?.storePlatform === "epic"
                ? "bg-zinc-200 text-zinc-950 border-white"
                : "bg-sky-400 text-zinc-950 border-sky-200"
            }`}
          >
            {splash.profile?.isServerProfile ? "SERVER" : storeBadge}
          </span>
        </div>

        {/* Title */}
        <div className="space-y-1">
          <div className="text-[11px] font-semibold uppercase tracking-[0.2em] text-amber-400/90">
            RuneScape: Dragonwilds
          </div>
          <h1 className="text-2xl font-bold text-zinc-100">
            {splash.profile?.name ?? "Loading Profile..."}
          </h1>
          {splash.profile?.description && (
            <p className="text-xs text-zinc-400">{splash.profile.description}</p>
          )}
        </div>

        {/* Progress Bar & Status */}
        <div className="w-full space-y-2.5">
          <div className="w-full h-2.5 rounded-full bg-zinc-800 overflow-hidden border border-zinc-700/60">
            <div
              className={`h-full transition-all duration-300 ${
                splash.error
                  ? "bg-rose-500"
                  : splash.ready
                  ? "bg-emerald-400"
                  : "bg-amber-400"
              }`}
              style={{ width: `${Math.max(6, Math.min(100, splash.percent))}%` }}
            />
          </div>

          <div className="flex items-center justify-center gap-2 text-xs">
            {splash.error ? (
              <span className="text-rose-300 inline-flex items-center gap-1.5">
                <AlertTriangle className="w-4 h-4 shrink-0" />
                {splash.error}
              </span>
            ) : splash.ready ? (
              <span className="text-emerald-300 inline-flex items-center gap-1.5 font-medium">
                <CheckCircle2 className="w-4 h-4 shrink-0" />
                {splash.detail || "Profile active & linked — ready to enter."}
              </span>
            ) : (
              <span className="text-zinc-300 inline-flex items-center gap-1.5">
                <Loader2 className="w-3.5 h-3.5 animate-spin text-amber-400" />
                {splash.detail || "Switching directory links to profile..."} (
                {splash.percent}%)
              </span>
            )}
          </div>
        </div>

        {/* Enter Button */}
        <div className="w-full space-y-2.5 pt-1">
          {splash.error ? (
            <button
              type="button"
              onClick={onRetry}
              className="w-full py-3 rounded-xl bg-amber-500 hover:bg-amber-400 text-zinc-950 font-bold text-sm tracking-wide transition-colors"
            >
              Retry Loading Profile
            </button>
          ) : (
            <button
              type="button"
              disabled={!splash.ready || splash.launching}
              onClick={onEnterGame}
              className={`w-full py-3.5 rounded-xl font-bold text-base tracking-wider uppercase inline-flex items-center justify-center gap-2 transition-all ${
                splash.ready
                  ? "bg-amber-500 hover:bg-amber-400 text-zinc-950 shadow-[0_0_24px_rgba(245,158,11,0.35)] cursor-pointer"
                  : "bg-zinc-800 text-zinc-500 border border-zinc-700 cursor-not-allowed"
              }`}
            >
              <Play className="w-5 h-5 fill-current" />
              {splash.launching ? "Launching..." : "Enter"}
            </button>
          )}

          <button
            type="button"
            data-controller-back onClick={onOpenWorkspace}
            className="text-xs text-zinc-400 hover:text-zinc-200 underline underline-offset-4"
          >
            Open Launcher Workspace Instead
          </button>
        </div>
      </div>
    </div>
  );
}
