import { Gauge, Zap } from "lucide-react";
import {
  formatChannelShortLabel,
  LARGE_MOD_THRESHOLD_PRESETS_MB,
  setFallbackToOtherStore,
  setLargeModThresholdMb,
  setUpdateChannelMode,
  useUpdateChannelPolicy,
  type UpdateChannelMode,
} from "../lib/updateChannelPolicy";

const CHANNEL_OPTIONS: Array<{
  mode: UpdateChannelMode;
  title: string;
  desc: string;
  badge?: string;
}> = [
  {
    mode: "curseforge_large",
    title: "Smart: CurseForge for large mods, Nexus for others",
    desc: "Routes large mods (above your size threshold) through CurseForge for uncapped download speeds while smaller mods use Nexus Mods.",
    badge: "Fastest for non-Premium",
  },
  {
    mode: "curseforge",
    title: "Prefer CurseForge",
    desc: "Download and update via CurseForge whenever a mod is published on both Nexus Mods and CurseForge.",
  },
  {
    mode: "nexus",
    title: "Prefer Nexus Mods",
    desc: "Always prefer Nexus Mods when a mod exists on both stores (best if you have Nexus Premium).",
  },
  {
    mode: "auto",
    title: "Auto (match installed source)",
    desc: "Keep updating each mod from whichever storefront it was originally installed from.",
  },
];

