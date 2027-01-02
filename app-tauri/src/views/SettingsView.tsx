import { PersonalSync } from "../components/PersonalSync";
import { MobileCompanionPanel } from "../components/MobileCompanionPanel";
import { ChatSettings } from "./SupportChat";
import { McpServerPanel } from "../components/McpServerPanel";
import { matchesTerms, settingsTerms, type Destination } from "../components/FindMenu";
import { Bell } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import { BrowserPrivacy } from "../components/BrowserPrivacy";
import { SaveBar } from "../components/SaveButton";
import { LaunchSettings } from "../components/LaunchSettings";
import { CoreFrameworksCard } from "../components/CoreFrameworksCard";
import { CaptureSettings } from "../components/CaptureSettings";
import { CompanionSettings } from "../components/CompanionSettings";
import { launcherBackgrounds } from "../components/LauncherMenu";
import { open } from "@tauri-apps/plugin-dialog";
import { openPath } from "@tauri-apps/plugin-opener";
import { invoke } from "@tauri-apps/api/core";
import {
  ExternalLink,
  Search, Sparkles,
  FolderOpen,
  Gamepad2,
  HardDrive,
  Images,
  MessageCircle,
  MonitorPlay,
  Network,
  Plug,
  Puzzle,
  Link2,
  CheckCircle2,
  ListChecks,
  ShieldCheck,
  RefreshCw,
  Palette,
  Sliders,
  FileArchive,
  Fingerprint,
  Wrench,
} from "lucide-react";
import { APP_THEMES, type AppThemeId } from "../lib/themes";
import {
  setAllAdvancedSettings,
  setUiMode,
  updateAdvancedSettings,
  useAdvancedSettings,
} from "../lib/advancedSettings";
import type {
  AppSettings,
  GameImportPreview,
  GameInstallation,
} from "../types";
import { STORE_LABELS } from "../types";

const rootFields = {
  steam: "steamRootOverride",
  epic: "epicRootOverride",
  gamepass: "gamepassRootOverride",
} as const;

const categories = [
  { id: "game", label: "Game setup", icon: Gamepad2 },
  { id: "mods", label: "Mod sources", icon: Puzzle },
  { id: "launch", label: "Launch & HUD", icon: MonitorPlay },
  { id: "notifications", label: "Notifications", icon: Bell },
  { id: "appearance", label: "Appearance", icon: Palette },
  { id: "storage", label: "Storage & backups", icon: HardDrive },
  { id: "multiplayer", label: "Multiplayer & Phone", icon: Network },
  { id: "companion", label: "Game Integration", icon: Plug },
  { id: "chat", label: "AI chat", icon: Sparkles },
  { id: "mcp", label: "MCP Server", icon: Plug },
  { id: "privacy", label: "Browser privacy", icon: ShieldCheck },
  { id: "discord", label: "Discord", icon: MessageCircle },
  { id: "advanced", label: "Advanced", icon: Wrench },
] as const;

import { ShareSettings, type useNetworkShare } from "./NetworkView";
import { DisplayControls, type useDisplay } from "../components/ControllerNavigation";

interface SettingsViewProps {
  jump?:Destination;
  network: ReturnType<typeof useNetworkShare>;
  openNetwork: ()=>void;
  display: ReturnType<typeof useDisplay>;
  discordPanel: ReactNode;
  theme: AppThemeId;
  onTheme: (theme: AppThemeId) => void;
  bgOpacity: number;
  onBgOpacity: (opacity: number) => void;
  background: number;
  onBackground: (index: number) => void;
  autoRotateBackground?: boolean;
  onToggleAutoRotateBackground?: () => void;
  onOpenAi?: () => void;
  settings: AppSettings;
  installations: GameInstallation[];
  directoryAudit?: GameImportPreview | null;
  onSaveSettings: (next: AppSettings) => Promise<void>;
  onRescanInstalls: () => Promise<void>;
  onRegisterNxm: () => Promise<void>;
  onRegisterCurseforge: () => Promise<void>;
  onTriggerDownloadLink: (uri: string) => Promise<void>;
  onKeySetup: (provider: ModProvider) => void;
  onRunSetup: () => void;
  onOpenModAuthor?: () => void;
  onOpenCaptures?: () => void;
  onOpenRsSaves?: () => void;
  onInstallFile?: (path: string) => void;
  reviewSync:(i:import("../types").ArchiveInspection)=>void;
  refreshSync:()=>Promise<void>;
}

import type { ModProvider } from "../components/ProviderBadge";
import { ModSourceKeys } from "../components/ModSourceKeys";
import { UpdateChannelCard } from "../components/UpdateChannelSettings";
import { ManifestTrashCard } from "../components/ManifestTrashCard";

