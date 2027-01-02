import { useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { openPath } from "@tauri-apps/plugin-opener";
import {
  AlertTriangle,
  CheckCircle2,
  CloudDownload,
  Cpu,
  ExternalLink,
  FolderOpen,
  Loader2,
  Power,
  RefreshCw,
  Shield,
  Trash2,
} from "lucide-react";

interface CompanionStatus {
  enabled: boolean;
  preferenceEnabled?: boolean;
  connected: boolean;
  needsUpdate: boolean;
  legacyLua?: boolean;
  version?: string | null;
  cachedVersion?: string;
  cachedSource?: string;
  cacheFolder?: string;
  githubRepo?: string;
  reloadPending: boolean;
  key: string;
  folder: string | null;
  targetFolder?: string | null;
  stagingFolder?: string | null;
  staged?: boolean;
  folderMismatch?: boolean;
}

interface GithubUpdateCheck {
  currentVersion: string;
  latestVersion: string;
  updateAvailable: boolean;
  notes: string;
  manifestUrl: string;
  cachedSource: string;
}

interface GithubUpdateResult {
  status: CompanionStatus;
  updatedVersion: string;
  deployedToGame: boolean;
  notes: string;
}

export function CompanionSettings({ active, platform }: { active: boolean; platform: string }) {
  const lastStore = useRef<string | undefined>(undefined);
  const [current, setCurrent] = useState<CompanionStatus>();
  const [message, setMessage] = useState("");
  const [saving, setSaving] = useState(false);
  const [checkingGh, setCheckingGh] = useState(false);
  const [updatingGh, setUpdatingGh] = useState(false);
  const [ghCheck, setGhCheck] = useState<GithubUpdateCheck | null>(null);

  const refresh = useCallback(async () => {
    try {
      const status = await invoke<CompanionStatus>("companion_status");
      setCurrent(status);
      if (lastStore.current !== platform && status) {
        lastStore.current = platform;
      }
    } catch (error) {
      setMessage(String(error));
    }
  }, [platform]);

  useEffect(() => {
    if (!active) return;
    if (lastStore.current !== platform) setCurrent(undefined);
    void refresh();
    const onFocus = () => void refresh();
    const onFw = () => void refresh();
    window.addEventListener("focus", onFocus);
    window.addEventListener("sync-frameworks-changed", onFw);
    return () => {
      window.removeEventListener("focus", onFocus);
      window.removeEventListener("sync-frameworks-changed", onFw);
    };
  }, [active, platform, refresh]);

  async function save(enabled: boolean) {
    setSaving(true);
    setMessage("");
    try {
      const status = await invoke<CompanionStatus>("set_companion", { enabled, key: "F8" });
      setCurrent(status);
      window.dispatchEvent(new Event("sync-frameworks-changed"));
      const ver = status.cachedVersion || status.version || "3.0.0";
      setMessage(
        status.reloadPending
          ? ""
          : enabled
            ? status.enabled
              ? `Zero-tick C++ Core Integration (v${ver}) deployed alongside your Core Mods.`
              : `Game Integration enabled in Settings & cached in AppData (v${ver}) — will install automatically alongside UE4SS once UE4SS is installed.`
            : "Game Integration disabled and removed from your game Mods folder. Package remains cached cleanly in AppData."
      );
    } catch (error) {
      setMessage(String(error));
    } finally {
      setSaving(false);
    }
  }

  async function checkGithubUpdate() {
    setCheckingGh(true);
    setMessage("");
    try {
      const res = await invoke<GithubUpdateCheck>("check_companion_github_update");
      setGhCheck(res);
      if (!res.updateAvailable) {
        setMessage(`Sync Game Integration is up to date on GitHub (v${res.latestVersion}).`);
      }
    } catch (error) {
      setMessage(String(error));
    } finally {
      setCheckingGh(false);
    }
  }

  async function installGithubUpdate() {
    setUpdatingGh(true);
    setMessage("");
    try {
      const res = await invoke<GithubUpdateResult>("update_companion_from_github");
      setCurrent(res.status);
      setGhCheck((prev) =>
        prev
          ? {
              ...prev,
              currentVersion: res.updatedVersion,
              latestVersion: res.updatedVersion,
              updateAvailable: false,
              cachedSource: "github",
            }
          : null
      );
      window.dispatchEvent(new Event("sync-frameworks-changed"));
      setMessage(
        res.deployedToGame
          ? `Updated Sync Game Integration to v${res.updatedVersion} from GitHub (cached in AppData & deployed to active Mods folder).`
          : `Updated Sync Game Integration to v${res.updatedVersion} from GitHub in AppData cache. Enable Integration whenever you want to deploy it alongside Core Mods.`
      );
    } catch (error) {
      setMessage(String(error));
    } finally {
      setUpdatingGh(false);
    }
  }

  const mismatch = Boolean(current?.folderMismatch);
  const legacyLua = Boolean(current?.legacyLua);
  const prefEnabled = Boolean(current?.preferenceEnabled ?? current?.enabled);
  const cachedVer = current?.cachedVersion || "3.0.0";
  const canPrimaryAction =
    !saving &&
    !updatingGh &&
    Boolean(current) &&
    (!prefEnabled || !current!.enabled || current!.needsUpdate || legacyLua || mismatch);

  const primaryLabel = mismatch
    ? "Move to active game folder"
    : legacyLua
      ? `Upgrade Lua → Zero-Tick C++ DLL v${cachedVer}`
      : current?.needsUpdate
        ? `Deploy Cached v${cachedVer} to Mods`
        : "Enable Core Integration";

  return (
    <section className="space-y-4 rounded-xl border border-zinc-800 bg-zinc-900/65 p-5 text-sm text-zinc-300">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-base font-semibold text-white">
              Sync Game Integration (Native C++ DLL)
            </h2>
            <span className="inline-flex items-center gap-1 rounded-full border border-emerald-400/30 bg-emerald-500/15 px-2 py-0.5 text-[10.5px] font-medium text-emerald-200">
              <Shield size={10} /> Core Mod · Zero-Tick
            </span>
            <span className="inline-flex items-center gap-1 rounded-full border border-sky-400/30 bg-sky-500/10 px-2 py-0.5 text-[10.5px] font-medium text-sky-200">
              AppData Cache v{cachedVer}
              {current?.cachedSource === "github" ? " · GitHub" : " · Bundled"}
            </span>
          </div>
          <p className="text-xs text-zinc-400 max-w-2xl">
            Zero-config native C++ UE4SS mod built into Dragonwilds: Sync and cached in AppData so it updates independently from GitHub. Used locally to enrich Crash Reports, Player Stats, and Achievements — toggle what gets reported anytime inside Settings Menu in-game. Installs alongside your other Core Mods when enabled here; completely removed from your game Mods folder when disabled.
          </p>
        </div>

        <button
          type="button"
          onClick={() => void refresh()}
          className="inline-flex items-center gap-1.5 rounded-lg border border-white/10 bg-white/[.04] hover:bg-white/[.08] px-2.5 py-1.5 text-xs text-zinc-300"
        >
          <RefreshCw size={12} /> Refresh
        </button>
      </div>

      {/* Live Status Strip */}
      <div
        role="status"
        className={`flex flex-wrap items-center gap-2 rounded-lg border px-3 py-2 text-xs ${
          legacyLua || mismatch
            ? "border-amber-400/35 bg-amber-400/10 text-amber-100"
            : current?.connected && !current.reloadPending
              ? "border-emerald-400/30 bg-emerald-500/10 text-emerald-200"
              : current?.enabled
                ? "border-sky-400/25 bg-sky-500/10 text-sky-200"
                : prefEnabled
                  ? "border-amber-400/25 bg-amber-400/10 text-amber-200"
                  : "border-white/10 bg-black/25 text-zinc-400"
        }`}
      >
        {legacyLua ? (
          <AlertTriangle size={14} className="text-amber-300 shrink-0" />
        ) : current?.connected && !current.reloadPending ? (
          <CheckCircle2 size={14} className="text-emerald-300 shrink-0" />
        ) : (
          <Cpu size={14} className="shrink-0" />
        )}
        <span>
          {mismatch
            ? "Installed in a different game folder — move it to your active installation"
            : legacyLua
              ? `Legacy Lua script (v${current?.version ?? "1.x"}) detected in Mods/RSDWSync — upgrade to the zero-tick C++ DLL or disable to remove it cleanly.`
              : current?.reloadPending
                ? "DLL updated on disk. Reload UE4SS or restart Dragonwilds to activate it."
                : current?.connected
                  ? `Connected · Native C++ DLL v${current.version ?? cachedVer} (event-driven, zero tick)`
                  : current?.enabled
                    ? `Enabled as Core Mod (v${current.version ?? cachedVer}) — deployed alongside UE4SS`
                    : prefEnabled
                      ? `Enabled in Integrations (v${cachedVer} cached in AppData) — will install automatically as soon as UE4SS is installed.`
                      : `Disabled — cached cleanly in AppData (v${cachedVer}), not present in your game Mods folder`}
        </span>
      </div>

      {/* Independent GitHub Updater Card */}
      <div className="rounded-xl border border-white/10 bg-black/30 p-3.5 flex flex-wrap items-center justify-between gap-3">
        <div className="space-y-0.5 min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2 text-xs font-semibold text-zinc-100">
            <CloudDownload size={14} className="text-sky-300" />
            Independent GitHub Updates
            {ghCheck?.updateAvailable && (
              <span className="rounded-full bg-amber-400/20 border border-amber-400/40 px-2 py-0.5 text-[10px] font-semibold text-amber-200">
                Update available: v{ghCheck.latestVersion}
              </span>
            )}
          </div>
          <p className="text-[11px] text-zinc-400">
            Pulls SHA-256 verified DLL updates straight from{" "}
            <span className="font-mono text-zinc-300">{current?.githubRepo || "gh0sted5456-us/Dragonwilds-Sync"}</span>{" "}
            into your AppData cache (and updates your game Mods folder automatically if enabled).
          </p>
          {ghCheck?.notes && ghCheck.updateAvailable && (
            <p className="text-[11px] text-amber-200/90 pt-0.5">{ghCheck.notes}</p>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <button
            type="button"
            disabled={checkingGh || updatingGh || saving}
            onClick={() => void checkGithubUpdate()}
            className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-white/10 bg-white/[.05] hover:bg-white/[.1] px-3 text-xs font-medium text-zinc-200 disabled:opacity-45 transition-colors"
          >
            {checkingGh ? <Loader2 size={12} className="animate-spin" /> : <RefreshCw size={12} />}
            Check GitHub
          </button>
          <button
            type="button"
            disabled={updatingGh || checkingGh || saving}
            onClick={() => void installGithubUpdate()}
            className={`inline-flex h-8 items-center gap-1.5 rounded-lg px-3 text-xs font-semibold disabled:opacity-45 transition-colors ${
              ghCheck?.updateAvailable
                ? "bg-amber-400 hover:bg-amber-300 text-zinc-950"
                : "border border-sky-400/35 bg-sky-500/15 hover:bg-sky-500/25 text-sky-100"
            }`}
          >
            {updatingGh ? <Loader2 size={12} className="animate-spin" /> : <CloudDownload size={12} />}
            {ghCheck?.updateAvailable
              ? `Update to v${ghCheck.latestVersion}`
              : "Sync Latest from GitHub"}
          </button>
        </div>
      </div>

      {mismatch && (
        <div className="rounded-xl border border-amber-300/35 bg-amber-300/[.08] p-3 text-xs text-amber-100 space-y-1">
          <div className="font-semibold flex items-center gap-1.5">
            <AlertTriangle size={14} className="text-amber-300 shrink-0" />
            Integration is still in a previous game folder
          </div>
          <p className="text-zinc-300 break-all">
            Previous: <span className="font-mono text-[11px]">{current?.folder}</span>
          </p>
          {current?.targetFolder && (
            <p className="text-emerald-200 break-all">
              Active target: <span className="font-mono text-[11px]">{current.targetFolder}</span>
            </p>
          )}
        </div>
      )}

      <div className="flex flex-wrap items-center gap-3">
        {canPrimaryAction && (
          <button
            type="button"
            disabled={!canPrimaryAction}
            onClick={() => void save(true)}
            className="inline-flex items-center gap-1.5 rounded-lg bg-amber-400 hover:bg-amber-300 px-3.5 py-1.5 text-xs font-semibold text-zinc-950 disabled:opacity-45 transition-colors"
          >
            <Power size={13} /> {primaryLabel}
          </button>
        )}
        {(current?.enabled || prefEnabled) && (
          <button
            type="button"
            disabled={saving || updatingGh}
            className="inline-flex items-center gap-1.5 rounded-lg border border-rose-400/30 bg-rose-500/15 hover:bg-rose-500/25 px-3 py-1.5 text-xs font-medium text-rose-200 disabled:opacity-45 transition-colors"
            onClick={() => void save(false)}
          >
            <Trash2 size={13} /> Disable &amp; Remove from Mods
          </button>
        )}
      </div>

      {/* AppData Cache & Active Mods Paths */}
      <div className="space-y-1.5 text-xs text-zinc-400 pt-2 border-t border-white/[.06]">
        {current?.cacheFolder && (
          <div className="flex flex-wrap items-center gap-2">
            <p className="break-all">
              AppData cache:{" "}
              <span className="font-mono text-[11px] text-zinc-200">{current.cacheFolder}</span>
            </p>
            <button
              type="button"
              onClick={() => void openPath(current.cacheFolder!)}
              title="Open AppData integration cache folder"
              className="inline-flex items-center gap-1 rounded-md border border-white/10 bg-white/[.04] hover:bg-white/10 px-2 py-1 text-[11px] text-zinc-200"
            >
              <FolderOpen size={12} /> Open cache
            </button>
          </div>
        )}
        {current?.enabled && current.folder ? (
          <div className="flex flex-wrap items-center gap-2">
            <p className="break-all">
              Active Core Mod folder:{" "}
              <span className="font-mono text-[11px] text-zinc-200">{current.folder}</span>
            </p>
            <button
              type="button"
              onClick={() => void openPath(current.folder!)}
              title="Open active RSDWSync folder in File Explorer"
              className="inline-flex items-center gap-1 rounded-md border border-white/10 bg-white/[.04] hover:bg-white/10 px-2 py-1 text-[11px] text-zinc-200"
            >
              <ExternalLink size={12} /> Open Mods folder
            </button>
          </div>
        ) : current?.targetFolder ? (
          <p className="break-all">
            When enabled, installs alongside Core Mods at{" "}
            <span className="font-mono text-[11px] text-zinc-300">{current.targetFolder}</span>.
          </p>
        ) : null}
      </div>

      {message && (
        <p
          role="status"
          className={
            /error|failed|cannot|different mod|close|install|choose|unavailable|invalid/i.test(message)
              ? "text-xs text-rose-300"
              : "text-xs text-emerald-300"
          }
        >
          {message}
        </p>
      )}
    </section>
  );
}
