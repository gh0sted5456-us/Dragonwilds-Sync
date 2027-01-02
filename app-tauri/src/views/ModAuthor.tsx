import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { BuilderStudio } from "../components/BuilderStudio";
import { FomodBuilder } from "../components/FomodBuilder";
import { ModAuditView, type ModAuditTarget } from "../components/ModAuditView";
import {
  AuthorPublishView,
  buildUnifiedModList,
  renderModStatusPill,
  type WorkspaceTab,
} from "../components/AuthorPublishView";
import { AuthorYouTubeCenterView } from "../components/AuthorYouTubeCenterView";
import { AuthorBugsInbox } from "../components/AuthorBugsInbox";
import { PackageModModal, type PackageModTarget } from "../components/PackageModModal";
import { TopModalDialog } from "../components/TopModalDialog";
import { invoke } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";
import { MoreActions, useItemMenu } from "../components/ItemMenu";
import { confirm as confirmDialog } from "../components/ConfirmationDialog";
import { api } from "../lib/tauri";
import { openLink } from "../lib/providerLinks";
import { ProviderBadge } from "../components/ProviderBadge";
import type { SyncModManifest } from "../lib/syncManifest";
import type {
  AuthorNexusMod,
  AuthorPublishStatus,
  AuthorWorkspaceLink,
  EditOwnedModTarget,
  ModRecord,
  PackageModResult,
} from "../types";
import {
  ArrowLeft,
  ArrowRight,
  Bug,
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  ExternalLink,
  Eye,
  EyeOff,
  FileArchive,
  FileJson2,
  FolderOpen,
  Github,
  Image as ImageIcon,
  KeyRound,
  LayoutGrid,
  LayoutTemplate,
  Package,
  Plus,
  RefreshCw,
  Scale,
  Search,
  Trash2,
  UploadCloud,
  X,
  Youtube,
  Zap,
} from "lucide-react";

type Row = { kind: string; id: string; reason: string; checked: boolean; hits: number; shared: boolean };
type Report = {
  modId: string;
  name: string;
  version: string;
  pinned: boolean;
  scanned: number;
  skipped: number;
  definitions: number;
  ignored: number;
  rows: Row[];
  ticket: string;
  destination?: string;
};

const btn =
  "inline-flex items-center justify-center gap-2 rounded-lg px-3 py-2 text-xs font-medium border border-white/10 bg-white/5 hover:bg-white/10 disabled:opacity-40";
const field =
  "block mt-1 w-full bg-black/30 rounded-lg px-3 py-2 text-xs text-zinc-100 border border-white/10";
const card = "p-5 rounded-xl border border-white/10 bg-zinc-900/70 space-y-4";
function filename(path: string) {
  return path.split(/[\\/]/).pop();
}

export type AuthorTool = "home" | "publish" | "bugs" | "youtube" | "manifest" | "studio" | "quick" | "audit";

type AuthorProps = {
  source: { path: string } | null;
  onSource: (p: string) => void;
  builder: AuthorTool;
  onTool: (v: AuthorTool) => void;
  drop?: string[];
  consume: (paths: string[]) => void;
  send: (file: string) => void;
  visible: boolean;
  openProject: (path: string) => void;
  auditTarget?: ModAuditTarget | null;
  editModTarget?: EditOwnedModTarget | null;
  allMods?: ModRecord[];
  onOpenSettingsAccounts?: () => void;
  onOpenAi?: () => void;
};

const navTools = [
  { id: "home", label: "Mod Home", icon: LayoutGrid },
  { id: "publish", label: "Mod Management", icon: LayoutTemplate },
  { id: "bugs", label: "Bug Triage", icon: Bug },
  { id: "youtube", label: "YouTube Studio", icon: Youtube },
  { id: "studio", label: "FOMOD Builder", icon: FileArchive },
  { id: "quick", label: "Quick Build", icon: Zap },
  { id: "manifest", label: "Save Manifest", icon: FileJson2 },
  { id: "audit", label: "Mod Audit", icon: Scale },
] as const;

