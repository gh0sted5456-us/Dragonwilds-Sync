import { CURSEFORGE_HUB_URL, ProviderBadge } from "../components/ProviderBadge";
import { useEffect, useMemo, useRef, useState } from "react";
import { usePresenceFocus } from "../lib/presence";
import {
  RefreshCw,
  ExternalLink,
  Server, Play, Pause, Layers, Search, Castle, SlidersHorizontal, PanelsTopLeft, Wrench, Github,
  Download,
  ArrowDownToLine,
  CheckCircle2,
  AlertTriangle,
  ChevronRight,
  FileArchive,
  FolderOpen,
  Users,
  Megaphone,
  Pin,
  Plus,
  Trash2,
  Rss,
  Radio,
  Sparkles,
  Package,
  Flag,
  History,
} from "lucide-react";
import { ReportModModal } from "../components/ReportModModal";
import { ModChangelogModal, type ModChangelogTarget } from "../components/ModChangelogModal";
import type { ReportModContext } from "../lib/reportMod";
import {
  useLauncherUpdateState,
  checkForLauncherUpdate,
  openLauncherUpdate,
  installLauncherUpdate,
} from "../components/LauncherUpdate";
import { hostedWorld } from "../types";
import { openLink } from "../lib/providerLinks";
import { isVerifiedSelfAuthor, useVerifiedAuthor } from "../lib/verifiedAuthor";
import { openUrl } from "@tauri-apps/plugin-opener";
import { api } from "../lib/tauri";
import type {
  CommunityNoteFeed,
  CommunityNoteItem,
  DeploymentManifest,
  GameImportPreview,
  GameInstallation,
  HomeDashboardData,
  NavTab,
  NexusModCard,
  ProfileModEntry,
  ProfileRecord,
} from "../types";

interface HomeViewProps {
  onPlay: () => void;
  serverDirectory?: boolean;
  onHost: () => void;
  onDeploy: () => void;
  direct: boolean;
  activeProfile: ProfileRecord | null;
  activeInstallation: GameInstallation | null;
  profileMods: ProfileModEntry[];
  manifest: DeploymentManifest | null;
  directoryAudit: GameImportPreview | null;
  busy: boolean;
  backgroundSrc: string;
  backgroundName: string;
  backgroundIndex?: number;
  scenicBackgrounds?: { index: number; name: string; src: string }[];
  autoRotateBackground?: boolean;
  onToggleAutoRotateBackground?: () => void;
  onSelectBackground?: (index: number) => void;
  onCycleBackground: () => void;
  homeVisible?: boolean;
  onNavigate: (tab: NavTab) => void;
  onBrowseArchive: () => void;
  onOpenModInBrowser: (mod: NexusModCard) => void;
  onOpenCollection?: (slug: string) => Promise<void>;
}

type FeedTab = "top" | "mods" | "patches" | "launcher" | "community";

const STEAM_NEWS_URL = "https://store.steampowered.com/news/app/1374490";
const EPIC_STORE_URL =
  "https://store.epicgames.com/en-US/browse?q=RuneScape%20Dragonwilds";
const GAMEPASS_URL =
  "https://www.xbox.com/en-us/games/store/runescape-dragonwilds/9P402RWR63H4";
const JAGEX_NEWS_URL = "https://dragonwilds.runescape.com/news";
const NEXUS_HUB_URL =
  "https://www.nexusmods.com/games/runescapedragonwilds/mods?sort=updated";

function formatShortDate(iso: string | null | undefined): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
  });
}

function formatRelativeTime(iso: string | null | undefined): string {
  if (!iso) return "";
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return "";
  const diffMin = Math.floor((Date.now() - ms) / 60000);
  if (diffMin < 1) return "just now";
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  const diffDay = Math.floor(diffHr / 24);
  if (diffDay < 14) return `${diffDay}d ago`;
  return formatShortDate(iso);
}

