import { Shield } from "lucide-react";
import names from "../../loaders/ue4ss-mods.json";

const bundled = new Set(names.map(name => name.toLowerCase()));

export function isBundledMod(lane: string, folder: string) {
  const leaf = folder.split(/[\\/]/).pop()?.toLowerCase();
  return (lane === "UE4SS" || lane === "ue4ss_mod") && !!leaf && bundled.has(leaf);
}

export function isSyncCoreIntegration(lane: string, folder: string) {
  const leaf = folder.split(/[\\/]/).pop()?.toLowerCase();
  return (lane === "UE4SS" || lane === "ue4ss_mod") && leaf === "rsdwsync";
}

export function BundledMod({ lane, folder }: { lane: string; folder: string }) {
  if (isSyncCoreIntegration(lane, folder)) {
    return (
      <span
        className="inline-flex shrink-0 items-center gap-1 rounded px-1.5 py-0.5 text-[10px] font-medium bg-emerald-500/15 text-emerald-200 border border-emerald-400/30 align-middle"
        role="img"
        aria-label="Core Mod (Zero-Tick Sync C++ Integration)"
        title="Core Mod · Dragonwilds: Sync zero-tick native C++ DLL integration (manage in Core Frameworks or Game Integration)"
      >
        <Shield size={11} strokeWidth={2} aria-hidden="true" />
        Core Mod
      </span>
    );
  }
  if (!isBundledMod(lane, folder)) return null;
  return (
    <span
      className="inline-flex shrink-0 items-center align-middle text-amber-200/85"
      role="img"
      aria-label="Bundled with UE4SS"
      title="Bundled with UE4SS"
    >
      <Shield size={14} strokeWidth={1.8} fill="currentColor" fillOpacity={0.12} aria-hidden="true" />
    </span>
  );
}