export function ModAuthor({
  builder,
  onTool,
  drop,
  consume,
  send,
  visible,
  openProject,
  source,
  onSource,
  auditTarget = null,
  editModTarget = null,
  allMods = [],
  onOpenSettingsAccounts,
  onOpenAi,
}: AuthorProps) {
  const full = builder === "studio";
  const menu = useItemMenu();

  // Shared preview state for Mod Author Home shelf
  const [homeStatus, setHomeStatus] = useState<AuthorPublishStatus | null>(null);
  const [homeNexusMods, setHomeNexusMods] = useState<AuthorNexusMod[]>([]);
  const [homeLinks, setHomeLinks] = useState<AuthorWorkspaceLink[]>([]);
  const [loadingHome, setLoadingHome] = useState(false);
  const [homeModSearch, setHomeModSearch] = useState("");
  const [homeModFilter, setHomeModFilter] = useState<"all" | "needs-cf" | "drafts">("all");
  const [navCollapsedPref, setNavCollapsedPref] = useState<boolean>(() => {
    try {
      return localStorage.getItem("dw_author_nav_collapsed_v1") === "1";
    } catch {
      return false;
    }
  });
  const [inModEditor, setInModEditor] = useState(false);
  const [editorNavOverride, setEditorNavOverride] = useState<boolean | null>(null);
  const isNavCollapsed =
    builder === "publish" && inModEditor
      ? editorNavOverride ?? true
      : navCollapsedPref;
  const toggleTopNav = useCallback(() => {
    if (builder === "publish" && inModEditor) {
      setEditorNavOverride((prev) => !(prev ?? true));
      return;
    }
    setNavCollapsedPref((prev) => {
      const next = !prev;
      try {
        localStorage.setItem("dw_author_nav_collapsed_v1", next ? "1" : "0");
      } catch {}
      return next;
    });
  }, [builder, inModEditor]);
  const handleManagementViewChange = useCallback((view: "inventory" | "editor") => {
    setInModEditor(view === "editor");
    setEditorNavOverride(null);
  }, []);

  const [selectedModKey, setSelectedModKey] = useState<string | null>(null);
  const [selectedWorkspaceTab, setSelectedWorkspaceTab] =
    useState<WorkspaceTab>("page");
  const [homePackagePickerOpen, setHomePackagePickerOpen] = useState(false);
  const [homePackageTarget, setHomePackageTarget] = useState<PackageModTarget | null>(null);
  const [handedPackaged, setHandedPackaged] = useState<{
    result: PackageModResult;
    manifest: SyncModManifest;
  } | null>(null);

  const loadHomeData = useCallback(async () => {
    setLoadingHome(true);
    try {
      const [st, links] = await Promise.all([
        api.authorPublishStatus().catch(() => null),
        api.authorListWorkspaceLinks().catch(() => []),
      ]);
      setHomeStatus(st);
      setHomeLinks(links);
      if (st?.nexusConfigured) {
        const mods = await api.authorListNexusMods(true).catch(() => []);
        setHomeNexusMods(mods);
      } else {
        setHomeNexusMods([]);
      }
    } finally {
      setLoadingHome(false);
    }
  }, []);

  const handleConsumeInitialPackaged = useCallback(() => {
    setHandedPackaged(null);
  }, []);

  const handleAuthorDataChanged = useCallback(
    ({
      status,
      nexusMods,
      links,
    }: {
      status: AuthorPublishStatus | null;
      nexusMods: AuthorNexusMod[];
      links: AuthorWorkspaceLink[];
    }) => {
      setHomeStatus(status);
      setHomeNexusMods(nexusMods);
      setHomeLinks(links);
    },
    []
  );

  useEffect(() => {
    void loadHomeData();
  }, [loadHomeData]);

  const unifiedMods = useMemo(
    () => buildUnifiedModList(homeNexusMods, homeLinks),
    [homeNexusMods, homeLinks]
  );

  const portingStats = useMemo(() => {
    const nexusTotal = unifiedMods.filter((m) => m.nexusModId).length;
    const portedBoth = unifiedMods.filter((m) => m.nexusModId && m.curseforgeProjectId).length;
    const firstUnported = unifiedMods.find((m) => m.nexusModId && !m.curseforgeProjectId) ?? null;
    return { nexusTotal, portedBoth, firstUnported };
  }, [unifiedMods]);

  const homeFilteredMods = useMemo(() => {
    const q = homeModSearch.trim().toLowerCase();
    return unifiedMods.filter((m) => {
      if (homeModFilter === "needs-cf" && (!m.nexusModId || m.curseforgeProjectId)) return false;
      if (homeModFilter === "drafts" && m.status !== "not_published") return false;
      if (!q) return true;
      return (
        m.name.toLowerCase().includes(q) ||
        String(m.nexusModId ?? "").includes(q) ||
        String(m.curseforgeProjectId ?? "").includes(q)
      );
    });
  }, [unifiedMods, homeModSearch, homeModFilter]);

  const openModInManager = (key: string, tab: WorkspaceTab = "page") => {
    setSelectedModKey(key);
    setSelectedWorkspaceTab(tab);
    onTool("publish");
  };

  const nav = navTools.map(({ id, label, icon: Icon }) => (
    <button
      key={id}
      aria-pressed={builder === id}
      onClick={() => onTool(id)}
      className="flex items-center gap-2 rounded-lg text-left px-3 py-2 hover:bg-white/5 aria-pressed:bg-amber-400/10 aria-pressed:text-amber-200"
    >
      <Icon size={14} />
      {label}
    </button>
  ));

  return (
    <div className="author-area">
      {/* Collapsible navigation bar when inside a tool (auto-collapses in Mod Editor for max editing space) */}
      {!full && builder !== "home" && (
        isNavCollapsed ? (
          <div className="flex items-center justify-between gap-2 px-4 pt-2 pb-1">
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => onTool("home")}
                className="inline-flex h-7 items-center gap-1 rounded-lg px-2.5 text-[11px] font-medium text-zinc-400 bg-white/[.03] border border-white/[.07] hover:bg-white/[.08] hover:text-zinc-100 transition-colors"
                title="Back to Mod Author Home"
              >
                <ArrowLeft size={12} />
                Home
              </button>
              <button
                type="button"
                onClick={toggleTopNav}
                className="inline-flex h-7 items-center gap-1 rounded-lg px-2.5 text-[11px] font-medium text-zinc-300 bg-white/[.03] border border-white/[.08] hover:bg-white/[.08] hover:text-zinc-100 transition-colors"
                title="Expand Mod Author navigation bar"
              >
                <ChevronDown size={12} />
                Author Nav
              </button>
            </div>
          </div>
        ) : (
          <nav aria-label="Mod Author" className="author-tabs">
            <button
              type="button"
              onClick={() => onTool("home")}
              className="inline-flex h-8 items-center justify-center gap-1.5 rounded-xl px-3 text-xs font-medium whitespace-nowrap text-zinc-300 bg-white/[.04] border border-white/[.08] hover:bg-white/[.08] hover:text-zinc-100"
            >
              <ArrowLeft size={13} />
              Home
            </button>
            <span className="h-4 w-px bg-white/[.08] mx-1 shrink-0" />
            {navTools
              .filter((t) => t.id !== "home")
              .map(({ id, label, icon: Icon }) => (
                <button
                  key={id}
                  aria-pressed={builder === id}
                  onClick={() => onTool(id)}
                  className="inline-flex h-8 items-center justify-center gap-1.5 rounded-xl px-3 text-xs font-medium whitespace-nowrap text-zinc-400 hover:text-zinc-100 hover:bg-white/[.05] aria-pressed:bg-amber-300/[.13] aria-pressed:text-amber-100 aria-pressed:border aria-pressed:border-amber-300/25 border border-transparent"
                >
                  <Icon size={13.5} />
                  {label}
                </button>
              ))}
            <button
              type="button"
              onClick={toggleTopNav}
              title="Collapse Mod Author navigation bar"
              aria-label="Collapse Mod Author navigation bar"
              className="ml-auto inline-flex h-8 items-center justify-center gap-1 rounded-xl px-2.5 text-[11px] font-medium whitespace-nowrap text-zinc-400 hover:text-zinc-100 hover:bg-white/[.06] border border-transparent hover:border-white/[.08] transition-colors"
            >
              <ChevronUp size={13} />
              Collapse
            </button>
          </nav>
        )
      )}

      {/* Fullscreen FOMOD Builder Studio */}
      <div hidden={!full} className="min-h-0 flex-1">
        <BuilderStudio
          nav={nav}
          visible={full && visible}
          drop={full ? drop : undefined}
          consume={consume}
          send={send}
        />
      </div>

      {/* Main Scrollable Author Area */}
      <div hidden={full} className="author-secondary">
        <div
          className={
            builder === "publish" || builder === "bugs" || builder === "audit" || builder === "home" || builder === "youtube"
              ? "max-w-7xl mx-auto"
              : "max-w-5xl mx-auto"
          }
        >
          {/* ==================== MOD AUTHOR HOME (TILE HUB) ==================== */}
          <div hidden={builder !== "home"} className="space-y-6 pb-8">
            {/* Header */}
            <header className="flex flex-wrap items-center justify-between gap-4">
              <div>
                <h1 className="text-xl font-bold text-zinc-100 tracking-tight">
                  Mod Author Home
                </h1>
                <p className="text-xs text-zinc-400 mt-1">
                  Edit your Nexus &amp; CurseForge mod pages internally, manage galleries and templates, package builds, and run author tools.
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2 text-[11px]">
                <span
                  className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full border ${
                    homeStatus?.nexusConfigured
                      ? "border-emerald-400/30 bg-emerald-500/10 text-emerald-300"
                      : "border-white/10 bg-white/[.03] text-zinc-400"
                  }`}
                >
                  <ProviderBadge provider="nexus" iconOnly />
                  Nexus{homeStatus?.nexusUsername ? ` · ${homeStatus.nexusUsername}` : ""}
                </span>
                <span
                  className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full border ${
                    homeStatus?.curseforgeCoreConfigured
                      ? "border-orange-400/30 bg-orange-500/10 text-orange-300"
                      : "border-white/10 bg-white/[.03] text-zinc-400"
                  }`}
                >
                  <ProviderBadge provider="curseforge" iconOnly />
                  CF Catalog
                </span>
                <span
                  className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full border ${
                    homeStatus?.curseforgeAuthorConfigured
                      ? "border-emerald-400/30 bg-emerald-500/10 text-emerald-300"
                      : "border-white/10 bg-white/[.03] text-zinc-400"
                  }`}
                >
                  <ProviderBadge provider="curseforge" iconOnly />
                  CF Author
                </span>
                <span
                  className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full border ${
                    homeStatus?.githubConfigured
                      ? "border-sky-400/30 bg-sky-500/10 text-sky-300"
                      : "border-white/10 bg-white/[.03] text-zinc-400"
                  }`}
                >
                  <Github size={12} />
                  GitHub{homeStatus?.githubUsername ? ` · @${homeStatus.githubUsername}` : ""}
                </span>
                {onOpenSettingsAccounts && (
                  <button type="button" className={btn} onClick={onOpenSettingsAccounts}>
                    <KeyRound size={13} /> Manage Connections
                  </button>
                )}
              </div>
            </header>

            {/* Author Tools Tile Grid */}
            <section className="grid sm:grid-cols-2 lg:grid-cols-3 gap-4">
              {/* Tile 1: Mod Page Management (Primary Featured Tile) */}
              <button
                type="button"
                onClick={() => onTool("publish")}
                className="group text-left rounded-2xl border border-amber-400/30 bg-gradient-to-br from-amber-500/[.12] via-zinc-900/90 to-zinc-900/90 p-5 hover:border-amber-300/60 hover:bg-amber-500/[.15] transition-all flex flex-col justify-between gap-4"
              >
                <div className="flex items-start justify-between gap-3">
                  <div className="w-11 h-11 rounded-xl bg-amber-400/15 border border-amber-400/35 flex items-center justify-center text-amber-300">
                    <LayoutTemplate size={22} />
                  </div>
                  <span className="px-2.5 py-0.5 rounded-full text-[10px] font-semibold bg-amber-400/15 text-amber-200 border border-amber-400/30">
                    {unifiedMods.length} mod{unifiedMods.length === 1 ? "" : "s"}
                  </span>
                </div>
                <div className="space-y-1">
                  <h2 className="text-sm font-semibold text-zinc-50 flex items-center justify-between">
                    Mod Management &amp; Pages
                    <ArrowRight
                      size={15}
                      className="text-amber-300 opacity-70 group-hover:translate-x-0.5 group-hover:opacity-100 transition-all"
                    />
                  </h2>
                  <p className="text-xs text-zinc-300 leading-relaxed">
                    Edit Nexus BBCode &amp; CurseForge HTML side-by-side, convert &amp; copy across platforms, pull galleries for unreleased drafts, save templates, and publish releases.
                  </p>
                </div>
              </button>

              {/* Tile 2: YouTube Studio Center */}
              <button
                type="button"
                onClick={() => onTool("youtube")}
                className="group text-left rounded-2xl border border-red-400/25 bg-gradient-to-br from-red-500/[.09] via-zinc-900/90 to-zinc-900/90 p-5 hover:border-red-400/50 hover:bg-red-500/[.12] transition-all flex flex-col justify-between gap-4"
              >
                <div className="w-11 h-11 rounded-xl bg-red-500/15 border border-red-400/35 flex items-center justify-center text-red-400">
                  <Youtube size={22} />
                </div>
                <div className="space-y-1">
                  <h2 className="text-sm font-semibold text-zinc-100 flex items-center justify-between">
                    YouTube Studio Center
                    <ArrowRight
                      size={15}
                      className="text-red-400/80 group-hover:translate-x-0.5 group-hover:text-red-300 transition-all"
                    />
                  </h2>
                  <p className="text-xs text-zinc-400 leading-relaxed">
                    Link your YouTube channel, build showcase upload packs with Nexus/CF links, launch YouTube Studio uploads, and attach videos to mod pages.
                  </p>
                </div>
              </button>

              {/* Tile 3: FOMOD Builder */}
              <button
                type="button"
                onClick={() => onTool("studio")}
                className="group text-left rounded-2xl border border-white/10 bg-zinc-900/75 p-5 hover:border-amber-400/35 hover:bg-zinc-900 transition-all flex flex-col justify-between gap-4"
              >
                <div className="w-11 h-11 rounded-xl bg-sky-500/15 border border-sky-400/30 flex items-center justify-center text-sky-300">
                  <FileArchive size={22} />
                </div>
                <div className="space-y-1">
                  <h2 className="text-sm font-semibold text-zinc-100 flex items-center justify-between">
                    FOMOD Builder Studio
                    <ArrowRight
                      size={15}
                      className="text-zinc-500 group-hover:text-amber-300 group-hover:translate-x-0.5 transition-all"
                    />
                  </h2>
                  <p className="text-xs text-zinc-400 leading-relaxed">
                    Visual multi-step installer studio with mod-search requirements, presets, conditional flags, and interactive install preview.
                  </p>
                </div>
              </button>

              {/* Tile 3: Mod Audit */}
              <button
                type="button"
                onClick={() => onTool("audit")}
                className="group text-left rounded-2xl border border-white/10 bg-zinc-900/75 p-5 hover:border-amber-400/35 hover:bg-zinc-900 transition-all flex flex-col justify-between gap-4"
              >
                <div className="w-11 h-11 rounded-xl bg-rose-500/15 border border-rose-400/30 flex items-center justify-center text-rose-300">
                  <Scale size={22} />
                </div>
                <div className="space-y-1">
                  <h2 className="text-sm font-semibold text-zinc-100 flex items-center justify-between">
                    Mod Audit &amp; Similarity
                    <ArrowRight
                      size={15}
                      className="text-zinc-500 group-hover:text-amber-300 group-hover:translate-x-0.5 transition-all"
                    />
                  </h2>
                  <p className="text-xs text-zinc-400 leading-relaxed">
                    Side-by-side forensic audit of PAKs, Blueprints, save IDs, and asset hashes with similarity scoring and exportable reports.
                  </p>
                </div>
              </button>

              {/* Tile 4: Package Installed Mod */}
              <button
                type="button"
                onClick={() => setHomePackagePickerOpen(true)}
                className="group text-left rounded-2xl border border-white/10 bg-zinc-900/75 p-5 hover:border-amber-400/35 hover:bg-zinc-900 transition-all flex flex-col justify-between gap-4"
              >
                <div className="flex items-start justify-between">
                  <div className="w-11 h-11 rounded-xl bg-emerald-500/15 border border-emerald-400/30 flex items-center justify-center text-emerald-300">
                    <Package size={22} />
                  </div>
                  <span className="text-[10px] text-zinc-400">
                    {allMods.length} installed
                  </span>
                </div>
                <div className="space-y-1">
                  <h2 className="text-sm font-semibold text-zinc-100 flex items-center justify-between">
                    Package &amp; Sterilize Mod
                    <ArrowRight
                      size={15}
                      className="text-zinc-500 group-hover:text-amber-300 group-hover:translate-x-0.5 transition-all"
                    />
                  </h2>
                  <p className="text-xs text-zinc-400 leading-relaxed">
                    Ship any tested mod straight from your load order—strips logs/paths, bundles licenses &amp; dragonwilds-sync.json, and sends to Publisher.
                  </p>
                </div>
              </button>

              {/* Tile 5: Quick Build */}
              <button
                type="button"
                onClick={() => onTool("quick")}
                className="group text-left rounded-2xl border border-white/10 bg-zinc-900/75 p-5 hover:border-amber-400/35 hover:bg-zinc-900 transition-all flex flex-col justify-between gap-4"
              >
                <div className="w-11 h-11 rounded-xl bg-violet-500/15 border border-violet-400/30 flex items-center justify-center text-violet-300">
                  <Zap size={22} />
                </div>
                <div className="space-y-1">
                  <h2 className="text-sm font-semibold text-zinc-100 flex items-center justify-between">
                    Quick Build
                    <ArrowRight
                      size={15}
                      className="text-zinc-500 group-hover:text-amber-300 group-hover:translate-x-0.5 transition-all"
                    />
                  </h2>
                  <p className="text-xs text-zinc-400 leading-relaxed">
                    Fast single-screen packager for straightforward mod archives and quick FOMOD setup without opening the full studio.
                  </p>
                </div>
              </button>

              {/* Tile 6: Save Manifest */}
              <button
                type="button"
                onClick={() => onTool("manifest")}
                className="group text-left rounded-2xl border border-white/10 bg-zinc-900/75 p-5 hover:border-amber-400/35 hover:bg-zinc-900 transition-all flex flex-col justify-between gap-4"
              >
                <div className="w-11 h-11 rounded-xl bg-teal-500/15 border border-teal-400/30 flex items-center justify-center text-teal-300">
                  <FileJson2 size={22} />
                </div>
                <div className="space-y-1">
                  <h2 className="text-sm font-semibold text-zinc-100 flex items-center justify-between">
                    Save Manifest Builder
                    <ArrowRight
                      size={15}
                      className="text-zinc-500 group-hover:text-amber-300 group-hover:translate-x-0.5 transition-all"
                    />
                  </h2>
                  <p className="text-xs text-zinc-400 leading-relaxed">
                    Diff local before/after saves and export clean dragonwilds-sync.json persistence ID manifests for safe save cleanup.
                  </p>
                </div>
              </button>
            </section>

            {/* Cross-Platform Porting Progress Banner */}
            {portingStats.nexusTotal > 0 && (
              <section className="rounded-xl border border-white/10 bg-zinc-900/75 px-4 py-3 flex flex-wrap items-center justify-between gap-4">
                <div className="space-y-1.5 flex-1 min-w-[240px]">
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-semibold text-zinc-100">
                      Nexus → CurseForge Catalog Parity
                    </span>
                    <span className="text-amber-300 font-semibold">
                      {portingStats.portedBoth} / {portingStats.nexusTotal} ported
                    </span>
                  </div>
                  <div className="h-1.5 rounded-full bg-white/10 overflow-hidden">
                    <div
                      className={`h-full transition-all ${
                        portingStats.portedBoth === portingStats.nexusTotal
                          ? "bg-emerald-400"
                          : "bg-amber-400"
                      }`}
                      style={{
                        width: `${Math.max(
                          4,
                          Math.round((portingStats.portedBoth / portingStats.nexusTotal) * 100)
                        )}%`,
                      }}
                    />
                  </div>
                </div>
                {portingStats.firstUnported && (
                  <button
                    type="button"
                    className="inline-flex items-center gap-1.5 rounded-lg px-3 py-2 text-xs font-semibold bg-amber-400 hover:bg-amber-300 text-zinc-950 shrink-0"
                    onClick={() => openModInManager(portingStats.firstUnported!.key, "page")}
                  >
                    Port Next: {portingStats.firstUnported.name} <ArrowRight size={13} />
                  </button>
                )}
              </section>
            )}

            {/* Your Mod Pages Quick-Launch Shelf */}
            <section className={card}>
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h2 className="text-sm font-semibold text-zinc-100">
                    Your Mod Pages ({homeFilteredMods.length}
                    {homeFilteredMods.length !== unifiedMods.length
                      ? ` of ${unifiedMods.length}`
                      : ""}
                    )
                  </h2>
                  <p className="text-xs text-zinc-400 mt-0.5">
                    Click any mod to edit its Nexus &amp; CurseForge pages (Code left · Preview right), pull gallery images, or publish updates.
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <div className="relative">
                    <Search size={12} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-zinc-500" />
                    <input
                      className="rounded-lg bg-black/35 border border-white/10 pl-7 pr-2.5 py-1.5 text-xs text-zinc-100 placeholder:text-zinc-500 w-44"
                      placeholder="Search your mods…"
                      value={homeModSearch}
                      onChange={(e) => setHomeModSearch(e.target.value)}
                    />
                  </div>
                  <div className="flex items-center gap-0.5 rounded-lg border border-white/10 bg-black/35 p-0.5 text-[11px]">
                    {(
                      [
                        { id: "all", label: "All" },
                        { id: "needs-cf", label: "Needs CF" },
                        { id: "drafts", label: "Drafts" },
                      ] as const
                    ).map((f) => (
                      <button
                        key={f.id}
                        type="button"
                        onClick={() => setHomeModFilter(f.id)}
                        className={`px-2 py-1 rounded-md ${
                          homeModFilter === f.id
                            ? "bg-amber-400/20 text-amber-200 font-medium"
                            : "text-zinc-400 hover:text-zinc-200"
                        }`}
                      >
                        {f.label}
                      </button>
                    ))}
                  </div>
                  <button
                    type="button"
                    className={btn}
                    onClick={() =>
                      openLink("https://www.nexusmods.com/runescapedragonwilds/mods/add")
                    }
                  >
                    <Plus size={13} /> New Draft
                  </button>
                  <button
                    type="button"
                    className={btn}
                    disabled={loadingHome}
                    onClick={() => void loadHomeData()}
                  >
                    <RefreshCw size={13} className={loadingHome ? "animate-spin" : ""} />
                    Refresh
                  </button>
                </div>
              </div>

              {homeFilteredMods.length === 0 ? (
                <div className="rounded-xl border border-dashed border-white/15 bg-black/20 p-6 text-center space-y-2">
                  <p className="text-xs text-zinc-300">
                    {unifiedMods.length > 0
                      ? "No mods match this filter."
                      : homeStatus?.nexusConfigured
                        ? "No Dragonwilds mods found on your Nexus account yet. Start a draft above or open Mod Management to add a CurseForge project."
                        : "Connect your Nexus or CurseForge API key in Manage Connections to load your mod pages right here."}
                  </p>
                  <div className="flex justify-center gap-2">
                    <button
                      type="button"
                      className="inline-flex items-center gap-1.5 rounded-lg px-3.5 py-2 text-xs font-semibold bg-amber-400 hover:bg-amber-300 text-zinc-950"
                      onClick={() => onTool("publish")}
                    >
                      <LayoutTemplate size={13} /> Open Mod Management <ArrowRight size={13} />
                    </button>
                  </div>
                </div>
              ) : (
                <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-3">
                  {homeFilteredMods.map((m) => {
                    const hasNexus = Boolean(m.nexusModId || m.nexusV3Id);
                    const modDomain = m.nexusDomain || "runescapedragonwilds";
                    const nexusUrl =
                      m.nexusMod?.pageUrl ||
                      (m.nexusModId
                        ? `https://www.nexusmods.com/${modDomain}/mods/${m.nexusModId}`
                        : null);
                    const nexusEditUrl = m.nexusModId
                      ? `https://www.nexusmods.com/${modDomain}/mods/edit/?id=${m.nexusModId}&step=details`
                      : null;
                    const cfUrl = m.curseforgeProjectId
                      ? `https://www.curseforge.com/projects/${m.curseforgeProjectId}`
                      : null;
                    const st = (m.status || "").toLowerCase();
                    const openBugs = m.nexusMod?.openBugCount ?? 0;

                    return (
                      <div
                        key={m.key}
                        {...menu(m.name, [
                          {
                            label: "Edit Mod Page",
                            icon: LayoutTemplate,
                            run: () => openModInManager(m.key, "page"),
                          },
                          {
                            label: "Upload & Manage Files",
                            icon: UploadCloud,
                            run: () => openModInManager(m.key, "publish"),
                          },
                          hasNexus && {
                            label: openBugs > 0 ? `View Open Bugs (${openBugs})` : "View Bug Reports",
                            icon: Bug,
                            run: () => openModInManager(m.key, "bugs"),
                          },
                          hasNexus && {
                            label:
                              st === "hidden"
                                ? "Unhide Mod on Nexus…"
                                : st === "not_published" || st === "unpublished"
                                  ? "Publish Draft on Nexus…"
                                  : "Hide Mod on Nexus…",
                            icon: st === "hidden" || st === "not_published" ? Eye : EyeOff,
                            dividerBefore: true,
                            run: () => {
                              if ((st === "not_published" || st === "unpublished") && m.nexusModId) {
                                openLink(
                                  `https://www.nexusmods.com/${modDomain}/mods/edit/?id=${m.nexusModId}&step=publish`
                                );
                              } else if (nexusUrl) {
                                openLink(nexusUrl);
                              }
                            },
                          },
                          nexusUrl
                            ? {
                                label: "Open Live Nexus Page",
                                icon: ExternalLink,
                                run: () => openLink(nexusUrl),
                              }
                            : false,
                          cfUrl
                            ? {
                                label: "Open CurseForge Project",
                                icon: ExternalLink,
                                run: () => openLink(cfUrl),
                              }
                            : false,
                          (nexusUrl || cfUrl)
                            ? {
                                label: "Copy Mod URL",
                                icon: Copy,
                                run: () => void navigator.clipboard.writeText(nexusUrl || cfUrl || ""),
                              }
                            : false,
                          !hasNexus
                            ? {
                                label: "Delete Project from Sync",
                                icon: Trash2,
                                danger: true,
                                dividerBefore: true,
                                run: async () => {
                                  const ok = await confirmDialog(
                                    `Delete local project “${m.name}” from Sync?`,
                                    {
                                      title: `Delete “${m.name}”?`,
                                      kind: "warning",
                                      okLabel: "Delete project",
                                    }
                                  );
                                  if (!ok) return;
                                  const updated = await api.authorDeleteWorkspaceLink(m.key);
                                  setHomeLinks(updated);
                                },
                              }
                            : {
                                label: "Delete / Archive on Nexus…",
                                icon: Trash2,
                                danger: true,
                                dividerBefore: true,
                                run: async () => {
                                  const ok = await confirmDialog(
                                    `Nexus Mods requires confirming deletion or archival on the website. Open Nexus management for “${m.name}”?`,
                                    {
                                      title: `Delete / Archive “${m.name}” on Nexus?`,
                                      kind: "warning",
                                      okLabel: "Open Nexus Manage",
                                    }
                                  );
                                  if (!ok) return;
                                  if (nexusEditUrl || nexusUrl) openLink(nexusEditUrl || nexusUrl!);
                                },
                              },
                        ])}
                        className="group relative isolate overflow-hidden rounded-xl border border-white/10 bg-zinc-950/75 p-3 flex flex-col justify-between gap-3 hover:border-amber-400/40 transition-colors"
                      >
                        {m.thumbnailUrl && (
                          <>
                            <img
                              src={m.thumbnailUrl}
                              alt=""
                              aria-hidden="true"
                              loading="lazy"
                              className="pointer-events-none select-none absolute inset-0 h-full w-full object-cover object-center opacity-[0.18] group-hover:opacity-[0.28] group-hover:scale-[1.03] transition-all duration-300"
                            />
                            <div
                              aria-hidden="true"
                              className="pointer-events-none absolute inset-0 bg-gradient-to-r from-zinc-950/92 via-zinc-950/78 to-zinc-950/50"
                            />
                          </>
                        )}
                        <div className="relative z-[1] flex items-start gap-3">
                          {m.thumbnailUrl ? (
                            <img
                              src={m.thumbnailUrl}
                              alt=""
                              className="w-14 h-14 rounded-lg object-cover border border-white/15 shadow-sm shrink-0 bg-zinc-950"
                            />
                          ) : (
                            <div className="w-14 h-14 rounded-lg border border-white/10 bg-zinc-950 flex items-center justify-center text-zinc-600 shrink-0">
                              <ImageIcon size={18} />
                            </div>
                          )}
                          <div className="min-w-0 flex-1 space-y-1">
                            <div className="flex items-start justify-between gap-1.5">
                              <h3 className="text-xs font-semibold text-zinc-100 truncate">
                                {m.name}
                              </h3>
                              <div className="flex items-center gap-0.5 shrink-0">
                                {renderModStatusPill(m.status)}
                                <MoreActions name={m.name} />
                              </div>
                            </div>
                            <div className="flex flex-wrap gap-1 text-[10px]">
                              {m.nexusModId ? (
                                <span className="px-1.5 py-0.5 rounded bg-amber-500/15 text-amber-300">
                                  Nexus #{m.nexusModId}
                                </span>
                              ) : null}
                              {m.curseforgeProjectId ? (
                                <span className="px-1.5 py-0.5 rounded bg-orange-500/15 text-orange-300">
                                  CF #{m.curseforgeProjectId}
                                </span>
                              ) : null}
                              {m.githubRepo ? (
                                <span
                                  className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-zinc-800/90 text-zinc-200 border border-white/15"
                                  title={`GitHub: ${m.githubRepo}`}
                                >
                                  <ProviderBadge provider="github" iconOnly />
                                  GitHub
                                </span>
                              ) : null}
                            </div>
                          </div>
                        </div>

                        <div className="relative z-[1] flex gap-1.5">
                          <button
                            type="button"
                            onClick={() => openModInManager(m.key, "page")}
                            className="flex-1 inline-flex items-center justify-center gap-1 rounded-lg px-2.5 py-1.5 text-[11px] font-semibold bg-amber-400/15 hover:bg-amber-400 hover:text-zinc-950 text-amber-200 border border-amber-400/30 transition-colors"
                          >
                            <LayoutTemplate size={12} /> Edit Page
                          </button>
                          <button
                            type="button"
                            onClick={() => openModInManager(m.key, "publish")}
                            className="inline-flex items-center justify-center gap-1 rounded-lg px-2.5 py-1.5 text-[11px] border border-white/10 bg-white/[.04] hover:bg-white/[.1] text-zinc-200"
                          >
                            <UploadCloud size={12} /> Publish
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </section>
          </div>

          {/* ==================== TOOL VIEWS ==================== */}
          <div hidden={builder !== "publish"}>
            <AuthorPublishView
              allMods={allMods}
              onOpenSettingsAccounts={onOpenSettingsAccounts}
              onOpenAi={onOpenAi}
              initialModKey={selectedModKey}
              editModTarget={editModTarget}
              initialWorkspaceTab={selectedWorkspaceTab}
              initialPackaged={handedPackaged}
              onConsumeInitialPackaged={handleConsumeInitialPackaged}
              onDataChanged={handleAuthorDataChanged}
              onManagementViewChange={handleManagementViewChange}
            />
          </div>
          <div hidden={builder !== "bugs"}>
            {builder === "bugs" && (
              <AuthorBugsInbox
                onOpenModBugs={(modKey) => openModInManager(modKey, "bugs")}
              />
            )}
          </div>
          <div hidden={builder !== "youtube"}>
            <AuthorYouTubeCenterView
              mods={unifiedMods}
              onOpenMod={openModInManager}
            />
          </div>
          <div hidden={builder !== "manifest"}>
            <ManifestEditor source={source} onSource={onSource} />
          </div>
          <div hidden={builder !== "quick"}>
            <FomodBuilder
              drop={builder === "quick" ? drop : undefined}
              consume={consume}
              send={send}
              openProject={openProject}
            />
          </div>
          <div hidden={builder !== "audit"}>
            <ModAuditView
              initialTarget={auditTarget}
              allMods={allMods}
              drop={builder === "audit" ? drop : undefined}
              consume={consume}
            />
          </div>
        </div>
      </div>

      {/* Package Installed Mod Picker (launched straight from Mod Author Home tile!) */}
      {homePackagePickerOpen && (
        <TopModalDialog
          ariaLabel="Choose installed mod to package"
          onClose={() => setHomePackagePickerOpen(false)}
          widthClass="w-[min(32rem,94vw)]"
        >
          <div className="w-full rounded-2xl border border-white/15 bg-zinc-950 p-5 space-y-3 shadow-2xl">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold text-zinc-100">
                Choose Installed Mod to Package &amp; Sterilize
              </h3>
              <button
                type="button"
                className={btn}
                onClick={() => setHomePackagePickerOpen(false)}
              >
                <X size={13} /> Close
              </button>
            </div>
            <div className="max-h-80 overflow-y-auto divide-y divide-white/[.06]">
              {allMods.length === 0 ? (
                <p className="text-xs text-zinc-400 py-6 text-center">
                  No installed mods detected in your active load order.
                </p>
              ) : (
                allMods.map((m) => (
                  <button
                    key={m.id}
                    type="button"
                    className="w-full text-left py-2.5 px-2 hover:bg-white/[.05] rounded-lg flex items-center justify-between gap-3"
                    onClick={() => {
                      setHomePackagePickerOpen(false);
                      setHomePackageTarget({
                        sourcePath: m.stagingPath,
                        modName: m.name,
                        lane: m.lane,
                        version: m.version,
                        author: m.author,
                      });
                    }}
                  >
                    <div className="min-w-0">
                      <div className="text-xs font-medium text-zinc-100 truncate">
                        {m.name}
                      </div>
                      <div className="text-[11px] text-zinc-400 truncate">
                        {m.lane} {m.version ? `· v${m.version}` : ""}
                        {m.author ? ` · ${m.author}` : ""}
                      </div>
                    </div>
                    <span className="text-[11px] text-amber-300 shrink-0 inline-flex items-center gap-1">
                      <FileArchive size={12} /> Package →
                    </span>
                  </button>
                ))
              )}
            </div>
          </div>
        </TopModalDialog>
      )}

      {homePackageTarget && (
        <PackageModModal
          target={homePackageTarget}
          onClose={() => setHomePackageTarget(null)}
          onPackaged={(result, manifest) => {
            setHandedPackaged({ result, manifest });
            setSelectedWorkspaceTab("publish");
            onTool("publish");
          }}
        />
      )}
    </div>
  );
}

function ManifestEditor({
  source,
  onSource,
}: {
  source: { path: string } | null;
  onSource: (p: string) => void;
}) {
  const [after, setAfter] = useState("");
  const [before, setBefore] = useState("");
  const [report, setReport] = useState<Report>();
  const [identity, setIdentity] = useState({ modId: "", name: "", version: "" });
  const itemMenu = useItemMenu();
  const [selected, setSelected] = useState(new Set<number>());
  function include(i: number, enabled: boolean) {
    setOutput("");
    const next = new Set(selected);
    if (enabled) next.add(i);
    else next.delete(i);
    setSelected(next);
  }
  const [error, setError] = useState(""),
    [output, setOutput] = useState("");
  const [busy, setBusy] = useState(false);
  const seq = useRef(0);
  const [filter, setFilter] = useState("");
  const [page, setPage] = useState(0);
  async function scan(path: string, post: string, pre: string) {
    const request = ++seq.current;
    setBusy(true);
    setReport(undefined);
    setOutput("");
    setError("");
    setFilter("");
    setPage(0);
    try {
      const r = await invoke<Report>("build_save_manifest", {
        source: path,
        after: post || null,
        before: pre || null,
        export: null,
      });
      if (request !== seq.current) return;
      setReport(r);
      setIdentity({ modId: r.modId, name: r.name, version: r.version });
      setSelected(new Set(r.rows.flatMap((item, i) => (item.checked ? [i] : []))));
    } catch (e) {
      if (request === seq.current) setError(String(e));
    } finally {
      if (request === seq.current) setBusy(false);
    }
  }
  useEffect(() => {
    setAfter("");
    setBefore("");
    if (source) void scan(source.path, "", "");
    return () => {
      seq.current++;
    };
  }, [source]);
  async function choose(folder: boolean) {
    const p = await open(
      folder
        ? { directory: true, multiple: false }
        : { multiple: false, filters: [{ name: "Mod ZIP", extensions: ["zip"] }] }
    );
    if (typeof p === "string") onSource(p);
  }
  async function sample(isBefore: boolean) {
    const p = await open({
      multiple: false,
      title: isBefore ? "Before using the mod" : "After using the mod",
    });
    if (typeof p !== "string" || !source) return;
    const post = isBefore ? after : p,
      pre = isBefore ? p : before;
    setAfter(post);
    setBefore(pre);
    void scan(source.path, post, pre);
  }
  async function write() {
    if (!report || !source) return;
    const folder = await open({
      directory: true,
      multiple: false,
      title: "Save dragonwilds-sync.json in this folder",
    });
    if (!folder) return;
    setError("");
    setBusy(true);
    setOutput("");
    const current = seq.current;
    try {
      const ids = Array.from(selected, (i) => [report.rows[i].kind, report.rows[i].id]);
      const result = await invoke<Report>("build_save_manifest", {
        source: source.path,
        before: before || null,
        after: after || null,
        export: { folder, ticket: report.ticket, selected: ids, ...identity },
      });
      if (seq.current === current) setOutput(result.destination || "");
    } catch (e) {
      if (seq.current === current) setError(String(e));
    } finally {
      if (seq.current === current) setBusy(false);
    }
  }
  const shown = (report?.rows ?? [])
    .map((r, i) => ({ r, i }))
    .filter(({ r }) => (r.kind + " " + r.id).toLowerCase().includes(filter.toLowerCase()));
  return (
    <div className="max-w-5xl mx-auto space-y-5 text-sm">
      <p className="text-xs text-zinc-400">
        Build a save manifest from IDs found in your characters and worlds.
      </p>
      <section className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-dashed border-amber-300/35 bg-amber-400/[0.035] p-5">
        <div className="flex items-center gap-4 min-w-0">
          <UploadCloud className="text-amber-300 shrink-0" size={26} />
          <div className="min-w-0">
            <h2 title={source?.path} className="truncate font-semibold">
              {source ? filename(source.path) : "Drop a mod folder or ZIP here"}
            </h2>
            <p className="text-xs mt-1 text-zinc-400">
              Scans metadata and save records locally. No installation or script execution.
            </p>
          </div>
        </div>
        <div className="flex gap-2">
          <button className={btn} onClick={() => choose(true)}>
            <FolderOpen size={14} />
            Folder
          </button>
          <button className={btn} onClick={() => choose(false)}>
            <FileArchive size={14} />
            ZIP
          </button>
        </div>
      </section>
      {source && (
        <section className={card}>
          <div className="flex items-center justify-between gap-3">
            <div>
              <h2 className="font-semibold">Save evidence</h2>
              <p className="text-xs mt-1 text-zinc-400">
                Sync checks the 128 most recent files. Compare two copies of the same save to find IDs created by scripts.
              </p>
            </div>
            <button
              disabled={busy}
              className={btn}
              onClick={() => scan(source.path, after, before)}
            >
              <RefreshCw size={14} />
              Rescan
            </button>
          </div>
          <div className="flex gap-2 flex-wrap items-center">
            <button disabled={busy} className={btn} title={after} onClick={() => sample(false)}>
              {after ? "After · " + filename(after) : "Choose a test save"}
            </button>
            {after && (
              <>
                <button disabled={busy} className={btn} title={before} onClick={() => sample(true)}>
                  {before ? "Before · " + filename(before) : "Compare with before"}
                </button>
                <button
                  disabled={busy}
                  className={btn}
                  onClick={() => {
                    setAfter("");
                    setBefore("");
                    scan(source.path, "", "");
                  }}
                >
                  All local saves
                </button>
              </>
            )}
            {busy ? (
              <span className="text-xs text-amber-200">Checking records…</span>
            ) : (
              report && (
                <span className="text-xs text-zinc-400">
                  {report.scanned} saves read · {report.definitions} package IDs · {report.skipped} unsupported or skipped · {report.ignored} unreadable definitions
                </span>
              )
            )}
          </div>
        </section>
      )}
      {error && (
        <p role="alert" className="text-xs break-words text-rose-300">
          {error}
        </p>
      )}
      {report && (
        <section className={card}>
          <div className="flex flex-wrap gap-2 items-center justify-between">
            <div>
              <h2 className="font-semibold">dragonwilds-sync.json</h2>
              <p className="text-xs text-zinc-400 mt-1">
                {selected.size} of {report.rows.length} observed IDs selected · Schema v1
              </p>
            </div>
            <button
              className="rounded-lg text-xs font-semibold text-black bg-amber-500 px-4 py-2 flex items-center gap-2 disabled:opacity-40"
              disabled={busy || !selected.size || Object.values(identity).some((v) => !v.trim())}
              onClick={write}
            >
              <FileJson2 size={15} />
              Export JSON
            </button>
          </div>
          {output && (
            <p className="text-emerald-300 text-xs break-all">
              Verified {output}. Include it beside ID.txt or at the ZIP root.
            </p>
          )}
          <div className="grid grid-cols-[2fr_2fr_1fr] gap-3">
            {(["modId", "name", "version"] as const).map((k, i) => (
              <label key={k} className="text-xs text-zinc-400">
                {["Mod ID", "Display name", "Version"][i]}
                <input
                  className={field}
                  value={identity[k]}
                  readOnly={k === "modId" && report.pinned}
                  onChange={(e) => {
                    setOutput("");
                    setIdentity({ ...identity, [k]: e.target.value });
                  }}
                />
              </label>
            ))}
          </div>
          {!report.rows.length ? (
            <p className="text-xs text-zinc-400">
              No matching IDs in these saves. Use the mod in a test save, then choose it above. Only IDs in supported fields can be exported.
            </p>
          ) : (
            <>
              <p className="text-xs text-zinc-400">
                Check ownership before exporting. Shared IDs and changes without package evidence start unchecked.
              </p>
              <input
                className={field}
                placeholder="Filter by category or ID"
                value={filter}
                onChange={(e) => {
                  setFilter(e.target.value);
                  setPage(0);
                }}
              />
              <div className="divide-y divide-white/[0.06]">
                {shown.slice(page * 50, page * 50 + 50).map(({ r, i }) => (
                  <label
                    key={i}
                    {...itemMenu(r.id, [
                      {
                        label: selected.has(i) ? "Exclude from manifest" : "Include in manifest",
                        icon: Check,
                        disabled: busy,
                        run: () => include(i, !selected.has(i)),
                      },
                      {
                        label: "Copy persistence ID",
                        icon: Copy,
                        run: () => navigator.clipboard.writeText(r.id),
                      },
                    ])}
                    className="grid grid-cols-[18px_90px_1fr_auto] gap-2 items-center text-xs py-2"
                  >
                    <input
                      type="checkbox"
                      className="accent-amber-400"
                      checked={selected.has(i)}
                      onChange={(e) => include(i, e.target.checked)}
                    />
                    <span className="text-zinc-400">{r.kind}</span>
                    <code className="break-all">{r.id}</code>
                    <span className={r.checked ? "text-emerald-300" : "text-amber-200"}>
                      {r.shared ? "Shared · " : ""}
                      {r.reason} · {r.hits}
                    </span>
                  </label>
                ))}
              </div>
              {shown.length > 50 && (
                <div className="flex justify-end gap-2">
                  <button className={btn} disabled={!page} onClick={() => setPage(page - 1)}>
                    Previous
                  </button>
                  <button
                    className={btn}
                    disabled={(page + 1) * 50 >= shown.length}
                    onClick={() => setPage(page + 1)}
                  >
                    Next
                  </button>
                </div>
              )}
            </>
          )}
        </section>
      )}
      {!source && (
        <div className="grid sm:grid-cols-3 gap-4">
          {[
            ["Identify the mod", "Sync reads ID.txt and typed persistence IDs from one package."],
            ["Check saves", "Use test saves for scripted items. Vanilla IDs are filtered out automatically."],
            ["Include the manifest", "Review your matches, then put dragonwilds-sync.json next to ID.txt."],
          ].map(([title, detail], i) => (
            <div className={card} key={title}>
              <span className="text-xs font-mono text-amber-300">0{i + 1}</span>
              <h3 className="font-semibold">{title}</h3>
              <p className="text-xs text-zinc-400 leading-relaxed">{detail}</p>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
