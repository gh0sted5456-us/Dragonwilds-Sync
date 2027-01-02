import "./views/home.css";
import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { ErrorBoundary } from "./components/ErrorBoundary";
import { getSafeStorage, safeStorageGet, safeStorageRemove, safeStorageSet } from "./lib/storage";
import {
  applyThemeToDocument,
  getSavedBgOpacity,
  getSavedTheme,
  saveBgOpacity,
  saveTheme,
  type AppThemeId,
} from "./lib/themes";
import { ThemeBackdrop } from "./components/ThemeBackdrop";
import { useTauriEvent } from "./lib/useTauriEvent";
import { invoke, reportProgress, labelMods } from "./lib/activity";
import { convertFileSrc } from "@tauri-apps/api/core";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { open } from "@tauri-apps/plugin-dialog";
import { confirm, ConfirmationDialog, useConfirmationOpen } from "./components/ConfirmationDialog";
import { openLink } from "./lib/providerLinks";
import { hydrateCrossStoreLinksFromAppData } from "./lib/crossStoreLinks";
import {
  isVerifiedSelfAuthor,
  notifyAuthorIdentityChanged,
  registerApiAuthorMapping,
  useVerifiedAuthor,
} from "./lib/verifiedAuthor";
import { cachedSnapshot } from "./components/SourceCard";
import { updateAdvancedSettings, useAdvancedSettings } from "./lib/advancedSettings";
import { Upload, X, ListChecks, Loader2 } from "lucide-react";
import { CollectionPlan, type Collection } from "./components/CollectionPlan";
import { DownloadQueueDrawer } from "./components/DownloadQueueDrawer";
import {
  classifyQueueAutoInstall,
  enqueueRawEntries,
  isPremiumRequiredError,
  loadDownloadQueue,
  updateQueueItem,
  useDownloadQueue,
  type DownloadQueueInstallMode,
} from "./lib/downloadQueue";
import {
  clearModRestoredArchive,
  isModAutoUpdateEnabled,
  loadAutoUpdatePolicy,
  useAutoUpdatePolicy,
} from "./lib/autoUpdatePolicy";
import {
  loadUpdateChannelPolicy,
  resolvePreferredChannel,
} from "./lib/updateChannelPolicy";
import {
  hydrateEndorsementMetadata,
  isReadyForEndorsementReminder,
  loadTrackedEndorsements,
  markEndorsementNotified,
  markEndorsementStatus,
  needsMetadataHydration,
  recordActiveModPlaytime,
  syncApiEndorsements,
  trackDownloadedNexusMod,
} from "./lib/endorsementTracker";
import { EndorsementTrackerModal } from "./components/EndorsementTrackerModal";
import { StartupUpdatesModal, type StartupUpdateCandidate } from "./components/StartupUpdatesModal";
import { planDownloads } from "./lib/browserDownloads";
import { TopModalDialog } from "./components/TopModalDialog";
import type { AuthorTool } from "./views/ModAuthor";
import type { ModAuditTarget } from "./components/ModAuditView";
const ModAuthor = lazy(() => import("./views/ModAuthor").then(m => ({ default: m.ModAuthor })));
const opening = <p role="status" className="p-5 text-sm text-zinc-400">Opening…</p>;
import { useNavigation } from "./lib/navigation";
import { FindMenu, type Destination } from "./components/FindMenu";
import {TraceMonitor} from "./components/SaveTrace";
import {LauncherUpdate} from "./components/LauncherUpdate";
import {profileKey,sourceFor,saveOrigin,savedOrigin,syncOriginAfterUpdate,type Origin} from "./lib/modOrigins";
import {cacheDownload} from "./components/SourceCard";
import { useTools } from "./components/GitHubUpdates";
import { NotificationNotch,notify,useNotifications } from "./components/Notifications";
import { useModUpdates } from "./components/ModUpdates";
import { chooseProfile, readChoice, rememberChoice } from "./lib/storeProfiles";
import { matchArchive, type ModUpdate } from "./lib/modUpdates";
import { UpdateDialog, type UpdateChoice, type HostDestination } from "./components/UpdateDialog";
import { InstalledMods } from "./components/InstalledMods";
import { ControllerNavigation, useDisplay } from "./components/ControllerNavigation";
import { Sidebar } from "./components/Sidebar";
import { TopBar, type StoreMenuAnchor } from "./components/TopBar";
import { hostedWorld } from "./types";
import type { ServerTarget } from "./components/InstallDestination";
import { InstallModModal } from "./components/InstallModModal";
import { FomodWizardModal } from "./components/FomodWizardModal";
import {
  ProfileSplashModal,
  type SplashState,
} from "./components/ProfileSplashModal";
const CapturesView = lazy(() => import("./views/CapturesView").then(m => ({ default: m.CapturesView })));
const HomeView = lazy(() => import("./views/HomeView").then(m => ({ default: m.HomeView })));
import { ProfilesView } from "./views/ProfilesView";
import { NetworkView, ServerPushReview, useNetworkShare } from "./views/NetworkView";
const HostSyncView = lazy(() => import("./views/HostSyncView").then(m => ({ default: m.HostSyncView })));
import { ModWebTabs } from "./components/ModWebTabs";
const NexusBrowserView = lazy(() => import("./views/NexusBrowserView").then(m => ({ default: m.NexusBrowserView })));
import { SaveImportDialog } from "./components/SaveImportDialog";
const SavesBackupsView = lazy(() => import("./views/SavesBackupsView").then(m => ({ default: m.SavesBackupsView })));
const GameSettingsView = lazy(() => import("./views/GameSettingsView").then(m => ({ default: m.GameSettingsView })));
const KeybindsView = lazy(() => import("./views/KeybindsView").then(m => ({ default: m.KeybindsView })));
const CrashAnalyzerView = lazy(() => import("./views/CrashAnalyzerView").then(m => ({ default: m.CrashAnalyzerView })));
const AiAssistantView = lazy(() => import("./views/AiAssistantView").then(m => ({ default: m.AiAssistantView })));
const SettingsView = lazy(() => import("./views/SettingsView").then(m => ({ default: m.SettingsView })));
import { BatchInstallModal, type BatchInstallSelection } from "./components/BatchInstallModal";
import { ApiKeyGuide } from "./components/ApiKeyGuide";
import { SetupGuide } from "./components/SetupGuide";
import type { ModProvider } from "./components/ProviderBadge";
const AboutView = lazy(() => import("./views/AboutView").then(m => ({ default: m.AboutView })));
import { api } from "./lib/tauri";
import type {
  AppSettings,
  ArchiveInspection,
  DeploymentManifest,
  DownloadProgressEvent,
  EditOwnedModTarget,
  GameImportPreview,
  GameInstallation,
  GamePlatform,
  ImportGameRequest,
  InstallModRequest,
  ModRecord,
  NavTab,
  NexusDownloadRecord,
  NexusModCard,
  PakConflict,
  ProfileModEntry,
  ProfileRecord,
  ServerLogEvent,
  ServerRuntimeStatus,
  ServerWorldRecord,
  SyncProgressEvent,
} from "./types";

import { LauncherMenu, launcherBackgrounds } from "./components/LauncherMenu";
import { SyncProfileModal } from "./components/SyncProfileModal";
import { ModTransferBar } from "./components/ModTransferBar";
import { usePresence } from "./lib/presence";
import { DiscordPresenceSettings } from "./components/DiscordPresenceSettings";

import { Intro } from "./components/Intro";

