import { useCallback, useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";
import {
  AlertTriangle,
  ArrowUpCircle,
  Box,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  CloudDownload,
  Cpu,
  Database,
  Download,
  ExternalLink,
  FileArchive,
  Loader2,
  PanelsTopLeft,
  Power,
  Puzzle,
  RefreshCw,
  Shield,
  SlidersHorizontal,
  Trash2,
} from "lucide-react";
import { api } from "../lib/tauri";
import { openLink } from "../lib/providerLinks";
import { updatePollChannel } from "../lib/unifiedPoller";
import type { CoreFrameworkUpdateSummary, GamePlatform } from "../types";

interface CoreFrameworksCardProps {
  platform: GamePlatform;
  folder: string | null | undefined;
  /** Compact collapsible bar for Profiles & Mods / Installed Mods; full panel for Settings */
  compact?: boolean;
  onChanged?: () => void;
  onOpenRsSaves?: () => void;
}

interface FrameworkSourceLink {
  label: string;
  url: string;
  title: string;
  tone: "primary" | "nexus" | "muted";
}

const LABELS: Record<
  CoreFrameworkUpdateSummary["loader"],
  {
    name: string;
    tagline: string;
    recommended: boolean;
    sources: FrameworkSourceLink[];
  }
> = {
  ue4ss: {
    name: "UE4SS",
    tagline:
      "Core script & native mod loader · Clean Steam, Game Pass & Server builds maintained on Sync GitHub",
    recommended: true,
    sources: [
      {
        label: "Sync GitHub (Clean)",
        url: "https://github.com/gh0sted5456-us/Dragonwilds-Sync/tree/main/app-tauri/loaders",
        title: "Open Sync's curated clean UE4SS builds (Steam, Game Pass & Server) on GitHub",
        tone: "primary",
      },
      {
        label: "NX #935 (Game Pass)",
        url: "https://www.nexusmods.com/runescapedragonwilds/mods/935",
        title: "UE4SS Game Pass page on Nexus Mods (#935)",
        tone: "nexus",
      },
      {
        label: "NX #4 (Steam)",
        url: "https://www.nexusmods.com/runescapedragonwilds/mods/4",
        title: "UE4SS Steam page on Nexus Mods (#4)",
        tone: "nexus",
      },
      {
        label: "RE-UE4SS GitHub",
        url: "https://github.com/UE4SS-RE/RE-UE4SS",
        title: "Official upstream RE-UE4SS GitHub repository",
        tone: "muted",
      },
    ],
  },
  runeschema: {
    name: "RuneSchema",
    tagline: "Core content, building & RSSaves framework (optional · requires UE4SS)",
    recommended: true,
    sources: [
      {
        label: "GitHub (Official)",
        url: "https://github.com/gh0sted5456-us/RuneSchema",
        title: "Official RuneSchema GitHub releases & source",
        tone: "primary",
      },
      {
        label: "NX #570 (Nexus Mods)",
        url: "https://www.nexusmods.com/runescapedragonwilds/mods/570",
        title: "RuneSchema page on Nexus Mods (#570)",
        tone: "nexus",
      },
    ],
  },
  settingsmenu: {
    name: "Settings Menu",
    tagline: "Optional in-game & LAN mod settings hub (requires UE4SS · fulfills Mod Menu)",
    recommended: false,
    sources: [
      {
        label: "GitHub (Official)",
        url: "https://github.com/gh0sted5456-us/RSDW-SettingsMenu",
        title: "Official Settings Menu GitHub repository",
        tone: "primary",
      },
      {
        label: "NX #939 (Nexus Mods)",
        url: "https://www.nexusmods.com/runescapedragonwilds/mods/939",
        title: "RSDW Settings Menu page on Nexus Mods (#939)",
        tone: "nexus",
      },
    ],
  },
  modmenu: {
    name: "Mod Menu",
    tagline: "Optional in-game pause menu for Mod Menu-compatible UE4SS mods (requires UE4SS)",
    recommended: false,
    sources: [
      {
        label: "NX #548 (Nexus Mods)",
        url: "https://www.nexusmods.com/runescapedragonwilds/mods/548",
        title: "Mod Menu page on Nexus Mods (#548)",
        tone: "nexus",
      },
    ],
  },
};

function cleanErr(e: unknown): string {
  return String(e).replace(/^(Configuration error|Nexus API error): /, "");
}

export function CoreFrameworksCard({
  platform,
  folder,
  compact = false,
  onChanged,
  onOpenRsSaves,
}: CoreFrameworksCardProps) {
  const [items, setItems] = useState<CoreFrameworkUpdateSummary[]>([]);
  const [syncCore, setSyncCore] = useState<{
    enabled: boolean;
    preferenceEnabled?: boolean;
    connected: boolean;
    needsUpdate: boolean;
    legacyLua?: boolean;
    version?: string | null;
    cachedVersion?: string;
    cachedSource?: string;
    key: string;
    folderMismatch?: boolean;
  } | null>(null);
  const [loading, setLoading] = useState(false);
  const [expanded, setExpanded] = useState(!compact);
  const [busyLoader, setBusyLoader] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string>("");
  const [error, setError] = useState<string>("");

  const refresh = useCallback(
    async (force = false) => {
      if (!folder) {
        setItems([]);
        return;
      }
      setLoading(true);
      setError("");
      try {
        const [res, comp] = await Promise.all([
          api.checkCoreFrameworkUpdates(platform, folder, force),
          invoke<{
            enabled: boolean;
            preferenceEnabled?: boolean;
            connected: boolean;
            needsUpdate: boolean;
            legacyLua?: boolean;
            version?: string | null;
            cachedVersion?: string;
            cachedSource?: string;
            key: string;
            folderMismatch?: boolean;
          }>("companion_status").catch(() => null),
        ]);
        setItems(res);
        setSyncCore(comp);
        const updCount =
          res.filter((r) => r.updateAvailable).length +
          (comp?.enabled && (comp.needsUpdate || comp.legacyLua) ? 1 : 0);
        updatePollChannel("frameworks", {
          status: "ok",
          lastCheckedAt: Date.now(),
          updatesFound: updCount,
          summary:
            updCount > 0
              ? `${updCount} core framework update${updCount === 1 ? "" : "s"} available`
              : "UE4SS · RuneSchema · Settings Menu · Mod Menu up to date",
        });
      } catch (e) {
        const msg = cleanErr(e);
        setError(msg);
      } finally {
        setLoading(false);
      }
    },
    [platform, folder]
  );

  useEffect(() => {
    void refresh(false);
  }, [refresh]);

  useEffect(() => {
    const onExt = () => void refresh(false);
    window.addEventListener("sync-frameworks-changed", onExt);
    return () => window.removeEventListener("sync-frameworks-changed", onExt);
  }, [refresh]);

  if (!folder) return null;

  const ue4ss = items.find((i) => i.loader === "ue4ss");
  const ue4ssReady = Boolean(ue4ss?.installed && !ue4ss.issue);
  const syncCoreNeedsAction = Boolean(
    syncCore?.enabled && (syncCore.needsUpdate || syncCore.legacyLua || syncCore.folderMismatch)
  );
  const updateCount =
    items.filter((i) => i.updateAvailable).length + (syncCoreNeedsAction ? 1 : 0);
  const issueCount = items.filter((i) => Boolean(i.issue)).length;
  const installedCount =
    items.filter((i) => i.installed).length + (syncCore?.enabled ? 1 : 0);
  const totalCount = (items.length || 4) + 1;
  const rsItem = items.find((i) => i.loader === "runeschema");

  async function toggleSyncCore(enable: boolean) {
    if (busyLoader) return;
    setBusyLoader("rsdwsync");
    setFeedback("");
    setError("");
    try {
      const next = await invoke<typeof syncCore>("set_companion", {
        enabled: enable,
        key: syncCore?.key || "F8",
      });
      setSyncCore(next);
      const ver = next?.cachedVersion || next?.version || "3.0.0";
      setFeedback(
        enable
          ? next?.enabled
            ? `Sync Game Integration (Zero-Tick C++ DLL v${ver}) enabled alongside your Core Mods.`
            : `Sync Game Integration enabled in Settings (cached in AppData v${ver}) — will deploy automatically once UE4SS is installed.`
          : "Sync Game Integration disabled and removed from Mods (cached cleanly in AppData)."
      );
      window.dispatchEvent(new Event("sync-frameworks-changed"));
      onChanged?.();
    } catch (e) {
      setError(cleanErr(e));
    } finally {
      setBusyLoader(null);
    }
  }

  async function updateSyncCoreFromGithub() {
    if (busyLoader) return;
    setBusyLoader("rsdwsync-gh");
    setFeedback("");
    setError("");
    try {
      const res = await invoke<{
        status: NonNullable<typeof syncCore>;
        updatedVersion: string;
        deployedToGame: boolean;
      }>("update_companion_from_github");
      setSyncCore(res.status);
      setFeedback(
        res.deployedToGame
          ? `Sync Game Integration updated to v${res.updatedVersion} from GitHub (AppData + active Mods).`
          : `Sync Game Integration updated to v${res.updatedVersion} from GitHub in AppData cache.`
      );
      window.dispatchEvent(new Event("sync-frameworks-changed"));
      onChanged?.();
    } catch (e) {
      setError(cleanErr(e));
    } finally {
      setBusyLoader(null);
    }
  }

  async function installFramework(
    item: CoreFrameworkUpdateSummary,
    fromArchive = false
  ) {
    if (!folder || busyLoader) return;
    setBusyLoader(item.loader);
    setFeedback("");
    setError("");
    try {
      let archivePath: string | null = null;
      let releaseId: string | null = item.releaseId;
      if (fromArchive) {
        const picked = await open({
          directory: false,
          multiple: false,
          title: `Select ${LABELS[item.loader].name} archive`,
          filters: [{ name: "Framework archive", extensions: ["zip", "7z"] }],
        });
        if (typeof picked !== "string") {
          setBusyLoader(null);
          return;
        }
        archivePath = picked;
        releaseId = null;
      } else if (!releaseId) {
        // Fetch fresh upstream release on demand if cache didn't have one.
        // Try GitHub first for UE4SS, RuneSchema & Settings Menu; seamlessly fall back to Nexus Mods if needed.
        if (item.loader === "modmenu") {
          const rel = await invoke<{ id: string }>("setup_loader_release", {
            loader: item.loader,
            platform,
            github: false,
          });
          releaseId = rel.id;
        } else {
          try {
            const rel = await invoke<{ id: string }>("setup_loader_release", {
              loader: item.loader,
              platform,
              github: true,
            });
            releaseId = rel.id;
          } catch (ghErr) {
            if (item.loader === "settingsmenu" || item.loader === "runeschema") {
              const rel = await invoke<{ id: string }>("setup_loader_release", {
                loader: item.loader,
                platform,
                github: false,
              });
              releaseId = rel.id;
            } else {
              throw ghErr;
            }
          }
        }
      }
      await invoke("install_setup_loader", {
        platform,
        folder,
        loader: item.loader,
        release: releaseId,
        archive: archivePath,
      });
      setFeedback(`${LABELS[item.loader].name} installed and verified.`);
      window.dispatchEvent(new Event("sync-frameworks-changed"));
      await refresh(false);
      onChanged?.();
    } catch (e) {
      setError(cleanErr(e));
    } finally {
      setBusyLoader(null);
    }
  }

  return (
    <section
      id="core-frameworks-panel"
      className={`rounded-xl border transition-colors ${
        updateCount > 0
          ? "border-amber-400/35 bg-amber-400/[.05]"
          : "border-white/[.08] bg-zinc-900/55"
      }`}
    >
      {/* Header Bar */}
      <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5">
        <button
          type="button"
          onClick={() => compact && setExpanded((v) => !v)}
          className={`flex items-center gap-2.5 text-left min-w-0 ${
            compact ? "cursor-pointer" : "cursor-default"
          }`}
        >
          <Box size={15} className="text-amber-300 shrink-0" />
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2 text-xs font-semibold text-zinc-100">
              <span>Core Frameworks</span>
              <span className="text-[10px] font-normal px-1.5 py-0.5 rounded-full bg-white/[.06] text-zinc-400">
                Optional · Built-in
              </span>
              {updateCount > 0 && (
                <span className="inline-flex items-center gap-1 text-[10px] font-semibold px-2 py-0.5 rounded-full bg-amber-400/20 text-amber-200 border border-amber-300/30">
                  <ArrowUpCircle size={11} /> {updateCount} update{updateCount === 1 ? "" : "s"}
                </span>
              )}
              {issueCount > 0 && (
                <span className="inline-flex items-center gap-1 text-[10px] font-semibold px-2 py-0.5 rounded-full bg-rose-500/15 text-rose-200 border border-rose-400/30">
                  <AlertTriangle size={11} /> Needs repair
                </span>
              )}
            </div>
            {compact && !expanded && (
              <div className="flex flex-wrap items-center gap-2 mt-0.5 text-[11px] text-zinc-400">
                {items.map((i) => (
                  <span key={i.loader} className="inline-flex items-center gap-1">
                    <span
                      className={`w-1.5 h-1.5 rounded-full ${
                        i.issue
                          ? "bg-amber-400"
                          : i.installed
                            ? "bg-emerald-400"
                            : "bg-zinc-600"
                      }`}
                    />
                    <span className={i.installed ? "text-zinc-200" : "text-zinc-500"}>
                      {LABELS[i.loader].name}
                      {i.installedVersion ? ` v${i.installedVersion}` : ""}
                    </span>
                  </span>
                ))}
                {syncCore?.enabled && (
                  <span className="inline-flex items-center gap-1">
                    <span
                      className={`w-1.5 h-1.5 rounded-full ${
                        syncCore.legacyLua || syncCore.needsUpdate
                          ? "bg-amber-400"
                          : "bg-emerald-400"
                      }`}
                    />
                    <span className="text-zinc-200">
                      Sync Integration{syncCore.version ? ` v${syncCore.version}` : ""}
                    </span>
                  </span>
                )}
                {rsItem?.rssavesInstalled && (
                  <span className="inline-flex items-center gap-1 text-emerald-300/90">
                    · <Database size={10} /> RSSaves
                    {rsItem.rssavesVersion ? ` v${rsItem.rssavesVersion}` : ""}
                  </span>
                )}
                {!items.length && !loading && (
                  <span>UE4SS, RuneSchema, Settings Menu &amp; Mod Menu (optional)</span>
                )}
              </div>
            )}
          </div>
        </button>

        <div className="flex items-center gap-1.5 shrink-0">
          {rsItem?.installed && onOpenRsSaves && (
            <button
              type="button"
              onClick={onOpenRsSaves}
              className="inline-flex items-center gap-1 rounded-lg border border-emerald-400/25 bg-emerald-500/10 hover:bg-emerald-500/20 px-2.5 py-1 text-[11px] font-medium text-emerald-200"
            >
              <Database size={12} /> RSSaves
            </button>
          )}
          <button
            type="button"
            disabled={loading || !!busyLoader}
            onClick={() => void refresh(true)}
            title="Check latest UE4SS, RuneSchema, Settings Menu & Mod Menu releases"
            className="inline-flex items-center gap-1 rounded-lg border border-white/10 bg-white/[.04] hover:bg-white/[.09] px-2.5 py-1 text-[11px] text-zinc-300 disabled:opacity-45"
          >
            <RefreshCw size={12} className={loading ? "animate-spin" : ""} />
            Check updates
          </button>
          {compact && (
            <button
              type="button"
              onClick={() => setExpanded((v) => !v)}
              aria-expanded={expanded}
              className="inline-flex items-center gap-1 rounded-lg border border-white/10 bg-white/[.04] hover:bg-white/[.09] px-2 py-1 text-[11px] text-zinc-300"
            >
              {expanded ? (
                <>
                  Hide <ChevronUp size={12} />
                </>
              ) : (
                <>
                  Manage ({installedCount}/{totalCount}) <ChevronDown size={12} />
                </>
              )}
            </button>
          )}
        </div>
      </div>

      {/* Expanded Body */}
      {expanded && (
        <div className="border-t border-white/[.07] px-4 py-3 space-y-2.5 text-xs">
          <p className="text-[11px] text-zinc-400 leading-relaxed">
            Sync never forces loaders onto your game. UE4SS, RuneSchema, Settings Menu, and Mod Menu are built in so you can install or update them in one click whenever you want — even with no other mods installed.
          </p>

          {loading && !items.length ? (
            <div className="flex items-center gap-2 py-2 text-zinc-400">
              <Loader2 size={14} className="animate-spin" /> Checking installed frameworks…
            </div>
          ) : (
            <div className="divide-y divide-white/[.06] rounded-lg border border-white/[.08] bg-black/20">
              {items.map((item) => {
                const meta = LABELS[item.loader];
                const Icon =
                  item.loader === "runeschema"
                    ? Puzzle
                    : item.loader === "settingsmenu"
                      ? SlidersHorizontal
                      : item.loader === "modmenu"
                        ? PanelsTopLeft
                        : Box;
                const needsUe4ss = item.loader !== "ue4ss" && !ue4ssReady;
                const isBusy = busyLoader === item.loader;
                const actionLabel = item.issue
                  ? "Repair"
                  : !item.installed
                    ? item.loader === "ue4ss" && item.source === "Bundled"
                      ? "Install (Built-in)"
                      : "Install"
                    : item.updateAvailable
                      ? `Update → v${item.latestVersion}`
                      : "Reinstall";

                return (
                  <div
                    key={item.loader}
                    className="flex flex-wrap items-center justify-between gap-3 px-3.5 py-3 hover:bg-white/[.02] transition-colors"
                  >
                    <div className="flex items-start gap-3 min-w-0 flex-1">
                      <div
                        className={`w-8 h-8 rounded-lg border flex items-center justify-center shrink-0 mt-0.5 ${
                          item.issue
                            ? "border-amber-400/35 bg-amber-400/10 text-amber-300"
                            : item.installed
                              ? "border-emerald-400/30 bg-emerald-500/10 text-emerald-300"
                              : "border-white/10 bg-white/[.03] text-zinc-400"
                        }`}
                      >
                        <Icon size={15} />
                      </div>
                      <div className="min-w-0 flex-1 space-y-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-semibold text-zinc-100">
                            {meta.name}
                          </span>
                          <span
                            className={`text-[10.5px] font-medium ${
                              item.issue
                                ? "text-amber-200"
                                : item.installed
                                  ? "text-emerald-300"
                                  : "text-zinc-500"
                            }`}
                          >
                            {item.issue
                              ? "Incomplete"
                              : item.installed
                                ? `Installed${item.installedVersion ? ` · v${item.installedVersion}` : ""}`
                                : "Not installed"}
                          </span>
                          {item.latestVersion && (
                            <span className="text-[10.5px] text-zinc-400">
                              Latest: v{item.latestVersion} ({item.source})
                            </span>
                          )}
                          {item.loader === "runeschema" && item.installed && (
                            <span
                              className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] border ${
                                item.rssavesInstalled
                                  ? "border-emerald-400/30 bg-emerald-500/10 text-emerald-200"
                                  : "border-white/10 bg-white/[.03] text-zinc-400"
                              }`}
                            >
                              <Database size={10} />
                              {item.rssavesInstalled
                                ? `RSSaves${item.rssavesVersion ? ` v${item.rssavesVersion}` : " ready"}`
                                : "RSSaves supported"}
                            </span>
                          )}
                        </div>
                        <p className="text-[11px] text-zinc-400 leading-relaxed">
                          {item.managed
                            ? "Managed by a deployed profile. Update the source mod in Profiles & Mods."
                            : item.issue
                              ? item.issue
                              : needsUe4ss
                                ? `Install UE4SS first to enable ${meta.name}.`
                                : meta.tagline}
                        </p>
                        {meta.sources.length > 0 && (
                          <div className="flex flex-wrap items-center gap-1.5 pt-0.5 text-[10px]">
                            {meta.sources.map((src) => (
                              <button
                                key={src.url}
                                type="button"
                                onClick={() => void openLink(src.url)}
                                title={src.title}
                                className={`inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 border transition-colors ${
                                  src.tone === "primary"
                                    ? "border-emerald-400/25 bg-emerald-500/10 text-emerald-200 hover:bg-emerald-500/20"
                                    : src.tone === "nexus"
                                      ? "border-white/10 bg-white/[.04] text-zinc-300 hover:text-amber-200 hover:border-amber-400/30"
                                      : "border-white/10 bg-white/[.04] text-zinc-400 hover:text-zinc-200"
                                }`}
                              >
                                {src.label} <ExternalLink size={9} />
                              </button>
                            ))}
                          </div>
                        )}
                      </div>
                    </div>

                    {!item.managed && (
                      <div className="flex items-center gap-1.5 shrink-0">
                        <button
                          type="button"
                          disabled={!!busyLoader || needsUe4ss}
                          onClick={() => void installFramework(item, false)}
                          className={`inline-flex h-8 min-w-[96px] items-center justify-center gap-1.5 rounded-lg px-3 text-[11px] font-medium border transition-colors disabled:opacity-40 ${
                            item.updateAvailable || item.issue || !item.installed
                              ? "border-amber-300/35 bg-amber-400/15 hover:bg-amber-400/25 text-amber-100"
                              : "border-white/10 bg-white/[.04] hover:bg-white/[.09] text-zinc-200"
                          }`}
                        >
                          {isBusy ? (
                            <Loader2 size={12} className="animate-spin" />
                          ) : (
                            <Download size={12} />
                          )}
                          {actionLabel}
                        </button>
                        <button
                          type="button"
                          disabled={!!busyLoader || needsUe4ss}
                          onClick={() => void installFramework(item, true)}
                          title={`Install ${meta.name} from a local ZIP or 7z`}
                          className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-white/10 bg-white/[.04] hover:bg-white/[.09] text-zinc-400 hover:text-zinc-100 disabled:opacity-40"
                        >
                          <FileArchive size={13} />
                        </button>
                      </div>
                    )}
                  </div>
                );
              })}

              {/* Built-in Optional Core Mod: Sync Game Integration (Zero-Tick Native C++ DLL) */}
              {syncCore && (
                <div className="flex flex-wrap items-center justify-between gap-3 px-3.5 py-3 hover:bg-white/[.02] transition-colors">
                  <div className="flex items-start gap-3 min-w-0 flex-1">
                    <div
                      className={`w-8 h-8 rounded-lg border flex items-center justify-center shrink-0 mt-0.5 ${
                        syncCore.legacyLua || syncCore.needsUpdate || syncCore.folderMismatch
                          ? "border-amber-400/35 bg-amber-400/10 text-amber-300"
                          : syncCore.enabled
                            ? "border-emerald-400/30 bg-emerald-500/10 text-emerald-300"
                            : "border-white/10 bg-white/[.03] text-zinc-400"
                      }`}
                    >
                      <Cpu size={15} />
                    </div>
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-semibold text-zinc-100">
                          Sync Game Integration
                        </span>
                        <span className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] font-medium border border-emerald-400/25 bg-emerald-500/10 text-emerald-200">
                          <Shield size={9} /> Core Mod · Zero-Tick C++ DLL
                        </span>
                        <span
                          className={`text-[10.5px] font-medium ${
                            syncCore.legacyLua || syncCore.needsUpdate || syncCore.folderMismatch
                              ? "text-amber-200"
                              : syncCore.enabled
                                ? "text-emerald-300"
                                : "text-zinc-500"
                          }`}
                        >
                          {syncCore.legacyLua
                            ? `Legacy Lua v${syncCore.version ?? "1.x"} detected`
                            : syncCore.enabled
                              ? `Enabled · v${syncCore.version ?? syncCore.cachedVersion ?? "3.0.0"}`
                              : syncCore.preferenceEnabled
                                ? `Queued (AppData v${syncCore.cachedVersion ?? "3.0.0"})`
                                : `Cached in AppData · v${syncCore.cachedVersion ?? "3.0.0"}`}
                        </span>
                      </div>
                      <p className="text-[11px] text-zinc-400 leading-relaxed">
                        {syncCore.legacyLua
                          ? "Old Lua script found in Mods/RSDWSync. Click Upgrade to replace with the zero-tick C++ DLL, or Disable to remove completely."
                          : !ue4ssReady
                            ? "Cached cleanly in AppData. Install UE4SS first (or enable in Settings → Integrations) to deploy alongside Core Mods."
                            : "Built-in, GitHub-updatable zero-tick native DLL cached in AppData. Installed alongside Core Mods when enabled in Settings → Integrations."}
                      </p>
                    </div>
                  </div>

                  <div className="flex items-center gap-1.5 shrink-0">
                    <button
                      type="button"
                      disabled={!!busyLoader}
                      onClick={() => void updateSyncCoreFromGithub()}
                      title="Pull the latest SHA-256 verified Sync Game Integration DLL directly from GitHub into AppData"
                      className="inline-flex h-8 items-center justify-center gap-1 rounded-lg px-2.5 text-[11px] font-medium border border-sky-400/30 bg-sky-500/10 hover:bg-sky-500/20 text-sky-200 transition-colors disabled:opacity-40"
                    >
                      {busyLoader === "rsdwsync-gh" ? (
                        <Loader2 size={12} className="animate-spin" />
                      ) : (
                        <CloudDownload size={12} />
                      )}
                      GitHub
                    </button>
                    {(!syncCore.enabled || syncCore.needsUpdate || syncCore.legacyLua || syncCore.folderMismatch) && (
                      <button
                        type="button"
                        disabled={!!busyLoader || !ue4ssReady}
                        onClick={() => void toggleSyncCore(true)}
                        className="inline-flex h-8 min-w-[96px] items-center justify-center gap-1.5 rounded-lg px-3 text-[11px] font-medium border border-amber-300/35 bg-amber-400/15 hover:bg-amber-400/25 text-amber-100 transition-colors disabled:opacity-40"
                      >
                        {busyLoader === "rsdwsync" ? (
                          <Loader2 size={12} className="animate-spin" />
                        ) : (
                          <Power size={12} />
                        )}
                        {syncCore.legacyLua
                          ? "Upgrade → C++ DLL"
                          : syncCore.enabled
                            ? `Update → v${syncCore.cachedVersion ?? "3.0.0"}`
                            : "Enable"}
                      </button>
                    )}
                    {syncCore.enabled && (
                      <button
                        type="button"
                        disabled={!!busyLoader}
                        onClick={() => void toggleSyncCore(false)}
                        title="Disable and completely remove RSDWSync from the Mods folder (keeps AppData cache)"
                        className="inline-flex h-8 items-center justify-center gap-1 rounded-lg px-2.5 text-[11px] font-medium border border-rose-400/30 bg-rose-500/10 hover:bg-rose-500/20 text-rose-200 transition-colors disabled:opacity-40"
                      >
                        <Trash2 size={12} /> Remove
                      </button>
                    )}
                  </div>
                </div>
              )}
            </div>
          )}

          {feedback && (
            <p role="status" className="flex items-center gap-1.5 text-[11px] text-emerald-300">
              <CheckCircle2 size={13} /> {feedback}
            </p>
          )}
          {error && (
            <p role="alert" className="text-[11px] text-rose-300">
              {error}
            </p>
          )}
        </div>
      )}
    </section>
  );
}