function formatCompactNum(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`;
  return String(n);
}

function combinedTotalDownloads(mod: NexusModCard): number {
  if (mod.modId < 0) {
    return mod.curseforgeDownloads ?? mod.downloads;
  }
  return mod.downloads + (mod.curseforgeDownloads ?? 0);
}

function cleanMarkdownSummary(raw: string): string {
  return raw
    .replace(/\r?\n+/g, " ")
    .replace(/#{1,6}\s*/g, "")
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/__([^_]+)__/g, "$1")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/(?:^|\s)[-*•]\s+/g, " · ")
    .replace(/\s{2,}/g, " ")
    .replace(/^(?:\s*·\s*)+/, "")
    .trim();
}

import packageInfo from "../../package.json";

export function HomeView({
  onPlay, onHost, onDeploy, direct, serverDirectory,
  activeProfile,
  activeInstallation: activeInst,
  profileMods,
  manifest,
  directoryAudit,
  busy,
  backgroundSrc,
  backgroundName,
  backgroundIndex = 0,
  scenicBackgrounds = [],
  autoRotateBackground = true,
  onToggleAutoRotateBackground,
  onSelectBackground,
  onCycleBackground,
  homeVisible = true,
  onNavigate,
  onBrowseArchive,
  onOpenModInBrowser,
  onOpenCollection,
}: HomeViewProps) {
  const [dashboard, setDashboard] = useState<HomeDashboardData | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [feedTab, setFeedTab] = useState<FeedTab>("top");
  const [loadingCollectionSlug, setLoadingCollectionSlug] = useState<string | null>(null);
  const [collectionError, setCollectionError] = useState("");
  const [reportTarget, setReportTarget] = useState<ReportModContext | null>(null);
  const [changelogTarget, setChangelogTarget] = useState<ModChangelogTarget | null>(null);
  const [changelogCounts, setChangelogCounts] = useState<Record<number, number>>({});
  const [prevBgSrc, setPrevBgSrc] = useState<string | null>(null);
  const [bgFadeIn, setBgFadeIn] = useState(true);
  const [heroControlsHovered, setHeroControlsHovered] = useState(false);
  const lastBgSrcRef = useRef(backgroundSrc);
  const [communityNotes, setCommunityNotes] = useState<CommunityNoteItem[]>([]);
  const [communityNotesLoading, setCommunityNotesLoading] = useState(false);
  const [communityFeeds, setCommunityFeeds] = useState<CommunityNoteFeed[]>([]);
  const [showFeedForm, setShowFeedForm] = useState(false);
  const [feedLabel, setFeedLabel] = useState("");
  const [feedUrl, setFeedUrl] = useState("");
  const [feedError, setFeedError] = useState("");
  const [feedSaving, setFeedSaving] = useState(false);
  const verifiedAuthor = useVerifiedAuthor();
  const launcherUpdate = useLauncherUpdateState();
  usePresenceFocus("home",feedTab==="community"?"community":"home");

  async function loadCommunityNotes() {
    setCommunityNotesLoading(true);
    try {
      const [notes, feeds] = await Promise.all([
        api.getCommunityNotes(),
        api.listCommunityNoteFeeds().catch(() => []),
      ]);
      setCommunityNotes(notes);
      setCommunityFeeds(feeds);
    } catch {
      // graceful offline fallback
    } finally {
      setCommunityNotesLoading(false);
    }
  }

  async function handleAddCommunityFeed(e: React.FormEvent) {
    e.preventDefault();
    if (!feedUrl.trim() || feedSaving) return;
    setFeedSaving(true);
    setFeedError("");
    try {
      const next = [
        ...communityFeeds,
        { id: "", label: feedLabel.trim(), url: feedUrl.trim() },
      ];
      const saved = await api.saveCommunityNoteFeeds(next);
      setCommunityFeeds(saved);
      setFeedLabel("");
      setFeedUrl("");
      setShowFeedForm(false);
      await loadCommunityNotes();
    } catch (err) {
      setFeedError(String(err));
    } finally {
      setFeedSaving(false);
    }
  }

  async function handleRemoveCommunityFeed(id: string) {
    setFeedSaving(true);
    setFeedError("");
    try {
      const saved = await api.saveCommunityNoteFeeds(
        communityFeeds.filter((f) => f.id !== id)
      );
      setCommunityFeeds(saved);
      await loadCommunityNotes();
    } catch (err) {
      setFeedError(String(err));
    } finally {
      setFeedSaving(false);
    }
  }

  async function loadDashboard(force = false) {
    if (force) setRefreshing(true);
    else setLoading(true);
    try {
      const [data] = await Promise.all([
        api.getHomeDashboard(force),
        force ? checkForLauncherUpdate(true) : Promise.resolve(null),
        feedTab === "community" ? loadCommunityNotes() : Promise.resolve(),
      ]);
      setDashboard(data);
      const latestPatch = data?.steamNews?.[0];
      if (latestPatch?.gid) {
        const key = "sync.mobile.lastGamePatchGid";
        const prev = localStorage.getItem(key);
        localStorage.setItem(key, latestPatch.gid);
        if (prev && prev !== latestPatch.gid) {
          void api
            .mobileBridgePublishEvent(
              "game_patch",
              `Dragonwilds Game Update: ${latestPatch.title}`,
              latestPatch.summary?.slice(0, 180) || "New official Dragonwilds patch notes published.",
              "pc"
            )
            .catch(() => {});
        }
      }
    } catch {
      // graceful fallback
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }

  useEffect(() => {
    loadDashboard(false);
  }, []);

  useEffect(() => {
    if (feedTab === "community") {
      void loadCommunityNotes();
    }
  }, [feedTab]);

  // Smooth crossfade whenever the hero artwork changes
  useEffect(() => {
    if (backgroundSrc === lastBgSrcRef.current) return;
    const outgoing = lastBgSrcRef.current;
    lastBgSrcRef.current = backgroundSrc;
    setPrevBgSrc(outgoing);
    setBgFadeIn(false);
    const raf = window.requestAnimationFrame(() => {
      window.requestAnimationFrame(() => setBgFadeIn(true));
    });
    const clear = window.setTimeout(() => setPrevBgSrc(null), 1050);
    return () => {
      window.cancelAnimationFrame(raf);
      window.clearTimeout(clear);
    };
  }, [backgroundSrc]);

  // Gentle automatic rotation of Home scenic artwork when enabled and visible
  const cycleRef = useRef(onCycleBackground);
  cycleRef.current = onCycleBackground;
  useEffect(() => {
    if (!autoRotateBackground || !homeVisible || heroControlsHovered) return;
    const id = window.setInterval(() => {
      if (!document.hidden) cycleRef.current();
    }, 16_000);
    return () => window.clearInterval(id);
  }, [autoRotateBackground, homeVisible, heroControlsHovered]);

  const enabledModCount = useMemo(
    () => profileMods.filter((m) => m.enabled).length,
    [profileMods]
  );

  const dedicated = serverDirectory || (!direct && Boolean(hostedWorld(activeProfile)));
  const isDeployedActive = Boolean(
    manifest &&
      activeProfile &&
      manifest.profileId === activeProfile.id &&
      manifest.platform === activeInst?.platform
  );

  const storeLinks = [
    ["Steam", "https://store.steampowered.com/app/1374490/"],
    ["Epic Games", EPIC_STORE_URL],
    ["Game Pass", GAMEPASS_URL],
  ];

  const discord = dashboard?.discord;
  const installedMods=directoryAudit && [
    ...directoryAudit.ue4ssMods,...directoryAudit.runeschemaMods,...directoryAudit.pakMods
  ].filter(m=>m.enabled).length;
  const count=direct ? installedMods : enabledModCount;
  const setup=!dedicated && !activeInst?.isValid;
  const canPlay=direct || !!activeProfile;
  const action=dedicated ? onHost : setup ? ()=>onNavigate("settings") : onPlay;
  const ActionIcon=dedicated ? Server : setup ? FolderOpen : Play;
  const label=dedicated ? "Manage server" : setup ? "Set up game" : "Play";

  function renderModCard(mod: NexusModCard, rank?: number) {
    const totalDl = combinedTotalDownloads(mod);
    const uniqueDl = mod.uniqueDownloads;
    return (
      <div
        key={`${rank ?? "u"}-${mod.modId}-${mod.curseforgeModId ?? 0}`}
        className="group rounded-xl border border-white/[0.07] bg-black/30 hover:bg-white/[0.05] hover:border-amber-400/35 p-2.5 flex items-center gap-2 transition-all"
      >
        <button
          type="button"
          onClick={() => onOpenModInBrowser(mod)}
          className="text-left flex items-center gap-3 min-w-0 flex-1"
        >
          <div className="relative w-12 h-12 rounded-lg overflow-hidden bg-zinc-900 border border-white/[0.08] shrink-0">
            {mod.pictureUrl ? (
              <img
                src={mod.pictureUrl}
                alt=""
                className="w-full h-full object-cover"
              />
            ) : (
              <div className="w-full h-full flex items-center justify-center">
                <img
                  src="/helpy/icons/nav-items.png"
                  alt=""
                  className="w-5 h-5 opacity-60"
                />
              </div>
            )}
            {rank != null && (
              <span className="absolute top-0.5 left-0.5 rounded bg-black/80 px-1 py-0.5 text-[9px] font-bold text-amber-300 leading-none border border-amber-300/25">
                #{rank}
              </span>
            )}
          </div>
          <div className="min-w-0 flex-1 space-y-0.5">
            <div className="flex items-baseline gap-1.5 min-w-0">
              <span className="text-xs font-medium text-zinc-100 group-hover:text-amber-200 truncate">
                {mod.name}
              </span>
              {mod.author && (() => {
                const isSelf = isVerifiedSelfAuthor(mod.author, verifiedAuthor.username, {
                  nexusModId: mod.modId > 0 ? mod.modId : null,
                  uploaderName: mod.uploaderName,
                  uploaderMemberId: mod.uploaderMemberId,
                  identity: verifiedAuthor,
                });
                return (
                <span
                  className={`text-[10px] truncate shrink-0 max-w-[42%] ${
                    isSelf
                      ? "text-emerald-300/90 font-medium"
                      : "text-zinc-500"
                  }`}
                  title={
                    isSelf
                      ? `By: ${mod.author}${mod.uploaderName && mod.uploaderName.toLowerCase() !== mod.author.toLowerCase() ? ` (${mod.uploaderName})` : ""} · Verified author (your Nexus Mods account)`
                      : `By: ${mod.author}${mod.uploaderName && mod.uploaderName.toLowerCase() !== mod.author.toLowerCase() ? ` (${mod.uploaderName})` : ""}`
                  }
                >
                  By: {mod.author}
                </span>
                );
              })()}
            </div>
            <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[10.5px] text-zinc-400">
              {mod.sources.includes("nexus") && <ProviderBadge provider="nexus" />}
              {mod.sources.includes("curseforge") && <ProviderBadge provider="curseforge" />}
              <span>·</span>
              {uniqueDl != null && (
                <>
                  <span
                    className="inline-flex items-center gap-0.5 text-emerald-300/90"
                    title={`${uniqueDl.toLocaleString()} unique downloads (Nexus)`}
                  >
                    <Users className="w-2.5 h-2.5" />
                    {formatCompactNum(uniqueDl)} unique
                  </span>
                  <span>·</span>
                </>
              )}
              <span
                className="inline-flex items-center gap-0.5 text-sky-300/90"
                title={`${totalDl.toLocaleString()} total downloads${mod.sources.length > 1 ? " (Nexus + CurseForge)" : ""}`}
              >
                <Download className="w-2.5 h-2.5" />
                {formatCompactNum(totalDl)} total
              </span>
              <span>·</span>
              <span>{formatRelativeTime(mod.updatedAt)}</span>
            </div>
          </div>
        </button>
        {changelogCounts[mod.modId] !== 0 && (
          <button
            type="button"
            aria-label={`View changelog for ${mod.name}`}
            title="View update changelog (if provided by the author)"
            onClick={() =>
              setChangelogTarget({
                name: mod.name,
                version: mod.version,
                nexusModId: mod.modId > 0 ? mod.modId : null,
                curseforgeModId:
                  mod.curseforgeModId ?? (mod.modId < 0 ? -mod.modId : null),
                pageUrl: mod.pageUrl,
              })
            }
            className="h-7 px-2 shrink-0 rounded-lg border border-amber-400/30 bg-amber-400/10 hover:bg-amber-400 hover:text-zinc-950 text-amber-200 text-[10.5px] font-semibold inline-flex items-center gap-1 transition-colors"
          >
            <History className="w-3 h-3" />
            <span>Changelog</span>
          </button>
        )}
        <button
          type="button"
          aria-label={`Report ${mod.name}`}
          title="Report this mod (copyright, inappropriate content, malware, or policy violation)"
          onClick={() =>
            setReportTarget({
              modName: mod.name,
              author: mod.author || null,
              version: mod.version || null,
              nexusModId: mod.modId > 0 ? mod.modId : null,
              nexusUrl: mod.modId > 0 ? mod.pageUrl : null,
              curseforgeModId:
                mod.curseforgeModId ?? (mod.modId < 0 ? -mod.modId : null),
              curseforgeUrl:
                mod.curseforgeUrl ?? (mod.modId < 0 ? mod.pageUrl : null),
              pageUrl: mod.pageUrl,
            })
          }
          className="h-7 w-7 shrink-0 rounded-lg border border-transparent hover:border-rose-400/35 bg-white/[.03] hover:bg-rose-500/15 text-zinc-500 hover:text-rose-300 inline-flex items-center justify-center transition-colors"
        >
          <Flag className="w-3.5 h-3.5" />
        </button>
      </div>
    );
  }

  return (
    <div className="launch-home max-w-6xl mx-auto pb-4">
      <section className="launch-stage" aria-label="Game launcher">
        <div className="launch-art">
          {prevBgSrc && (
            <img src={prevBgSrc} alt="" className="launch-backdrop launch-backdrop-prev" />
          )}
          <img
            src={backgroundSrc}
            alt=""
            className="launch-backdrop"
            style={{ opacity: bgFadeIn ? 1 : 0 }}
          />
          <div className="launch-info">
            <h1><img className="launch-wordmark" src="/rsdw/dragonwilds-wordmark.png" alt="RuneScape: Dragonwilds" /></h1>
            <div className="launch-meta">
              {setup ? <span>Choose your game folder to play</span> : <>
                {count!=null && <span>{count} {count===1?"mod":"mods"} {dedicated?"staged":"enabled"}</span>}
                <span>{dedicated ? "Dedicated server" : direct ? "Using game folder" :
                  !activeProfile ? "Choose a profile" : activeProfile.offlineMode ? "Offline play" :
                  isDeployedActive ? "Last deployed profile" : "Deploys on play"}</span>
              </>}
            </div>
            <div className="launch-controls">
              <button type="button" data-pad-start className="play-action"
                disabled={busy || (!setup&&!dedicated&&!canPlay)} onClick={action}
                title={dedicated||setup ? label : direct ? "Play with the current game folder" : "Deploy and play with "+activeProfile?.name}>
                <ActionIcon size={18} fill={label==="Play"?"currentColor":"none"}/>{label}
              </button>
              {!direct&&!dedicated&&!setup&&<button type="button" className="deploy-action"
                onClick={onDeploy} disabled={busy||!activeProfile} title="Apply this profile without starting the game">
                <RefreshCw size={15}/>Deploy
              </button>}
            </div>
            {!dedicated && directoryAudit?.missingGamepassSigs && <button type="button" onClick={()=>onNavigate("profiles")}
              className="flex items-center gap-1.5 text-xs text-amber-200"><AlertTriangle size={13}/>Missing WinGDK signatures</button>}
            {launcherUpdate.offer && (
              <button
                type="button"
                onClick={openLauncherUpdate}
                className="inline-flex items-center gap-1.5 rounded-xl border border-amber-300/30 bg-amber-300/15 backdrop-blur-md px-3.5 py-1.5 text-xs font-medium text-amber-100 hover:bg-amber-300/25 transition-colors"
              >
                <ArrowDownToLine size={13} />
                Update Sync to v{launcherUpdate.offer.version}
              </button>
            )}
          </div>
          <div
            className="hero-art-controls"
            onMouseEnter={() => setHeroControlsHovered(true)}
            onMouseLeave={() => setHeroControlsHovered(false)}
          >
            {scenicBackgrounds.length > 1 && onSelectBackground && (
              <div className="hero-art-dots" role="group" aria-label="Home scenes">
                {scenicBackgrounds.map((bg) => (
                  <button
                    key={bg.index}
                    type="button"
                    className="hero-art-dot"
                    aria-pressed={bg.index === backgroundIndex}
                    aria-label={`Show ${bg.name}`}
                    title={bg.name}
                    onClick={() => onSelectBackground(bg.index)}
                  />
                ))}
              </div>
            )}
            {onToggleAutoRotateBackground && (
              <button
                className="cycle-art"
                type="button"
                aria-pressed={autoRotateBackground}
                onClick={onToggleAutoRotateBackground}
                title={
                  autoRotateBackground
                    ? "Auto-rotate artwork: On (click to pause)"
                    : "Auto-rotate artwork: Paused (click to resume)"
                }
                aria-label={
                  autoRotateBackground ? "Pause artwork rotation" : "Resume artwork rotation"
                }
              >
                {autoRotateBackground ? <Pause size={12} /> : <Play size={12} />}
              </button>
            )}
            <button
              className="cycle-art"
              type="button"
              onClick={onCycleBackground}
              title={`Next scene · ${backgroundName}`}
              aria-label="Next background scene"
            >
              <ChevronRight size={15} />
            </button>
          </div>
        </div>
        <div className="mod-tools">
          <button type="button" onClick={()=>onNavigate("profiles")}><Layers size={16}/>Manage mods</button>
          <button type="button" onClick={()=>onNavigate("nexus")}><Search size={16}/>Browse mods</button>
          <button type="button" disabled={busy} onClick={serverDirectory?onHost:onBrowseArchive}><FileArchive size={16}/>{serverDirectory?"Server files":"Install archive"}</button>
        </div>
      </section>

      <section className="home-feed">
          <div className="home-feed-bar">
            <div role="group" aria-label="News and community" className="home-sections">
              {([
                ["top","Top mods"],["mods","Mod news"],["patches","Patch notes"],["launcher","Updates"],["community","Community"]
              ] as const).map(([id,title])=><button key={id} type="button" aria-pressed={id===feedTab} onClick={()=>setFeedTab(id)}>
                {title}{id==="launcher"&&(launcherUpdate.offer||dashboard?.updateAvailable)&&<span className="size-1.5 rounded-full bg-amber-300"/>}
              </button>)}
            </div>
            <div className="flex items-center gap-3">
              {feedTab !== "launcher" && (
                <button
                  type="button"
                  onClick={() => loadDashboard(true)}
                  disabled={refreshing || loading || (feedTab === "community" && communityNotesLoading)}
                  title={feedTab === "community" ? "Refresh community notes" : "Refresh news & check updates"}
                  aria-label={feedTab === "community" ? "Refresh community notes" : "Refresh news & check updates"}
                  className="home-refresh"
                >
                  <RefreshCw
                    size={14}
                    className={
                      refreshing ||
                      launcherUpdate.checking ||
                      (feedTab === "community" && communityNotesLoading)
                        ? "animate-spin"
                        : ""
                    }
                  />
                </button>
              )}
              {feedTab === "patches" && (
                <button
                  type="button"
                  onClick={() => openUrl(STEAM_NEWS_URL)}
                  className="text-[11px] font-medium text-sky-300 hover:text-sky-200 inline-flex items-center gap-1.5 transition-colors"
                >
                  <img src="/helpy/icons/steam.png" alt="" className="w-3.5 h-3.5" />
                  Steam News
                  <ExternalLink className="w-3 h-3" />
                </button>
              )}
            </div>
          </div>

          <div className={feedTab==="community"?"":"p-4"}>
            {/* TAB 1: STEAM PATCH NOTES */}
            {feedTab === "patches" && (
              <div className="divide-y divide-white/[0.05]">
                {loading && !dashboard ? (
                  <div className="space-y-2.5 p-1">
                    {[0, 1, 2].map((i) => (
                      <div
                        key={i}
                        className="h-16 rounded-xl bg-white/[0.03] animate-pulse"
                      />
                    ))}
                  </div>
                ) : (dashboard?.steamNews?.length ?? 0) === 0 ? (
                  <div className="py-8 text-center text-xs text-zinc-400">
                    Unable to load Steam news right now.
                  </div>
                ) : (
                  dashboard!.steamNews.slice(0, 4).map((item, idx) => (
                    <button
                      key={item.gid || idx}
                      type="button"
                      onClick={() => openUrl(item.url)}
                      className="group w-full text-left py-3 px-2.5 first:pt-1.5 last:pb-1.5 rounded-lg hover:bg-white/[0.04] transition-colors flex items-start justify-between gap-3"
                    >
                      <div className="min-w-0 space-y-1">
                        <div className="flex items-center gap-2 text-[11px] text-zinc-400">
                          {item.isOfficial && (
                            <span className="text-sky-300 font-medium">
                              Official
                            </span>
                          )}
                          <span>{formatShortDate(item.publishedAt)}</span>
                        </div>
                        <div className="text-[13px] font-medium text-zinc-100 group-hover:text-amber-200 transition-colors">
                          {item.title}
                        </div>
                        {item.summary && (
                          <p className="text-xs text-zinc-400 line-clamp-2 leading-relaxed">
                            {item.summary}
                          </p>
                        )}
                      </div>
                      <ExternalLink className="w-3.5 h-3.5 text-zinc-500 group-hover:text-zinc-200 shrink-0 mt-1" />
                    </button>
                  ))
                )}
              </div>
            )}

            {/* TAB 0: TOP 10 POPULAR MODS (MERGED NEXUS + CURSEFORGE) */}
            {feedTab === "top" && (
              <div className="space-y-2.5">
                {loading && !dashboard ? (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                    {[0, 1, 2, 3, 4, 5].map((i) => (
                      <div
                        key={i}
                        className="h-16 rounded-xl bg-white/[0.03] animate-pulse"
                      />
                    ))}
                  </div>
                ) : (dashboard?.topMods?.length ?? 0) === 0 ? (
                  <div className="py-4 text-center text-xs text-zinc-400">
                    {dashboard ? "No popular mods loaded yet." : "Top mods are unavailable offline."}
                  </div>
                ) : (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                    {dashboard!.topMods!.slice(0, 10).map((mod, idx) =>
                      renderModCard(mod, idx + 1)
                    )}
                  </div>
                )}

                <div className="pt-2 border-t border-white/[0.06] flex items-center justify-between gap-4 text-[11px]">
                  <span className="text-zinc-500">
                    Top 10 combined across Nexus Mods &amp; CurseForge (duplicates merged)
                  </span>
                  <div className="flex items-center gap-4 shrink-0">
                    <button
                      type="button"
                      onClick={() => openLink(NEXUS_HUB_URL)}
                      className="text-zinc-300 hover:text-amber-300 inline-flex items-center gap-1.5 transition-colors"
                    >
                      <img src="/helpy/icons/nexus.png" alt="" className="w-3.5 h-3.5" />
                      Nexus Hub
                    </button>
                    <button
                      type="button"
                      onClick={() => api.browseCurseforge(CURSEFORGE_HUB_URL)}
                      className="text-zinc-300 hover:text-orange-300 inline-flex items-center gap-1.5 transition-colors"
                    >
                      <img src="/helpy/icons/curseforge.png" alt="" className="w-3.5 h-3.5" />
                      CurseForge Hub
                    </button>
                  </div>
                </div>
              </div>
            )}

            {/* TAB 2: NEXUS & CURSEFORGE MOD NEWS (RECENTLY UPDATED) */}
            {feedTab === "mods" && (
              <div className="space-y-2.5">
                {loading && !dashboard ? (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                    {[0, 1, 2, 3].map((i) => (
                      <div
                        key={i}
                        className="h-16 rounded-xl bg-white/[0.03] animate-pulse"
                      />
                    ))}
                  </div>
                ) : (dashboard?.modUpdates?.length ?? 0) === 0 ? (
                  <div className="py-4 text-center text-xs text-zinc-400">
                    {dashboard ? "No recent mod updates." : "Mod news is unavailable. Your installed mods are still accessible."}
                  </div>
                ) : (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                    {dashboard!.modUpdates.slice(0, 8).map((mod) =>
                      renderModCard(mod)
                    )}
                  </div>
                )}

                <div className="pt-2 border-t border-white/[0.06] flex items-center justify-end gap-4 text-[11px]">
                  <button
                    type="button"
                    onClick={() => openLink(NEXUS_HUB_URL)}
                    className="text-zinc-300 hover:text-amber-300 inline-flex items-center gap-1.5 transition-colors"
                  >
                    <img
                      src="/helpy/icons/nexus.png"
                      alt=""
                      className="w-3.5 h-3.5"
                    />
                    Nexus Hub
                  </button>
                  <button
                    type="button"
                    onClick={() => api.browseCurseforge(CURSEFORGE_HUB_URL)}
                    className="text-zinc-300 hover:text-orange-300 inline-flex items-center gap-1.5 transition-colors"
                  >
                    <img
                      src="/helpy/icons/curseforge.png"
                      alt=""
                      className="w-3.5 h-3.5"
                    />
                    CurseForge Hub
                  </button>
                </div>
              </div>
            )}

            {/* TAB 3: LAUNCHER UPDATES & NEWS */}
            {feedTab === "launcher" && (
              <div className="space-y-3">
                {/* In-app updater card (no GitHub browser needed) */}
                <div className={`rounded-xl border p-3.5 flex flex-wrap items-center justify-between gap-3 ${
                  launcherUpdate.offer
                    ? "border-amber-300/35 bg-amber-400/[.07]"
                    : "border-white/[0.08] bg-black/25"
                }`}>
                  <div className="min-w-0 flex-1 space-y-1">
                    {launcherUpdate.offer ? (
                      <>
                        <div className="flex items-center gap-2 text-xs font-semibold text-amber-200">
                          <ArrowDownToLine size={14} />
                          <span>
                            Update ready: v{launcherUpdate.offer.current} → v{launcherUpdate.offer.version}
                          </span>
                        </div>
                        <p className="text-[11px] text-zinc-300">
                          {launcherUpdate.offer.installed ? "Windows Installer" : "Portable EXE"} · {(launcherUpdate.offer.size / 1048576).toFixed(1)} MB · SHA-256 verified in app.
                        </p>
                        {launcherUpdate.progress !== null && (
                          <div className="pt-1 space-y-1">
                            <div className="text-[11px] text-amber-200">
                              {launcherUpdate.progress === 100
                                ? "Verifying and restarting…"
                                : `Downloading update… ${launcherUpdate.progress}%`}
                            </div>
                            <progress className="w-full accent-amber-300" max={100} value={launcherUpdate.progress} />
                          </div>
                        )}
                      </>
                    ) : dashboard?.updateAvailable ? (
                      <>
                        <div className="flex items-center gap-2 text-xs font-semibold text-amber-200">
                          <ArrowDownToLine size={14} />
                          <span>New release {dashboard.latestReleaseTag} detected</span>
                        </div>
                        <p className="text-[11px] text-zinc-400">
                          Running v{dashboard.currentVersion}. Click Check now to fetch the verified in-app update package.
                        </p>
                      </>
                    ) : (
                      <>
                        <div className="flex items-center gap-2 text-xs font-semibold text-zinc-100">
                          <CheckCircle2 size={14} className="text-emerald-400" />
                          <span>Up to date · Dragonwilds: Sync v{dashboard?.currentVersion ?? packageInfo.version}</span>
                        </div>
                        <p className="text-[11px] text-zinc-400">
                          Sync checks GitHub automatically every 15 minutes and updates in app when a new release is published.
                          {launcherUpdate.lastChecked ? ` · Last checked ${new Date(launcherUpdate.lastChecked).toLocaleTimeString()}` : ""}
                        </p>
                      </>
                    )}
                    {launcherUpdate.error && (
                      <p role="alert" className="text-[11px] text-rose-300">{launcherUpdate.error}</p>
                    )}
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    {launcherUpdate.offer ? (
                      <button
                        type="button"
                        disabled={busy || launcherUpdate.progress !== null}
                        onClick={() => void installLauncherUpdate(busy)}
                        className="inline-flex items-center gap-1.5 rounded-xl border border-amber-300/30 bg-amber-300/[0.16] hover:bg-amber-300/[0.24] px-3.5 py-2 text-xs font-semibold text-amber-100 disabled:opacity-50"
                      >
                        <ArrowDownToLine size={13} />
                        {launcherUpdate.progress !== null ? "Updating…" : "Update & restart"}
                      </button>
                    ) : (
                      <button
                        type="button"
                        disabled={launcherUpdate.checking}
                        onClick={() => void loadDashboard(true)}
                        className="inline-flex items-center gap-1.5 rounded-xl border border-white/[0.09] bg-white/[.04] hover:bg-white/[.09] px-3.5 py-1.5 text-xs font-medium text-zinc-200 disabled:opacity-50"
                      >
                        <RefreshCw size={12} className={launcherUpdate.checking ? "animate-spin" : ""} />
                        {launcherUpdate.checking ? "Checking…" : "Check for updates"}
                      </button>
                    )}
                  </div>
                </div>

                <div className="divide-y divide-white/[0.05]">
                  {(dashboard?.launcherUpdates?.length ?? 0) === 0 ? (
                    <div className="py-5 text-center text-xs text-zinc-400">
                      Release notes will appear here when published.
                    </div>
                  ) : (
                    dashboard!.launcherUpdates.slice(0, 4).map((rel, idx) => (
                      <div
                        key={`${rel.tag}-${idx}`}
                        className="py-3 px-2.5 first:pt-1.5 last:pb-1.5 rounded-lg hover:bg-white/[0.03] transition-colors flex items-start justify-between gap-3"
                      >
                        <div className="min-w-0 space-y-1">
                          <div className="flex items-center gap-2 text-[11px]">
                            <span className="font-mono text-amber-300">
                              {rel.tag}
                            </span>
                            <span className="text-zinc-400">
                              {formatShortDate(rel.publishedAt)}
                            </span>
                          </div>
                          <div className="text-[13px] font-medium text-zinc-100">
                            {rel.title}
                          </div>
                          {rel.summary && (
                            <p className="text-xs text-zinc-400 line-clamp-2 leading-relaxed">
                              {cleanMarkdownSummary(rel.summary)}
                            </p>
                          )}
                        </div>
                        <button
                          type="button"
                          title="View full notes on GitHub"
                          onClick={() => openUrl(rel.url)}
                          className="text-zinc-500 hover:text-zinc-200 p-1 shrink-0"
                        >
                          <ExternalLink className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    ))
                  )}
                </div>
              </div>
            )}
          </div>
          {feedTab==="community"&&<div className="divide-y divide-white/[0.07]">
          {/* Community Discord Banner */}
          <div className="home-community">
            <img src={discord?.guildIcon || "/helpy/icons/discord.png"} alt="" width="40" height="40" className="rounded-xl border border-white/15 bg-black/30 shrink-0"/>
            <div className="flex-1 min-w-48">
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="font-semibold text-sm text-zinc-100">{discord?.guildName || "Dragonwilds Creative and Sharing Hub"}</h2>
                {discord?.live && (
                  <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-400/25 bg-emerald-400/10 px-2 py-0.5 text-[10.5px] font-medium text-emerald-200">
                    <span className="w-1.5 h-1.5 rounded-full bg-emerald-400" />
                    {discord.onlineCount.toLocaleString()} online · {discord.memberCount.toLocaleString()} members
                  </span>
                )}
              </div>
              {discord?.guildDescription && (
                <p className="mt-1 text-xs text-zinc-300/90 line-clamp-2">{discord.guildDescription}</p>
              )}
            </div>
            <button
              type="button"
              onClick={()=>openUrl(discord?.inviteUrl||"https://discord.gg/bQrVAbA7UC")}
              className="rounded-lg border border-amber-300/35 bg-amber-400/15 hover:bg-amber-400/25 px-3.5 py-2 text-xs font-semibold text-amber-100 transition-colors"
            >
              Join Discord <ExternalLink size={13}/>
            </button>
          </div>

          {/* Server Community Notes & Announcements */}
          <section className="p-5 space-y-3.5" aria-label="Server community notes">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="space-y-0.5">
                <h2 className="text-sm font-semibold text-zinc-100 flex items-center gap-2">
                  <Megaphone size={15} className="text-amber-300" />
                  Server community notes
                  {communityNotes.length > 0 && (
                    <span className="rounded-full bg-white/[0.06] px-2 py-0.5 text-[10.5px] font-mono text-zinc-400">
                      {communityNotes.length}
                    </span>
                  )}
                </h2>
                <p className="text-[11px] text-zinc-400">
                  Live announcements pulled from your synced servers, LAN hosts, hosted worlds, Discord, and subscribed feeds.
                </p>
              </div>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => { setShowFeedForm((v) => !v); setFeedError(""); }}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-amber-300/30 bg-amber-400/10 hover:bg-amber-400/20 px-2.5 py-1.5 text-[11px] font-medium text-amber-200"
                >
                  <Plus size={12} />
                  {showFeedForm ? "Close" : "Add notes feed"}
                </button>
              </div>
            </div>

            {showFeedForm && (
              <div className="rounded-xl border border-white/10 bg-black/30 p-3.5 space-y-3 text-xs">
                <form onSubmit={(e) => void handleAddCommunityFeed(e)} className="grid grid-cols-1 sm:grid-cols-[12rem_1fr_auto] gap-2">
                  <input
                    type="text"
                    value={feedLabel}
                    onChange={(e) => setFeedLabel(e.target.value)}
                    placeholder="Server name (optional)"
                    maxLength={80}
                    className="rounded-lg border border-white/10 bg-zinc-950/80 px-2.5 py-1.5 text-xs text-zinc-100"
                  />
                  <input
                    type="url"
                    required
                    value={feedUrl}
                    onChange={(e) => setFeedUrl(e.target.value)}
                    placeholder="https://… (JSON, Markdown, or RSS community notes URL)"
                    className="rounded-lg border border-white/10 bg-zinc-950/80 px-2.5 py-1.5 text-xs text-zinc-100"
                  />
                  <button
                    type="submit"
                    disabled={feedSaving || !feedUrl.trim()}
                    className="rounded-lg bg-amber-500 hover:bg-amber-400 text-zinc-950 font-semibold px-3 py-1.5 text-xs disabled:opacity-45"
                  >
                    {feedSaving ? "Saving…" : "Subscribe"}
                  </button>
                </form>
                {feedError && <p role="alert" className="text-rose-300 text-[11px]">{feedError}</p>}
                {communityFeeds.length > 0 && (
                  <div className="space-y-1.5 pt-2 border-t border-white/[.07]">
                    <div className="text-[10.5px] uppercase tracking-wider text-zinc-400">Subscribed server feeds</div>
                    {communityFeeds.map((f) => (
                      <div key={f.id} className="flex items-center justify-between gap-2 rounded-lg border border-white/[.07] bg-white/[.02] px-2.5 py-1.5">
                        <div className="min-w-0">
                          <span className="font-medium text-zinc-200">{f.label}</span>
                          <span className="ml-2 text-[11px] text-zinc-500 truncate">{f.url}</span>
                        </div>
                        <button
                          type="button"
                          disabled={feedSaving}
                          onClick={() => void handleRemoveCommunityFeed(f.id)}
                          aria-label={`Remove ${f.label}`}
                          className="p-1 text-zinc-400 hover:text-rose-300 shrink-0"
                        >
                          <Trash2 size={12} />
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}

            {communityNotesLoading && communityNotes.length === 0 ? (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
                {[0, 1].map((i) => (
                  <div key={i} className="h-24 rounded-xl bg-white/[0.03] animate-pulse" />
                ))}
              </div>
            ) : communityNotes.length === 0 ? (
              <div className="rounded-xl border border-dashed border-white/10 bg-black/20 p-4 flex flex-wrap items-center justify-between gap-3 text-xs text-zinc-400">
                <div className="space-y-1 min-w-0 flex-1">
                  <div className="font-medium text-zinc-200">No server community notes yet</div>
                  <p className="text-[11px] text-zinc-400">
                    Join a Sync server, publish notes on your own server&apos;s <strong>Public server card</strong> in Host, or click <strong>Add notes feed</strong> above to follow a server&apos;s announcements URL.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={onHost}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-white/10 bg-white/[.05] hover:bg-white/[.1] px-3 py-1.5 text-xs text-zinc-200 shrink-0"
                >
                  <Server size={13} /> Open Host
                </button>
              </div>
            ) : (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                {communityNotes.map((note) => {
                  const badgeMeta =
                    note.source === "server_live"
                      ? { label: "Synced Server", cls: "border-emerald-400/30 bg-emerald-400/10 text-emerald-200", Icon: Radio }
                      : note.source === "server_lan"
                        ? { label: "LAN Host", cls: "border-sky-400/30 bg-sky-400/10 text-sky-200", Icon: Radio }
                        : note.source === "server_local"
                          ? { label: "Hosted Server", cls: "border-amber-300/30 bg-amber-300/10 text-amber-200", Icon: Server }
                          : note.source === "feed"
                            ? { label: "Server Feed", cls: "border-violet-400/30 bg-violet-400/10 text-violet-200", Icon: Rss }
                            : { label: "Discord", cls: "border-indigo-400/30 bg-indigo-400/10 text-indigo-200", Icon: Megaphone };
                  const BadgeIcon = badgeMeta.Icon;
                  return (
                    <article
                      key={note.id}
                      className={`rounded-xl border p-3.5 flex flex-col gap-2 bg-black/25 ${
                        note.pinned ? "border-amber-300/30" : "border-white/[0.08]"
                      }`}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0 space-y-0.5">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className={`inline-flex items-center gap-1 rounded-md border px-1.5 py-0.5 text-[10px] font-semibold ${badgeMeta.cls}`}>
                              <BadgeIcon size={10} /> {badgeMeta.label}
                            </span>
                            {note.pinned && (
                              <span className="inline-flex items-center gap-0.5 text-[10px] text-amber-300">
                                <Pin size={10} /> Pinned
                              </span>
                            )}
                            {note.publishedAt && (
                              <span className="text-[10.5px] text-zinc-500">
                                {formatRelativeTime(note.publishedAt)}
                              </span>
                            )}
                          </div>
                          <h3 className="text-xs font-semibold text-zinc-100 truncate">
                            {note.serverName}
                            {note.title && note.title !== "Server Community Notes" && note.title !== "Hosted Server Community Notes"
                              ? ` · ${note.title}`
                              : ""}
                          </h3>
                        </div>
                        {note.url && (
                          <button
                            type="button"
                            onClick={() => openUrl(note.url!)}
                            title={`Open ${note.url}`}
                            className="p-1 rounded-md text-zinc-400 hover:text-amber-200 hover:bg-white/[.06] shrink-0"
                          >
                            <ExternalLink size={13} />
                          </button>
                        )}
                      </div>

                      <p className="text-xs text-zinc-300 whitespace-pre-wrap break-words leading-relaxed max-h-36 overflow-y-auto pr-1">
                        {note.body}
                      </p>

                      {(note.worldName || note.gameMode || note.modCount != null || note.rules.length > 0) && (
                        <div className="flex flex-wrap items-center gap-1.5 pt-1.5 border-t border-white/[.06] text-[10.5px] text-zinc-400">
                          {note.worldName && (
                            <span className="rounded bg-white/[.05] px-1.5 py-0.5 text-zinc-200">
                              World: {note.worldName}
                            </span>
                          )}
                          {note.gameMode && (
                            <span className="rounded bg-white/[.05] px-1.5 py-0.5">
                              {note.gameMode}
                            </span>
                          )}
                          {note.modCount != null && (
                            <span className="rounded bg-white/[.05] px-1.5 py-0.5">
                              {note.modCount} {note.modCount === 1 ? "mod" : "mods"}
                            </span>
                          )}
                          {note.rules.slice(0, 3).map((r) => (
                            <span key={r} className="rounded bg-white/[.04] px-1.5 py-0.5 text-zinc-400">
                              {r}
                            </span>
                          ))}
                        </div>
                      )}
                    </article>
                  );
                })}
              </div>
            )}
          </section>

          {/* Recommended Collections */}
          <section className="p-5" aria-label="Recommended collections">
            <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
              <div>
                <h2 className="text-sm font-semibold text-zinc-100 flex items-center gap-2">
                  <Package size={15} className="text-amber-300" />
                  Recommended Collections
                </h2>
                <p className="text-[11px] text-zinc-400 mt-0.5">
                  Curated Dragonwilds mod collections from community creators on Nexus Mods.
                </p>
              </div>
              <button
                type="button"
                onClick={() => openLink("https://www.nexusmods.com/games/runescapedragonwilds/collections")}
                className="inline-flex items-center gap-1.5 rounded-lg border border-white/10 bg-white/[.04] hover:bg-white/[.09] px-2.5 py-1.5 text-[11px] font-medium text-zinc-200"
              >
                All Collections <ExternalLink size={12} />
              </button>
            </div>
            {collectionError && (
              <div className="mb-3 rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-200">
                {collectionError}
              </div>
            )}
            <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
              {[
                {
                  name: "Maxxfilth's Complete Set",
                  author: "Maxxfilth",
                  slug: "dxdk3y",
                  image: "https://media.nexusmods.com/9/2/92cf00d9-695c-4d07-969f-ff494f7511aa.webp",
                  color: "from-amber-900/60 text-amber-200",
                  icon: Layers,
                  description: "76 of Maxxfilth's Dragonwilds mods in one install: info panels, rate sliders, new gameplay, items and base building.",
                },
                {
                  name: "Maxxfilth's Sliders & Tuning",
                  author: "Maxxfilth",
                  slug: "w32fwd",
                  image: "https://media.nexusmods.com/c/0/c0458a90-6a84-44ff-9d98-5614f40bc2c8.webp",
                  color: "from-emerald-900/60 text-emerald-200",
                  icon: SlidersHorizontal,
                  description: "Rate and difficulty mods for XP, gathering, loot, stacks, fishing, movement, raids and durability as pause-menu sliders.",
                },
                {
                  name: "Menu Mods",
                  author: "ModsByTat",
                  slug: "ywcypw",
                  image: "https://media.nexusmods.com/f/1/f1c23308-b9ae-4693-b70e-4e4fc584070a.webp",
                  color: "from-sky-900/60 text-sky-200",
                  icon: PanelsTopLeft,
                  description: "Tats' curated collection of in-game menu mods for RuneScape: Dragonwilds.",
                },
                {
                  name: "Cast While Moving",
                  author: "ModsByTat",
                  slug: "clv2cs",
                  image: "https://media.nexusmods.com/0/8/087412b8-5805-4998-ab39-f8da52b8f456.webp",
                  color: "from-violet-900/60 text-violet-200",
                  icon: Sparkles,
                  description: "Tats' collection of utility spell mods that let you cast spells smoothly while on the move.",
                },
              ].map(({ name, author, slug, image, color, icon: Icon, description }) => (
                <article
                  key={slug}
                  className="relative flex flex-col overflow-hidden rounded-xl border border-white/10 bg-white/[.025] hover:border-amber-200/40 focus-within:border-amber-200 transition-colors"
                >
                  <div className={"relative grid h-28 place-items-center bg-gradient-to-br to-zinc-950 " + color}>
                    <Icon size={44} strokeWidth={1.2} aria-hidden />
                    <img
                      alt=""
                      loading="lazy"
                      referrerPolicy="no-referrer"
                      className="absolute inset-0 h-full w-full object-cover"
                      src={image}
                      onError={(e) => { e.currentTarget.hidden = true; }}
                    />
                    <span className="absolute left-2 top-2 rounded bg-black/85 px-2 py-0.5 text-[10px] font-medium text-amber-100">
                      Collection
                    </span>
                  </div>
                  <div className="flex flex-1 flex-col p-3">
                    <h3 className="text-sm font-semibold text-zinc-100">{name}</h3>
                    <div className="text-[11px] text-amber-200/80 mt-0.5">By {author}</div>
                    <p className="mt-1 flex-1 text-xs leading-5 text-zinc-400">{description}</p>
                    <div className="mt-3 flex flex-wrap items-center gap-2">
                      {onOpenCollection && (
                        <button
                          type="button"
                          disabled={loadingCollectionSlug !== null}
                          onClick={async () => {
                            setLoadingCollectionSlug(slug);
                            setCollectionError("");
                            try {
                              await onOpenCollection(slug);
                            } catch (err) {
                              setCollectionError(String(err));
                            } finally {
                              setLoadingCollectionSlug(null);
                            }
                          }}
                          className="inline-flex items-center gap-1.5 rounded-lg bg-amber-400/90 hover:bg-amber-300 px-2.5 py-1.5 text-[11px] font-semibold text-black disabled:opacity-50 transition-colors"
                        >
                          <ArrowDownToLine size={12} />
                          {loadingCollectionSlug === slug ? "Loading…" : "Open in Sync"}
                        </button>
                      )}
                      <button
                        type="button"
                        aria-label={`${name} by ${author} on Nexus Mods`}
                        onClick={() => openLink(`https://www.nexusmods.com/games/runescapedragonwilds/collections/${slug}`)}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-white/10 bg-white/[.04] hover:bg-white/[.09] px-2.5 py-1.5 text-[11px] font-medium text-amber-200 hover:text-amber-100 transition-colors"
                      >
                        <ProviderBadge provider="nexus" />
                        <span>Nexus</span>
                        <ExternalLink size={11} />
                      </button>
                    </div>
                  </div>
                </article>
              ))}
            </div>
          </section>

          {/* Recommended applications and mods */}
          <section className="p-5" aria-label="Recommended applications and mods">
            <h2 className="mb-3 text-sm font-semibold text-zinc-100">Recommended community tools &amp; mods</h2>
            <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
              {[
                {name:"RSDW Base Builder",icon:Castle,color:"from-amber-900/60 text-amber-200",github:"gh0sted5456-us/RSDWBaseBuilder",image:"1083/1083-1798139135-323640996.png",kind:"Application",description:"Plan a base in 3D and bring it into your world."},
                {name:"RSDW Dev Kit",icon:Wrench,color:"from-violet-900/60 text-violet-200",github:"RSDWArchive/RSDWArchive",image:"238/238-1778739220-1983699602.png",kind:"Application",description:"Create and manage Dragonwilds mods with a dedicated toolkit & RSDW Archives."},
                {name:"Settings Menu",icon:SlidersHorizontal,color:"from-emerald-900/60 text-emerald-200",github:"gh0sted5456-us/RSDW-SettingsMenu",image:"939/939-1795462623-1808925940.png",kind:"Mod",description:"Adjust mod settings and check live status in game."},
                {name:"Mod Menu",icon:PanelsTopLeft,color:"from-sky-900/60 text-sky-200",curse:"/ue4ss-mods/mod-menu",image:"548/548-1792541741-1223789520.jpg",kind:"Mod",description:"Configure supported mods from the pause menu."},
              ].map(({name,image,kind,description,icon:Icon,color,curse,github})=>
                <article key={name} className="relative flex flex-col overflow-hidden rounded-xl border border-white/10 bg-white/[.025] hover:border-amber-200/40 focus-within:border-amber-200 transition-colors">
                  <div className={"relative grid h-28 place-items-center bg-gradient-to-br to-zinc-950 "+color}>
                    <Icon size={48} strokeWidth={1.2} aria-hidden/>
                    <img alt="" loading="lazy" referrerPolicy="no-referrer" className="absolute inset-0 h-full w-full object-cover" src={"https://staticdelivery.nexusmods.com/mods/7597/images/"+image} onError={e=>e.currentTarget.hidden=true}/>
                    <span className="absolute left-2 top-2 rounded bg-black/85 px-2 py-0.5 text-[10px] font-medium text-amber-100">{kind}</span>
                  </div>
                  <div className="flex flex-1 flex-col p-3">
                    <h3 className="text-sm font-semibold">{name}</h3>
                    <p className="mt-1 flex-1 text-xs leading-5 text-zinc-400">{description}</p>
                    <div className="mt-3 flex flex-wrap items-center gap-2">
                      <button type="button" aria-label={name+" on Nexus Mods"} onClick={()=>openLink("https://www.nexusmods.com/runescapedragonwilds/mods/"+image.split("/")[0])}
                        className="after:absolute after:inset-0 hover:text-amber-200"><ProviderBadge provider="nexus"/></button>
                      {curse&&<button type="button" aria-label={name+" on CurseForge"} onClick={()=>openLink(CURSEFORGE_HUB_URL+curse)}
                        className="relative z-10 hover:text-amber-200"><ProviderBadge provider="curseforge"/></button>}
                      {github&&<button type="button" aria-label={name+" on GitHub"} onClick={()=>openLink("https://github.com/"+github)}
                        className="relative z-10 inline-flex items-center gap-1 rounded border border-white/10 bg-white/[.04] px-2 py-0.5 text-[11px] font-medium text-zinc-200 hover:border-amber-200/40 hover:text-amber-200"><Github size={12}/>GitHub</button>}
                    </div>
                  </div>
                </article>)}
            </div>
          </section>
          </div>}
      </section>
      <footer className="home-links">
        <details>
          <summary>Game links</summary>
          <div className="flex flex-wrap gap-4 pt-2">
            {storeLinks.concat([["Jagex news",JAGEX_NEWS_URL]]).map(([name,url])=><button type="button" key={name} onClick={()=>openUrl(url)}>{name}<ExternalLink size={12}/></button>)}
          </div>
        </details>
        <button
          type="button"
          onClick={() => {
            if (launcherUpdate.offer) openLauncherUpdate();
            else {
              setFeedTab("launcher");
              void loadDashboard(true);
            }
          }}
          className={launcherUpdate.offer || dashboard?.updateAvailable ? "text-amber-200" : ""}
        >
          {launcherUpdate.offer ? (
            <>
              <ArrowDownToLine size={12} /> Update to v{launcherUpdate.offer.version}
            </>
          ) : dashboard?.updateAvailable ? (
            <>
              <ArrowDownToLine size={12} /> Update {dashboard.latestReleaseTag}
            </>
          ) : (
            <>Sync v{dashboard?.currentVersion ?? packageInfo.version}</>
          )}
        </button>
      </footer>
      {reportTarget && (
        <ReportModModal
          mod={reportTarget}
          onClose={() => setReportTarget(null)}
        />
      )}
      <ModChangelogModal
        target={changelogTarget}
        onClose={() => setChangelogTarget(null)}
        onLoaded={(count) => {
          if (!changelogTarget) return;
          const id =
            changelogTarget.nexusModId ??
            (changelogTarget.curseforgeModId ? -changelogTarget.curseforgeModId : null);
          if (id !== null) {
            setChangelogCounts((prev) =>
              prev[id] === count ? prev : { ...prev, [id]: count }
            );
          }
        }}
      />
    </div>
  );
}