export default function App() {
  const confirming = useConfirmationOpen();
  const [intro,setIntro]=useState(()=>safeStorageGet("dw_skip_intro")!=="1");
  const [finding,setFinding]=useState(false);
  const [jump,setJump]=useState<Destination>();
  const [activeTab, setPage] = useState<NavTab>("profiles");
  const [homeOpen, setHomeOpen] = useState(false);
  const [authorLoaded, setAuthorLoaded] = useState(false);
  const [homeLoaded, setHomeLoaded] = useState(false);
  const visiblePage=homeOpen ? "home" : activeTab;
  function setActiveTab(tab:NavTab){
    setJump(undefined);
    if(tab==="author") {
      if(activeTab==="author" && !homeOpen && builder!=="home") setBuilder("home");
      setAuthorLoaded(true);
    }
    setHomeOpen(tab==="home");
    if(tab==="home") setHomeLoaded(true);
    else setPage(tab);
  }
  function pickDestination(item:Destination){
    setFinding(false);
    setStoreOpen(null);
    if(item.action==="connections"){setProfileModalTab("accounts");setProfileModalOpen(true);return}
    if(item.action==="mobile"){setProfileModalTab("mobile");setProfileModalOpen(true);return}
    if(item.action==="frameworks"){
      setActiveTab("settings");
      setJump({page:"settings",category:"game",label:"Core Frameworks"});
      window.setTimeout(()=>document.getElementById("core-frameworks-panel")?.scrollIntoView({behavior:"smooth",block:"center"}),180);
      return;
    }
    if(item.page==="servers")setServerPanel(false);
    if(item.page==="nexus")setWww(false);
    if(item.author){
      setAuthorLoaded(true);
      setBuilder(item.author);
    }
    setActiveTab(item.page);
    setJump({...item});
  }
  function closeHome(){
    setHomeOpen(false);
    document.querySelector<HTMLButtonElement>('button[data-page="home"]')?.focus({preventScroll:true});
  }
  const display = useDisplay();
  const network = useNetworkShare(activeTab==="network");

  const [www, setWww] = useState(false);
  const [tabCount, setTabCount] = useState(0);
  const [serverPanel, setServerPanel] = useState(false);
  const [storeOpen,setStoreOpen]=useState<StoreMenuAnchor>(null);
  useEffect(()=>setStoreOpen(null),[visiblePage]);
  useEffect(()=>{
    if(!homeOpen || storeOpen)return;
    const escape=(e:KeyboardEvent)=>{
      if(e.key!=="Escape" || e.defaultPrevented || document.querySelector('dialog[open],[aria-modal="true"],[role="menu"]'))return;
      e.preventDefault();
      closeHome();
    };
    window.addEventListener("keydown",escape);
    return ()=>window.removeEventListener("keydown",escape);
  },[homeOpen,storeOpen]);
  const viewingPanel = activeTab === "servers" && serverPanel;
  const viewingWeb = (activeTab === "nexus" && www) || viewingPanel;
  const [launcherMenuOpen, setLauncherMenuOpen] = useState(false);
  const [profileModalOpen, setProfileModalOpen] = useState(false);
  const [profileModalTab, setProfileModalTab] = useState<"accounts" | "sync" | "mobile" | "usb">("accounts");
  const [gamePid, setGamePid] = useState<{ running: boolean; pid: number | null; exeName?: string | null; storefront?: string | null }>({ running: false, pid: null });
  useEffect(() => {
    invoke<{ running: boolean; pid: number | null; exeName?: string | null; storefront?: string | null }>("get_running_game_pid")
      .then(setGamePid)
      .catch(() => {});
  }, []);
  useTauriEvent<{ running: boolean; pid: number | null; exeName?: string | null; storefront?: string | null }>("game-pid-changed", (ev) => {
    if (ev.payload) setGamePid(ev.payload);
  });
  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if (event.key !== "F2" || event.repeat || event.ctrlKey || event.altKey || event.metaKey) return;
      if (document.querySelector('[aria-modal="true"]')) return;
      event.preventDefault();
      setLauncherMenuOpen(open => !open);
    }
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
    };
  }, []);
  useTauriEvent("launcher-menu-request", () => {
    if (!document.querySelector('[aria-modal="true"]')) setLauncherMenuOpen(open => !open);
  });
  const [helpyBgIndex, setHelpyBgIndex] = useState<number>(() => {
    const saved = Number(safeStorageGet("dw_helpy_bg_idx") ?? "0");
    return Number.isInteger(saved) && saved >= 0 ? saved % launcherBackgrounds.length : 0;
  });
  const [autoRotateBg, setAutoRotateBg] = useState<boolean>(() => {
    const saved = safeStorageGet("dw_home_bg_rotate");
    return saved === null ? true : saved === "true";
  });
  const scenicBackgrounds = launcherBackgrounds
    .map((bg, index) => ({ index, name: bg.name, src: bg.src }))
    .filter((bg) => !bg.src.endsWith("/Dragonwilds.jpg"));
  const [pendingBrowserMod, setPendingBrowserMod] = useState<NexusModCard | null>(
    null
  );
  const [settings, setSettings] = useState<AppSettings | null>(null);
  const [replaySetup, setReplaySetup] = useState(false);
  const setupOpen = !!settings?.setupPending || replaySetup;
  const startupHandled = useRef(false);
  const skippedGame = useRef(false);
  const [requestedProfile, setRequestedProfile] = useState<string | null>(null);
  const [keyGuide, setKeyGuide] = useState<{provider: ModProvider; download?: string; host?:HostDestination} | null>(null);
  function showKeyGuide(provider: ModProvider, download?: string, host?:HostDestination) {
    setNotice(null);
    setKeyGuide({provider, download, host});
  }

  async function savePersonalKey(provider: ModProvider, key: string) {
    if (provider === "nexus") {
      await api.saveNexusApiKey(key);
      notifyAuthorIdentityChanged();
    } else {
      await api.saveCurseforgeApiKey(key);
    }
    setSettings(await api.getSettings());
  }
  useEffect(() => {
    const onCredsChanged = () => {
      void api.getSettings().then(setSettings).catch(() => {});
      notifyAuthorIdentityChanged();
    };
    window.addEventListener("sync-credentials-changed", onCredsChanged);
    return () => window.removeEventListener("sync-credentials-changed", onCredsChanged);
  }, []);
  const [installations, setInstallations] = useState<GameInstallation[]>([]);
  const verifiedAuthor = useVerifiedAuthor();
  const [profiles, setProfiles] = useState<ProfileRecord[]>([]);
  const [allMods, setAllMods] = useState<ModRecord[]>([]);
  const allModsRef = useRef<ModRecord[]>([]);
  allModsRef.current = allMods;
  const downloadQueue = useDownloadQueue();
  const autoUpdatePolicy = useAutoUpdatePolicy();
  const [startupUpdateCandidates, setStartupUpdateCandidates] = useState<StartupUpdateCandidate[]>([]);
  const [startupModalOpen, setStartupModalOpen] = useState(false);
  const [endorseTrackerOpen, setEndorseTrackerOpen] = useState(false);
  const profileStartupCheckedRef = useRef(false);
  const autoQueuedProfileKeysRef = useRef(new Set<string>());
  const [queueOpen, setQueueOpen] = useState(false);
  const [queueRunning, setQueueRunning] = useState(false);
  const [queuePaused, setQueuePaused] = useState(false);
  const [queueActiveId, setQueueActiveId] = useState<string | null>(null);
  const [queueInstallMode, setQueueInstallMode] = useState<DownloadQueueInstallMode>("auto");
  const [queueAutoDeploy, setQueueAutoDeploy] = useState(true);
  const [queueBatchNotice, setQueueBatchNotice] = useState<string | null>(null);
  const queueRunningRef = useRef(false);
  const queuePausedRef = useRef(false);
  const queueInspectionsRef = useRef<Map<string, ArchiveInspection>>(new Map());
  const activeReviewQueueIdRef = useRef<string | null>(null);
  const queueResumeAfterModalRef = useRef(false);
  const queueInstalledInRunRef = useRef(0);
  const [nexusDownloads, setNexusDownloads] = useState<NexusDownloadRecord[]>([]);
  const [profileMods, setProfileMods] = useState<ProfileModEntry[]>([]);
  const [pakConflicts, setPakConflicts] = useState<PakConflict[]>([]);
  const [manifest, setManifest] = useState<DeploymentManifest | null>(null);
  const [directoryAudit, setDirectoryAudit] =
    useState<GameImportPreview | null>(null);
  const [takeoverProgress, setTakeoverProgress] = useState<{
    stage: string;
    percent: number;
    detail: string;
  } | null>(null);
  const [pendingInstall, setPendingInstall] = useState<ArchiveInspection | null>(null);
  const [downloadProgress, setDownloadProgress] =
    useState<DownloadProgressEvent | null>(null);
  const [syncProgress, setSyncProgress] = useState<SyncProgressEvent | null>(
    null
  );
  const [liveServerLogs, setLiveServerLogs] = useState<Record<string, string[]>>(
    {}
  );
  const [hostActive, setHostActive] = useState(false);
  const [serverWorlds, setServerWorlds] = useState<ServerWorldRecord[]>([]);
  const [serverStatuses, setServerStatuses] = useState<ServerRuntimeStatus[]>([]);
  const [activeServerWorldId, setActiveServerWorldId] = useState<string | null>(() =>
    safeStorageGet("dw_active_server_world_id")
  );
  const [serverBusy, setServerBusy] = useState(false);
  const [batchDropPaths, setBatchDropPaths] = useState<string[] | null>(null);

  const refreshTopBarServers = () => {
    void Promise.all([
      api.listServerWorlds().catch(() => [] as ServerWorldRecord[]),
      api.getServerStatuses().catch(() => [] as ServerRuntimeStatus[]),
    ]).then(([worlds, statuses]) => {
      setServerWorlds(worlds);
      setServerStatuses(statuses);
      if (statuses.some((s) => s.running)) setHostActive(true);
      setActiveServerWorldId((prev) => {
        if (prev && worlds.some((w) => w.id === prev)) return prev;
        const first = worlds[0]?.id ?? null;
        if (first) safeStorageSet("dw_active_server_world_id", first);
        return first;
      });
    });
  };

  useEffect(() => {
    refreshTopBarServers();
    const id = window.setInterval(refreshTopBarServers, 15000);
    return () => window.clearInterval(id);
  }, []);

  function handleSelectServerWorld(worldId: string) {
    setActiveServerWorldId(worldId);
    safeStorageSet("dw_active_server_world_id", worldId);
    const w = serverWorlds.find((x) => x.id === worldId);
    if (w) setNotice(`Active server notch switched to "${w.name}".`);
  }

  async function handleToggleServerWorld(worldId: string) {
    const world = serverWorlds.find((w) => w.id === worldId);
    if (!world || serverBusy) return;
    const isRunning = serverStatuses.some((s) => s.worldId === worldId && s.running);
    setServerBusy(true);
    try {
      if (isRunning) {
        await api.stopServerWorld(worldId);
        setNotice(`Stopped dedicated server "${world.name}".`);
      } else {
        await api.startServerWorld(worldId);
        setNotice(`Started dedicated server "${world.name}" on port ${world.gamePort}.`);
      }
      refreshTopBarServers();
    } catch (err) {
      setNotice(`Server action failed for "${world.name}": ${String(err)}`);
    } finally {
      setServerBusy(false);
    }
  }
  const [selectedProfileId, setSelectedProfileId] = useState<string | null>(
    null
  );
  const [splash, setSplash] = useState<SplashState | null>(null);
  const [isDraggingFile, setIsDraggingFile] = useState(false);
  const [crashCount, setCrashCount] = useState(0);
  const [plan,setPlan]=useState<Collection>();
  const [planOpen,setPlanOpen]=useState(false);
  function showPlan(next?:Collection){
    if(next)setPlan(next);
    setHomeOpen(false);
    setActiveTab("profiles");
    setPlanOpen(true);
  }
  const advanced = useAdvancedSettings();
  useEffect(() => {
    void hydrateCrossStoreLinksFromAppData();
  }, []);
  const [builder,setBuilder]=useState<AuthorTool>("home");
  const [builderDrop,setBuilderDrop]=useState<string[]>();
  const [auditTarget,setAuditTarget]=useState<ModAuditTarget|null>(null);
  const [editOwnedModTarget, setEditOwnedModTarget] = useState<EditOwnedModTarget | null>(null);
  const builderRef=useRef(builder);builderRef.current=builder;
  function buildDrop(paths:string[], tool:AuthorTool="studio"){
    updateAdvancedSettings({ showModAuthorTools: true });
    setDropZip("");setBuilder(tool);setBuilderDrop(paths);setActiveTab("author");
  }
  function openEditOwnedMod(target: EditOwnedModTarget) {
    updateAdvancedSettings({ showModAuthorTools: true });
    setDropZip("");
    setEditOwnedModTarget(target);
    setBuilder("publish");
    setActiveTab("author");
  }
  function openModAudit(target: ModAuditTarget){
    updateAdvancedSettings({ showModAuthorTools: true });
    setDropZip("");
    setAuditTarget(target);
    setBuilder("audit");
    setActiveTab("author");
  }
  useEffect(()=>{
    let disposed=false;
    let unlisten:(()=>void)|undefined;
    async function takeProject(){
      try{
        const path=await invoke<string|null>("take_builder_project");
        if(!disposed && path){setIntro(false);buildDrop([path])}
      }catch(e){
        if(!disposed)setNotice(String(e));
      }
    }
    listen("builder-project",()=>{if(!disposed)void takeProject();})
      .then(fn=>{
        if(disposed){fn();}
        else{unlisten=fn;void takeProject();}
      })
      .catch(()=>{});
    return ()=>{disposed=true;unlisten?.()};
  },[]);
  const [authorSource,setAuthorSource]=useState<{path:string}|null>(null);
  const [dropZip,setDropZip]=useState("");
  const [droppedReport,dropReport]=useState<{path:string}>();
  const tabRef=useRef(activeTab);
  tabRef.current=visiblePage;
  function authorDrop(path:string){
    setBuilder("manifest");setDropZip(""); setAuthorSource({path}); setActiveTab("author");
  }
  const [busy, setBusy] = useState(false);

  useEffect(()=>labelMods(allMods),[allMods]);
  const [inbox,openInbox]=useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const noticeType=notice&&/crash (zip|report|bundle)/i.test(notice)?"crash":"system";
  useEffect(()=>{if(notice)notify(notice,noticeType)},[notice,noticeType]);
  useEffect(()=>{
    if(!notice)return;
    const timer=setTimeout(()=>setNotice(null),6000);
    return ()=>clearTimeout(timer);
  },[notice]);

  const activeProfile = profiles.find(p=>p.id===selectedProfileId)
    ?? chooseProfile(profiles,settings?.activePlatform??"steam",null);
  const [direct,setDirect]=useState(false);
  const [loadedStore,setLoadedStore]=useState<GamePlatform|null>(null);
  const loadedStoreRef=useRef<GamePlatform|null>(null);
  loadedStoreRef.current=loadedStore;
  const selectedProfileIdRef=useRef<string|null>(null);
  selectedProfileIdRef.current=selectedProfileId;
  const [directRevision,setDirectRevision]=useState(0);
  useEffect(()=>{
    if(loadedStore && loadedStore===settings?.activePlatform){
      rememberChoice(getSafeStorage(),loadedStore,activeProfile,direct);
    }
  },[loadedStore,settings?.activePlatform,activeProfile,direct]);
  const dedicatedId = direct ? null : hostedWorld(activeProfile);
  const [serverDetected,setServerDetected]=useState(false);
  const serverOnly = serverDetected && !installations.some(i=>i.hasGameExecutable);
  const serverDirectory = direct && serverOnly;
  const serverMods = activeTab==="profiles" && serverDirectory;
  const presence=usePresence(visiblePage,viewingWeb,settings?.activePlatform,
    direct ? directoryAudit ? [...directoryAudit.ue4ssMods,...directoryAudit.runeschemaMods,...directoryAudit.pakMods].filter(m=>m.enabled).length : undefined :
    activeProfile ? profileMods.filter(m=>m.enabled).length : undefined);
  const updates = useModUpdates(activeProfile?.id, profileMods, activeTab==="profiles" && !direct, !!settings?.curseforgeApiKeyConfigured);
  useTools(!!settings&&!setupOpen);
  const currentInstallForPoll =
    installations.find((i) => i.platform === settings?.activePlatform && i.isValid) ?? null;
  const alerts=useNotifications(
    updates.current,
    !!settings&&!setupOpen,
    !!settings?.curseforgeApiKeyConfigured,
    settings?.activePlatform,
    currentInstallForPoll?.rootPath ?? null
  );
  const [requestedUpdate,requestUpdate]=useState<ModUpdate>();
  const [replacement,setReplacement]=useState<ModUpdate>();
  const githubDownload=useRef<{session:string;key:string;target:string;origin:Origin}|null>(null);
  const [chooser,chooseUpdate]=useState<UpdateChoice>();
  const [preferred,prefer]=useState<string>();
  const activeHost=useRef<HostDestination|undefined>(undefined);
  const [reviewHost,setReviewHost]=useState<HostDestination>();
  const [browserHost,setBrowserHost]=useState<HostDestination>();
  const [returnHost,setReturnHost]=useState<string>();
  const [hostRevision,refreshHostMods]=useState(0);
  const sourceHost=useRef<HostDestination|undefined>(undefined);
  sourceHost.current=visiblePage==="nexus"?browserHost:undefined;
  useEffect(()=>{if(activeTab!=="nexus")setBrowserHost(undefined)},[activeTab]);
  function browseServerPage(page:string,server:HostDestination){
    setBrowserHost(server);
    setActiveTab("nexus");
    void openLink(page);
  }
  const [modSearch,searchForMod]=useState("");
  useEffect(()=>{if(activeTab!=="nexus")searchForMod("")},[activeTab]);
  async function chooseProfileUpdate(m:ModRecord){
    try {
      const rows=await invoke<import("./lib/modUpdates").UpdateCandidate[]>("update_candidates",
        {profileId:activeProfile?.id,lane:m.lane,folder:m.folderName});
      const row=rows.find(r=>r.id===m.id);
      if(!row){setNotice("Select a profile containing this mod first.");return}
      const {identity,id:sourceKey,project,page}=sourceFor({managedId:m.id,identity:row.identity,page:m.nexusUrl,project:row.project,version:m.version});
      const pendingUpdate = updates.current.find((u) => u.installed.id === m.id);
      chooseUpdate({
        id:m.id,
        name:m.name,
        identity,
        sourceKey,
        page,
        project,
        installedVersion: m.version || identity?.version || null,
        installedAt: m.installedAt || null,
        latestVersion: pendingUpdate?.file.version || updates.github?.get(m.id) || null,
        latestUploadedAt: pendingUpdate?.file.uploadedAt || null,
      });
    } catch(e){setNotice(String(e))}
  }
  function changedDirect(){
    setDirectRevision(n=>n+1);
    const scan=++auditId.current;
    void api.auditActiveModDirectory().then(value=>{if(scan===auditId.current)setDirectoryAudit(value)}).catch(()=>{if(scan===auditId.current)setDirectoryAudit(null)});
  }
  function reviewArchive(inspection:ArchiveInspection, explicit?:ModUpdate, manualId?:string, host?:HostDestination) {
    if(inspection.saves?.length){
      setPendingInstall(inspection);
      return;
    }
    setReviewHost(host);
    prefer(manualId);
    const match=host||direct||manualId?undefined:explicit??matchArchive(inspection,updates.current,requestedUpdate?.installed.id);
    setReplacement(match);
    if(match)requestUpdate(undefined);
    setPendingInstall(inspection);
  }
  async function downloadUpdate(update:ModUpdate) {
    setBusy(true);
    try {
      const {project,file}=update;
      const inspection=await api.downloadBrowserFile(project,file.fileId);
      reviewArchive({...inspection,downloadSource:{project,file:file.fileId}},update);
    } finally {setBusy(false);}
  }
  function openHost() {
    setReturnHost(undefined);
    setServerPanel(false);
    setActiveTab("servers");
  }
  const activeInstallation =
    installations.find(
      (i) => i.platform === settings?.activePlatform && i.isValid
    ) ??
    installations.find((i) => i.platform === settings?.activePlatform) ??
    null;

  // Staging and launching change the selected profile, not the storefronts.
  // Leave the full installation scan for setup, store changes and explicit rescans.
  const refreshId = useRef(0);
  const auditId = useRef(0);
  async function refreshProfile(id: string, select = false) {
    const ticket = ++refreshId.current;
    const [profs, mods, mf, entries, conflicts] = await Promise.all([
      api.listProfiles(), api.listAllMods(), api.getDeploymentManifest(),
      api.listProfileMods(id), api.getPakConflicts(id),
    ]);
    if (ticket !== refreshId.current) return;
    if (select) {
      if (!profs.some(p=>p.id===id)) throw Error("Profile unavailable. Reopen the profile list.");
      setSelectedProfileId(id);
      setDirect(false);
    }
    setProfiles(profs);
    setAllMods(mods);
    setManifest(mf);
    setProfileMods(entries);
    setPakConflicts(conflicts);
  }

  useTauriEvent<string>("network-profile-changed",({payload})=>{
    void refreshProfile(activeProfile?.id ?? payload).catch(e=>setNotice(String(e)));
    setNotice("Network mods synced. Changes apply on the next deploy or launch.");
    void api.mobileBridgePublishEvent(
      "server_push",
      "Server mod update received",
      "A LAN or synced server pushed updated mods to your PC. Review or deploy when ready.",
      "pc"
    ).catch(()=>{});
  });

  useTauriEvent<string>("mobile-mods-changed",({payload})=>{
    void refreshProfile(activeProfile?.id ?? payload).catch(()=>{});
  });

  useTauriEvent("mobile-check-updates",()=>{
    updates.check();
    if(direct)changedDirect();
  });

  useEffect(()=>{
    const timer=window.setInterval(()=>{
      invoke("personal_sync",{action:"tick"}).catch(e=>setNotice("LAN file update paused for this check. "+String(e)));
    },300000);
    return ()=>window.clearInterval(timer);
  },[]);
  async function refreshAll(overrideProfileId?: string, discoverServers = false) {
    const ticket = ++refreshId.current;
    const scan = ++auditId.current;
    // Only the profile list and host status depend on legacy server discovery.
    const discovery = discoverServers ? invoke("find_server_profiles",{path:null}).catch(()=>null) : Promise.resolve();
    const [s, insts, profs, mods, mf, ndls, syncSt, srvSts, audit] = await Promise.all([
      api.getSettings(),
      api.detectGameInstallations(),
      discovery.then(()=>api.listProfiles()),
      api.listAllMods(),
      api.getDeploymentManifest(),
      api.listNexusDownloads(),
      api.getSyncHostStatus().catch(() => null),
      discovery.then(()=>api.getServerStatuses()).catch(() => []),
      discoverServers ? null : api.auditActiveModDirectory().catch(() => null),
    ]);
    if (ticket !== refreshId.current) return;
    const enteringStore = loadedStoreRef.current !== s.activePlatform;
    const saved = enteringStore ? readChoice(getSafeStorage(), s.activePlatform) : null;
    const requested = overrideProfileId ?? (enteringStore ? null : selectedProfileIdRef.current);
    const active = profs.find(p => p.id === requested) ??
      chooseProfile(profs,s.activePlatform,saved?.id ?? null);
    const [entries,conflicts] = active ? await Promise.all([
      api.listProfileMods(active.id), api.getPakConflicts(active.id)
    ]) : [[],[]];
    if (ticket !== refreshId.current) return;

    // Render the selected storefront, profile and load order together.
    loadedStoreRef.current = s.activePlatform;
    selectedProfileIdRef.current = active?.id ?? null;
    setLoadedStore(s.activePlatform);
    setSelectedProfileId(active?.id ?? null);
    if(overrideProfileId) setDirect(false);
    else if(discoverServers && srvSts.some(st=>st.hasBinary) && !insts.some(i=>i.hasGameExecutable)) setDirect(true);
    else if(saved) setDirect(saved.direct);
    setServerDetected(srvSts.some(st=>st.hasBinary));
    setProfileMods(entries);
    setPakConflicts(conflicts);
    setSettings(s);
    setInstallations(insts);
    setProfiles(profs);
    setAllMods(mods);
    setManifest(mf);
    setNexusDownloads(ndls);
    setDirectoryAudit(audit);
    // On startup the import preview can traverse thousands of files. The staged
    // load order is independent. Discard the preview after a store/folder change.
    if (discoverServers && insts.some(i=>i.isValid && i.platform===s.activePlatform)) {
      void api.auditActiveModDirectory().then(preview => {
        if (scan === auditId.current) setDirectoryAudit(preview);
      }).catch(() => {
        if (scan === auditId.current) setNotice("Could not check the game folder. Review the path in Settings.");
      });
    }
    setHostActive(
      Boolean(syncSt?.running) || srvSts.some((st) => st.running)
    );

  }

  async function finishSetup(platform: GamePlatform | null, folder: string | null, stagingDir?: string) {
    if (platform === null && replaySetup) {
      setReplaySetup(false);
      return;
    }
    const updated = await api.finishSetup(platform, folder, stagingDir);
    skippedGame.current = !!settings?.setupPending && !folder;
    if(!platform) setSettings(updated);
    setReplaySetup(false);
    if (platform) {
      await refreshAll().catch(error => setNotice("Setup saved. Could not refresh the game list. " + String(error)));
    }
  }

  async function runProfileSplash(profileId: string, knownProfiles?: ProfileRecord[]) {
    const profList = knownProfiles ?? profiles;
    const target = profList.find((p) => p.id === profileId) ?? null;
    if (hostedWorld(target)) {
      setSplash(null);
      openHost();
      try {
        await refreshAll(profileId);
      } catch (err) {
        setNotice(String(err));
      }
      return;
    }
    setSplash({
      profileId,
      profile: target,
      percent: 10,
      stage: "checking",
      detail: "Checking active profile & directory links...",
      ready: false,
      error: null,
      launching: false,
    });
    try {
      // Reconcile the profile even if the ID is unchanged. Its list of enabled mods may have changed.
      await api.switchAndDeployProfile(profileId);
      await refreshProfile(profileId, true);
      setSplash((prev) =>
        prev && prev.profileId === profileId
          ? {
              ...prev,
              percent: 100,
              stage: "ready",
              detail: "Profile loaded into game directory — click Enter to launch!",
              ready: true,
            }
          : prev
      );
    } catch (err) {
      setSplash((prev) =>
        prev && prev.profileId === profileId
          ? {
              ...prev,
              percent: 100,
              stage: "error",
              error: String(err),
              ready: false,
            }
          : prev
      );
    }
  }

  useEffect(() => {
    void refreshAll(undefined,true)
      .catch((err) => setNotice(String(err)));
  }, []);

  // A fresh install must choose its game before an installer opt-in can write to it.
  useEffect(() => {
    if (!settings || setupOpen || startupHandled.current) return;
    startupHandled.current = true;
    void (async () => {
        if (await invoke<boolean>("take_integration_opt_in")) {
          if (skippedGame.current) {
            setNotice("Choose a game folder first, then enable Game Integration in Settings.");
          } else try {
            const status = await invoke<{enabled: boolean}>("companion_status");
            if (!status.enabled) await invoke("set_companion", { enabled: true, key: "F8" });
            setNotice("Game Integration enabled. Manage the shortcut in Settings.");
          } catch (error) {
            setNotice(`Game Integration needs setup in Settings. ${String(error)}`);
          }
        }
        const pendingId = await api.takePendingLaunchProfile();
        if (pendingId) setRequestedProfile(pendingId);
    })().catch((err) => setNotice(String(err)));
  }, [settings, setupOpen]);

  useEffect(() => {
    if (!requestedProfile || !settings || setupOpen || keyGuide) return;
    setIntro(false);
    setRequestedProfile(null);
    void api.listProfiles().then(fresh => runProfileSplash(requestedProfile, fresh))
      .catch(error => setNotice(String(error)));
  }, [requestedProfile, settings, setupOpen, keyGuide]);

  async function loadQueueItemFiles(itemId: string) {
    const item = loadDownloadQueue().find((q) => q.id === itemId);
    if (!item) return;
    try {
      const files = await api.getNexusModFiles(item.project);
      const plan = planDownloads(item.project, files);
      const available = [...plan.mains, ...plan.extras];
      const chosen =
        available.find((f) => f.fileId === item.fileId) ??
        plan.primary ??
        plan.mains.find(plan.direct) ??
        available[0];
      updateQueueItem(item.id, {
        availableFiles: available,
        ...(chosen
          ? {
              fileId: chosen.fileId,
              fileName: chosen.fileName,
              fileDisplayName: chosen.name,
              version: chosen.version || item.version,
              sizeBytes: chosen.sizeKb > 0 ? Math.round(chosen.sizeKb * 1024) : null,
            }
          : {}),
      });
    } catch (err) {
      updateQueueItem(item.id, { detail: `Could not load files: ${String(err)}` });
    }
  }

  function openQueueItemReview(itemId: string) {
    const insp = queueInspectionsRef.current.get(itemId);
    if (!insp) {
      updateQueueItem(itemId, { status: "queued", detail: "Re-queued for download" });
      return;
    }
    activeReviewQueueIdRef.current = itemId;
    queueResumeAfterModalRef.current = false;
    setQueueOpen(false);
    reviewArchive(insp);
  }

  useEffect(() => {
    const onOpenEndorse = () => setEndorseTrackerOpen(true);
    window.addEventListener("sync-open-endorsements", onOpenEndorse);
    return () => window.removeEventListener("sync-open-endorsements", onOpenEndorse);
  }, []);

  // Seed Endorsement Tracker from installed mods & download history, hydrating cached/API names & icons
  useEffect(() => {
    for (const m of allMods) {
      if (m.nexusModId && m.nexusModId !== 0) {
        const dlTs = m.installedAt ? Date.parse(m.installedAt) : Date.now();
        const snap = cachedSnapshot({ project: m.nexusModId, page: m.nexusUrl || "" });
        trackDownloadedNexusMod({
          nexusModId: m.nexusModId,
          provider: m.nexusModId < 0 ? "curseforge" : "nexus",
          modName: snap?.title || m.name,
          author: m.author || snap?.author || null,
          version: m.version || snap?.fileVersion || null,
          pageUrl: m.nexusUrl || snap?.page || undefined,
          pictureUrl: snap?.image || null,
          localModId: m.id,
          downloadedAt: Number.isNaN(dlTs) ? Date.now() : dlTs,
          initialStatus:
            m.endorseStatus === "endorsed"
              ? "endorsed"
              : m.endorseStatus === "dismissed"
                ? "skipped"
                : "pending",
        });
      }
    }
    for (const d of nexusDownloads) {
      if (d.nexusModId && d.nexusModId > 0) {
        const dlTs = d.lastDownloadedAt ? Date.parse(d.lastDownloadedAt) : Date.now();
        const localMatch = allMods.find((m) => m.nexusModId === d.nexusModId);
        const snap = cachedSnapshot({ project: d.nexusModId, page: localMatch?.nexusUrl || "" });
        trackDownloadedNexusMod({
          nexusModId: d.nexusModId,
          provider: "nexus",
          modName: snap?.title || localMatch?.name || `Nexus #${d.nexusModId}`,
          author: localMatch?.author || snap?.author || null,
          version: localMatch?.version || snap?.fileVersion || null,
          pictureUrl: snap?.image || null,
          downloadedAt: Number.isNaN(dlTs) ? Date.now() : dlTs,
        });
      }
    }

    // Background-hydrate any tracked Nexus mods still missing real title, author, or thumbnail icon
    const toHydrate = Object.values(loadTrackedEndorsements())
      .filter((e) => e.nexusModId > 0 && needsMetadataHydration(e))
      .slice(0, 16);
    if (!toHydrate.length) return;
    let cancelled = false;
    void (async () => {
      for (let i = 0; i < toHydrate.length && !cancelled; i += 3) {
        const batch = toHydrate.slice(i, i + 3);
        await Promise.allSettled(
          batch.map(async (entry) => {
            const detail = await api.getNexusModDetail(entry.nexusModId);
            if (cancelled || !detail) return;
            if (detail.author || detail.uploaderName) {
              registerApiAuthorMapping({
                author: detail.author,
                uploaderName: detail.uploaderName,
                uploaderMemberId: detail.uploaderMemberId,
                modId: detail.modId,
              });
            }
            hydrateEndorsementMetadata(entry.nexusModId, {
              modName: detail.name,
              author: detail.author || detail.uploaderName || null,
              version: detail.version,
              pictureUrl: detail.pictureUrl,
              pageUrl: `https://www.nexusmods.com/runescapedragonwilds/mods/${detail.modId}`,
            });
          })
        );
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [allMods, nexusDownloads]);

  // Sync official Nexus API endorsements once API key is connected
  useEffect(() => {
    if (!settings?.nexusApiKeyConfigured) return;
    let cancelled = false;
    api
      .getNexusUserEndorsements()
      .then((list) => {
        if (!cancelled) syncApiEndorsements(list);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [settings?.nexusApiKeyConfigured]);

  // Track active game playtime per enabled mod + fire 15-minute endorsement reminder notifications
  useEffect(() => {
    const tick = () => {
      if (gamePid.running) {
        const enabledIds = Array.from(
          new Set(
            (profileMods.length
              ? profileMods.filter((e) => e.enabled).map((e) => e.modRecord.nexusModId)
              : allMods.map((m) => m.nexusModId)
            ).filter((id): id is number => typeof id === "number" && id !== 0)
          )
        );
        if (enabledIds.length > 0) {
          recordActiveModPlaytime(enabledIds, 60);
        }
      }

      const now = Date.now();
      const map = loadTrackedEndorsements();
      const newlyReady = Object.values(map).filter(
        (e) =>
          isReadyForEndorsementReminder(e, now, verifiedAuthor) &&
          !isVerifiedSelfAuthor(e.author, verifiedAuthor.username, {
            nexusModId: e.nexusModId > 0 ? e.nexusModId : undefined,
            identity: verifiedAuthor,
          }) &&
          (!e.lastNotifiedAt || now - e.lastNotifiedAt > 6 * 60 * 60 * 1000)
      );
      if (newlyReady.length > 0) {
        const sample = newlyReady
          .slice(0, 2)
          .map((e) => e.modName)
          .join(", ");
        const suffix = newlyReady.length > 2 ? ` +${newlyReady.length - 2} more` : "";
        notify(
          `Endorsement Tracker · ${newlyReady.length} mod${newlyReady.length === 1 ? "" : "s"} (${sample}${suffix}) ready to endorse! Click to endorse, remind later, or confirm.`,
          "endorsements",
          `endorse-ready:${newlyReady.map((e) => e.nexusModId).sort().join(",")}:${Math.floor(now / (6 * 60 * 60 * 1000))}`,
          undefined,
          "endorsements"
        );
        markEndorsementNotified(
          newlyReady.map((e) => e.nexusModId),
          now
        );
      }
    };
    const initial = window.setTimeout(tick, 12000);
    const interval = window.setInterval(tick, 60000);
    return () => {
      window.clearTimeout(initial);
      window.clearInterval(interval);
    };
  }, [gamePid.running, profileMods, allMods, verifiedAuthor]);

  function queueModUpdatesIntoDownloadQueue(modUpdates: ModUpdate[], startNow = true) {
    if (!modUpdates.length) return;
    const { addedCount } = enqueueRawEntries(
      modUpdates.map((u) => ({
        project: u.project,
        fileId: u.file.fileId,
        modName: u.installed.name,
        version: u.file.version,
        fileName: u.file.fileName || u.file.name,
        sizeBytes: u.file.sizeKb > 0 ? u.file.sizeKb * 1024 : null,
        pageUrl: u.url,
        author: u.installed.author || undefined,
      }))
    );
    if (addedCount > 0) {
      setNotice(
        `Queued ${addedCount} mod update${addedCount === 1 ? "" : "s"} in the Download Queue.`
      );
      if (startNow) {
        window.setTimeout(() => {
          void runDownloadQueueBatch();
        }, 120);
      }
    }
  }

  // Profile-mode Startup Confirmation + Live Always-Keep-Updated feed into Download Queue
  useEffect(() => {
    if (direct || !activeProfile?.id || !updates.current.length) return;
    const scopeId = `profile:${activeProfile.id}`;
    const optedIn = updates.current.filter((u) =>
      isModAutoUpdateEnabled(autoUpdatePolicy, scopeId, u.installed.id)
    );
    if (!optedIn.length) return;

    if (!profileStartupCheckedRef.current) {
      profileStartupCheckedRef.current = true;
      setStartupUpdateCandidates(
        optedIn.map((u) => ({
          key: `profile:${u.installed.id}:${u.project}:${u.file.fileId}`,
          update: u,
          autoUpdateEnabled: true,
        }))
      );
      setStartupModalOpen(true);
      return;
    }

    // While Sync remains open, feed newly discovered opted-in updates straight into the queue
    const fresh: ModUpdate[] = [];
    for (const u of optedIn) {
      const sig = `${u.installed.id}:${u.project}:${u.file.fileId}`;
      if (!autoQueuedProfileKeysRef.current.has(sig)) {
        autoQueuedProfileKeysRef.current.add(sig);
        fresh.push(u);
      }
    }
    if (fresh.length > 0) {
      queueModUpdatesIntoDownloadQueue(fresh, true);
    }
  }, [direct, activeProfile?.id, updates.current, autoUpdatePolicy]);

  async function runDownloadQueueBatch() {
    if (queueRunningRef.current) return;
    setQueueBatchNotice(null);
    try {
      const pre = await invoke<{ ok: boolean; blockers: string[] }>("preflight_mod_download", {
        worldId: null,
      });
      if (!pre.ok) {
        setQueueBatchNotice(pre.blockers.join(" · "));
        setQueueOpen(true);
        return;
      }
    } catch {
      // proceed if preflight unavailable
    }

    queueRunningRef.current = true;
    queuePausedRef.current = false;
    setQueueRunning(true);
    setQueuePaused(false);
    let pausedForModal = false;

    try {
      while (queueRunningRef.current && !queuePausedRef.current) {
        const nextItem = loadDownloadQueue().find((q) => q.status === "queued");
        if (!nextItem) break;

        setQueueActiveId(nextItem.id);
        const hasProviderKey =
          nextItem.project < 0
            ? Boolean(settings?.curseforgeApiKeyConfigured)
            : Boolean(settings?.nexusApiKeyConfigured);

        if (!hasProviderKey) {
          updateQueueItem(nextItem.id, {
            status: "needs_manual",
            detail:
              nextItem.project < 0
                ? "Connect CurseForge API key in Settings or use File Page."
                : "Connect Nexus API key in Settings or click File Page → Mod Manager Download.",
          });
          continue;
        }

        // 1. Resolve file if none pre-selected & apply user's Update Channel preference
        let effectiveProject = nextItem.project;
        let targetFileId = nextItem.fileId;
        let targetFileName = nextItem.fileName;
        let targetFileVersion = nextItem.version;
        let targetSizeBytes = nextItem.sizeBytes ?? null;
        if (!targetFileId) {
          updateQueueItem(nextItem.id, {
            status: "resolving",
            detail: "Resolving primary download file…",
          });
          try {
            const files = await api.getNexusModFiles(effectiveProject);
            const plan = planDownloads(effectiveProject, files);
            const available = [...plan.mains, ...plan.extras];
            const chosen =
              plan.primary ??
              plan.mains.find(plan.direct) ??
              plan.extras.find(plan.direct);
            if (!chosen) {
              updateQueueItem(nextItem.id, {
                status: "needs_manual",
                availableFiles: available,
                detail: "No direct-download file found — open File Page.",
              });
              continue;
            }
            targetFileId = chosen.fileId;
            targetFileName = chosen.fileName;
            targetFileVersion = chosen.version || nextItem.version;
            targetSizeBytes = chosen.sizeKb > 0 ? Math.round(chosen.sizeKb * 1024) : null;
            updateQueueItem(nextItem.id, {
              fileId: chosen.fileId,
              fileName: chosen.fileName,
              fileDisplayName: chosen.name,
              version: targetFileVersion,
              sizeBytes: targetSizeBytes,
              availableFiles: available,
            });
          } catch (err) {
            updateQueueItem(nextItem.id, {
              status: "error",
              detail: String(err),
            });
            continue;
          }
        }

        // Apply Update Channel preference (e.g. route large mods >= threshold to CurseForge to avoid Nexus speed cap)
        const channelPolicy = loadUpdateChannelPolicy();
        const wantsCurseforge =
          effectiveProject > 0 &&
          Boolean(settings?.curseforgeApiKeyConfigured) &&
          (channelPolicy.mode === "curseforge" ||
            (channelPolicy.mode === "curseforge_large" &&
              targetSizeBytes !== null &&
              targetSizeBytes >= channelPolicy.largeModThresholdMb * 1024 * 1024));
        const wantsNexus =
          effectiveProject < 0 &&
          Boolean(settings?.nexusApiKeyConfigured) &&
          channelPolicy.mode === "nexus" &&
          typeof nextItem.alternateProject === "number" &&
          nextItem.alternateProject > 0;

        if (wantsCurseforge) {
          try {
            let cfProjectId =
              typeof nextItem.alternateProject === "number" && nextItem.alternateProject < 0
                ? nextItem.alternateProject
                : null;
            if (!cfProjectId) {
              const normTarget = nextItem.modName.toLowerCase().replace(/[^a-z0-9]/g, "");
              if (normTarget.length >= 3) {
                const hits = await api.searchNexusMods(
                  nextItem.modName,
                  "all",
                  "downloads",
                  1,
                  "curseforge"
                );
                const exact = hits.find(
                  (h) =>
                    h.modId < 0 &&
                    h.name.toLowerCase().replace(/[^a-z0-9]/g, "") === normTarget
                );
                if (exact) cfProjectId = exact.modId;
              }
            }
            if (cfProjectId) {
              const cfFiles = await api.getNexusModFiles(cfProjectId);
              const cfPlan = planDownloads(cfProjectId, cfFiles);
              const cfChosen =
                cfPlan.primary ??
                cfPlan.mains.find(cfPlan.direct) ??
                cfPlan.extras.find(cfPlan.direct);
              if (cfChosen && cfPlan.direct(cfChosen)) {
                const chDecision = resolvePreferredChannel({
                  nexusProjectId: effectiveProject,
                  curseforgeProjectId: cfProjectId,
                  nexusConfigured: Boolean(settings?.nexusApiKeyConfigured),
                  curseforgeConfigured: Boolean(settings?.curseforgeApiKeyConfigured),
                  estimatedSizeBytes: targetSizeBytes ?? cfChosen.sizeKb * 1024,
                  policy: channelPolicy,
                });
                effectiveProject = cfProjectId;
                targetFileId = cfChosen.fileId;
                targetFileName = cfChosen.fileName || targetFileName;
                targetFileVersion = cfChosen.version || targetFileVersion;
                targetSizeBytes =
                  cfChosen.sizeKb > 0 ? Math.round(cfChosen.sizeKb * 1024) : targetSizeBytes;
                updateQueueItem(nextItem.id, {
                  project: cfProjectId,
                  provider: "curseforge",
                  fileId: cfChosen.fileId,
                  fileName: targetFileName,
                  version: targetFileVersion,
                  sizeBytes: targetSizeBytes,
                  channelReason: chDecision.reason,
                  detail: chDecision.reason,
                });
              }
            }
          } catch {
            // Fall back seamlessly to Nexus if CurseForge mirror lookup fails
          }
        } else if (wantsNexus && nextItem.alternateProject) {
          try {
            const nxFiles = await api.getNexusModFiles(nextItem.alternateProject);
            const nxPlan = planDownloads(nextItem.alternateProject, nxFiles);
            const nxChosen =
              nxPlan.primary ??
              nxPlan.mains.find(nxPlan.direct) ??
              nxPlan.extras.find(nxPlan.direct);
            if (nxChosen) {
              effectiveProject = nextItem.alternateProject;
              targetFileId = nxChosen.fileId;
              targetFileName = nxChosen.fileName || targetFileName;
              targetFileVersion = nxChosen.version || targetFileVersion;
              updateQueueItem(nextItem.id, {
                project: effectiveProject,
                provider: "nexus",
                fileId: nxChosen.fileId,
                fileName: targetFileName,
                version: targetFileVersion,
                channelReason: "Preferred update channel: Nexus Mods",
              });
            }
          } catch {
            // Fall back to CurseForge
          }
        }

        if (queuePausedRef.current) break;

        // 2. Download & inspect archive
        updateQueueItem(nextItem.id, {
          status: "downloading",
          detail: targetFileName
            ? `Downloading ${targetFileName} (${effectiveProject < 0 ? "CurseForge" : "Nexus"})…`
            : "Downloading archive…",
        });

        let inspection: ArchiveInspection;
        try {
          const raw = await api.downloadBrowserFile(effectiveProject, targetFileId!);
          inspection = {
            ...raw,
            version: targetFileVersion || raw.version,
            downloadSource: { project: effectiveProject, file: targetFileId! },
          };
        } catch (err) {
          const msg = String(err);
          if (effectiveProject > 0 && isPremiumRequiredError(msg)) {
            updateQueueItem(nextItem.id, {
              status: "needs_manual",
              detail:
                "Nexus Free account — click File Page → Mod Manager Download to send to Sync.",
            });
          } else {
            updateQueueItem(nextItem.id, {
              status: "error",
              detail: msg,
            });
          }
          continue;
        } finally {
          setDownloadProgress(null);
        }

        // 3. Hands-free Auto-Install OR Interactive Review / FOMOD
        let reviewReason: string | undefined;
        if (queueInstallMode === "auto") {
          const cls = classifyQueueAutoInstall(inspection, allModsRef.current, direct);
          if (cls.autoInstall && cls.payload) {
            const payload = cls.payload;
            const identity = payload.identity;
            const modName =
              identity?.name ||
              payload.saveManifest?.name ||
              inspection.suggestedName ||
              nextItem.modName;
            const modVersion =
              targetFileVersion ||
              identity?.version ||
              payload.saveManifest?.version ||
              inspection.version ||
              "1.0.0";
            const modAuthor = identity?.author || inspection.author || nextItem.author || "";
            const req: InstallModRequest = {
              scanSaves: false,
              sessionId: inspection.sessionId,
              tempExtractDir: inspection.tempExtractDir,
              contentRoot: payload.contentRoot,
              name: modName,
              folderName:
                payload.suggestedLane === "vanilla_pak"
                  ? cls.existingProfileMod?.folderName || payload.suggestedFolderName
                  : payload.suggestedFolderName,
              version: modVersion,
              source: { project: effectiveProject, file: targetFileId! },
              update: cls.existingProfileMod
                ? {
                    id: cls.existingProfileMod.id,
                    installedAt: cls.existingProfileMod.installedAt,
                    allowMismatch: false,
                  }
                : undefined,
              author: modAuthor,
              lane: payload.suggestedLane,
              isMaster:
                cls.existingProfileMod?.isMaster ?? (direct ? false : payload.suggestMaster),
              archiveName: inspection.archiveName,
              nexusModId: effectiveProject > 0 ? effectiveProject : null,
              nexusFileId: effectiveProject > 0 ? targetFileId : null,
              profileId: direct ? null : activeProfile?.id ?? null,
              fomodConfig: null,
              fomodSelection: null,
              storeVariant: null,
              keepExtract: false,
            };

            updateQueueItem(nextItem.id, {
              status: "installing",
              detail: cls.existingProfileMod
                ? `Updating ${modName}…`
                : `Installing ${modName}…`,
            });

            try {
              const shouldArchive = loadAutoUpdatePolicy().archiveBeforeUpdate;
              if (direct) {
                await invoke("install_direct", {
                  request: req,
                  scanSaves: false,
                  updatePath: null,
                  source: req.source ?? null,
                  allowMismatch: false,
                  archiveBeforeUpdate: shouldArchive,
                });
              } else {
                if (shouldArchive && cls.existingProfileMod?.stagingPath) {
                  await invoke("archive_mod_version", {
                    targetPath: cls.existingProfileMod.stagingPath,
                    modName: cls.existingProfileMod.name,
                    lane: cls.existingProfileMod.lane,
                    version: cls.existingProfileMod.version || null,
                    keepMax: loadAutoUpdatePolicy().maxArchivesPerMod,
                  }).catch(() => {});
                }
                const saved = await api.commitModInstall(req);
                clearModRestoredArchive(saved.id);
                allModsRef.current = [
                  ...allModsRef.current.filter((m) => m.id !== saved.id),
                  saved,
                ];
              }
              cacheDownload(req.source);
              queueInstalledInRunRef.current += 1;
              updateQueueItem(nextItem.id, {
                status: "installed",
                detail: direct
                  ? "Installed to game folder ✓"
                  : cls.existingProfileMod
                    ? `Updated to v${modVersion} ✓`
                    : "Installed to profile ✓",
              });
              continue;
            } catch (installErr) {
              reviewReason = `Needs review: ${String(installErr)}`;
            }
          } else {
            reviewReason = cls.reason;
          }
        } else {
          reviewReason = "Review mode enabled";
        }

        // Pause cleanly for FOMOD wizard or manual review — resumes automatically when finished!
        queueInspectionsRef.current.set(nextItem.id, inspection);
        updateQueueItem(nextItem.id, {
          status: "needs_review",
          detail: reviewReason || "Open installer to finish",
        });
        activeReviewQueueIdRef.current = nextItem.id;
        queueResumeAfterModalRef.current = true;
        pausedForModal = true;
        setQueueOpen(false);
        reviewArchive(inspection);
        break;
      }
    } finally {
      setQueueActiveId(null);
      setDownloadProgress(null);
      queueRunningRef.current = false;
      setQueueRunning(false);
    }

    if (!pausedForModal && !queuePausedRef.current && queueInstalledInRunRef.current > 0) {
      const installedCount = queueInstalledInRunRef.current;
      queueInstalledInRunRef.current = 0;
      try {
        if (direct) {
          changedDirect();
          const msg = `Download Queue complete: installed ${installedCount} mod${installedCount === 1 ? "" : "s"} to game folder ✓`;
          setQueueBatchNotice(msg);
          setNotice(msg);
        } else if (queueAutoDeploy && activeProfile && !dedicatedId && activeInstallation?.isValid) {
          const result = await api.switchAndDeployProfile(activeProfile.id);
          await refreshProfile(activeProfile.id, true);
          const msg = `Download Queue complete: installed & deployed ${installedCount} mod${installedCount === 1 ? "" : "s"} to ${result.profileName} ✓`;
          setQueueBatchNotice(msg);
          setNotice(msg);
        } else {
          await (activeProfile ? refreshProfile(activeProfile.id) : refreshAll());
          const msg = `Download Queue complete: staged ${installedCount} mod${installedCount === 1 ? "" : "s"} ✓`;
          setQueueBatchNotice(msg);
          setNotice(msg);
        }
      } catch (err) {
        const msg = `Installed ${installedCount} mod(s), refresh/deploy note: ${String(err)}`;
        setQueueBatchNotice(msg);
        setNotice(msg);
      }
    }
  }

  function finishActiveQueueModal(outcome: "installed" | "skipped") {
    const qid = activeReviewQueueIdRef.current;
    if (!qid) return;
    activeReviewQueueIdRef.current = null;
    queueInspectionsRef.current.delete(qid);
    if (outcome === "installed") {
      queueInstalledInRunRef.current += 1;
      updateQueueItem(qid, { status: "installed", detail: "Installed ✓" });
    } else {
      updateQueueItem(qid, { status: "skipped", detail: "Skipped by user" });
    }
    if (queueResumeAfterModalRef.current) {
      queueResumeAfterModalRef.current = false;
      window.setTimeout(() => {
        void runDownloadQueueBatch();
      }, 150);
    }
  }

  const batch=useRef<{project:number;files:number[];host?:HostDestination} | null>(null);
  async function downloadBatch(project:number,file:number,others:number[]=[],host=browserHost){
    if(project<0?!settings?.curseforgeApiKeyConfigured:!settings?.nexusApiKeyConfigured)
      throw Error("Set up a personal key for this source first.");
    setBusy(true);
    setNotice("Downloading from "+(project<0?"CurseForge":"Nexus Mods")+"…");
    try{
      const inspection=await api.downloadBrowserFile(project,file);
      batch.current=others.length?{project,files:others,host:host && {...host,path:undefined,reason:undefined}}:null;
      reviewArchive({...inspection,downloadSource:{project,file}},undefined,undefined,host);
      setNotice(inspection.saves?.length?null:others.length?"Review this archive. "+others.length+" more to follow.":"Archive downloaded. Review the install options.");
    }catch(error){
      batch.current=null;
      setNotice(String(error));
      throw error;
    }finally{setBusy(false)}
  }
  useEffect(()=>{
    const next=batch.current;
    if(!next||pendingInstall||busy||chooser)return;
    batch.current=null;
    const [first,...rest]=next.files;
    void downloadBatch(next.project,first,rest,next.host).catch(()=>{});
  },[pendingInstall,busy,chooser]);
  const [incomingArchives, setIncomingArchives] = useState<Array<{kind:"nxm" | "curseforge" | "file"; value:string; host?:HostDestination}|{kind:"saves";value:string[];host?:undefined}>>([]);
  const [saveRevision,refreshSaves]=useState(0);
  function queueSaves(paths:string[]){
    if(paths.length)setIncomingArchives(queue=>[...queue,{kind:"saves",value:paths}]);
  }
  async function inspectSaves(paths:string[]){
    setBusy(true);setNotice(null);
    try{reviewArchive(await invoke<ArchiveInspection>("inspect_save_files",{paths}))}
    catch(e){setNotice(String(e))}
    finally{setBusy(false)}
  }
  useEffect(() => {
    let disposed = false;
    let unlisten: (() => void) | undefined;
    listen<string>("companion-request", ({ payload }) => {
      if (disposed) return;
      if (document.querySelector('[aria-modal="true"]:not(.sync-intro)')) return;
      setIntro(false);
      setHomeOpen(false);
      if (payload === "menu") setLauncherMenuOpen(true);
      if (payload === "profiles" || payload === "nexus" || payload === "captures") {
        setLauncherMenuOpen(false);
        setActiveTab(payload);
      }
    })
      .then((fn) => {
        if (disposed) {
          fn();
          return;
        }
        unlisten = fn;
        return invoke("companion_ready");
      })
      .catch((err) => {
        if (!disposed) setNotice(String(err));
      });
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, []);
  useTauriEvent("crash-bundle-ready", () => {
    setCrashCount(n => n + 1);
    setNotice("Crash ZIP ready in Help Center → Saved.");
  });
  useTauriEvent<string>("crash-bundle-error", event => setNotice(event.payload));
  useTauriEvent<string>("capture-error", event => setNotice(event.payload));
  useTauriEvent<number>("captures-added", event => setNotice(`Saved ${event.payload} new capture(s).`));
  useTauriEvent<string>("provider-status", event => setNotice(event.payload));
  useTauriEvent<string>("provider-archive", event => setIncomingArchives(paths => [...paths, {kind:"file", value:event.payload,host:sourceHost.current}]));

  useEffect(() => {
    if (busy || chooser || pendingInstall || intro || setupOpen || splash || dropZip || launcherMenuOpen || keyGuide || !settings || !incomingArchives.length) return;
    setIncomingArchives(paths => paths.slice(1));
    const {kind, value, host} = incomingArchives[0];
    if(kind==="saves") void inspectSaves(value);
    else if (kind === "nxm") void handleNxmLink(value,host);
    else if (kind === "curseforge") void handleCurseforgeLink(value,host);
    else void handleInspectArchive(value,undefined,host);
  }, [busy, chooser, pendingInstall, incomingArchives, intro, setupOpen, splash, dropZip, launcherMenuOpen, keyGuide, settings]);

  // Listen for native Tauri drag & drop (.zip / .7z / .rar)
  useEffect(() => {
    let unlistenDrop: (() => void) | undefined;
    let disposed = false;
    getCurrentWebview()
      .onDragDropEvent((event) => {
        if (document.querySelector("dialog[data-key-setup][open], dialog[data-setup-guide][open], dialog[data-top-modal][open]")) { setIsDraggingFile(false); return; }
        if (event.payload.type === "over") {
          setIsDraggingFile(true);
        } else if (event.payload.type === "drop") {
          setIsDraggingFile(false);
          const [path]=event.payload.paths;
          if(path && /\.sync$/i.test(path)){
            if(event.payload.paths.length!==1){setNotice("Drop one .sync file at a time.");return}
            pickDestination({page:"settings",category:"multiplayer",label:"Sync Profile",syncFile:path});
            return;
          }
          if(path && /\.syncreport$/i.test(path)){
            if(event.payload.paths.length!==1){setNotice("Drop one Sync report at a time.");return}
            setNotice(null);setActiveTab("crashes");dropReport({path});return;
          }
          if (tabRef.current === "crashes") {
            if (!path || event.payload.paths.length !== 1 || !/\.(zip|dmp|runtime-xml|xml|log|txt|json)$/i.test(path)) {
              setNotice("Drop one Sync report, ZIP, dump or log at a time.");
            } else {
              setNotice(null);
              window.dispatchEvent(new CustomEvent("sync-inspect-drop", {detail:path}));
            }
            return;
          }
          if(path && tabRef.current==="saves" && document.querySelector("[data-save-library]")){
            queueSaves(event.payload.paths);return;
          }
          if(path && tabRef.current==="saves" && event.payload.paths.length===1 && /\.(json|sav|backup|bak)$/i.test(path)){
            window.dispatchEvent(new CustomEvent(document.querySelector("[data-clean-save]")?"sync-clean-drop":"sync-character-drop",{detail:path}));return;
          }
          if(path && event.payload.paths.length===1 && (/(^|[\\/])collection\.json$/i.test(path)||tabRef.current==="profiles"&&/\.json$/i.test(path))){
            void invoke<Collection>("manager_import",{kind:"collection",path}).then(showPlan).catch(e=>setNotice(String(e)));
          }
          else if(path && tabRef.current==="author" && builderRef.current==="publish" && event.payload.paths.every(p=>/\.(png|jpe?g|webp|gif|bmp)$/i.test(p))){
            window.dispatchEvent(new CustomEvent("sync-author-media-drop", { detail: event.payload.paths }));
          }
          else if(path && tabRef.current==="author" && builderRef.current==="publish" && event.payload.paths.every(p=>/\.(zip|7z|rar)$/i.test(p))){
            window.dispatchEvent(new CustomEvent("sync-author-archive-drop", { detail: event.payload.paths }));
          }
          else if(path && tabRef.current==="author" && builderRef.current!=="manifest") buildDrop(event.payload.paths,builderRef.current);
          else if(path && /\.fomodproj$/i.test(path)) buildDrop(event.payload.paths);
          else if(path && tabRef.current==="author" && (event.payload.paths.length>1||/\.(7z|rar|fomod|lnk)$/i.test(path))) buildDrop(event.payload.paths);
          else if (event.payload.paths.length > 1 && event.payload.paths.every((p) => /\.(zip|7z|rar)$/i.test(p))) {
            setBatchDropPaths(event.payload.paths);
          }
          else if (!path || event.payload.paths.length!==1) setNotice("Drop mod archives (.zip, .7z, .rar) or one file at a time.");
          else if(tabRef.current==="author") authorDrop(path);
          else if((tabRef.current==="servers" || (tabRef.current==="profiles" && activeHost.current)) && /\.(zip|7z|rar)$/i.test(path)){
            const host=activeHost.current;
            if(!host || host.reason)setNotice(host?.reason??"Open a server profile in Host before dropping an archive.");
            else setIncomingArchives(queue=>[...queue,{kind:"file",value:path,host}]);
          }
          else if(/\.(zip|7z|rar)$/i.test(path) && ["profiles","home","nexus"].includes(tabRef.current)){
            // Resolve with the current profile and wait for any open installer to finish.
            setIncomingArchives(queue=>[...queue,{kind:"file",value:path,host:sourceHost.current}]);
          }
          else if(/\.zip$/i.test(path)) setDropZip(path);
          else if(/\.(7z|rar)$/i.test(path)) setIncomingArchives(queue=>[...queue,{kind:"file",value:path}]);
          else authorDrop(path);
        } else {
          setIsDraggingFile(false);
        }
      })
      .then((fn) => {
        if(disposed) fn(); else unlistenDrop = fn;
      })
      .catch(() => {});

    return () => {
      disposed = true;
      if (unlistenDrop) unlistenDrop();
    };
  }, []);

  useEffect(() => {
    if (!busy) setDownloadProgress(null);
  }, [busy]);

  // Listen for nxm:// deep links and download progress
  const syncClearTimer = useRef<number | undefined>(undefined);
  const takeoverClearTimer = useRef<number | undefined>(undefined);
  useEffect(() => {
    return () => {
      window.clearTimeout(syncClearTimer.current);
      window.clearTimeout(takeoverClearTimer.current);
    };
  }, []);
  useTauriEvent<string>("nxm-link", (ev) => {
    setIncomingArchives(paths => [...paths, {kind:"nxm", value:ev.payload,host:sourceHost.current}]);
  });
  useTauriEvent<string>("curseforge-link", (ev) => {
    setIncomingArchives(paths => [...paths, {kind:"curseforge", value:ev.payload,host:sourceHost.current}]);
  });
  useTauriEvent<DownloadProgressEvent>("nxm-download-progress", (ev) => {
    reportProgress(ev.payload);setDownloadProgress(ev.payload);
  });
  useTauriEvent<SyncProgressEvent>("sync-progress", (ev) => {
    reportProgress(ev.payload);setSyncProgress(ev.payload);
    if (ev.payload.stage === "ready") {
      window.clearTimeout(syncClearTimer.current);
      syncClearTimer.current = window.setTimeout(() => setSyncProgress(current=>current===ev.payload?null:current), 2500);
    }
  });
  useTauriEvent<ServerLogEvent>("server-log", (ev) => {
    setLiveServerLogs((prev) => {
      const cur = prev[ev.payload.worldId] ?? [];
      const next = [...cur.slice(-400), ev.payload.line];
      return { ...prev, [ev.payload.worldId]: next };
    });
  });
  useTauriEvent<string>("launch-profile-request", (ev) => setRequestedProfile(ev.payload));
  useTauriEvent<{
    profileId: string;
    stage: string;
    percent: number;
    detail: string;
  }>("profile-switch-progress", (ev) => {
    setSplash((prev) => {
      if (!prev || prev.profileId !== ev.payload.profileId) return prev;
      return {
        ...prev,
        stage: ev.payload.stage,
        percent: ev.payload.percent,
        detail: ev.payload.detail,
      };
    });
  });
  useTauriEvent<{
    stage: string;
    percent: number;
    detail: string;
  }>("takeover-progress", (ev) => {
    setTakeoverProgress(ev.payload);
    if (ev.payload.stage === "done") {
      window.clearTimeout(takeoverClearTimer.current);
      takeoverClearTimer.current = window.setTimeout(() => setTakeoverProgress(null), 1500);
    }
  });

  async function handleInspectArchive(path: string, manualId?:string, host?:HostDestination) {
    setBusy(true);
    try {
      const inspection = await api.inspectModArchive(path);
      reviewArchive(inspection,undefined,manualId,host);
    } catch (err) {
      setNotice(String(err));
    } finally {
      setBusy(false);
    }
  }

  const navHistory = useNavigation(visiblePage,[activeTab,activeTab==="profiles"?(direct?"direct":activeProfile?.id):"",settings?.activePlatform].join("/"),
    setActiveTab,!!(viewingWeb||intro||splash||setupOpen||launcherMenuOpen||profileModalOpen||pendingInstall||chooser||confirming||keyGuide||dropZip),true);
  useEffect(()=>{
    function find(e:KeyboardEvent){
      if(!e.ctrlKey||e.key.toLowerCase()!=="k"||e.repeat||intro||splash||setupOpen||launcherMenuOpen||profileModalOpen||pendingInstall||chooser||confirming||keyGuide||dropZip)return;
      if(document.querySelector("dialog[open], [aria-modal=true], [role=menu]"))return;
      e.preventDefault();setStoreOpen(null);setFinding(true);
    }
    window.addEventListener("keydown",find);
    return ()=>window.removeEventListener("keydown",find);
  },[intro,splash,setupOpen,launcherMenuOpen,profileModalOpen,pendingInstall,chooser,confirming,keyGuide,dropZip]);

  async function handleBrowseArchive(manualId?:string,host=sourceHost.current) {
    const selected = await open({
      multiple: !manualId,
      filters: [{ name: "Mod Archives", extensions: ["zip", "7z", "rar"] }],
    });
    if (Array.isArray(selected)) {
      if (selected.length === 1) {
        await handleInspectArchive(selected[0], manualId, host);
      } else if (selected.length > 1) {
        setBatchDropPaths(selected);
      }
    } else if (typeof selected === "string") {
      await handleInspectArchive(selected,manualId,host);
    }
  }

  async function handleNxmLink(uri: string,host?:HostDestination) {
    if (!settings?.nexusApiKeyConfigured) {
      showKeyGuide("nexus", uri, host);
      return;
    }
    setBusy(true);
    setNotice("Downloading mod from Nexus Mods via nxm://...");
    try {
      const inspection = await api.downloadAndInspectNxm(uri);
      reviewArchive({...inspection,downloadSource:inspection.nexusModId?{project:inspection.nexusModId,file:inspection.nexusFileId}:undefined},undefined,undefined,host);
      setNotice(inspection.saves?.length?null:`Downloaded ${inspection.archiveName}. Ready to install.`);
    } catch (err) {
      setNotice(String(err));
    } finally {
      setBusy(false);
    }
  }

  async function handleCurseforgeLink(uri: string, host?: HostDestination) {
    if (!settings?.curseforgeApiKeyConfigured) {
      showKeyGuide("curseforge", uri, host);
      return;
    }
    setBusy(true);
    setNotice("Downloading mod from CurseForge via curseforge://...");
    try {
      const inspection = await api.downloadAndInspectCurseforgeUri(uri);
      reviewArchive(inspection, undefined, undefined, host);
      setNotice(inspection.saves?.length ? null : `Downloaded ${inspection.archiveName}. Ready to install.`);
    } catch (err) {
      setNotice(String(err));
    } finally {
      setBusy(false);
    }
  }

  async function handleCommitInstall(req: InstallModRequest,target?:ServerTarget,deploy=false) {
    function rememberDownload(){
      cacheDownload(req.source);
      const source=githubDownload.current;
      if(source?.session!==req.sessionId || source.target!==(target?.updatePath??req.updatePath??req.update?.id))return;
      try{saveOrigin(source.key,{...source.origin,version:req.version})}catch{notify("Installed, but the GitHub link could not be saved.")}
      githubDownload.current=null;
    }
    if(target){
      setBusy(true);
      try{
        const server=await invoke<string>("install_server_mod",{request:req,scanSaves:req.scanSaves??false,source:req.source??null,...target});
        rememberDownload();
        refreshHostMods(n=>n+1);
        if (!req.keepExtract) {
          if(reviewHost){
            setReturnHost(target.worldId);
            setServerPanel(false);
            setActiveTab("servers");
          }
          setPendingInstall(null);
        }
        setNotice(`${target.updatePath?"Updated":"Installed"} ${req.name} on ${server}.${target.includeClient?" Client copy staged. Deploy to apply it.":""}`);
        if(!reviewHost || target.includeClient) await refreshAll().catch(e=>setNotice("Installed. Refresh failed · "+String(e)));
      }finally{setBusy(false);}
      return;
    }
    setBusy(true);
    try {
      const shouldArchive = loadAutoUpdatePolicy().archiveBeforeUpdate;
      if(direct){
        const res = await invoke<{ finalPath?: string | null; oldSourceKey?: string | null; newSourceKey?: string | null }>("install_direct",{request:req,scanSaves:req.scanSaves??false,updatePath:req.updatePath??null,source:req.source??null,allowMismatch:req.allowMismatch??false,archiveBeforeUpdate:shouldArchive});
        if (req.updatePath) {
          clearModRestoredArchive(req.updatePath);
          if (res?.finalPath) clearModRestoredArchive(res.finalPath);
          syncOriginAfterUpdate(
            res?.oldSourceKey,
            res?.newSourceKey,
            req.source?.project ?? (req.nexusModId ?? null),
            req.source?.file ?? (req.nexusFileId ?? null),
            req.version
          );
        }
        rememberDownload();
        if (!req.keepExtract) {
          setPendingInstall(null);
          finishActiveQueueModal("installed");
        }
        changedDirect();
        if(req.updatePath && !req.keepExtract)setActiveTab("profiles");
        setNotice(`${req.updatePath?"Updated":"Installed"} “${req.name}” in the game folder.`);
        return;
      }
      if (shouldArchive && req.update?.id) {
        const existingMod = allModsRef.current.find((m) => m.id === req.update!.id);
        if (existingMod?.stagingPath) {
          await invoke("archive_mod_version", {
            targetPath: existingMod.stagingPath,
            modName: existingMod.name,
            lane: existingMod.lane,
            version: existingMod.version || null,
            keepMax: loadAutoUpdatePolicy().maxArchivesPerMod,
          }).catch(() => {});
        }
      }
      const saved=await api.commitModInstall(req);
      clearModRestoredArchive(saved.id);
      if (req.update) {
        const pk = profileKey(saved.id);
        syncOriginAfterUpdate(
          pk,
          pk,
          req.source?.project ?? (saved.nexusModId ?? null),
          req.source?.file ?? (saved.nexusFileId ?? null),
          saved.version
        );
      }
      rememberDownload();
      if (!req.keepExtract) {
        setPendingInstall(null);
        finishActiveQueueModal("installed");
      }
      const outcome=req.update ? "Updated “"+saved.name+"” to "+saved.version+"." : "Staged “"+req.name+"”.";
      if(req.update) {
        if (!req.keepExtract) setActiveTab("profiles");
        setProfileMods(rows=>rows.map(e=>e.modId===saved.id?{...e,modRecord:saved}:e));
        setAllMods(rows=>rows.map(m=>m.id===saved.id?saved:m));
      }
      const id = req.profileId;
      if (deploy && id && !dedicatedId) {
        try {
          const result = await api.switchAndDeployProfile(id);
          setNotice([req.update ? outcome+" Deployed to "+result.profileName+"." : `Deployed “${req.name}” to ${result.profileName}.`, ...result.warnings].join(" · "));
        } catch(error) {
          setNotice(outcome+" Deploy again when ready. "+String(error));
        }
      } else {
        setNotice(outcome+(dedicatedId ? " Changes apply when the server starts." : " Deploy now or launch to apply changes."));
      }
      await (id ? refreshProfile(id) : refreshAll()).catch(e=>setNotice("Staged. Refresh failed. "+String(e)));
    } finally { setBusy(false); }
  }

  async function handleCancelInstall() {
    batch.current=null;
    if (pendingInstall) {
      await api.cancelModInspection(pendingInstall.tempExtractDir).catch(() => {});
      setPendingInstall(null);
    }
    finishActiveQueueModal("skipped");
  }

  async function handleSwitchAndDeploy(profileId: string) {
    setBusy(true);
    try {
      const summary = await api.switchAndDeployProfile(profileId);
      await refreshProfile(profileId, true);
      const extra = summary.crossDriveFallbackUsed
        ? " (Staging is on a different drive; used tracked copies for files)"
        : "";
      const warnText =
        summary.warnings && summary.warnings.length > 0
          ? ` ⚠ ${summary.warnings.join(" ")}`
          : "";
      setNotice(
        `Deployed “${summary.profileName}”. ${summary.junctionsCreated + summary.hardlinksCreated + summary.generatedFiles + summary.copiesCreated ? "Changes applied." : "Already up to date."}${extra}${warnText}`
      );
    } catch (err) {
      setNotice(String(err));
    } finally {
      setBusy(false);
    }
  }

  async function handlePurgeVanilla() {
    setBusy(true);
    try {
      const count = await api.purgeToVanilla();
      await refreshAll();
      setNotice(`Purged ${count} deployed links/files. Game directory is now clean vanilla.`);
    } catch (err) {
      setNotice(String(err));
    } finally {
      setBusy(false);
    }
  }

  async function handleLaunchGame() {
    if(serverDirectory){openHost();return}
    if(direct){
      setBusy(true);
      try{setNotice(await invoke<string>("launch_installed"));presence.launched()}
      catch(e){setNotice(String(e))}finally{setBusy(false)}
      return;
    }
    if (!activeProfile) return;
    setBusy(true);
    try {
      const result = await api.switchAndDeployProfile(activeProfile.id, true);
      if(result.launchMessage)presence.launched();
      setNotice([result.launchMessage, ...result.warnings].filter(Boolean).join(" · "));
      void refreshProfile(activeProfile.id).catch(e => setNotice("Launched. Could not refresh the profile. " + String(e)));
    } catch (err) {
      setNotice(String(err));
    } finally {
      setBusy(false);
    }
  }

  async function handleEndorseMod(modId: string) {
    const mod = allMods.find((m) => m.id === modId);
    if (!mod?.nexusModId || mod.nexusModId < 0) return;
    if (!settings?.nexusApiKeyConfigured) {
      try {
        await openLink(`https://www.nexusmods.com/runescapedragonwilds/mods/${mod.nexusModId}`);
      } catch (err) {
        setNotice(String(err));
      }
      return;
    }
    try {
      const msg = await api.endorseMod(modId);
      if (mod?.nexusModId) {
        markEndorsementStatus(mod.nexusModId, "endorsed", "api");
      }
      await refreshAll();
      setNotice(msg);
    } catch (err) {
      // If no API key or cooldown, gracefully offer opening Nexus page
      setNotice(String(err));
      if (mod?.nexusUrl) {
        void openLink(mod.nexusUrl).catch((linkErr) => setNotice(String(linkErr)));
      }
    }
  }

  async function handleDismissEndorse(modId: string) {
    try {
      const mod = allMods.find((m) => m.id === modId);
      if (mod?.nexusModId) {
        markEndorsementStatus(mod.nexusModId, "skipped", null);
      }
      await api.setModEndorseStatus(modId, "dismissed");
      await refreshAll();
    } catch (err) {
      setNotice(String(err));
    }
  }

  async function handleSelectStore(store: GamePlatform) {
    if (!settings || settings.activePlatform === store) return;
    setBusy(true);
    try {
      await api.saveSettings({ ...settings, activePlatform: store });
      await refreshAll();
    } catch (err) {
      setNotice(String(err));
    } finally {
      setBusy(false);
    }
  }

  async function handleImportGameFolder(req: ImportGameRequest) {
    setBusy(true);
    setTakeoverProgress({
      stage: "starting",
      percent: 5,
      detail: "Starting directory takeover...",
    });
    try {
      const res = await api.importGameAsProfile(req);
      await refreshAll(res.profile.id);
      setNotice(
        `Adopted "${res.profile.name}": ${res.importedModsCount} mod(s)${
          res.importedSaves ? ", saves backed up" : ""
        }${
          res.convertedToJunctions
            ? ", directory taken over with managed junctions"
            : ""
        }${
          res.quarantinePath
            ? ` (backup in ${res.quarantinePath})`
            : ""
        }.`
      );
    } catch (err) {
      setNotice(String(err));
    } finally {
      setBusy(false);
      setTakeoverProgress(null);
    }
  }

  async function handleCloneToStore(
    sourceProfileId: string,
    newName: string,
    targetStore: GamePlatform
  ) {
    setBusy(true);
    try {
      const created = await api.cloneProfileToStore(
        sourceProfileId,
        newName,
        targetStore
      );
      await refreshAll(created.id);
      setNotice(
        `Created profile copy “${created.name}”.`
      );
    } catch (err) {
      setNotice(String(err));
    } finally {
      setBusy(false);
    }
  }

  async function handleSendToDesktop(profileId: string) {
    try {
      const lnkPath = await api.createProfileDesktopShortcut(profileId);
      setNotice(`Desktop shortcut created: ${lnkPath}`);
    } catch (err) {
      setNotice(String(err));
    }
  }

  async function handleSplashEnter() {
    if (!splash) return;
    setSplash((prev) => (prev ? { ...prev, launching: true } : null));
    try {
      const msg = await api.launchActiveProfile(splash.profileId);
      setNotice(msg);
      setSplash(null);
      void refreshProfile(splash.profileId).catch(e => setNotice(String(e)));
    } catch (err) {
      setSplash((prev) =>
        prev ? { ...prev, launching: false, error: String(err) } : null
      );
    }
  }

  const [customBg, setCustomBg] = useState<{name:string; src:string} | null>(null);
  const [theme, setTheme] = useState<AppThemeId>(getSavedTheme);
  const [bgOpacity, setBgOpacity] = useState<number>(getSavedBgOpacity);

  useEffect(() => {
    applyThemeToDocument(theme, bgOpacity);
  }, [theme, bgOpacity]);

  function handleSelectTheme(next: AppThemeId) {
    setTheme(next);
    saveTheme(next);
  }

  function handleBgOpacity(next: number) {
    const clamped = Math.max(0, Math.min(100, Math.round(next)));
    setBgOpacity(clamped);
    saveBgOpacity(clamped);
  }

  async function applyCapture(name: string) {
    const path = await invoke<string>("capture_background", {name});
    setCustomBg({name, src:convertFileSrc(path)});
    safeStorageSet("dw_capture_background", name);
  }

  useEffect(() => {
    const saved = safeStorageGet("dw_capture_background");
    if (saved) void applyCapture(saved).catch(() => safeStorageRemove("dw_capture_background"));
  }, []);

  const currentHelpyBg = customBg ?? launcherBackgrounds[helpyBgIndex];
  const bgAlpha = Math.max(0, Math.min(100, bgOpacity)) / 100;
  const scrimAlpha =
    theme === "glass"
      ? 0.22 - bgAlpha * 0.08
      : theme === "light"
        ? 0.94 - bgAlpha * 0.36
        : 0.94 - bgAlpha * 0.48;
  const scrimStyle =
    theme === "glass"
      ? { background: `linear-gradient(135deg, rgba(7,11,20,${scrimAlpha.toFixed(3)}), rgba(12,18,32,${(scrimAlpha * 0.65).toFixed(3)}), rgba(7,11,20,${scrimAlpha.toFixed(3)}))` }
      : theme === "light"
        ? { background: `linear-gradient(135deg, rgba(243,245,248,${scrimAlpha.toFixed(3)}), rgba(248,250,252,${(scrimAlpha * 0.92).toFixed(3)}), rgba(238,241,245,${scrimAlpha.toFixed(3)}))` }
        : theme === "osrs"
          ? { background: `linear-gradient(135deg, rgba(31,26,19,${scrimAlpha.toFixed(3)}), rgba(39,32,23,${(scrimAlpha * 0.88).toFixed(3)}), rgba(26,21,15,${scrimAlpha.toFixed(3)}))` }
          : theme === "glam80s"
            ? { background: `linear-gradient(135deg, rgba(18,5,41,${scrimAlpha.toFixed(3)}), rgba(27,8,56,${(scrimAlpha * 0.84).toFixed(3)}), rgba(11,16,41,${scrimAlpha.toFixed(3)}))` }
            : { background: `linear-gradient(135deg, rgba(7,8,13,${scrimAlpha.toFixed(3)}), rgba(9,10,16,${(scrimAlpha * 0.88).toFixed(3)}), rgba(7,8,13,${scrimAlpha.toFixed(3)}))` };
  const accentGlowClass =
    theme === "glam80s"
      ? "bg-[radial-gradient(ellipse_at_top_right,rgba(255,43,214,0.16),transparent_50%),radial-gradient(ellipse_at_bottom_left,rgba(0,240,255,0.12),transparent_50%)]"
      : theme === "glass"
        ? "bg-[radial-gradient(ellipse_at_top_right,rgba(125,211,252,0.1),transparent_55%)]"
        : theme === "light"
          ? "bg-[radial-gradient(ellipse_at_top_right,rgba(245,158,11,0.08),transparent_55%)]"
          : theme === "osrs"
            ? "bg-[radial-gradient(ellipse_at_top_right,rgba(255,215,0,0.09),transparent_55%)]"
            : "bg-[radial-gradient(ellipse_at_top_right,rgba(245,158,11,0.06),transparent_55%)]";

  function selectBackground(next: number) {
    setCustomBg(null);
    safeStorageRemove("dw_capture_background");
    setHelpyBgIndex(next);
    safeStorageSet("dw_helpy_bg_idx", String(next));
  }

  function cycleScenicBackground() {
    const indices = scenicBackgrounds.map((b) => b.index);
    if (indices.length === 0) {
      selectBackground((helpyBgIndex + 1) % launcherBackgrounds.length);
      return;
    }
    const pos = indices.indexOf(helpyBgIndex);
    const nextIdx = pos >= 0 ? indices[(pos + 1) % indices.length] : indices[0];
    selectBackground(nextIdx);
  }

  function toggleAutoRotateBg() {
    setAutoRotateBg((prev) => {
      const next = !prev;
      safeStorageSet("dw_home_bg_rotate", String(next));
      return next;
    });
  }

  return (
    <div className="sync-app-shell h-screen w-screen flex bg-[#07080c] text-zinc-100 overflow-hidden relative border border-white/[0.08]">
      <ConfirmationDialog />
      {/* App-Wide Helpy Atmospheric Background Layer */}
      <div className="fixed inset-0 pointer-events-none select-none z-0 overflow-hidden">
        {bgOpacity > 0 && (
          <img
            src={currentHelpyBg.src}
            alt=""
            style={{ opacity: bgAlpha }}
            className="w-full h-full object-cover object-center scale-[1.02] transition-opacity duration-300"
          />
        )}
        <div className="absolute inset-0 transition-colors duration-300" style={scrimStyle} />
        <div className={`absolute inset-0 ${accentGlowClass}`} />
      </div>
      <ThemeBackdrop theme={theme} bgOpacity={bgOpacity} />

      {theme !== "light" && (
        <div className="absolute inset-x-0 top-0 h-11 overflow-hidden pointer-events-none" aria-hidden="true">
          {bgOpacity > 0 && (
            <img
              src={currentHelpyBg.src}
              alt=""
              style={{ opacity: Math.min(0.65, bgAlpha * 1.4) }}
              className="absolute w-full h-screen object-cover object-center transition-opacity duration-300"
            />
          )}
          <div className={`absolute inset-0 border-b ${
            theme === "glass"
              ? "bg-gradient-to-r from-[#090d18]/20 via-transparent to-[#090d18]/20 border-white/15"
              : theme === "glam80s"
                ? "bg-gradient-to-r from-[#1a0736]/55 via-[#120526]/25 to-[#0b1029]/55 border-[#ff2bd6]/30"
                : theme === "osrs"
                  ? "bg-gradient-to-r from-[#2c2317]/60 via-[#1f1a13]/25 to-[#2c2317]/60 border-[#8a7048]/35"
                  : "bg-gradient-to-r from-[#090a10]/50 via-black/20 to-[#090a10]/50 border-amber-200/20"
          }`}/>
        </div>
      )}
      {intro && <Intro background={currentHelpyBg.src} finish={()=>setIntro(false)}/>}
      {!intro && setupOpen && settings && <SetupGuide serverDetected={serverDetected} onServer={async()=>{await finishSetup(null,null);setDirect(true);openHost()}} settings={settings} installations={installations} network={network}
        onRescan={async () => setInstallations(await api.detectGameInstallations())}
        onKeySetup={showKeyGuide}
        onRegisterNxm={async () => { await api.registerNxmHandler(); setSettings(await api.getSettings()); }}
        onRegisterCurseforge={async () => { await api.registerCurseforgeHandler(); setSettings(await api.getSettings()); }}
        onSaveSettings={async (next) => { const saved = await api.saveSettings(next); setSettings(saved); return saved; }}
        onRefreshAll={async (id) => { await refreshAll(id); }}
        onOpenTab={setActiveTab}
        onFinish={finishSetup} />}
      <div className="relative z-10 flex w-full h-full min-w-0">
      <ServerPushReview share={network}/>
      {finding&&<FindMenu mods={direct?[]:profileMods.map(e=>e.modRecord)} update={m=>{setFinding(false);void chooseProfileUpdate(m)}} close={()=>setFinding(false)} sharing={true} pick={pickDestination}/>}
      <SyncProfileModal
        open={profileModalOpen}
        initialTab={profileModalTab}
        onClose={() => setProfileModalOpen(false)}
        nexusConfigured={Boolean(settings?.nexusApiKeyConfigured)}
        curseforgeConfigured={Boolean(settings?.curseforgeApiKeyConfigured)}
        onKeySetup={(provider) => showKeyGuide(provider)}
        onOpenModSources={() => pickDestination({ page: "settings", category: "mods", label: "Download link handlers" })}
        onOpenAiSettings={() => pickDestination({ page: "settings", category: "chat", label: "AI chat" })}
        onRunSetup={() => { setNotice(null); setReplaySetup(true); }}
        onOpenNetwork={() => setActiveTab("network")}
        onInstallFile={(path) => setIncomingArchives((q) => [...q, { kind: "file", value: path }])}
        onNotify={(msg) => setNotice(msg)}
        onCredentialsChanged={async () => {
          setSettings(await api.getSettings());
          notifyAuthorIdentityChanged();
        }}
      />
      <Sidebar find={()=>{setStoreOpen(null);setFinding(true)}} storeMenuOpen={storeOpen==="sidebar"} storeBusy={busy}
        onStoreMenu={()=>setStoreOpen(storeOpen==="sidebar"?null:"sidebar")}
        onProfileMenu={()=>{setStoreOpen(null);setProfileModalOpen(true)}}
        gamePid={gamePid}
        activeStore={settings?.activePlatform??"steam"} handheld={display.handheld} sharing={!!network.status?.enabled}
        activeTab={visiblePage}
        onSelectTab={setActiveTab}
        updateCount={direct||!alerts.updates?0:new Set([...updates.current.map(u=>u.installed.id),...updates.github.keys()]).size}
        crashCount={alerts.crash?crashCount:0}
        hostActive={hostActive}
        dedicated={Boolean(dedicatedId)||serverDirectory}
        installation={activeInstallation}
        nexusConfigured={Boolean(settings?.nexusApiKeyConfigured)}
        curseforgeConfigured={Boolean(settings?.curseforgeApiKeyConfigured)}
      />

      <div className="flex-1 flex flex-col min-w-0 min-h-0 overflow-hidden">
        <TopBar
          canBack={navHistory.canBack}
          canForward={navHistory.canForward}
          onBack={navHistory.back}
          onForward={navHistory.forward}
          storeOpen={storeOpen} setStoreOpen={setStoreOpen}
          notifications={<><NotificationNotch open={inbox} setOpen={value=>{setStoreOpen(null);openInbox(value)}}
            modUpdateCount={direct?0:new Set([...updates.current.map(u=>u.installed.id),...updates.github.keys()]).size}
            onCheckUpdates={()=>{
              updates.check();
              if(direct)changedDirect();
            }}
            visit={(kind,card,destination)=>{
            if(destination==="servers"){setServerPanel(false);setActiveTab("servers");return}
            if(destination==="frameworks"){pickDestination({page:"settings",category:"game",action:"frameworks",label:"Core Frameworks"});return}
            if(destination==="author:youtube"){updateAdvancedSettings({showModAuthorTools:true});pickDestination({page:"author",author:"youtube",label:"YouTube Upload Suite"});return}
            if(destination==="author:bugs"){updateAdvancedSettings({showModAuthorTools:true});pickDestination({page:"author",author:"bugs",label:"Consolidated Bug Triage"});return}
            if(destination==="author:publish"){updateAdvancedSettings({showModAuthorTools:true});pickDestination({page:"author",author:"publish",label:"Mod Management"});return}
            if(destination?.startsWith("url:")){void openLink(destination.slice(4));return}
            if(destination?.startsWith("https://")){void openLink(destination);return}
            if(card){setWww(false);setPendingBrowserMod(card);setActiveTab("nexus")}
            else setActiveTab(kind==="updates"?"profiles":kind==="frameworks"?"settings":kind==="youtube"?"author":"crashes")
          }}/><LauncherUpdate ready={!!settings&&!setupOpen&&!intro} busy={!!busy}/></>}
          home={homeOpen}
          onHome={()=>homeOpen ? closeHome() : setActiveTab("home")}
          networkProfile={network.status?.enabled ? network.status.profileId : null}
          profiles={profiles}
          activeProfile={activeProfile}
          activeStore={settings?.activePlatform ?? "steam"}
          installations={installations}
          busy={busy}
          onSelectStore={handleSelectStore}
          direct={direct}
          onSelectProfile={(id) => {
            if (busy) return;
            if(id==="@installed"){
              ++refreshId.current;
              setReturnHost(undefined);
              setDirect(true);
              if(!homeOpen)setActiveTab("profiles");
              return;
            }
            const hostId=hostedWorld(profiles.find(p=>p.id===id)??null);
            if(hostId){setReturnHost(hostId);setServerPanel(false);setActiveTab("servers")}
            // Keep the name and load order together, even when a read fails.
            setBusy(true);
            void refreshProfile(id,true).catch(err=>setNotice(String(err))).finally(()=>setBusy(false));
          }}
          onOpenMenu={() => setLauncherMenuOpen(true)}
          serverOnly={serverOnly}
          hostMode={dedicatedId || serverDirectory ? (serverMods || (activeTab === "servers" && !viewingPanel) ? "open" : "available") : null}
          showClientSetup={activeTab === "settings"}
          onHost={openHost}
          serverWorlds={serverWorlds}
          serverStatuses={serverStatuses}
          activeServerWorldId={activeServerWorldId}
          onSelectServerWorld={handleSelectServerWorld}
          onToggleServerWorld={(worldId) => { void handleToggleServerWorld(worldId); }}
          serverBusy={serverBusy}
          onDeploy={() =>
            activeProfile && handleSwitchAndDeploy(activeProfile.id)
          }
          onLaunch={handleLaunchGame}
        />

        <div className="relative flex flex-col min-h-0 flex-1">
        <main inert={homeOpen} data-page={activeTab} className={`relative z-0 isolate flex-1 min-h-0 ${activeTab==="author" ? "overflow-hidden" : activeTab==="ai" ? "overflow-hidden flex flex-col" : "launcher-content px-6 py-5 "+(viewingWeb ? "overflow-hidden" : "overflow-y-auto")}`}>
          <ErrorBoundary key={activeTab} label={activeTab}>
          <Suspense fallback={opening}>
          {activeTab==="profiles" && direct && !serverOnly && !!settings && !activeInstallation?.isValid && <section className="rounded-xl border border-white/10 bg-zinc-900/60 p-5 space-y-3">
            <h2 className="font-semibold">Choose an installation</h2>
            <p className="text-sm text-zinc-400">No game folder found for this store. For a dedicated server, use Host to scan Steam libraries or link the server folder.</p>
            <button className="rounded-lg border border-amber-300/25 text-amber-200 px-3 py-2 text-sm" onClick={openHost}>Find or link server</button>
            <button className="ml-3 text-sm" onClick={()=>setActiveTab("settings")}>Game setup</button>
          </section>}
          {activeTab==="profiles" && direct && !serverOnly && activeInstallation?.isValid && <InstalledMods key={activeInstallation?.rootPath} platform={settings?.activePlatform??"steam"} chooseUpdate={chooseUpdate} onQueueAutoUpdates={queueModUpdatesIntoDownloadQueue} changed={()=>{changedDirect();void refreshAll().catch(e=>setNotice(String(e)))}} exit={()=>setDirect(false)} root={activeInstallation?.rootPath} revision={directRevision} browse={()=>void handleBrowseArchive()} onAudit={openModAudit} onEditOwnedMod={openEditOwnedMod} onOpenRsSaves={()=>pickDestination({page:"saves",save:"rssaves",label:"RSSaves"})}/>}
          {activeTab === "profiles" && !direct && (
            <ProfilesView key={activeProfile?.id}
              deployNow={()=>{if(activeProfile&&!busy)void handleSwitchAndDeploy(activeProfile.id)}}
              bulkToggle={async(ids,enabled)=>{
                if(!activeProfile||busy)throw Error("Profile is busy.");
                setBusy(true);
                let done=0;
                try{
                  for(const id of ids){
                    await api.setProfileModEnabled(activeProfile.id,id,enabled);
                    done++;
                  }
                }catch(e){throw Error("Changed "+done+" of "+ids.length+" mods. "+String(e))}
                finally{try{await refreshProfile(activeProfile.id)}finally{setBusy(false)}}
              }}
              updates={updates} updateBusy={busy} nexusKey={!!settings?.nexusApiKeyConfigured}
              onDownloadUpdate={downloadUpdate} onUpdatePage={requestUpdate} onChooseUpdate={chooseProfileUpdate}
              useInstalled={()=>{if(!busy)setDirect(true)}}
              hasPlan={!!plan} onPlan={showPlan}
              profiles={profiles}
              activeProfile={activeProfile}
              activeStore={settings?.activePlatform ?? "steam"}
              activeInstallation={activeInstallation}
              installations={installations}
              directoryAudit={directoryAudit}
              takeoverProgress={takeoverProgress}
              profileMods={profileMods}
              allMods={allMods}
              pakConflicts={pakConflicts}
              manifest={manifest}
              onBrowseArchive={handleBrowseArchive}
              onCreateProfile={async (
                name,
                desc,
                excludeMasters,
                cloneFromId,
                storePlatform
              ) => {
                await api.createProfile(
                  name,
                  desc,
                  excludeMasters,
                  cloneFromId,
                  storePlatform
                );
                await refreshAll();
                setNotice(`Created profile "${name}".`);
              }}
              onCloneToStore={handleCloneToStore}
              onMigrated={async id=>{await refreshAll(id);setNotice("Profile copied. Review dependencies and enabled mods before deploying.")}}
              onImportGameFolder={handleImportGameFolder}
              onSendToDesktop={handleSendToDesktop}
              onUpdateProfileStores={async (profileId, stores) => {
                await api.setProfileStores(profileId, stores);
                await refreshAll(profileId);
              }}
              onUpdateModTags={async (modId, tags) => {
                await api.setModTags(modId, tags);
                await (activeProfile ? refreshProfile(activeProfile.id) : refreshAll());
              }}
              onDeleteProfile={async (id) => {
                await api.deleteProfile(id);
                await refreshAll();
              }}
              onToggleModEnabled={async (modId, enabled) => {
                if (!activeProfile) return;
                try {
                  await api.setProfileModEnabled(activeProfile.id, modId, enabled);
                  await refreshProfile(activeProfile.id);
                } catch(e) {setNotice(String(e))}
              }}
              onToggleModMaster={async (modId, isMaster) => {
                await api.setModMaster(modId, isMaster);
                await (activeProfile ? refreshProfile(activeProfile.id) : refreshAll());
              }}
              onReorderLane={async (orderedModIds) => {
                if (!activeProfile) return;
                await api.reorderProfileMods(activeProfile.id, orderedModIds);
                await refreshProfile(activeProfile.id);
              }}
              onDeleteMod={async (modId) => {
                const label=allMods.find(m=>m.id===modId)?.name??"this mod";
                if(!await confirm("Delete "+label+" from every profile, including servers? Sync also removes its deployed files and staged folder. Independent copies are kept.",{title:"Delete mod?",kind:"warning",okLabel:"Delete mod",cancelLabel:"Cancel"}))return;
                try {
                  await api.deleteMod(modId);
                  setNotice(label+" removed from staging and all managed deployments.");
                } catch(e) {setNotice(String(e))}
                await refreshAll().catch(e=>setNotice(String(e)));
              }}
              onPurgeVanilla={handlePurgeVanilla}
              onRefresh={async () => { await refreshAll(); }}
              onEndorseMod={handleEndorseMod}
              onDismissEndorse={handleDismissEndorse}
              onAuditMod={openModAudit}
              onEditOwnedMod={openEditOwnedMod}
              onOpenRsSaves={()=>pickDestination({page:"saves",save:"rssaves",label:"RSSaves"})}
            />
          )}

          {activeTab==="network" && <NetworkView gameDir={activeInstallation?.hasGameExecutable?activeInstallation.rootPath:undefined} serverOnly={serverOnly} openHost={openHost} external={()=>setActiveTab("sync")} personal={()=>pickDestination({page:"settings",category:"multiplayer",label:"Sync Profile",syncFile:""})} share={network} profiles={profiles}
            platform={settings?.activePlatform??"steam"} refresh={()=>refreshAll()}
            openProfile={id=>{const world=hostedWorld(profiles.find(p=>p.id===id)??null);if(world){setReturnHost(world);setServerPanel(false);setActiveTab("servers");return}setBusy(true);void refreshProfile(id,true).then(()=>setActiveTab("profiles")).catch(e=>setNotice(String(e))).finally(()=>setBusy(false))}}/>}
          {(serverMods || (activeTab === "servers" && !viewingPanel) || activeTab === "sync") && (
            <HostSyncView
              mode={activeTab === "sync" ? "join" : "host"}
              selectedWorld={returnHost??dedicatedId}
              modActions={{active:activeHost,revision:hostRevision,update:chooseUpdate,page:browseServerPage,
                browse:host=>void handleBrowseArchive(undefined,host).catch(e=>setNotice(String(e)))}}
              profiles={profiles}
              syncProgress={syncProgress}
              liveLogs={liveServerLogs}
              onRefreshApp={() => refreshAll()}
              onSwitchAndDeployProfile={handleSwitchAndDeploy}
              onJumpToProfile={async (profileId) => {
                setBusy(true);
                try {
                  await refreshAll(profileId);
                  setActiveTab("profiles");
                } catch (err) {
                  setNotice(String(err));
                } finally {
                  setBusy(false);
                }
              }}
              onNotify={(msg) => setNotice(msg)}
            />
          )}

          {activeTab==="nexus" && browserHost && <div className="flex items-center justify-between gap-3 mb-2 px-3 py-2 rounded-lg text-xs text-amber-200 bg-amber-300/5 border border-amber-300/20">
            <span className="truncate">Review downloads for server · {browserHost.name}{browserHost.path?" / "+browserHost.path.split(/[\\/]/).pop():""}</span>
            <button className="shrink-0 underline" onClick={()=>setBrowserHost(undefined)}>Clear server target</button>
          </div>}
          {activeTab === "nexus" && (
            <div hidden={www}>
            <NexusBrowserView initialSearch={modSearch}
              tabCount={tabCount}
              onWWW={() => setWww(true)}
              installedMods={allMods}
              nexusDownloads={nexusDownloads}
              nexusConfigured={Boolean(settings?.nexusApiKeyConfigured)}
              onDownloadBatch={downloadBatch}
              curseforgeConfigured={Boolean(settings?.curseforgeApiKeyConfigured)}
              downloadProgress={downloadProgress}
              initialModCard={pendingBrowserMod}
              onConsumeInitialMod={() => setPendingBrowserMod(null)}
              onBrowseArchive={handleBrowseArchive}
              downloading={busy}
              queueRunning={queueRunning}
              onOpenDownloadQueue={() => setQueueOpen(true)}
              onStartDownloadQueue={() => {
                void runDownloadQueueBatch();
              }}
              onDownloadFile={async (modId, fileId) => {
                if (modId > 0 && !settings?.nexusApiKeyConfigured) {
                  showKeyGuide("nexus", `nxm://runescapedragonwilds/mods/${modId}/files/${fileId}`);
                  return;
                }
                await downloadBatch(modId,fileId).catch(()=>{});
              }}
              onKeySetup={provider => showKeyGuide(provider)}
              onEndorseMod={handleEndorseMod}
              onDismissEndorse={handleDismissEndorse}
              onEditOwnedMod={openEditOwnedMod}
            />
            </div>
          )}

          {activeTab === "captures" && <CapturesView onBackground={applyCapture} />}

          {activeTab === "saves" && (
            <SavesBackupsView key={saveRevision} jump={jump} onImport={queueSaves}
              showProfileConfig={!direct && !dedicatedId}
              activeProfile={activeProfile}
              installation={activeInstallation}
              onUpdateProfile={async (prof) => {
                await api.updateProfile(prof);
                await refreshAll();
              }}
              onOpenFrameworks={() => pickDestination({ page: "settings", category: "game", action: "frameworks", label: "Core Frameworks" })}
              onNotify={(msg) => setNotice(msg)}
            />
          )}

          {activeTab === "ai" && (
            <AiAssistantView
              key={jump?.aiSubView ?? "chat"}
              initialSubView={jump?.aiSubView ?? "chat"}
              activeStorefront={settings?.activePlatform ?? "steam"}
              directMode={direct}
              activeProfile={activeProfile}
              onOpenAuthorMod={() => {
                setBuilder("publish");
                setActiveTab("author");
              }}
            />
          )}

          {activeTab === "crashes" && (
            <CrashAnalyzerView dropped={droppedReport} consumed={()=>dropReport(undefined)} openIntegration={()=>pickDestination({page:"settings",category:"companion",label:"Game Integration"})} direct={direct} installation={activeInstallation?.binariesDir}
              currentRows={direct?undefined:profileMods}
              profiles={profiles}
              activeProfile={activeProfile}
              allMods={allMods}
              onDisableSuspectMod={async (modId) => {
                if(direct){setActiveTab("profiles");setNotice("Disable the installed mod in the game folder.");return}
                if (!activeProfile) return;
                await api.setProfileModEnabled(activeProfile.id, modId, false);
                await refreshProfile(activeProfile.id);
                setNotice("Disabled the suspect mod in "+activeProfile.name+".");
              }}
              onCrashCountChange={setCrashCount}
              onOpenAi={() => setActiveTab("ai")}
              onNotify={(msg) => setNotice(msg)}
            />
          )}

          {activeTab === "about" && (
            <AboutView settings={settings} installations={installations} />
          )}

          {activeTab === "gamesettings" && (
            <GameSettingsView
              activeStore={settings?.activePlatform ?? "steam"}
              onNotify={(msg) => setNotice(msg)}
            />
          )}

          {activeTab === "keybinds" && (
            <KeybindsView
              activeStore={settings?.activePlatform ?? "steam"}
              onNotify={(msg) => setNotice(msg)}
            />
          )}

          {activeTab === "settings" && settings && (
            <SettingsView reviewSync={reviewArchive} refreshSync={async()=>{await refreshAll()}} jump={jump} display={display} network={network} openNetwork={()=>setActiveTab("network")}
              discordPanel={<DiscordPresenceSettings {...presence} />}
              theme={theme}
              onTheme={handleSelectTheme}
              bgOpacity={bgOpacity}
              onBgOpacity={handleBgOpacity}
              background={customBg ? -1 : helpyBgIndex}
              onBackground={selectBackground}
              autoRotateBackground={autoRotateBg}
              onToggleAutoRotateBackground={toggleAutoRotateBg}
              onOpenAi={() => setActiveTab("ai")}
              settings={settings}
              installations={installations}
              directoryAudit={directoryAudit}
              onSaveSettings={async (next) => {
                const saved = await api.saveSettings(next);
                setSettings(saved);
                if (saved.stagingDir !== settings.stagingDir || saved.steamRootOverride !== settings.steamRootOverride ||
                    saved.epicRootOverride !== settings.epicRootOverride || saved.gamepassRootOverride !== settings.gamepassRootOverride) {
                  await refreshAll().catch(e=>setNotice("Saved settings. Could not refresh files. "+String(e)));
                }

              }}
              onRescanInstalls={async () => {
                await refreshAll();
                setNotice("Scanned all drives for Steam, Epic, and Game Pass installations.");
              }}
              onRegisterNxm={async () => {
                await api.registerNxmHandler();
                setSettings(await api.getSettings());
                setNotice("Linked Nexus Mods (nxm://) download handler to Dragonwilds: Sync.");
              }}
              onRegisterCurseforge={async () => {
                await api.registerCurseforgeHandler();
                setSettings(await api.getSettings());
                setNotice("Linked CurseForge (curseforge://) download handler to Dragonwilds: Sync.");
              }}
              onTriggerDownloadLink={async (uri) => {
                if (/^curseforge:\/\//i.test(uri)) {
                  await handleCurseforgeLink(uri, browserHost);
                } else {
                  await handleNxmLink(uri, browserHost);
                }
              }}
              onKeySetup={showKeyGuide}
              onRunSetup={() => { setNotice(null); setReplaySetup(true); }}
              onOpenModAuthor={() => setActiveTab("author")}
              onOpenCaptures={() => setActiveTab("captures")}
              onOpenRsSaves={() => pickDestination({ page: "saves", save: "rssaves", label: "RSSaves" })}
              onInstallFile={(path) => setIncomingArchives((q) => [...q, { kind: "file", value: path }])}
            />
          )}
          </Suspense>
          </ErrorBoundary>
          {/* Keep ModWebTabs and ModAuthor outside ErrorBoundary[key=activeTab] so switching
              between Mods/Browse/Home never unmounts active WebView2 tabs or author state. */}
          <ErrorBoundary label="Mod websites">
            <ModWebTabs onAccount={provider=>showKeyGuide(provider)} visible={viewingWeb} panel={viewingPanel}
              busy={busy} onReview={path => setIncomingArchives(queue => [...queue, { kind: "file", value: path, host:sourceHost.current }])}
              obscured={Boolean(inbox || finding || confirming || homeOpen || storeOpen || keyGuide || setupOpen || intro || dropZip || pendingInstall || launcherMenuOpen || profileModalOpen || splash || isDraggingFile)}
              onCount={setTabCount} onShow={isPanel => {
                if (isPanel) { setActiveTab("servers"); setServerPanel(true); }
                else { setActiveTab("nexus"); setWww(true); }
              }}
              onCatalog={() => viewingPanel ? setServerPanel(false) : setWww(false)} notice={alerts.toast&&alerts[noticeType]?notice:null} dismiss={() => setNotice(null)} />
          </ErrorBoundary>
          <div hidden={activeTab!=="author"} className="h-full">
            {(authorLoaded || activeTab==="author") && (
              <ErrorBoundary label="Mod Author">
                <Suspense fallback={opening}>
                  <ModAuthor source={authorSource} onSource={authorDrop} builder={builder} onTool={setBuilder}
                    visible={activeTab==="author" && !finding && !confirming && !homeOpen && !storeOpen && !keyGuide && !setupOpen && !intro && !dropZip && !pendingInstall && !launcherMenuOpen && !profileModalOpen && !splash}
                    drop={builderDrop} consume={paths=>setBuilderDrop(prev=>prev===paths?undefined:prev)}
                    openProject={path=>buildDrop([path])} send={file=>void handleInspectArchive(file)}
                    auditTarget={auditTarget} editModTarget={editOwnedModTarget} allMods={allMods}
                    onOpenSettingsAccounts={() => setProfileModalOpen(true)}
                    onOpenAi={() => setActiveTab("ai")}/>
                </Suspense>
              </ErrorBoundary>
            )}
          </div>
        </main>
        <div className="home-drawer" data-open={homeOpen} inert={!homeOpen} aria-hidden={!homeOpen}>
          <section id="home-panel" aria-label="Home" className="home-panel launcher-content px-6 py-5">
          {homeLoaded && (
            <ErrorBoundary key={homeOpen ? "home-open" : "home-closed"} label="Home">
            <Suspense fallback={opening}><HomeView
              serverDirectory={serverDirectory}
              direct={direct}
              onHost={openHost}
              onPlay={handleLaunchGame}
              onDeploy={()=>activeProfile && handleSwitchAndDeploy(activeProfile.id)}
              activeProfile={activeProfile}
              activeInstallation={activeInstallation}
              profileMods={profileMods}
              manifest={manifest}
              directoryAudit={directoryAudit}
              busy={busy}
              backgroundSrc={currentHelpyBg.src}
              backgroundName={currentHelpyBg.name}
              backgroundIndex={customBg ? -1 : helpyBgIndex}
              scenicBackgrounds={scenicBackgrounds}
              autoRotateBackground={autoRotateBg && !customBg}
              onToggleAutoRotateBackground={toggleAutoRotateBg}
              onSelectBackground={selectBackground}
              onCycleBackground={cycleScenicBackground}
              homeVisible={homeOpen}
              onNavigate={setActiveTab}
              onBrowseArchive={() => { void handleBrowseArchive().catch(err => setNotice(String(err))); }}
              onOpenModInBrowser={(mod) => {
                setWww(false);
                setPendingBrowserMod(mod);
                setActiveTab("nexus");
              }}
              onOpenCollection={async (slug) => {
                const col = await invoke<Collection>("fetch_nexus_collection", { slugOrUrl: slug });
                showPlan(col);
              }}
            />
            </Suspense>
            </ErrorBoundary>
          )}
          </section>
          <button className="home-grip" onClick={closeHome} title="Close Home (Esc)" aria-label="Close Home" data-controller-back>
            <span/>
          </button>
        </div>
        </div>
        <ControllerNavigation enabled={display.gamepad} onMenu={() => setLauncherMenuOpen(v => !v)} />
      </div>
      </div>

      <LauncherMenu
        open={launcherMenuOpen}
        onHelp={() => setActiveTab("crashes")}
        onClose={() => setLauncherMenuOpen(false)}
        onBrowse={() => setActiveTab("nexus")}
        onInstall={() => { void handleBrowseArchive().catch(err => setNotice(String(err))); }}
        onProfiles={() => setActiveTab("profiles")}
        onSaves={() => setActiveTab("saves")}
        onMobile={() => { setProfileModalTab("mobile"); setProfileModalOpen(true); }}
        onCaptures={() => setActiveTab("captures")}
        onAi={() => setActiveTab("ai")}
        onAuthor={() => setActiveTab("author")}
        onSettings={() => setActiveTab("settings")}
        background={customBg ? -1 : helpyBgIndex}
        onBackground={selectBackground}
        busy={busy}
      />

      {/* Floating Crisp Toast Notification (never shifts layout or clips) */}
      {plan&&planOpen&&!pendingInstall&&<CollectionPlan key={plan.stamp}
        plan={plan} library={allMods} downloads={nexusDownloads} close={()=>setPlanOpen(false)}
        onOpenQueue={() => setQueueOpen(true)}
        canDownload={!!settings?.nexusApiKeyConfigured} download={async (project,file)=>{
          try{
            const inspection=await api.downloadBrowserFile(project,file);
            reviewArchive({...inspection,downloadSource:{project,file}});
          }finally{
            setDownloadProgress(null);
          }
        }}/>}
      <EndorsementTrackerModal
        open={endorseTrackerOpen}
        nexusConfigured={Boolean(settings?.nexusApiKeyConfigured)}
        onClose={() => setEndorseTrackerOpen(false)}
        onEndorseSuccess={() => void refreshAll()}
      />
      <StartupUpdatesModal
        open={startupModalOpen}
        candidates={startupUpdateCandidates}
        onConfirm={(selected) => {
          setStartupModalOpen(false);
          for (const u of selected) {
            autoQueuedProfileKeysRef.current.add(`${u.installed.id}:${u.project}:${u.file.fileId}`);
          }
          queueModUpdatesIntoDownloadQueue(selected, true);
        }}
        onDismiss={() => {
          setStartupModalOpen(false);
          for (const c of startupUpdateCandidates) {
            autoQueuedProfileKeysRef.current.add(`${c.update.installed.id}:${c.update.project}:${c.update.file.fileId}`);
          }
        }}
      />
      <DownloadQueueDrawer
        open={queueOpen && !pendingInstall}
        items={downloadQueue}
        running={queueRunning}
        paused={queuePaused}
        activeItemId={queueActiveId}
        downloadProgress={downloadProgress}
        installMode={queueInstallMode}
        autoDeploy={queueAutoDeploy}
        canAutoDeploy={!direct && !dedicatedId && Boolean(activeProfile && activeInstallation?.isValid)}
        nexusConfigured={Boolean(settings?.nexusApiKeyConfigured)}
        curseforgeConfigured={Boolean(settings?.curseforgeApiKeyConfigured)}
        onOpenApiSetup={() => {
          setQueueOpen(false);
          setProfileModalTab("accounts");
          setProfileModalOpen(true);
        }}
        targetLabel={
          direct
            ? `Game Folder (${settings?.activePlatform ?? "Direct"})`
            : activeProfile?.name || "Mod Library"
        }
        batchNotice={queueBatchNotice}
        onChangeInstallMode={setQueueInstallMode}
        onChangeAutoDeploy={setQueueAutoDeploy}
        onStart={() => {
          void runDownloadQueueBatch();
        }}
        onTogglePause={() => {
          if (queuePausedRef.current) {
            queuePausedRef.current = false;
            setQueuePaused(false);
            void runDownloadQueueBatch();
          } else {
            queuePausedRef.current = true;
            setQueuePaused(true);
          }
        }}
        onReviewItem={openQueueItemReview}
        onSelectItemFile={(itemId, file) => {
          updateQueueItem(itemId, {
            fileId: file.fileId,
            fileName: file.fileName,
            fileDisplayName: file.name,
            version: file.version,
            sizeBytes: file.sizeKb > 0 ? Math.round(file.sizeKb * 1024) : null,
            status: "queued",
            detail: undefined,
          });
        }}
        onLoadItemFiles={loadQueueItemFiles}
        onClose={() => setQueueOpen(false)}
      />
      {!queueOpen && !pendingInstall && !intro && !setupOpen && downloadQueue.some((q) => q.status !== "installed" && q.status !== "skipped") && (
        <button
          type="button"
          onClick={() => setQueueOpen(true)}
          className="fixed bottom-4 left-5 z-40 inline-flex items-center gap-2 rounded-full border border-emerald-400/45 bg-zinc-950/95 hover:bg-zinc-900 backdrop-blur-md shadow-2xl px-3.5 py-2 text-xs font-semibold text-emerald-100 transition-colors"
        >
          {queueRunning ? (
            <Loader2 size={14} className="animate-spin text-amber-300" />
          ) : (
            <ListChecks size={14} className="text-emerald-300" />
          )}
          <span>
            Download Queue ·{" "}
            {downloadQueue.filter((q) => q.status === "installed").length}/
            {downloadQueue.length}
          </span>
        </button>
      )}
      {keyGuide && <ApiKeyGuide accounts={!setupOpen} initial={keyGuide.provider} pending={!!keyGuide.download}
        connected={{nexus: !!settings?.nexusApiKeyConfigured, curseforge: !!settings?.curseforgeApiKeyConfigured}}
        save={savePersonalKey} close={resume => {
          const download = keyGuide.download;
          setKeyGuide(null);
          if (resume && download) setIncomingArchives(queue => [{kind: download.toLowerCase().startsWith("curseforge://") ? "curseforge" : "nxm", value: download, host:keyGuide.host}, ...queue]);
        }} />}
      <ModTransferBar
        progress={downloadProgress}
        hasToastAbove={Boolean(alerts.toast && alerts[noticeType] && !inbox && notice && (!viewingWeb||homeOpen) && !keyGuide && !setupOpen)}
        onDismiss={() => setDownloadProgress(null)}
      />

      {alerts.toast && alerts[noticeType] && !inbox && notice && (!viewingWeb||homeOpen) && !keyGuide && !setupOpen && (
        <div className="fixed bottom-4 right-5 z-40 max-w-md rounded-xl border border-white/[0.1] bg-[#14141a]/95 backdrop-blur-md shadow-2xl px-3.5 py-2.5 flex items-start gap-3 text-xs text-zinc-200">
          <span className="w-1.5 h-1.5 rounded-full bg-amber-400 mt-1.5 shrink-0" />
          <span className="flex-1 leading-relaxed break-words">{notice}</span>
          <button
            type="button"
            onClick={() => setNotice(null)}
            title="Dismiss"
            className="text-zinc-500 hover:text-zinc-200 p-0.5 rounded hover:bg-white/[0.08] shrink-0 transition-colors"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      <TraceMonitor/>
      {/* Profile Desktop Shortcut Splash Screen */}
      {splash && (
        <ProfileSplashModal
          splash={splash}
          onEnterGame={handleSplashEnter}
          onRetry={() => { void runProfileSplash(splash.profileId).catch(err => setNotice(String(err))); }}
          onOpenWorkspace={() => setSplash(null)}
        />
      )}

      {dropZip && (
        <TopModalDialog
          ariaLabel="Choose ZIP action"
          onClose={() => setDropZip("")}
          widthClass="w-[min(28rem,94vw)]"
        >
          <div className="w-full rounded-xl bg-zinc-950 border border-white/10 p-5 space-y-4 shadow-2xl">
            <h2 className="font-semibold break-all">{dropZip.split(/[\\/]/).pop()}</h2>
            <div className="flex flex-wrap gap-2 text-xs">
              <button className="rounded-lg px-3 py-2 bg-amber-500 text-black font-semibold" onClick={()=>{setDropZip("");void handleInspectArchive(dropZip)}}>Install mod</button>
              <button className="rounded-lg px-3 py-2 bg-white/10" onClick={()=>buildDrop([dropZip],"audit")}>Mod Audit</button>
              <button className="rounded-lg px-3 py-2 bg-white/10" onClick={()=>authorDrop(dropZip)}>Generate save manifest</button>
              <button className="rounded-lg px-3 py-2 bg-white/10" onClick={()=>buildDrop([dropZip])}>FOMOD Builder</button>
              <button className="px-2 text-zinc-400" onClick={()=>setDropZip("")}>Cancel</button>
            </div>
          </div>
        </TopModalDialog>
      )}
      {/* Global Drag & Drop Overlay */}
      {isDraggingFile && (
        <div className="fixed inset-0 z-50 bg-zinc-950/85 backdrop-blur-xs border-4 border-dashed border-amber-400 m-3 rounded-2xl flex flex-col items-center justify-center gap-3 pointer-events-none">
          <Upload className="w-12 h-12 text-amber-400" />
          <div className="text-xl font-semibold text-amber-200">
            {visiblePage==="crashes"?"Analyze a crash report":visiblePage==="saves"?(document.querySelector("[data-save-library]")?"Import saves":"Recover character data"):visiblePage==="author" ? builder==="manifest"?"Scan mod for save IDs":builder==="audit"?"Compare in Mod Audit":"Add to FOMOD Builder" : "Drop a mod folder or archive"}
          </div>
          <div className="text-sm text-zinc-400">
            {visiblePage==="servers"?"Review mods for "+(activeHost.current?.name??"the selected server"):visiblePage==="crashes"?"Drop a crash report ZIP, Unreal report, dump or log":visiblePage==="saves"?(document.querySelector("[data-save-library]")?"Drop worlds, characters or archives to review":document.querySelector("[data-clean-save]")?"Drop a character to preview cleanup":"Drop an old save to open Save Builder"):visiblePage==="author" ? builder==="manifest"?"One folder or ZIP":builder==="audit"?"Drop a ZIP, 7z, RAR, PAK, or folder to compare":"Mod folders, archives or a saved project" : ["home","profiles","nexus"].includes(visiblePage) ? "Detect mod type or start the FOMOD installer" : "Install an archive or build a save manifest"}
          </div>
        </div>
      )}

      {/* Multi-Archive Batch Drop & Install Modal */}
      {batchDropPaths && (
        <BatchInstallModal
          archivePaths={batchDropPaths}
          targetLabel={
            direct
              ? `As installed (${(settings?.activePlatform ?? "steam").toUpperCase()})`
              : activeProfile?.name ?? "Staging Library"
          }
          onInstallOne={async (item: BatchInstallSelection) => {
            const insp = item.inspection;
            const req: InstallModRequest = {
              sessionId: insp.sessionId,
              tempExtractDir: insp.tempExtractDir,
              contentRoot: insp.contentRoot,
              name: item.name,
              folderName: item.folderName || insp.suggestedFolderName,
              version: insp.version || "1.0.0",
              author: insp.author || "",
              lane: item.lane,
              isMaster: false,
              profileId: direct ? null : activeProfile?.id ?? null,
              archiveName: insp.archiveName,
              nexusModId: item.nexusModId ?? insp.nexusModId ?? null,
              nexusFileId: insp.nexusFileId ?? null,
              fomodConfig: null,
              fomodSelection: null,
              storeVariant: insp.detectedStoreVariant ?? null,
              source: item.nexusModId
                ? { project: item.nexusModId, file: insp.nexusFileId ?? null }
                : item.curseforgeModId
                  ? { project: item.curseforgeModId, file: null }
                  : undefined,
            };
            if (direct) {
              await invoke("install_direct", {
                request: req,
                scanSaves: false,
                updatePath: null,
                source: req.source ?? null,
                allowMismatch: false,
                archiveBeforeUpdate: loadAutoUpdatePolicy().archiveBeforeUpdate,
              });
              changedDirect();
            } else {
              const saved = await api.commitModInstall(req);
              if (item.matchedCard) {
                try {
                  const pk = profileKey(saved.id);
                  const pageUrl =
                    item.matchedCard.pageUrl || item.matchedCard.curseforgeUrl || "";
                  const projectId =
                    item.nexusModId ??
                    item.curseforgeModId ??
                    (item.matchedCard.modId > 0 ? item.matchedCard.modId : undefined);
                  saveOrigin(pk, {
                    page: pageUrl,
                    project: projectId,
                    version: saved.version,
                  });
                } catch {
                  // non-fatal
                }
              }
            }
          }}
          onComplete={(installedCount, deferredFomods) => {
            setBatchDropPaths(null);
            if (installedCount > 0) {
              void (async () => {
                if (!direct && activeProfile && !dedicatedId) {
                  try {
                    await api.switchAndDeployProfile(activeProfile.id);
                  } catch {
                    // User can still deploy manually
                  }
                }
                await refreshAll().catch(() => {});
              })();
              setNotice(
                `Installed ${installedCount} mod${installedCount === 1 ? "" : "s"}${
                  deferredFomods.length
                    ? ` · Opening ${deferredFomods.length} FOMOD installer${deferredFomods.length === 1 ? "" : "s"} next.`
                    : "."
                }`
              );
            }
            if (deferredFomods.length > 0) {
              setPendingInstall(deferredFomods[0]);
            }
          }}
          onClose={() => setBatchDropPaths(null)}
        />
      )}

      {/* Mod Installer / FOMOD Wizard */}
      {chooser && (() => {
        const pendingUpdate = !chooser.host ? updates.current.find(u => u.installed.id === chooser.id) : undefined;
        const ghTag = !chooser.host ? updates.github?.get(chooser.id) : undefined;
        const announcedVersion = chooser.matchVersion ?? pendingUpdate?.file.version ?? ghTag;
        const effectiveItem: UpdateChoice = advanced.allowVersionOverride && !chooser.host && !chooser.onMatchVersion && announcedVersion
          ? {
              ...chooser,
              matchVersion: announcedVersion,
              onMatchVersion: async () => {
                const origin = chooser.sourceKey ? savedOrigin(chooser.sourceKey) : null;
                const source = pendingUpdate
                  ? {
                      project: pendingUpdate.project,
                      fileId: pendingUpdate.file.fileId ?? null,
                      page: pendingUpdate.url,
                    }
                  : origin?.project
                  ? {
                      project: origin.project,
                      fileId: origin.file ?? null,
                      page: origin.page,
                    }
                  : undefined;
                const res = await api.matchModVersion(chooser.id, announcedVersion, true, source);
                if (chooser.sourceKey) {
                  saveOrigin(chooser.sourceKey, {
                    ...(origin ?? { page: pendingUpdate?.url ?? chooser.page ?? "" }),
                    version: res.version,
                    ...(ghTag ? { tag: ghTag } : {}),
                  });
                }
                await refreshAll();
                updates.check();
                setNotice(`Matched ${chooser.name} to version ${res.version}.`);
              },
            }
          : chooser;
        return <UpdateDialog item={effectiveItem} onPage={chooser.host ? page=>browseServerPage(page,chooser.host!) : undefined} close={()=>chooseUpdate(undefined)}
          browse={()=>{chooseUpdate(undefined);void handleBrowseArchive(chooser.id,chooser.host).catch(e=>setNotice(String(e)))}}
          search={()=>{chooseUpdate(undefined);searchForMod(chooser.name);setBrowserHost(chooser.host);setWww(false);setActiveTab("nexus")}}
          github={async(repo,tag,assetId)=>{
            try{
              const report=await invoke<ArchiveInspection>("download_github_mod",{repo,tag,assetId});
              githubDownload.current=chooser.sourceKey?{session:report.sessionId,key:chooser.sourceKey,target:chooser.id,
                origin:{repo,page:"https://github.com/"+repo,tag,asset:assetId,archive:report.archiveName}}:null;
              reviewArchive(report,undefined,chooser.id,chooser.host);
            }finally{
              setDownloadProgress(null);
            }
          }}
          download={async(project,file)=>{
            try{
              const report=await api.downloadBrowserFile(project,file.fileId);
              reviewArchive({...report,version:file.version || report.version,downloadSource:{project,file:file.fileId}},undefined,chooser.id,chooser.host);
            }finally{
              setDownloadProgress(null);
            }
          }}/>;
      })()}
      {pendingInstall &&
        (pendingInstall.saves?.length ? <SaveImportDialog key={pendingInstall.sessionId} report={pendingInstall}
          close={handleCancelInstall} done={count=>{
            void api.cancelModInspection(pendingInstall.tempExtractDir).catch(()=>{});
            setPendingInstall(null);
            setActiveTab("saves");setJump({page:"saves",save:"worlds",label:"All saves"});
            refreshSaves(n=>n+1);
            setNotice("Imported "+count+(count===1?" save.":" saves."));
          }}/> : pendingInstall.hasFomod && pendingInstall.fomod ? (
          <FomodWizardModal host={reviewHost} preferred={preferred}
            update={replacement}
            direct={direct}
            key={pendingInstall.sessionId}
            deployTo={!direct && !dedicatedId && activeInstallation?.isValid && activeProfile ? activeProfile.name : undefined}
            dedicated={!!dedicatedId}
            platform={settings?.activePlatform}
            inspection={pendingInstall}
            activeProfileId={activeProfile?.id ?? null}
            onCancel={handleCancelInstall}
            onInstall={handleCommitInstall}
          />
        ) : (
          <InstallModModal host={reviewHost} preferred={preferred}
            update={replacement}
            direct={direct}
            key={pendingInstall.sessionId}
            deployTo={!direct && !dedicatedId && activeInstallation?.isValid && activeProfile ? activeProfile.name : undefined}
            dedicated={!!dedicatedId}
            platform={settings?.activePlatform}
            inspection={pendingInstall}
            activeProfileId={activeProfile?.id ?? null}
            transferProgress={downloadProgress}
            onCancel={handleCancelInstall}
            onInstall={handleCommitInstall}
          />
        ))}
    </div>
  );
}