import {TraceOption} from "../components/SaveTrace";
import {ToolSettings} from "../components/GitHubUpdates";
import {NotificationOptions} from "../components/Notifications";
import { useRemember } from "../lib/navigation";
import { safeStorageGet, safeStorageSet } from "../lib/storage";
export function SettingsView({
  jump,
  network, openNetwork,
  display,
  discordPanel,
  theme,
  onTheme,
  bgOpacity,
  onBgOpacity,
  background,
  onBackground,
  autoRotateBackground = true,
  onToggleAutoRotateBackground,
  onOpenAi,
  settings,
  installations,
  directoryAudit,
  onSaveSettings,
  onRescanInstalls,
  onRegisterNxm,
  onRegisterCurseforge,
  onTriggerDownloadLink,
  onKeySetup,
  onRunSetup,
  onOpenModAuthor,
  onOpenCaptures,
  onOpenRsSaves,
  onInstallFile,
  reviewSync,refreshSync,
}: SettingsViewProps) {
  const advanced = useAdvancedSettings();
  const allAdvancedOn =
    advanced.showModAuthorTools &&
    advanced.allowVersionOverride &&
    advanced.showFingerprintTools &&
    advanced.showCaptures &&
    advanced.showLocalShare;
  const anyAdvancedOn =
    advanced.showModAuthorTools ||
    advanced.allowVersionOverride ||
    advanced.showFingerprintTools ||
    advanced.showCaptures ||
    advanced.showLocalShare;
  const [category, setCategory] = useRemember<(typeof categories)[number]["id"]>("settings.category",jump?.category??"game");
  const [query,setQuery]=useState("");
  const results=categories.filter(c=>matchesTerms(c.label+" "+settingsTerms[c.id],query));
  useEffect(()=>{if(jump?.category){setQuery("");showCategory(jump.category)}},[jump]);
  // Mount optional settings on first use, then preserve drafts across categories.
  const [visited,setVisited] = useState<Set<typeof category>>(() => new Set(["game",category]));
  function showCategory(id: typeof category) {
    setVisited(previous => previous.has(id) ? previous : new Set(previous).add(id));
    setCategory(id);
    setSaveError("");
    document.querySelector("main")?.scrollTo(0,0);
  }
  // Keep pending edits separate so a store change cannot reset them or be overwritten on save.
  const [edits, setDraft] = useState<Partial<Pick<AppSettings,
    "stagingDir" | "backupsDir" | "autoBackupSavesOnSwitch" | "syncPort" | "lanDiscoveryEnabled">>>({});
  const draft = { ...settings, ...edits };
  const [folders, setFolders] = useState<Partial<Record<keyof typeof rootFields, { saved: string; path: string }>>>({});
  const platform = settings.activePlatform;
  const field = rootFields[platform];
  const saved = settings[field] ?? "";
  const pending = folders[platform];
  const folder = pending?.saved === saved ? pending.path : saved;
  const [folderError, setFolderError] = useState("");
  const [saving, setSaving] = useState(false);

  async function saveGameFolder(path: string) {
    setSaving(true);
    setFolderError("");
    try {
      await onSaveSettings({ ...settings, [field]: path.trim() || null });
      setFolders(prev => ({ ...prev, [platform]: undefined }));
    } catch (err) {
      setFolderError(String(err));
    } finally {
      setSaving(false);
    }
  }

  async function openFolder(targetPath: string, isGame = false) {
    const trimmed = targetPath.trim();
    if (!trimmed) return;
    try {
      await openPath(trimmed);
    } catch (err) {
      if (isGame) setFolderError(String(err));
      else setSaveError(String(err));
    }
  }

  async function pickFolder(key: "stagingDir" | "backupsDir" | typeof field) {
    try {
      const selected = await open({ directory: true, multiple: false });
      if (typeof selected !== "string") return;
      if (key === "stagingDir" || key === "backupsDir") {
        setDraft(prev => ({ ...prev, [key]: selected }));
      } else {
        setFolders(prev => ({ ...prev, [platform]: { saved, path: selected } }));
        setFolderError("");
      }
    } catch (err) {
      if (key === "stagingDir" || key === "backupsDir") setSaveError(String(err));
      else setFolderError(String(err));
    }
  }

  const [saveError, setSaveError] = useState("");
  const [downloadLinkInput, setDownloadLinkInput] = useState("");
  const [fetchingLink, setFetchingLink] = useState(false);
  const storageDirty = draft.stagingDir !== settings.stagingDir || draft.backupsDir !== settings.backupsDir ||
    draft.autoBackupSavesOnSwitch !== settings.autoBackupSavesOnSwitch;
  const multiplayerDirty = draft.syncPort !== settings.syncPort || draft.lanDiscoveryEnabled !== settings.lanDiscoveryEnabled;
  async function handleSave() {
    setSaving(true);
    setSaveError("");
    const storageKeys = ["stagingDir","backupsDir","autoBackupSavesOnSwitch"];
    const applies = (key:string) => storageKeys.includes(key) === (category === "storage");
    try {
      const pending = Object.entries(edits);
      await onSaveSettings({ ...settings, ...Object.fromEntries(pending.filter(([key])=>applies(key))) });
      setDraft(prev => Object.fromEntries(Object.entries(prev).filter(([key,value])=>!applies(key) || value !== edits[key as keyof typeof edits])));
    } catch (error) { setSaveError(String(error)); }
    finally { setSaving(false); }
  }

  const detected = installations.filter(i => i.platform === platform && i.hasGameExecutable);
  const activeInst = detected[0];
  const changed = folder !== (settings[field] ?? "");
  const invalidOverride = settings[field] && !detected.some(i => i.rootPath.toLowerCase() === settings[field]?.toLowerCase());

  return (
    <div className="mx-auto max-w-6xl space-y-4 pb-6">
      <div className="flex flex-wrap justify-between items-center gap-2">
        <div>
          <h1 className="text-xl font-semibold text-zinc-100">Settings</h1>
          <p className="text-xs text-zinc-400 mt-0.5">
            Configure your game folders, themes, alerts, phone companion, and optional power tools.
          </p>
        </div>
        <label className="flex items-center gap-2 rounded-lg border border-white/10 px-3 py-2 bg-black/20 text-zinc-400">
          <Search size={14}/><input aria-label="Search settings" type="search" value={query} onChange={e=>setQuery(e.target.value)}
          onKeyDown={e=>{if(e.key==="Enter"&&results.length){showCategory(results[0].id);setQuery("")}else if(e.key==="Escape")setQuery("")}}
          placeholder="Search settings" className="text-xs bg-transparent outline-none text-zinc-100"/>
        </label>
      </div>
      <div className="grid items-start gap-4 md:grid-cols-[12rem_minmax(0,1fr)]">
        <nav aria-label="Settings categories" className="grid grid-cols-2 gap-1 rounded-xl border border-white/[.08] bg-zinc-900/70 p-2 md:grid-cols-1 md:sticky md:top-0 md:max-h-[calc(100vh-9rem)] md:overflow-y-auto">
          {!results.length&&<p className="p-2 text-xs text-zinc-400 col-span-full">No settings found. <button className="text-amber-200" onClick={()=>setQuery("")}>Clear search</button></p>}
          {results.map(({ id, label, icon: Icon }) => {
            const sectionLabel =
              !query && id === "game"
                ? "Core"
                : !query && id === "appearance"
                  ? "Personalize"
                  : !query && id === "companion"
                    ? "Integrations"
                    : !query && id === "advanced"
                      ? "Power tools"
                      : null;
            return (
              <div key={id} className={sectionLabel && id !== "game" ? "md:border-t md:border-white/[0.08] md:pt-2 md:mt-1.5" : ""}>
                {sectionLabel && (
                  <div className="hidden md:block px-3 pb-1 text-[10px] font-semibold uppercase tracking-[0.09em] text-zinc-500">
                    {sectionLabel}
                  </div>
                )}
                <button type="button" aria-current={category === id ? "true" : undefined}
                  aria-controls={`settings-${id}`} onClick={() => {showCategory(id);setQuery("")}}
                  className="flex w-full min-h-9 items-center gap-2.5 rounded-lg px-3 py-2 text-left text-[13px] font-medium text-zinc-300 hover:bg-white/5 hover:text-zinc-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-amber-300 aria-[current=true]:bg-amber-400/10 aria-[current=true]:text-amber-200">
                  <Icon aria-hidden="true" className="h-4 w-4 shrink-0" />
                  {label}
                  {((id === "storage" && storageDirty) || (id === "multiplayer" && multiplayerDirty) || (id === "game" && changed)) &&
                    <span className="ml-auto h-2 w-2 shrink-0 rounded-full bg-amber-200" title="Unsaved changes"/>}
                </button>
              </div>
            );
          })}
        </nav>
        <div className="min-w-0 space-y-3">
          {category === "game" && <SaveBar dirty={changed} saving={saving} error={folderError}
            onClick={() => saveGameFolder(folder)}>Save folder</SaveBar>}
          {(category === "storage" || category === "multiplayer") &&
            <SaveBar dirty={category === "storage" ? storageDirty : multiplayerDirty} saving={saving}
              error={saveError} onClick={handleSave}>{category === "storage" ? "Save storage settings" : "Save settings"}</SaveBar>}
          {category === "appearance" && <p className="text-xs text-zinc-400">Appearance changes save automatically.</p>}
          <section id="settings-game" hidden={category !== "game"} className="rounded-xl border border-white/[.08] bg-zinc-900/65 p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <h2 className="text-base font-semibold text-zinc-100">
                {STORE_LABELS[platform]} game folder
              </h2>
              <div className="flex flex-wrap gap-2">
              <button type="button" disabled={saving} onClick={() => { setFolderError(""); onRunSetup(); }}
                className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-amber-300/25 bg-amber-400/10 px-3 text-xs font-medium text-amber-100 hover:bg-amber-400/15">
                <ListChecks size={14}/> Run guided setup
              </button>
              <button type="button" onClick={async () => {
                setSaving(true);setFolderError("");
                try {await onRescanInstalls();} catch(e){setFolderError(String(e));} finally {setSaving(false);}
              }} disabled={saving}
                className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-white/10 bg-white/[.04] px-3 text-xs font-medium text-zinc-200 hover:bg-white/[.09]">
                <RefreshCw size={14} /> Find installations
              </button>
              </div>
            </div>
            <p className="text-xs text-zinc-400">
              Use the Storefront button at the bottom-left of the sidebar to switch stores. Leave the path empty for automatic detection.
            </p>
            <div className="space-y-2 text-xs">
              <div className="flex flex-wrap gap-2">
                <input type="text" aria-label="Game folder" disabled={saving}
                  value={folder} placeholder={activeInst?.rootPath ?? "Paste the path to the game folder"}
                  title={folder || activeInst?.rootPath}
                  onChange={e => {
                    const path = e.target.value;
                    setFolders(prev => ({ ...prev, [platform]: { saved, path } }));
                    setFolderError("");
                  }}
                  className="min-w-0 flex-1 rounded-lg border border-white/[.08] bg-zinc-950 px-3 py-2 text-zinc-100 placeholder:text-zinc-400 focus:border-amber-500 focus:outline-none" />
                <button type="button" disabled={saving} onClick={() => pickFolder(field)}
                  className="inline-flex h-9 items-center gap-2 rounded-lg border border-white/10 bg-white/[.06] px-3 text-zinc-100 hover:bg-white/[.11]">
                  <FolderOpen size={14} /> Browse
                </button>
                <button type="button" disabled={saving || !(folder || activeInst?.rootPath)}
                  onClick={() => void openFolder(folder || activeInst?.rootPath || "", true)}
                  title="Open game folder in File Explorer"
                  className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-white/10 bg-white/[.04] px-3 text-zinc-200 hover:bg-white/[.09] disabled:opacity-40">
                  <ExternalLink size={14} /> Open
                </button>
              </div>
              {changed ? (
                <p className="text-amber-200">Save this path to check it and update the game folder.</p>
              ) : invalidOverride ? (
                <p className="break-all text-amber-200">The saved folder is invalid.
                  {activeInst ? ` Detected ${activeInst.rootPath}.` : " Choose a folder containing the game."}</p>
              ) : activeInst ? (
                <p className="flex items-center gap-1.5 text-emerald-300">
                  <CheckCircle2 size={13} /> {settings[field] ? "Custom folder" : "Automatically detected"}
                  <span className="text-zinc-400">· {platform === "gamepass" ? "Xbox cloud saves" : "Save isolation available"}</span>
                </p>
              ) : (
                <p className="text-amber-200">Game not found. Browse to the folder containing the game.</p>
              )}
              {detected.length > 1 && (
                <details key={platform} className="text-zinc-300">
                  <summary className="cursor-pointer py-1 hover:text-amber-200">Detected folders ({detected.length})</summary>
                  {detected.map(inst => (
                    <button type="button" key={inst.rootPath} disabled={saving}
                      onClick={() => {setFolderError("");setFolders(prev => ({ ...prev, [platform]: { saved, path: inst.rootPath } }));}}
                      className="mt-1 flex w-full items-center gap-2 rounded-lg bg-white/5 px-3 py-2 text-left hover:bg-white/10">
                      <span className="flex-1 break-all">{inst.rootPath}</span>
                      {inst === activeInst && <CheckCircle2 size={14} aria-label="In use" className="text-emerald-300" />}
                    </button>
                  ))}
                </details>
              )}
            </div>

            {activeInst && (
              <details key={activeInst.rootPath} className="rounded-lg bg-zinc-950/60 border border-white/[.08] p-3 text-xs font-mono text-zinc-400 space-y-1.5 [overflow-wrap:anywhere]">
                <summary className="cursor-pointer font-sans font-medium text-zinc-300 hover:text-amber-200">
                  Game, mod and save paths
                  {directoryAudit && (
                    <span
                      className={
                        directoryAudit.unmanagedCount > 0
                          ? "ml-3 text-amber-300"
                          : "ml-3 text-emerald-400"
                      }
                    >
                      {directoryAudit.unmanagedCount > 0
                        ? `${directoryAudit.unmanagedCount} unmanaged`
                        : `${directoryAudit.managedCount} managed • clean`}
                    </span>
                  )}
                </summary>
                <div>
                  <span className="text-zinc-500">Binaries:</span> {activeInst.binariesDir}
                </div>
                <div>
                  <span className="text-zinc-500">UE4SS Mods:</span> {activeInst.ue4ssModsDir}
                </div>
                <div>
                  <span className="text-zinc-500">RuneSchema Mods:</span>{" "}
                  {activeInst.runeschemaModsDir}
                </div>
                <div>
                  <span className="text-zinc-500">Paks (~mods):</span> {activeInst.modsPakDir}
                </div>
                <div>
                  <span className="text-zinc-500">Saves:</span> {activeInst.savesDir}
                </div>
                {directoryAudit && directoryAudit.discoveredDirs.length > 0 && (
                  <div className="pt-1.5 border-t border-white/[.08]/80 space-y-1">
                    {directoryAudit.discoveredDirs.map((d, idx) => (
                      <div
                        key={`${d.path}-${idx}`}
                        className="flex items-center justify-between gap-2 text-[11px]"
                      >
                        <span className="truncate">
                          <span className="text-zinc-300 font-sans">{d.label}:</span>{" "}
                          {d.path}
                        </span>
                        <span
                          className={`shrink-0 px-1.5 py-0.5 rounded font-sans text-[10px] ${
                            d.itemCount > 0
                              ? "bg-amber-500/15 text-amber-300"
                              : d.exists
                              ? "bg-zinc-800 text-zinc-400"
                              : "bg-zinc-900 text-zinc-600"
                          }`}
                        >
                          {d.exists
                            ? `${d.itemCount} item${d.itemCount === 1 ? "" : "s"}`
                            : "not created yet"}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </details>
            )}
            {activeInst && (
              <div className="pt-2">
                <CoreFrameworksCard
                  platform={platform}
                  folder={activeInst.rootPath}
                  onChanged={() => void onRescanInstalls()}
                  onOpenRsSaves={onOpenRsSaves}
                />
              </div>
            )}
          </section>

          <div id="settings-launch" hidden={category !== "launch"}>{visited.has("launch") && <LaunchSettings openCaptures={() => showCategory("advanced")} />}</div>
          <div id="settings-companion" hidden={category !== "companion"}>{visited.has("companion") && <CompanionSettings active={category==="companion"} platform={platform}/>}</div>
          <section id="settings-appearance" hidden={category !== "appearance"} className="rounded-xl border border-white/[.08] bg-zinc-900/65 p-5 space-y-4">
            <DisplayControls display={display}/>
            <label className="flex items-center gap-3 pb-4 border-b border-white/10 cursor-pointer">
              <span className="flex-1"><strong className="block text-sm">Skip splash screen</strong><span className="text-xs text-zinc-400">Go straight to Home when Sync opens. Profile shortcuts always skip the intro.</span></span>
              <input type="checkbox" className="size-4 accent-amber-400" defaultChecked={safeStorageGet("dw_skip_intro")==="1"} onChange={e=>safeStorageSet("dw_skip_intro",e.target.checked?"1":"0")}/>
            </label>

            {/* Theme Selector */}
            <div className="space-y-3 pb-4 border-b border-white/10">
              <div className="flex items-center justify-between gap-2">
                <div>
                  <h2 className="text-base font-semibold text-zinc-100 flex items-center gap-2">
                    <Palette className="w-4 h-4 text-amber-400" />
                    Theme
                  </h2>
                  <p className="text-xs text-zinc-400 mt-0.5">
                    Pick a visual style for Sync. <strong>Glass</strong> enables true native desktop transparency behind the window.
                  </p>
                </div>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5">
                {APP_THEMES.map((t) => {
                  const active = theme === t.id;
                  const bannerBg =
                    t.id === "glam80s"
                      ? "linear-gradient(135deg, #1b0538 0%, #4d0c68 55%, #0c2652 100%)"
                      : t.id === "osrs"
                        ? "linear-gradient(180deg, #4b3d2b 0%, #2b2217 100%)"
                        : t.id === "glass"
                          ? "linear-gradient(135deg, rgba(125,211,252,0.38), rgba(167,139,250,0.28), rgba(15,23,42,0.55))"
                          : t.id === "light"
                            ? "linear-gradient(135deg, #fffbeb 0%, #f1f5f9 60%, #e0f2fe 100%)"
                            : "linear-gradient(135deg, #090a10 0%, #171923 65%, #2b1d0d 100%)";
                  return (
                    <button
                      key={t.id}
                      type="button"
                      onClick={() => onTheme(t.id)}
                      aria-pressed={active}
                      className={`group overflow-hidden rounded-xl border text-left transition-all focus-visible:outline focus-visible:outline-2 focus-visible:outline-amber-300 ${
                        active
                          ? "border-amber-400 bg-amber-500/10 ring-1 ring-amber-400/30"
                          : "border-zinc-700/80 bg-zinc-950/70 hover:border-zinc-500"
                      }`}
                    >
                      {/* Mini signature artwork banner */}
                      <div
                        className="relative h-12 w-full overflow-hidden border-b border-white/10"
                        style={{ background: bannerBg }}
                      >
                        {t.id === "glam80s" && (
                          <svg className="absolute inset-0 w-full h-full" viewBox="0 0 200 48" preserveAspectRatio="none" fill="none">
                            <line x1="0" y1="34" x2="200" y2="34" stroke="#ff2bd6" strokeOpacity="0.65" strokeWidth="1" />
                            <line x1="0" y1="41" x2="200" y2="41" stroke="#00f0ff" strokeOpacity="0.7" strokeWidth="1" />
                            <circle cx="155" cy="24" r="14" fill="#ff3fa4" fillOpacity="0.55" />
                            <polygon points="34,4 18,26 29,26 22,45 45,21 33,21" fill="#ffe853" stroke="#00f0ff" strokeWidth="1.2" />
                            <polygon points="108,8 97,24 105,24 100,39 116,20 107,20" fill="#ff2bd6" fillOpacity="0.85" stroke="#fff" strokeWidth="0.8" />
                          </svg>
                        )}
                        {t.id === "osrs" && (
                          <svg className="absolute inset-0 w-full h-full" viewBox="0 0 200 48" preserveAspectRatio="none" fill="none">
                            <rect x="3" y="3" width="194" height="42" stroke="#8c7249" strokeWidth="2" />
                            <path d="M30 10 L42 15 V27 C42 34 36 39 30 41 C24 39 18 34 18 27 V15 Z" fill="#7c241b" stroke="#ffff00" strokeWidth="1.5" />
                            <path d="M30 15 V35 M23 24 H37" stroke="#ffff00" strokeWidth="1.6" />
                            <rect x="56" y="16" width="84" height="5" fill="#ff981f" fillOpacity="0.8" />
                            <rect x="56" y="26" width="54" height="4" fill="#f5e6c4" fillOpacity="0.45" />
                          </svg>
                        )}
                        {t.id === "glass" && (
                          <div
                            className="absolute inset-0"
                            style={{
                              background:
                                "linear-gradient(120deg, transparent 15%, rgba(255,255,255,0.45) 28%, transparent 40%, transparent 65%, rgba(125,211,252,0.45) 75%, transparent 86%)",
                            }}
                          />
                        )}
                        {t.id === "light" && (
                          <div
                            className="absolute inset-0"
                            style={{
                              background:
                                "radial-gradient(circle at 82% 20%, rgba(251,191,36,0.42), transparent 55%)",
                            }}
                          />
                        )}
                        {t.id === "dark" && (
                          <div
                            className="absolute inset-0"
                            style={{
                              background:
                                "radial-gradient(circle at 85% 90%, rgba(245,158,11,0.38), transparent 60%)",
                            }}
                          />
                        )}
                        <div className="relative z-10 flex items-center justify-between p-2">
                          <div className="flex items-center gap-1">
                            {t.swatches.map((color, idx) => (
                              <span
                                key={idx}
                                className="w-3.5 h-3.5 rounded-full border border-white/40 shadow-sm"
                                style={{ background: color }}
                              />
                            ))}
                          </div>
                          {active && (
                            <CheckCircle2 aria-hidden="true" className="w-4 h-4 text-amber-300 drop-shadow shrink-0" />
                          )}
                        </div>
                      </div>
                      <div className="p-3">
                        <div className="text-sm font-semibold text-zinc-100 flex items-center gap-1.5">
                          {t.name}
                          {t.badge && (
                            <span className={`text-[10px] font-medium px-1.5 py-0.5 rounded border ${
                              t.id === "glam80s"
                                ? "bg-fuchsia-500/20 text-fuchsia-200 border-fuchsia-400/40"
                                : t.id === "glass"
                                  ? "bg-sky-500/15 text-sky-300 border-sky-400/30"
                                  : t.id === "osrs"
                                    ? "bg-amber-600/20 text-yellow-200 border-amber-500/40"
                                    : "bg-white/10 text-zinc-300 border-white/15"
                            }`}>
                              {t.badge}
                            </span>
                          )}
                        </div>
                        <div className="text-[11px] text-zinc-400 mt-0.5 leading-snug">
                          {t.tagline}
                        </div>
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Background Depth / Transparency Slider */}
            <div className="space-y-2.5 pb-4 border-b border-white/10">
              <div className="flex items-center justify-between gap-2">
                <div>
                  <label htmlFor="bg-depth-slider" className="text-sm font-semibold text-zinc-100 flex items-center gap-2">
                    <Sliders className="w-4 h-4 text-amber-400" />
                    Background image transparency &amp; depth
                  </label>
                  <p className="text-xs text-zinc-400 mt-0.5">
                    Blend your chosen background artwork into any theme — from 0% solid/pure glass to 100% vivid depth.
                  </p>
                </div>
                <span className="px-2.5 py-1 rounded-md bg-zinc-950 border border-zinc-700 text-xs font-mono text-amber-300 shrink-0">
                  {bgOpacity}%
                </span>
              </div>
              <input
                id="bg-depth-slider"
                type="range"
                min={0}
                max={100}
                step={1}
                value={bgOpacity}
                onChange={(e) => onBgOpacity(Number(e.target.value))}
                className="w-full h-2 rounded-lg accent-amber-400 cursor-pointer"
              />
              <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-zinc-400">
                <span>0% Off (pure theme / glass)</span>
                <div className="flex items-center gap-1.5">
                  {[
                    { label: "Off", val: 0 },
                    { label: "Subtle", val: 24 },
                    { label: "Balanced", val: 50 },
                    { label: "Vivid", val: 80 },
                  ].map((preset) => (
                    <button
                      key={preset.label}
                      type="button"
                      onClick={() => onBgOpacity(preset.val)}
                      className={`px-2 py-0.5 rounded border text-[11px] transition-colors ${
                        bgOpacity === preset.val
                          ? "border-amber-400/60 bg-amber-500/15 text-amber-200"
                          : "border-zinc-700 bg-zinc-950/70 text-zinc-300 hover:border-zinc-500"
                      }`}
                    >
                      {preset.label} ({preset.val}%)
                    </button>
                  ))}
                </div>
                <span>100% Full artwork</span>
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
              <div>
                <h2 className="text-base font-semibold text-zinc-100">Launcher background</h2>
                <p className="text-xs text-zinc-400 mt-0.5">
                  Choose a scene or let Home smoothly rotate through Dragonwilds artwork.
                </p>
              </div>
              {onToggleAutoRotateBackground && (
                <button
                  type="button"
                  role="switch"
                  aria-checked={autoRotateBackground}
                  onClick={onToggleAutoRotateBackground}
                  className={`inline-flex items-center gap-2 rounded-xl border px-3 py-1.5 text-xs font-medium ${
                    autoRotateBackground
                      ? "border-amber-300/35 bg-amber-300/[0.14] text-amber-100"
                      : "border-white/[0.09] bg-white/[0.04] text-zinc-300 hover:bg-white/[0.08]"
                  }`}
                >
                  <span>Auto-rotate Home scenes</span>
                  <span className="font-mono text-[10.5px] opacity-85">
                    {autoRotateBackground ? "On" : "Off"}
                  </span>
                </button>
              )}
            </div>
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
              {launcherBackgrounds.map(({ name, src }, index) => (
                <button key={src} type="button" onClick={() => onBackground(index)} aria-pressed={background === index}
                  className="overflow-hidden rounded-lg border border-zinc-700 bg-zinc-950 text-left text-xs text-zinc-200 hover:border-zinc-400 focus-visible:outline focus-visible:outline-2 focus-visible:outline-amber-300 aria-pressed:border-amber-400 aria-pressed:text-amber-200">
                  <img src={src} alt="" className="aspect-video w-full object-cover" loading="lazy" />
                  <span className="flex items-center justify-between gap-2 px-2.5 py-2">
                    {name}
                    {background === index && <CheckCircle2 aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />}
                  </span>
                </button>
              ))}
            </div>
          </section>

          <section id="settings-storage" hidden={category !== "storage"} className="rounded-xl border border-white/[.08] bg-zinc-900/65 p-5 space-y-4">
            <h2 className="text-base font-semibold text-zinc-100">
              Staging and backup folders
            </h2>
            <p className="text-xs text-zinc-400">
              New mods, downloads and extracted archives use this folder. Existing mods stay in place and keep receiving updates there.
            </p>

            <div className="space-y-3">
              <div>
                <label htmlFor="staging-path" className="block text-sm font-medium text-zinc-200 mb-1">
                  Mod staging folder
                </label>
                <div className="flex gap-2">
                  <input
                    type="text"
                    id="staging-path" placeholder="Use Sync’s default staging folder" disabled={saving}
                    value={draft.stagingDir}
                    onChange={(e) =>
                      setDraft((prev) => ({ ...prev, stagingDir: e.target.value }))
                    }
                    className="flex-1 bg-zinc-950 border border-white/[.08] rounded-lg px-3 py-2 text-sm text-zinc-100"
                  />
                  <button
                    type="button"
                    disabled={saving} onClick={() => pickFolder("stagingDir")}
                    className="px-3 py-2 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-200 text-sm inline-flex items-center gap-1.5"
                  >
                    <FolderOpen className="w-4 h-4" /> Browse
                  </button>
                  <button
                    type="button"
                    disabled={saving || !(draft.stagingDir || settings.stagingDir)}
                    onClick={() => void openFolder(draft.stagingDir || settings.stagingDir)}
                    title="Open mod staging folder in File Explorer"
                    className="px-3 py-2 rounded-lg border border-white/10 bg-white/[0.04] hover:bg-white/10 text-zinc-200 text-sm inline-flex items-center gap-1.5 disabled:opacity-40"
                  >
                    <ExternalLink className="w-4 h-4" /> Open
                  </button>
                </div>
                <div className="mt-2 flex flex-wrap items-center gap-3 text-xs">
                  <button type="button" className="text-zinc-300 hover:text-white" disabled={saving}
                    onClick={()=>setDraft(p=>({...p,stagingDir:""}))}>Use default</button>
                  <button
                    type="button"
                    className="text-amber-200 hover:text-amber-100 inline-flex items-center gap-1"
                    disabled={saving}
                    onClick={async () => {
                      try { await invoke<string>("open_downloads_folder"); }
                      catch (e) { setSaveError(String(e)); }
                    }}
                  >
                    <FolderOpen className="w-3.5 h-3.5" /> Open downloads folder
                  </button>
                  {draft.stagingDir !== settings.stagingDir && <>
                    <button type="button" className="text-amber-200" disabled={saving}
                      onClick={()=>setDraft(p=>({...p,stagingDir:settings.stagingDir}))}>Undo</button>
                    <span className="select-text break-all text-zinc-400">Currently using {settings.stagingDir}</span>
                  </>}
                </div>
              </div>

              <div>
                <label htmlFor="backups-path" className="block text-sm font-medium text-zinc-200 mb-1">
                  Backup folder for saves and vanilla snapshots
                </label>
                <div className="flex gap-2">
                  <input
                    type="text"
                    id="backups-path" value={draft.backupsDir} disabled={saving}
                    onChange={(e) =>
                      setDraft((prev) => ({ ...prev, backupsDir: e.target.value }))
                    }
                    className="flex-1 bg-zinc-950 border border-white/[.08] rounded-lg px-3 py-2 text-sm text-zinc-100"
                  />
                  <button
                    type="button"
                    onClick={() => pickFolder("backupsDir")} disabled={saving}
                    className="px-3 py-2 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-200 text-sm inline-flex items-center gap-1.5"
                  >
                    <FolderOpen className="w-4 h-4" /> Browse
                  </button>
                  <button
                    type="button"
                    disabled={saving || !(draft.backupsDir || settings.backupsDir)}
                    onClick={() => void openFolder(draft.backupsDir || settings.backupsDir)}
                    title="Open backup folder in File Explorer"
                    className="px-3 py-2 rounded-lg border border-white/10 bg-white/[0.04] hover:bg-white/10 text-zinc-200 text-sm inline-flex items-center gap-1.5 disabled:opacity-40"
                  >
                    <ExternalLink className="w-4 h-4" /> Open
                  </button>
                </div>
              </div>

              <label className="flex items-center gap-2.5 text-sm text-zinc-300 cursor-pointer pt-1">
                <input
                  type="checkbox"
                  checked={draft.autoBackupSavesOnSwitch}
                  onChange={(e) =>
                    setDraft((prev) => ({
                      ...prev,
                      autoBackupSavesOnSwitch: e.target.checked,
                    }))
                  }
                  className="rounded border-zinc-700 bg-zinc-950 accent-amber-500"
                />
                Automatically snapshot world &amp; character saves before switching profiles
              </label>

              <div className="pt-2">
                <ManifestTrashCard />
              </div>
            </div>
          </section>

          {/* Client-Host Sync & LAN Discovery */}
          <section id="settings-multiplayer" hidden={category !== "multiplayer"} className="rounded-xl border border-white/[.08] bg-zinc-900/65 p-5 space-y-4">
            <h2 className="text-base font-semibold text-zinc-100">
              File sync &amp; LAN discovery
            </h2>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 items-center">
              <div>
                <label className="block text-xs font-medium text-zinc-400 mb-1">
                  Sync HTTP TCP Port (default 4318)
                </label>
                <input
                  type="number"
                  min={1024}
                  max={65535}
                  value={draft.syncPort}
                  onChange={(e) =>
                    setDraft((prev) => ({
                      ...prev,
                      syncPort: Number(e.target.value) || 4318,
                    }))
                  }
                  className="w-full bg-zinc-950 border border-white/[.08] rounded-lg px-3 py-2 text-sm font-mono text-zinc-100"
                />
              </div>
              <label className="flex items-center gap-2.5 text-sm text-zinc-300 cursor-pointer pt-4">
                <input
                  type="checkbox"
                  checked={draft.lanDiscoveryEnabled}
                  onChange={(e) =>
                    setDraft((prev) => ({
                      ...prev,
                      lanDiscoveryEnabled: e.target.checked,
                    }))
                  }
                  className="rounded border-zinc-700 bg-zinc-950 accent-amber-500"
                />
                Enable LAN Discovery responder (UDP 27051) when hosting Sync
              </label>
            </div>
            {visited.has("multiplayer") && <PersonalSync incoming={jump} review={reviewSync} refresh={refreshSync} discord={()=>showCategory("discord")}/>}
            {visited.has("multiplayer") && (
              <div className="border-t border-white/10 pt-4">
                <MobileCompanionPanel onInstallFile={onInstallFile} />
              </div>
            )}
          </section>

          {/* Nexus Mods & nxm:// */}
          <section id="settings-notifications" hidden={category!=="notifications"} className="rounded-xl border border-white/[.08] bg-zinc-900/65 p-5 space-y-4">
            <h2 className="text-base font-semibold">Notifications</h2><NotificationOptions/>
          </section>
          <section id="settings-mods" hidden={category !== "mods"} className="rounded-xl border border-white/[.08] bg-zinc-900/65 p-5 space-y-4">
            <h2 className="text-base font-semibold text-zinc-100">
              Mod sources
            </h2>
            <p className="text-xs text-zinc-400">Drop a mod archive to install without a key. Connect your own account for supported downloads.</p>
            <ModSourceKeys accounts settings={settings} onKeySetup={onKeySetup}/>

            <UpdateChannelCard
              curseforgeConfigured={settings.curseforgeApiKeyConfigured}
              nexusConfigured={settings.nexusApiKeyConfigured}
              onOpenCurseforgeKey={() => onKeySetup("curseforge")}
            />

            <div className="rounded-xl bg-zinc-950/70 border border-white/[.08] p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <div className="text-sm font-medium text-zinc-100">
                    Download link handlers
                  </div>
                  <div className="text-xs text-zinc-400">
                    Relink Nexus Mods (nxm://) and CurseForge (curseforge://) browser downloads to open in Dragonwilds: Sync.
                  </div>
                </div>
                <button
                  type="button"
                  disabled={saving}
                  onClick={async () => {
                    setSaving(true); setSaveError("");
                    try {
                      await onRegisterNxm();
                      await onRegisterCurseforge();
                    } catch (e) { setSaveError(String(e)); }
                    finally { setSaving(false); }
                  }}
                  className="px-3 py-1.5 rounded-lg text-xs font-semibold bg-amber-400/10 hover:bg-amber-400/15 text-amber-200 border border-amber-300/25 inline-flex items-center gap-1.5 shrink-0 disabled:opacity-45"
                >
                  <Link2 className="w-3.5 h-3.5" /> Relink both
                </button>
              </div>

              <div className="divide-y divide-white/[.07]">
                <div className="flex items-center justify-between gap-4 py-2.5">
                  <div>
                    <div className="text-xs font-medium text-zinc-200 flex items-center gap-2">
                      <span>Nexus Mods (<code className="font-mono text-zinc-300">nxm://</code>)</span>
                      <span className={settings.nxmRegistered ? "text-emerald-400" : "text-zinc-500"}>
                        · {settings.nxmRegistered ? "Linked to Sync" : "Not linked"}
                      </span>
                    </div>
                    <div className="text-[11px] text-zinc-400 mt-0.5">
                      Handles Mod Manager Download buttons on Nexus Mods.
                    </div>
                  </div>
                  <button
                    type="button"
                    disabled={saving}
                    onClick={async () => {
                      setSaving(true); setSaveError("");
                      try { await onRegisterNxm(); } catch (e) { setSaveError(String(e)); } finally { setSaving(false); }
                    }}
                    className="px-3 py-1.5 rounded-lg text-xs font-medium bg-zinc-800 hover:bg-zinc-700 text-zinc-100 border border-zinc-700 inline-flex items-center gap-1.5 shrink-0 disabled:opacity-45"
                  >
                    {settings.nxmRegistered ? (
                      <>
                        <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400" /> Relink nxm://
                      </>
                    ) : (
                      <>
                        <Link2 className="w-3.5 h-3.5 text-amber-400" /> Link nxm://
                      </>
                    )}
                  </button>
                </div>

                <div className="flex items-center justify-between gap-4 pt-2.5">
                  <div>
                    <div className="text-xs font-medium text-zinc-200 flex items-center gap-2">
                      <span>CurseForge (<code className="font-mono text-zinc-300">curseforge://</code>)</span>
                      <span className={settings.curseforgeHandlerRegistered ? "text-emerald-400" : "text-zinc-500"}>
                        · {settings.curseforgeHandlerRegistered ? "Linked to Sync" : "Not linked"}
                      </span>
                    </div>
                    <div className="text-[11px] text-zinc-400 mt-0.5">
                      Handles CurseForge app download links directly in Sync.
                    </div>
                  </div>
                  <button
                    type="button"
                    disabled={saving}
                    onClick={async () => {
                      setSaving(true); setSaveError("");
                      try { await onRegisterCurseforge(); } catch (e) { setSaveError(String(e)); } finally { setSaving(false); }
                    }}
                    className="px-3 py-1.5 rounded-lg text-xs font-medium bg-zinc-800 hover:bg-zinc-700 text-zinc-100 border border-zinc-700 inline-flex items-center gap-1.5 shrink-0 disabled:opacity-45"
                  >
                    {settings.curseforgeHandlerRegistered ? (
                      <>
                        <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400" /> Relink curseforge://
                      </>
                    ) : (
                      <>
                        <Link2 className="w-3.5 h-3.5 text-amber-400" /> Link curseforge://
                      </>
                    )}
                  </button>
                </div>
              </div>
            </div>

            {saveError && <p role="alert" className="text-xs text-rose-200">{saveError}</p>}

          </section>

          {category === "chat" && <div id="settings-chat"><ChatSettings onOpenAi={onOpenAi}/></div>}
          {category === "mcp" && <div id="settings-mcp"><McpServerPanel /></div>}
          {category === "privacy" && <div id="settings-privacy"><BrowserPrivacy /></div>}
          <div id="settings-discord" hidden={category !== "discord"}>{visited.has("discord") && discordPanel}</div>

          {/* Advanced & Mod Author Tools */}
          <section id="settings-advanced" hidden={category !== "advanced"} className="rounded-xl border border-white/[.08] bg-zinc-900/65 p-5 space-y-4">
            {/* Interface Mode: Normal vs Advanced View */}
            <div className="rounded-xl border border-white/10 bg-zinc-950/75 p-4 space-y-3">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div>
                  <h3 className="text-sm font-semibold text-zinc-100">
                    Interface View · Normal vs Advanced
                  </h3>
                  <p className="text-xs text-zinc-400 mt-0.5">
                    You can also flip between <strong>Normal</strong> and <strong>Advanced</strong> anytime from the bottom of the left sidebar.
                  </p>
                </div>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 text-xs">
                <button
                  type="button"
                  aria-pressed={advanced.uiMode === "normal"}
                  onClick={() => setUiMode("normal")}
                  className={`rounded-xl border p-3 text-left transition-colors ${
                    advanced.uiMode === "normal"
                      ? "border-amber-400/55 bg-amber-400/10 text-zinc-50 ring-1 ring-amber-400/20"
                      : "border-white/10 bg-black/25 text-zinc-300 hover:border-white/25"
                  }`}
                >
                  <div className="font-semibold flex items-center justify-between">
                    <span>Normal View (Clean &amp; Simple)</span>
                    {advanced.uiMode === "normal" && (
                      <span className="text-[10px] rounded px-1.5 py-0.5 bg-amber-400/20 text-amber-200">Active</span>
                    )}
                  </div>
                  <p className="mt-1 text-[11px] text-zinc-400 leading-snug">
                    Streamlined sidebar and uncluttered mod lists with just Search, Install, Enable/Disable, Update, and Play — ideal for everyday modding.
                  </p>
                </button>
                <button
                  type="button"
                  aria-pressed={advanced.uiMode === "advanced"}
                  onClick={() => setUiMode("advanced")}
                  className={`rounded-xl border p-3 text-left transition-colors ${
                    advanced.uiMode === "advanced"
                      ? "border-amber-400/55 bg-amber-400/10 text-zinc-50 ring-1 ring-amber-400/20"
                      : "border-white/10 bg-black/25 text-zinc-300 hover:border-white/25"
                  }`}
                >
                  <div className="font-semibold flex items-center justify-between">
                    <span>Advanced View (Full Controls)</span>
                    {advanced.uiMode === "advanced" && (
                      <span className="text-[10px] rounded px-1.5 py-0.5 bg-amber-400/20 text-amber-200">Active</span>
                    )}
                  </div>
                  <p className="mt-1 text-[11px] text-zinc-400 leading-snug">
                    Unlocks bulk select, categories/tags, inline Auto-Update &amp; Channel bars, dependency badges, batch Download Queue, Game Settings, Keybinds, Sync AI, and Mod Author tools.
                  </p>
                </button>
              </div>
            </div>

            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <h2 className="text-base font-semibold text-zinc-100 flex items-center gap-2">
                  <Wrench className="w-4 h-4 text-amber-400" />
                  Advanced &amp; Mod Author tools
                </h2>
                <p className="text-xs text-zinc-400 mt-1">
                  Optional authoring, version override, and diagnostic tools hidden by default to keep everyday mod management clean and simple.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setAllAdvancedSettings(!allAdvancedOn)}
                className={`px-3 py-1.5 rounded-lg text-xs font-semibold border shrink-0 transition-colors ${
                  allAdvancedOn
                    ? "border-zinc-700 bg-zinc-800 text-zinc-200 hover:bg-zinc-700"
                    : "border-amber-300/30 bg-amber-400/15 text-amber-200 hover:bg-amber-400/25"
                }`}
              >
                {allAdvancedOn ? "Reset to player defaults" : anyAdvancedOn ? "Enable all advanced tools" : "Enable Mod Author mode"}
              </button>
            </div>

            <div className="rounded-xl bg-zinc-950/70 border border-white/[.08] divide-y divide-white/[.07]">
              {/* Toggle 1: Mod Author & FOMOD Builder */}
              <div className="p-4 flex flex-wrap items-center justify-between gap-3">
                <label className="flex items-start gap-3 flex-1 min-w-[240px] cursor-pointer">
                  <input
                    type="checkbox"
                    className="size-4 mt-0.5 accent-amber-400 shrink-0"
                    checked={advanced.showModAuthorTools}
                    onChange={(e) => updateAdvancedSettings({ showModAuthorTools: e.target.checked })}
                  />
                  <span>
                    <strong className="block text-sm text-zinc-100 flex items-center gap-1.5">
                      <FileArchive className="w-3.5 h-3.5 text-amber-400" />
                      Mod Author &amp; FOMOD Builder
                    </strong>
                    <span className="block text-xs text-zinc-400 mt-0.5">
                      Show the <strong>Mod Author</strong> workspace in the sidebar and quick search (FOMOD Builder, Quick Build, and Save Manifest generator), and enable right-click <strong>Package mod…</strong> on installed/profile mods to clean, sterilize, and zip tested mods with their licenses. Dropping a <code className="font-mono text-zinc-300">.fomodproj</code> file still opens the builder automatically.
                    </span>
                  </span>
                </label>
                {advanced.showModAuthorTools && onOpenModAuthor && (
                  <button
                    type="button"
                    onClick={onOpenModAuthor}
                    className="px-3 py-1.5 rounded-lg text-xs font-medium border border-amber-300/30 bg-amber-400/10 text-amber-200 hover:bg-amber-400/20 shrink-0"
                  >
                    Open FOMOD Builder
                  </button>
                )}
              </div>

              {/* Toggle 2: Override local version number to match online */}
              <div className="p-4">
                <label className="flex items-start gap-3 cursor-pointer">
                  <input
                    type="checkbox"
                    className="size-4 mt-0.5 accent-amber-400 shrink-0"
                    checked={advanced.allowVersionOverride}
                    onChange={(e) => updateAdvancedSettings({ allowVersionOverride: e.target.checked })}
                  />
                  <span>
                    <strong className="block text-sm text-zinc-100 flex items-center gap-1.5">
                      <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400" />
                      Override local version number to match online
                    </strong>
                    <span className="block text-xs text-zinc-400 mt-0.5">
                      Adds <strong>&ldquo;Override local version number to match online&rdquo;</strong> to mod right-click menus and Update dialogs. Rewrites local <code className="font-mono text-zinc-300">mod.json</code>, <code className="font-mono text-zinc-300">ID.txt</code>, and Sync receipts to match the announced version on Nexus Mods, CurseForge, or GitHub without re-downloading.
                    </span>
                  </span>
                </label>
              </div>

              {/* Toggle 3: Fingerprinting & Save Reference Tracing */}
              <div className="p-4 space-y-3">
                <label className="flex items-start gap-3 cursor-pointer">
                  <input
                    type="checkbox"
                    className="size-4 mt-0.5 accent-amber-400 shrink-0"
                    checked={advanced.showFingerprintTools}
                    onChange={(e) => updateAdvancedSettings({ showFingerprintTools: e.target.checked })}
                  />
                  <span>
                    <strong className="block text-sm text-zinc-100 flex items-center gap-1.5">
                      <Fingerprint className="w-3.5 h-3.5 text-sky-400" />
                      Mod Fingerprinting &amp; Save Reference Tracing
                    </strong>
                    <span className="block text-xs text-zinc-400 mt-0.5">
                      Adds right-click <strong>Fingerprint</strong> on installed and profile mods to inspect SHA-256 digests, asset paths, and save IDs for debugging.
                    </span>
                  </span>
                </label>
                <div className="pl-7 pt-2 border-t border-white/[.06]">
                  <TraceOption />
                </div>
              </div>

              {/* Toggle 4: Local Share (LAN) */}
              <div className="p-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <label className="flex items-start gap-3 flex-1 min-w-[240px] cursor-pointer">
                    <input
                      type="checkbox"
                      className="size-4 mt-0.5 accent-amber-400 shrink-0"
                      checked={advanced.showLocalShare}
                      onChange={(e) => updateAdvancedSettings({ showLocalShare: e.target.checked })}
                    />
                    <span>
                      <strong className="block text-sm text-zinc-100 flex items-center gap-1.5">
                        <Network className="w-3.5 h-3.5 text-emerald-400" />
                        Local Share (LAN)
                      </strong>
                      <span className="block text-xs text-zinc-400 mt-0.5">
                        Show <strong>Local share</strong> in the sidebar to share mod profiles directly across computers on your local network.
                      </span>
                    </span>
                  </label>
                  {advanced.showLocalShare && (
                    <button
                      type="button"
                      onClick={openNetwork}
                      className="px-3 py-1.5 rounded-lg text-xs font-medium border border-amber-300/30 bg-amber-400/10 text-amber-200 hover:bg-amber-400/20 shrink-0"
                    >
                      Open Local Share
                    </button>
                  )}
                </div>
                {visited.has("advanced") && advanced.showLocalShare && (
                  <div className="pl-7 pt-2 border-t border-white/[.06]">
                    <ShareSettings share={network} open={openNetwork} />
                  </div>
                )}
              </div>

              {/* Toggle 5: Captures & Media */}
              <div className="p-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <label className="flex items-start gap-3 flex-1 min-w-[240px] cursor-pointer">
                    <input
                      type="checkbox"
                      className="size-4 mt-0.5 accent-amber-400 shrink-0"
                      checked={advanced.showCaptures}
                      onChange={(e) => updateAdvancedSettings({ showCaptures: e.target.checked })}
                    />
                    <span>
                      <strong className="block text-sm text-zinc-100 flex items-center gap-1.5">
                        <Images className="w-3.5 h-3.5 text-amber-300" />
                        Captures &amp; Media
                      </strong>
                      <span className="block text-xs text-zinc-400 mt-0.5">
                        Show <strong>Captures</strong> in the sidebar for screenshots, clips, GIF creation, and capture folder settings.
                      </span>
                    </span>
                  </label>
                  {advanced.showCaptures && onOpenCaptures && (
                    <button
                      type="button"
                      onClick={onOpenCaptures}
                      className="px-3 py-1.5 rounded-lg text-xs font-medium border border-amber-300/30 bg-amber-400/10 text-amber-200 hover:bg-amber-400/20 shrink-0"
                    >
                      Open Captures
                    </button>
                  )}
                </div>
                {visited.has("advanced") && advanced.showCaptures && (
                  <div className="pl-7 pt-2 border-t border-white/[.06]">
                    <CaptureSettings />
                  </div>
                )}
              </div>
            </div>

            {/* Power-user loader / GitHub tool checks */}
            <div className="rounded-xl bg-zinc-950/70 border border-white/[.08] p-4 space-y-2">
              <div className="text-xs font-semibold uppercase tracking-wider text-zinc-400">
                GitHub Tool &amp; Loader Channels
              </div>
              <ToolSettings />
            </div>

            {/* Manual protocol link fetch */}
            <form
              onSubmit={async (e) => {
                e.preventDefault();
                const uri = downloadLinkInput.trim();
                if (!uri || fetchingLink) return;
                if (!/^(nxm|curseforge):\/\//i.test(uri)) {
                  setSaveError("Paste a valid nxm:// or curseforge:// download link.");
                  return;
                }
                setFetchingLink(true);
                setSaveError("");
                try {
                  await onTriggerDownloadLink(uri);
                  setDownloadLinkInput("");
                } catch (err) {
                  setSaveError(String(err));
                } finally {
                  setFetchingLink(false);
                }
              }}
              className="rounded-xl bg-zinc-950/70 border border-white/[.08] p-4 space-y-2"
            >
              <div>
                <div className="text-xs font-medium text-zinc-200">
                  Manual <code className="font-mono text-zinc-300">nxm://</code> or <code className="font-mono text-zinc-300">curseforge://</code> link fetch
                </div>
                <div className="text-[11px] text-zinc-400 mt-0.5">
                  Paste a raw download protocol URI if your browser did not hand it off to Sync automatically.
                </div>
              </div>
              <div className="flex gap-2">
                <div className="relative flex-1">
                  <Link2 className="w-3.5 h-3.5 text-zinc-500 absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    value={downloadLinkInput}
                    onChange={(e) => setDownloadLinkInput(e.target.value)}
                    placeholder="nxm://runescapedragonwilds/mods/... or curseforge://install?addonId=..."
                    className="w-full bg-zinc-950/70 border border-white/[0.1] rounded-lg pl-9 pr-3 py-1.5 text-xs font-mono text-zinc-100 focus:outline-none focus:border-amber-500"
                  />
                </div>
                <button
                  type="submit"
                  disabled={!downloadLinkInput.trim() || fetchingLink}
                  className="px-3.5 py-1.5 rounded-lg bg-amber-500 hover:bg-amber-400 text-zinc-950 text-xs font-semibold shrink-0 disabled:opacity-40 transition-colors"
                >
                  {fetchingLink ? "Fetching…" : "Fetch & install"}
                </button>
              </div>
            </form>
            {saveError && <p role="alert" className="text-xs text-rose-200">{saveError}</p>}
          </section>
        </div>
      </div>
    </div>
  );
}