export function UpdateChannelCard({
  curseforgeConfigured,
  nexusConfigured,
  onOpenCurseforgeKey,
}: {
  curseforgeConfigured?: boolean;
  nexusConfigured?: boolean;
  onOpenCurseforgeKey?: () => void;
}) {
  const policy = useUpdateChannelPolicy();

  return (
    <div className="rounded-xl bg-zinc-950/70 border border-zinc-800 p-4 space-y-3">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <div className="text-sm font-semibold text-zinc-100 flex items-center gap-2">
            <Gauge className="w-4 h-4 text-amber-400" />
            Update &amp; Download Channel Preference
          </div>
          <p className="text-xs text-zinc-400 mt-0.5">
            Changeable anytime. Nexus Mods limits download speeds on free accounts while CurseForge does not — route large mods to CurseForge automatically or pick one preferred storefront.
          </p>
        </div>
        <span className="inline-flex items-center gap-1 rounded-full border border-amber-300/30 bg-amber-400/10 px-2.5 py-0.5 text-[11px] font-semibold text-amber-200 shrink-0">
          <Zap className="w-3 h-3" />
          {formatChannelShortLabel(policy)}
        </span>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
        {CHANNEL_OPTIONS.map((opt) => {
          const active = policy.mode === opt.mode;
          return (
            <button
              key={opt.mode}
              type="button"
              aria-pressed={active}
              onClick={() => setUpdateChannelMode(opt.mode)}
              className={`rounded-xl border p-3 text-left transition-colors ${
                active
                  ? "border-amber-400/55 bg-amber-400/10 text-zinc-50 ring-1 ring-amber-400/20"
                  : "border-white/10 bg-black/25 text-zinc-300 hover:border-white/25 hover:bg-white/[.04]"
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-semibold">{opt.title}</span>
                {opt.badge && (
                  <span className="rounded px-1.5 py-0.5 text-[9.5px] font-semibold bg-emerald-500/15 text-emerald-300 border border-emerald-400/30 shrink-0">
                    {opt.badge}
                  </span>
                )}
              </div>
              <p className="mt-1 text-[11px] text-zinc-400 leading-snug">
                {opt.desc}
              </p>
            </button>
          );
        })}
      </div>

      {policy.mode === "curseforge_large" && (
        <div className="rounded-lg border border-white/10 bg-black/30 p-3 flex flex-wrap items-center justify-between gap-3 text-xs">
          <div>
            <div className="font-medium text-zinc-200">
              Large mod threshold (route to CurseForge at or above)
            </div>
            <div className="text-[11px] text-zinc-400">
              Files smaller than {policy.largeModThresholdMb} MB stay on Nexus Mods; files ≥ {policy.largeModThresholdMb} MB route through CurseForge.
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            {LARGE_MOD_THRESHOLD_PRESETS_MB.map((mb) => {
              const selected = policy.largeModThresholdMb === mb;
              return (
                <button
                  key={mb}
                  type="button"
                  onClick={() => setLargeModThresholdMb(mb)}
                  className={`h-7 px-2.5 rounded-md text-[11px] font-semibold border transition-colors ${
                    selected
                      ? "border-orange-400/50 bg-orange-500/20 text-orange-200"
                      : "border-white/10 bg-white/[.04] text-zinc-300 hover:bg-white/[.09]"
                  }`}
                >
                  {mb} MB
                </button>
              );
            })}
          </div>
        </div>
      )}

      <div className="flex flex-wrap items-center justify-between gap-2 pt-1 text-xs">
        <label className="inline-flex items-center gap-2 text-zinc-300 cursor-pointer">
          <input
            type="checkbox"
            checked={policy.fallbackToOtherStore}
            onChange={(e) => setFallbackToOtherStore(e.target.checked)}
            className="size-3.5 accent-amber-400"
          />
          Fall back to the other storefront automatically if a mod or update isn&apos;t available on my preferred channel
        </label>

        {(policy.mode === "curseforge" || policy.mode === "curseforge_large") &&
          curseforgeConfigured === false && (
            <button
              type="button"
              onClick={onOpenCurseforgeKey}
              className="text-[11px] text-orange-300 hover:text-orange-200 underline"
            >
              Connect CurseForge API key to enable full-speed CurseForge routing →
            </button>
          )}
        {policy.mode === "nexus" && nexusConfigured === false && (
          <span className="text-[11px] text-amber-300">
            Tip: connect your Nexus API key above for direct Nexus downloads.
          </span>
        )}
      </div>
    </div>
  );
}

/**
 * Compact inline channel selector for Load Order bars, Download Queue, Update Dialog, and File Picker
 * so users can change their update channel anytime without opening Settings.
 */
export function UpdateChannelQuickSelect({
  compact = false,
}: {
  compact?: boolean;
}) {
  const policy = useUpdateChannelPolicy();

  return (
    <div className="inline-flex items-center gap-1.5 text-[11px]">
      <span className="inline-flex items-center gap-1 text-zinc-400 shrink-0">
        <Gauge size={11.5} className="text-amber-300" />
        {!compact && <span>Channel:</span>}
      </span>
      <select
        aria-label="Preferred update channel"
        title="Choose your preferred download & update channel (changeable anytime)"
        value={policy.mode}
        onChange={(e) => setUpdateChannelMode(e.target.value as UpdateChannelMode)}
        className="h-6 rounded-md border border-white/10 bg-zinc-900/90 px-2 text-[11px] font-medium text-zinc-200 focus:border-amber-400/50 focus:outline-none cursor-pointer"
      >
        <option value="auto" className="bg-zinc-900 text-zinc-100">Auto (source)</option>
        <option value="curseforge_large" className="bg-zinc-900 text-zinc-100">
          CF for ≥{policy.largeModThresholdMb} MB
        </option>
        <option value="curseforge" className="bg-zinc-900 text-zinc-100">Prefer CurseForge</option>
        <option value="nexus" className="bg-zinc-900 text-zinc-100">Prefer Nexus Mods</option>
      </select>
      {policy.mode === "curseforge_large" && !compact && (
        <select
          aria-label="Large mod threshold"
          title="Route mods at or above this size through CurseForge"
          value={policy.largeModThresholdMb}
          onChange={(e) => setLargeModThresholdMb(Number(e.target.value))}
          className="h-6 rounded-md border border-orange-400/30 bg-orange-500/10 px-1.5 text-[10.5px] font-medium text-orange-200 focus:outline-none cursor-pointer"
        >
          {LARGE_MOD_THRESHOLD_PRESETS_MB.map((mb) => (
            <option key={mb} value={mb} className="bg-zinc-900 text-zinc-100">
              ≥{mb} MB
            </option>
          ))}
        </select>
      )}
    </div>
  );
}
