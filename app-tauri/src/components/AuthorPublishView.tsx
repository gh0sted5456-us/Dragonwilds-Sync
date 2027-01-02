import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { convertFileSrc } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import { revealItemInDir, openUrl } from "@tauri-apps/plugin-opener";
import { TopModalDialog } from "./TopModalDialog";
import {
  AlertCircle,
  Archive,
  ArrowLeft,
  ArrowLeftRight,
  ArrowRight,
  Bell,
  BellRing,
  BookmarkPlus,
  Bug,
  CalendarClock,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Clock,
  Copy,
  Download,
  ExternalLink,
  Eye,
  EyeOff,
  FileArchive,
  FileText,
  FolderOpen,
  History,
  Image as ImageIcon,
  ImagePlus,
  KeyRound,
  Layers,
  LayoutTemplate,
  Link2,
  Loader2,
  MessageSquare,
  Package,
  Palette,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  RotateCw,
  Save,
  Search,
  Send,
  Shield,
  SlidersHorizontal,
  Sparkles,
  ThumbsUp,
  Trash2,
  Unlink,
  Upload,
  UploadCloud,
  Users,
  Video,
  X,
  Youtube,
  Zap,
} from "lucide-react";
import { api, formatBytes } from "../lib/tauri";
import { openLink } from "../lib/providerLinks";
import { ProviderBadge } from "./ProviderBadge";
import { ModBannerBackdrop } from "./ModThumbnail";
import { MoreActions, useItemMenu } from "./ItemMenu";
import { confirm as confirmDialog } from "./ConfirmationDialog";
import { RichTwoWayEditor } from "./RichTwoWayEditor";
import { PackageModModal, type PackageModTarget } from "./PackageModModal";
import { AuthorChangeHistoryPanel } from "./AuthorChangeHistoryPanel";
import { AuthorMetadataCard } from "./AuthorMetadataCard";
import { AuthorMediaDropzone } from "./AuthorMediaDropzone";
import { AuthorAutomationPanel } from "./AuthorAutomationPanel";
import {
  AuthorYouTubeStudioCard,
  buildYouTubeUploadPack,
} from "./AuthorYouTubeStudioCard";
import { MediaCompareModal, type CompareImageItem } from "./MediaCompareModal";
import { NewModWizardModal, type NewModWizardResult } from "./NewModWizardModal";
import { AuthorAiChatDrawer } from "./AuthorAiChatDrawer";
import { AuthorSeriesWorkspace } from "./AuthorSeriesWorkspace";
import {
  createAuthorCollection,
  createAuthorCollectionFromSeries,
  createAuthorSeries,
  deleteAuthorCollection,
  deleteAuthorSeries,
  getSeriesForMod,
  renameAuthorSeries,
  toggleModInSeries,
  useAuthorCollections,
  useAuthorSeries,
} from "../lib/authorSeries";
import type { ExtractedAiPageEdits } from "../lib/aiPageEdits";
import {
  clearChangeLog,
  DEFAULT_AI_DISCLOSURE,
  DEFAULT_PAGE_EXTRAS,
  formatVideoSnippet,
  hasStoredDraftForMod,
  loadChangeLog,
  loadPageExtras,
  parseVideoUrl,
  saveChangeLog,
  savePageExtras,
  upsertAiDisclosureBlock,
  type AuthorChangeEntry,
  type AuthorPageExtras,
  type AuthorSnapshotData,
} from "../lib/authorExtras";
import {
  acknowledgeBug,
  CANNED_BUG_REPLIES,
  isBugAcknowledged,
  unacknowledgeBug,
  useAcknowledgedBugs,
} from "../lib/bugTriage";
import {
  buildModCommentsUrl,
  toggleFollowModBoard,
  useFollowedBoards,
} from "../lib/modBoards";
import {
  consumeModPageAiPatch,
  publishActiveModDraft,
  useAuthorAiBridge,
} from "../lib/authorAiBridge";
import {
  createRevisionState,
  pushRevision,
  redoRevision,
  undoRevision,
  type RevisionState,
} from "../lib/editorHistory";
import {
  applyPageTemplate,
  bbcodeToHtml,
  bbcodeToMarkdown,
  buildTemplateVarsFromManifest,
  BUILTIN_PAGE_TEMPLATES,
  cloneModAppearance,
  computePlatformParity,
  formatGallerySnippet,
  formatSingleImageSnippet,
  htmlToBbcode,
  remapGalleryImageUrls,
} from "../lib/modPageTemplates";
import {
  buildConsolidatedChangelog,
  clearStagedUploadDraft,
  formatCompactFileSize,
  formatDualTimestamp,
  formatServerVsLocalClock,
  formatSlotCategoryLabel,
  formatSlotOptionLabel,
  getEffectiveSlotStatus,
  getStagedUploadDraftSummary,
  LARGE_UPLOAD_THRESHOLD_BYTES,
  matchArchiveToActiveSlot,
  partitionNexusSlots,
  planQueueChangelogDispatch,
  readStagedUploadDraft,
  runSmartConcurrentQueue,
  shouldUseAtomicStagePublish,
  writeStagedUploadDraft,
  type QueuedFileUpload,
  type StagedUploadDraft,
} from "../lib/authorFileSlots";
import type { SyncModManifest } from "../lib/syncManifest";
import type {
  AuthorCurseForgeModDetails,
  AuthorCurseForgeVersion,
  AuthorGitHubRepo,
  AuthorNexusChangelog,
  AuthorNexusFileSlot,
  AuthorNexusGalleryImage,
  AuthorStagedMedia,
  AuthorNexusMod,
  AuthorNexusModBug,
  AuthorNexusModBugReply,
  AuthorNexusModDetails,
  AuthorPageTemplate,
  AuthorPublishProgressEvent,
  AuthorPublishResult,
  AuthorPublishStatus,
  AuthorWorkspaceLink,
  AuthorYouTubeChannel,
  AuthorYouTubeVideo,
  EditOwnedModTarget,
  ModRecord,
  NexusCategory,
  NexusModCard,
  PackageModResult,
} from "../types";

export interface UnifiedModEntry {
  key: string;
  name: string;
  thumbnailUrl?: string | null;
  status: string;
  nexusMod?: AuthorNexusMod;
  link?: AuthorWorkspaceLink;
  nexusV3Id?: string | null;
  nexusModId?: number | null;
  nexusDomain: string;
  curseforgeProjectId?: number | null;
  curseforgeSlug?: string | null;
  githubRepo?: string | null;
  localModId?: string | null;
}

export function buildUnifiedModList(
  nexusMods: AuthorNexusMod[],
  links: AuthorWorkspaceLink[]
): UnifiedModEntry[] {
  const out: UnifiedModEntry[] = [];
  const usedLinkIds = new Set<string>();

  for (const m of nexusMods) {
    const key = `nexus:${m.v3Id}`;
    const link = links.find(
      (l) =>
        l.id === key ||
        (l.nexusV3Id && l.nexusV3Id === m.v3Id) ||
        (l.nexusModId && l.nexusModId === m.modId)
    );
    if (link) usedLinkIds.add(link.id);
    out.push({
      key,
      name: link?.displayName || m.name,
      thumbnailUrl: m.thumbnailUrl,
      status: m.status,
      nexusMod: m,
      link,
      nexusV3Id: m.v3Id,
      nexusModId: m.modId > 0 ? m.modId : link?.nexusModId ?? null,
      nexusDomain: m.gameDomain || link?.nexusDomain || "runescapedragonwilds",
      curseforgeProjectId: link?.curseforgeProjectId ?? null,
      curseforgeSlug: link?.curseforgeSlug ?? null,
      githubRepo: link?.githubRepo ?? null,
      localModId: link?.localModId ?? null,
    });
  }

  for (const l of links) {
    if (usedLinkIds.has(l.id)) continue;
    out.push({
      key: l.id,
      name: l.displayName,
      thumbnailUrl: null,
      status: l.curseforgeProjectId ? "curseforge" : "custom",
      link: l,
      nexusV3Id: l.nexusV3Id ?? null,
      nexusModId: l.nexusModId ?? null,
      nexusDomain: l.nexusDomain || "runescapedragonwilds",
      curseforgeProjectId: l.curseforgeProjectId ?? null,
      curseforgeSlug: l.curseforgeSlug ?? null,
      githubRepo: l.githubRepo ?? null,
      localModId: l.localModId ?? null,
    });
  }

  return out;
}

export type WorkspaceTab =
  | "page"
  | "publish"
  | "gallery"
  | "changelogs"
  | "bugs"
  | "links";
type PagePlatformTab = "nexus" | "curseforge" | "parity";
type RailFilter = "all" | "needs-cf" | "both" | "has-bugs";
type ModStatusFilter = "all" | "published" | "draft" | "hidden";
type ModSortOption = "recent" | "popular" | "endorsed" | "bugs" | "name";

const BUG_STATUS_OPTIONS = [
  { id: "new", label: "New" },
  { id: "known_issue", label: "Known Issue" },
  { id: "investigating", label: "Investigating" },
  { id: "needs_more_info", label: "Needs More Info" },
  { id: "fixed", label: "Fixed" },
  { id: "duplicate", label: "Duplicate" },
  { id: "not_a_bug", label: "Not a Bug" },
  { id: "wont_fix", label: "Won't Fix" },
] as const;

interface AuthorPublishViewProps {
  allMods: ModRecord[];
  onOpenSettingsAccounts?: () => void;
  onOpenAi?: () => void;
  /** Optional mod key selected from Mod Author Home */
  initialModKey?: string | null;
  /** Optional jump-to-editor request from right-clicking an owned mod in Mod Finder or Load Order */
  editModTarget?: EditOwnedModTarget | null;
  /** Optional initial workspace tab */
  initialWorkspaceTab?: WorkspaceTab;
  /** Optional freshly packaged archive handed over from Mod Author Home */
  initialPackaged?: { result: PackageModResult; manifest: SyncModManifest } | null;
  onConsumeInitialPackaged?: () => void;
  /** Callback so Mod Home can stay in sync with refreshed lists */
  onDataChanged?: (data: {
    status: AuthorPublishStatus | null;
    nexusMods: AuthorNexusMod[];
    links: AuthorWorkspaceLink[];
  }) => void;
  /** Optional callback notifying parent when switching between My Mods inventory and dedicated Mod Editor */
  onManagementViewChange?: (view: "inventory" | "editor") => void;
}

const CARD = "rounded-2xl border border-white/[.07] bg-zinc-900/45 p-4 space-y-4";
const BTN =
  "inline-flex h-8 items-center justify-center gap-1.5 rounded-xl px-3 text-xs font-medium border border-white/[.08] bg-white/[.04] hover:bg-white/[.08] text-zinc-200 disabled:opacity-40 whitespace-nowrap";
const BTN_PRIMARY =
  "inline-flex h-8 items-center justify-center gap-1.5 rounded-xl px-3.5 text-xs font-semibold bg-gradient-to-b from-[#f3d48a] to-[#e4be67] hover:from-[#f8e1a6] hover:to-[#ecc977] text-zinc-950 shadow-sm shadow-amber-400/15 disabled:opacity-40 whitespace-nowrap";
const INPUT =
  "w-full h-8 rounded-xl bg-zinc-950/60 border border-white/[.08] px-3 text-xs text-zinc-100 placeholder:text-zinc-500 focus:outline-none focus:border-amber-300/45";

export function renderModStatusPill(status: string) {
  const s = status.toLowerCase();
  if (s === "not_published" || s === "unpublished" || s === "draft") {
    return (
      <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-semibold bg-amber-500/15 text-amber-300 border border-amber-400/30">
        Unreleased Draft
      </span>
    );
  }
  if (s === "hidden") {
    return (
      <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-semibold bg-zinc-500/15 text-zinc-300 border border-zinc-400/30">
        Hidden
      </span>
    );
  }
  if (s === "curseforge") {
    return (
      <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-semibold bg-orange-500/15 text-orange-300 border border-orange-400/30">
        CurseForge
      </span>
    );
  }
  if (s === "custom") {
    return (
      <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-semibold bg-sky-500/15 text-sky-300 border border-sky-400/30">
        Custom
      </span>
    );
  }
  return (
    <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-semibold bg-emerald-500/15 text-emerald-300 border border-emerald-400/30">
      Published
    </span>
  );
}

function fileBasename(path: string): string {
  return path.split(/[\\/]/).pop() || path;
}

function inferArchiveDisplayAndVersion(path: string, fallbackVersion: string): {
  displayName: string;
  version: string;
} {
  const base = fileBasename(path).replace(/\.(zip|7z|rar)$/i, "");
  const verMatch = base.match(/(?:^|[\s._-])v?(\d+\.\d+(?:\.\d+){0,2})(?:$|[\s._-])/i);
  const inferredVer = verMatch?.[1] || fallbackVersion || "1.0.0";
  const cleanedName = base
    .replace(/(?:^|[\s._-])v?\d+\.\d+(?:\.\d+){0,2}(?:$|[\s._-])/gi, " ")
    .replace(/[_-]+/g, " ")
    .replace(/\s{2,}/g, " ")
    .trim();
  return {
    displayName: cleanedName || base,
    version: inferredVer,
  };
}

interface StoredModDraft {
  nexusModName?: string;
  nexusSummary: string;
  nexusBbcode: string;
  cfHtml: string;
  savedAt: number;
}

function draftStorageKey(modKey: string): string {
  return `sync.author.draft.v1.${modKey}`;
}

function readLocalDraft(modKey: string): StoredModDraft | null {
  try {
    const raw = localStorage.getItem(draftStorageKey(modKey));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<StoredModDraft>;
    if (
      typeof parsed.nexusBbcode === "string" ||
      typeof parsed.cfHtml === "string" ||
      typeof parsed.nexusSummary === "string"
    ) {
      return {
        nexusModName: typeof parsed.nexusModName === "string" ? parsed.nexusModName : undefined,
        nexusSummary: parsed.nexusSummary ?? "",
        nexusBbcode: parsed.nexusBbcode ?? "",
        cfHtml: parsed.cfHtml ?? "",
        savedAt: typeof parsed.savedAt === "number" ? parsed.savedAt : Date.now(),
      };
    }
  } catch {}
  return null;
}

function writeLocalDraft(modKey: string, draft: StoredModDraft) {
  try {
    localStorage.setItem(draftStorageKey(modKey), JSON.stringify(draft));
  } catch {}
}

function clearLocalDraft(modKey: string) {
  try {
    localStorage.removeItem(draftStorageKey(modKey));
  } catch {}
}

export function AuthorPublishView({
  allMods,
  onOpenSettingsAccounts,
  onOpenAi,
  initialModKey = null,
  editModTarget = null,
  initialWorkspaceTab = "page",
  initialPackaged = null,
  onConsumeInitialPackaged,
  onDataChanged,
  onManagementViewChange,
}: AuthorPublishViewProps) {
  const itemMenu = useItemMenu();
  const followedBoards = useFollowedBoards();
  const [status, setStatus] = useState<AuthorPublishStatus | null>(null);
  const [showTokens, setShowTokens] = useState(false);
  const [nexusKeyInput, setNexusKeyInput] = useState("");
  const [cfTokenInput, setCfTokenInput] = useState("");
  const [ghTokenInput, setGhTokenInput] = useState("");
  const [ytChannelInput, setYtChannelInput] = useState("");
  const [savingToken, setSavingToken] = useState<string | null>(null);
  const [tokenNotice, setTokenNotice] = useState<string | null>(null);
  const [tokenError, setTokenError] = useState<string | null>(null);
  const [openPageTool, setOpenPageTool] = useState<"none" | "metadata" | "templates" | "media">("none");

  // Unified Mod List (Nexus + CurseForge / Workspace Links)
  const [onlyDragonwilds, setOnlyDragonwilds] = useState(true);
  const [nexusMods, setNexusMods] = useState<AuthorNexusMod[]>([]);
  const [workspaceLinks, setWorkspaceLinks] = useState<AuthorWorkspaceLink[]>([]);
  const [loadingList, setLoadingList] = useState(false);
  const [listError, setListError] = useState<string | null>(null);
  const [modSearch, setModSearch] = useState("");
  const [railFilter, setRailFilter] = useState<RailFilter>("all");
  const [statusFilter, setStatusFilter] = useState<ModStatusFilter>("all");
  const [categoryFilter, setCategoryFilter] = useState<string>("all");
  const [seriesFilter, setSeriesFilter] = useState<string>("all");
  const [modSort, setModSort] = useState<ModSortOption>("recent");
  const authorSeriesList = useAuthorSeries();
  const authorCollectionsList = useAuthorCollections();
  const [inventorySection, setInventorySection] = useState<"mods" | "series" | "collections">("mods");
  const [activeSeriesId, setActiveSeriesId] = useState<string>("");
  const [activeCollectionId, setActiveCollectionId] = useState<string>("");
  const [newSeriesOpen, setNewSeriesOpen] = useState(false);
  const [newSeriesName, setNewSeriesName] = useState("");
  const [newCollectionOpen, setNewCollectionOpen] = useState(false);
  const [newCollectionName, setNewCollectionName] = useState("");
  const [newCollectionSeedSeriesId, setNewCollectionSeedSeriesId] = useState("");
  const [perFileProgress, setPerFileProgress] = useState<
    Record<string, AuthorPublishProgressEvent>
  >({});
  const ackMap = useAcknowledgedBugs();
  const [managementView, setManagementView] = useState<
    "inventory" | "editor" | "series-editor" | "collection-editor"
  >(() => (initialModKey ? "editor" : "inventory"));
  const openSeriesEditor = useCallback((seriesId: string) => {
    setActiveSeriesId(seriesId);
    setInventorySection("series");
    setManagementView("series-editor");
  }, []);
  const openCollectionEditor = useCallback((collectionId: string) => {
    setActiveCollectionId(collectionId);
    setInventorySection("collections");
    setManagementView("collection-editor");
  }, []);
  const [editorBannerCollapsed, setEditorBannerCollapsed] = useState<boolean>(() => {
    try {
      return localStorage.getItem("dw_author_editor_banner_collapsed_v1") === "1";
    } catch {
      return false;
    }
  });
  const toggleEditorBanner = useCallback(() => {
    setEditorBannerCollapsed((prev) => {
      const next = !prev;
      try {
        localStorage.setItem("dw_author_editor_banner_collapsed_v1", next ? "1" : "0");
      } catch {}
      return next;
    });
  }, []);
  const onManagementViewChangeRef = useRef(onManagementViewChange);
  onManagementViewChangeRef.current = onManagementViewChange;
  useEffect(() => {
    onManagementViewChangeRef.current?.(managementView === "inventory" ? "inventory" : "editor");
  }, [managementView]);
  const [inventoryPage, setInventoryPage] = useState(1);
  const [newModWizardOpen, setNewModWizardOpen] = useState(false);
  const [aiDrawerOpen, setAiDrawerOpen] = useState(false);
  const [copyAppearanceOpen, setCopyAppearanceOpen] = useState(false);
  const [inventoryNotice, setInventoryNotice] = useState<{
    text: string;
    showRefresh?: boolean;
  } | null>(null);
  const [copyAppearanceStripImages, setCopyAppearanceStripImages] = useState(true);
  const [cloningAppearanceId, setCloningAppearanceId] = useState<string | null>(null);
  const [downloadingGallery, setDownloadingGallery] = useState(false);

  // Selected Mod & Workspace Tab
  const [selectedKey, setSelectedKey] = useState<string>("");
  const [workspaceTab, setWorkspaceTab] = useState<WorkspaceTab>(initialWorkspaceTab);
  const [addModOpen, setAddModOpen] = useState(false);
  const [newModName, setNewModName] = useState("");
  const [newModCfInput, setNewModCfInput] = useState("");
  const [newModNexusId, setNewModNexusId] = useState("");

  // Loaded Remote Details for the active mod
  const [nexusDetails, setNexusDetails] = useState<AuthorNexusModDetails | null>(null);
  const [cfDetails, setCfDetails] = useState<AuthorCurseForgeModDetails | null>(null);
  const [loadingNexusDetails, setLoadingNexusDetails] = useState(false);
  const [loadingCfDetails, setLoadingCfDetails] = useState(false);
  const [pageNotice, setPageNotice] = useState<string | null>(null);
  const [pageError, setPageError] = useState<string | null>(null);
  const [savingNexusPage, setSavingNexusPage] = useState(false);

  // Dual-Platform Mod Page Editor buffers (Code on Left · Live Preview on Right)
  const [pagePlatformTab, setPagePlatformTab] = useState<PagePlatformTab>("nexus");
  const [nexusModName, setNexusModName] = useState("");
  const [includeNameOnSave, setIncludeNameOnSave] = useState(false);
  const [nexusSummary, setNexusSummary] = useState("");
  const [includeSummaryOnSave, setIncludeSummaryOnSave] = useState(true);
  const [nexusBbcode, setNexusBbcode] = useState("");
  const [cfHtml, setCfHtml] = useState("");
  const [imgInsertStyle, setImgInsertStyle] = useState<"centered" | "full" | "thumbLink">("centered");
  const [copiedFlag, setCopiedFlag] = useState<string | null>(null);
  const [hasLocalDraft, setHasLocalDraft] = useState(false);
  const [draftDirty, setDraftDirty] = useState(false);
  const [draftRevision, setDraftRevision] = useState(0);
  const [revisionHistory, setRevisionHistory] = useState<
    RevisionState<AuthorSnapshotData>
  >(() => createRevisionState<AuthorSnapshotData>());

  // Enhanced Author Metadata (Categories, Tags, AI Disclosure, Video Links) + Right-Side Change History Log
  const [nexusCategories, setNexusCategories] = useState<NexusCategory[]>([]);
  const [pageExtras, setPageExtras] = useState<AuthorPageExtras>(() => ({
    ...DEFAULT_PAGE_EXTRAS,
    aiDisclosure: { ...DEFAULT_AI_DISCLOSURE },
    tags: [],
    videos: [],
  }));
  const [changeLog, setChangeLog] = useState<AuthorChangeEntry[]>([]);
  const [liveBaseline, setLiveBaseline] = useState<AuthorSnapshotData | null>(null);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [inlineMediaTab, setInlineMediaTab] = useState<"images" | "local" | "videos" | "youtube">("images");
  const [stagedMedia, setStagedMedia] = useState<AuthorStagedMedia[]>([]);
  const [youtubeChannel, setYoutubeChannel] = useState<AuthorYouTubeChannel | null>(null);
  const [loadingYoutube, setLoadingYoutube] = useState(false);
  const [newVideoUrl, setNewVideoUrl] = useState("");
  const [newVideoTitle, setNewVideoTitle] = useState("");
  const [mediaModal, setMediaModal] = useState<{
    open: boolean;
    mode: "lightbox" | "compare";
    index: number;
    adHocImage?: CompareImageItem | null;
  }>({ open: false, mode: "lightbox", index: 0, adHocImage: null });

  // Templates
  const [customTemplates, setCustomTemplates] = useState<AuthorPageTemplate[]>([]);
  const [selectedTemplateId, setSelectedTemplateId] = useState(BUILTIN_PAGE_TEMPLATES[0].id);
  const [saveTplOpen, setSaveTplOpen] = useState(false);
  const [newTplName, setNewTplName] = useState("");
  const [newTplCategory, setNewTplCategory] = useState("Building");

  // Links & CurseForge Search
  const [linkCfInput, setLinkCfInput] = useState("");
  const [linkNexusInput, setLinkNexusInput] = useState("");
  const [linkGithubInput, setLinkGithubInput] = useState("");
  const [linkLocalModId, setLinkLocalModId] = useState("");
  const [cfSearchQuery, setCfSearchQuery] = useState("");
  const [cfSearchResults, setCfSearchResults] = useState<NexusModCard[]>([]);
  const [searchingCf, setSearchingCf] = useState(false);
  const [savingLink, setSavingLink] = useState(false);

  // Publish Files state (bound to selected mod)
  const [packagePickerOpen, setPackagePickerOpen] = useState(false);
  const [packageTarget, setPackageTarget] = useState<PackageModTarget | null>(null);
  const [lastPackagedManifest, setLastPackagedManifest] = useState<SyncModManifest | null>(null);
  const [archivePath, setArchivePath] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [version, setVersion] = useState("1.0.0");
  const [changelog, setChangelog] = useState("");
  const [changelogVersion, setChangelogVersion] = useState("");
  const [postChangelogToNexus, setPostChangelogToNexus] = useState(true);
  const [atomicStagePublish, setAtomicStagePublish] = useState(true);
  const [atomicPhase, setAtomicPhase] = useState<{
    phase: "staging" | "publishing" | "aborted";
    completed: number;
    total: number;
    currentName?: string;
    failedCount?: number;
  } | null>(null);
  const [hideDuringUpload, setHideDuringUpload] = useState(false);
  const [hideGate, setHideGate] = useState<{
    phase: "awaiting_hide" | "ready_to_unhide" | "kept_hidden_on_error";
    modKey: string;
    onlyId?: string;
    checking: boolean;
    lastStatus?: string;
  } | null>(null);
  const [prefixChangelogWithFile, setPrefixChangelogWithFile] = useState(true);
  const [copiedConsolidatedCl, setCopiedConsolidatedCl] = useState(false);
  const [slotFilter, setSlotFilter] = useState<"active" | "old" | "archived" | "all">("active");
  const [filesSubTab, setFilesSubTab] = useState<"upload" | "automation">("upload");
  const [expandedQueueChangelogIds, setExpandedQueueChangelogIds] = useState<
    Record<string, boolean>
  >({});
  const [uploadDraftSavedAt, setUploadDraftSavedAt] = useState<number | null>(null);
  const [uploadDraftDirty, setUploadDraftDirty] = useState(false);
  const [clockTick, setClockTick] = useState(() => Date.now());

  const [enableNexus, setEnableNexus] = useState(true);
  const [nexusSlots, setNexusSlots] = useState<AuthorNexusFileSlot[]>([]);
  const [loadingSlots, setLoadingSlots] = useState(false);
  const [pubNexusSlotId, setPubNexusSlotId] = useState("");
  const [pubNexusCategory, setPubNexusCategory] = useState<"main" | "optional" | "miscellaneous">("main");
  const [pubNexusFileDesc, setPubNexusFileDesc] = useState("");
  const [pubNexusArchivePrev, setPubNexusArchivePrev] = useState(true);
  const [pubNexusUpdateVer, setPubNexusUpdateVer] = useState(true);
  const [pubNexusPrimaryMm, setPubNexusPrimaryMm] = useState(true);
  const [pubNexusAllowMm, setPubNexusAllowMm] = useState(true);
  const [pubNexusReqPopup, setPubNexusReqPopup] = useState(false);

  const [enableCurseForge, setEnableCurseForge] = useState(false);
  const [cfReleaseType, setCfReleaseType] = useState<"release" | "beta" | "alpha">("release");
  const [cfChangelogType, setCfChangelogType] = useState<"markdown" | "html" | "text">("markdown");
  const [cfManualHold, setCfManualHold] = useState(false);
  const [cfVersions, setCfVersions] = useState<AuthorCurseForgeVersion[]>([]);
  const [cfSelectedVersions, setCfSelectedVersions] = useState<number[]>([]);
  const [loadingCfVersions, setLoadingCfVersions] = useState(false);

  const [enableGitHub, setEnableGitHub] = useState(false);
  const [ghRepos, setGhRepos] = useState<AuthorGitHubRepo[]>([]);
  const [loadingGhRepos, setLoadingGhRepos] = useState(false);
  const [ghTag, setGhTag] = useState("v1.0.0");
  const [ghReleaseTitle, setGhReleaseTitle] = useState("");
  const [ghDraft, setGhDraft] = useState(false);
  const [ghPrerelease, setGhPrerelease] = useState(false);
  const [ghUploadSha, setGhUploadSha] = useState(true);

  const [publishing, setPublishing] = useState(false);
  const [publishProgress, setPublishProgress] = useState<AuthorPublishProgressEvent | null>(null);
  const [publishResults, setPublishResults] = useState<AuthorPublishResult[]>([]);
  const [publishErrors, setPublishErrors] = useState<string[]>([]);
  const [fileQueue, setFileQueue] = useState<QueuedFileUpload[]>([]);
  const [queueRunning, setQueueRunning] = useState(false);
  const [uploadingMod, setUploadingMod] = useState<{ key: string; name: string } | null>(null);
  const activeUploadQueueRef = useRef<{ modKey: string; items: QueuedFileUpload[] } | null>(null);

  // Nexus Changelogs & Bugs (1:1 Nexus Page Tabs)
  const [changelogs, setChangelogs] = useState<AuthorNexusChangelog[]>([]);
  const [loadingChangelogs, setLoadingChangelogs] = useState(false);
  const [newChangelogVer, setNewChangelogVer] = useState("");
  const [newChangelogText, setNewChangelogText] = useState("");
  const [savingChangelog, setSavingChangelog] = useState(false);

  const [modBugs, setModBugs] = useState<AuthorNexusModBug[]>([]);
  const [loadingBugs, setLoadingBugs] = useState(false);
  const [bugsError, setBugsError] = useState<string | null>(null);
  const [bugFilter, setBugFilter] = useState<"open" | "closed" | "all">("open");
  const [expandedBugReplies, setExpandedBugReplies] = useState<
    Record<string, AuthorNexusModBugReply[] | "loading" | string>
  >({});
  const [replyingBugId, setReplyingBugId] = useState<string | null>(null);
  const [bugReplyText, setBugReplyText] = useState("");
  const [bugFixedVer, setBugFixedVer] = useState("");
  const [savingBugId, setSavingBugId] = useState<string | null>(null);

  const aiBridge = useAuthorAiBridge();

  const nexusEditorRef = useRef<HTMLTextAreaElement | null>(null);
  const cfEditorRef = useRef<HTMLTextAreaElement | null>(null);
  const activeModKeyRef = useRef<string>("");
  const modSwitchEpochRef = useRef<number>(0);
  const loadedBufferKeyRef = useRef<string>("");

  const unifiedMods = useMemo(
    () => buildUnifiedModList(nexusMods, workspaceLinks),
    [nexusMods, workspaceLinks]
  );

  const modCategoryOptions = useMemo(() => {
    const set = new Set<string>();
    for (const m of unifiedMods) {
      const cat = m.nexusMod?.categoryName?.trim();
      if (cat) set.add(cat);
    }
    return Array.from(set).sort((a, b) => a.localeCompare(b));
  }, [unifiedMods]);

  const filteredMods = useMemo(() => {
    const q = modSearch.trim().toLowerCase();
    const list = unifiedMods.filter((m) => {
      if (railFilter === "needs-cf" && (!m.nexusModId || m.curseforgeProjectId)) {
        return false;
      }
      if (railFilter === "both" && (!m.nexusModId || !m.curseforgeProjectId)) {
        return false;
      }
      if (railFilter === "has-bugs" && (m.nexusMod?.openBugCount ?? 0) <= 0) {
        return false;
      }
      const st = (m.status || "").toLowerCase();
      if (statusFilter === "published" && st !== "published") return false;
      if (statusFilter === "draft" && st !== "not_published" && st !== "unpublished") return false;
      if (statusFilter === "hidden" && st !== "hidden") return false;
      if (categoryFilter !== "all") {
        const cat = m.nexusMod?.categoryName?.trim() || "";
        if (cat !== categoryFilter) return false;
      }
      if (seriesFilter !== "all") {
        const targetSeries = authorSeriesList.find((s) => s.id === seriesFilter);
        if (!targetSeries || !targetSeries.modKeys.includes(m.key)) return false;
      }
      if (!q) return true;
      return (
        m.name.toLowerCase().includes(q) ||
        String(m.nexusModId ?? "").includes(q) ||
        String(m.curseforgeProjectId ?? "").includes(q) ||
        (m.nexusMod?.categoryName || "").toLowerCase().includes(q) ||
        m.status.toLowerCase().includes(q)
      );
    });

    return [...list].sort((a, b) => {
      if (modSort === "recent") {
        const aTs = a.nexusMod?.updatedAt || a.link?.updatedAt || "";
        const bTs = b.nexusMod?.updatedAt || b.link?.updatedAt || "";
        if (aTs !== bTs) return bTs.localeCompare(aTs);
        return a.name.localeCompare(b.name);
      }
      if (modSort === "popular") {
        const diff = (b.nexusMod?.downloads ?? 0) - (a.nexusMod?.downloads ?? 0);
        return diff !== 0 ? diff : a.name.localeCompare(b.name);
      }
      if (modSort === "endorsed") {
        const diff = (b.nexusMod?.endorsements ?? 0) - (a.nexusMod?.endorsements ?? 0);
        return diff !== 0 ? diff : a.name.localeCompare(b.name);
      }
      if (modSort === "bugs") {
        const diff = (b.nexusMod?.openBugCount ?? 0) - (a.nexusMod?.openBugCount ?? 0);
        return diff !== 0 ? diff : a.name.localeCompare(b.name);
      }
      return a.name.localeCompare(b.name);
    });
  }, [unifiedMods, modSearch, railFilter, statusFilter, categoryFilter, seriesFilter, authorSeriesList, modSort]);

  const activeMod = useMemo(
    () => unifiedMods.find((m) => m.key === selectedKey) ?? null,
    [unifiedMods, selectedKey]
  );
  activeModKeyRef.current = activeMod?.key ?? selectedKey;

  const modsByKeyMap = useMemo(
    () => new Map(unifiedMods.map((m) => [m.key, m])),
    [unifiedMods]
  );

  const filteredSeries = useMemo(() => {
    const q = modSearch.trim().toLowerCase();
    if (!q) return authorSeriesList;
    return authorSeriesList.filter((s) => {
      if (s.name.toLowerCase().includes(q)) return true;
      return s.modKeys.some((k) => (modsByKeyMap.get(k)?.name || "").toLowerCase().includes(q));
    });
  }, [authorSeriesList, modSearch, modsByKeyMap]);

  const filteredCollections = useMemo(() => {
    const q = modSearch.trim().toLowerCase();
    if (!q) return authorCollectionsList;
    return authorCollectionsList.filter((c) => {
      if (c.name.toLowerCase().includes(q)) return true;
      if ((c.summary || "").toLowerCase().includes(q)) return true;
      if ((c.nexusCollectionId || "").toLowerCase().includes(q)) return true;
      return c.mods.some((m) => (modsByKeyMap.get(m.modKey)?.name || "").toLowerCase().includes(q));
    });
  }, [authorCollectionsList, modSearch, modsByKeyMap]);

  const serverClock = useMemo(
    () => formatServerVsLocalClock(new Date(clockTick)),
    [clockTick]
  );

  const partitionedSlots = useMemo(
    () => partitionNexusSlots(nexusSlots),
    [nexusSlots]
  );

  const visibleSlots = useMemo(() => {
    if (slotFilter === "active") return partitionedSlots.active;
    if (slotFilter === "old") return partitionedSlots.old;
    if (slotFilter === "archived") {
      return [...partitionedSlots.archived, ...partitionedSlots.removed];
    }
    return nexusSlots;
  }, [slotFilter, partitionedSlots, nexusSlots]);

  useEffect(() => {
    const id = window.setInterval(() => setClockTick(Date.now()), 15_000);
    return () => window.clearInterval(id);
  }, []);

  const buildCurrentUploadDraft = useCallback(
    (): StagedUploadDraft => ({
      savedAt: Date.now(),
      fileQueue: fileQueue.filter((q) => q.status !== "done"),
      changelog,
      changelogVersion,
      postChangelogToNexus,
      atomicStagePublish,
      hideDuringUpload,
      archivePath,
      displayName,
      version,
      pubNexusSlotId,
      pubNexusCategory,
      pubNexusFileDesc,
      pubNexusArchivePrev,
      pubNexusUpdateVer,
      pubNexusPrimaryMm,
      pubNexusAllowMm,
      pubNexusReqPopup,
      cfReleaseType,
      cfChangelogType,
      cfManualHold,
      ghTag,
      ghReleaseTitle,
      ghDraft,
      ghPrerelease,
      ghUploadSha,
    }),
    [
      fileQueue,
      changelog,
      changelogVersion,
      postChangelogToNexus,
      atomicStagePublish,
      hideDuringUpload,
      archivePath,
      displayName,
      version,
      pubNexusSlotId,
      pubNexusCategory,
      pubNexusFileDesc,
      pubNexusArchivePrev,
      pubNexusUpdateVer,
      pubNexusPrimaryMm,
      pubNexusAllowMm,
      pubNexusReqPopup,
      cfReleaseType,
      cfChangelogType,
      cfManualHold,
      ghTag,
      ghReleaseTitle,
      ghDraft,
      ghPrerelease,
      ghUploadSha,
    ]
  );

  const handleSaveUploadDraftNow = useCallback(() => {
    if (!activeMod) return;
    const draft = buildCurrentUploadDraft();
    const saved = writeStagedUploadDraft(activeMod.key, draft);
    setUploadDraftSavedAt(saved ? draft.savedAt : null);
    setUploadDraftDirty(false);
    setDraftRevision((r) => r + 1);
    setPageNotice(
      saved
        ? `Saved staged upload draft for ${activeMod.name} — safe to switch mods or close Sync without uploading.`
        : "Cleared empty staged upload draft."
    );
  }, [activeMod, buildCurrentUploadDraft]);

  const handleDiscardUploadDraft = useCallback(() => {
    if (!activeMod) return;
    clearStagedUploadDraft(activeMod.key);
    setFileQueue([]);
    setChangelog("");
    setChangelogVersion("");
    setPostChangelogToNexus(true);
    setAtomicStagePublish(true);
    setAtomicPhase(null);
    setHideDuringUpload(false);
    setHideGate(null);
    setArchivePath("");
    setPubNexusFileDesc("");
    setExpandedQueueChangelogIds({});
    setUploadDraftSavedAt(null);
    setUploadDraftDirty(false);
    setDraftRevision((r) => r + 1);
    setPageNotice(`Discarded staged upload draft for ${activeMod.name}.`);
  }, [activeMod]);

  const allTemplates = useMemo(
    () => [...customTemplates, ...BUILTIN_PAGE_TEMPLATES],
    [customTemplates]
  );

  const onDataChangedRef = useRef(onDataChanged);
  onDataChangedRef.current = onDataChanged;
  const onConsumeInitialPackagedRef = useRef(onConsumeInitialPackaged);
  onConsumeInitialPackagedRef.current = onConsumeInitialPackaged;
  const refreshSeqRef = useRef(0);

  const refreshAll = useCallback(
    async (dwOnly = onlyDragonwilds) => {
      const seq = ++refreshSeqRef.current;
      setLoadingList(true);
      setListError(null);
      try {
        const [st, links, tpls] = await Promise.all([
          api.authorPublishStatus().catch(() => null),
          api.authorListWorkspaceLinks().catch(() => []),
          api.authorListPageTemplates().catch(() => []),
        ]);
        if (seq !== refreshSeqRef.current) return;
        setStatus(st);
        setWorkspaceLinks(links);
        setCustomTemplates(tpls);

        let mods: AuthorNexusMod[] = [];
        if (st?.nexusConfigured) {
          try {
            mods = await api.authorListNexusMods(dwOnly);
            if (seq !== refreshSeqRef.current) return;
            setNexusMods(mods);
          } catch (e) {
            if (seq !== refreshSeqRef.current) return;
            setListError(String(e));
          }
        } else {
          setNexusMods([]);
        }
        onDataChangedRef.current?.({ status: st, nexusMods: mods, links });
      } finally {
        if (seq === refreshSeqRef.current) {
          setLoadingList(false);
        }
      }
    },
    [onlyDragonwilds]
  );

  useEffect(() => {
    void refreshAll(onlyDragonwilds);
  }, [refreshAll, onlyDragonwilds]);

  useEffect(() => {
    api
      .listNexusCategories()
      .then((cats) => setNexusCategories(cats))
      .catch(() => {});
    api
      .authorGetYouTubeChannel()
      .then((ch) => setYoutubeChannel(ch))
      .catch(() => {});
  }, []);

  useEffect(() => {
    let unlisten: (() => void) | undefined;
    void listen<AuthorPublishProgressEvent>("author-publish-progress", (e) => {
      setPublishProgress(e.payload);
      const fn = e.payload.fileName?.trim();
      if (fn) {
        setPerFileProgress((prev) => ({ ...prev, [fn]: e.payload }));
      }
    }).then((fn) => {
      unlisten = fn;
    });
    return () => {
      unlisten?.();
    };
  }, []);

  // Sync external initial selection from Mod Author Home ONLY when initialModKey itself changes
  // (never snap back when the user clicks a different mod in the left rail!)
  const lastAppliedInitialKeyRef = useRef<string | null>(null);
  useEffect(() => {
    if (initialModKey && initialModKey !== lastAppliedInitialKeyRef.current) {
      lastAppliedInitialKeyRef.current = initialModKey;
      modSwitchEpochRef.current += 1;
      activeModKeyRef.current = initialModKey;
      loadedBufferKeyRef.current = "";
      prevLoadedKeyRef.current = "";
      setDraftDirty(false);
      setUploadDraftDirty(false);
      setNexusDetails(null);
      setCfDetails(null);
      setNexusBbcode("");
      setNexusSummary("");
      setCfHtml("");
      setSelectedKey(initialModKey);
      setManagementView("editor");
    } else if (managementView === "editor" && !selectedKey && unifiedMods.length > 0) {
      const firstKey = unifiedMods[0].key;
      modSwitchEpochRef.current += 1;
      activeModKeyRef.current = firstKey;
      loadedBufferKeyRef.current = "";
      setSelectedKey(firstKey);
    }
  }, [initialModKey, unifiedMods, selectedKey, managementView]);

  useEffect(() => {
    if (initialWorkspaceTab) setWorkspaceTab(initialWorkspaceTab);
  }, [initialWorkspaceTab]);

  // Jump directly into the Mod Editor when right-clicking an owned mod in Mod Finder or Load Order
  const lastHandledEditTokenRef = useRef<number>(0);
  useEffect(() => {
    if (!editModTarget || editModTarget.token === lastHandledEditTokenRef.current) return;
    if (unifiedMods.length === 0) return;
    const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
    const targetNorm = norm(editModTarget.name);
    const match =
      (editModTarget.nexusModId
        ? unifiedMods.find((m) => m.nexusModId === editModTarget.nexusModId)
        : undefined) ??
      (editModTarget.curseforgeModId
        ? unifiedMods.find((m) => m.curseforgeProjectId === editModTarget.curseforgeModId)
        : undefined) ??
      (editModTarget.localModId
        ? unifiedMods.find((m) => m.localModId === editModTarget.localModId)
        : undefined) ??
      (targetNorm
        ? unifiedMods.find((m) => norm(m.name) === targetNorm) ??
          unifiedMods.find(
            (m) => norm(m.name).includes(targetNorm) || targetNorm.includes(norm(m.name))
          )
        : undefined);
    lastHandledEditTokenRef.current = editModTarget.token;
    if (match) {
      modSwitchEpochRef.current += 1;
      activeModKeyRef.current = match.key;
      loadedBufferKeyRef.current = "";
      prevLoadedKeyRef.current = "";
      setDraftDirty(false);
      setUploadDraftDirty(false);
      setNexusDetails(null);
      setCfDetails(null);
      setNexusBbcode("");
      setNexusSummary("");
      setCfHtml("");
      setSelectedKey(match.key);
      setWorkspaceTab("page");
      setManagementView("editor");
    } else {
      setManagementView("inventory");
      setInventorySection("mods");
      setModSearch(editModTarget.name);
      setPageNotice(
        `Opened My Mods filtered for "${editModTarget.name}" — click Link Existing or refresh to connect it.`
      );
    }
  }, [editModTarget, unifiedMods]);

  // Accept packaged archive handed over from Mod Author Home
  useEffect(() => {
    if (!initialPackaged) return;
    const { result, manifest } = initialPackaged;
    setArchivePath(result.outputZipPath);
    setLastPackagedManifest(manifest);
    if (manifest.mod.name) setDisplayName(manifest.mod.name);
    if (manifest.mod.version) {
      setVersion(manifest.mod.version);
      setGhTag(
        manifest.mod.version.startsWith("v")
          ? manifest.mod.version
          : `v${manifest.mod.version}`
      );
    }
    setWorkspaceTab("publish");
    setManagementView("editor");
    onConsumeInitialPackagedRef.current?.();
  }, [initialPackaged]);

  // Pull Nexus details + gallery for a mod (guarded by mod key + switch epoch so stale responses NEVER bleed across mods!)
  const pullNexusForMod = useCallback(
    async (mod: UnifiedModEntry, overwriteEditors = true, forceRefresh = false) => {
      if (!mod.nexusV3Id && !mod.nexusModId) return;
      const expectedKey = mod.key;
      const expectedEpoch = modSwitchEpochRef.current;
      setLoadingNexusDetails(true);
      setPageError(null);
      try {
        const details = await api.authorGetNexusModDetails(
          mod.nexusV3Id || null,
          mod.nexusModId || null,
          mod.nexusDomain,
          forceRefresh
        );
        if (
          activeModKeyRef.current !== expectedKey ||
          modSwitchEpochRef.current !== expectedEpoch
        ) {
          return;
        }
        setNexusDetails(details);
        const existingExtras = loadPageExtras(mod.key);
        const seededExtras: AuthorPageExtras =
          !existingExtras.categoryName && details.categoryName
            ? { ...existingExtras, categoryName: details.categoryName }
            : existingExtras;
        if (!existingExtras.categoryName && details.categoryName) {
          setPageExtras(seededExtras);
          savePageExtras(mod.key, seededExtras);
        }
        setLiveBaseline((prev) => ({
          nexusSummary: details.summary || "",
          nexusBbcode: details.description || "",
          cfHtml: prev?.cfHtml ?? "",
          extras: seededExtras,
        }));
        if (overwriteEditors) {
          if (details.name) {
            setNexusModName(details.name);
            setIncludeNameOnSave(false);
          }
          setNexusBbcode(details.description || "");
          if (details.summary) {
            setNexusSummary(details.summary);
            setIncludeSummaryOnSave(true);
          } else {
            setNexusSummary("");
            setIncludeSummaryOnSave(false);
          }
          if (details.version) setVersion(details.version);
          // Seed initial live baseline entry in change log if empty
          setChangeLog((prev) => {
            if (prev.length > 0) return prev;
            const entry: AuthorChangeEntry = {
              id: `live-${Date.now()}`,
              timestamp: Date.now(),
              label: "Pulled live from Nexus",
              source: "live",
              nexusDelta: 0,
              cfDelta: 0,
              snapshot: {
                nexusSummary: details.summary || "",
                nexusBbcode: details.description || "",
                cfHtml: "",
                extras: seededExtras,
              },
            };
            saveChangeLog(mod.key, [entry]);
            return [entry];
          });
        }
        setPageNotice(
          `Pulled Nexus "${details.name}" (${details.status === "not_published" ? "Unreleased Draft" : details.status}) · ${details.galleryImages.length} gallery image${details.galleryImages.length === 1 ? "" : "s"}.`
        );
      } catch (e) {
        if (
          activeModKeyRef.current === expectedKey &&
          modSwitchEpochRef.current === expectedEpoch
        ) {
          setPageError(`Nexus pull failed: ${String(e)}`);
        }
      } finally {
        if (
          activeModKeyRef.current === expectedKey &&
          modSwitchEpochRef.current === expectedEpoch
        ) {
          setLoadingNexusDetails(false);
        }
      }
    },
    []
  );

  // Pull CurseForge HTML + screenshots for a mod (guarded against stale cross-mod responses)
  const pullCurseForgeForMod = useCallback(
    async (projectIdOrUrl: string, overwriteEditor = true, expectedModKey?: string) => {
      if (!projectIdOrUrl.trim()) return;
      const expectedKey = expectedModKey ?? activeModKeyRef.current;
      const expectedEpoch = modSwitchEpochRef.current;
      setLoadingCfDetails(true);
      setPageError(null);
      try {
        const details = await api.authorGetCurseForgeModDetails(projectIdOrUrl);
        if (
          activeModKeyRef.current !== expectedKey ||
          modSwitchEpochRef.current !== expectedEpoch
        ) {
          return;
        }
        setCfDetails(details);
        setLiveBaseline((prev) => ({
          nexusSummary: prev?.nexusSummary ?? "",
          nexusBbcode: prev?.nexusBbcode ?? "",
          cfHtml: details.descriptionHtml || "",
          extras: prev?.extras ?? DEFAULT_PAGE_EXTRAS,
        }));
        if (overwriteEditor) {
          setCfHtml(details.descriptionHtml || "");
        }
        setPageNotice(
          `Pulled CurseForge "${details.name}" (#${details.projectId}) · ${details.screenshots.length} screenshot${details.screenshots.length === 1 ? "" : "s"}.`
        );
      } catch (e) {
        if (
          activeModKeyRef.current === expectedKey &&
          modSwitchEpochRef.current === expectedEpoch
        ) {
          setPageError(`CurseForge pull failed: ${String(e)}`);
        }
      } finally {
        if (
          activeModKeyRef.current === expectedKey &&
          modSwitchEpochRef.current === expectedEpoch
        ) {
          setLoadingCfDetails(false);
        }
      }
    },
    []
  );

  // Load Nexus file slots for Publish tab (guarded against stale cross-mod responses)
  const loadSlotsForMod = useCallback(async (mod: UnifiedModEntry) => {
    const expectedKey = mod.key;
    const expectedEpoch = modSwitchEpochRef.current;
    if (!mod.nexusV3Id && !mod.nexusModId) {
      setNexusSlots([]);
      setPubNexusSlotId("");
      return;
    }
    setLoadingSlots(true);
    try {
      const [, slots] = await api.authorListNexusModFiles(
        mod.nexusV3Id || null,
        mod.nexusModId || null
      );
      if (
        activeModKeyRef.current !== expectedKey ||
        modSwitchEpochRef.current !== expectedEpoch
      ) {
        return;
      }
      setNexusSlots(slots);
      const partitioned = partitionNexusSlots(slots);
      setPubNexusSlotId((prev) => {
        if (prev && slots.some((s) => s.id === prev)) return prev;
        return partitioned.active[0]?.id ?? "";
      });
    } catch {
      if (
        activeModKeyRef.current === expectedKey &&
        modSwitchEpochRef.current === expectedEpoch
      ) {
        setNexusSlots([]);
      }
    } finally {
      if (
        activeModKeyRef.current === expectedKey &&
        modSwitchEpochRef.current === expectedEpoch
      ) {
        setLoadingSlots(false);
      }
    }
  }, []);

  const loadChangelogsForMod = useCallback(async (mod: UnifiedModEntry) => {
    const expectedKey = mod.key;
    const expectedEpoch = modSwitchEpochRef.current;
    if (!mod.nexusV3Id && !mod.nexusModId) {
      setChangelogs([]);
      return;
    }
    setLoadingChangelogs(true);
    try {
      const list = await api.authorListNexusChangelogs(
        mod.nexusV3Id || null,
        mod.nexusModId || null
      );
      if (
        activeModKeyRef.current !== expectedKey ||
        modSwitchEpochRef.current !== expectedEpoch
      ) {
        return;
      }
      setChangelogs(list);
    } catch {
      if (
        activeModKeyRef.current === expectedKey &&
        modSwitchEpochRef.current === expectedEpoch
      ) {
        setChangelogs([]);
      }
    } finally {
      if (
        activeModKeyRef.current === expectedKey &&
        modSwitchEpochRef.current === expectedEpoch
      ) {
        setLoadingChangelogs(false);
      }
    }
  }, []);

  const loadBugsForMod = useCallback(
    async (mod: UnifiedModEntry, filter: "open" | "closed" | "all" = bugFilter) => {
      const expectedKey = mod.key;
      const expectedEpoch = modSwitchEpochRef.current;
      if (!mod.nexusV3Id && !mod.nexusModId) {
        setModBugs([]);
        setBugsError(null);
        return;
      }
      setLoadingBugs(true);
      setBugsError(null);
      try {
        const list = await api.authorListNexusModBugs(
          mod.nexusV3Id || "",
          filter === "all" ? null : filter,
          mod.nexusModId ?? null
        );
        if (
          activeModKeyRef.current !== expectedKey ||
          modSwitchEpochRef.current !== expectedEpoch
        ) {
          return;
        }
        setModBugs(list);
      } catch (e) {
        if (
          activeModKeyRef.current === expectedKey &&
          modSwitchEpochRef.current === expectedEpoch
        ) {
          setModBugs([]);
          setBugsError(String(e));
        }
      } finally {
        if (
          activeModKeyRef.current === expectedKey &&
          modSwitchEpochRef.current === expectedEpoch
        ) {
          setLoadingBugs(false);
        }
      }
    },
    [bugFilter]
  );

  const toggleBugReplies = async (bugId: string) => {
    if (expandedBugReplies[bugId] !== undefined) {
      setExpandedBugReplies((prev) => {
        const next = { ...prev };
        delete next[bugId];
        return next;
      });
      return;
    }
    setExpandedBugReplies((prev) => ({ ...prev, [bugId]: "loading" }));
    try {
      const replies = await api.authorGetNexusModBugReplies(bugId);
      setExpandedBugReplies((prev) => ({ ...prev, [bugId]: replies }));
    } catch (e) {
      setExpandedBugReplies((prev) => ({ ...prev, [bugId]: `Error: ${String(e)}` }));
    }
  };

  const handleAddChangelog = async () => {
    if (!activeMod || !newChangelogVer.trim() || !newChangelogText.trim()) return;
    setSavingChangelog(true);
    setPageError(null);
    setPageNotice(null);
    try {
      const res = await api.authorAddNexusChangelog(
        activeMod.nexusV3Id || null,
        activeMod.nexusModId || null,
        newChangelogVer.trim(),
        newChangelogText.trim()
      );
      setNewChangelogText("");
      setPageNotice(res.message);
      await loadChangelogsForMod(activeMod);
    } catch (e) {
      setPageError(String(e));
    } finally {
      setSavingChangelog(false);
    }
  };

  const handleReplyBug = async (bugId: string) => {
    if (!activeMod || !bugReplyText.trim()) return;
    setSavingBugId(bugId);
    setPageError(null);
    setPageNotice(null);
    try {
      const res = await api.authorReplyNexusModBug(bugId, bugReplyText.trim());
      setBugReplyText("");
      setReplyingBugId(null);
      setPageNotice(res.message);
      await loadBugsForMod(activeMod, bugFilter);
    } catch (e) {
      setPageError(String(e));
    } finally {
      setSavingBugId(null);
    }
  };

  const handleUpdateBugStatus = async (bugId: string, nextStatus: string) => {
    if (!activeMod) return;
    setSavingBugId(bugId);
    setPageError(null);
    setPageNotice(null);
    try {
      const fixedVer =
        nextStatus === "fixed"
          ? bugFixedVer.trim() || nexusDetails?.version || version || null
          : null;
      const res = await api.authorUpdateNexusModBug(bugId, nextStatus, fixedVer);
      setPageNotice(res.message);
      await loadBugsForMod(activeMod, bugFilter);
    } catch (e) {
      setPageError(String(e));
    } finally {
      setSavingBugId(null);
    }
  };

  // When selected mod changes, bind its platform links & auto-pull Nexus + CurseForge
  const prevLoadedKeyRef = useRef<string>("");
  useEffect(() => {
    if (!activeMod || prevLoadedKeyRef.current === activeMod.key) return;
    prevLoadedKeyRef.current = activeMod.key;

    setNexusDetails(null);
    setCfDetails(null);
    setLiveBaseline(null);
    setChangelogs([]);
    setModBugs([]);
    setBugsError(null);
    setExpandedBugReplies({});
    setReplyingBugId(null);
    setRevisionHistory(createRevisionState<AuthorSnapshotData>());
    setDraftDirty(false);
    setPageNotice(null);
    setPageError(null);
    setPublishResults([]);
    setPublishErrors([]);
    setExpandedQueueChangelogIds({});
    setAtomicPhase(null);
    setHideGate(null);

    const loadedExtras = loadPageExtras(activeMod.key);
    setPageExtras(loadedExtras);
    setChangeLog(loadChangeLog(activeMod.key));

    const savedDraft = readLocalDraft(activeMod.key);
    if (savedDraft) {
      const draftName = savedDraft.nexusModName ?? activeMod.name;
      setNexusModName(draftName);
      setIncludeNameOnSave(
        Boolean(savedDraft.nexusModName && savedDraft.nexusModName.trim() !== activeMod.name.trim())
      );
      setNexusSummary(savedDraft.nexusSummary);
      setNexusBbcode(savedDraft.nexusBbcode);
      setCfHtml(savedDraft.cfHtml);
      setIncludeSummaryOnSave(Boolean(savedDraft.nexusSummary.trim()));
      setHasLocalDraft(true);
    } else {
      setNexusModName(activeMod.name);
      setIncludeNameOnSave(false);
      setNexusBbcode("");
      setNexusSummary("");
      setCfHtml("");
      setHasLocalDraft(false);
    }

    const rawUploadDraft = readStagedUploadDraft(activeMod.key);
    const cleanedDraftQueue = rawUploadDraft
      ? rawUploadDraft.fileQueue.filter((q) => q.status !== "done")
      : [];
    const savedUploadDraft =
      rawUploadDraft &&
      (cleanedDraftQueue.length > 0 ||
        rawUploadDraft.changelog.trim().length > 0 ||
        rawUploadDraft.archivePath.trim().length > 0)
        ? { ...rawUploadDraft, fileQueue: cleanedDraftQueue }
        : null;
    if (rawUploadDraft && !savedUploadDraft) {
      // Stale completed upload draft (all files already Published) — auto-clean it!
      clearStagedUploadDraft(activeMod.key);
    }
    if (activeUploadQueueRef.current && activeUploadQueueRef.current.modKey === activeMod.key) {
      setFileQueue(activeUploadQueueRef.current.items);
      setUploadDraftSavedAt(savedUploadDraft ? savedUploadDraft.savedAt : null);
      setUploadDraftDirty(false);
    } else if (savedUploadDraft) {
      setFileQueue(savedUploadDraft.fileQueue);
      setChangelog(savedUploadDraft.changelog);
      setChangelogVersion(savedUploadDraft.changelogVersion);
      setPostChangelogToNexus(savedUploadDraft.postChangelogToNexus);
      setAtomicStagePublish(savedUploadDraft.atomicStagePublish !== false);
      setHideDuringUpload(Boolean(savedUploadDraft.hideDuringUpload));
      setArchivePath(savedUploadDraft.archivePath);
      setDisplayName(savedUploadDraft.displayName || activeMod.name);
      setVersion(savedUploadDraft.version || "1.0.0");
      setPubNexusSlotId(savedUploadDraft.pubNexusSlotId);
      setPubNexusCategory(savedUploadDraft.pubNexusCategory);
      setPubNexusFileDesc(savedUploadDraft.pubNexusFileDesc);
      setPubNexusArchivePrev(savedUploadDraft.pubNexusArchivePrev);
      setPubNexusUpdateVer(savedUploadDraft.pubNexusUpdateVer);
      setPubNexusPrimaryMm(savedUploadDraft.pubNexusPrimaryMm);
      setPubNexusAllowMm(savedUploadDraft.pubNexusAllowMm);
      setPubNexusReqPopup(savedUploadDraft.pubNexusReqPopup);
      setCfReleaseType(savedUploadDraft.cfReleaseType);
      setCfChangelogType(savedUploadDraft.cfChangelogType);
      setCfManualHold(savedUploadDraft.cfManualHold);
      setGhTag(savedUploadDraft.ghTag || "v1.0.0");
      setGhReleaseTitle(savedUploadDraft.ghReleaseTitle);
      setGhDraft(savedUploadDraft.ghDraft);
      setGhPrerelease(savedUploadDraft.ghPrerelease);
      setGhUploadSha(savedUploadDraft.ghUploadSha);
      setUploadDraftSavedAt(savedUploadDraft.savedAt);
      setUploadDraftDirty(false);
    } else {
      setFileQueue([]);
      setChangelog("");
      setChangelogVersion("");
      setPostChangelogToNexus(true);
      setAtomicStagePublish(true);
      setHideDuringUpload(false);
      setArchivePath("");
      setDisplayName(activeMod.name);
      setPubNexusSlotId("");
      setPubNexusCategory("main");
      setPubNexusFileDesc("");
      setUploadDraftSavedAt(null);
      setUploadDraftDirty(false);
    }

    if (savedDraft && savedUploadDraft) {
      setPageNotice("Restored your saved page draft and staged upload draft for this mod.");
    } else if (savedDraft) {
      setPageNotice("Restored your uncommitted local page draft for this mod.");
    } else if (savedUploadDraft) {
      const pending = savedUploadDraft.fileQueue.filter((q) => q.status !== "done").length;
      setPageNotice(
        pending > 0
          ? `Restored staged upload draft (${pending} queued file${pending === 1 ? "" : "s"}${savedUploadDraft.changelog.trim() ? " + changelog" : ""}).`
          : "Restored your staged upload draft for this mod."
      );
    }
    setLinkNexusInput(activeMod.nexusModId ? String(activeMod.nexusModId) : "");
    setLinkCfInput(
      activeMod.curseforgeProjectId ? String(activeMod.curseforgeProjectId) : ""
    );
    setLinkGithubInput(activeMod.githubRepo || "");
    setLinkLocalModId(activeMod.localModId || "");
    setCfSearchQuery(activeMod.name);
    setCfSearchResults([]);

    setEnableNexus(Boolean(activeMod.nexusV3Id || activeMod.nexusModId));
    setEnableCurseForge(Boolean(activeMod.curseforgeProjectId));
    setEnableGitHub(Boolean(activeMod.githubRepo));
    loadedTabsRef.current = { key: activeMod.key, slots: false, changelogs: false, bugs: false };
    loadedBufferKeyRef.current = activeMod.key;

    // Load ONLY the core mod details on selection (uses 5-min TTL cache; secondary tabs load lazily on click to avoid Nexus 429s!)
    const mediaKey = activeMod.key;
    const mediaEpoch = modSwitchEpochRef.current;
    api
      .authorListStagedMedia(mediaKey)
      .then((list) => {
        if (
          activeModKeyRef.current === mediaKey &&
          modSwitchEpochRef.current === mediaEpoch
        ) {
          setStagedMedia(list);
        }
      })
      .catch(() => {
        if (
          activeModKeyRef.current === mediaKey &&
          modSwitchEpochRef.current === mediaEpoch
        ) {
          setStagedMedia([]);
        }
      });
    if (status?.nexusConfigured && (activeMod.nexusV3Id || activeMod.nexusModId)) {
      void pullNexusForMod(activeMod, !savedDraft, false);
    }
    if (status?.curseforgeCoreConfigured && activeMod.curseforgeProjectId) {
      void pullCurseForgeForMod(
        String(activeMod.curseforgeProjectId),
        !savedDraft,
        activeMod.key
      );
    }
  }, [
    activeMod,
    status?.nexusConfigured,
    status?.curseforgeCoreConfigured,
    pullNexusForMod,
    pullCurseForgeForMod,
  ]);

  // Accept native OS drag-and-drop of PNG / JPG / WEBP / animated GIF files anywhere in Mod Management
  useEffect(() => {
    function onMediaDrop(e: Event) {
      const paths = (e as CustomEvent<string[]>).detail;
      if (!activeMod || !Array.isArray(paths) || paths.length === 0) return;
      void api
        .authorAddStagedMedia(activeMod.key, paths)
        .then((updated) => {
          setStagedMedia(updated);
          setInlineMediaTab("local");
          setPageError(null);
          setPageNotice(
            `Added ${paths.length} dropped image/GIF file${paths.length === 1 ? "" : "s"} to ${activeMod.name}'s media studio.`
          );
        })
        .catch((err) => setPageError(String(err)));
    }
    window.addEventListener("sync-author-media-drop", onMediaDrop);
    return () => window.removeEventListener("sync-author-media-drop", onMediaDrop);
  }, [activeMod]);

  const queueArchivesForUpload = useCallback(
    (paths: string[], forcedSlot?: AuthorNexusFileSlot) => {
      if (!activeMod || paths.length === 0) return;
      const fallbackVer = nexusDetails?.version || version || "1.0.0";
      const hasNexus = Boolean(activeMod.nexusV3Id || activeMod.nexusModId);
      const hasCf = Boolean(activeMod.curseforgeProjectId);
      const nextItems: QueuedFileUpload[] = paths.map((p) => {
        const rawFilename = fileBasename(p);
        const { displayName: inferredName, version: inferredVer } =
          inferArchiveDisplayAndVersion(p, fallbackVer);
        const {
          slot: matchedSlot,
          category: matchedCategory,
          isPrimary: matchedPrimary,
        } = matchArchiveToActiveSlot(inferredName, nexusSlots, forcedSlot, rawFilename);
        return {
          id: `qf-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
          archivePath: p,
          displayName: forcedSlot
            ? forcedSlot.name
            : matchedSlot
              ? matchedSlot.name
              : inferredName,
          version: inferredVer,
          nexusSlotId: matchedSlot?.id ?? "",
          nexusCategory: matchedCategory,
          fileDescription: "",
          customChangelog: "",
          isPrimary: matchedPrimary,
          toNexus: hasNexus,
          toCurseForge: hasCf,
          cfReleaseType: "release",
          status: "queued",
        };
      });
      setFileQueue((prev) => [...prev, ...nextItems]);
      // Stat local archive sizes asynchronously so each row displays exact MB/GB & feeds smart parallel queue
      void api
        .authorStatArchiveSizes(paths)
        .then((sizes) => {
          const sizeById = new Map<string, number | null>();
          nextItems.forEach((it, idx) => sizeById.set(it.id, sizes[idx] ?? null));
          setFileQueue((prev) =>
            prev.map((q) =>
              sizeById.has(q.id) ? { ...q, fileSizeBytes: sizeById.get(q.id) ?? null } : q
            )
          );
        })
        .catch(() => {});
      if (!changelogVersion.trim() && nextItems[0]?.version) {
        setChangelogVersion(nextItems[0].version);
      }
      setUploadDraftDirty(true);
      setWorkspaceTab("publish");
      setPageError(null);
      setPageNotice(
        `Staged ${nextItems.length} file${nextItems.length === 1 ? "" : "s"} in the per-file upload queue (matched against active slots only).`
      );
    },
    [activeMod, nexusDetails?.version, version, nexusSlots, changelogVersion]
  );

  // Accept native OS drag-and-drop of .zip/.7z/.rar archives into Mod Management -> Per-File Queue
  useEffect(() => {
    function onArchiveDrop(e: Event) {
      const paths = (e as CustomEvent<string[]>).detail;
      if (!activeMod || !Array.isArray(paths) || paths.length === 0) return;
      queueArchivesForUpload(paths);
    }
    window.addEventListener("sync-author-archive-drop", onArchiveDrop);
    return () => window.removeEventListener("sync-author-archive-drop", onArchiveDrop);
  }, [activeMod, queueArchivesForUpload]);

  const openNexusVisibilityPage = useCallback(
    (mod: UnifiedModEntry) => {
      const domain = mod.nexusDomain || "runescapedragonwilds";
      const url =
        mod.nexusMod?.pageUrl ||
        (mod.nexusModId ? `https://www.nexusmods.com/${domain}/mods/${mod.nexusModId}` : null);
      if (url) openLink(url);
    },
    []
  );

  const handleUploadFileQueue = async (
    onlyId?: string,
    options?: { skipHideGate?: boolean }
  ) => {
    if (!activeMod || queueRunning) return;
    const targets = fileQueue.filter(
      (q) =>
        (!onlyId || q.id === onlyId) &&
        q.status !== "done" &&
        (q.toNexus || q.toCurseForge)
    );
    if (targets.length === 0) return;

    const hasNexusTarget =
      targets.some((t) => t.toNexus) && Boolean(activeMod.nexusV3Id || activeMod.nexusModId);

    // Step 1: Pre-upload Hide Mod Gate (when enabled, verify mod is hidden on Nexus before File #1 uploads)
    if (hideDuringUpload && hasNexusTarget && !options?.skipHideGate) {
      try {
        setHideGate({
          phase: "awaiting_hide",
          modKey: activeMod.key,
          onlyId,
          checking: true,
          lastStatus: nexusDetails?.status || activeMod.status,
        });
        const fresh = await api.authorGetNexusModDetails(
          activeMod.nexusV3Id || null,
          activeMod.nexusModId || null,
          activeMod.nexusDomain || null,
          true
        );
        setNexusDetails(fresh);
        const liveStatus = (fresh.status || "").toLowerCase();
        if (liveStatus === "published") {
          setHideGate({
            phase: "awaiting_hide",
            modKey: activeMod.key,
            onlyId,
            checking: false,
            lastStatus: liveStatus,
          });
          openNexusVisibilityPage(activeMod);
          return;
        }
        // Already hidden or unreleased draft — proceed immediately
        setHideGate(null);
      } catch {
        setHideGate({
          phase: "awaiting_hide",
          modKey: activeMod.key,
          onlyId,
          checking: false,
          lastStatus: nexusDetails?.status || activeMod.status || "published",
        });
        openNexusVisibilityPage(activeMod);
        return;
      }
    } else if (hideGate?.phase === "awaiting_hide") {
      setHideGate(null);
    }

    const uploadMod = activeMod;
    const uploadModKey = uploadMod.key;
    let latestQueue: QueuedFileUpload[] = fileQueue.map((q) => ({ ...q }));
    activeUploadQueueRef.current = { modKey: uploadModKey, items: latestQueue };

    const patchUploadItem = (
      id: string,
      updater: (q: QueuedFileUpload) => QueuedFileUpload
    ) => {
      latestQueue = latestQueue.map((q) => (q.id === id ? updater(q) : q));
      if (activeUploadQueueRef.current?.modKey === uploadModKey) {
        activeUploadQueueRef.current = { modKey: uploadModKey, items: latestQueue };
      }
      if (activeModKeyRef.current === uploadModKey) {
        setFileQueue((prev) => prev.map((q) => (q.id === id ? updater(q) : q)));
      }
    };

    setQueueRunning(true);
    setUploadingMod({ key: uploadMod.key, name: uploadMod.name });
    setPublishProgress(null);
    setPerFileProgress({});
    setAtomicPhase(null);

    // Ensure every queued file has its local byte size populated for Smart Parallel Queue scheduling
    const missingSizeTargets = targets.filter(
      (t) => !(t.fileSizeBytes && t.fileSizeBytes > 0)
    );
    const resolvedSizeMap = new Map<string, number>();
    for (const t of targets) {
      if (t.fileSizeBytes && t.fileSizeBytes > 0) {
        resolvedSizeMap.set(t.id, t.fileSizeBytes);
      }
    }
    if (missingSizeTargets.length > 0) {
      try {
        const sizes = await api.authorStatArchiveSizes(
          missingSizeTargets.map((t) => t.archivePath)
        );
        missingSizeTargets.forEach((t, idx) => {
          const sz = sizes[idx];
          if (sz && sz > 0) resolvedSizeMap.set(t.id, sz);
        });
        latestQueue = latestQueue.map((q) =>
          resolvedSizeMap.has(q.id)
            ? { ...q, fileSizeBytes: resolvedSizeMap.get(q.id) ?? q.fileSizeBytes ?? null }
            : q
        );
        if (activeModKeyRef.current === uploadModKey) {
          setFileQueue((prev) =>
            prev.map((q) =>
              resolvedSizeMap.has(q.id)
                ? { ...q, fileSizeBytes: resolvedSizeMap.get(q.id) ?? q.fileSizeBytes ?? null }
                : q
            )
          );
        }
      } catch {
        // fallback: treat unknown size as small
      }
    }

    // Ensure CurseForge game version IDs are loaded if any queued item targets CurseForge
    let cfVerIds = cfSelectedVersions;
    if (targets.some((t) => t.toCurseForge) && cfVerIds.length === 0) {
      try {
        const list = await api.authorCurseForgeGameVersions();
        setCfVersions(list);
        if (list[0]) {
          cfVerIds = [list[0].id];
          setCfSelectedVersions(cfVerIds);
        }
      } catch {
        // handled per-item below
      }
    }

    // Two-phase Atomic Staged Publishing for multi-file Nexus queues:
    // Phase 1 uploads & finalises Nexus archives privately to Nexus staging storage in PARALLEL
    // (up to 3 small files at once, or 1 large >= 50 MB file + 2 small files simultaneously!)
    // without touching the live mod page. Once ALL files are staged, Phase 2 publishes them live together.
    const useAtomic = shouldUseAtomicStagePublish(targets, atomicStagePublish) && hasNexusTarget;
    const stagedUploadIds = new Map<string, string>();
    for (const item of targets) {
      if (item.toNexus && item.stagedUploadId && item.stagedUploadId.trim().length > 0) {
        stagedUploadIds.set(item.id, item.stagedUploadId.trim());
      }
    }

    if (useAtomic) {
      const nexusTargets = targets.filter((t) => t.toNexus);
      let stagingFailed = 0;

      const toStageNow: QueuedFileUpload[] = [];
      for (const item of nexusTargets) {
        if (stagedUploadIds.has(item.id)) {
          patchUploadItem(item.id, (q) => ({
            ...q,
            status: "staged",
            message: "Already staged privately on Nexus · waiting for remaining files…",
          }));
        } else {
          toStageNow.push(item);
        }
      }

      if (toStageNow.length > 0) {
        setAtomicPhase({
          phase: "staging",
          completed: stagedUploadIds.size,
          total: nexusTargets.length,
          currentName:
            toStageNow.length > 1
              ? `${toStageNow.length} archives (parallel)`
              : toStageNow[0].displayName.trim() || fileBasename(toStageNow[0].archivePath),
        });

        await runSmartConcurrentQueue({
          items: toStageNow,
          getSizeBytes: (item) => resolvedSizeMap.get(item.id) ?? item.fileSizeBytes ?? 0,
          maxConcurrent: 3,
          maxLargeConcurrent: 1,
          largeThresholdBytes: LARGE_UPLOAD_THRESHOLD_BYTES,
          worker: async (item) => {
            const label = item.displayName.trim() || fileBasename(item.archivePath);
            patchUploadItem(item.id, (q) => ({
              ...q,
              status: "staging",
              message: "Uploading privately to Nexus staging (live page untouched)…",
            }));
            try {
              const staged = await api.authorStageNexusUpload(item.archivePath);
              stagedUploadIds.set(item.id, staged.uploadId);
              setAtomicPhase({
                phase: "staging",
                completed: stagedUploadIds.size,
                total: nexusTargets.length,
                currentName: label,
              });
              patchUploadItem(item.id, (q) => ({
                ...q,
                status: "staged",
                stagedUploadId: staged.uploadId,
                message: "Staged privately on Nexus · waiting for remaining files…",
              }));
              if (activeModKeyRef.current === uploadModKey) setUploadDraftDirty(true);
            } catch (e) {
              stagingFailed += 1;
              patchUploadItem(item.id, (q) => ({
                ...q,
                status: "error",
                stagedUploadId: null,
                message: `Staging failed (live page untouched): ${String(e)}`,
              }));
            }
          },
        });
      }

      if (stagingFailed > 0) {
        activeUploadQueueRef.current = null;
        setQueueRunning(false);
        setUploadingMod(null);
        if (activeModKeyRef.current === uploadModKey) {
          setUploadDraftDirty(true);
        } else {
          const existingDraft = readStagedUploadDraft(uploadModKey);
          if (existingDraft) {
            writeStagedUploadDraft(uploadModKey, {
              ...existingDraft,
              savedAt: Date.now(),
              fileQueue: latestQueue.filter((q) => q.status !== "done"),
            });
          }
        }
        setAtomicPhase({
          phase: "aborted",
          completed: stagedUploadIds.size,
          total: nexusTargets.length,
          failedCount: stagingFailed,
        });
        if (hideDuringUpload) {
          setHideGate({
            phase: "kept_hidden_on_error",
            modKey: uploadModKey,
            checking: false,
            lastStatus: "hidden",
          });
        }
        return;
      }

      setAtomicPhase({
        phase: "publishing",
        completed: 0,
        total: targets.length,
      });
    }

    let anyNexus = false;
    let anyChangelogPosted = false;
    let anyNexusFailed = false;
    let publishedSoFar = 0;
    const succeededIds = new Set<string>();
    const changelogPlan = planQueueChangelogDispatch(
      targets,
      changelog,
      changelogVersion.trim() || version || nexusDetails?.version || "1.0.0",
      postChangelogToNexus,
      prefixChangelogWithFile
    );

    const publishSingleItem = async (item: QueuedFileUpload) => {
      const label = item.displayName.trim() || fileBasename(item.archivePath);
      if (useAtomic) {
        setAtomicPhase({
          phase: "publishing",
          completed: publishedSoFar,
          total: targets.length,
          currentName: label,
        });
      }
      patchUploadItem(item.id, (q) => ({
        ...q,
        status: "uploading",
        message: useAtomic ? "Publishing staged archive live…" : "Uploading…",
      }));
      const itemPlan = changelogPlan.get(item.id);
      const msgs: string[] = [];
      const errs: string[] = [];
      if (item.toNexus) {
        try {
          const res = await api.authorPublishNexus({
            v3ModId: activeMod.nexusV3Id || null,
            gameScopedModId: activeMod.nexusModId || null,
            fileId: item.nexusSlotId.trim() || null,
            archivePath: item.archivePath,
            displayName: label,
            version: item.version.trim() || version || "1.0.0",
            category: item.nexusCategory,
            description: item.fileDescription.trim() || null,
            changelog: itemPlan?.nexusChangelog ?? null,
            archiveExistingVersion: pubNexusArchivePrev,
            updateModVersion: item.nexusCategory === "main" && pubNexusUpdateVer,
            primaryModManagerDownload:
              item.nexusCategory === "main" &&
              (item.isPrimary !== undefined ? item.isPrimary : pubNexusPrimaryMm),
            allowModManagerDownload: pubNexusAllowMm,
            showRequirementsPopUp: pubNexusReqPopup,
            stagedUploadId: stagedUploadIds.get(item.id) ?? null,
          });
          msgs.push(`Nexus: ${res.message}`);
          anyNexus = true;
          if (itemPlan?.nexusChangelog) anyChangelogPosted = true;
        } catch (e) {
          anyNexusFailed = true;
          errs.push(`Nexus: ${String(e)}`);
        }
      }
      if (item.toCurseForge) {
        try {
          const pid =
            activeMod.curseforgeProjectId || Number(linkCfInput.trim()) || 0;
          const res = await api.authorPublishCurseForge({
            projectId: pid,
            archivePath: item.archivePath,
            displayName: label,
            changelog: itemPlan?.curseforgeChangelog ?? changelog.trim(),
            changelogType: cfChangelogType,
            releaseType: item.cfReleaseType,
            gameVersions: cfVerIds,
            isMarkedForManualRelease: cfManualHold,
          });
          msgs.push(`CurseForge: ${res.message}`);
        } catch (e) {
          errs.push(`CurseForge: ${String(e)}`);
        }
      }
      if (errs.length === 0) {
        succeededIds.add(item.id);
        publishedSoFar += 1;
      }
      patchUploadItem(item.id, (q) => ({
        ...q,
        status: errs.length > 0 ? "error" : "done",
        stagedUploadId:
          errs.length === 0
            ? null
            : q.stagedUploadId ?? stagedUploadIds.get(item.id) ?? null,
        message: [...msgs, ...errs].join(" · "),
      }));
    };

    if (useAtomic) {
      for (const item of targets) {
        await publishSingleItem(item);
      }
    } else {
      await runSmartConcurrentQueue({
        items: targets,
        getSizeBytes: (item) => resolvedSizeMap.get(item.id) ?? item.fileSizeBytes ?? 0,
        maxConcurrent: 3,
        maxLargeConcurrent: 1,
        largeThresholdBytes: LARGE_UPLOAD_THRESHOLD_BYTES,
        worker: publishSingleItem,
      });
    }

    activeUploadQueueRef.current = null;
    setQueueRunning(false);
    setUploadingMod(null);
    setPublishProgress(null);
    setAtomicPhase(null);

    const remainingIncomplete = latestQueue.filter((q) => q.status !== "done");
    if (remainingIncomplete.length === 0) {
      // Full mod update completed cleanly — clear finished queue & delete saved upload draft
      clearStagedUploadDraft(uploadModKey);
      if (activeModKeyRef.current === uploadModKey) {
        setFileQueue([]);
        setChangelog("");
        setChangelogVersion("");
        setUploadDraftSavedAt(null);
        setUploadDraftDirty(false);
      }
      setPageNotice(
        `Published all ${succeededIds.size} file${succeededIds.size === 1 ? "" : "s"} for “${uploadMod.name}” ✓ — release queue cleared.`
      );
    } else {
      // Partial finish (some failed or pending) — drop already-published items, keep remaining for retry
      if (activeModKeyRef.current === uploadModKey) {
        setFileQueue(remainingIncomplete);
        setUploadDraftDirty(true);
      } else {
        const existingDraft = readStagedUploadDraft(uploadModKey);
        if (existingDraft) {
          writeStagedUploadDraft(uploadModKey, {
            ...existingDraft,
            savedAt: Date.now(),
            fileQueue: remainingIncomplete,
          });
        }
      }
    }

    if (anyNexus) {
      if (activeModKeyRef.current === uploadModKey) {
        void loadSlotsForMod(uploadMod);
        if (anyChangelogPosted) {
          void loadChangelogsForMod(uploadMod);
        }
      }
      void refreshAll(onlyDragonwilds);
    }

    // Step 2: Post-upload Unhide Gate after the LAST Nexus file in the queue finishes
    if (hideDuringUpload && hasNexusTarget) {
      const remainingNexusAfter = latestQueue.filter(
        (q) => q.toNexus && q.status !== "done" && !succeededIds.has(q.id)
      ).length;
      if (anyNexusFailed) {
        setHideGate({
          phase: "kept_hidden_on_error",
          modKey: uploadModKey,
          checking: false,
          lastStatus: "hidden",
        });
      } else if (remainingNexusAfter === 0) {
        let liveStatus = (nexusDetails?.status || uploadMod.status || "").toLowerCase();
        try {
          const freshAfter = await api.authorGetNexusModDetails(
            uploadMod.nexusV3Id || null,
            uploadMod.nexusModId || null,
            uploadMod.nexusDomain || null,
            true
          );
          if (activeModKeyRef.current === uploadModKey) setNexusDetails(freshAfter);
          liveStatus = (freshAfter.status || "").toLowerCase();
        } catch {
          // fall back to last known status
        }
        if (liveStatus === "hidden") {
          setHideGate({
            phase: "ready_to_unhide",
            modKey: uploadModKey,
            checking: false,
            lastStatus: "hidden",
          });
          openNexusVisibilityPage(uploadMod);
        }
      }
    }
  };

  const handleUploadQueueRef = useRef(handleUploadFileQueue);
  handleUploadQueueRef.current = handleUploadFileQueue;

  const checkHideGateStatusNow = useCallback(async () => {
    if (!activeMod || !hideGate || hideGate.modKey !== activeMod.key || hideGate.checking) return;
    setHideGate((prev) => (prev ? { ...prev, checking: true } : null));
    try {
      const fresh = await api.authorGetNexusModDetails(
        activeMod.nexusV3Id || null,
        activeMod.nexusModId || null,
        activeMod.nexusDomain || null,
        true
      );
      setNexusDetails(fresh);
      const st = (fresh.status || "").toLowerCase();
      if (hideGate.phase === "awaiting_hide" && (st === "hidden" || st === "not_published")) {
        const resumeOnlyId = hideGate.onlyId;
        setHideGate(null);
        setPageNotice(`Verified "${activeMod.name}" is hidden on Nexus — starting upload queue…`);
        void handleUploadQueueRef.current(resumeOnlyId, { skipHideGate: true });
        return;
      }
      if (hideGate.phase === "ready_to_unhide" && st === "published") {
        setHideGate(null);
        setPageNotice(`Verified "${activeMod.name}" is live & public on Nexus Mods ✓`);
        void refreshAll(onlyDragonwilds);
        return;
      }
      setHideGate((prev) => (prev ? { ...prev, checking: false, lastStatus: st } : null));
    } catch {
      setHideGate((prev) => (prev ? { ...prev, checking: false } : null));
    }
  }, [activeMod, hideGate, onlyDragonwilds, refreshAll]);

  useEffect(() => {
    if (
      !hideGate ||
      (hideGate.phase !== "awaiting_hide" && hideGate.phase !== "ready_to_unhide")
    ) {
      return;
    }
    const id = window.setInterval(() => {
      if (!document.hidden) {
        void checkHideGateStatusNow();
      }
    }, 4500);
    return () => window.clearInterval(id);
  }, [hideGate?.phase, hideGate?.modKey, checkHideGateStatusNow]);

  // Lazy-load secondary Nexus v3 endpoints ONLY when the author opens that tab
  const loadedTabsRef = useRef<{ key: string; slots: boolean; changelogs: boolean; bugs: boolean }>({
    key: "",
    slots: false,
    changelogs: false,
    bugs: false,
  });
  useEffect(() => {
    if (!activeMod || !status?.nexusConfigured) return;
    if (!activeMod.nexusV3Id && !activeMod.nexusModId) return;
    if (loadedTabsRef.current.key !== activeMod.key) {
      loadedTabsRef.current = { key: activeMod.key, slots: false, changelogs: false, bugs: false };
    }
    if (workspaceTab === "publish" && !loadedTabsRef.current.slots) {
      loadedTabsRef.current.slots = true;
      void loadSlotsForMod(activeMod);
    } else if (workspaceTab === "changelogs" && !loadedTabsRef.current.changelogs) {
      loadedTabsRef.current.changelogs = true;
      void loadChangelogsForMod(activeMod);
    } else if (workspaceTab === "bugs" && activeMod.nexusV3Id && !loadedTabsRef.current.bugs) {
      loadedTabsRef.current.bugs = true;
      void loadBugsForMod(activeMod, bugFilter);
    }
  }, [
    workspaceTab,
    activeMod,
    status?.nexusConfigured,
    bugFilter,
    loadSlotsForMod,
    loadChangelogsForMod,
    loadBugsForMod,
  ]);

  // Combined gallery images from Nexus + CurseForge
  const nexusGallery: AuthorNexusGalleryImage[] = useMemo(() => {
    if (!nexusDetails) return [];
    const seen = new Set<string>();
    const list: AuthorNexusGalleryImage[] = [];
    for (const img of nexusDetails.galleryImages) {
      if (!seen.has(img.url)) {
        seen.add(img.url);
        list.push(img);
      }
    }
    if (nexusDetails.primaryImage && !seen.has(nexusDetails.primaryImage.url)) {
      list.unshift({
        ...nexusDetails.primaryImage,
        title: nexusDetails.primaryImage.title || "Primary Cover Image",
      });
    }
    return list;
  }, [nexusDetails]);

  const cfGallery: AuthorNexusGalleryImage[] = useMemo(
    () => cfDetails?.screenshots ?? [],
    [cfDetails]
  );

  const parity = useMemo(
    () =>
      computePlatformParity({
        hasNexus: Boolean(activeMod?.nexusV3Id || activeMod?.nexusModId),
        hasCurseForge: Boolean(activeMod?.curseforgeProjectId),
        nexusSummary,
        nexusBbcode,
        cfHtml,
        nexusImagesCount: nexusGallery.length,
        cfImagesCount: cfGallery.length,
      }),
    [activeMod, nexusSummary, nexusBbcode, cfHtml, nexusGallery.length, cfGallery.length]
  );

  const handleDownloadGallery = async (
    images: AuthorNexusGalleryImage[],
    sourceLabel: string
  ) => {
    if (images.length === 0) return;
    const dest = await openDialog({
      directory: true,
      multiple: false,
      title: `Choose folder to save ${images.length} ${sourceLabel} gallery image(s)`,
    });
    if (typeof dest !== "string" || !dest) return;
    setDownloadingGallery(true);
    setPageError(null);
    setPageNotice(null);
    try {
      const saved = await api.authorDownloadGalleryImages(images, dest);
      setPageNotice(
        `Saved ${saved.length} ${sourceLabel} gallery image${saved.length === 1 ? "" : "s"} to ${dest}. Drag & drop them into CurseForge Images!`
      );
      if (saved[0]) {
        await revealItemInDir(saved[0]).catch(() => {});
      }
    } catch (e) {
      setPageError(String(e));
    } finally {
      setDownloadingGallery(false);
    }
  };

  const pushTypingSnapshot = useCallback(
    (label: string) => {
      const snap: AuthorSnapshotData = {
        nexusSummary,
        nexusBbcode,
        cfHtml,
        extras: pageExtras,
      };
      setRevisionHistory((prev) =>
        pushRevision(prev, snap, label, { coalesce: true, maxEntries: 80 })
      );
    },
    [nexusSummary, nexusBbcode, cfHtml, pageExtras]
  );

  const pushUndoSnapshot = useCallback(
    (label: string, source: AuthorChangeEntry["source"] = "action") => {
      const snap: AuthorSnapshotData = {
        nexusSummary,
        nexusBbcode,
        cfHtml,
        extras: pageExtras,
      };
      setRevisionHistory((prev) =>
        pushRevision(prev, snap, label, { coalesce: false, maxEntries: 80 })
      );
      if (activeMod) {
        setChangeLog((prev) => {
          const prevSnap = prev[0]?.snapshot;
          const nextEntry: AuthorChangeEntry = {
            id: `chg-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
            timestamp: Date.now(),
            label,
            source,
            nexusDelta: nexusBbcode.length - (prevSnap?.nexusBbcode.length ?? nexusBbcode.length),
            cfDelta: cfHtml.length - (prevSnap?.cfHtml.length ?? cfHtml.length),
            snapshot: snap,
          };
          const updated = [nextEntry, ...prev].slice(0, 40);
          saveChangeLog(activeMod.key, updated);
          return updated;
        });
      }
    },
    [activeMod, nexusSummary, nexusBbcode, cfHtml, pageExtras]
  );

  const recordSnapshotAfterChange = useCallback(
    (
      label: string,
      source: AuthorChangeEntry["source"],
      nextSnap: AuthorSnapshotData
    ) => {
      if (!activeMod) return;
      setChangeLog((prev) => {
        const prevSnap = prev[0]?.snapshot;
        const nextEntry: AuthorChangeEntry = {
          id: `chg-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          timestamp: Date.now(),
          label,
          source,
          nexusDelta:
            nextSnap.nexusBbcode.length - (prevSnap?.nexusBbcode.length ?? nextSnap.nexusBbcode.length),
          cfDelta:
            nextSnap.cfHtml.length - (prevSnap?.cfHtml.length ?? nextSnap.cfHtml.length),
          snapshot: nextSnap,
        };
        const updated = [nextEntry, ...prev].slice(0, 40);
        saveChangeLog(activeMod.key, updated);
        return updated;
      });
    },
    [activeMod]
  );

  const INVENTORY_PAGE_SIZE = 12;
  const totalInventoryPages = Math.max(1, Math.ceil(filteredMods.length / INVENTORY_PAGE_SIZE));
  const safeInventoryPage = Math.min(inventoryPage, totalInventoryPages);
  const pagedMods = useMemo(() => {
    const start = (safeInventoryPage - 1) * INVENTORY_PAGE_SIZE;
    return filteredMods.slice(start, start + INVENTORY_PAGE_SIZE);
  }, [filteredMods, safeInventoryPage]);

  useEffect(() => {
    setInventoryPage(1);
  }, [modSearch, railFilter, statusFilter, categoryFilter, modSort, onlyDragonwilds]);

  const inventoryPageNumbers = useMemo(() => {
    const pages: Array<number | "ellipsis"> = [];
    if (totalInventoryPages <= 7) {
      for (let i = 1; i <= totalInventoryPages; i += 1) pages.push(i);
      return pages;
    }
    pages.push(1);
    if (safeInventoryPage > 3) pages.push("ellipsis");
    const start = Math.max(2, safeInventoryPage - 1);
    const end = Math.min(totalInventoryPages - 1, safeInventoryPage + 1);
    for (let i = start; i <= end; i += 1) pages.push(i);
    if (safeInventoryPage < totalInventoryPages - 2) pages.push("ellipsis");
    pages.push(totalInventoryPages);
    return pages;
  }, [totalInventoryPages, safeInventoryPage]);

  const flushOutgoingModDrafts = () => {
    if (activeMod && loadedBufferKeyRef.current === activeMod.key && draftDirty) {
      writeLocalDraft(activeMod.key, {
        nexusModName: nexusModName.trim() || activeMod.name,
        nexusSummary,
        nexusBbcode,
        cfHtml,
        savedAt: Date.now(),
      });
      savePageExtras(activeMod.key, pageExtras);
      setDraftRevision((r) => r + 1);
    }
    if (activeMod && loadedBufferKeyRef.current === activeMod.key && uploadDraftDirty) {
      const saved = writeStagedUploadDraft(activeMod.key, buildCurrentUploadDraft());
      setUploadDraftSavedAt(saved ? Date.now() : null);
      setDraftRevision((r) => r + 1);
    }
  };

  const switchActiveModSafely = (nextKey: string) => {
    if (nextKey === selectedKey) return;
    // Immediately flush any uncommitted page draft AND staged upload draft ONLY if the buffer belongs to the outgoing mod!
    flushOutgoingModDrafts();
    // Invalidate all in-flight fetches & synchronously clear buffers so zero content can ever bleed across mods!
    modSwitchEpochRef.current += 1;
    activeModKeyRef.current = nextKey;
    loadedBufferKeyRef.current = "";
    prevLoadedKeyRef.current = "";
    setDraftDirty(false);
    setUploadDraftDirty(false);
    setNexusDetails(null);
    setCfDetails(null);
    setNexusBbcode("");
    setNexusSummary("");
    setCfHtml("");
    setNexusSlots([]);
    setStagedMedia([]);
    setSelectedKey(nextKey);
  };

  const openModInEditor = (modKey: string, tab?: WorkspaceTab) => {
    switchActiveModSafely(modKey);
    if (tab) setWorkspaceTab(tab);
    setShowTokens(false);
    setManagementView("editor");
  };

  const handleNexusVisibilityAction = useCallback(
    (mod: UnifiedModEntry, action: "hide" | "unhide" | "publish") => {
      const domain = mod.nexusDomain || "runescapedragonwilds";
      if (action === "publish" && mod.nexusModId) {
        openLink(`https://www.nexusmods.com/${domain}/mods/edit/?id=${mod.nexusModId}&step=publish`);
      } else {
        openNexusVisibilityPage(mod);
      }
      const verb =
        action === "hide"
          ? "hide"
          : action === "unhide"
            ? "unhide"
            : "publish";
      setInventoryNotice({
        text: `Opened Nexus Mods for “${mod.name}” to ${verb} it (Nexus requires visibility changes on the site). Click Refresh status when done.`,
        showRefresh: true,
      });
    },
    [openNexusVisibilityPage]
  );

  const handleDiscardModDraftsFromList = useCallback(
    async (mod: UnifiedModEntry) => {
      const ok = await confirmDialog(
        `Discard all uncommitted local page drafts and staged upload files saved for “${mod.name}”? Live pages on Nexus/CurseForge are untouched.`,
        {
          title: `Discard local drafts for “${mod.name}”?`,
          kind: "warning",
          okLabel: "Discard drafts",
        }
      );
      if (!ok) return;
      clearLocalDraft(mod.key);
      clearStagedUploadDraft(mod.key);
      if (selectedKey === mod.key) {
        setHasLocalDraft(false);
        setDraftDirty(false);
        setFileQueue([]);
        setUploadDraftSavedAt(null);
        setUploadDraftDirty(false);
      }
      setDraftRevision((r) => r + 1);
      setInventoryNotice({ text: `Discarded local drafts for “${mod.name}”.` });
    },
    [selectedKey]
  );

  const handleDeleteOrUnlinkModFromList = useCallback(
    async (mod: UnifiedModEntry, mode: "delete-local" | "unlink" | "nexus-delete") => {
      if (mode === "nexus-delete") {
        const domain = mod.nexusDomain || "runescapedragonwilds";
        const ok = await confirmDialog(
          `Nexus Mods requires confirming permanent mod deletion or archival directly on the website.\n\nOpen the Nexus management page for “${mod.name}” now?`,
          {
            title: `Delete / Archive “${mod.name}” on Nexus?`,
            kind: "warning",
            okLabel: "Open Nexus Manage",
          }
        );
        if (!ok) return;
        const url = mod.nexusModId
          ? `https://www.nexusmods.com/${domain}/mods/edit/?id=${mod.nexusModId}&step=details`
          : mod.nexusMod?.pageUrl || `https://www.nexusmods.com/${domain}`;
        openLink(url);
        setInventoryNotice({
          text: `Opened Nexus management for “${mod.name}”. Click Refresh status after updating or removing it.`,
          showRefresh: true,
        });
        return;
      }

      if (mode === "unlink") {
        const ok = await confirmDialog(
          `Remove the local CurseForge/GitHub workspace link for “${mod.name}”? Your Nexus mod and CurseForge project remain untouched.`,
          {
            title: `Unlink “${mod.name}”?`,
            kind: "warning",
            okLabel: "Remove link",
          }
        );
        if (!ok) return;
        try {
          const updated = await api.authorDeleteWorkspaceLink(mod.key);
          setWorkspaceLinks(updated);
          onDataChangedRef.current?.({ status, nexusMods, links: updated });
          setInventoryNotice({ text: `Removed workspace link for “${mod.name}”.` });
        } catch (e) {
          setListError(String(e));
        }
        return;
      }

      const ok = await confirmDialog(
        `Delete local project “${mod.name}” from Sync (including its saved drafts and change log)? Any external CurseForge/GitHub project itself is untouched.`,
        {
          title: `Delete “${mod.name}” from Sync?`,
          kind: "warning",
          okLabel: "Delete project",
        }
      );
      if (!ok) return;
      try {
        const updated = await api.authorDeleteWorkspaceLink(mod.key);
        clearLocalDraft(mod.key);
        clearStagedUploadDraft(mod.key);
        clearChangeLog(mod.key);
        setWorkspaceLinks(updated);
        onDataChangedRef.current?.({ status, nexusMods, links: updated });
        if (selectedKey === mod.key) {
          prevLoadedKeyRef.current = "";
          loadedBufferKeyRef.current = "";
          setSelectedKey("");
        }
        setDraftRevision((r) => r + 1);
        setInventoryNotice({ text: `Deleted “${mod.name}” from Sync.` });
      } catch (e) {
        setListError(String(e));
      }
    },
    [nexusMods, selectedKey, status]
  );

  const returnToMyMods = () => {
    flushOutgoingModDrafts();
    setCopyAppearanceOpen(false);
    setManagementView("inventory");
  };

  // Publish live Mod Author draft context to Sync AI so Sync AI can assist directly!
  useEffect(() => {
    if (!activeMod) {
      publishActiveModDraft(null);
      return;
    }
    publishActiveModDraft({
      modKey: activeMod.key,
      modName: activeMod.name,
      nexusModId: activeMod.nexusModId ?? null,
      curseforgeProjectId: activeMod.curseforgeProjectId ?? null,
      status: nexusDetails?.status || activeMod.status,
      version: nexusDetails?.version || version || "",
      nexusSummary,
      nexusBbcode,
      cfHtml,
      nexusGalleryCount: nexusGallery.length,
      cfGalleryCount: cfGallery.length,
      parityScorePct: parity.scorePct,
    });
  }, [
    activeMod,
    nexusDetails?.status,
    nexusDetails?.version,
    version,
    nexusSummary,
    nexusBbcode,
    cfHtml,
    nexusGallery.length,
    cfGallery.length,
    parity.scorePct,
  ]);

  // Apply 1-click patches sent from Sync AI Assistant with an automatic Undo snapshot!
  useEffect(() => {
    const patch = aiBridge.pendingPatch;
    if (!patch || !activeMod) return;
    if (patch.modKey && patch.modKey !== activeMod.key) return;
    pushUndoSnapshot(`Sync AI → ${patch.target}`);
    if (patch.target === "nexus_bbcode") {
      setNexusBbcode(patch.content);
      setWorkspaceTab("page");
      setPagePlatformTab("nexus");
      setPageNotice("Applied Sync AI BBCode update to your Nexus description (Undo available).");
    } else if (patch.target === "cf_html") {
      setCfHtml(patch.content);
      setWorkspaceTab("page");
      setPagePlatformTab("curseforge");
      setPageNotice("Applied Sync AI HTML update to your CurseForge description (Undo available).");
    } else if (patch.target === "nexus_summary") {
      setNexusSummary(patch.content);
      setIncludeSummaryOnSave(true);
      setWorkspaceTab("page");
      setPagePlatformTab("nexus");
      setPageNotice("Applied Sync AI summary update (Undo available).");
    }
    setDraftDirty(true);
    consumeModPageAiPatch(patch.id);
  }, [aiBridge.pendingPatch, activeMod, pushUndoSnapshot]);

  const handleUndo = useCallback(() => {
    const current: AuthorSnapshotData = {
      nexusSummary,
      nexusBbcode,
      cfHtml,
      extras: pageExtras,
    };
    const { state: nextHist, restored } = undoRevision(revisionHistory, current);
    if (!restored) return;
    setRevisionHistory(nextHist);
    setNexusSummary(restored.snapshot.nexusSummary);
    setNexusBbcode(restored.snapshot.nexusBbcode);
    setCfHtml(restored.snapshot.cfHtml);
    setPageExtras(restored.snapshot.extras);
    setIncludeSummaryOnSave(Boolean(restored.snapshot.nexusSummary.trim()));
    setDraftDirty(true);
    setPageNotice(`Undid: ${restored.label}`);
  }, [revisionHistory, nexusSummary, nexusBbcode, cfHtml, pageExtras]);

  const handleRedo = useCallback(() => {
    const current: AuthorSnapshotData = {
      nexusSummary,
      nexusBbcode,
      cfHtml,
      extras: pageExtras,
    };
    const { state: nextHist, restored } = redoRevision(revisionHistory, current);
    if (!restored) return;
    setRevisionHistory(nextHist);
    setNexusSummary(restored.snapshot.nexusSummary);
    setNexusBbcode(restored.snapshot.nexusBbcode);
    setCfHtml(restored.snapshot.cfHtml);
    setPageExtras(restored.snapshot.extras);
    setIncludeSummaryOnSave(Boolean(restored.snapshot.nexusSummary.trim()));
    setDraftDirty(true);
    setPageNotice(`Redid: ${restored.label}`);
  }, [revisionHistory, nexusSummary, nexusBbcode, cfHtml, pageExtras]);

  // Workspace-level keyboard shortcuts (Ctrl+Z Undo, Ctrl+Y / Ctrl+Shift+Z Redo, Ctrl+Shift+H Change History)
  useEffect(() => {
    if (workspaceTab !== "page" || !activeMod) return;
    const onKeyDown = (e: KeyboardEvent) => {
      const mod = e.ctrlKey || e.metaKey;
      if (!mod || e.altKey) return;
      const key = e.key.toLowerCase();
      const target = e.target as HTMLElement | null;
      const isUnrelatedInput =
        target &&
        (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable) &&
        !target.hasAttribute("data-author-revision-field");

      if (key === "h" && e.shiftKey) {
        e.preventDefault();
        setHistoryOpen((v) => !v);
        return;
      }
      if (isUnrelatedInput) return;

      if (key === "z" && !e.shiftKey) {
        if (revisionHistory.past.length > 0) {
          e.preventDefault();
          handleUndo();
        }
      } else if ((key === "z" && e.shiftKey) || key === "y") {
        if (revisionHistory.future.length > 0) {
          e.preventDefault();
          handleRedo();
        }
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [workspaceTab, activeMod, revisionHistory.past.length, revisionHistory.future.length, handleUndo, handleRedo]);

  // Auto-save staged upload draft locally so closing Sync or switching mods never loses queued files or changelog
  useEffect(() => {
    if (!activeMod || !uploadDraftDirty || loadedBufferKeyRef.current !== activeMod.key) return;
    const t = window.setTimeout(() => {
      if (loadedBufferKeyRef.current !== activeMod.key) return;
      const draft = buildCurrentUploadDraft();
      const saved = writeStagedUploadDraft(activeMod.key, draft);
      setUploadDraftSavedAt(saved ? draft.savedAt : null);
      setUploadDraftDirty(false);
      setDraftRevision((r) => r + 1);
    }, 400);
    return () => clearTimeout(t);
  }, [activeMod, uploadDraftDirty, buildCurrentUploadDraft]);

  // Auto-save working draft locally when the user edits + auto-checkpoint in Change Log
  useEffect(() => {
    if (!activeMod || !draftDirty || loadedBufferKeyRef.current !== activeMod.key) return;
    const t = window.setTimeout(() => {
      if (loadedBufferKeyRef.current !== activeMod.key) return;
      writeLocalDraft(activeMod.key, {
        nexusModName: nexusModName.trim() || activeMod.name,
        nexusSummary,
        nexusBbcode,
        cfHtml,
        savedAt: Date.now(),
      });
      savePageExtras(activeMod.key, pageExtras);
      setHasLocalDraft(true);
      setDraftRevision((r) => r + 1);
    }, 450);

    const logTimer = window.setTimeout(() => {
      if (loadedBufferKeyRef.current !== activeMod.key) return;
      setChangeLog((prev) => {
        const latest = prev[0]?.snapshot;
        if (
          latest &&
          latest.nexusSummary === nexusSummary &&
          latest.nexusBbcode === nexusBbcode &&
          latest.cfHtml === cfHtml &&
          JSON.stringify(latest.extras) === JSON.stringify(pageExtras)
        ) {
          return prev;
        }
        const nxDiff = nexusBbcode.length - (latest?.nexusBbcode.length ?? nexusBbcode.length);
        const cfDiff = cfHtml.length - (latest?.cfHtml.length ?? cfHtml.length);
        const label =
          nxDiff !== 0 && cfDiff !== 0
            ? "Edited Nexus & CurseForge"
            : nxDiff !== 0
              ? "Edited Nexus BBCode"
              : cfDiff !== 0
                ? "Edited CurseForge HTML"
                : latest?.nexusSummary !== nexusSummary
                  ? "Edited Nexus Summary"
                  : "Updated Metadata";
        const entry: AuthorChangeEntry = {
          id: `auto-${Date.now()}`,
          timestamp: Date.now(),
          label,
          source: "edit",
          nexusDelta: nxDiff,
          cfDelta: cfDiff,
          snapshot: {
            nexusSummary,
            nexusBbcode,
            cfHtml,
            extras: pageExtras,
          },
        };
        const updated = [entry, ...prev].slice(0, 40);
        saveChangeLog(activeMod.key, updated);
        return updated;
      });
    }, 2400);

    return () => {
      clearTimeout(t);
      clearTimeout(logTimer);
    };
  }, [activeMod, draftDirty, nexusSummary, nexusBbcode, cfHtml, pageExtras]);

  const handleRevertToHistoryEntry = (entry: AuthorChangeEntry) => {
    if (!activeMod) return;
    pushUndoSnapshot(`Revert to "${entry.label}"`, "revert");
    setNexusSummary(entry.snapshot.nexusSummary);
    setNexusBbcode(entry.snapshot.nexusBbcode);
    setCfHtml(entry.snapshot.cfHtml);
    setPageExtras(entry.snapshot.extras);
    setIncludeSummaryOnSave(Boolean(entry.snapshot.nexusSummary.trim()));
    setDraftDirty(true);
    setHasLocalDraft(true);
    writeLocalDraft(activeMod.key, {
      nexusSummary: entry.snapshot.nexusSummary,
      nexusBbcode: entry.snapshot.nexusBbcode,
      cfHtml: entry.snapshot.cfHtml,
      savedAt: Date.now(),
    });
    savePageExtras(activeMod.key, entry.snapshot.extras);
    recordSnapshotAfterChange(`Reverted to "${entry.label}"`, "revert", entry.snapshot);
    setDraftRevision((r) => r + 1);
    setPageNotice(`Reverted editor to snapshot "${entry.label}" (Ctrl+Z to undo).`);
  };

  const handleUpdateExtras = (next: AuthorPageExtras, reason: string) => {
    pushUndoSnapshot(reason);
    setPageExtras(next);
    if (activeMod) savePageExtras(activeMod.key, next);
    setDraftDirty(true);
    recordSnapshotAfterChange(reason, "action", {
      nexusSummary,
      nexusBbcode,
      cfHtml,
      extras: next,
    });
  };

  const handleInsertAiDisclosure = (target: "nexus" | "curseforge" | "both") => {
    pushUndoSnapshot("Insert AI Disclosure");
    let nextNx = nexusBbcode;
    let nextCf = cfHtml;
    if (target === "nexus" || target === "both") {
      nextNx = upsertAiDisclosureBlock(nexusBbcode, pageExtras.aiDisclosure, "bbcode");
      setNexusBbcode(nextNx);
    }
    if (target === "curseforge" || target === "both") {
      nextCf = upsertAiDisclosureBlock(cfHtml, pageExtras.aiDisclosure, "html");
      setCfHtml(nextCf);
    }
    setDraftDirty(true);
    recordSnapshotAfterChange("Inserted AI Disclosure block", "action", {
      nexusSummary,
      nexusBbcode: nextNx,
      cfHtml: nextCf,
      extras: pageExtras,
    });
    setPageNotice(
      target === "both"
        ? "Inserted/updated Nexus AI Usage Disclosure in both Nexus BBCode and CurseForge HTML."
        : "Inserted/updated Nexus AI Usage Disclosure block in your Nexus BBCode."
    );
  };

  const handleAddVideoLink = () => {
    const parsed = parseVideoUrl(newVideoUrl, newVideoTitle);
    if (!parsed) {
      setPageError("Enter a valid YouTube, Streamable, or Vimeo URL (or 11-char YouTube ID).");
      return;
    }
    const nextExtras: AuthorPageExtras = {
      ...pageExtras,
      videos: [parsed, ...pageExtras.videos],
    };
    handleUpdateExtras(nextExtras, `Added video: ${parsed.title}`);
    setNewVideoUrl("");
    setNewVideoTitle("");
    setPageError(null);
    setPageNotice(`Added "${parsed.title}" to this mod's Videos list.`);
  };

  const handleRemoveVideoLink = (id: string) => {
    const nextExtras: AuthorPageExtras = {
      ...pageExtras,
      videos: pageExtras.videos.filter((v) => v.id !== id),
    };
    handleUpdateExtras(nextExtras, "Removed video link");
  };

  const handleLinkYouTubeChannel = async (input: string) => {
    setLoadingYoutube(true);
    setPageError(null);
    try {
      const ch = await api.authorLinkYouTubeChannel(input);
      setYoutubeChannel(ch);
      setPageNotice(
        `Connected YouTube channel "${ch.title}" (${ch.videos.length} recent video${ch.videos.length === 1 ? "" : "s"} synced).`
      );
    } catch (e) {
      setPageError(String(e));
    } finally {
      setLoadingYoutube(false);
    }
  };

  const handleRefreshYouTubeChannel = async () => {
    if (!youtubeChannel) return;
    await handleLinkYouTubeChannel(youtubeChannel.handle || youtubeChannel.channelId);
  };

  const handleUnlinkYouTubeChannel = async () => {
    try {
      await api.authorUnlinkYouTubeChannel();
      setYoutubeChannel(null);
      setPageNotice("Disconnected YouTube channel.");
    } catch (e) {
      setPageError(String(e));
    }
  };

  const handleLinkYouTubeVideoToMod = (vid: AuthorYouTubeVideo) => {
    if (pageExtras.videos.some((v) => v.videoId === vid.videoId)) return;
    const nextExtras: AuthorPageExtras = {
      ...pageExtras,
      videos: [
        {
          id: `yt-${vid.videoId}-${Date.now()}`,
          title: vid.title,
          url: vid.url,
          provider: "youtube",
          videoId: vid.videoId,
          thumbnailUrl: vid.thumbnailUrl,
        },
        ...pageExtras.videos,
      ],
    };
    handleUpdateExtras(nextExtras, `Linked YouTube video: ${vid.title}`);
    setPageNotice(`Linked "${vid.title}" to ${activeMod?.name ?? "this mod"}.`);
  };

  const handleInsertYouTubeVideo = (
    vid: AuthorYouTubeVideo,
    target: "nexus" | "curseforge"
  ) => {
    const asLink = {
      id: vid.videoId,
      title: vid.title,
      url: vid.url,
      provider: "youtube" as const,
      videoId: vid.videoId,
      thumbnailUrl: vid.thumbnailUrl,
    };
    pushUndoSnapshot(`Insert video: ${vid.title}`);
    if (target === "nexus") {
      insertIntoNexus(`\n${formatVideoSnippet(asLink, "bbcode")}\n`);
      setPagePlatformTab("nexus");
    } else {
      insertIntoCf(`\n${formatVideoSnippet(asLink, "html")}\n`);
      setPagePlatformTab("curseforge");
    }
    setDraftDirty(true);
    setWorkspaceTab("page");
  };

  const handleQuickStudioUpload = async () => {
    if (!activeMod) return;
    const pack = buildYouTubeUploadPack({
      modName: activeMod.name,
      modVersion: nexusDetails?.version || version,
      modSummary: nexusSummary || nexusDetails?.summary,
      nexusPageUrl: activeMod.nexusMod?.pageUrl ?? null,
      cfPageUrl: cfDetails?.pageUrl ?? null,
      tags: pageExtras.tags,
    });
    try {
      await navigator.clipboard.writeText(pack);
      setPageNotice(
        "Copied YouTube Upload Pack (Title, Description, Nexus/CF links & tags) and opened YouTube Studio."
      );
    } catch {}
    void openLink(youtubeChannel?.studioUploadUrl || "https://studio.youtube.com/");
  };

  const openLightboxForUrl = (url: string, title?: string) => {
    const idx = allCompareImages.findIndex((it) => it.url === url);
    if (idx >= 0) {
      setMediaModal({ open: true, mode: "lightbox", index: idx, adHocImage: null });
    } else {
      setMediaModal({
        open: true,
        mode: "lightbox",
        index: 0,
        adHocImage: {
          id: `adhoc-${Date.now()}`,
          title: title || "Embedded Image",
          url,
          source: "Nexus",
        },
      });
    }
  };

  const imageContextMenu = (
    img: AuthorNexusGalleryImage,
    compareIndex: number,
    fallbackTitle: string
  ) =>
    itemMenu(img.title || fallbackTitle, [
      {
        label: "View Full Image",
        icon: Eye,
        run: () =>
          setMediaModal({
            open: true,
            mode: "lightbox",
            index: compareIndex,
            adHocImage: null,
          }),
      },
      {
        label: "Compare Before / After…",
        icon: SlidersHorizontal,
        run: () =>
          setMediaModal({
            open: true,
            mode: "compare",
            index: compareIndex,
            adHocImage: null,
          }),
      },
      {
        label: "Insert into Nexus BBCode",
        icon: ImagePlus,
        run: () => {
          pushUndoSnapshot(`Insert image: ${img.title || fallbackTitle}`);
          insertIntoNexus(`\n${formatSingleImageSnippet(img, "bbcode", imgInsertStyle)}\n`);
          setDraftDirty(true);
          setWorkspaceTab("page");
          setPagePlatformTab("nexus");
        },
      },
      {
        label: "Insert into CurseForge HTML",
        icon: ImagePlus,
        run: () => {
          pushUndoSnapshot(`Insert image: ${img.title || fallbackTitle}`);
          insertIntoCf(`\n${formatSingleImageSnippet(img, "html", imgInsertStyle)}\n`);
          setDraftDirty(true);
          setWorkspaceTab("page");
          setPagePlatformTab("curseforge");
        },
      },
      {
        label: "Copy Image URL",
        icon: Copy,
        run: () => navigator.clipboard.writeText(img.url),
      },
      {
        label: "Open Original in Browser",
        icon: ExternalLink,
        run: () => openLink(img.url),
      },
    ]);

  const linkedVideoIds = useMemo(
    () => new Set(pageExtras.videos.map((v) => v.videoId).filter(Boolean)),
    [pageExtras.videos]
  );

  const allCompareImages: CompareImageItem[] = useMemo(() => {
    const out: CompareImageItem[] = [];
    nexusGallery.forEach((img, i) => {
      out.push({
        id: `nx-${img.id}-${i}`,
        title: img.title || `Nexus Image ${i + 1}`,
        url: img.url,
        source: "Nexus",
      });
    });
    cfGallery.forEach((img, i) => {
      out.push({
        id: `cf-${img.id}-${i}`,
        title: img.title || `CF Screenshot ${i + 1}`,
        url: img.url,
        source: "CurseForge",
      });
    });
    return out;
  }, [nexusGallery, cfGallery]);

  const handleDiscardDraft = () => {
    if (!activeMod) return;
    clearLocalDraft(activeMod.key);
    setHasLocalDraft(false);
    setDraftDirty(false);
    setRevisionHistory(createRevisionState<AuthorSnapshotData>());
    setDraftRevision((r) => r + 1);
    if (status?.nexusConfigured && (activeMod.nexusV3Id || activeMod.nexusModId)) {
      void pullNexusForMod(activeMod, true);
    }
    if (status?.curseforgeCoreConfigured && activeMod.curseforgeProjectId) {
      void pullCurseForgeForMod(String(activeMod.curseforgeProjectId), true);
    }
    setPageNotice("Cleared local draft and reloaded live content.");
  };

  const handleRemapNexusUrlsToCf = () => {
    if (nexusGallery.length === 0 || cfGallery.length === 0) return;
    pushUndoSnapshot("Swap Nexus URLs → CF");
    const { updated, replacedCount } = remapGalleryImageUrls(
      cfHtml,
      nexusGallery,
      cfGallery
    );
    if (replacedCount === 0) {
      setPageNotice("No matching Nexus image URLs found in the CurseForge HTML to swap.");
      return;
    }
    setCfHtml(updated);
    setDraftDirty(true);
    setPageNotice(
      `Swapped ${replacedCount} Nexus image URL${replacedCount === 1 ? "" : "s"} to your CurseForge ForgeCDN screenshots.`
    );
  };

  // Cursor-aware insert helpers for both Nexus BBCode and CurseForge HTML editors
  const insertIntoNexus = (snippet: string, wrapEnd?: string) => {
    const el = nexusEditorRef.current;
    if (!el) {
      setNexusBbcode((prev) => (prev ? `${prev}\n${snippet}${wrapEnd ?? ""}` : `${snippet}${wrapEnd ?? ""}`));
      return;
    }
    const start = el.selectionStart ?? nexusBbcode.length;
    const end = el.selectionEnd ?? nexusBbcode.length;
    const sel = nexusBbcode.slice(start, end);
    const ins = wrapEnd ? `${snippet}${sel || "text"}${wrapEnd}` : snippet;
    setNexusBbcode(nexusBbcode.slice(0, start) + ins + nexusBbcode.slice(end));
    requestAnimationFrame(() => {
      el.focus();
      const pos = start + ins.length;
      el.setSelectionRange(pos, pos);
    });
  };

  const insertIntoCf = (snippet: string, wrapEnd?: string) => {
    const el = cfEditorRef.current;
    if (!el) {
      setCfHtml((prev) => (prev ? `${prev}\n${snippet}${wrapEnd ?? ""}` : `${snippet}${wrapEnd ?? ""}`));
      return;
    }
    const start = el.selectionStart ?? cfHtml.length;
    const end = el.selectionEnd ?? cfHtml.length;
    const sel = cfHtml.slice(start, end);
    const ins = wrapEnd ? `${snippet}${sel || "text"}${wrapEnd}` : snippet;
    setCfHtml(cfHtml.slice(0, start) + ins + cfHtml.slice(end));
    requestAnimationFrame(() => {
      el.focus();
      const pos = start + ins.length;
      el.setSelectionRange(pos, pos);
    });
  };

  const flashCopied = (key: string) => {
    setCopiedFlag(key);
    setTimeout(() => setCopiedFlag((prev) => (prev === key ? null : prev)), 2200);
  };

  // Cross-platform conversions: Nexus <-> CurseForge!
  const handleConvertNexusToCf = async (alsoCopyAndOpen = false) => {
    pushUndoSnapshot("Sync Nexus → CurseForge");
    const html = bbcodeToHtml(nexusBbcode);
    setCfHtml(html);
    setDraftDirty(true);
    if (alsoCopyAndOpen) {
      await navigator.clipboard.writeText(html);
      flashCopied("cf-html");
      const targetUrl =
        cfDetails?.editDescriptionUrl ||
        (activeMod?.curseforgeProjectId
          ? `https://authors.curseforge.com/#/projects/${activeMod.curseforgeProjectId}/description`
          : "https://authors.curseforge.com/#/projects");
      openLink(targetUrl);
      setPageNotice("Converted Nexus BBCode → CurseForge HTML, copied to clipboard, and opened CurseForge description editor.");
    } else {
      setPageNotice("Converted Nexus BBCode → CurseForge HTML in the CurseForge editor.");
    }
  };

  const handleConvertCfToNexus = () => {
    pushUndoSnapshot("Port CurseForge → Nexus");
    const bb = htmlToBbcode(cfHtml);
    setNexusBbcode(bb);
    setDraftDirty(true);
    setPageNotice("Copied CurseForge appearance → Nexus BBCode. Review and click Save to Nexus when ready.");
  };

  const handleApplyInlineAiEdits = (
    edits: ExtractedAiPageEdits,
    mode: "all" | "nexus" | "curseforge" | "summary"
  ) => {
    if (!activeMod) return;
    pushUndoSnapshot("AI Direct Edit");
    const appliedParts: string[] = [];

    if ((mode === "all" || mode === "summary") && edits.summary) {
      setNexusSummary(edits.summary);
      setIncludeSummaryOnSave(true);
      appliedParts.push("Summary");
    }
    if ((mode === "all" || mode === "nexus") && edits.nexusBbcode) {
      setNexusBbcode(edits.nexusBbcode);
      appliedParts.push("Nexus BBCode");
      if (mode === "nexus") {
        setWorkspaceTab("page");
        setPagePlatformTab("nexus");
      }
    }
    if ((mode === "all" || mode === "curseforge") && edits.cfHtml) {
      setCfHtml(edits.cfHtml);
      appliedParts.push("CurseForge HTML");
      if (mode === "curseforge") {
        setWorkspaceTab("page");
        setPagePlatformTab("curseforge");
      }
    } else if (mode === "all" && edits.nexusBbcode && !edits.cfHtml) {
      // Keep CurseForge HTML in sync automatically if user clicked Apply All on a BBCode rewrite
      setCfHtml(bbcodeToHtml(edits.nexusBbcode));
      appliedParts.push("CurseForge HTML (synced)");
    }

    if (appliedParts.length > 0) {
      setDraftDirty(true);
      setPageNotice(`AI updated ${appliedParts.join(" + ")} directly (Ctrl+Z to undo).`);
    }
  };

  const handleCloneAppearanceFromMod = async (sourceMod: UnifiedModEntry) => {
    if (!activeMod || sourceMod.key === activeMod.key) return;
    setCloningAppearanceId(sourceMod.key);
    setPageError(null);
    try {
      let sourceBb = "";
      let sourceHtml = "";
      const saved = readLocalDraft(sourceMod.key);
      if (saved && (saved.nexusBbcode.trim() || saved.cfHtml.trim())) {
        sourceBb = saved.nexusBbcode;
        sourceHtml = saved.cfHtml;
      } else if (sourceMod.nexusV3Id || sourceMod.nexusModId) {
        const det = await api.authorGetNexusModDetails(
          sourceMod.nexusV3Id || null,
          sourceMod.nexusModId || null,
          sourceMod.nexusDomain || null,
          false
        );
        sourceBb = det.description || "";
      } else if (sourceMod.curseforgeProjectId) {
        const det = await api.authorGetCurseForgeModDetails(String(sourceMod.curseforgeProjectId));
        sourceHtml = det.descriptionHtml || "";
      }
      if (!sourceBb.trim() && !sourceHtml.trim()) {
        setPageError(`"${sourceMod.name}" doesn't have a saved or live description to copy yet.`);
        return;
      }
      const nextBb = cloneModAppearance(
        sourceBb.trim() ? sourceBb : htmlToBbcode(sourceHtml),
        sourceMod.name,
        activeMod.name,
        { stripImages: copyAppearanceStripImages }
      );
      const nextHtml = cloneModAppearance(
        sourceHtml.trim() ? sourceHtml : bbcodeToHtml(sourceBb),
        sourceMod.name,
        activeMod.name,
        { stripImages: copyAppearanceStripImages }
      );
      pushUndoSnapshot(`Copy appearance from ${sourceMod.name}`);
      setNexusBbcode(nextBb);
      setCfHtml(nextHtml);
      setDraftDirty(true);
      setCopyAppearanceOpen(false);
      setPageNotice(
        `Copied layout & styling from "${sourceMod.name}" into both Nexus Mode & CurseForge Mode (Undo available).`
      );
    } catch (e) {
      setPageError(String(e));
    } finally {
      setCloningAppearanceId(null);
    }
  };

  const handleNewModWizardComplete = async (result: NewModWizardResult) => {
    setNewModWizardOpen(false);
    // Seed both Nexus BBCode and CurseForge HTML drafts + category metadata
    writeLocalDraft(result.link.id, {
      nexusSummary: result.nexusSummary,
      nexusBbcode: result.nexusBbcode,
      cfHtml: result.cfHtml,
      savedAt: Date.now(),
    });
    savePageExtras(result.link.id, {
      ...DEFAULT_PAGE_EXTRAS,
      categoryName: result.category,
    });
    setDraftRevision((r) => r + 1);

    try {
      const updatedLinks = await api.authorListWorkspaceLinks();
      setWorkspaceLinks(updatedLinks);
      let nextNexusMods = nexusMods;
      if (result.nexusMod) {
        const exists = nexusMods.some((m) => m.v3Id === result.nexusMod!.v3Id);
        nextNexusMods = exists ? nexusMods : [result.nexusMod, ...nexusMods];
        setNexusMods(nextNexusMods);
      }
      onDataChanged?.({ status, nexusMods: nextNexusMods, links: updatedLinks });
    } catch {
      // fallback to refreshAll below
    }

    prevLoadedKeyRef.current = "";
    setSelectedKey(result.link.id);
    setManagementView("editor");
    setWorkspaceTab("page");
    setPagePlatformTab(
      result.createdOnCurseForge && !result.createdOnNexus ? "curseforge" : "nexus"
    );
    setVersion(result.version || "1.0.0");

    if (result.archivePath) {
      queueArchivesForUpload([result.archivePath]);
    }
    setPageNotice(
      `Created "${result.link.displayName}" — both Nexus Mode & CurseForge Mode are pre-filled and ready to edit.`
    );
    void refreshAll(onlyDragonwilds);
  };

  const handleCopyCfHtmlAndOpen = async () => {
    const html = cfHtml.trim() ? cfHtml : bbcodeToHtml(nexusBbcode);
    if (!cfHtml.trim() && html) setCfHtml(html);
    await navigator.clipboard.writeText(html);
    flashCopied("cf-open");
    const targetUrl =
      cfDetails?.editDescriptionUrl ||
      (activeMod?.curseforgeProjectId
        ? `https://authors.curseforge.com/#/projects/${activeMod.curseforgeProjectId}/description`
        : "https://authors.curseforge.com/#/projects");
    openLink(targetUrl);
    setPageNotice("Copied CurseForge HTML to clipboard and opened CurseForge description editor.");
  };

  const handleSaveNexusPage = async () => {
    if (!activeMod) return;
    setSavingNexusPage(true);
    setPageError(null);
    setPageNotice(null);
    try {
      const trimmedName = nexusModName.trim();
      const shouldSendName =
        includeNameOnSave &&
        trimmedName.length > 0 &&
        trimmedName !== (nexusDetails?.name ?? activeMod.name).trim();
      const res = await api.authorUpdateNexusModPage({
        v3ModId: activeMod.nexusV3Id || null,
        gameScopedModId: activeMod.nexusModId || null,
        gameDomain: activeMod.nexusDomain,
        name: shouldSendName ? trimmedName : null,
        summary:
          includeSummaryOnSave && nexusSummary.trim() ? nexusSummary.trim() : null,
        description: nexusBbcode.trim() ? nexusBbcode : null,
      });
      if (shouldSendName) {
        setNexusDetails((prev) => (prev ? { ...prev, name: trimmedName } : prev));
        setNexusMods((prev) =>
          prev.map((m) =>
            (activeMod.nexusV3Id && m.v3Id === activeMod.nexusV3Id) ||
            (activeMod.nexusModId && m.modId === activeMod.nexusModId)
              ? { ...m, name: trimmedName }
              : m
          )
        );
        if (activeMod.link) {
          void api
            .authorSaveWorkspaceLink({ ...activeMod.link, displayName: trimmedName })
            .then((updated) => setWorkspaceLinks(updated))
            .catch(() => {});
        }
        setIncludeNameOnSave(false);
      }
      clearLocalDraft(activeMod.key);
      setHasLocalDraft(false);
      setDraftDirty(false);
      setPageNotice(res.message);
    } catch (e) {
      setPageError(String(e));
    } finally {
      setSavingNexusPage(false);
    }
  };

  // Apply template to Nexus (and optionally mirror into CurseForge HTML)
  const handleApplyTemplate = async () => {
    const tpl = allTemplates.find((t) => t.id === selectedTemplateId);
    if (!tpl) return;
    setPageError(null);
    let manifest: SyncModManifest | null = lastPackagedManifest;
    const localMod = allMods.find((m) => m.id === (linkLocalModId || activeMod?.localModId));
    if (localMod) {
      try {
        const insp = await api.inspectModForPackage(
          localMod.stagingPath,
          localMod.lane,
          localMod.name,
          localMod.version,
          localMod.author
        );
        manifest = insp.existingSyncManifest ?? {
          schema: "Dragonwilds.Sync.Mod.v2",
          mod: {
            id: insp.modId || localMod.name,
            name: insp.modName || localMod.name,
            version: insp.version || localMod.version || "1.0.0",
            author: insp.author || localMod.author || status?.nexusUsername || "Mod Author",
            summary: nexusSummary || nexusDetails?.summary || cfDetails?.summary || null,
          },
          requires: (insp.detectedRequires ?? []).map((r) => ({ name: r })),
        };
      } catch {
        // Fallback below
      }
    }

    const activeGallery = nexusGallery.length > 0 ? nexusGallery : cfGallery;
    const vars = manifest
      ? buildTemplateVarsFromManifest(manifest, activeGallery, "bbcode")
      : {
          modName: activeMod?.name || "My Dragonwilds Mod",
          version: nexusDetails?.version || version || "1.0.0",
          author: nexusDetails?.author || cfDetails?.author || status?.nexusUsername || "Mod Author",
          summary: nexusSummary || nexusDetails?.summary || cfDetails?.summary || "A custom RuneScape: Dragonwilds mod.",
          gallery: formatGallerySnippet(activeGallery, "bbcode", "centered"),
          changelog: "[list]\n[*]Initial release.\n[/list]",
        };

    pushUndoSnapshot(`Apply template "${tpl.name}"`);
    const nextSum = applyPageTemplate(tpl.summaryTemplate, vars);
    const nextBb = applyPageTemplate(tpl.bodyTemplate, vars);
    if (nextSum) {
      setNexusSummary(nextSum);
      setIncludeSummaryOnSave(true);
    }
    setNexusBbcode(nextBb);
    setCfHtml(bbcodeToHtml(nextBb));
    setDraftDirty(true);
    setPageNotice(`Applied template "${tpl.name}" to both Nexus BBCode and CurseForge HTML.`);
  };

  const handleSaveCustomTemplate = async () => {
    if (!newTplName.trim()) return;
    try {
      const updated = await api.authorSavePageTemplate({
        id: "",
        name: newTplName.trim(),
        category: newTplCategory.trim() || "Custom",
        format: "bbcode",
        summaryTemplate: nexusSummary,
        bodyTemplate: nexusBbcode,
        updatedAt: "",
      });
      setCustomTemplates(updated);
      if (updated[0]) setSelectedTemplateId(updated[0].id);
      setNewTplName("");
      setSaveTplOpen(false);
      setPageNotice("Saved custom mod page template.");
    } catch (e) {
      setPageError(String(e));
    }
  };

  // Save platform link binding (Nexus <-> CurseForge <-> GitHub <-> Local Mod)
  const handleSaveModLink = async (overrideCfId?: number, overrideCfSlug?: string) => {
    if (!activeMod) return;
    setSavingLink(true);
    setPageError(null);
    try {
      let cfId = overrideCfId ?? (Number(linkCfInput.trim()) || null);
      let cfSlug = overrideCfSlug ?? activeMod.curseforgeSlug ?? null;
      if (!cfId && linkCfInput.trim()) {
        // Resolve CurseForge URL or slug via API
        const resolved = await api.authorGetCurseForgeModDetails(linkCfInput.trim());
        cfId = resolved.projectId;
        cfSlug = resolved.slug;
        setCfDetails(resolved);
        setCfHtml(resolved.descriptionHtml || "");
      }
      const nxNum = Number(linkNexusInput.trim()) || activeMod.nexusModId || null;
      const updated = await api.authorSaveWorkspaceLink({
        id: activeMod.key,
        displayName: activeMod.name,
        nexusV3Id: activeMod.nexusV3Id ?? null,
        nexusModId: nxNum,
        nexusDomain: activeMod.nexusDomain,
        curseforgeProjectId: cfId,
        curseforgeSlug: cfSlug,
        githubRepo: linkGithubInput.trim() || null,
        localModId: linkLocalModId || null,
        updatedAt: "",
      });
      setWorkspaceLinks(updated);
      if (cfId) {
        setLinkCfInput(String(cfId));
        setEnableCurseForge(true);
        if (status?.curseforgeCoreConfigured) {
          void pullCurseForgeForMod(String(cfId), !cfHtml.trim());
        }
      }
      onDataChanged?.({ status, nexusMods, links: updated });
      setPageNotice("Saved platform links for this mod.");
    } catch (e) {
      setPageError(String(e));
    } finally {
      setSavingLink(false);
    }
  };

  const handleAddStandaloneMod = async () => {
    if (!newModName.trim() && !newModCfInput.trim()) return;
    setSavingLink(true);
    setPageError(null);
    try {
      let name = newModName.trim();
      let cfId: number | null = null;
      let cfSlug: string | null = null;
      if (newModCfInput.trim()) {
        const numeric = Number(newModCfInput.trim());
        if (Number.isFinite(numeric) && numeric > 0) {
          cfId = numeric;
        }
        if (status?.curseforgeCoreConfigured) {
          const det = await api.authorGetCurseForgeModDetails(newModCfInput.trim());
          cfId = det.projectId;
          cfSlug = det.slug;
          if (!name) name = det.name;
        }
      }
      const nxNum = Number(newModNexusId.trim()) || null;
      const id = cfId ? `cf:${cfId}` : `custom:${Date.now()}`;
      const updated = await api.authorSaveWorkspaceLink({
        id,
        displayName: name || `CurseForge #${cfId}`,
        nexusV3Id: null,
        nexusModId: nxNum,
        nexusDomain: "runescapedragonwilds",
        curseforgeProjectId: cfId,
        curseforgeSlug: cfSlug,
        githubRepo: null,
        localModId: null,
        updatedAt: "",
      });
      setWorkspaceLinks(updated);
      onDataChanged?.({ status, nexusMods, links: updated });
      prevLoadedKeyRef.current = "";
      setSelectedKey(id);
      setManagementView("editor");
      setAddModOpen(false);
      setNewModName("");
      setNewModCfInput("");
      setNewModNexusId("");
    } catch (e) {
      setPageError(String(e));
    } finally {
      setSavingLink(false);
    }
  };

  const handleSearchCurseForge = async () => {
    if (!cfSearchQuery.trim()) return;
    setSearchingCf(true);
    setPageError(null);
    try {
      const hits = await api.authorSearchCurseForgeMods(cfSearchQuery.trim());
      setCfSearchResults(hits.slice(0, 8));
    } catch (e) {
      setPageError(String(e));
    } finally {
      setSearchingCf(false);
    }
  };

  // Credentials save
  const handleSaveToken = async (provider: "curseforge_author" | "github", token: string) => {
    setSavingToken(provider);
    setTokenError(null);
    setTokenNotice(null);
    try {
      const updated = await api.authorSavePublishToken(provider, token);
      setStatus(updated);
      if (provider === "curseforge_author") setCfTokenInput("");
      else setGhTokenInput("");
      setTokenNotice(
        token.trim()
          ? `Saved ${provider === "github" ? "GitHub" : "CurseForge Author"} token in OS keyring.`
          : `Removed ${provider === "github" ? "GitHub" : "CurseForge Author"} token.`
      );
    } catch (e) {
      setTokenError(String(e));
    } finally {
      setSavingToken(null);
    }
  };

  // Publish execution for selected mod
  const handlePublishSelected = async () => {
    if (!activeMod) return;
    setPublishing(true);
    setPublishResults([]);
    setPublishErrors([]);
    setFileQueue([]);
    setPublishProgress(null);

    const results: AuthorPublishResult[] = [];
    const errors: string[] = [];

    if (enableNexus) {
      try {
        const res = await api.authorPublishNexus({
          v3ModId: activeMod.nexusV3Id || null,
          gameScopedModId: activeMod.nexusModId || null,
          fileId: pubNexusSlotId.trim() || null,
          archivePath: archivePath.trim(),
          displayName: displayName.trim(),
          version: version.trim(),
          category: pubNexusCategory,
          description: pubNexusFileDesc.trim() || null,
          changelog: changelog.trim() || null,
          archiveExistingVersion: pubNexusArchivePrev,
          updateModVersion: pubNexusUpdateVer,
          primaryModManagerDownload: pubNexusCategory === "main" && pubNexusPrimaryMm,
          allowModManagerDownload: pubNexusAllowMm,
          showRequirementsPopUp: pubNexusReqPopup,
        });
        results.push(res);
      } catch (e) {
        errors.push(`Nexus Mods: ${String(e)}`);
      }
    }

    if (enableCurseForge) {
      try {
        const pid = activeMod.curseforgeProjectId || Number(linkCfInput.trim()) || 0;
        const res = await api.authorPublishCurseForge({
          projectId: pid,
          archivePath: archivePath.trim(),
          displayName: displayName.trim(),
          changelog: changelog.trim(),
          changelogType: cfChangelogType,
          releaseType: cfReleaseType,
          gameVersions: cfSelectedVersions,
          isMarkedForManualRelease: cfManualHold,
        });
        results.push(res);
      } catch (e) {
        errors.push(`CurseForge: ${String(e)}`);
      }
    }

    if (enableGitHub) {
      try {
        const res = await api.authorPublishGitHub({
          repo: (linkGithubInput || activeMod.githubRepo || "").trim(),
          tagName: ghTag.trim(),
          releaseName: ghReleaseTitle.trim() || `${displayName.trim()} ${ghTag.trim()}`,
          body: changelog.trim() || bbcodeToMarkdown(nexusBbcode),
          archivePath: archivePath.trim(),
          draft: ghDraft,
          prerelease: ghPrerelease,
          uploadSha256: ghUploadSha,
        });
        results.push(res);
      } catch (e) {
        errors.push(`GitHub: ${String(e)}`);
      }
    }

    setPublishResults(results);
    setPublishErrors(errors);
    setPublishing(false);
    if (results.some((r) => r.provider === "nexus")) {
      void refreshAll(onlyDragonwilds);
    }
  };

  const progressPct =
    publishProgress && publishProgress.total > 0
      ? Math.min(100, Math.round((publishProgress.current / publishProgress.total) * 100))
      : 0;

  const nexusEditImagesUrl =
    nexusDetails?.imagesUrl ||
    activeMod?.nexusMod?.imagesUrl ||
    (activeMod?.nexusModId
      ? `https://www.nexusmods.com/${activeMod.nexusDomain}/mods/edit/?id=${activeMod.nexusModId}&step=images`
      : "https://www.nexusmods.com/runescapedragonwilds/mods/add");

  const cfEditDescUrl =
    cfDetails?.editDescriptionUrl ||
    (activeMod?.curseforgeProjectId
      ? `https://authors.curseforge.com/#/projects/${activeMod.curseforgeProjectId}/description`
      : "https://authors.curseforge.com/#/projects");

  const cfImagesUrl =
    cfDetails?.imagesUrl ||
    (activeMod?.curseforgeProjectId
      ? `https://authors.curseforge.com/#/projects/${activeMod.curseforgeProjectId}/images`
      : "https://authors.curseforge.com/#/projects");

  const connectedAccountsCount =
    (status?.nexusConfigured ? 1 : 0) +
    (status?.curseforgeCoreConfigured || status?.curseforgeAuthorConfigured ? 1 : 0) +
    (status?.githubConfigured ? 1 : 0) +
    (youtubeChannel ? 1 : 0);

  return (
    <div className="space-y-4 text-sm pb-8">
      {/* Unified 4-Account Connections Hub (Nexus Mods · CurseForge · GitHub · YouTube Studio) */}
      {showTokens && (
        <section className={CARD}>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-xs font-semibold text-zinc-100 flex items-center gap-2">
                <KeyRound size={13.5} className="text-amber-300" />
                Connected Author Accounts
                <span className="px-2 py-0.2 rounded-full text-[10px] font-semibold bg-white/10 text-zinc-200">
                  {connectedAccountsCount} / 4 connected
                </span>
              </h3>
              <p className="text-[11px] text-zinc-400">
                Manage Nexus Mods, CurseForge, GitHub, and YouTube Studio in one place. Tokens are stored securely in Windows Credential Manager.
              </p>
            </div>
            <button type="button" className={BTN} onClick={() => setShowTokens(false)}>
              Done
            </button>
          </div>

          <div className="grid sm:grid-cols-2 xl:grid-cols-4 gap-3">
            {/* 1. Nexus Mods */}
            <div className="rounded-lg border border-white/10 bg-black/30 p-3 flex flex-col justify-between gap-2.5">
              <div className="space-y-1.5">
                <div className="flex items-center justify-between gap-2 text-xs">
                  <span className="font-semibold text-amber-200 inline-flex items-center gap-1.5">
                    <ProviderBadge provider="nexus" iconOnly /> Nexus Mods
                  </span>
                  <span
                    className={`px-1.5 py-0.2 rounded-full text-[10px] font-semibold ${
                      status?.nexusConfigured
                        ? "bg-emerald-500/15 text-emerald-300 border border-emerald-400/30"
                        : "bg-zinc-500/20 text-zinc-400"
                    }`}
                  >
                    {status?.nexusConfigured
                      ? status.nexusUsername || "Connected"
                      : "Not connected"}
                  </span>
                </div>
                <p className="text-[11px] text-zinc-400 leading-relaxed">
                  Pulls your drafts &amp; galleries, saves descriptions directly, and uploads file updates.
                </p>
                <input
                  type="password"
                  className={INPUT}
                  placeholder={
                    status?.nexusConfigured
                      ? "API key saved — paste new key to replace…"
                      : "Paste Nexus Personal API Key…"
                  }
                  value={nexusKeyInput}
                  onChange={(e) => setNexusKeyInput(e.target.value)}
                />
              </div>
              <div className="flex flex-wrap gap-1.5">
                <button
                  type="button"
                  className={BTN}
                  disabled={!nexusKeyInput.trim() || savingToken === "nexus"}
                  onClick={async () => {
                    setSavingToken("nexus");
                    setTokenError(null);
                    setTokenNotice(null);
                    try {
                      await api.saveNexusApiKey(nexusKeyInput.trim());
                      setNexusKeyInput("");
                      window.dispatchEvent(new Event("sync-credentials-changed"));
                      await refreshAll(onlyDragonwilds);
                      setTokenNotice("Nexus Mods Personal API Key verified and saved.");
                    } catch (e) {
                      setTokenError(String(e));
                    } finally {
                      setSavingToken(null);
                    }
                  }}
                >
                  {savingToken === "nexus" ? "Saving…" : "Save"}
                </button>
                <button
                  type="button"
                  className={BTN}
                  onClick={() =>
                    void openUrl("https://next.nexusmods.com/settings/api-keys").catch(() =>
                      openLink("https://next.nexusmods.com/settings/api-keys")
                    )
                  }
                >
                  <ExternalLink size={12} /> Get API Key
                </button>
              </div>
            </div>

            {/* 2. CurseForge */}
            <div className="rounded-lg border border-white/10 bg-black/30 p-3 flex flex-col justify-between gap-2.5">
              <div className="space-y-1.5">
                <div className="flex items-center justify-between gap-2 text-xs">
                  <span className="font-semibold text-orange-300 inline-flex items-center gap-1.5">
                    <ProviderBadge provider="curseforge" iconOnly /> CurseForge
                  </span>
                  <span
                    className={`px-1.5 py-0.2 rounded-full text-[10px] font-semibold ${
                      status?.curseforgeAuthorConfigured
                        ? "bg-emerald-500/15 text-emerald-300 border border-emerald-400/30"
                        : status?.curseforgeCoreConfigured
                          ? "bg-amber-400/15 text-amber-200 border border-amber-400/30"
                          : "bg-zinc-500/20 text-zinc-400"
                    }`}
                  >
                    {status?.curseforgeAuthorConfigured
                      ? "Upload Ready"
                      : status?.curseforgeCoreConfigured
                        ? "Browse Only"
                        : "Not connected"}
                  </span>
                </div>
                <input
                  type="password"
                  className={INPUT}
                  placeholder="Paste Author Upload Token…"
                  value={cfTokenInput}
                  onChange={(e) => setCfTokenInput(e.target.value)}
                />
              </div>
              <div className="flex flex-wrap gap-1.5">
                <button
                  type="button"
                  className={BTN}
                  disabled={!cfTokenInput.trim() || savingToken === "curseforge_author"}
                  onClick={() => void handleSaveToken("curseforge_author", cfTokenInput)}
                >
                  {savingToken === "curseforge_author" ? "Saving…" : "Save"}
                </button>
                {status?.curseforgeAuthorConfigured && (
                  <button
                    type="button"
                    className={BTN}
                    onClick={() => void handleSaveToken("curseforge_author", "")}
                  >
                    Disconnect
                  </button>
                )}
                <button
                  type="button"
                  className={BTN}
                  onClick={() =>
                    void openUrl("https://authors.curseforge.com/#/api-tokens").catch(() =>
                      openLink("https://authors.curseforge.com/#/api-tokens")
                    )
                  }
                >
                  <ExternalLink size={12} /> Get Token
                </button>
              </div>
            </div>

            {/* 3. GitHub */}
            <div className="rounded-lg border border-white/10 bg-black/30 p-3 flex flex-col justify-between gap-2.5">
              <div className="space-y-1.5">
                <div className="flex items-center justify-between gap-2 text-xs">
                  <span className="font-semibold text-sky-200">GitHub</span>
                  <span
                    className={`px-1.5 py-0.2 rounded-full text-[10px] font-semibold ${
                      status?.githubConfigured
                        ? "bg-emerald-500/15 text-emerald-300 border border-emerald-400/30"
                        : "bg-zinc-500/20 text-zinc-400"
                    }`}
                  >
                    {status?.githubConfigured
                      ? status.githubUsername || "Connected"
                      : "Optional"}
                  </span>
                </div>
                <input
                  type="password"
                  className={INPUT}
                  placeholder="Paste GitHub PAT (repo)…"
                  value={ghTokenInput}
                  onChange={(e) => setGhTokenInput(e.target.value)}
                />
              </div>
              <div className="flex flex-wrap gap-1.5">
                <button
                  type="button"
                  className={BTN}
                  disabled={!ghTokenInput.trim() || savingToken === "github"}
                  onClick={() => void handleSaveToken("github", ghTokenInput)}
                >
                  {savingToken === "github" ? "Saving…" : "Save"}
                </button>
                {status?.githubConfigured && (
                  <button
                    type="button"
                    className={BTN}
                    onClick={() => void handleSaveToken("github", "")}
                  >
                    Disconnect
                  </button>
                )}
                <button
                  type="button"
                  className={BTN}
                  onClick={() =>
                    void openUrl(
                      "https://github.com/settings/tokens/new?scopes=repo&description=Dragonwilds+Sync+Publisher"
                    ).catch(() =>
                      openLink(
                        "https://github.com/settings/tokens/new?scopes=repo&description=Dragonwilds+Sync+Publisher"
                      )
                    )
                  }
                >
                  <ExternalLink size={12} /> Create PAT
                </button>
              </div>
            </div>

            {/* 4. YouTube Studio */}
            <div className="rounded-lg border border-white/10 bg-black/30 p-3 flex flex-col justify-between gap-2.5">
              <div className="space-y-1.5">
                <div className="flex items-center justify-between gap-2 text-xs">
                  <span className="font-semibold text-red-300 inline-flex items-center gap-1.5">
                    <Youtube size={13} /> YouTube Studio
                  </span>
                  <span
                    className={`px-1.5 py-0.2 rounded-full text-[10px] font-semibold ${
                      youtubeChannel
                        ? "bg-emerald-500/15 text-emerald-300 border border-emerald-400/30"
                        : "bg-zinc-500/20 text-zinc-400"
                    }`}
                  >
                    {youtubeChannel
                      ? `${youtubeChannel.videos.length} videos`
                      : "Not linked"}
                  </span>
                </div>
                {youtubeChannel ? (
                  <div className="text-[11px] text-zinc-300 truncate" title={youtubeChannel.title}>
                    Linked: <strong className="text-zinc-100">{youtubeChannel.title}</strong>
                  </div>
                ) : (
                  <input
                    className={INPUT}
                    placeholder="@handle, channel URL, or UC…"
                    value={ytChannelInput}
                    onChange={(e) => setYtChannelInput(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" && ytChannelInput.trim()) {
                        void handleLinkYouTubeChannel(ytChannelInput.trim()).then(() => {
                          setYtChannelInput("");
                          setTokenNotice("Connected YouTube Studio channel.");
                        });
                      }
                    }}
                  />
                )}
              </div>
              <div className="flex flex-wrap gap-1.5">
                {youtubeChannel ? (
                  <>
                    <button
                      type="button"
                      className={BTN}
                      disabled={loadingYoutube}
                      onClick={() => void handleRefreshYouTubeChannel()}
                    >
                      <RefreshCw size={12} className={loadingYoutube ? "animate-spin" : ""} /> Sync
                    </button>
                    <button
                      type="button"
                      className={BTN}
                      onClick={() => openLink(youtubeChannel.studioUploadUrl)}
                    >
                      <ExternalLink size={12} /> Studio
                    </button>
                    <button
                      type="button"
                      className={BTN}
                      onClick={() => void handleUnlinkYouTubeChannel()}
                    >
                      Disconnect
                    </button>
                  </>
                ) : (
                  <>
                    <button
                      type="button"
                      className={BTN}
                      disabled={loadingYoutube || !ytChannelInput.trim()}
                      onClick={() =>
                        void handleLinkYouTubeChannel(ytChannelInput.trim()).then(() => {
                          setYtChannelInput("");
                          setTokenNotice("Connected YouTube Studio channel.");
                        })
                      }
                    >
                      {loadingYoutube ? "Linking…" : "Connect"}
                    </button>
                    <button
                      type="button"
                      className={BTN}
                      onClick={() => openLink("https://studio.youtube.com/")}
                    >
                      <ExternalLink size={12} /> Studio
                    </button>
                  </>
                )}
              </div>
            </div>
          </div>

          {tokenNotice && (
            <p className="text-xs text-emerald-300 flex items-center gap-1.5">
              <CheckCircle2 size={14} /> {tokenNotice}
            </p>
          )}
          {tokenError && (
            <p className="text-xs text-rose-300 flex items-center gap-1.5">
              <AlertCircle size={14} /> {tokenError}
            </p>
          )}
        </section>
      )}

      {/* Main Full-Width Multi-View Workspace: (1) My Mods / Series / Collections Placards → (2) Dedicated Inline Editors */}
      <div className="space-y-4">
        {managementView === "inventory" ? (
          /* ==================== VIEW 1: PLACARD INVENTORY (MODS · SERIES · COLLECTIONS) ==================== */
          <section className="rounded-2xl border border-white/[.08] bg-zinc-900/50 p-4 sm:p-5 space-y-4">
            {/* Row 1: Color-Coded Section Switcher (Green Mods · Purple Series · Orange Collections) + Search + Primary Actions */}
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-2 min-w-0">
                <div className="inline-flex items-center gap-1.5 shrink-0">
                  <button
                    type="button"
                    onClick={() => {
                      setInventorySection("mods");
                      setNewSeriesOpen(false);
                      setNewCollectionOpen(false);
                    }}
                    className={`inline-flex h-8 items-center gap-1.5 rounded-xl px-3 text-xs font-semibold border transition-all ${
                      inventorySection === "mods"
                        ? "border-emerald-400/60 bg-emerald-500/25 text-emerald-100 shadow-sm shadow-emerald-500/15"
                        : "border-emerald-400/25 bg-emerald-500/[.08] text-emerald-200/85 hover:bg-emerald-500/18 hover:border-emerald-400/40"
                    }`}
                  >
                    <LayoutTemplate size={12.5} />
                    Mods
                    <span className="inline-flex min-w-[1.45rem] justify-center px-1.5 py-0.2 rounded-full text-[10px] font-semibold tabular-nums bg-black/30 text-emerald-100">
                      {filteredMods.length}
                    </span>
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      setInventorySection("series");
                      setAddModOpen(false);
                      setNewCollectionOpen(false);
                    }}
                    className={`inline-flex h-8 items-center gap-1.5 rounded-xl px-3 text-xs font-semibold border transition-all ${
                      inventorySection === "series"
                        ? "border-purple-400/60 bg-purple-500/28 text-purple-100 shadow-sm shadow-purple-500/15"
                        : "border-purple-400/25 bg-purple-500/[.09] text-purple-200/85 hover:bg-purple-500/18 hover:border-purple-400/40"
                    }`}
                  >
                    <Layers size={12.5} />
                    Series
                    <span className="inline-flex min-w-[1.45rem] justify-center px-1.5 py-0.2 rounded-full text-[10px] font-semibold tabular-nums bg-black/30 text-purple-100">
                      {authorSeriesList.length}
                    </span>
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      setInventorySection("collections");
                      setAddModOpen(false);
                      setNewSeriesOpen(false);
                    }}
                    className={`inline-flex h-8 items-center gap-1.5 rounded-xl px-3 text-xs font-semibold border transition-all ${
                      inventorySection === "collections"
                        ? "border-orange-400/60 bg-orange-500/28 text-orange-100 shadow-sm shadow-orange-500/15"
                        : "border-orange-400/25 bg-orange-500/[.09] text-orange-200/85 hover:bg-orange-500/18 hover:border-orange-400/40"
                    }`}
                  >
                    <Package size={12.5} />
                    Collections
                    <span className="inline-flex min-w-[1.45rem] justify-center px-1.5 py-0.2 rounded-full text-[10px] font-semibold tabular-nums bg-black/30 text-orange-100">
                      {authorCollectionsList.length}
                    </span>
                  </button>
                </div>

                <div className="relative w-48 sm:w-56">
                  <Search
                    size={12.5}
                    className="absolute left-2.5 top-1/2 -translate-y-1/2 text-zinc-500"
                  />
                  <input
                    className="w-full h-8 rounded-xl bg-zinc-950/75 border border-white/[.09] pl-8 pr-3 text-xs text-zinc-100 placeholder:text-zinc-500 focus:outline-none focus:border-amber-300/40"
                    placeholder={
                      inventorySection === "series"
                        ? "Search series…"
                        : inventorySection === "collections"
                          ? "Search collections…"
                          : "Search mods…"
                    }
                    value={modSearch}
                    onChange={(e) => setModSearch(e.target.value)}
                  />
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                {inventorySection === "mods" && (
                  <>
                    <button
                      type="button"
                      className={BTN_PRIMARY}
                      onClick={() => setNewModWizardOpen(true)}
                    >
                      <Plus size={12.5} /> New Mod
                    </button>
                    <button
                      type="button"
                      className={BTN}
                      title="Link an existing CurseForge or standalone mod ID"
                      onClick={() => setAddModOpen((v) => !v)}
                    >
                      <Link2 size={12} /> Link Existing
                    </button>
                  </>
                )}

                {inventorySection === "series" && (
                  <button
                    type="button"
                    className="inline-flex h-8 items-center justify-center gap-1.5 rounded-xl px-3.5 text-xs font-semibold bg-gradient-to-b from-purple-400 to-purple-500 hover:from-purple-300 hover:to-purple-400 text-zinc-950 shadow-sm shadow-purple-500/20 whitespace-nowrap"
                    onClick={() => setNewSeriesOpen((v) => !v)}
                  >
                    <Plus size={12.5} /> New Series
                  </button>
                )}

                {inventorySection === "collections" && (
                  <>
                    <button
                      type="button"
                      className="inline-flex h-8 items-center justify-center gap-1.5 rounded-xl px-3.5 text-xs font-semibold bg-gradient-to-b from-orange-400 to-orange-500 hover:from-orange-300 hover:to-orange-400 text-zinc-950 shadow-sm shadow-orange-500/20 whitespace-nowrap"
                      onClick={() => setNewCollectionOpen((v) => !v)}
                    >
                      <Plus size={12.5} /> New Collection
                    </button>
                    <button
                      type="button"
                      className={BTN}
                      onClick={() =>
                        openLink("https://next.nexusmods.com/runescapedragonwilds/collections")
                      }
                    >
                      <ExternalLink size={12} /> Nexus Collections
                    </button>
                  </>
                )}

                <button
                  type="button"
                  className="inline-flex h-8 w-8 items-center justify-center rounded-xl border border-white/[.09] bg-white/[.03] hover:bg-white/[.08] text-zinc-300 disabled:opacity-40"
                  title="Refresh Nexus & CurseForge mods"
                  disabled={loadingList}
                  onClick={() => void refreshAll(onlyDragonwilds)}
                >
                  <RefreshCw size={12.5} className={loadingList ? "animate-spin" : ""} />
                </button>
                <button
                  type="button"
                  className={`inline-flex h-8 items-center gap-1.5 rounded-xl px-2.5 border text-[11px] font-medium transition-colors ${
                    showTokens
                      ? "border-amber-300/40 bg-amber-300/15 text-amber-100"
                      : "border-white/[.09] bg-white/[.03] hover:bg-white/[.08] text-zinc-300"
                  }`}
                  title={`Connected Accounts (${connectedAccountsCount}/4: Nexus, CurseForge, GitHub, YouTube Studio)`}
                  onClick={() => setShowTokens((v) => !v)}
                >
                  <KeyRound size={12} />
                  <span>{connectedAccountsCount}/4</span>
                </button>
              </div>
            </div>

            {/* Row 2: Dedicated Filter & Sort Bar (Mods section only) */}
            {inventorySection === "mods" && (
              <div className="flex flex-wrap items-center gap-2 pt-0.5 border-t border-white/[.06]">
              <div className="inline-flex h-8 items-center rounded-xl border border-white/[.08] bg-zinc-950/65 p-0.5 text-[11px]">
                {(
                  [
                    { id: "all", label: "All" },
                    { id: "needs-cf", label: "Needs CF" },
                    { id: "both", label: "On Both" },
                    { id: "has-bugs", label: "Has Bugs" },
                  ] as const
                ).map((f) => (
                  <button
                    key={f.id}
                    type="button"
                    onClick={() => setRailFilter(f.id)}
                    className={`inline-flex h-[26px] items-center justify-center px-2.5 rounded-lg font-medium whitespace-nowrap transition-colors ${
                      railFilter === f.id
                        ? "bg-amber-300/20 text-amber-100"
                        : "text-zinc-400 hover:text-zinc-200"
                    }`}
                  >
                    {f.label}
                  </button>
                ))}
              </div>

              <div className="inline-flex h-8 items-center rounded-xl border border-white/[.08] bg-zinc-950/65 p-0.5 text-[11px]">
                {(
                  [
                    { id: "all", label: "Any Status" },
                    { id: "published", label: "Published" },
                    { id: "draft", label: "Unpublished" },
                    { id: "hidden", label: "Hidden" },
                  ] as const
                ).map((st) => (
                  <button
                    key={st.id}
                    type="button"
                    onClick={() => setStatusFilter(st.id)}
                    className={`inline-flex h-[26px] items-center justify-center px-2.5 rounded-lg font-medium whitespace-nowrap transition-colors ${
                      statusFilter === st.id
                        ? "bg-white/[.12] text-zinc-100"
                        : "text-zinc-400 hover:text-zinc-200"
                    }`}
                  >
                    {st.label}
                  </button>
                ))}
              </div>

              {modCategoryOptions.length > 0 && (
                <select
                  aria-label="Filter by mod type"
                  value={categoryFilter}
                  onChange={(e) => setCategoryFilter(e.target.value)}
                  className="h-8 max-w-[175px] rounded-xl border border-white/[.09] bg-zinc-950/80 px-2.5 text-[11.5px] text-zinc-200 cursor-pointer"
                >
                  <option value="all" className="bg-zinc-950">
                    All Mod Types
                  </option>
                  {modCategoryOptions.map((cat) => (
                    <option key={cat} value={cat} className="bg-zinc-950">
                      {cat}
                    </option>
                  ))}
                </select>
              )}

              {authorSeriesList.length > 0 && (
                <select
                  aria-label="Filter by mod series"
                  value={seriesFilter}
                  onChange={(e) => setSeriesFilter(e.target.value)}
                  className="h-8 max-w-[185px] rounded-xl border border-violet-400/30 bg-zinc-950/85 px-2.5 text-[11.5px] text-violet-200 cursor-pointer"
                >
                  <option value="all" className="bg-zinc-950 text-zinc-200">
                    All Series
                  </option>
                  {authorSeriesList.map((s) => (
                    <option key={s.id} value={s.id} className="bg-zinc-950 text-zinc-100">
                      Series: {s.name} ({s.modKeys.length})
                    </option>
                  ))}
                </select>
              )}

              <select
                aria-label="Sort mods"
                value={modSort}
                onChange={(e) => setModSort(e.target.value as ModSortOption)}
                className="h-8 rounded-xl border border-white/[.09] bg-zinc-950/80 px-2.5 text-[11.5px] text-zinc-200 cursor-pointer"
              >
                <option value="recent" className="bg-zinc-950">
                  Sort: Most Recent
                </option>
                <option value="popular" className="bg-zinc-950">
                  Sort: Most Popular
                </option>
                <option value="endorsed" className="bg-zinc-950">
                  Sort: Most Endorsed
                </option>
                <option value="bugs" className="bg-zinc-950">
                  Sort: Open Bugs
                </option>
                <option value="name" className="bg-zinc-950">
                  Sort: Name (A–Z)
                </option>
              </select>

              <button
                type="button"
                onClick={() => setOnlyDragonwilds((v) => !v)}
                className={`inline-flex h-8 items-center gap-1.5 rounded-xl px-2.5 text-[11px] font-medium border transition-colors ${
                  onlyDragonwilds
                    ? "border-amber-300/30 bg-amber-300/[.1] text-amber-200"
                    : "border-white/[.08] bg-white/[.03] text-zinc-400 hover:text-zinc-200"
                }`}
                title="Show only RuneScape: Dragonwilds mods"
              >
                {onlyDragonwilds && <Check size={11} />}
                Dragonwilds
              </button>

              {(railFilter !== "all" || statusFilter !== "all" || categoryFilter !== "all" || seriesFilter !== "all" || modSearch.trim()) && (
                <button
                  type="button"
                  onClick={() => {
                    setRailFilter("all");
                    setStatusFilter("all");
                    setCategoryFilter("all");
                    setSeriesFilter("all");
                    setModSearch("");
                  }}
                  className="text-[11px] text-amber-300 hover:underline px-1.5 ml-auto"
                >
                  Clear filters
                </button>
              )}
              </div>
            )}

            {/* Inline Quick-Create Bar for New Series */}
            {inventorySection === "series" && newSeriesOpen && (
              <div className="rounded-xl border border-purple-400/30 bg-purple-500/[.07] p-3 flex flex-wrap items-center gap-2">
                <span className="text-[11px] font-semibold text-purple-200 shrink-0">
                  New Series:
                </span>
                <input
                  className={`${INPUT} flex-1 min-w-[200px]`}
                  placeholder="e.g. Settings Menu, Building Kit, Dyes…"
                  value={newSeriesName}
                  onChange={(e) => setNewSeriesName(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && newSeriesName.trim()) {
                      const created = createAuthorSeries(newSeriesName.trim());
                      setNewSeriesName("");
                      setNewSeriesOpen(false);
                      openSeriesEditor(created.id);
                    }
                  }}
                />
                <button
                  type="button"
                  disabled={!newSeriesName.trim()}
                  onClick={() => {
                    const created = createAuthorSeries(newSeriesName.trim());
                    setNewSeriesName("");
                    setNewSeriesOpen(false);
                    openSeriesEditor(created.id);
                  }}
                  className="h-8 rounded-xl bg-purple-400 hover:bg-purple-300 text-zinc-950 font-semibold px-3 text-xs disabled:opacity-40"
                >
                  Create &amp; Open
                </button>
                <button
                  type="button"
                  className={BTN}
                  onClick={() => setNewSeriesOpen(false)}
                >
                  Cancel
                </button>
              </div>
            )}

            {/* Inline Quick-Create Bar for New Collection */}
            {inventorySection === "collections" && newCollectionOpen && (
              <div className="rounded-xl border border-orange-400/30 bg-orange-500/[.07] p-3 flex flex-wrap items-center gap-2">
                <span className="text-[11px] font-semibold text-orange-200 shrink-0">
                  New Collection:
                </span>
                <input
                  maxLength={36}
                  className={`${INPUT} flex-1 min-w-[180px]`}
                  placeholder="Collection name (3–36 chars, e.g. Settings Menu Suite)…"
                  value={newCollectionName}
                  onChange={(e) => setNewCollectionName(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && (newCollectionName.trim() || newCollectionSeedSeriesId)) {
                      const seed = authorSeriesList.find((s) => s.id === newCollectionSeedSeriesId);
                      const created = seed
                        ? createAuthorCollectionFromSeries({
                            ...seed,
                            name: newCollectionName.trim() || seed.name,
                          })
                        : createAuthorCollection(newCollectionName.trim());
                      setNewCollectionName("");
                      setNewCollectionSeedSeriesId("");
                      setNewCollectionOpen(false);
                      openCollectionEditor(created.id);
                    }
                  }}
                />
                {authorSeriesList.length > 0 && (
                  <select
                    aria-label="Seed collection from an existing Series"
                    value={newCollectionSeedSeriesId}
                    onChange={(e) => {
                      setNewCollectionSeedSeriesId(e.target.value);
                      const s = authorSeriesList.find((x) => x.id === e.target.value);
                      if (s && !newCollectionName.trim()) {
                        setNewCollectionName(s.name.slice(0, 36));
                      }
                    }}
                    className="h-8 rounded-xl border border-white/15 bg-zinc-950 px-2.5 text-xs text-zinc-200"
                  >
                    <option value="">Start empty</option>
                    {authorSeriesList.map((s) => (
                      <option key={s.id} value={s.id} className="bg-zinc-950">
                        Seed from Series: {s.name} ({s.modKeys.length})
                      </option>
                    ))}
                  </select>
                )}
                <button
                  type="button"
                  disabled={!newCollectionName.trim() && !newCollectionSeedSeriesId}
                  onClick={() => {
                    const seed = authorSeriesList.find((s) => s.id === newCollectionSeedSeriesId);
                    const created = seed
                      ? createAuthorCollectionFromSeries({
                          ...seed,
                          name: newCollectionName.trim() || seed.name,
                        })
                      : createAuthorCollection(newCollectionName.trim());
                    setNewCollectionName("");
                    setNewCollectionSeedSeriesId("");
                    setNewCollectionOpen(false);
                    openCollectionEditor(created.id);
                  }}
                  className="h-8 rounded-xl bg-orange-400 hover:bg-orange-300 text-zinc-950 font-semibold px-3 text-xs disabled:opacity-40"
                >
                  Create &amp; Open
                </button>
                <button
                  type="button"
                  className={BTN}
                  onClick={() => setNewCollectionOpen(false)}
                >
                  Cancel
                </button>
              </div>
            )}

            {addModOpen && (
              <div className="rounded-xl border border-amber-300/25 bg-zinc-950/70 p-3 flex flex-wrap items-center gap-2">
                <span className="text-[11px] font-semibold text-amber-200 shrink-0">
                  Quick Link Existing:
                </span>
                <input
                  className={`${INPUT} flex-1 min-w-[160px]`}
                  placeholder="Mod name (optional if CF ID given)"
                  value={newModName}
                  onChange={(e) => setNewModName(e.target.value)}
                />
                <input
                  className={`${INPUT} flex-1 min-w-[160px]`}
                  placeholder="CurseForge ID or URL"
                  value={newModCfInput}
                  onChange={(e) => setNewModCfInput(e.target.value)}
                />
                <input
                  className={`${INPUT} w-40`}
                  placeholder="Nexus ID (optional)"
                  value={newModNexusId}
                  onChange={(e) => setNewModNexusId(e.target.value)}
                />
                <button
                  type="button"
                  className={BTN_PRIMARY}
                  disabled={savingLink || (!newModName.trim() && !newModCfInput.trim())}
                  onClick={() => void handleAddStandaloneMod()}
                >
                  Save Link
                </button>
                <button type="button" className={BTN} onClick={() => setAddModOpen(false)}>
                  Cancel
                </button>
              </div>
            )}

            {listError && <p className="text-xs text-rose-300">{listError}</p>}

            {inventoryNotice && (
              <div className="rounded-xl border border-amber-300/25 bg-amber-300/[.07] px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs text-amber-100">
                <span className="flex items-center gap-2 min-w-0">
                  <CheckCircle2 size={14} className="text-amber-300 shrink-0" />
                  <span>{inventoryNotice.text}</span>
                </span>
                <div className="flex items-center gap-1.5 shrink-0">
                  {inventoryNotice.showRefresh && (
                    <button
                      type="button"
                      className={BTN}
                      disabled={loadingList}
                      onClick={() => {
                        void refreshAll(onlyDragonwilds);
                        setInventoryNotice(null);
                      }}
                    >
                      <RefreshCw size={12} className={loadingList ? "animate-spin" : ""} />
                      Refresh status
                    </button>
                  )}
                  <button
                    type="button"
                    className="p-1 rounded-lg text-zinc-400 hover:text-zinc-100 hover:bg-white/[.08]"
                    aria-label="Dismiss notice"
                    onClick={() => setInventoryNotice(null)}
                  >
                    <X size={13} />
                  </button>
                </div>
              </div>
            )}

            {/* SERIES PLACARD GRID (Purple Section) */}
            {inventorySection === "series" ? (
              filteredSeries.length === 0 ? (
                <div className="rounded-2xl border border-dashed border-purple-400/25 bg-purple-500/[.03] px-6 py-12 text-center space-y-3">
                  <Layers size={28} className="mx-auto text-purple-300/80" />
                  <div className="space-y-1">
                    <h3 className="text-sm font-semibold text-zinc-100">
                      {authorSeriesList.length > 0
                        ? "No series match your search"
                        : "Group standalone mods into a Series"}
                    </h3>
                    <p className="text-xs text-zinc-400 max-w-md mx-auto">
                      Tag related mods like “Settings Menu” or “Building Kit” into a Series to batch-update their main files in parallel with individual or merged changelogs.
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => setNewSeriesOpen(true)}
                    className="inline-flex h-9 items-center gap-1.5 rounded-xl bg-purple-400 hover:bg-purple-300 text-zinc-950 font-semibold px-4 text-xs"
                  >
                    <Plus size={13} /> Create Series
                  </button>
                </div>
              ) : (
                <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-3">
                  {filteredSeries.map((series) => {
                    const sMods = series.modKeys
                      .map((k) => modsByKeyMap.get(k))
                      .filter((x): x is UnifiedModEntry => Boolean(x));
                    const leadThumb =
                      series.iconUrl || sMods.find((x) => x.thumbnailUrl)?.thumbnailUrl || null;
                    const nexusCount = sMods.filter((x) => Boolean(x.nexusModId)).length;
                    const totalDownloads = sMods.reduce(
                      (sum, x) => sum + (x.nexusMod?.downloads ?? 0),
                      0
                    );
                    const seriesMenuProps = itemMenu(
                      series.name,
                      [
                        {
                          label: "Open Series Batch Updater",
                          icon: Layers,
                          run: () => openSeriesEditor(series.id),
                        },
                        {
                          label: "Open / Create Nexus Collection from Series",
                          icon: Package,
                          run: () => {
                            const col = createAuthorCollectionFromSeries(series);
                            openCollectionEditor(col.id);
                          },
                        },
                        {
                          label: "Filter My Mods by This Series",
                          icon: Search,
                          run: () => {
                            setSeriesFilter(series.id);
                            setInventorySection("mods");
                          },
                        },
                        {
                          label: "Rename Series…",
                          icon: FileText,
                          dividerBefore: true,
                          run: () => {
                            const entered = window.prompt(`Rename Series "${series.name}":`, series.name);
                            if (entered && entered.trim()) {
                              renameAuthorSeries(series.id, entered.trim());
                            }
                          },
                        },
                        {
                          label: "Delete Series",
                          icon: Trash2,
                          danger: true,
                          run: async () => {
                            const ok = await confirmDialog(
                              `Delete series "${series.name}"? None of your mods will be deleted.`,
                              { title: `Delete "${series.name}"?`, kind: "warning", okLabel: "Delete series" }
                            );
                            if (ok) deleteAuthorSeries(series.id);
                          },
                        },
                      ]
                    );

                    return (
                      <div
                        key={series.id}
                        role="button"
                        tabIndex={0}
                        {...seriesMenuProps}
                        onClick={() => openSeriesEditor(series.id)}
                        onKeyDown={(e) => {
                          seriesMenuProps.onKeyDown(e);
                          if (
                            !e.defaultPrevented &&
                            (e.key === "Enter" || e.key === " ") &&
                            e.target === e.currentTarget
                          ) {
                            e.preventDefault();
                            openSeriesEditor(series.id);
                          }
                        }}
                        className="group relative isolate overflow-hidden cursor-pointer text-left rounded-2xl border border-purple-400/20 bg-zinc-950/75 hover:border-purple-400/55 hover:bg-zinc-900/90 focus:outline-none focus:border-purple-400/60 p-3.5 flex items-center gap-3.5 transition-all"
                      >
                        {leadThumb && (
                          <>
                            <img
                              src={leadThumb}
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
                        {leadThumb ? (
                          <img
                            src={leadThumb}
                            alt=""
                            className="relative z-[1] w-14 h-14 rounded-xl object-cover border border-purple-400/35 shadow-sm shrink-0 bg-zinc-950 group-hover:border-purple-300/60 transition-colors"
                          />
                        ) : (
                          <div className="relative z-[1] w-14 h-14 rounded-xl border border-purple-400/30 bg-purple-500/15 flex items-center justify-center text-purple-200 shrink-0">
                            <Layers size={20} />
                          </div>
                        )}

                        <div className="relative z-[1] min-w-0 flex-1 space-y-1.5">
                          <div className="flex items-start justify-between gap-1.5">
                            <span className="text-[13px] font-semibold text-zinc-100 group-hover:text-purple-100 truncate">
                              {series.name}
                            </span>
                            <span className="inline-flex items-center gap-0.5 shrink-0 text-[10.5px] font-medium text-zinc-500 group-hover:text-purple-200 transition-colors">
                              <MoreActions name={series.name} />
                              <ArrowRight
                                size={13}
                                className="opacity-50 group-hover:opacity-100 group-hover:translate-x-0.5 transition-all"
                              />
                            </span>
                          </div>

                          <div className="flex items-center gap-1.5 flex-wrap">
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[10px] font-semibold bg-purple-500/20 text-purple-200 border border-purple-400/35">
                              <Layers size={9.5} />
                              {sMods.length} mod{sMods.length === 1 ? "" : "s"}
                            </span>
                            {nexusCount > 0 && (
                              <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md text-[10px] font-medium bg-amber-400/15 text-amber-200 border border-amber-400/25">
                                <ProviderBadge provider="nexus" iconOnly />
                                {nexusCount} live
                              </span>
                            )}
                            {sMods.slice(0, 4).filter((x) => x.thumbnailUrl).length > 0 && (
                              <span className="inline-flex items-center -space-x-1.5 ml-0.5">
                                {sMods
                                  .filter((x) => x.thumbnailUrl)
                                  .slice(0, 4)
                                  .map((x) => (
                                    <img
                                      key={x.key}
                                      src={x.thumbnailUrl!}
                                      alt=""
                                      className="w-4 h-4 rounded-full object-cover ring-1 ring-zinc-950"
                                    />
                                  ))}
                              </span>
                            )}
                          </div>

                          <div className="flex items-center gap-1.5 text-[10px] text-zinc-400 truncate">
                            <span className="text-purple-300/85">Batch Updater</span>
                            {totalDownloads > 0 && (
                              <span className="inline-flex items-center gap-0.5">
                                · <Download size={9.5} className="text-emerald-400/80" />
                                {totalDownloads.toLocaleString()}
                              </span>
                            )}
                            {sMods.length > 0 && (
                              <span className="truncate">
                                · {sMods.slice(0, 2).map((x) => x.name).join(", ")}
                              </span>
                            )}
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )
            ) : inventorySection === "collections" ? (
              /* COLLECTIONS PLACARD GRID (Orange Section) */
              filteredCollections.length === 0 ? (
                <div className="rounded-2xl border border-dashed border-orange-400/25 bg-orange-500/[.03] px-6 py-12 text-center space-y-3">
                  <Package size={28} className="mx-auto text-orange-300/80" />
                  <div className="space-y-1">
                    <h3 className="text-sm font-semibold text-zinc-100">
                      {authorCollectionsList.length > 0
                        ? "No collections match your search"
                        : "Build & Export Nexus Mod Collections"}
                    </h3>
                    <p className="text-xs text-zinc-400 max-w-md mx-auto">
                      Create a Nexus Mod Collection from scratch or seed one from any Series — set load-order phases, optional flags, install notes, export <code className="text-orange-200">collection.json</code> bundles, or push via Nexus v3.
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center justify-center gap-2">
                    <button
                      type="button"
                      onClick={() => setNewCollectionOpen(true)}
                      className="inline-flex h-9 items-center gap-1.5 rounded-xl bg-orange-400 hover:bg-orange-300 text-zinc-950 font-semibold px-4 text-xs"
                    >
                      <Plus size={13} /> New Collection
                    </button>
                    {authorSeriesList.length > 0 && (
                      <button
                        type="button"
                        onClick={() => {
                          const col = createAuthorCollectionFromSeries(authorSeriesList[0]);
                          openCollectionEditor(col.id);
                        }}
                        className="inline-flex h-9 items-center gap-1.5 rounded-xl border border-purple-400/35 bg-purple-500/15 hover:bg-purple-500/25 text-purple-100 font-semibold px-3.5 text-xs"
                      >
                        <Layers size={13} /> Seed from “{authorSeriesList[0].name}”
                      </button>
                    )}
                  </div>
                </div>
              ) : (
                <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-3">
                  {filteredCollections.map((col) => {
                    const cMods = col.mods
                      .map((e) => modsByKeyMap.get(e.modKey))
                      .filter((x): x is UnifiedModEntry => Boolean(x));
                    const leadThumb =
                      col.iconUrl || cMods.find((x) => x.thumbnailUrl)?.thumbnailUrl || null;
                    const nexusCount = cMods.filter((x) => Boolean(x.nexusModId)).length;
                    const colMenuProps = itemMenu(
                      col.name,
                      [
                        {
                          label: "Edit Collection",
                          icon: Package,
                          run: () => openCollectionEditor(col.id),
                        },
                        col.nexusCollectionId
                          ? {
                              label: "Open on Nexus Collections",
                              icon: ExternalLink,
                              run: () =>
                                openLink(
                                  `https://next.nexusmods.com/runescapedragonwilds/collections/${col.nexusCollectionId}`
                                ),
                            }
                          : false,
                        {
                          label: "Delete Collection",
                          icon: Trash2,
                          danger: true,
                          dividerBefore: true,
                          run: async () => {
                            const ok = await confirmDialog(
                              `Delete collection "${col.name}" from Sync? Nothing on Nexus Mods will be deleted.`,
                              { title: `Delete "${col.name}"?`, kind: "warning", okLabel: "Delete collection" }
                            );
                            if (ok) deleteAuthorCollection(col.id);
                          },
                        },
                      ]
                    );

                    return (
                      <div
                        key={col.id}
                        role="button"
                        tabIndex={0}
                        {...colMenuProps}
                        onClick={() => openCollectionEditor(col.id)}
                        onKeyDown={(e) => {
                          colMenuProps.onKeyDown(e);
                          if (
                            !e.defaultPrevented &&
                            (e.key === "Enter" || e.key === " ") &&
                            e.target === e.currentTarget
                          ) {
                            e.preventDefault();
                            openCollectionEditor(col.id);
                          }
                        }}
                        className="group relative isolate overflow-hidden cursor-pointer text-left rounded-2xl border border-orange-400/20 bg-zinc-950/75 hover:border-orange-400/55 hover:bg-zinc-900/90 focus:outline-none focus:border-orange-400/60 p-3.5 flex items-center gap-3.5 transition-all"
                      >
                        {leadThumb && (
                          <>
                            <img
                              src={leadThumb}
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
                        {leadThumb ? (
                          <img
                            src={leadThumb}
                            alt=""
                            className="relative z-[1] w-14 h-14 rounded-xl object-cover border border-orange-400/35 shadow-sm shrink-0 bg-zinc-950 group-hover:border-orange-300/60 transition-colors"
                          />
                        ) : (
                          <div className="relative z-[1] w-14 h-14 rounded-xl border border-orange-400/30 bg-orange-500/15 flex items-center justify-center text-orange-200 shrink-0">
                            <Package size={20} />
                          </div>
                        )}

                        <div className="relative z-[1] min-w-0 flex-1 space-y-1.5">
                          <div className="flex items-start justify-between gap-1.5">
                            <span className="text-[13px] font-semibold text-zinc-100 group-hover:text-orange-100 truncate">
                              {col.name}
                            </span>
                            <span className="inline-flex items-center gap-0.5 shrink-0 text-[10.5px] font-medium text-zinc-500 group-hover:text-orange-200 transition-colors">
                              <MoreActions name={col.name} />
                              <ArrowRight
                                size={13}
                                className="opacity-50 group-hover:opacity-100 group-hover:translate-x-0.5 transition-all"
                              />
                            </span>
                          </div>

                          <div className="flex items-center gap-1.5 flex-wrap">
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[10px] font-semibold bg-orange-500/20 text-orange-200 border border-orange-400/35">
                              <Package size={9.5} />
                              {col.nexusCollectionId
                                ? `NX #${col.nexusCollectionId}`
                                : "Local Collection"}
                            </span>
                            <span className="px-1.5 py-0.5 rounded-md text-[10px] font-medium bg-white/[.07] text-zinc-300 border border-white/[.08]">
                              {nexusCount}/{cMods.length} mods
                            </span>
                            {cMods.slice(0, 4).filter((x) => x.thumbnailUrl).length > 0 && (
                              <span className="inline-flex items-center -space-x-1.5 ml-0.5">
                                {cMods
                                  .filter((x) => x.thumbnailUrl)
                                  .slice(0, 4)
                                  .map((x) => (
                                    <img
                                      key={x.key}
                                      src={x.thumbnailUrl!}
                                      alt=""
                                      className="w-4 h-4 rounded-full object-cover ring-1 ring-zinc-950"
                                    />
                                  ))}
                              </span>
                            )}
                          </div>

                          <div className="text-[10px] text-zinc-400 truncate">
                            {col.summary?.trim() || "Click to edit metadata, mod phases, export .zip, or push to Nexus v3."}
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )
            ) : filteredMods.length === 0 ? (
              <div className="rounded-2xl border border-dashed border-white/[.12] bg-zinc-950/35 px-6 py-12 text-center space-y-3">
                <LayoutTemplate size={26} className="mx-auto text-amber-300/80" />
                <div className="space-y-1">
                  <h3 className="text-sm font-semibold text-zinc-100">
                    {loadingList && unifiedMods.length === 0
                      ? "Loading your mods…"
                      : unifiedMods.length > 0
                        ? "No mods match the current filters"
                        : "No mods found"}
                  </h3>
                  <p className="text-xs text-zinc-400 max-w-md mx-auto">
                    {loadingList && unifiedMods.length === 0
                      ? "Fetching your Nexus Mods & linked CurseForge projects."
                      : unifiedMods.length > 0
                        ? "Try switching status or storefront filters, or clear your search to see all your mods."
                        : "Start a guided New Mod walkthrough, clear your filter, or connect your Nexus / CurseForge accounts."}
                  </p>
                </div>
                {!(loadingList && unifiedMods.length === 0) && (
                  <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
                    {unifiedMods.length > 0 ? (
                      <button
                        type="button"
                        className={BTN_PRIMARY}
                        onClick={() => {
                          setRailFilter("all");
                          setStatusFilter("all");
                          setCategoryFilter("all");
                          setModSearch("");
                        }}
                      >
                        Clear filters
                      </button>
                    ) : (
                      <button
                        type="button"
                        className={BTN_PRIMARY}
                        onClick={() => setNewModWizardOpen(true)}
                      >
                        <Plus size={12.5} /> New Mod Walkthrough
                      </button>
                    )}
                    {!status?.nexusConfigured && onOpenSettingsAccounts && (
                      <button type="button" className={BTN} onClick={onOpenSettingsAccounts}>
                        Connect Accounts
                      </button>
                    )}
                  </div>
                )}
              </div>
            ) : (
              <>
                <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-3">
                  {pagedMods.map((m) => {
                    const modHasDraft =
                      (m.key === selectedKey && (hasLocalDraft || draftDirty)) ||
                      (draftRevision >= 0 && hasStoredDraftForMod(m.key));
                    const stagedUpload =
                      m.key === selectedKey && (fileQueue.length > 0 || uploadDraftSavedAt !== null)
                        ? {
                            queuedCount: fileQueue.filter((q) => q.status !== "done").length,
                            hasChangelog: changelog.trim().length > 0,
                            hasArchive: archivePath.trim().length > 0,
                          }
                        : draftRevision >= 0
                          ? getStagedUploadDraftSummary(m.key)
                          : null;
                    const hasNexusStore = Boolean(m.nexusModId || m.nexusV3Id);
                    const hasCfStore = Boolean(m.curseforgeProjectId);
                    const openBugs = m.nexusMod?.openBugCount ?? 0;
                    const stagedHasAny = Boolean(
                      stagedUpload &&
                        (stagedUpload.queuedCount > 0 ||
                          stagedUpload.hasChangelog ||
                          stagedUpload.hasArchive)
                    );
                    const modDomain = m.nexusDomain || "runescapedragonwilds";
                    const nexusLiveUrl =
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
                    const boardInfo = m.nexusModId
                      ? buildModCommentsUrl({
                          nexusModId: m.nexusModId,
                          domain: modDomain,
                        })
                      : null;
                    const followingBoard = boardInfo
                      ? followedBoards.some((b) => b.id === boardInfo.id)
                      : false;
                    const normalizedStatus = (m.status || "").toLowerCase();
                    const modSeriesTags = getSeriesForMod(authorSeriesList, m.key);

                    const cardMenuProps = itemMenu(m.name, [
                      {
                        label: "Edit Mod Page",
                        icon: LayoutTemplate,
                        run: () => openModInEditor(m.key, "page"),
                      },
                      {
                        label: "Upload & Manage Files",
                        icon: UploadCloud,
                        run: () => openModInEditor(m.key, "publish"),
                      },
                      hasNexusStore && {
                        label:
                          openBugs > 0 ? `View Open Bugs (${openBugs})` : "View Bug Reports",
                        icon: Bug,
                        run: () => openModInEditor(m.key, "bugs"),
                      },
                      hasNexusStore && {
                        label: "Changelogs",
                        icon: History,
                        run: () => openModInEditor(m.key, "changelogs"),
                      },
                      {
                        label: "Images & Videos",
                        icon: ImageIcon,
                        run: () => openModInEditor(m.key, "gallery"),
                      },
                      {
                        label: "Ask AI About This Mod",
                        icon: Sparkles,
                        run: () => {
                          openModInEditor(m.key, "page");
                          setAiDrawerOpen(true);
                        },
                      },
                      ...authorSeriesList.slice(0, 5).map((s, sIdx) => {
                        const inSeries = s.modKeys.includes(m.key);
                        return {
                          label: inSeries
                            ? `Remove from Series: ${s.name}`
                            : `Tag to Series: ${s.name}`,
                          icon: inSeries ? Check : Layers,
                          dividerBefore: sIdx === 0,
                          run: () => {
                            const { included } = toggleModInSeries(s.id, m.key);
                            setInventoryNotice({
                              text: included
                                ? `Tagged “${m.name}” into Series “${s.name}”.`
                                : `Removed “${m.name}” from Series “${s.name}”.`,
                            });
                          },
                        };
                      }),
                      {
                        label:
                          modSeriesTags.length > 0
                            ? `Batch Update “${modSeriesTags[0].name}” Series…`
                            : "Tag to New Series / Batch Updater…",
                        icon: Layers,
                        dividerBefore: authorSeriesList.length === 0,
                        run: () => {
                          if (modSeriesTags.length > 0) {
                            openSeriesEditor(modSeriesTags[0].id);
                          } else {
                            const suggested = m.name.split(/[-–—(:]/)[0]?.trim() || "My Series";
                            const entered = window.prompt(
                              `Enter a Series name to tag “${m.name}” into (e.g. Settings Menu, Building Kit):`,
                              suggested
                            );
                            if (entered && entered.trim()) {
                              const created = createAuthorSeries(entered.trim(), [m.key]);
                              setInventoryNotice({
                                text: `Tagged “${m.name}” into Series “${created.name}”. Switch to purple Series to batch-update all mods in it.`,
                              });
                            }
                          }
                        },
                      },
                      hasNexusStore && {
                        label:
                          normalizedStatus === "hidden"
                            ? "Unhide Mod on Nexus…"
                            : normalizedStatus === "not_published" ||
                                normalizedStatus === "unpublished"
                              ? "Publish Draft on Nexus…"
                              : "Hide Mod on Nexus…",
                        icon: normalizedStatus === "hidden" || normalizedStatus === "not_published" ? Eye : EyeOff,
                        dividerBefore: true,
                        run: () =>
                          handleNexusVisibilityAction(
                            m,
                            normalizedStatus === "hidden"
                              ? "unhide"
                              : normalizedStatus === "not_published" ||
                                  normalizedStatus === "unpublished"
                                ? "publish"
                                : "hide"
                          ),
                      },
                      nexusLiveUrl
                        ? {
                            label: "Open Live Nexus Page",
                            icon: ExternalLink,
                            run: () => openLink(nexusLiveUrl),
                          }
                        : false,
                      nexusEditUrl
                        ? {
                            label: "Edit on Nexus Web",
                            icon: ExternalLink,
                            run: () => openLink(nexusEditUrl),
                          }
                        : false,
                      cfUrl
                        ? {
                            label: "Open CurseForge Project",
                            icon: ExternalLink,
                            dividerBefore: !hasNexusStore,
                            run: () => openLink(cfUrl),
                          }
                        : false,
                      boardInfo
                        ? {
                            label: followingBoard
                              ? "Unfollow Comment Board"
                              : "Follow Comment Board",
                            icon: followingBoard ? BellRing : Bell,
                            run: () => {
                              const nowFollowing = toggleFollowModBoard({
                                ...boardInfo,
                                name: m.name,
                                author: status?.nexusUsername ?? null,
                                isOwnMod: true,
                              });
                              setInventoryNotice({
                                text: nowFollowing
                                  ? `Following “${m.name}” comment board in Notifications.`
                                  : `Unfollowed “${m.name}” comment board.`,
                              });
                            },
                          }
                        : false,
                      (nexusLiveUrl || cfUrl)
                        ? {
                            label: "Copy Mod URL",
                            icon: Copy,
                            run: () => {
                              void navigator.clipboard.writeText(nexusLiveUrl || cfUrl || "");
                              setInventoryNotice({ text: `Copied link for “${m.name}”.` });
                            },
                          }
                        : false,
                      (modHasDraft || stagedHasAny) && {
                        label: "Discard Local Drafts",
                        icon: RotateCcw,
                        dividerBefore: true,
                        run: () => void handleDiscardModDraftsFromList(m),
                      },
                      hasNexusStore && m.link
                        ? {
                            label: "Unlink CurseForge / Local Link",
                            icon: Unlink,
                            dividerBefore: !(modHasDraft || stagedHasAny),
                            run: () => void handleDeleteOrUnlinkModFromList(m, "unlink"),
                          }
                        : false,
                      !hasNexusStore
                        ? {
                            label: "Delete Project from Sync",
                            icon: Trash2,
                            danger: true,
                            dividerBefore: !(modHasDraft || stagedHasAny),
                            run: () => void handleDeleteOrUnlinkModFromList(m, "delete-local"),
                          }
                        : {
                            label: "Delete / Archive on Nexus…",
                            icon: Trash2,
                            danger: true,
                            dividerBefore: !(modHasDraft || stagedHasAny) && !m.link,
                            run: () => void handleDeleteOrUnlinkModFromList(m, "nexus-delete"),
                          },
                    ]);

                    return (
                      <div
                        key={m.key}
                        role="button"
                        tabIndex={0}
                        data-item-menu={cardMenuProps["data-item-menu"]}
                        onContextMenu={cardMenuProps.onContextMenu}
                        onClick={() => openModInEditor(m.key)}
                        onKeyDown={(e) => {
                          cardMenuProps.onKeyDown(e);
                          if (
                            !e.defaultPrevented &&
                            (e.key === "Enter" || e.key === " ") &&
                            e.target === e.currentTarget
                          ) {
                            e.preventDefault();
                            openModInEditor(m.key);
                          }
                        }}
                        className="group relative isolate overflow-hidden cursor-pointer text-left rounded-2xl border border-white/[.08] bg-zinc-950/75 hover:border-amber-300/45 hover:bg-zinc-900/90 focus:outline-none focus:border-amber-300/60 p-3.5 flex items-center gap-3.5 transition-all"
                      >
                        {m.thumbnailUrl && (
                          <>
                            <img
                              src={m.thumbnailUrl}
                              alt=""
                              aria-hidden="true"
                              loading="lazy"
                              className="pointer-events-none select-none absolute inset-0 h-full w-full object-cover object-center opacity-[0.20] group-hover:opacity-[0.30] group-hover:scale-[1.03] transition-all duration-300"
                            />
                            <div
                              aria-hidden="true"
                              className="pointer-events-none absolute inset-0 bg-gradient-to-r from-zinc-950/92 via-zinc-950/75 to-zinc-950/45"
                            />
                          </>
                        )}
                        {m.thumbnailUrl ? (
                          <img
                            src={m.thumbnailUrl}
                            alt=""
                            className="relative z-10 w-14 h-14 rounded-xl object-cover border border-white/15 shadow-sm shrink-0 bg-zinc-950 group-hover:border-amber-300/40 transition-colors"
                          />
                        ) : (
                          <div className="relative z-10 w-14 h-14 rounded-xl border border-white/10 bg-zinc-900 flex items-center justify-center text-zinc-500 shrink-0">
                            <ImageIcon size={18} />
                          </div>
                        )}

                        <div className="relative z-10 min-w-0 flex-1 space-y-1.5">
                          <div className="flex items-start justify-between gap-1.5">
                            <span className="text-[13px] font-semibold text-zinc-100 group-hover:text-amber-100 truncate">
                              {m.name}
                            </span>
                            <span className="inline-flex items-center gap-0.5 shrink-0 text-[10.5px] font-medium text-zinc-500 group-hover:text-amber-200 transition-colors">
                              {modHasDraft && (
                                <span
                                  className="w-2 h-2 rounded-full bg-amber-300 mr-1"
                                  title="Uncommitted local draft saved"
                                />
                              )}
                              <MoreActions name={m.name} />
                              <ArrowRight
                                size={13}
                                className="opacity-50 group-hover:opacity-100 group-hover:translate-x-0.5 transition-all"
                              />
                            </span>
                          </div>

                          <div className="flex items-center gap-1.5 flex-wrap">
                            {hasNexusStore && (
                              <span
                                className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[10px] font-semibold bg-amber-400/15 text-amber-200 border border-amber-400/25"
                                title={
                                  m.status === "not_published"
                                    ? "Nexus Mods (Unreleased Draft)"
                                    : "Published on Nexus Mods"
                                }
                              >
                                <ProviderBadge provider="nexus" iconOnly />
                                {m.nexusModId ? `#${m.nexusModId}` : "Nexus"}
                              </span>
                            )}
                            {hasCfStore && (
                              <span
                                className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[10px] font-semibold bg-orange-500/15 text-orange-200 border border-orange-400/25"
                                title="Linked on CurseForge"
                              >
                                <ProviderBadge provider="curseforge" iconOnly />
                                #{m.curseforgeProjectId}
                              </span>
                            )}
                            {Boolean(m.githubRepo) && (
                              <span
                                className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[10px] font-semibold bg-zinc-800/90 text-zinc-100 border border-white/20"
                                title={`Linked GitHub repo: ${m.githubRepo}`}
                              >
                                <ProviderBadge provider="github" iconOnly />
                                GitHub
                              </span>
                            )}
                            {!hasNexusStore && !hasCfStore && !m.githubRepo && (
                              <span className="px-2 py-0.5 rounded-md text-[10px] font-medium bg-white/[.07] text-zinc-400 border border-white/[.08]">
                                Local Project
                              </span>
                            )}
                            {modSeriesTags.map((s) => (
                              <button
                                key={s.id}
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  openSeriesEditor(s.id);
                                }}
                                className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md text-[10px] font-medium bg-purple-500/18 hover:bg-purple-500/30 text-purple-200 border border-purple-400/35 transition-colors"
                                title={`Open Series: ${s.name} (${s.modKeys.length} mods)`}
                              >
                                {s.iconUrl ? (
                                  <img
                                    src={s.iconUrl}
                                    alt=""
                                    className="w-3.5 h-3.5 rounded-[3px] object-cover shrink-0"
                                  />
                                ) : (
                                  <Layers size={9.5} />
                                )}
                                {s.name}
                              </button>
                            ))}
                          </div>

                          <div className="flex items-center gap-1.5 flex-wrap text-[10px]">
                            {m.status === "not_published" ? (
                              <span className="px-1.5 py-0.2 rounded bg-zinc-500/20 text-zinc-300 border border-white/[.08]">
                                Draft
                              </span>
                            ) : m.status === "hidden" ? (
                              <span className="px-1.5 py-0.2 rounded bg-violet-500/20 text-violet-200 border border-violet-400/25">
                                Hidden
                              </span>
                            ) : hasNexusStore ? (
                              <span className="text-emerald-300/85">Published</span>
                            ) : null}
                            {m.nexusMod?.categoryName && (
                              <span className="text-zinc-400 truncate max-w-[100px]">
                                · {m.nexusMod.categoryName}
                              </span>
                            )}
                            {(m.nexusMod?.downloads ?? 0) > 0 && (
                              <span className="text-zinc-400 inline-flex items-center gap-0.5">
                                · <Download size={9.5} className="text-emerald-400/80" />
                                {m.nexusMod!.downloads!.toLocaleString()}
                              </span>
                            )}
                            {(m.nexusMod?.endorsements ?? 0) > 0 && (
                              <span className="text-zinc-400 inline-flex items-center gap-0.5">
                                · <ThumbsUp size={9.5} className="text-amber-300/80" />
                                {m.nexusMod!.endorsements!.toLocaleString()}
                              </span>
                            )}
                            {openBugs > 0 && (
                              <span className="px-1.5 py-0.2 rounded bg-rose-500/15 text-rose-300 border border-rose-400/25">
                                {openBugs} bug{openBugs === 1 ? "" : "s"}
                              </span>
                            )}
                            {stagedUpload && stagedUpload.queuedCount > 0 && (
                              <span
                                className="inline-flex items-center gap-1 px-1.5 py-0.2 rounded bg-zinc-500/20 text-zinc-300 border border-white/15"
                                title={`${stagedUpload.queuedCount} staged upload${stagedUpload.queuedCount === 1 ? "" : "s"} queued`}
                              >
                                <CheckCircle2 size={10} className="text-zinc-400" />
                                {stagedUpload.queuedCount} staged
                              </span>
                            )}
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>

                {/* Pagination Footer */}
                <div className="flex flex-wrap items-center justify-between gap-3 pt-3 border-t border-white/[.07] text-xs">
                  <span className="text-[11.5px] text-zinc-400">
                    Showing{" "}
                    <strong className="text-zinc-200">
                      {(safeInventoryPage - 1) * INVENTORY_PAGE_SIZE + 1}
                    </strong>
                    –
                    <strong className="text-zinc-200">
                      {Math.min(safeInventoryPage * INVENTORY_PAGE_SIZE, filteredMods.length)}
                    </strong>{" "}
                    of <strong className="text-zinc-200">{filteredMods.length}</strong> mod
                    {filteredMods.length === 1 ? "" : "s"}
                  </span>

                  {totalInventoryPages > 1 && (
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        disabled={safeInventoryPage <= 1}
                        onClick={() => setInventoryPage((p) => Math.max(1, p - 1))}
                        className="inline-flex h-8 items-center gap-1 rounded-lg border border-white/[.09] bg-white/[.03] hover:bg-white/[.08] px-2.5 text-[11.5px] text-zinc-300 disabled:opacity-35 transition-colors"
                      >
                        <ChevronLeft size={13} /> Prev
                      </button>
                      {inventoryPageNumbers.map((entry, idx) =>
                        entry === "ellipsis" ? (
                          <span key={`el-${idx}`} className="px-1.5 text-zinc-500">
                            …
                          </span>
                        ) : (
                          <button
                            key={entry}
                            type="button"
                            onClick={() => setInventoryPage(entry)}
                            className={`inline-flex h-8 min-w-[2rem] items-center justify-center rounded-lg px-2 text-xs font-semibold border transition-colors ${
                              entry === safeInventoryPage
                                ? "border-amber-300/45 bg-amber-300/20 text-amber-100"
                                : "border-white/[.08] bg-white/[.02] text-zinc-400 hover:bg-white/[.07] hover:text-zinc-100"
                            }`}
                          >
                            {entry}
                          </button>
                        )
                      )}
                      <button
                        type="button"
                        disabled={safeInventoryPage >= totalInventoryPages}
                        onClick={() =>
                          setInventoryPage((p) => Math.min(totalInventoryPages, p + 1))
                        }
                        className="inline-flex h-8 items-center gap-1 rounded-lg border border-white/[.09] bg-white/[.03] hover:bg-white/[.08] px-2.5 text-[11.5px] text-zinc-300 disabled:opacity-35 transition-colors"
                      >
                        Next <ChevronRight size={13} />
                      </button>
                    </div>
                  )}
                </div>
              </>
            )}
          </section>
        ) : managementView === "series-editor" ? (
          /* ==================== VIEW 2B: DEDICATED FULL-WIDTH SERIES EDITOR ==================== */
          <AuthorSeriesWorkspace
            mode="series"
            activeId={activeSeriesId}
            allMods={unifiedMods}
            authorName={status?.nexusUsername || ""}
            onSelectId={(id) => setActiveSeriesId(id)}
            onBack={() => {
              setInventorySection("series");
              setManagementView("inventory");
            }}
            onOpenCollection={(colId) => openCollectionEditor(colId)}
            onCompleted={() => {
              void refreshAll(onlyDragonwilds);
            }}
          />
        ) : managementView === "collection-editor" ? (
          /* ==================== VIEW 2C: DEDICATED FULL-WIDTH COLLECTION EDITOR ==================== */
          <AuthorSeriesWorkspace
            mode="collection"
            activeId={activeCollectionId}
            allMods={unifiedMods}
            authorName={status?.nexusUsername || ""}
            onSelectId={(id) => setActiveCollectionId(id)}
            onBack={() => {
              setInventorySection("collections");
              setManagementView("inventory");
            }}
            onCompleted={() => {
              void refreshAll(onlyDragonwilds);
            }}
          />
        ) : (
          /* ==================== VIEW 2: DEDICATED FULL-WIDTH MOD EDITOR ==================== */
          <div className="min-w-0 space-y-4">
            {/* Slim Editor Back Bar */}
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2 min-w-0">
                <button
                  type="button"
                  onClick={returnToMyMods}
                  className="inline-flex h-8 items-center gap-1.5 rounded-xl border border-white/[.1] bg-zinc-900/80 hover:bg-white/[.08] px-3 text-xs font-semibold text-zinc-100 transition-colors"
                >
                  <ArrowLeft size={13} /> My Mods
                </button>
                {unifiedMods.length > 1 && (
                  <select
                    aria-label="Quick switch mod"
                    value={selectedKey}
                    onChange={(e) => {
                      if (e.target.value) switchActiveModSafely(e.target.value);
                    }}
                    className="h-8 max-w-[260px] rounded-xl border border-white/[.09] bg-zinc-950/75 px-2.5 text-xs text-zinc-200 focus:outline-none focus:border-amber-300/40 cursor-pointer"
                  >
                    {unifiedMods.map((m) => (
                      <option key={m.key} value={m.key} className="bg-zinc-950 text-zinc-100">
                        {m.name}
                        {m.nexusModId ? ` (NX #${m.nexusModId})` : ""}
                        {m.curseforgeProjectId ? ` (CF #${m.curseforgeProjectId})` : ""}
                      </option>
                    ))}
                  </select>
                )}
              </div>

              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={toggleEditorBanner}
                  className={BTN}
                  title={
                    editorBannerCollapsed
                      ? "Expand mod banner header"
                      : "Collapse mod banner header for more editing room"
                  }
                >
                  {editorBannerCollapsed ? <ChevronDown size={12} /> : <ChevronUp size={12} />}
                  {editorBannerCollapsed ? "Show Banner" : "Hide Banner"}
                </button>
                <button
                  type="button"
                  className={BTN}
                  onClick={() => setNewModWizardOpen(true)}
                >
                  <Plus size={12} /> New Mod
                </button>
                <button
                  type="button"
                  onClick={() => setShowTokens((v) => !v)}
                  className={`inline-flex h-8 items-center justify-center gap-1.5 rounded-xl px-2.5 text-xs font-medium border whitespace-nowrap ${
                    showTokens
                      ? "border-amber-300/35 bg-amber-300/[.14] text-amber-100"
                      : "border-white/[.08] bg-white/[.04] hover:bg-white/[.08] text-zinc-300"
                  }`}
                  title="Manage Nexus Mods, CurseForge, GitHub, and YouTube Studio connections"
                >
                  <KeyRound size={12} /> {connectedAccountsCount}/4
                </button>
              </div>
            </div>

            {!activeMod ? (
              <section className={`${CARD} py-12 text-center space-y-3`}>
                <LayoutTemplate size={28} className="mx-auto text-amber-300" />
                <h2 className="text-base font-semibold text-zinc-100">
                  No mod selected
                </h2>
                <div className="flex justify-center gap-2">
                  <button type="button" className={BTN} onClick={returnToMyMods}>
                    <ArrowLeft size={13} /> Back to My Mods
                  </button>
                  <button
                    type="button"
                    className={BTN_PRIMARY}
                    onClick={() => setNewModWizardOpen(true)}
                  >
                    <Plus size={13} /> New Mod Walkthrough
                  </button>
                </div>
              </section>
            ) : (
            <>
              {/* Active Mod Nexus-Parity Hero Header + 6 Nexus Tabs */}
              <section className="rounded-xl border border-white/10 bg-zinc-900/90 overflow-hidden shadow-lg">
                {/* Collapsible Nexus-style Top Hero Bar with subtle fainted banner backdrop */}
                {!editorBannerCollapsed && (
                <div className="group relative isolate overflow-hidden px-4 py-3 bg-zinc-950/75 [&>*:not([data-banner-bg])]:relative [&>*:not([data-banner-bg])]:z-[1]">
                  <ModBannerBackdrop
                    directUrl={
                      activeMod.thumbnailUrl ||
                      nexusDetails?.primaryImage?.url ||
                      cfDetails?.logoUrl ||
                      null
                    }
                    variant="row"
                  />
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div className="flex items-center gap-3 min-w-0">
                      {activeMod.thumbnailUrl || nexusDetails?.primaryImage?.url || cfDetails?.logoUrl ? (
                        <img
                          src={activeMod.thumbnailUrl || nexusDetails?.primaryImage?.url || cfDetails?.logoUrl || ""}
                          alt=""
                          className="w-12 h-12 rounded-lg object-cover border border-white/15 shrink-0 bg-zinc-950 shadow-sm"
                        />
                      ) : (
                        <div className="w-12 h-12 rounded-lg border border-white/15 bg-zinc-950 flex items-center justify-center text-zinc-600 shrink-0">
                          <Package size={20} />
                        </div>
                      )}
                      <div className="min-w-0 space-y-0.5">
                        <div className="flex items-center gap-2 flex-wrap">
                          <h2 className="text-sm font-bold text-zinc-50 tracking-tight truncate">
                            {nexusModName.trim() || activeMod.name}
                          </h2>
                          {renderModStatusPill(nexusDetails?.status || activeMod.status)}
                          {(nexusDetails?.version || version) && (
                            <span className="px-1.5 py-0.5 rounded text-[10px] font-mono bg-white/[.06] border border-white/10 text-zinc-200">
                              v{nexusDetails?.version || version}
                            </span>
                          )}
                          {nexusDetails?.categoryName && (
                            <span className="text-[10.5px] text-zinc-400">
                              {nexusDetails.categoryName}
                            </span>
                          )}
                        </div>

                        <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-[11px] text-zinc-400">
                          {nexusDetails?.author && (
                            <span>
                              By <strong className="text-emerald-300">{nexusDetails.author}</strong>
                            </span>
                          )}
                          {activeMod.nexusModId ? (
                            <span className="text-amber-300 font-medium">
                              NX #{activeMod.nexusModId}
                            </span>
                          ) : (
                            <span>No Nexus ID</span>
                          )}
                          {activeMod.curseforgeProjectId ? (
                            <span className="text-orange-300 font-medium">
                              CF #{activeMod.curseforgeProjectId}
                            </span>
                          ) : (
                            <button
                              type="button"
                              className="text-orange-300/90 hover:underline"
                              onClick={() => setWorkspaceTab("links")}
                            >
                              + Link CF
                            </button>
                          )}
                          {nexusDetails && (
                            <>
                              <span className="text-zinc-700">·</span>
                              <span className="inline-flex items-center gap-1 text-zinc-300" title="Endorsements">
                                <ThumbsUp size={10.5} className="text-amber-300" />
                                {nexusDetails.endorsements.toLocaleString()}
                              </span>
                              <span className="inline-flex items-center gap-1 text-zinc-300" title="Unique Downloads">
                                <Users size={10.5} className="text-sky-300" />
                                {nexusDetails.uniqueDownloads.toLocaleString()}
                              </span>
                              <span className="inline-flex items-center gap-1 text-zinc-300" title="Total Downloads">
                                <Download size={10.5} className="text-emerald-300" />
                                {nexusDetails.downloads.toLocaleString()}
                              </span>
                            </>
                          )}
                          <span className="text-zinc-700">·</span>
                          <span
                            className="inline-flex items-center gap-1 text-[10.5px] text-zinc-400"
                            title={`Nexus & CurseForge server time (UTC) vs your local time (${serverClock.localTzLabel}, ${serverClock.offsetLabel})`}
                          >
                            <Clock size={10.5} className="text-amber-300" />
                            <span className="text-amber-200/90 font-medium">
                              {serverClock.utcTime}
                            </span>
                            <span>/ Local {serverClock.localTime}</span>
                          </span>
                        </div>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        onClick={() => setAiDrawerOpen((v) => !v)}
                        className={`inline-flex h-8 items-center justify-center gap-1.5 rounded-xl px-3 text-xs font-semibold border whitespace-nowrap transition-colors ${
                          aiDrawerOpen
                            ? "bg-amber-300 text-zinc-950 border-amber-300"
                            : "bg-amber-300/[.14] hover:bg-amber-300/[.22] border-amber-300/30 text-amber-100"
                        }`}
                        title="Open docked AI Page Editor with live access to edit this mod directly"
                      >
                        <Sparkles size={12} /> Ask AI
                      </button>
                      {activeMod.nexusMod && (
                        <>
                          {(() => {
                            const boardInfo = buildModCommentsUrl({
                              nexusModId: activeMod.nexusModId,
                              domain: activeMod.nexusDomain,
                            });
                            if (!boardInfo) return null;
                            const following = followedBoards.some((b) => b.id === boardInfo.id);
                            return (
                              <button
                                type="button"
                                className={
                                  following
                                    ? "inline-flex h-8 w-8 items-center justify-center rounded-xl border border-amber-300/35 bg-amber-300/[.14] text-amber-200 hover:bg-amber-300/[.22]"
                                    : "inline-flex h-8 w-8 items-center justify-center rounded-xl border border-white/[.08] bg-white/[.04] hover:bg-white/[.08] text-zinc-300"
                                }
                                title={
                                  following
                                    ? "Following this mod's board & notifications (click to unfollow)"
                                    : "Follow this mod's board for post/bug/reply notifications"
                                }
                                aria-label={following ? "Unfollow mod board" : "Follow mod board"}
                                onClick={() => {
                                  const nowFollowing = toggleFollowModBoard({
                                    ...boardInfo,
                                    name: activeMod.name,
                                    author: nexusDetails?.author ?? status?.nexusUsername ?? null,
                                    isOwnMod: true,
                                  });
                                  setPageNotice(
                                    nowFollowing
                                      ? `Following "${activeMod.name}" board in Notifications.`
                                      : `Unfollowed "${activeMod.name}" board.`
                                  );
                                }}
                              >
                                {following ? <BellRing size={13} /> : <Bell size={13} />}
                              </button>
                            );
                          })()}
                          <button
                            type="button"
                            className="inline-flex h-8 w-8 items-center justify-center rounded-xl border border-white/[.08] bg-white/[.04] hover:bg-white/[.08] text-zinc-300"
                            onClick={() => openLink(`${activeMod.nexusMod!.pageUrl}?tab=posts`)}
                            title="Open Nexus Mods Posts / Comments board"
                            aria-label="Open Nexus posts"
                          >
                            <MessageSquare size={13} />
                          </button>
                          <button
                            type="button"
                            className={BTN}
                            onClick={() => openLink(activeMod.nexusMod!.editUrl)}
                            title="Open Nexus Mods Edit Page"
                          >
                            <ExternalLink size={12} /> Nexus Edit
                          </button>
                          <button
                            type="button"
                            className={BTN}
                            onClick={() => openLink(activeMod.nexusMod!.pageUrl)}
                            title="Open live public Nexus page"
                          >
                            <ExternalLink size={12} /> Live
                          </button>
                        </>
                      )}
                      {activeMod.curseforgeProjectId && (
                        <button
                          type="button"
                          className={BTN}
                          onClick={() => openLink(cfEditDescUrl)}
                        >
                          <ExternalLink size={12} /> CurseForge
                        </button>
                      )}
                    </div>
                  </div>
                </div>
                )}

                {/* Clean 6-Tab Mod Bar (Single Row — no extra wrapped clock row!) */}
                <div className={`flex flex-wrap items-center gap-1 px-3 py-1.5 bg-black/30 ${editorBannerCollapsed ? "" : "border-t border-white/10"}`}>
                    {(
                      [
                        { id: "page", label: "Description", icon: LayoutTemplate, badge: null, title: undefined },
                        {
                          id: "publish",
                          label: "Files",
                          icon: UploadCloud,
                          badge:
                            nexusSlots.length > 0
                              ? String(partitionedSlots.active.length)
                              : null,
                          title:
                            nexusSlots.length > 0
                              ? `${partitionedSlots.active.length} active · ${partitionedSlots.old.length} old · ${partitionedSlots.archived.length + partitionedSlots.removed.length} archived/removed`
                              : undefined,
                        },
                        {
                          id: "gallery",
                          label: "Images & Videos",
                          icon: ImageIcon,
                          badge: String(
                            nexusGallery.length +
                              cfGallery.length +
                              stagedMedia.length +
                              pageExtras.videos.length
                          ),
                          title: undefined,
                        },
                        {
                          id: "changelogs",
                          label: "Changelogs",
                          icon: History,
                          badge: changelogs.length > 0 ? String(changelogs.length) : null,
                          title: undefined,
                        },
                        {
                          id: "bugs",
                          label: "Bugs",
                          icon: Bug,
                          badge:
                            (activeMod.nexusMod?.openBugCount ?? modBugs.length) > 0
                              ? String(activeMod.nexusMod?.openBugCount ?? modBugs.length)
                              : null,
                          title: undefined,
                        },
                        { id: "links", label: "Permissions & Links", icon: Shield, badge: null, title: undefined },
                      ] as const
                    ).map(({ id, label, icon: Icon, badge, title }) => (
                      <button
                        key={id}
                        type="button"
                        title={title}
                        onClick={() => setWorkspaceTab(id)}
                        className={`inline-flex h-8 items-center justify-center gap-1.5 rounded-lg px-2.5 text-[11.5px] font-medium whitespace-nowrap transition-colors ${
                          workspaceTab === id
                            ? "bg-amber-400/15 text-amber-200 border border-amber-400/40"
                            : "text-zinc-300 hover:bg-white/[.06] border border-transparent"
                        }`}
                      >
                        <Icon size={12.5} />
                        {label}
                        {badge && (
                          <span
                            className={`px-1.5 py-0.2 rounded-full text-[10px] font-semibold ${
                              id === "bugs"
                                ? "bg-rose-500/20 text-rose-200"
                                : "bg-white/10 text-zinc-300"
                            }`}
                          >
                            {badge}
                          </span>
                        )}
                      </button>
                    ))}
                    {editorBannerCollapsed && (
                      <div className="ml-auto flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => setAiDrawerOpen((v) => !v)}
                          className={`inline-flex h-8 items-center justify-center gap-1.5 rounded-lg px-2.5 text-[11.5px] font-semibold border whitespace-nowrap transition-colors ${
                            aiDrawerOpen
                              ? "bg-amber-300 text-zinc-950 border-amber-300"
                              : "bg-amber-300/[.14] hover:bg-amber-300/[.22] border-amber-300/30 text-amber-100"
                          }`}
                          title="Open docked AI Page Editor"
                        >
                          <Sparkles size={11.5} /> Ask AI
                        </button>
                      </div>
                    )}
                </div>
              </section>

              {/* ==================== WORKSPACE TAB 1: MOD PAGE (NEXUS / CURSEFORGE / PORT & PARITY) ==================== */}
              {workspaceTab === "page" && (
                <div className="min-w-0 space-y-3.5">
                  {/* Platform Sub-Tabs: Nexus Mods | CurseForge | Port & Parity */}
                  <section className="rounded-xl border border-white/10 bg-zinc-900/70 px-3.5 py-2.5 space-y-2">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <div className="inline-flex h-8 items-center rounded-xl border border-white/[.09] bg-zinc-950/75 p-0.5 gap-0.5">
                          <button
                            type="button"
                            onClick={() => setPagePlatformTab("nexus")}
                            className={`inline-flex h-[26px] items-center justify-center gap-1.5 rounded-lg px-2.5 text-xs font-semibold whitespace-nowrap transition-colors ${
                              pagePlatformTab === "nexus"
                                ? "bg-amber-300/18 text-amber-100 border border-amber-300/35"
                                : "text-zinc-400 hover:text-zinc-200 border border-transparent"
                            }`}
                          >
                            <ProviderBadge provider="nexus" iconOnly />
                            Nexus Mode
                          </button>
                          <button
                            type="button"
                            onClick={() => setPagePlatformTab("curseforge")}
                            className={`inline-flex h-[26px] items-center justify-center gap-1.5 rounded-lg px-2.5 text-xs font-semibold whitespace-nowrap transition-colors ${
                              pagePlatformTab === "curseforge"
                                ? "bg-orange-500/20 text-orange-100 border border-orange-400/35"
                                : "text-zinc-400 hover:text-zinc-200 border border-transparent"
                            }`}
                          >
                            <ProviderBadge provider="curseforge" iconOnly />
                            CurseForge Mode
                            {(parity.descriptionStatus === "missing_cf" ||
                              parity.descriptionStatus === "out_of_sync") && (
                              <span
                                className="h-1.5 w-1.5 rounded-full bg-orange-400"
                                title="Needs sync from Nexus"
                              />
                            )}
                          </button>
                          <button
                            type="button"
                            onClick={() => setPagePlatformTab("parity")}
                            className={`inline-flex h-[26px] items-center justify-center gap-1.5 rounded-lg px-2.5 text-xs font-semibold whitespace-nowrap transition-colors ${
                              pagePlatformTab === "parity"
                                ? "bg-emerald-500/20 text-emerald-100 border border-emerald-400/35"
                                : "text-zinc-400 hover:text-zinc-200 border border-transparent"
                            }`}
                          >
                            <ArrowLeftRight size={12} />
                            Parity
                            <span
                              className={`px-1.5 py-0.2 rounded-full text-[10px] font-bold ${
                                parity.scorePct === 100
                                  ? "bg-emerald-500/25 text-emerald-200"
                                  : "bg-amber-400/20 text-amber-200"
                              }`}
                            >
                              {parity.scorePct}%
                            </span>
                          </button>
                        </div>

                        <button
                          type="button"
                          onClick={() => setCopyAppearanceOpen((v) => !v)}
                          title="Copy page appearance & layout between storefronts or from another mod"
                          className={`inline-flex h-8 items-center justify-center gap-1.5 rounded-lg px-2.5 text-xs font-medium border whitespace-nowrap transition-colors ${
                            copyAppearanceOpen
                              ? "bg-sky-400/15 text-sky-100 border-sky-400/40"
                              : "bg-white/[.03] text-zinc-300 border-white/10 hover:bg-white/[.07]"
                          }`}
                        >
                          <Palette size={12.5} />
                          Copy Appearance
                        </button>

                        <button
                          type="button"
                          onClick={() => setHistoryOpen((v) => !v)}
                          title="Open Change History & Undo Log"
                          className={`inline-flex h-8 items-center justify-center gap-1.5 rounded-lg px-2.5 text-xs font-medium border whitespace-nowrap transition-colors ${
                            historyOpen
                              ? "bg-amber-400/15 text-amber-200 border-amber-400/40"
                              : "bg-white/[.03] text-zinc-300 border-white/10 hover:bg-white/[.07]"
                          }`}
                        >
                          <History size={12.5} />
                          History
                          {changeLog.length > 0 && (
                            <span className="px-1.5 py-0.2 rounded-full text-[10px] font-semibold bg-white/10">
                              {changeLog.length}
                            </span>
                          )}
                        </button>
                      </div>

                      <div className="flex flex-wrap items-center gap-1.5">
                        {pagePlatformTab === "nexus" && (
                          <>
                            <button
                              type="button"
                              className={BTN}
                              title="Reload latest live page from Nexus Mods"
                              disabled={
                                loadingNexusDetails ||
                                !status?.nexusConfigured ||
                                (!activeMod.nexusV3Id && !activeMod.nexusModId)
                              }
                              onClick={() => void pullNexusForMod(activeMod, true, true)}
                            >
                              {loadingNexusDetails ? (
                                <Loader2 size={12.5} className="animate-spin" />
                              ) : (
                                <RefreshCw size={12.5} />
                              )}
                              Refresh
                            </button>
                            <button
                              type="button"
                              className={BTN}
                              disabled={!nexusBbcode.trim()}
                              title="Convert your Nexus page to CurseForge HTML"
                              onClick={() => {
                                void handleConvertNexusToCf(false);
                                setPagePlatformTab("curseforge");
                              }}
                            >
                              Copy to CurseForge
                            </button>
                            <button
                              type="button"
                              className={BTN_PRIMARY}
                              disabled={
                                savingNexusPage ||
                                !status?.nexusConfigured ||
                                (!activeMod.nexusV3Id && !activeMod.nexusModId) ||
                                (!nexusBbcode.trim() &&
                                  !(includeSummaryOnSave && nexusSummary.trim()) &&
                                  !(includeNameOnSave && nexusModName.trim()))
                              }
                              onClick={() => void handleSaveNexusPage()}
                            >
                              {savingNexusPage ? (
                                <Loader2 size={12.5} className="animate-spin" />
                              ) : (
                                <Save size={12.5} />
                              )}
                              Save to Nexus
                            </button>
                          </>
                        )}

                        {pagePlatformTab === "curseforge" && (
                          <>
                            <button
                              type="button"
                              className={BTN}
                              disabled={
                                loadingCfDetails ||
                                !status?.curseforgeCoreConfigured ||
                                !activeMod.curseforgeProjectId
                              }
                              onClick={() =>
                                void pullCurseForgeForMod(
                                  String(activeMod.curseforgeProjectId || ""),
                                  true
                                )
                              }
                            >
                              {loadingCfDetails ? (
                                <Loader2 size={13} className="animate-spin" />
                              ) : (
                                <RefreshCw size={13} />
                              )}
                              Pull CurseForge
                            </button>
                            <button
                              type="button"
                              className={BTN}
                              disabled={!nexusBbcode.trim()}
                              onClick={() => void handleConvertNexusToCf(false)}
                            >
                              Sync from Nexus
                            </button>
                            <button
                              type="button"
                              className={BTN}
                              disabled={!cfHtml.trim()}
                              onClick={() => {
                                handleConvertCfToNexus();
                                setPagePlatformTab("nexus");
                              }}
                            >
                              Port <ArrowRight size={11} /> Nexus
                            </button>
                            <button
                              type="button"
                              className="inline-flex h-8 items-center justify-center gap-1.5 rounded-xl px-3.5 text-xs font-semibold bg-orange-500/20 hover:bg-orange-500/30 border border-orange-400/40 text-orange-200 disabled:opacity-40 whitespace-nowrap transition-colors"
                              disabled={!cfHtml.trim() && !nexusBbcode.trim()}
                              onClick={() => void handleCopyCfHtmlAndOpen()}
                            >
                              {copiedFlag === "cf-open" ? (
                                <Check size={13} className="text-emerald-300" />
                              ) : (
                                <Copy size={13} />
                              )}
                              Copy HTML &amp; Open CurseForge
                            </button>
                          </>
                        )}

                        {pagePlatformTab === "parity" && (
                          <button
                            type="button"
                            className={BTN}
                            disabled={loadingNexusDetails || loadingCfDetails}
                            onClick={() => {
                              if (status?.nexusConfigured && (activeMod.nexusV3Id || activeMod.nexusModId)) {
                                void pullNexusForMod(activeMod, false);
                              }
                              if (status?.curseforgeCoreConfigured && activeMod.curseforgeProjectId) {
                                void pullCurseForgeForMod(String(activeMod.curseforgeProjectId), false);
                              }
                            }}
                          >
                            <RefreshCw
                              size={13}
                              className={loadingNexusDetails || loadingCfDetails ? "animate-spin" : ""}
                            />
                            Refresh Both Platforms
                          </button>
                        )}
                      </div>
                    </div>

                    {copyAppearanceOpen && (
                      <div className="rounded-xl border border-sky-400/25 bg-zinc-950/75 p-3 space-y-2.5">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="text-[11.5px] font-semibold text-zinc-100 flex items-center gap-1.5">
                            <Palette size={13} className="text-sky-300" />
                            Copy Appearance &amp; Layout
                          </div>
                          <div className="flex flex-wrap items-center gap-1.5">
                            <button
                              type="button"
                              className={BTN}
                              disabled={!nexusBbcode.trim()}
                              onClick={() => {
                                void handleConvertNexusToCf(false);
                                setPagePlatformTab("curseforge");
                                setCopyAppearanceOpen(false);
                              }}
                            >
                              Nexus <ArrowRight size={11} /> CurseForge
                            </button>
                            <button
                              type="button"
                              className={BTN}
                              disabled={!cfHtml.trim()}
                              onClick={() => {
                                handleConvertCfToNexus();
                                setPagePlatformTab("nexus");
                                setCopyAppearanceOpen(false);
                              }}
                            >
                              CurseForge <ArrowRight size={11} /> Nexus
                            </button>
                          </div>
                        </div>

                        <div className="pt-2 border-t border-white/[.07] space-y-2">
                          <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
                            <span className="text-zinc-400">
                              Or copy the styling &amp; section layout from another one of your mods into <strong className="text-zinc-200">{activeMod.name}</strong>:
                            </span>
                            <label className="inline-flex items-center gap-1.5 text-zinc-300 cursor-pointer">
                              <input
                                type="checkbox"
                                className="accent-sky-400"
                                checked={copyAppearanceStripImages}
                                onChange={(e) => setCopyAppearanceStripImages(e.target.checked)}
                              />
                              Layout only (strip source screenshots)
                            </label>
                          </div>

                          <div className="flex items-center gap-2 overflow-x-auto pb-0.5">
                            {unifiedMods
                              .filter((m) => m.key !== activeMod.key)
                              .slice(0, 16)
                              .map((m) => (
                                <button
                                  key={m.key}
                                  type="button"
                                  disabled={cloningAppearanceId !== null}
                                  onClick={() => void handleCloneAppearanceFromMod(m)}
                                  className="inline-flex h-8 shrink-0 items-center gap-2 rounded-lg border border-white/[.09] bg-zinc-900/80 hover:border-sky-400/40 hover:bg-sky-500/10 px-2.5 text-[11px] text-zinc-200 disabled:opacity-40 transition-colors"
                                >
                                  {cloningAppearanceId === m.key ? (
                                    <Loader2 size={11} className="animate-spin text-sky-300" />
                                  ) : m.thumbnailUrl ? (
                                    <img
                                      src={m.thumbnailUrl}
                                      alt=""
                                      className="w-4 h-4 rounded object-cover"
                                    />
                                  ) : (
                                    <LayoutTemplate size={11} className="text-zinc-500" />
                                  )}
                                  <span className="max-w-[160px] truncate">{m.name}</span>
                                </button>
                              ))}
                          </div>
                        </div>
                      </div>
                    )}

                    {(pageNotice ||
                      hasLocalDraft ||
                      revisionHistory.past.length > 0 ||
                      revisionHistory.future.length > 0 ||
                      pageError) && (
                      <div className="flex flex-wrap items-center justify-between gap-2 pt-1 border-t border-white/[.06] text-[11px]">
                        <div className="flex flex-wrap items-center gap-2 min-w-0">
                          {pageError ? (
                            <span className="text-rose-300 flex items-center gap-1">
                              <AlertCircle size={12} /> {pageError}
                            </span>
                          ) : pageNotice ? (
                            <span className="text-emerald-300 flex items-center gap-1">
                              <CheckCircle2 size={12} /> {pageNotice}
                            </span>
                          ) : null}
                          {hasLocalDraft && (
                            <span className="px-1.5 py-0.5 rounded bg-amber-400/10 border border-amber-400/25 text-amber-200/90 text-[10px]">
                              Draft saved locally
                            </span>
                          )}
                        </div>
                        <div className="flex items-center gap-1.5 shrink-0">
                          {revisionHistory.past.length > 0 && (
                            <button
                              type="button"
                              title="Undo (Ctrl+Z)"
                              className="inline-flex h-6 items-center gap-1 rounded px-2 border border-white/10 bg-white/[.05] hover:bg-white/[.12] text-amber-200"
                              onClick={handleUndo}
                            >
                              <RotateCcw size={10.5} /> Undo ({revisionHistory.past.length})
                            </button>
                          )}
                          {revisionHistory.future.length > 0 && (
                            <button
                              type="button"
                              title="Redo (Ctrl+Y / Ctrl+Shift+Z)"
                              className="inline-flex h-6 items-center gap-1 rounded px-2 border border-white/10 bg-white/[.05] hover:bg-white/[.12] text-sky-200"
                              onClick={handleRedo}
                            >
                              <RotateCw size={10.5} /> Redo ({revisionHistory.future.length})
                            </button>
                          )}
                          {hasLocalDraft && (
                            <button
                              type="button"
                              className="inline-flex h-6 items-center gap-1 rounded px-2 border border-rose-400/25 bg-rose-500/10 hover:bg-rose-500/20 text-rose-200"
                              onClick={handleDiscardDraft}
                            >
                              Discard Draft
                            </button>
                          )}
                        </div>
                      </div>
                    )}
                  </section>

                  {/* Compact Collapsible Page Helpers Bar (keeps Editor front & center!) */}
                  {pagePlatformTab !== "parity" && (
                    <div className="flex flex-wrap items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() =>
                          setOpenPageTool((t) => (t === "metadata" ? "none" : "metadata"))
                        }
                        className={`inline-flex h-8 items-center gap-1.5 rounded-lg px-2.5 text-xs font-medium border transition-colors whitespace-nowrap ${
                          openPageTool === "metadata"
                            ? "border-amber-400/40 bg-amber-400/15 text-amber-200"
                            : "border-white/10 bg-zinc-900/70 hover:bg-white/[.07] text-zinc-300"
                        }`}
                      >
                        <SlidersHorizontal size={12} />
                        Category &amp; AI Disclosure
                        {pageExtras.categoryName && (
                          <span className="px-1.5 py-0.2 rounded bg-white/10 text-[10px] text-zinc-200">
                            {pageExtras.categoryName}
                          </span>
                        )}
                      </button>
                      {pagePlatformTab === "nexus" && (
                        <>
                          <button
                            type="button"
                            onClick={() =>
                              setOpenPageTool((t) => (t === "templates" ? "none" : "templates"))
                            }
                            className={`inline-flex h-8 items-center gap-1.5 rounded-lg px-2.5 text-xs font-medium border transition-colors whitespace-nowrap ${
                              openPageTool === "templates"
                                ? "border-amber-400/40 bg-amber-400/15 text-amber-200"
                                : "border-white/10 bg-zinc-900/70 hover:bg-white/[.07] text-zinc-300"
                            }`}
                          >
                            <LayoutTemplate size={12} />
                            Templates
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              setOpenPageTool((t) => (t === "media" ? "none" : "media"))
                            }
                            className={`inline-flex h-8 items-center gap-1.5 rounded-lg px-2.5 text-xs font-medium border transition-colors whitespace-nowrap ${
                              openPageTool === "media"
                                ? "border-amber-400/40 bg-amber-400/15 text-amber-200"
                                : "border-white/10 bg-zinc-900/70 hover:bg-white/[.07] text-zinc-300"
                            }`}
                          >
                            <ImagePlus size={12} />
                            Insert Media ({nexusGallery.length + stagedMedia.length + pageExtras.videos.length + (youtubeChannel?.videos.length ?? 0)})
                          </button>
                        </>
                      )}
                    </div>
                  )}

                  {/* Category, Tags & Mandatory Nexus AI Disclosure (expanded on demand) */}
                  {openPageTool === "metadata" && pagePlatformTab !== "parity" && (
                    <AuthorMetadataCard
                      extras={pageExtras}
                      categories={nexusCategories}
                      nexusEditDetailsUrl={activeMod.nexusMod?.editUrl ?? null}
                      onChange={handleUpdateExtras}
                      onInsertAiDisclosure={handleInsertAiDisclosure}
                    />
                  )}

                  {/* ==================== SUB-TAB A: NEXUS MODS ==================== */}
                  {pagePlatformTab === "nexus" && (
                    <>
                      {/* Compact Templates Drawer (expanded on demand) */}
                      {openPageTool === "templates" && (
                      <section className="rounded-xl border border-white/10 bg-zinc-900/65 px-3.5 py-2.5 space-y-2.5">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-[11px] font-medium text-zinc-400 shrink-0">
                            Template
                          </span>
                          <select
                            className="flex-1 h-8 min-w-[200px] rounded-xl bg-black/35 border border-white/10 px-2.5 text-xs text-zinc-100 focus:outline-none focus:border-amber-400/50"
                            value={selectedTemplateId}
                            onChange={(e) => setSelectedTemplateId(e.target.value)}
                          >
                            {customTemplates.length > 0 && (
                              <optgroup label="Your Saved Templates">
                                {customTemplates.map((t) => (
                                  <option key={t.id} value={t.id}>
                                    ★ {t.name} ({t.category})
                                  </option>
                                ))}
                              </optgroup>
                            )}
                            <optgroup label="Built-in Dragonwilds Templates">
                              {BUILTIN_PAGE_TEMPLATES.map((t) => (
                                <option key={t.id} value={t.id}>
                                  {t.name} ({t.category})
                                </option>
                              ))}
                            </optgroup>
                          </select>
                          <button
                            type="button"
                            className={BTN}
                            onClick={() => void handleApplyTemplate()}
                          >
                            <Sparkles size={12} /> Apply
                          </button>
                          <button
                            type="button"
                            className={BTN}
                            onClick={() => setSaveTplOpen((v) => !v)}
                          >
                            <BookmarkPlus size={12} /> Save
                          </button>
                          {customTemplates.some((t) => t.id === selectedTemplateId) && (
                            <button
                              type="button"
                              className="inline-flex items-center justify-center rounded-lg px-2 py-1.5 text-xs border border-rose-400/25 bg-rose-500/10 hover:bg-rose-500/20 text-rose-300"
                              title="Delete custom template"
                              onClick={async () => {
                                const updated = await api.authorDeletePageTemplate(selectedTemplateId);
                                setCustomTemplates(updated);
                                setSelectedTemplateId(BUILTIN_PAGE_TEMPLATES[0].id);
                              }}
                            >
                              <Trash2 size={12} />
                            </button>
                          )}
                        </div>

                        {saveTplOpen && (
                          <div className="rounded-lg border border-amber-400/25 bg-black/30 p-3 flex flex-wrap items-end gap-2">
                            <label className="text-xs text-zinc-400 flex-1 min-w-[160px]">
                              Template name
                              <input
                                className={`${INPUT} mt-1`}
                                placeholder="e.g. J4S Building Kit Template"
                                value={newTplName}
                                onChange={(e) => setNewTplName(e.target.value)}
                              />
                            </label>
                            <label className="text-xs text-zinc-400 w-32">
                              Category
                              <input
                                className={`${INPUT} mt-1`}
                                value={newTplCategory}
                                onChange={(e) => setNewTplCategory(e.target.value)}
                              />
                            </label>
                            <button
                              type="button"
                              className={BTN_PRIMARY}
                              disabled={!newTplName.trim()}
                              onClick={() => void handleSaveCustomTemplate()}
                            >
                              Save
                            </button>
                            <button type="button" className={BTN} onClick={() => setSaveTplOpen(false)}>
                              Cancel
                            </button>
                          </div>
                        )}
                      </section>
                      )}

                      {/* Unified Inline Media Strip (expanded on demand via Insert Media pill) */}
                      {openPageTool === "media" && (
                      <section
                        onDragOver={(e) => e.preventDefault()}
                        onDrop={async (e) => {
                          e.preventDefault();
                          const files = Array.from(e.dataTransfer.files || []).filter(
                            (f) => /\.(png|jpe?g|webp|gif|bmp)$/i.test(f.name) || f.type.startsWith("image/")
                          );
                          if (files.length === 0) return;
                          try {
                            let latest = stagedMedia;
                            for (const f of files.slice(0, 20)) {
                              const b64 = await new Promise<string>((res, rej) => {
                                const r = new FileReader();
                                r.onload = () => res(String(r.result || ""));
                                r.onerror = () => rej(new Error(f.name));
                                r.readAsDataURL(f);
                              });
                              latest = await api.authorAddStagedMediaBytes(activeMod.key, f.name || "image.png", b64, null);
                            }
                            setStagedMedia(latest);
                            setInlineMediaTab("local");
                            setPageNotice(`Staged ${files.length} dropped image/GIF file${files.length === 1 ? "" : "s"}.`);
                          } catch (err) {
                            setPageError(String(err));
                          }
                        }}
                        className="rounded-xl border border-white/10 bg-zinc-900/70 px-3.5 py-2.5 space-y-2.5"
                      >
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <div className="inline-flex h-8 items-center rounded-lg border border-white/10 bg-black/40 p-0.5 text-[11px]">
                                <button
                                  type="button"
                                  onClick={() => setInlineMediaTab("images")}
                                  className={`inline-flex h-full items-center gap-1 px-2.5 rounded-md font-medium whitespace-nowrap ${
                                    inlineMediaTab === "images"
                                      ? "bg-amber-400/20 text-amber-200"
                                      : "text-zinc-400 hover:text-zinc-100"
                                  }`}
                                >
                                  <ImageIcon size={11} /> Gallery ({nexusGallery.length})
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setInlineMediaTab("local")}
                                  className={`inline-flex h-full items-center gap-1 px-2.5 rounded-md font-medium whitespace-nowrap ${
                                    inlineMediaTab === "local"
                                      ? "bg-violet-500/20 text-violet-200"
                                      : "text-zinc-400 hover:text-zinc-100"
                                  }`}
                                >
                                  <ImagePlus size={11} /> Local &amp; GIFs ({stagedMedia.length})
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setInlineMediaTab("videos")}
                                  className={`inline-flex h-full items-center gap-1 px-2.5 rounded-md font-medium whitespace-nowrap ${
                                    inlineMediaTab === "videos"
                                      ? "bg-sky-500/20 text-sky-200"
                                      : "text-zinc-400 hover:text-zinc-100"
                                  }`}
                                >
                                  <Video size={11} /> Videos ({pageExtras.videos.length})
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setInlineMediaTab("youtube")}
                                  className={`inline-flex h-full items-center gap-1 px-2.5 rounded-md font-medium whitespace-nowrap ${
                                    inlineMediaTab === "youtube"
                                      ? "bg-red-500/20 text-red-200"
                                      : "text-zinc-400 hover:text-zinc-100"
                                  }`}
                                >
                                  <Youtube size={11} /> YouTube ({youtubeChannel?.videos.length ?? 0})
                                </button>
                              </div>
                            </div>

                            <div className="flex flex-wrap items-center gap-1.5">
                              {inlineMediaTab === "images" && (
                                <>
                                  <select
                                    className="h-8 rounded-lg bg-black/35 border border-white/10 px-2 text-[11px] text-zinc-200"
                                    value={imgInsertStyle}
                                    onChange={(e) =>
                                      setImgInsertStyle(
                                        e.target.value as "centered" | "full" | "thumbLink"
                                      )
                                    }
                                  >
                                    <option value="centered">Centered + Caption</option>
                                    <option value="full">Full-size [img]</option>
                                    <option value="thumbLink">Clickable Thumbnail</option>
                                  </select>
                                  <button
                                    type="button"
                                    className={BTN}
                                    title="Compare Before / After screenshots"
                                    onClick={() =>
                                      setMediaModal({
                                        open: true,
                                        mode: "compare",
                                        index: 0,
                                        adHocImage: null,
                                      })
                                    }
                                  >
                                    <SlidersHorizontal size={11} /> Compare
                                  </button>
                                  <button
                                    type="button"
                                    className={BTN}
                                    disabled={nexusGallery.length === 0}
                                    onClick={() =>
                                      insertIntoNexus(
                                        `\n${formatGallerySnippet(nexusGallery, "bbcode", "centered")}\n`
                                      )
                                    }
                                  >
                                    Insert All
                                  </button>
                                </>
                              )}
                              {inlineMediaTab === "local" && (
                                <button
                                  type="button"
                                  className={BTN}
                                  onClick={() => setWorkspaceTab("gallery")}
                                >
                                  <ImagePlus size={11} /> Manage &amp; Build GIFs →
                                </button>
                              )}
                              {(inlineMediaTab === "videos" || inlineMediaTab === "youtube") && (
                                <button
                                  type="button"
                                  onClick={() => void handleQuickStudioUpload()}
                                  className="inline-flex h-8 items-center gap-1 rounded-lg px-2.5 text-[11px] font-medium bg-red-500/15 hover:bg-red-500/25 border border-red-400/35 text-red-200 whitespace-nowrap"
                                >
                                  <Upload size={11} /> Studio Upload
                                </button>
                              )}
                            </div>
                          </div>

                          {inlineMediaTab === "images" && (
                            nexusGallery.length === 0 ? (
                              <div className="text-[11px] text-zinc-500 py-1">
                                No Nexus gallery images pulled yet — drop PNGs/GIFs onto this bar or click <strong>Local &amp; GIFs</strong>.
                              </div>
                            ) : (
                            <div className="flex gap-2 overflow-x-auto pb-1">
                              {nexusGallery.map((img, i) => (
                                <button
                                  key={`nx-strip-${img.id}-${i}`}
                                  type="button"
                                  {...imageContextMenu(img, i, `Nexus Image ${i + 1}`)}
                                  onClick={() => {
                                    pushUndoSnapshot(`Insert image: ${img.title || `Image ${i + 1}`}`);
                                    insertIntoNexus(
                                      `\n${formatSingleImageSnippet(img, "bbcode", imgInsertStyle)}\n`
                                    );
                                    setDraftDirty(true);
                                  }}
                                  title={`Click to insert · Right-click to view full image (${img.title || `Image ${i + 1}`})`}
                                  className="group shrink-0 w-28 rounded-lg overflow-hidden border border-white/10 hover:border-amber-400/60 bg-black/40 text-left transition-colors"
                                >
                                  <img
                                    src={img.largeThumbnailUrl || img.thumbnailUrl || img.url}
                                    alt={img.title || `Image ${i + 1}`}
                                    className="w-full h-16 object-cover"
                                  />
                                  <div className="px-1.5 py-1 text-[10px] text-zinc-300 group-hover:text-amber-200 truncate bg-zinc-950/90">
                                    + {img.title || `Image ${i + 1}`}
                                  </div>
                                </button>
                              ))}
                            </div>
                            )
                          )}

                          {inlineMediaTab === "local" && (
                            stagedMedia.length === 0 ? (
                              <div className="flex items-center justify-between gap-2 text-[11px] text-zinc-400 py-1">
                                <span>Drag &amp; drop PNG, JPG, WEBP, or animated GIF files anywhere here to stage them for this mod.</span>
                                <button
                                  type="button"
                                  className="text-violet-300 hover:underline shrink-0"
                                  onClick={() => setWorkspaceTab("gallery")}
                                >
                                  Open Media &amp; GIF Studio →
                                </button>
                              </div>
                            ) : (
                              <div className="flex gap-2 overflow-x-auto pb-1">
                                {stagedMedia.map((item) => (
                                  <button
                                    key={`local-strip-${item.id}`}
                                    type="button"
                                    onClick={() => {
                                      if (item.hostedUrl) {
                                        const img: AuthorNexusGalleryImage = {
                                          id: item.id,
                                          title: item.title,
                                          url: item.hostedUrl,
                                          thumbnailUrl: item.hostedUrl,
                                          largeThumbnailUrl: item.hostedUrl,
                                        };
                                        pushUndoSnapshot(`Insert media: ${item.title}`);
                                        insertIntoNexus(`\n${formatSingleImageSnippet(img, "bbcode", imgInsertStyle)}\n`);
                                        setDraftDirty(true);
                                      } else {
                                        setWorkspaceTab("gallery");
                                      }
                                    }}
                                    title={
                                      item.hostedUrl
                                        ? `Click to insert hosted ${item.isGif ? "GIF" : "image"} into Nexus BBCode`
                                        : "Click to host or push to Nexus Gallery under Images & Videos"
                                    }
                                    className="group relative shrink-0 w-28 rounded-lg overflow-hidden border border-white/10 hover:border-violet-400/60 bg-black/40 text-left transition-colors"
                                  >
                                    <img
                                      src={convertFileSrc(item.localPath)}
                                      alt={item.title}
                                      className="w-full h-16 object-cover"
                                    />
                                    {item.isGif && (
                                      <span className="absolute top-1 left-1 rounded bg-violet-500/90 px-1 py-0.2 text-[9px] font-bold text-white">
                                        GIF
                                      </span>
                                    )}
                                    <div className="px-1.5 py-1 text-[10px] text-zinc-300 group-hover:text-violet-200 truncate bg-zinc-950/90">
                                      {item.hostedUrl ? `+ ${item.title}` : `↑ ${item.title}`}
                                    </div>
                                  </button>
                                ))}
                              </div>
                            )
                          )}

                          {inlineMediaTab === "videos" && (
                            pageExtras.videos.length === 0 ? (
                              <div className="flex items-center justify-between gap-2 text-[11px] text-zinc-500 py-1">
                                <span>No videos linked to this mod yet.</span>
                                <button
                                  type="button"
                                  className="text-amber-300 hover:underline"
                                  onClick={() => setWorkspaceTab("gallery")}
                                >
                                  Add videos in Images &amp; Videos →
                                </button>
                              </div>
                            ) : (
                              <div className="flex gap-2 overflow-x-auto pb-1">
                                {pageExtras.videos.map((vid) => (
                                  <button
                                    key={`vid-strip-${vid.id}`}
                                    type="button"
                                    onClick={() => {
                                      pushUndoSnapshot(`Insert video: ${vid.title}`);
                                      insertIntoNexus(`\n${formatVideoSnippet(vid, "bbcode")}\n`);
                                      setDraftDirty(true);
                                    }}
                                    title={`Insert "${vid.title}" into Nexus BBCode`}
                                    className="group shrink-0 w-32 rounded-lg overflow-hidden border border-white/10 hover:border-sky-400/60 bg-black/40 text-left transition-colors"
                                  >
                                    {vid.thumbnailUrl ? (
                                      <img src={vid.thumbnailUrl} alt={vid.title} className="w-full h-16 object-cover" />
                                    ) : (
                                      <div className="w-full h-16 flex items-center justify-center bg-zinc-950 text-zinc-500">
                                        <Video size={16} />
                                      </div>
                                    )}
                                    <div className="px-1.5 py-1 text-[10px] text-zinc-300 group-hover:text-sky-200 truncate bg-zinc-950/90">
                                      ▶ {vid.title}
                                    </div>
                                  </button>
                                ))}
                              </div>
                            )
                          )}

                          {inlineMediaTab === "youtube" && (
                            !youtubeChannel || youtubeChannel.videos.length === 0 ? (
                              <div className="flex items-center justify-between gap-2 text-[11px] text-zinc-500 py-1">
                                <span>Link your YouTube channel under Images &amp; Videos to insert uploads directly.</span>
                                <button
                                  type="button"
                                  className="text-red-300 hover:underline"
                                  onClick={() => setShowTokens(true)}
                                >
                                  Connect YouTube →
                                </button>
                              </div>
                            ) : (
                              <div className="flex gap-2 overflow-x-auto pb-1">
                                {youtubeChannel.videos.map((vid) => (
                                  <button
                                    key={`yt-strip-${vid.videoId}`}
                                    type="button"
                                    onClick={() => handleInsertYouTubeVideo(vid, "nexus")}
                                    title={`Insert "${vid.title}" into Nexus BBCode`}
                                    className="group shrink-0 w-32 rounded-lg overflow-hidden border border-white/10 hover:border-red-400/60 bg-black/40 text-left transition-colors"
                                  >
                                    <img src={vid.thumbnailUrl} alt={vid.title} className="w-full h-16 object-cover" />
                                    <div className="px-1.5 py-1 text-[10px] text-zinc-300 group-hover:text-red-200 truncate bg-zinc-950/90">
                                      ▶ {vid.title}
                                    </div>
                                  </button>
                                ))}
                              </div>
                            )
                          )}
                        </section>
                      )}

                      {/* Mod Name + Nexus Summary + 2-Way Bidirectional Editor (Code Left ↔ Visual WYSIWYG Right) */}
                      <section className={CARD}>
                        <div className="space-y-2">
                          <div className="flex flex-wrap sm:flex-nowrap items-center gap-3">
                            <label
                              className="inline-flex w-32 items-center gap-1.5 text-xs font-medium text-zinc-300 shrink-0 cursor-pointer"
                              title="Include updated Mod Name when saving to Nexus Mods"
                            >
                              <input
                                type="checkbox"
                                className="accent-amber-400"
                                checked={includeNameOnSave}
                                onChange={(e) => setIncludeNameOnSave(e.target.checked)}
                              />
                              Mod Name
                            </label>
                            <input
                              data-author-revision-field="name"
                              className={`${INPUT} flex-1 font-medium`}
                              placeholder="Mod title shown on Nexus Mods & Sync…"
                              value={nexusModName}
                              onKeyDown={(e) => {
                                if ((e.ctrlKey || e.metaKey) && !e.altKey) {
                                  const k = e.key.toLowerCase();
                                  if (k === "a") {
                                    e.preventDefault();
                                    e.currentTarget.select();
                                  } else if (k === "s") {
                                    e.preventDefault();
                                    if (
                                      !savingNexusPage &&
                                      status?.nexusConfigured &&
                                      (activeMod.nexusV3Id || activeMod.nexusModId)
                                    ) {
                                      void handleSaveNexusPage();
                                    }
                                  }
                                }
                              }}
                              onChange={(e) => {
                                setNexusModName(e.target.value);
                                setDraftDirty(true);
                                const liveTitle = (nexusDetails?.name ?? activeMod.name).trim();
                                setIncludeNameOnSave(
                                  Boolean(e.target.value.trim()) &&
                                    e.target.value.trim() !== liveTitle
                                );
                              }}
                            />
                          </div>

                          <div className="flex flex-wrap sm:flex-nowrap items-center gap-3">
                            <label className="inline-flex w-32 items-center gap-1.5 text-xs font-medium text-zinc-300 shrink-0 cursor-pointer">
                              <input
                                type="checkbox"
                                className="accent-amber-400"
                                checked={includeSummaryOnSave}
                                onChange={(e) => setIncludeSummaryOnSave(e.target.checked)}
                              />
                              Nexus Summary
                            </label>
                            <input
                              data-author-revision-field="summary"
                              className={`${INPUT} flex-1`}
                              placeholder="Short one-line mod summary shown on Nexus tiles…"
                              value={nexusSummary}
                              onKeyDown={(e) => {
                                if ((e.ctrlKey || e.metaKey) && !e.altKey) {
                                  const k = e.key.toLowerCase();
                                  if (k === "a") {
                                    e.preventDefault();
                                    e.currentTarget.select();
                                  } else if (k === "s") {
                                    e.preventDefault();
                                    if (
                                      !savingNexusPage &&
                                      status?.nexusConfigured &&
                                      (activeMod.nexusV3Id || activeMod.nexusModId)
                                    ) {
                                      void handleSaveNexusPage();
                                    }
                                  }
                                }
                              }}
                              onChange={(e) => {
                                pushTypingSnapshot("Edit summary");
                                setNexusSummary(e.target.value);
                                setDraftDirty(true);
                                if (e.target.value.trim()) setIncludeSummaryOnSave(true);
                              }}
                            />
                          </div>
                        </div>

                        <RichTwoWayEditor
                          key={`${activeMod.key}:bbcode`}
                          mode="bbcode"
                          value={nexusBbcode}
                          textareaRef={nexusEditorRef}
                          galleryImages={nexusGallery.length > 0 ? nexusGallery : cfGallery}
                          onBeforeBulkEdit={pushUndoSnapshot}
                          onTypingEdit={pushTypingSnapshot}
                          onUndo={handleUndo}
                          onRedo={handleRedo}
                          onToggleHistory={() => setHistoryOpen((v) => !v)}
                          canUndo={revisionHistory.past.length > 0}
                          canRedo={revisionHistory.future.length > 0}
                          undoCount={revisionHistory.past.length}
                          redoCount={revisionHistory.future.length}
                          onInspectImageUrl={(url) => openLightboxForUrl(url)}
                          placeholder="Pull your Nexus mod page above, apply a template, or edit freely on either side (Code or Live Visual)… (Ctrl+S saves to Nexus)"
                          onChange={(next) => {
                            setNexusBbcode(next);
                            setDraftDirty(true);
                          }}
                          onCtrlS={() => {
                            if (
                              !savingNexusPage &&
                              status?.nexusConfigured &&
                              (activeMod.nexusV3Id || activeMod.nexusModId) &&
                              nexusBbcode.trim()
                            ) {
                              void handleSaveNexusPage();
                            }
                          }}
                        />
                      </section>
                    </>
                  )}

                  {/* ==================== SUB-TAB B: CURSEFORGE (CODE LEFT · PREVIEW RIGHT) ==================== */}
                  {pagePlatformTab === "curseforge" && (
                    <>
                      {/* Smart Parity Prompt Banner */}
                      {(parity.descriptionStatus === "missing_cf" ||
                        parity.descriptionStatus === "out_of_sync" ||
                        parity.nexusUrlsInCfHtml > 0) && (
                        <section className="rounded-xl border border-orange-400/35 bg-orange-500/[.07] px-4 py-3 flex flex-wrap items-center justify-between gap-3">
                          <div className="text-xs text-orange-100 space-y-0.5">
                            <div className="font-semibold">
                              {parity.descriptionStatus === "missing_cf"
                                ? "Ready to port from Nexus Mods"
                                : parity.descriptionStatus === "out_of_sync"
                                  ? "CurseForge HTML differs from your Nexus Mods page"
                                  : `${parity.nexusUrlsInCfHtml} Nexus-hosted image URL(s) detected in CurseForge HTML`}
                            </div>
                            <p className="text-[11px] text-orange-200/80">
                              {parity.descriptionStatus === "missing_cf"
                                ? "Generate clean CurseForge HTML from your Nexus BBCode in one click, preview it live, and copy it straight into CurseForge."
                                : parity.nexusUrlsInCfHtml > 0 && cfGallery.length > 0
                                  ? "Swap ordered Nexus image URLs to your uploaded CurseForge ForgeCDN screenshots."
                                  : "Sync your latest Nexus edits over to CurseForge HTML so both platforms match."}
                            </p>
                          </div>
                          <div className="flex flex-wrap gap-2">
                            {(parity.descriptionStatus === "missing_cf" ||
                              parity.descriptionStatus === "out_of_sync") &&
                              nexusBbcode.trim() && (
                                <button
                                  type="button"
                                  className={BTN_PRIMARY}
                                  onClick={() => void handleConvertNexusToCf(false)}
                                >
                                  Generate from Nexus BBCode
                                </button>
                              )}
                            {parity.nexusUrlsInCfHtml > 0 && cfGallery.length > 0 && (
                              <button
                                type="button"
                                className={BTN}
                                onClick={handleRemapNexusUrlsToCf}
                              >
                                Swap to CurseForge Image URLs
                              </button>
                            )}
                          </div>
                        </section>
                      )}

                      {/* Inline Gallery Strip (CF screenshots first, fallback to Nexus gallery) */}
                      {(cfGallery.length > 0 || nexusGallery.length > 0) && (
                        <section className={CARD}>
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <span className="text-xs font-semibold text-orange-300 flex items-center gap-1.5">
                              <ImageIcon size={14} />
                              {cfGallery.length > 0
                                ? `CurseForge Screenshots (${cfGallery.length})`
                                : `Nexus Gallery (${nexusGallery.length} · download under Port & Parity to re-host on CF)`}
                            </span>
                            <button
                              type="button"
                              className={BTN}
                              onClick={() => setPagePlatformTab("parity")}
                            >
                              Port &amp; Parity Checklist →
                            </button>
                          </div>
                          <div className="flex gap-2 overflow-x-auto pb-1">
                            {(cfGallery.length > 0 ? cfGallery : nexusGallery).map((img, i) => {
                              const compareIdx =
                                cfGallery.length > 0 ? nexusGallery.length + i : i;
                              return (
                                <button
                                  key={`cf-strip-${img.id}-${i}`}
                                  type="button"
                                  {...imageContextMenu(img, compareIdx, `Image ${i + 1}`)}
                                  onClick={() => {
                                    pushUndoSnapshot(`Insert image: ${img.title || `Image ${i + 1}`}`);
                                    insertIntoCf(
                                      `\n${formatSingleImageSnippet(img, "html", imgInsertStyle)}\n`
                                    );
                                    setDraftDirty(true);
                                  }}
                                  title={`Click to insert · Right-click to view full image (${img.title || `Image ${i + 1}`})`}
                                  className="group shrink-0 w-28 rounded-lg overflow-hidden border border-white/10 hover:border-orange-400/60 bg-black/40 text-left transition-colors"
                                >
                                  <img
                                    src={img.largeThumbnailUrl || img.thumbnailUrl || img.url}
                                    alt={img.title || `Image ${i + 1}`}
                                    className="w-full h-16 object-cover"
                                  />
                                  <div className="px-1.5 py-1 text-[10px] text-zinc-300 group-hover:text-orange-200 truncate bg-zinc-950/90">
                                    + {img.title || `Image ${i + 1}`}
                                  </div>
                                </button>
                              );
                            })}
                          </div>
                        </section>
                      )}

                      {/* 2-Way Bidirectional CurseForge HTML Editor (Code Left ↔ Visual WYSIWYG Right) */}
                      <section className={CARD}>
                        <RichTwoWayEditor
                          key={`${activeMod.key}:html`}
                          mode="html"
                          value={cfHtml}
                          textareaRef={cfEditorRef}
                          galleryImages={cfGallery.length > 0 ? cfGallery : nexusGallery}
                          onBeforeBulkEdit={pushUndoSnapshot}
                          onTypingEdit={pushTypingSnapshot}
                          onUndo={handleUndo}
                          onRedo={handleRedo}
                          onToggleHistory={() => setHistoryOpen((v) => !v)}
                          canUndo={revisionHistory.past.length > 0}
                          canRedo={revisionHistory.future.length > 0}
                          undoCount={revisionHistory.past.length}
                          redoCount={revisionHistory.future.length}
                          onInspectImageUrl={(url) => openLightboxForUrl(url)}
                          placeholder="Click 'Generate from Nexus BBCode' above or edit freely on either side (HTML Source or Live Visual)… (Ctrl+S copies HTML)"
                          onChange={(next) => {
                            setCfHtml(next);
                            setDraftDirty(true);
                          }}
                          onCtrlS={() => {
                            if (cfHtml.trim()) {
                              void navigator.clipboard.writeText(cfHtml).then(() => {
                                flashCopied("cf-copy");
                                setPageNotice("Copied CurseForge HTML to clipboard (Ctrl+S).");
                              });
                            }
                          }}
                        />
                      </section>
                    </>
                  )}

                  {/* ==================== SUB-TAB C: PORT & PARITY WORKBENCH ==================== */}
                  {pagePlatformTab === "parity" && (
                    <div className="space-y-4">
                      {/* Parity Score Overview */}
                      <section className={CARD}>
                        <div className="flex flex-wrap items-center justify-between gap-3">
                          <div>
                            <h3 className="text-sm font-semibold text-zinc-100">
                              Cross-Platform Port &amp; Parity Checklist · {activeMod.name}
                            </h3>
                            <p className="text-xs text-zinc-400 mt-0.5">
                              Copy your Nexus mod cleanly onto CurseForge (or sync CurseForge back to Nexus) with title, summary, downloaded gallery art, converted description, and archive upload.
                            </p>
                          </div>
                          <div className="text-right">
                            <div className="text-lg font-bold text-amber-300">
                              {parity.scorePct}% Parity
                            </div>
                            <div className="text-[10px] text-zinc-400">
                              {parity.hasNexus && parity.hasCurseForge
                                ? "Linked on Nexus & CurseForge"
                                : parity.hasNexus
                                  ? "Nexus only · Ready to port to CurseForge"
                                  : "CurseForge only · Ready to port to Nexus"}
                            </div>
                          </div>
                        </div>
                        <div className="h-2 rounded-full bg-white/10 overflow-hidden">
                          <div
                            className={`h-full transition-all duration-300 ${
                              parity.scorePct === 100 ? "bg-emerald-400" : "bg-amber-400"
                            }`}
                            style={{ width: `${Math.max(5, parity.scorePct)}%` }}
                          />
                        </div>
                      </section>

                      {/* Step 1: Create / Link Project */}
                      <section className={CARD}>
                        <div className="flex flex-wrap items-start justify-between gap-3">
                          <div className="space-y-1">
                            <div className="flex items-center gap-2">
                              <span
                                className={`w-5 h-5 rounded-full text-[11px] font-bold flex items-center justify-center ${
                                  parity.hasNexus && parity.hasCurseForge
                                    ? "bg-emerald-500/20 text-emerald-300 border border-emerald-400/40"
                                    : "bg-amber-500/20 text-amber-200 border border-amber-400/40"
                                }`}
                              >
                                {parity.hasNexus && parity.hasCurseForge ? "✓" : "1"}
                              </span>
                              <h4 className="text-xs font-semibold text-zinc-100">
                                Project Presence on Both Platforms
                              </h4>
                            </div>
                            <p className="text-xs text-zinc-400 pl-7">
                              {parity.hasCurseForge
                                ? `Linked to CurseForge project #${activeMod.curseforgeProjectId} and Nexus #${activeMod.nexusModId ?? "—"}.`
                                : "Create the matching project on CurseForge Authors Console, then paste its Project ID or URL below to link it permanently."}
                            </p>
                          </div>
                          <div className="flex flex-wrap gap-2">
                            <button
                              type="button"
                              className={BTN}
                              onClick={() => openLink("https://authors.curseforge.com/#/projects")}
                            >
                              <ExternalLink size={12} />
                              {parity.hasCurseForge ? "Open CF Console" : "Create Project on CurseForge"}
                            </button>
                            {!parity.hasNexus && (
                              <button
                                type="button"
                                className={BTN}
                                onClick={() =>
                                  openLink("https://www.nexusmods.com/runescapedragonwilds/mods/add")
                                }
                              >
                                <ExternalLink size={12} /> Create Draft on Nexus
                              </button>
                            )}
                          </div>
                        </div>
                        <div className="pl-7 flex flex-wrap gap-2">
                          <input
                            className={`${INPUT} flex-1 min-w-[240px]`}
                            placeholder="Paste new CurseForge Project ID or URL (e.g. 1700528 or curseforge.com/.../mods/my-mod)"
                            value={linkCfInput}
                            onChange={(e) => setLinkCfInput(e.target.value)}
                          />
                          <button
                            type="button"
                            className={BTN_PRIMARY}
                            disabled={savingLink || !linkCfInput.trim()}
                            onClick={() => void handleSaveModLink()}
                          >
                            {savingLink ? <Loader2 size={13} className="animate-spin" /> : <Link2 size={13} />}
                            Link CurseForge Project
                          </button>
                        </div>
                      </section>

                      {/* Step 2: Title & Summary Parity */}
                      <section className={CARD}>
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex items-center gap-2">
                            <span
                              className={`w-5 h-5 rounded-full text-[11px] font-bold flex items-center justify-center ${
                                parity.summaryReady
                                  ? "bg-emerald-500/20 text-emerald-300 border border-emerald-400/40"
                                  : "bg-amber-500/20 text-amber-200 border border-amber-400/40"
                              }`}
                            >
                              {parity.summaryReady ? "✓" : "2"}
                            </span>
                            <h4 className="text-xs font-semibold text-zinc-100">
                              Title &amp; One-Line Summary
                            </h4>
                          </div>
                          <div className="flex flex-wrap gap-2">
                            <button
                              type="button"
                              className={BTN}
                              onClick={async () => {
                                await navigator.clipboard.writeText(activeMod.name);
                                flashCopied("p-title");
                              }}
                            >
                              {copiedFlag === "p-title" ? <Check size={12} className="text-emerald-300" /> : <Copy size={12} />}
                              Copy Title
                            </button>
                            <button
                              type="button"
                              className={BTN}
                              disabled={!nexusSummary.trim()}
                              onClick={async () => {
                                await navigator.clipboard.writeText(nexusSummary.trim());
                                flashCopied("p-sum");
                              }}
                            >
                              {copiedFlag === "p-sum" ? <Check size={12} className="text-emerald-300" /> : <Copy size={12} />}
                              Copy Summary ({nexusSummary.trim().length} chars)
                            </button>
                          </div>
                        </div>
                        <div className="pl-7 grid sm:grid-cols-2 gap-2 text-xs">
                          <div className="rounded-lg border border-white/10 bg-black/30 px-3 py-2">
                            <div className="text-[10px] text-zinc-500 uppercase">Mod Name</div>
                            <div className="text-zinc-100 font-medium mt-0.5">{activeMod.name}</div>
                          </div>
                          <div className="rounded-lg border border-white/10 bg-black/30 px-3 py-2">
                            <div className="text-[10px] text-zinc-500 uppercase">Summary</div>
                            <div className="text-zinc-300 mt-0.5 line-clamp-2">
                              {nexusSummary.trim() || "Pull Nexus page or type a summary on the Nexus tab."}
                            </div>
                          </div>
                        </div>
                      </section>

                      {/* Step 3: Cover Art & Gallery Images */}
                      <section className={CARD}>
                        <div className="flex flex-wrap items-start justify-between gap-3">
                          <div className="space-y-1">
                            <div className="flex items-center gap-2">
                              <span
                                className={`w-5 h-5 rounded-full text-[11px] font-bold flex items-center justify-center ${
                                  parity.nexusImagesCount > 0 &&
                                  parity.cfImagesCount >= parity.nexusImagesCount &&
                                  parity.nexusUrlsInCfHtml === 0
                                    ? "bg-emerald-500/20 text-emerald-300 border border-emerald-400/40"
                                    : "bg-amber-500/20 text-amber-200 border border-amber-400/40"
                                }`}
                              >
                                {parity.nexusImagesCount > 0 &&
                                parity.cfImagesCount >= parity.nexusImagesCount &&
                                parity.nexusUrlsInCfHtml === 0
                                  ? "✓"
                                  : "3"}
                              </span>
                              <h4 className="text-xs font-semibold text-zinc-100">
                                Cover Art &amp; Gallery Images ({nexusGallery.length} Nexus · {cfGallery.length} CurseForge)
                              </h4>
                            </div>
                            <p className="text-xs text-zinc-400 pl-7">
                              Download your numbered Nexus cover &amp; screenshots (`00-cover`, `01-...`) into one folder to drag-and-drop onto CurseForge, then swap Nexus CDN links in your HTML to CurseForge URLs.
                            </p>
                          </div>
                          <div className="flex flex-wrap gap-2">
                            <button
                              type="button"
                              className={BTN_PRIMARY}
                              disabled={downloadingGallery || nexusGallery.length === 0}
                              onClick={() => void handleDownloadGallery(nexusGallery, "Nexus")}
                            >
                              {downloadingGallery ? (
                                <Loader2 size={13} className="animate-spin" />
                              ) : (
                                <Download size={13} />
                              )}
                              Download All Nexus Images ({nexusGallery.length})
                            </button>
                            <button
                              type="button"
                              className={BTN}
                              onClick={() => openLink(cfImagesUrl)}
                            >
                              <ImagePlus size={12} /> Open CF Images
                            </button>
                            {parity.nexusUrlsInCfHtml > 0 && cfGallery.length > 0 && (
                              <button
                                type="button"
                                className={BTN}
                                onClick={handleRemapNexusUrlsToCf}
                              >
                                Swap {parity.nexusUrlsInCfHtml} Nexus URL(s) → CF
                              </button>
                            )}
                          </div>
                        </div>
                      </section>

                      {/* Step 4: Description Parity */}
                      <section className={CARD}>
                        <div className="flex flex-wrap items-start justify-between gap-3">
                          <div className="space-y-1">
                            <div className="flex items-center gap-2">
                              <span
                                className={`w-5 h-5 rounded-full text-[11px] font-bold flex items-center justify-center ${
                                  parity.descriptionStatus === "synced"
                                    ? "bg-emerald-500/20 text-emerald-300 border border-emerald-400/40"
                                    : "bg-amber-500/20 text-amber-200 border border-amber-400/40"
                                }`}
                              >
                                {parity.descriptionStatus === "synced" ? "✓" : "4"}
                              </span>
                              <h4 className="text-xs font-semibold text-zinc-100">
                                Description Parity ·{" "}
                                <span
                                  className={
                                    parity.descriptionStatus === "synced"
                                      ? "text-emerald-300"
                                      : "text-amber-300"
                                  }
                                >
                                  {parity.descriptionStatus === "synced"
                                    ? "In Sync"
                                    : parity.descriptionStatus === "missing_cf"
                                      ? "Not generated for CurseForge yet"
                                      : parity.descriptionStatus === "missing_nexus"
                                        ? "Not generated for Nexus yet"
                                        : parity.descriptionStatus === "out_of_sync"
                                          ? "Out of Sync"
                                          : "Empty"}
                                </span>
                              </h4>
                            </div>
                            <p className="text-xs text-zinc-400 pl-7">
                              Convert between Nexus BBCode and CurseForge HTML while keeping headings, lists, links, spoilers, and screenshots clean.
                            </p>
                          </div>
                          <div className="flex flex-wrap gap-2">
                            <button
                              type="button"
                              className={BTN}
                              disabled={!nexusBbcode.trim()}
                              onClick={() => void handleConvertNexusToCf(true)}
                            >
                              Nexus <ArrowRight size={11} /> Copy CF HTML &amp; Open CF
                            </button>
                            <button
                              type="button"
                              className={BTN}
                              disabled={!cfHtml.trim()}
                              onClick={() => {
                                handleConvertCfToNexus();
                                setPagePlatformTab("nexus");
                              }}
                            >
                              CurseForge <ArrowRight size={11} /> Nexus BBCode
                            </button>
                            <button
                              type="button"
                              className={BTN}
                              disabled={!nexusBbcode.trim()}
                              onClick={async () => {
                                await navigator.clipboard.writeText(bbcodeToMarkdown(nexusBbcode));
                                flashCopied("p-md");
                              }}
                            >
                              {copiedFlag === "p-md" ? <Check size={12} className="text-emerald-300" /> : <FileText size={12} />}
                              Copy GitHub Markdown
                            </button>
                          </div>
                        </div>
                      </section>

                      {/* Step 5: Archive Upload */}
                      <section className={CARD}>
                        <div className="flex flex-wrap items-center justify-between gap-3">
                          <div className="space-y-1">
                            <div className="flex items-center gap-2">
                              <span className="w-5 h-5 rounded-full text-[11px] font-bold flex items-center justify-center bg-sky-500/20 text-sky-300 border border-sky-400/40">
                                5
                              </span>
                              <h4 className="text-xs font-semibold text-zinc-100">
                                Package &amp; Upload Matching Mod Archive
                              </h4>
                            </div>
                            <p className="text-xs text-zinc-400 pl-7">
                              Ship the exact same sterilized ZIP (with dragonwilds-sync.json) to Nexus Mods, CurseForge, and GitHub Releases in one pass.
                            </p>
                          </div>
                          <button
                            type="button"
                            className={BTN_PRIMARY}
                            onClick={() => {
                              setEnableCurseForge(true);
                              setWorkspaceTab("publish");
                            }}
                          >
                            <UploadCloud size={13} /> Open Publish Files →
                          </button>
                        </div>
                      </section>
                    </div>
                  )}
                </div>
              )}

              {/* Sleek Slide-Over Right Change History Drawer (never squishes or clips the 2-way editor!) */}
              {historyOpen && workspaceTab === "page" && (
                <>
                  <div
                    className="fixed inset-0 z-30 bg-black/30 backdrop-blur-[1px]"
                    onClick={() => setHistoryOpen(false)}
                  />
                  <div className="fixed top-12 right-3 bottom-3 w-[min(350px,92vw)] z-40">
                    <AuthorChangeHistoryPanel
                      modName={activeMod.name}
                      current={{
                        nexusSummary,
                        nexusBbcode,
                        cfHtml,
                        extras: pageExtras,
                      }}
                      liveBaseline={liveBaseline}
                      entries={changeLog}
                      hasUncommitted={hasLocalDraft || draftDirty}
                      onSaveCheckpoint={(label) => {
                        writeLocalDraft(activeMod.key, {
                          nexusSummary,
                          nexusBbcode,
                          cfHtml,
                          savedAt: Date.now(),
                        });
                        savePageExtras(activeMod.key, pageExtras);
                        setHasLocalDraft(true);
                        setDraftRevision((r) => r + 1);
                        recordSnapshotAfterChange(
                          label || "Manual checkpoint",
                          "checkpoint",
                          { nexusSummary, nexusBbcode, cfHtml, extras: pageExtras }
                        );
                        setPageNotice(`Saved checkpoint "${label || "Manual checkpoint"}".`);
                      }}
                      onRevertToEntry={handleRevertToHistoryEntry}
                      onRevertToLive={handleDiscardDraft}
                      onClearLog={() => {
                        clearChangeLog(activeMod.key);
                        setChangeLog([]);
                      }}
                      onClose={() => setHistoryOpen(false)}
                    />
                  </div>
                </>
              )}

              {/* ==================== WORKSPACE TAB 2: GALLERY, COMPARE & VIDEOS ==================== */}
              {workspaceTab === "gallery" && (
                <div className="space-y-4">
                  {/* Local Drag & Drop Media + Animated GIF Studio */}
                  <AuthorMediaDropzone
                    modKey={activeMod.key}
                    modName={activeMod.name}
                    media={stagedMedia}
                    nexusImagesUrl={nexusEditImagesUrl}
                    cfImagesUrl={activeMod.curseforgeProjectId ? cfImagesUrl : null}
                    githubRepo={linkGithubInput || activeMod.githubRepo || null}
                    githubConfigured={Boolean(status?.githubConfigured)}
                    onMediaChange={setStagedMedia}
                    onInsertHosted={(img, target) => {
                      pushUndoSnapshot(`Insert media: ${img.title}`);
                      if (target === "nexus") {
                        insertIntoNexus(`\n${formatSingleImageSnippet(img, "bbcode", imgInsertStyle)}\n`);
                        setPagePlatformTab("nexus");
                      } else {
                        insertIntoCf(`\n${formatSingleImageSnippet(img, "html", imgInsertStyle)}\n`);
                        setPagePlatformTab("curseforge");
                      }
                      setDraftDirty(true);
                      setWorkspaceTab("page");
                    }}
                    onInspectLocal={(item) => {
                      const src = convertFileSrc(item.localPath);
                      setMediaModal({
                        open: true,
                        mode: "lightbox",
                        index: 0,
                        adHocImage: {
                          id: item.id,
                          title: item.title,
                          url: src,
                          source: "Local",
                        },
                      });
                    }}
                    onNotify={(msg) => {
                      setPageError(null);
                      setPageNotice(msg);
                    }}
                    onError={(msg) => setPageError(msg)}
                  />

                  {/* Nexus Gallery */}
                  <section className={CARD}>
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <h3 className="text-xs font-semibold text-amber-200">
                          Nexus Mods Gallery ({nexusGallery.length})
                        </h3>
                        <p className="text-[11px] text-zinc-400">
                          Click any image for full-screen Lightbox inspection, or compare Before/After screenshots side-by-side.
                        </p>
                      </div>
                      <div className="flex flex-wrap items-center gap-1.5">
                        <button
                          type="button"
                          className="inline-flex h-8 items-center justify-center gap-1.5 rounded-lg px-2.5 text-xs font-semibold bg-amber-400/15 hover:bg-amber-400/25 text-amber-200 border border-amber-400/35 whitespace-nowrap transition-colors"
                          onClick={() =>
                            setMediaModal({ open: true, mode: "compare", index: 0 })
                          }
                        >
                          <SlidersHorizontal size={12} /> Compare
                        </button>
                        <button
                          type="button"
                          className={BTN}
                          disabled={downloadingGallery || nexusGallery.length === 0}
                          onClick={() => void handleDownloadGallery(nexusGallery, "Nexus")}
                        >
                          {downloadingGallery ? (
                            <Loader2 size={12} className="animate-spin" />
                          ) : (
                            <Download size={12} />
                          )}
                          Download All
                        </button>
                        <button
                          type="button"
                          className={BTN}
                          onClick={() => openLink(nexusEditImagesUrl)}
                        >
                          <ImagePlus size={12} /> Upload on Nexus
                        </button>
                        <button
                          type="button"
                          className={BTN}
                          disabled={loadingNexusDetails || !status?.nexusConfigured}
                          onClick={() => void pullNexusForMod(activeMod, false, true)}
                        >
                          <RefreshCw size={12} className={loadingNexusDetails ? "animate-spin" : ""} />
                          Refresh
                        </button>
                        <button
                          type="button"
                          className={BTN}
                          disabled={nexusGallery.length === 0}
                          onClick={() => {
                            insertIntoNexus(
                              `\n${formatGallerySnippet(nexusGallery, "bbcode", "centered")}\n`
                            );
                            setWorkspaceTab("page");
                          }}
                        >
                          Insert All
                        </button>
                      </div>
                    </div>

                    {nexusGallery.length === 0 ? (
                      <p className="text-xs text-zinc-500 py-4 text-center">
                        No Nexus gallery images pulled for this mod yet.
                      </p>
                    ) : (
                      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-3">
                        {nexusGallery.map((img, i) => (
                          <div
                            key={`nx-${img.id}-${i}`}
                            {...imageContextMenu(img, i, `Nexus Image ${i + 1}`)}
                            className="rounded-lg overflow-hidden border border-white/10 hover:border-amber-400/45 bg-black/40 transition-colors"
                          >
                            <button
                              type="button"
                              onClick={() =>
                                setMediaModal({
                                  open: true,
                                  mode: "lightbox",
                                  index: i,
                                  adHocImage: null,
                                })
                              }
                              title="Click to inspect full-screen in Lightbox"
                              className="group relative block w-full h-28 overflow-hidden"
                            >
                              <img
                                src={img.largeThumbnailUrl || img.thumbnailUrl || img.url}
                                alt={img.title || `Image ${i + 1}`}
                                className="w-full h-28 object-cover group-hover:scale-105 transition-transform duration-200"
                              />
                              <span className="absolute bottom-1.5 right-1.5 opacity-0 group-hover:opacity-100 px-1.5 py-0.5 rounded bg-black/80 text-[10px] text-zinc-100 transition-opacity">
                                Inspect
                              </span>
                            </button>
                            <div className="p-2 space-y-1.5 bg-zinc-950/90">
                              <div className="text-[11px] text-zinc-200 truncate" title={img.title || img.url}>
                                {img.title || `Nexus Image ${i + 1}`}
                              </div>
                              <div className="flex gap-1">
                                <button
                                  type="button"
                                  className="flex-1 rounded py-1 text-[10px] font-semibold bg-amber-400/15 hover:bg-amber-400 hover:text-zinc-950 text-amber-200"
                                  onClick={() => {
                                    insertIntoNexus(
                                      `\n${formatSingleImageSnippet(img, "bbcode", imgInsertStyle)}\n`
                                    );
                                    setWorkspaceTab("page");
                                  }}
                                >
                                  + Nexus
                                </button>
                                <button
                                  type="button"
                                  className="flex-1 rounded py-1 text-[10px] font-semibold bg-orange-400/15 hover:bg-orange-400 hover:text-zinc-950 text-orange-200"
                                  onClick={() => {
                                    insertIntoCf(
                                      `\n${formatSingleImageSnippet(img, "html", imgInsertStyle)}\n`
                                    );
                                    setWorkspaceTab("page");
                                  }}
                                >
                                  + CF
                                </button>
                                <button
                                  type="button"
                                  className="rounded px-1.5 py-1 text-[10px] bg-white/[.06] hover:bg-white/[.14] text-zinc-300"
                                  title="Copy image URL"
                                  onClick={() => void navigator.clipboard.writeText(img.url)}
                                >
                                  <Copy size={11} />
                                </button>
                              </div>
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </section>

                  {/* CurseForge Screenshots */}
                  <section className={CARD}>
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <h3 className="text-xs font-semibold text-orange-300">
                          CurseForge Screenshots ({cfGallery.length})
                        </h3>
                        <p className="text-[11px] text-zinc-400">
                          Pulled from your linked CurseForge project. Insert them into either editor or copy CDN URLs.
                        </p>
                      </div>
                      <div className="flex flex-wrap gap-1.5">
                        <button
                          type="button"
                          className={BTN}
                          onClick={() => openLink(cfImagesUrl)}
                        >
                          <ImagePlus size={12} /> Manage on CurseForge
                        </button>
                        <button
                          type="button"
                          className={BTN}
                          disabled={
                            loadingCfDetails ||
                            !status?.curseforgeCoreConfigured ||
                            !activeMod.curseforgeProjectId
                          }
                          onClick={() =>
                            void pullCurseForgeForMod(
                              String(activeMod.curseforgeProjectId || ""),
                              false
                            )
                          }
                        >
                          <RefreshCw size={12} className={loadingCfDetails ? "animate-spin" : ""} />
                          Refresh
                        </button>
                      </div>
                    </div>

                    {!activeMod.curseforgeProjectId ? (
                      <div className="text-xs text-zinc-400 py-4 text-center space-y-2">
                        <p>Link a CurseForge project under Platform Links to pull CurseForge screenshots here.</p>
                        <button type="button" className={BTN} onClick={() => setWorkspaceTab("links")}>
                          Link CurseForge Project →
                        </button>
                      </div>
                    ) : cfGallery.length === 0 ? (
                      <p className="text-xs text-zinc-500 py-4 text-center">
                        No screenshots found on CurseForge for project #{activeMod.curseforgeProjectId}.
                      </p>
                    ) : (
                      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-3">
                        {cfGallery.map((img, i) => (
                          <div
                            key={`cf-${img.id}-${i}`}
                            {...imageContextMenu(img, nexusGallery.length + i, `CF Screenshot ${i + 1}`)}
                            className="rounded-lg overflow-hidden border border-white/10 hover:border-orange-400/45 bg-black/40 transition-colors"
                          >
                            <button
                              type="button"
                              onClick={() =>
                                setMediaModal({
                                  open: true,
                                  mode: "lightbox",
                                  index: nexusGallery.length + i,
                                  adHocImage: null,
                                })
                              }
                              title="Click to inspect full-screen in Lightbox"
                              className="group relative block w-full h-28 overflow-hidden"
                            >
                              <img
                                src={img.thumbnailUrl || img.url}
                                alt={img.title || `CF Image ${i + 1}`}
                                className="w-full h-28 object-cover group-hover:scale-105 transition-transform duration-200"
                              />
                              <span className="absolute bottom-1.5 right-1.5 opacity-0 group-hover:opacity-100 px-1.5 py-0.5 rounded bg-black/80 text-[10px] text-zinc-100 transition-opacity">
                                Inspect
                              </span>
                            </button>
                            <div className="p-2 space-y-1.5 bg-zinc-950/90">
                              <div className="text-[11px] text-zinc-200 truncate" title={img.title || img.url}>
                                {img.title || `CF Screenshot ${i + 1}`}
                              </div>
                              <div className="flex gap-1">
                                <button
                                  type="button"
                                  className="flex-1 rounded py-1 text-[10px] font-semibold bg-amber-400/15 hover:bg-amber-400 hover:text-zinc-950 text-amber-200"
                                  onClick={() => {
                                    insertIntoNexus(
                                      `\n${formatSingleImageSnippet(img, "bbcode", imgInsertStyle)}\n`
                                    );
                                    setWorkspaceTab("page");
                                  }}
                                >
                                  + Nexus
                                </button>
                                <button
                                  type="button"
                                  className="flex-1 rounded py-1 text-[10px] font-semibold bg-orange-400/15 hover:bg-orange-400 hover:text-zinc-950 text-orange-200"
                                  onClick={() => {
                                    insertIntoCf(
                                      `\n${formatSingleImageSnippet(img, "html", imgInsertStyle)}\n`
                                    );
                                    setWorkspaceTab("page");
                                  }}
                                >
                                  + CF
                                </button>
                                <button
                                  type="button"
                                  className="rounded px-1.5 py-1 text-[10px] bg-white/[.06] hover:bg-white/[.14] text-zinc-300"
                                  onClick={() => void navigator.clipboard.writeText(img.url)}
                                >
                                  <Copy size={11} />
                                </button>
                              </div>
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </section>
                  {/* Linked YouTube Channel & YouTube Studio Integration */}
                  <AuthorYouTubeStudioCard
                    channel={youtubeChannel}
                    loading={loadingYoutube}
                    modName={activeMod.name}
                    modVersion={nexusDetails?.version || version}
                    modSummary={nexusSummary || nexusDetails?.summary}
                    nexusPageUrl={activeMod.nexusMod?.pageUrl ?? null}
                    cfPageUrl={cfDetails?.pageUrl ?? null}
                    tags={pageExtras.tags}
                    linkedVideoIds={linkedVideoIds}
                    onLinkChannel={handleLinkYouTubeChannel}
                    onRefreshChannel={handleRefreshYouTubeChannel}
                    onUnlinkChannel={handleUnlinkYouTubeChannel}
                    onLinkVideoToMod={handleLinkYouTubeVideoToMod}
                    onInsertVideo={handleInsertYouTubeVideo}
                  />

                  {/* Video Links & Embeds (YouTube / Streamable / Vimeo) */}
                  <section className={CARD}>
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <h3 className="text-xs font-semibold text-sky-300 flex items-center gap-1.5">
                          <Video size={14} /> Videos &amp; Showcases ({pageExtras.videos.length})
                        </h3>
                        <p className="text-[11px] text-zinc-400">
                          Paste any YouTube, Streamable, or Vimeo link to save with this mod, preview thumbnails, and embed into Nexus BBCode or CurseForge HTML in 1 click.
                        </p>
                      </div>
                      {activeMod.nexusModId && (
                        <button
                          type="button"
                          className={BTN}
                          onClick={() =>
                            openLink(
                              `https://www.nexusmods.com/${activeMod.nexusDomain}/mods/edit/?id=${activeMod.nexusModId}&step=videos`
                            )
                          }
                        >
                          <ExternalLink size={12} /> Nexus Videos Step
                        </button>
                      )}
                    </div>

                    <form
                      className="flex flex-wrap items-end gap-2"
                      onSubmit={(e) => {
                        e.preventDefault();
                        handleAddVideoLink();
                      }}
                    >
                      <label className="flex-1 min-w-[220px] text-xs text-zinc-400">
                        Video URL (YouTube, youtu.be, Shorts, Streamable, Vimeo)
                        <input
                          className={`${INPUT} mt-1`}
                          placeholder="https://www.youtube.com/watch?v=..."
                          value={newVideoUrl}
                          onChange={(e) => setNewVideoUrl(e.target.value)}
                        />
                      </label>
                      <label className="w-48 text-xs text-zinc-400">
                        Title / Caption
                        <input
                          className={`${INPUT} mt-1`}
                          placeholder="Showcase Trailer"
                          value={newVideoTitle}
                          onChange={(e) => setNewVideoTitle(e.target.value)}
                        />
                      </label>
                      <button
                        type="submit"
                        disabled={!newVideoUrl.trim()}
                        className={BTN_PRIMARY}
                      >
                        <Plus size={12} /> Add Video
                      </button>
                    </form>

                    {pageExtras.videos.length === 0 ? (
                      <p className="text-xs text-zinc-500 py-2 text-center">
                        No videos added for this mod yet.
                      </p>
                    ) : (
                      <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-3">
                        {pageExtras.videos.map((vid) => (
                          <div
                            key={vid.id}
                            className="rounded-lg overflow-hidden border border-white/10 bg-black/40 flex flex-col"
                          >
                            {vid.thumbnailUrl ? (
                              <button
                                type="button"
                                onClick={() => openLink(vid.url)}
                                className="relative group block w-full h-32 bg-black overflow-hidden"
                              >
                                <img
                                  src={vid.thumbnailUrl}
                                  alt={vid.title}
                                  className="w-full h-32 object-cover group-hover:scale-105 transition-transform"
                                />
                                <span className="absolute inset-0 flex items-center justify-center bg-black/35 group-hover:bg-black/20 transition-colors">
                                  <span className="w-10 h-10 rounded-full bg-red-600/90 text-white flex items-center justify-center shadow-lg">
                                    <Play size={16} fill="currentColor" />
                                  </span>
                                </span>
                              </button>
                            ) : (
                              <button
                                type="button"
                                onClick={() => openLink(vid.url)}
                                className="h-24 bg-zinc-950 flex flex-col items-center justify-center gap-1 text-zinc-400 hover:text-sky-300"
                              >
                                <Video size={20} />
                                <span className="text-[10.5px] uppercase">{vid.provider}</span>
                              </button>
                            )}
                            <div className="p-2.5 space-y-2 bg-zinc-950/90 flex-1 flex flex-col justify-between">
                              <div>
                                <div className="text-xs font-medium text-zinc-100 truncate">
                                  {vid.title}
                                </div>
                                <div className="text-[10px] text-zinc-500 truncate font-mono">
                                  {vid.url}
                                </div>
                              </div>
                              <div className="flex items-center gap-1">
                                <button
                                  type="button"
                                  className="flex-1 rounded py-1 text-[10px] font-semibold bg-amber-400/15 hover:bg-amber-400 hover:text-zinc-950 text-amber-200"
                                  onClick={() => {
                                    pushUndoSnapshot(`Insert video: ${vid.title}`);
                                    insertIntoNexus(`\n${formatVideoSnippet(vid, "bbcode")}\n`);
                                    setDraftDirty(true);
                                    setWorkspaceTab("page");
                                    setPagePlatformTab("nexus");
                                  }}
                                >
                                  + Nexus
                                </button>
                                <button
                                  type="button"
                                  className="flex-1 rounded py-1 text-[10px] font-semibold bg-orange-400/15 hover:bg-orange-400 hover:text-zinc-950 text-orange-200"
                                  onClick={() => {
                                    pushUndoSnapshot(`Insert video: ${vid.title}`);
                                    insertIntoCf(`\n${formatVideoSnippet(vid, "html")}\n`);
                                    setDraftDirty(true);
                                    setWorkspaceTab("page");
                                    setPagePlatformTab("curseforge");
                                  }}
                                >
                                  + CF
                                </button>
                                <button
                                  type="button"
                                  title="Open video link"
                                  onClick={() => openLink(vid.url)}
                                  className="rounded px-1.5 py-1 text-[10px] bg-white/[.06] hover:bg-white/[.14] text-zinc-300"
                                >
                                  <ExternalLink size={11} />
                                </button>
                                <button
                                  type="button"
                                  title="Remove video"
                                  onClick={() => handleRemoveVideoLink(vid.id)}
                                  className="rounded px-1.5 py-1 text-[10px] bg-white/[.06] hover:bg-rose-500/20 text-zinc-400 hover:text-rose-300"
                                >
                                  <Trash2 size={11} />
                                </button>
                              </div>
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </section>
                </div>
              )}

              {/* ==================== WORKSPACE TAB 3: FILES & PUBLISH ==================== */}
              {workspaceTab === "publish" && (() => {
                const pendingCount = fileQueue.filter((q) => q.status !== "done").length;
                const consolidated = buildConsolidatedChangelog(
                  fileQueue,
                  changelog,
                  prefixChangelogWithFile
                );
                return (
                <div className="space-y-4">
                  {/* Minimal Sub-Mode Strip (no heavy outer box) */}
                  <div className="flex flex-wrap items-center justify-between gap-2 px-0.5">
                    <div className="inline-flex items-center gap-1 rounded-xl border border-white/[.07] bg-zinc-950/60 p-1">
                      <button
                        type="button"
                        onClick={() => setFilesSubTab("upload")}
                        className={`inline-flex h-7 items-center gap-1.5 rounded-lg px-3 text-xs font-medium whitespace-nowrap ${
                          filesSubTab === "upload"
                            ? "bg-amber-300/[.15] text-amber-100 border border-amber-300/30"
                            : "text-zinc-400 hover:text-zinc-100 border border-transparent"
                        }`}
                      >
                        <UploadCloud size={13} /> Release Queue
                        {pendingCount > 0 && (
                          <span className="px-1.5 py-0.2 rounded-full bg-amber-300/20 text-amber-100 text-[10px] font-semibold">
                            {pendingCount}
                          </span>
                        )}
                      </button>
                      <button
                        type="button"
                        onClick={() => setFilesSubTab("automation")}
                        className={`inline-flex h-7 items-center gap-1.5 rounded-lg px-3 text-xs font-medium whitespace-nowrap ${
                          filesSubTab === "automation"
                            ? "bg-sky-400/[.15] text-sky-100 border border-sky-400/30"
                            : "text-zinc-400 hover:text-zinc-100 border border-transparent"
                        }`}
                      >
                        <CalendarClock size={13} /> Automation &amp; Schedule
                      </button>
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                      {uploadDraftSavedAt ? (
                        <span
                          className="px-2.5 py-1 rounded-full bg-emerald-400/[.08] text-emerald-300 border border-emerald-400/20"
                          title="Staged files, slots, and changelogs are saved locally — safe to close Sync without committing"
                        >
                          Saved{" "}
                          {new Date(uploadDraftSavedAt).toLocaleTimeString([], {
                            hour: "numeric",
                            minute: "2-digit",
                          })}
                        </span>
                      ) : uploadDraftDirty ? (
                        <span className="px-2.5 py-1 rounded-full bg-amber-300/[.1] text-amber-200 border border-amber-300/20">
                          Saving draft…
                        </span>
                      ) : null}
                      <button
                        type="button"
                        className={BTN}
                        disabled={(queueRunning && uploadingMod?.key === activeMod.key) || publishing}
                        onClick={handleSaveUploadDraftNow}
                        title="Save staged upload files & changelogs locally"
                      >
                        <Save size={12} /> Save Draft
                      </button>
                      {(uploadDraftSavedAt !== null ||
                        fileQueue.length > 0 ||
                        changelog.trim().length > 0 ||
                        archivePath.trim().length > 0) && (
                        <button
                          type="button"
                          className="inline-flex h-8 items-center justify-center gap-1 rounded-xl px-2.5 text-xs font-medium border border-white/[.08] bg-white/[.03] hover:bg-rose-500/15 hover:border-rose-400/30 text-zinc-400 hover:text-rose-200 disabled:opacity-40 whitespace-nowrap"
                          disabled={(queueRunning && uploadingMod?.key === activeMod.key) || publishing}
                          onClick={handleDiscardUploadDraft}
                          title="Discard staged upload draft"
                        >
                          <Trash2 size={12} /> Discard
                        </button>
                      )}
                    </div>
                  </div>

                  {filesSubTab === "automation" ? (
                    <AuthorAutomationPanel
                      modKey={activeMod.key}
                      modName={activeMod.name}
                      nexusV3Id={activeMod.nexusV3Id}
                      nexusModId={activeMod.nexusModId}
                      curseforgeProjectId={activeMod.curseforgeProjectId}
                      defaultGithubRepo={linkGithubInput || activeMod.githubRepo}
                      nexusSlots={nexusSlots}
                      stagedQueue={fileQueue}
                      stagedChangelog={consolidated.text || changelog}
                      postChangelogToNexus={postChangelogToNexus}
                      archiveExistingVersion={pubNexusArchivePrev}
                      updateModVersion={pubNexusUpdateVer}
                      cfChangelogType={cfChangelogType}
                      cfGameVersions={cfSelectedVersions}
                      onRefreshModAfterSync={() => {
                        void loadSlotsForMod(activeMod);
                        void loadChangelogsForMod(activeMod);
                        void refreshAll(onlyDragonwilds);
                      }}
                      onNotify={(msg) => {
                        setPageError(null);
                        setPageNotice(msg);
                      }}
                      onError={(msg) => setPageError(msg)}
                    />
                  ) : (
                    <>
                  {/* ==================== RELEASE FILE QUEUE ==================== */}
                  <section className={CARD}>
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <div>
                        <h3 className="text-sm font-semibold text-zinc-100 flex items-center gap-2 flex-wrap">
                          <UploadCloud size={15} className="text-amber-300" />
                          Release Queue
                          {fileQueue.length > 0 && (
                            <span className="px-2 py-0.5 rounded-full bg-white/[.06] text-[10.5px] font-mono text-zinc-300">
                              {fileQueue.length} {fileQueue.length === 1 ? "file" : "files"}
                              {(() => {
                                const totalBytes = fileQueue.reduce(
                                  (sum, q) => sum + (q.fileSizeBytes ?? 0),
                                  0
                                );
                                return totalBytes > 0 ? ` · ${formatBytes(totalBytes)}` : "";
                              })()}
                            </span>
                          )}
                          <span
                            className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-emerald-400/[.08] text-emerald-300 border border-emerald-400/20 text-[10px] font-medium"
                            title="Uploads up to 3 small files (< 50 MB) simultaneously, or 2 small files alongside a large file"
                          >
                            <Zap size={10} /> Smart parallel (up to 3x)
                          </span>
                        </h3>
                        <p className="text-[11px] text-zinc-400 mt-0.5">
                          Drop archives here or add files. Write changes on each file and Sync consolidates them into one release changelog.
                        </p>
                      </div>
                      <div className="flex flex-wrap items-center gap-1.5">
                        <button
                          type="button"
                          className={BTN}
                          disabled={queueRunning && uploadingMod?.key === activeMod.key}
                          onClick={() => {
                            const linkedLocal = allMods.find((m) => m.id === activeMod.localModId);
                            if (linkedLocal) {
                              setPackageTarget({
                                sourcePath: linkedLocal.stagingPath,
                                modName: linkedLocal.name,
                                lane: linkedLocal.lane,
                                version: linkedLocal.version,
                                author: linkedLocal.author,
                              });
                            } else {
                              setPackagePickerOpen(true);
                            }
                          }}
                        >
                          <Package size={12} /> Package Mod
                        </button>
                        <button
                          type="button"
                          className={BTN}
                          disabled={queueRunning && uploadingMod?.key === activeMod.key}
                          onClick={async () => {
                            const picked = await openDialog({
                              multiple: true,
                              title: `Select mod archives to upload for ${activeMod.name}`,
                              filters: [
                                { name: "Mod Archives", extensions: ["zip", "7z", "rar"] },
                              ],
                            });
                            const paths = Array.isArray(picked)
                              ? picked.filter((p): p is string => typeof p === "string")
                              : typeof picked === "string"
                                ? [picked]
                                : [];
                            if (paths.length > 0) queueArchivesForUpload(paths);
                          }}
                        >
                          <Plus size={12} /> Add Files
                        </button>
                        {fileQueue.length > 0 && (
                          <>
                            <button
                              type="button"
                              className="inline-flex h-8 items-center justify-center rounded-xl px-2.5 text-xs text-zinc-400 hover:text-zinc-100 hover:bg-white/[.05] disabled:opacity-40"
                              disabled={queueRunning && uploadingMod?.key === activeMod.key}
                              onClick={() => {
                                setFileQueue([]);
                                setUploadDraftDirty(true);
                              }}
                            >
                              Clear
                            </button>
                            <button
                              type="button"
                              className={BTN_PRIMARY}
                              disabled={
                                queueRunning ||
                                fileQueue.every(
                                  (q) => q.status === "done" || (!q.toNexus && !q.toCurseForge)
                                )
                              }
                              title={
                                queueRunning && uploadingMod && uploadingMod.key !== activeMod.key
                                  ? `Waiting for background upload (${uploadingMod.name}) to finish — you can keep staging & saving drafts here`
                                  : undefined
                              }
                              onClick={() => void handleUploadFileQueue()}
                            >
                              {queueRunning ? (
                                <Loader2 size={13} className="animate-spin" />
                              ) : (
                                <Send size={13} />
                              )}
                              {queueRunning && uploadingMod && uploadingMod.key !== activeMod.key
                                ? `Wait for ${uploadingMod.name}…`
                                : `Upload Queue (${pendingCount})`}
                            </button>
                          </>
                        )}
                      </div>
                    </div>

                    {hideGate && hideGate.modKey === activeMod.key && (
                      <div
                        role="status"
                        className={`rounded-xl border p-3.5 space-y-2.5 text-xs ${
                          hideGate.phase === "ready_to_unhide"
                            ? "border-emerald-400/35 bg-emerald-500/[.08]"
                            : hideGate.phase === "kept_hidden_on_error"
                              ? "border-rose-400/35 bg-rose-500/[.08]"
                              : "border-amber-300/35 bg-amber-300/[.08]"
                        }`}
                      >
                        <div className="flex flex-wrap items-start justify-between gap-2">
                          <div className="space-y-1 min-w-0 flex-1">
                            <div className="font-semibold text-zinc-100 flex items-center gap-1.5">
                              {hideGate.phase === "ready_to_unhide" ? (
                                <>
                                  <Eye size={14} className="text-emerald-300" />
                                  All files uploaded — Ready to unhide mod on Nexus
                                </>
                              ) : hideGate.phase === "kept_hidden_on_error" ? (
                                <>
                                  <EyeOff size={14} className="text-rose-300" />
                                  Upload incomplete — Mod kept safely hidden on Nexus
                                </>
                              ) : (
                                <>
                                  <EyeOff size={14} className="text-amber-300" />
                                  Hide mod on Nexus before File #1 uploads
                                </>
                              )}
                              {hideGate.checking && (
                                <Loader2 size={12} className="animate-spin text-amber-200" />
                              )}
                            </div>
                            <p className="text-[11px] text-zinc-300 leading-relaxed">
                              {hideGate.phase === "ready_to_unhide"
                                ? "All queued files finished uploading. Click Manage → Unhide mod on Nexus — Sync checks automatically every few seconds and confirms once live."
                                : hideGate.phase === "kept_hidden_on_error"
                                  ? "One or more files failed to upload, so Sync kept your mod hidden to protect players from a half-updated release. Retry the failed files below to finish."
                                  : "Nexus Mods' public API doesn't expose a direct hide/unhide endpoint yet. Click Manage → Hide mod on the opened Nexus page — Sync detects Hidden automatically and starts uploading immediately."}
                            </p>
                          </div>
                          <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                            <button
                              type="button"
                              className={BTN}
                              onClick={() => openNexusVisibilityPage(activeMod)}
                            >
                              <ExternalLink size={12} />
                              {hideGate.phase === "ready_to_unhide"
                                ? "Open Nexus to Unhide"
                                : "Open Nexus Page"}
                            </button>
                            {hideGate.phase === "kept_hidden_on_error" ? (
                              <button
                                type="button"
                                className={BTN_PRIMARY}
                                disabled={queueRunning}
                                onClick={() => {
                                  setHideGate(null);
                                  void handleUploadFileQueue(undefined, { skipHideGate: true });
                                }}
                              >
                                <RefreshCw size={12} /> Retry Failed Files
                              </button>
                            ) : (
                              <button
                                type="button"
                                className={BTN_PRIMARY}
                                disabled={hideGate.checking}
                                onClick={() => void checkHideGateStatusNow()}
                              >
                                <RefreshCw
                                  size={12}
                                  className={hideGate.checking ? "animate-spin" : ""}
                                />
                                {hideGate.phase === "ready_to_unhide"
                                  ? "Verify Live"
                                  : "Verify Hidden & Start"}
                              </button>
                            )}
                            {hideGate.phase === "awaiting_hide" && (
                              <button
                                type="button"
                                className={BTN}
                                onClick={() => {
                                  const resumeOnly = hideGate.onlyId;
                                  setHideGate(null);
                                  void handleUploadFileQueue(resumeOnly, { skipHideGate: true });
                                }}
                              >
                                Upload Anyway
                              </button>
                            )}
                            <button
                              type="button"
                              className="inline-flex h-8 items-center px-2 text-xs text-zinc-400 hover:text-zinc-100"
                              onClick={() => setHideGate(null)}
                            >
                              Dismiss
                            </button>
                          </div>
                        </div>
                      </div>
                    )}

                    {atomicPhase && (
                      <div
                        className={`rounded-xl border px-3.5 py-3 text-xs space-y-2 ${
                          atomicPhase.phase === "aborted"
                            ? "border-rose-400/35 bg-rose-500/[.09]"
                            : atomicPhase.phase === "publishing"
                              ? "border-emerald-400/35 bg-emerald-500/[.08]"
                              : "border-sky-400/30 bg-sky-500/[.08]"
                        }`}
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="space-y-0.5 min-w-0 flex-1">
                            <div className="font-semibold text-zinc-100 flex flex-wrap items-center gap-1.5">
                              {uploadingMod && uploadingMod.key !== activeMod.key && (
                                <span className="px-1.5 py-0.5 rounded bg-sky-400/20 text-sky-200 text-[10px] font-semibold">
                                  Background: {uploadingMod.name}
                                </span>
                              )}
                              {atomicPhase.phase === "aborted" ? (
                                <>
                                  <Shield size={13} className="text-rose-300" />
                                  Staging stopped — 0 files published to your live Nexus page
                                </>
                              ) : atomicPhase.phase === "publishing" ? (
                                <>
                                  <Loader2 size={13} className="animate-spin text-emerald-300" />
                                  Phase 2 of 2 · Publishing all {atomicPhase.total} staged files live together ({atomicPhase.completed}/{atomicPhase.total})
                                </>
                              ) : (
                                <>
                                  <Shield size={13} className="text-sky-300" />
                                  Phase 1 of 2 · Staging privately on Nexus ({atomicPhase.completed}/{atomicPhase.total} ready) — live mod page untouched
                                </>
                              )}
                            </div>
                            <p className="text-[11px] text-zinc-300">
                              {atomicPhase.phase === "aborted"
                                ? `${atomicPhase.completed} of ${atomicPhase.total} file${atomicPhase.total === 1 ? "" : "s"} already staged privately and saved. Fix the failed file and click Retry — already-staged files will not re-upload.`
                                : atomicPhase.phase === "publishing"
                                  ? `Attaching ${atomicPhase.currentName || "staged files"} onto Nexus file slots now (~1–2s total)…`
                                  : `Uploading ${atomicPhase.currentName || "archive"} to Nexus private staging. Nothing goes live until every queued file succeeds.`}
                            </p>
                          </div>
                          {atomicPhase.phase === "aborted" && (
                            <div className="flex items-center gap-1.5 shrink-0">
                              <button
                                type="button"
                                className={BTN_PRIMARY}
                                disabled={queueRunning}
                                onClick={() => {
                                  setAtomicPhase(null);
                                  void handleUploadFileQueue(undefined, { skipHideGate: true });
                                }}
                              >
                                <RefreshCw size={12} /> Retry Failed &amp; Publish All
                              </button>
                              <button
                                type="button"
                                className="inline-flex h-8 items-center px-2 text-xs text-zinc-400 hover:text-zinc-100"
                                onClick={() => setAtomicPhase(null)}
                              >
                                Dismiss
                              </button>
                            </div>
                          )}
                        </div>
                      </div>
                    )}

                    {queueRunning && publishProgress && (
                      <div
                        className={`space-y-1.5 rounded-xl border px-3.5 py-2.5 ${
                          uploadingMod && uploadingMod.key !== activeMod.key
                            ? "border-sky-400/30 bg-sky-400/[.06]"
                            : "border-amber-300/25 bg-amber-300/[.06]"
                        }`}
                      >
                        <div className="flex flex-wrap justify-between gap-2 text-[11.5px] text-zinc-200">
                          <span>
                            {uploadingMod && uploadingMod.key !== activeMod.key && (
                              <span className="mr-1.5 rounded bg-sky-500/20 border border-sky-400/35 px-1.5 py-0.5 text-[10px] font-semibold text-sky-200">
                                Background: {uploadingMod.name}
                              </span>
                            )}
                            <strong className="text-amber-200">{publishProgress.provider}</strong> ·{" "}
                            {publishProgress.detail}
                          </span>
                          <span className="font-mono text-amber-100">
                            {progressPct}%
                            {publishProgress.total > 0
                              ? ` (${formatBytes(publishProgress.current)} / ${formatBytes(
                                  publishProgress.total
                                )})`
                              : ""}
                          </span>
                        </div>
                        <div className="h-1.5 rounded-full bg-white/10 overflow-hidden">
                          <div
                            className={`h-full transition-all ${
                              uploadingMod && uploadingMod.key !== activeMod.key
                                ? "bg-gradient-to-r from-sky-400 to-sky-200"
                                : "bg-gradient-to-r from-amber-400 to-amber-200"
                            }`}
                            style={{ width: `${Math.max(4, progressPct)}%` }}
                          />
                        </div>
                        {uploadingMod && uploadingMod.key !== activeMod.key && (
                          <p className="text-[10.5px] text-sky-200/80">
                            You can freely add files, edit slots/changelogs, and save a draft for <strong>{activeMod.name}</strong> while <strong>{uploadingMod.name}</strong> finishes uploading.
                          </p>
                        )}
                      </div>
                    )}

                    {fileQueue.length === 0 ? (
                      <div className="rounded-xl border border-dashed border-white/[.12] bg-zinc-950/35 px-6 py-8 text-center space-y-1.5">
                        <UploadCloud size={22} className="mx-auto text-zinc-500" />
                        <p className="text-xs font-medium text-zinc-300">
                          Drop .zip, .7z, or .rar archives anywhere here
                        </p>
                        <p className="text-[11px] text-zinc-500">
                          Sync matches each file to its active Nexus slot automatically and saves your queue as a local draft.
                        </p>
                      </div>
                    ) : (
                      <div className="space-y-3">
                        {fileQueue.map((item) => {
                          const targetSlot = nexusSlots.find((s) => s.id === item.nexusSlotId);
                          const targetSlotStatus = targetSlot
                            ? getEffectiveSlotStatus(targetSlot)
                            : null;
                          const isInactiveTarget =
                            targetSlotStatus !== null && targetSlotStatus !== "active";
                          const itemChangelogLineCount = (item.customChangelog || "")
                            .split(/\r?\n/)
                            .filter((l) => l.trim().length > 0).length;
                          const isCollapsedCl = expandedQueueChangelogIds[item.id] === false;
                          return (
                            <div
                              key={item.id}
                              className={`rounded-xl border p-3.5 space-y-3 text-xs transition-colors ${
                                item.status === "done"
                                  ? "border-emerald-400/25 bg-emerald-500/[.04]"
                                  : item.status === "staged"
                                    ? "border-sky-400/30 bg-sky-500/[.05]"
                                    : item.status === "staging" || item.status === "uploading"
                                      ? "border-amber-300/35 bg-amber-300/[.05]"
                                      : item.status === "error"
                                        ? "border-rose-400/30 bg-rose-500/[.05]"
                                        : "border-white/[.08] bg-zinc-950/50"
                              }`}
                            >
                              {/* Card Top Row: File identity + status + actions */}
                              <div className="flex flex-wrap items-center justify-between gap-2">
                                <div className="flex items-center gap-2 min-w-0 flex-wrap">
                                  <FileArchive size={14} className="text-amber-300 shrink-0" />
                                  <span
                                    className="font-mono text-[11.5px] font-medium text-zinc-100 truncate"
                                    title={item.archivePath}
                                  >
                                    {fileBasename(item.archivePath)}
                                  </span>
                                  {item.fileSizeBytes && item.fileSizeBytes > 0 ? (
                                    <span
                                      className={`px-1.5 py-0.5 rounded-md font-mono text-[10px] border ${
                                        item.fileSizeBytes >= LARGE_UPLOAD_THRESHOLD_BYTES
                                          ? "bg-amber-400/10 text-amber-200 border-amber-400/25"
                                          : "bg-white/[.06] text-zinc-300 border-white/[.08]"
                                      }`}
                                      title={
                                        item.fileSizeBytes >= LARGE_UPLOAD_THRESHOLD_BYTES
                                          ? "Large archive (>= 50 MB) — small files upload concurrently alongside it"
                                          : "Small archive (< 50 MB) — eligible for parallel upload"
                                      }
                                    >
                                      {formatBytes(item.fileSizeBytes)}
                                    </span>
                                  ) : null}
                                  {targetSlot && !isInactiveTarget ? (
                                    <span
                                      className="px-2 py-0.5 rounded-full bg-emerald-400/[.1] text-emerald-300 border border-emerald-400/20 text-[10px] font-medium"
                                      title={
                                        targetSlot.latestFileName
                                          ? `Replacing live archive ${targetSlot.latestFileName}`
                                          : `Updating active slot "${targetSlot.name}"`
                                      }
                                    >
                                      Updates{" "}
                                      {targetSlot.latestVersion
                                        ? `v${targetSlot.latestVersion}`
                                        : "Active"}
                                      {item.isPrimary ? " ★ Primary" : ""}
                                    </span>
                                  ) : isInactiveTarget ? (
                                    <span
                                      className="px-2 py-0.5 rounded-full bg-amber-400/15 text-amber-200 border border-amber-400/30 text-[10px] font-medium"
                                      title="Selected Nexus slot is currently Old, Archived, or Removed"
                                    >
                                      ⚠ {targetSlotStatus?.toUpperCase()} slot
                                    </span>
                                  ) : (
                                    <span className="px-2 py-0.5 rounded-full bg-sky-400/[.1] text-sky-300 border border-sky-400/20 text-[10px] font-medium">
                                      New file slot
                                    </span>
                                  )}
                                  {item.status === "done" && (
                                    <span className="px-2 py-0.5 rounded-full bg-emerald-500/20 text-emerald-200 text-[10px] font-semibold">
                                      Published ✓
                                    </span>
                                  )}
                                  {item.status === "staged" && (
                                    <span
                                      className="px-2 py-0.5 rounded-full bg-sky-500/20 text-sky-200 text-[10px] font-semibold inline-flex items-center gap-1"
                                      title="Uploaded privately to Nexus staging — not visible on your live mod page yet"
                                    >
                                      <Shield size={10} /> Staged privately ✓
                                    </span>
                                  )}
                                  {item.status === "staging" && (
                                    <span className="px-2 py-0.5 rounded-full bg-sky-300/20 text-sky-100 text-[10px] font-semibold inline-flex items-center gap-1">
                                      <Loader2 size={10} className="animate-spin" /> Staging…
                                    </span>
                                  )}
                                  {item.status === "uploading" && (
                                    <span className="px-2 py-0.5 rounded-full bg-amber-300/20 text-amber-100 text-[10px] font-semibold inline-flex items-center gap-1">
                                      <Loader2 size={10} className="animate-spin" /> Publishing…
                                    </span>
                                  )}
                                  {item.status === "error" && (
                                    <span className="px-2 py-0.5 rounded-full bg-rose-500/20 text-rose-200 text-[10px] font-semibold">
                                      Failed
                                    </span>
                                  )}
                                </div>

                                <div className="flex items-center gap-1.5 shrink-0">
                                  {item.status !== "done" && (
                                    <button
                                      type="button"
                                      disabled={queueRunning || (!item.toNexus && !item.toCurseForge)}
                                      onClick={() => void handleUploadFileQueue(item.id)}
                                      className="inline-flex h-7 items-center gap-1.5 rounded-lg bg-amber-300/[.14] hover:bg-amber-300/[.24] border border-amber-300/25 text-amber-100 px-2.5 text-[11px] font-medium disabled:opacity-40"
                                    >
                                      <Upload size={11} /> Upload
                                    </button>
                                  )}
                                  <button
                                    type="button"
                                    disabled={queueRunning && uploadingMod?.key === activeMod.key}
                                    onClick={() => {
                                      setFileQueue((prev) => prev.filter((q) => q.id !== item.id));
                                      setUploadDraftDirty(true);
                                    }}
                                    className="inline-flex h-7 w-7 items-center justify-center rounded-lg bg-white/[.04] hover:bg-rose-500/20 text-zinc-500 hover:text-rose-300 disabled:opacity-40"
                                    title="Remove from queue"
                                  >
                                    <Trash2 size={12} />
                                  </button>
                                </div>
                              </div>

                              {/* Live Per-File Progress Bar (for parallel concurrent uploads) */}
                              {(() => {
                                const fn = fileBasename(item.archivePath);
                                const fp = perFileProgress[fn];
                                if (
                                  !fp ||
                                  (item.status !== "staging" && item.status !== "uploading")
                                ) {
                                  return null;
                                }
                                const pct =
                                  fp.total > 0
                                    ? Math.min(100, Math.round((fp.current / fp.total) * 100))
                                    : 0;
                                return (
                                  <div className="space-y-1 rounded-lg border border-amber-300/20 bg-black/30 px-2.5 py-1.5">
                                    <div className="flex justify-between text-[10.5px] text-zinc-300 gap-2">
                                      <span className="truncate">{fp.detail}</span>
                                      <span className="font-mono text-amber-200 shrink-0">
                                        {pct}%
                                        {fp.total > 0
                                          ? ` (${formatBytes(fp.current)} / ${formatBytes(fp.total)})`
                                          : ""}
                                      </span>
                                    </div>
                                    <div className="h-1.5 rounded-full bg-white/10 overflow-hidden">
                                      <div
                                        className="h-full bg-gradient-to-r from-amber-400 to-amber-200 transition-all"
                                        style={{ width: `${Math.max(4, pct)}%` }}
                                      />
                                    </div>
                                  </div>
                                );
                              })()}

                              {/* Clean Labeled Metadata Row (generous widths so slot names aren't cut off) */}
                              <div className="grid grid-cols-1 sm:grid-cols-12 gap-2">
                                <div className="sm:col-span-4 space-y-1">
                                  <span className="text-[10px] font-medium uppercase tracking-wider text-zinc-500">
                                    File Name
                                  </span>
                                  <input
                                    className={INPUT}
                                    placeholder="Display name"
                                    value={item.displayName}
                                    onChange={(e) => {
                                      setFileQueue((prev) =>
                                        prev.map((q) =>
                                          q.id === item.id ? { ...q, displayName: e.target.value } : q
                                        )
                                      );
                                      setUploadDraftDirty(true);
                                    }}
                                  />
                                </div>
                                <div className="sm:col-span-2 space-y-1">
                                  <span className="text-[10px] font-medium uppercase tracking-wider text-zinc-500">
                                    Version
                                  </span>
                                  <input
                                    className={`${INPUT} font-mono`}
                                    placeholder="1.0.0"
                                    value={item.version}
                                    onChange={(e) => {
                                      setFileQueue((prev) =>
                                        prev.map((q) =>
                                          q.id === item.id ? { ...q, version: e.target.value } : q
                                        )
                                      );
                                      setUploadDraftDirty(true);
                                    }}
                                  />
                                </div>
                                <div className="sm:col-span-4 space-y-1">
                                  <span className="text-[10px] font-medium uppercase tracking-wider text-zinc-500">
                                    Nexus Target Slot
                                  </span>
                                  <select
                                    className={`${INPUT} ${isInactiveTarget ? "border-amber-400/50 text-amber-200" : ""}`}
                                    value={item.nexusSlotId}
                                    onChange={(e) => {
                                      const nextId = e.target.value;
                                      const chosen = nexusSlots.find((s) => s.id === nextId);
                                      const chosenCat = (chosen?.category || "").toLowerCase();
                                      setFileQueue((prev) =>
                                        prev.map((q) =>
                                          q.id === item.id
                                            ? {
                                                ...q,
                                                nexusSlotId: nextId,
                                                isPrimary: Boolean(chosen?.isPrimary),
                                                nexusCategory:
                                                  chosenCat === "optional"
                                                    ? "optional"
                                                    : chosenCat === "miscellaneous" ||
                                                        chosenCat === "misc"
                                                      ? "miscellaneous"
                                                      : chosenCat === "main" || chosenCat === "update"
                                                        ? "main"
                                                        : q.nexusCategory,
                                              }
                                            : q
                                        )
                                      );
                                      setUploadDraftDirty(true);
                                    }}
                                  >
                                    <option value="">+ Create new file slot</option>
                                    {partitionedSlots.active.length > 0 && (
                                      <optgroup
                                        label={`Active Slots (${partitionedSlots.active.length})`}
                                      >
                                        {partitionedSlots.active.map((s) => (
                                          <option key={s.id} value={s.id}>
                                            {formatSlotOptionLabel(s)}
                                          </option>
                                        ))}
                                      </optgroup>
                                    )}
                                    {partitionedSlots.inactive.length > 0 && (
                                      <optgroup
                                        label={`Old & Archived Slots (${partitionedSlots.inactive.length}) — Inactive`}
                                      >
                                        {partitionedSlots.inactive.map((s) => (
                                          <option key={s.id} value={s.id}>
                                            {formatSlotOptionLabel(s)}
                                          </option>
                                        ))}
                                      </optgroup>
                                    )}
                                  </select>
                                </div>
                                <div className="sm:col-span-2 space-y-1">
                                  <span className="text-[10px] font-medium uppercase tracking-wider text-zinc-500">
                                    Category
                                  </span>
                                  <select
                                    className={INPUT}
                                    value={item.nexusCategory}
                                    onChange={(e) => {
                                      setFileQueue((prev) =>
                                        prev.map((q) =>
                                          q.id === item.id
                                            ? {
                                                ...q,
                                                nexusCategory: e.target.value as
                                                  | "main"
                                                  | "optional"
                                                  | "miscellaneous",
                                              }
                                            : q
                                        )
                                      );
                                      setUploadDraftDirty(true);
                                    }}
                                  >
                                    <option value="main">Main</option>
                                    <option value="optional">Optional</option>
                                    <option value="miscellaneous">Misc</option>
                                  </select>
                                </div>
                              </div>

                              {/* Clean Platform Pills + File Description */}
                              <div className="flex flex-wrap items-center gap-2">
                                <button
                                  type="button"
                                  disabled={!activeMod.nexusV3Id && !activeMod.nexusModId}
                                  onClick={() => {
                                    setFileQueue((prev) =>
                                      prev.map((q) =>
                                        q.id === item.id ? { ...q, toNexus: !q.toNexus } : q
                                      )
                                    );
                                    setUploadDraftDirty(true);
                                  }}
                                  className={`inline-flex h-7 items-center gap-1.5 rounded-lg px-2.5 text-[11px] font-medium border disabled:opacity-35 ${
                                    item.toNexus
                                      ? "border-amber-300/35 bg-amber-300/[.14] text-amber-100"
                                      : "border-white/[.08] bg-white/[.03] text-zinc-400 hover:text-zinc-200"
                                  }`}
                                >
                                  {item.toNexus && <Check size={11} className="text-amber-300" />}
                                  Nexus
                                </button>
                                <button
                                  type="button"
                                  disabled={!activeMod.curseforgeProjectId}
                                  onClick={() => {
                                    setFileQueue((prev) =>
                                      prev.map((q) =>
                                        q.id === item.id
                                          ? { ...q, toCurseForge: !q.toCurseForge }
                                          : q
                                      )
                                    );
                                    setUploadDraftDirty(true);
                                  }}
                                  className={`inline-flex h-7 items-center gap-1.5 rounded-lg px-2.5 text-[11px] font-medium border disabled:opacity-35 ${
                                    item.toCurseForge
                                      ? "border-orange-400/35 bg-orange-400/[.14] text-orange-100"
                                      : "border-white/[.08] bg-white/[.03] text-zinc-400 hover:text-zinc-200"
                                  }`}
                                >
                                  {item.toCurseForge && (
                                    <Check size={11} className="text-orange-300" />
                                  )}
                                  CurseForge
                                </button>
                                {item.toCurseForge && (
                                  <select
                                    value={item.cfReleaseType}
                                    onChange={(e) => {
                                      setFileQueue((prev) =>
                                        prev.map((q) =>
                                          q.id === item.id
                                            ? {
                                                ...q,
                                                cfReleaseType: e.target.value as
                                                  | "release"
                                                  | "beta"
                                                  | "alpha",
                                              }
                                            : q
                                        )
                                      );
                                      setUploadDraftDirty(true);
                                    }}
                                    className="h-7 rounded-lg bg-zinc-950/70 border border-white/[.08] px-2 text-[11px] text-zinc-200"
                                  >
                                    <option value="release">CF Release</option>
                                    <option value="beta">CF Beta</option>
                                    <option value="alpha">CF Alpha</option>
                                  </select>
                                )}
                                <input
                                  className="flex-1 min-w-[180px] h-7 rounded-lg bg-zinc-950/55 border border-white/[.08] px-2.5 text-[11px] text-zinc-200 placeholder:text-zinc-500 focus:outline-none focus:border-amber-300/40"
                                  maxLength={255}
                                  placeholder="Short file description shown on Nexus…"
                                  value={item.fileDescription}
                                  onChange={(e) => {
                                    setFileQueue((prev) =>
                                      prev.map((q) =>
                                        q.id === item.id
                                          ? { ...q, fileDescription: e.target.value }
                                          : q
                                      )
                                    );
                                    setUploadDraftDirty(true);
                                  }}
                                />
                              </div>

                              {/* Integrated Per-File Changelog (Always accessible — auto-consolidates below!) */}
                              <div className="rounded-xl border border-white/[.06] bg-black/25 px-3 py-2 space-y-1.5">
                                <div className="flex items-center justify-between gap-2">
                                  <button
                                    type="button"
                                    onClick={() =>
                                      setExpandedQueueChangelogIds((prev) => ({
                                        ...prev,
                                        [item.id]: isCollapsedCl,
                                      }))
                                    }
                                    className="inline-flex items-center gap-1.5 text-[11px] font-medium text-zinc-300 hover:text-amber-200"
                                  >
                                    <History size={11.5} className="text-amber-300/80" />
                                    <span>
                                      Changelog for{" "}
                                      <strong className="text-zinc-100">
                                        {item.displayName.trim() || fileBasename(item.archivePath)}
                                      </strong>
                                    </span>
                                    {itemChangelogLineCount > 0 && (
                                      <span className="px-1.5 py-0.2 rounded-full bg-amber-300/15 text-amber-200 text-[10px]">
                                        {itemChangelogLineCount}{" "}
                                        {itemChangelogLineCount === 1 ? "note" : "notes"}
                                      </span>
                                    )}
                                  </button>
                                  {!isCollapsedCl && (
                                    <button
                                      type="button"
                                      onClick={() => {
                                        setFileQueue((prev) =>
                                          prev.map((q) => {
                                            if (q.id !== item.id) return q;
                                            const trimmed = (q.customChangelog || "").trimEnd();
                                            return {
                                              ...q,
                                              customChangelog: trimmed ? `${trimmed}\n- ` : "- ",
                                            };
                                          })
                                        );
                                        setUploadDraftDirty(true);
                                      }}
                                      className="inline-flex items-center gap-1 rounded-lg px-2 py-0.5 text-[10.5px] text-zinc-400 hover:text-zinc-100 hover:bg-white/[.06]"
                                    >
                                      <Plus size={10} /> Bullet
                                    </button>
                                  )}
                                </div>
                                {!isCollapsedCl && (
                                  <textarea
                                    rows={itemChangelogLineCount > 2 ? 3 : 2}
                                    className="w-full rounded-lg bg-zinc-950/65 border border-white/[.07] px-2.5 py-1.5 text-[11.5px] text-zinc-100 placeholder:text-zinc-500 focus:outline-none focus:border-amber-300/40 resize-y"
                                    placeholder={`What changed in ${item.displayName.trim() || "this file"}? One note per line — automatically merges into the release changelog below…`}
                                    value={item.customChangelog ?? ""}
                                    onChange={(e) => {
                                      setFileQueue((prev) =>
                                        prev.map((q) =>
                                          q.id === item.id
                                            ? { ...q, customChangelog: e.target.value }
                                            : q
                                        )
                                      );
                                      setUploadDraftDirty(true);
                                    }}
                                  />
                                )}
                              </div>

                              {item.message && (
                                <p
                                  className={`text-[11px] ${
                                    item.status === "error" ? "text-rose-300" : "text-emerald-300"
                                  }`}
                                >
                                  {item.message}
                                </p>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </section>

                  {/* ==================== CONSOLIDATED RELEASE CHANGELOG ==================== */}
                  <section className={CARD}>
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <h3 className="text-sm font-semibold text-zinc-100 flex items-center gap-2">
                          <History size={14} className="text-amber-300" />
                          Consolidated Release Changelog
                          {consolidated.lines.length > 0 && (
                            <span className="px-2 py-0.5 rounded-full bg-amber-300/[.12] border border-amber-300/25 text-[10.5px] text-amber-200 font-medium">
                              {consolidated.lines.length}{" "}
                              {consolidated.lines.length === 1 ? "line" : "lines"}
                              {consolidated.fileSectionCount > 0
                                ? ` · ${consolidated.fileSectionCount} ${
                                    consolidated.fileSectionCount === 1 ? "file" : "files"
                                  }`
                                : ""}
                            </span>
                          )}
                        </h3>
                        <p className="text-[11px] text-zinc-400 mt-0.5">
                          Combines general release notes with every queued file&apos;s notes and posts once per version on Nexus v3.
                        </p>
                      </div>
                      <div className="flex flex-wrap items-center gap-1.5">
                        <input
                          className="h-7 w-24 rounded-lg bg-zinc-950/65 border border-white/[.08] px-2 text-[11px] font-mono text-zinc-100 placeholder:text-zinc-500 focus:outline-none focus:border-amber-300/45"
                          placeholder={
                            fileQueue[0]?.version || nexusDetails?.version || version || "1.0.0"
                          }
                          title="Target version label for this changelog"
                          value={changelogVersion}
                          onChange={(e) => {
                            setChangelogVersion(e.target.value);
                            setUploadDraftDirty(true);
                          }}
                        />
                        {(activeMod.nexusV3Id || activeMod.nexusModId) && (
                          <button
                            type="button"
                            className="inline-flex h-7 items-center gap-1 rounded-lg border border-white/[.08] bg-white/[.04] hover:bg-white/[.08] px-2.5 text-[11px] text-zinc-300"
                            title="Pull the latest live Nexus changelog as a reference"
                            onClick={async () => {
                              let list = changelogs;
                              if (list.length === 0) {
                                try {
                                  list = await api.authorListNexusChangelogs(
                                    activeMod.nexusV3Id || null,
                                    activeMod.nexusModId || null
                                  );
                                  setChangelogs(list);
                                } catch {
                                  list = [];
                                }
                              }
                              if (list[0]?.entries?.length) {
                                setChangelog(list[0].entries.map((e) => `- ${e}`).join("\n"));
                                setUploadDraftDirty(true);
                                setPageNotice(
                                  `Loaded v${list[0].version} changelog into General Release Notes.`
                                );
                              } else {
                                setPageNotice("No previous Nexus changelog entries found for this mod.");
                              }
                            }}
                          >
                            <History size={11} /> Load Latest
                          </button>
                        )}
                      </div>
                    </div>

                    <div className="grid lg:grid-cols-2 gap-3">
                      {/* General Mod-Wide Notes */}
                      <div className="space-y-1.5">
                        <div className="flex items-center justify-between text-[11px] text-zinc-400">
                          <span className="font-medium text-zinc-300">
                            General release notes (optional)
                          </span>
                          <button
                            type="button"
                            onClick={() => {
                              setChangelog((prev) => {
                                const trimmed = prev.trimEnd();
                                return trimmed ? `${trimmed}\n- ` : "- ";
                              });
                              setUploadDraftDirty(true);
                            }}
                            className="inline-flex items-center gap-1 rounded-lg px-2 py-0.5 text-[10.5px] text-zinc-400 hover:text-zinc-100 hover:bg-white/[.06]"
                          >
                            <Plus size={10} /> Bullet
                          </button>
                        </div>
                        <textarea
                          rows={4}
                          className="w-full rounded-xl bg-zinc-950/60 border border-white/[.08] px-3 py-2 text-xs text-zinc-100 placeholder:text-zinc-500 focus:outline-none focus:border-amber-300/45 resize-y"
                          placeholder={"- Mod-wide changes or highlights…\n(Or leave blank and write notes per file above)"}
                          value={changelog}
                          onChange={(e) => {
                            setChangelog(e.target.value);
                            setUploadDraftDirty(true);
                          }}
                        />
                      </div>

                      {/* Live Consolidated Preview */}
                      <div className="space-y-1.5 flex flex-col">
                        <div className="flex items-center justify-between gap-2 text-[11px]">
                          <span className="font-medium text-amber-200">
                            Live consolidated output
                          </span>
                          <div className="flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => setPrefixChangelogWithFile((v) => !v)}
                              className={`inline-flex items-center gap-1 rounded-lg px-2 py-0.5 text-[10.5px] border ${
                                prefixChangelogWithFile
                                  ? "border-amber-300/30 bg-amber-300/[.12] text-amber-200"
                                  : "border-white/[.08] bg-white/[.03] text-zinc-400"
                              }`}
                              title="Prefix each file's bullets with [File Name] in the consolidated release changelog"
                            >
                              Label by file
                            </button>
                            {consolidated.text && (
                              <button
                                type="button"
                                onClick={async () => {
                                  try {
                                    await navigator.clipboard.writeText(consolidated.text);
                                    setCopiedConsolidatedCl(true);
                                    window.setTimeout(() => setCopiedConsolidatedCl(false), 1800);
                                  } catch {}
                                }}
                                className="inline-flex items-center gap-1 rounded-lg px-2 py-0.5 text-[10.5px] border border-white/[.08] bg-white/[.04] hover:bg-white/[.09] text-zinc-300"
                              >
                                {copiedConsolidatedCl ? (
                                  <>
                                    <Check size={10} className="text-emerald-300" /> Copied
                                  </>
                                ) : (
                                  <>
                                    <Copy size={10} /> Copy
                                  </>
                                )}
                              </button>
                            )}
                          </div>
                        </div>
                        <div className="flex-1 min-h-[96px] max-h-40 overflow-y-auto rounded-xl border border-white/[.08] bg-black/35 px-3 py-2 text-xs text-zinc-200 whitespace-pre-wrap leading-relaxed select-text">
                          {consolidated.text ? (
                            consolidated.text
                          ) : (
                            <span className="text-zinc-500">
                              Add notes on any queued file above or in General release notes — they will automatically merge here.
                            </span>
                          )}
                        </div>
                      </div>
                    </div>

                    {/* Clean Upload Behavior Toggles */}
                    <div className="flex flex-wrap items-center gap-2 pt-1 border-t border-white/[.06] text-[11px]">
                      <button
                        type="button"
                        onClick={() => {
                          setPostChangelogToNexus((v) => !v);
                          setUploadDraftDirty(true);
                        }}
                        className={`inline-flex h-7 items-center gap-1.5 rounded-lg px-2.5 border font-medium ${
                          postChangelogToNexus
                            ? "border-amber-300/35 bg-amber-300/[.12] text-amber-100"
                            : "border-white/[.08] bg-white/[.03] text-zinc-400"
                        }`}
                      >
                        {postChangelogToNexus && <Check size={11} className="text-amber-300" />}
                        Post changelog to Nexus v3
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setPubNexusArchivePrev((v) => !v);
                          setUploadDraftDirty(true);
                        }}
                        className={`inline-flex h-7 items-center gap-1.5 rounded-lg px-2.5 border font-medium ${
                          pubNexusArchivePrev
                            ? "border-emerald-400/30 bg-emerald-400/[.1] text-emerald-200"
                            : "border-white/[.08] bg-white/[.03] text-zinc-400"
                        }`}
                      >
                        {pubNexusArchivePrev && <Check size={11} className="text-emerald-300" />}
                        Archive previous version
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setPubNexusUpdateVer((v) => !v);
                          setUploadDraftDirty(true);
                        }}
                        className={`inline-flex h-7 items-center gap-1.5 rounded-lg px-2.5 border font-medium ${
                          pubNexusUpdateVer
                            ? "border-sky-400/30 bg-sky-400/[.1] text-sky-200"
                            : "border-white/[.08] bg-white/[.03] text-zinc-400"
                        }`}
                      >
                        {pubNexusUpdateVer && <Check size={11} className="text-sky-300" />}
                        Update mod version (Main)
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setAtomicStagePublish((v) => !v);
                          setUploadDraftDirty(true);
                        }}
                        title="Recommended for multi-file releases: uploads all queued Nexus files privately to Nexus staging first so your live mod page stays untouched during upload, then publishes all files live together in ~1–2 seconds once every file succeeds."
                        className={`inline-flex h-7 items-center gap-1.5 rounded-lg px-2.5 border font-medium ${
                          atomicStagePublish
                            ? "border-emerald-400/35 bg-emerald-400/[.14] text-emerald-100"
                            : "border-white/[.08] bg-white/[.03] text-zinc-400 hover:text-zinc-200"
                        }`}
                      >
                        <Shield size={11} className={atomicStagePublish ? "text-emerald-300" : ""} />
                        Stage all first, publish together
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setHideDuringUpload((v) => !v);
                          setUploadDraftDirty(true);
                        }}
                        title="Optional manual gate: pause before File #1 to open Nexus so you can click Hide mod (verified automatically via live status) and prompt to Unhide after the final file."
                        className={`inline-flex h-7 items-center gap-1.5 rounded-lg px-2.5 border font-medium ${
                          hideDuringUpload
                            ? "border-violet-400/35 bg-violet-400/[.14] text-violet-100"
                            : "border-white/[.08] bg-white/[.03] text-zinc-400 hover:text-zinc-200"
                        }`}
                      >
                        <EyeOff size={11} className={hideDuringUpload ? "text-violet-300" : ""} />
                        Hide mod gate (manual)
                      </button>
                    </div>
                  </section>

                  {/* Live Nexus File Slots Table — cleanly segmented into Active vs Old vs Archived/Removed */}
                  {(activeMod.nexusV3Id || activeMod.nexusModId) && (
                    <section className={CARD}>
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div>
                          <h3 className="text-sm font-semibold text-zinc-100 flex items-center gap-2">
                            <span>Live Nexus File Slots</span>
                            <span className="px-2 py-0.5 rounded-full text-[10px] font-medium bg-emerald-400/[.1] text-emerald-300 border border-emerald-400/25">
                              {partitionedSlots.active.length} active
                            </span>
                            {partitionedSlots.old.length > 0 && (
                              <span className="px-2 py-0.5 rounded-full text-[10px] font-medium bg-amber-400/[.1] text-amber-300 border border-amber-400/25">
                                {partitionedSlots.old.length} old
                              </span>
                            )}
                            {partitionedSlots.archived.length + partitionedSlots.removed.length > 0 && (
                              <span className="px-2 py-0.5 rounded-full text-[10px] font-medium bg-white/[.06] text-zinc-400 border border-white/[.08]">
                                {partitionedSlots.archived.length + partitionedSlots.removed.length}{" "}
                                archived
                              </span>
                            )}
                          </h3>
                          <p className="text-[11px] text-zinc-400 mt-0.5">
                            Pick any slot to queue an in-place update without touching Old or Archived history.
                          </p>
                        </div>
                        <div className="flex flex-wrap items-center gap-1.5">
                          <button
                            type="button"
                            className={BTN}
                            disabled={loadingSlots}
                            onClick={() => void loadSlotsForMod(activeMod)}
                          >
                            <RefreshCw size={12} className={loadingSlots ? "animate-spin" : ""} />
                            Refresh
                          </button>
                          {activeMod.nexusMod && (
                            <button
                              type="button"
                              className={BTN}
                              onClick={() => openLink(activeMod.nexusMod!.filesUrl)}
                            >
                              <ExternalLink size={12} /> Nexus Files
                            </button>
                          )}
                          {activeMod.curseforgeProjectId && (
                            <button
                              type="button"
                              className={BTN}
                              onClick={() =>
                                openLink(
                                  cfDetails?.filesUrl ||
                                    `https://authors.curseforge.com/#/projects/${activeMod.curseforgeProjectId}/files`
                                )
                              }
                            >
                              <ExternalLink size={12} /> CurseForge Files
                            </button>
                          )}
                        </div>
                      </div>

                      {nexusSlots.length > 0 && (
                        <div className="inline-flex flex-wrap items-center gap-1 rounded-xl border border-white/[.07] bg-zinc-950/60 p-1">
                          {(
                            [
                              {
                                id: "active",
                                label: `Active (${partitionedSlots.active.length})`,
                              },
                              {
                                id: "old",
                                label: `Old (${partitionedSlots.old.length})`,
                              },
                              {
                                id: "archived",
                                label: `Archived (${
                                  partitionedSlots.archived.length +
                                  partitionedSlots.removed.length
                                })`,
                              },
                              {
                                id: "all",
                                label: `All (${nexusSlots.length})`,
                              },
                            ] as const
                          ).map((tab) => (
                            <button
                              key={tab.id}
                              type="button"
                              onClick={() => setSlotFilter(tab.id)}
                              className={`h-7 rounded-lg px-2.5 text-[11px] font-medium ${
                                slotFilter === tab.id
                                  ? "bg-amber-300/[.15] text-amber-100 border border-amber-300/30"
                                  : "text-zinc-400 hover:text-zinc-200 border border-transparent"
                              }`}
                            >
                              {tab.label}
                            </button>
                          ))}
                        </div>
                      )}

                      {nexusSlots.length === 0 ? (
                        <p className="text-xs text-zinc-500 py-2">
                          No existing file slots on Nexus yet — your next upload will create the first file slot.
                        </p>
                      ) : visibleSlots.length === 0 ? (
                        <p className="text-xs text-zinc-500 py-3 text-center">
                          No {slotFilter} file slots for this mod.
                        </p>
                      ) : (
                        <div className="divide-y divide-white/[.06] rounded-xl border border-white/[.07] bg-zinc-950/45 overflow-hidden">
                          {visibleSlots.map((slot) => {
                            const st = getEffectiveSlotStatus(slot);
                            const catLabel = formatSlotCategoryLabel(slot);
                            const dualTs = formatDualTimestamp(slot.lastFileUploadedAt);
                            const activeCount =
                              slot.activeVersionsCount ??
                              Math.max(
                                0,
                                slot.versionsCount - slot.archivedCount - slot.removedCount
                              );
                            const isInactive = st !== "active";
                            const queuedForSlot = fileQueue.find(
                              (q) => q.nexusSlotId === slot.id && q.status !== "error"
                            );
                            const badgeCls =
                              st === "active"
                                ? catLabel === "Main"
                                  ? "bg-emerald-400/[.1] text-emerald-300 border-emerald-400/25"
                                  : catLabel === "Optional"
                                    ? "bg-sky-400/[.1] text-sky-300 border-sky-400/25"
                                    : "bg-teal-400/[.1] text-teal-300 border-teal-400/25"
                                : st === "old"
                                  ? "bg-amber-400/[.1] text-amber-300 border-amber-400/25"
                                  : st === "removed"
                                    ? "bg-rose-400/[.1] text-rose-300 border-rose-400/25"
                                    : "bg-white/[.05] text-zinc-400 border-white/[.08]";
                            return (
                              <div
                                key={slot.id}
                                className={`px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs ${
                                  isInactive ? "opacity-70" : "hover:bg-white/[.02]"
                                }`}
                              >
                                <div className="min-w-0">
                                  <div className="font-medium text-zinc-100 flex flex-wrap items-center gap-1.5">
                                    {queuedForSlot && (
                                      <CheckCircle2
                                        size={13.5}
                                        className={
                                          queuedForSlot.status === "done"
                                            ? "text-emerald-400 shrink-0"
                                            : "text-zinc-400 shrink-0"
                                        }
                                        aria-label={
                                          queuedForSlot.status === "done"
                                            ? "Update published"
                                            : "Update staged in queue"
                                        }
                                      />
                                    )}
                                    {isInactive && (
                                      <Archive size={12} className="text-zinc-500 shrink-0" />
                                    )}
                                    <span className={isInactive ? "text-zinc-300" : ""}>
                                      {slot.name}
                                    </span>
                                    <span
                                      className={`px-1.5 py-0.2 rounded-full text-[10px] font-medium border ${badgeCls}`}
                                    >
                                      {catLabel}
                                    </span>
                                    {slot.isPrimary && (
                                      <span className="px-1.5 py-0.2 rounded-full text-[10px] font-medium bg-amber-300/15 text-amber-200 border border-amber-300/30">
                                        ★ Primary
                                      </span>
                                    )}
                                    {slot.latestVersion && (
                                      <span className="px-1.5 py-0.2 rounded-md bg-white/[.06] text-zinc-300 font-mono text-[10px]">
                                        v{slot.latestVersion}
                                      </span>
                                    )}
                                    {slot.sizeBytes && slot.sizeBytes > 0 ? (
                                      <span
                                        className="px-1.5 py-0.2 rounded-md bg-white/[.05] text-zinc-300 border border-white/[.07] font-mono text-[10px]"
                                        title={`Live file size: ${formatBytes(slot.sizeBytes)}`}
                                      >
                                        {formatBytes(slot.sizeBytes)}
                                      </span>
                                    ) : null}
                                    {queuedForSlot && (
                                      <span
                                        className={`inline-flex items-center gap-1 px-1.5 py-0.2 rounded-full text-[10px] font-medium border ${
                                          queuedForSlot.status === "done"
                                            ? "bg-emerald-500/15 text-emerald-200 border-emerald-400/30"
                                            : "bg-zinc-500/20 text-zinc-300 border-white/15"
                                        }`}
                                        title={`Staged archive: ${fileBasename(queuedForSlot.archivePath)}`}
                                      >
                                        {queuedForSlot.status === "done"
                                          ? "Published"
                                          : `Staged · ${formatCompactFileSize(queuedForSlot.fileSizeBytes) || fileBasename(queuedForSlot.archivePath)}`}
                                      </span>
                                    )}
                                  </div>
                                  <div className="text-[11px] text-zinc-400 mt-0.5">
                                    {activeCount > 0 ? `${activeCount} live · ` : ""}
                                    {slot.versionsCount} total · {slot.archivedCount} archived
                                    {slot.removedCount > 0 ? ` · ${slot.removedCount} removed` : ""}
                                    {dualTs ? (
                                      <span
                                        className="text-zinc-500"
                                        title={`Local: ${dualTs.local} · Nexus/CF Server: ${dualTs.utc}`}
                                      >
                                        {" "}
                                        · {dualTs.local} ({dualTs.utc})
                                      </span>
                                    ) : null}
                                  </div>
                                </div>
                                <button
                                  type="button"
                                  className={BTN}
                                  onClick={async () => {
                                    const picked = await openDialog({
                                      multiple: false,
                                      title: `Choose updated archive for "${slot.name}"`,
                                      filters: [
                                        {
                                          name: "Mod Archive",
                                          extensions: ["zip", "7z", "rar"],
                                        },
                                      ],
                                    });
                                    if (typeof picked === "string" && picked) {
                                      queueArchivesForUpload([picked], slot);
                                    }
                                  }}
                                >
                                  <Upload size={11.5} />{" "}
                                  {isInactive ? "Reactivate & Queue…" : "Queue Update…"}
                                </button>
                              </div>
                            );
                          })}
                        </div>
                      )}
                    </section>
                  )}

                  <details className="rounded-xl border border-white/10 bg-zinc-900/50 overflow-hidden">
                    <summary className="cursor-pointer select-none px-3.5 py-2.5 text-xs font-semibold text-zinc-300 hover:text-zinc-100 flex items-center justify-between">
                      <span>
                        Advanced: Single-Archive Publish, CurseForge Game Versions &amp; GitHub Releases
                      </span>
                      <span className="text-[11px] font-normal text-zinc-500">
                        Click to expand
                      </span>
                    </summary>
                    <div className="p-3.5 pt-1 space-y-4 border-t border-white/[.06]">
                  <section className={CARD}>
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <h3 className="text-xs font-semibold text-zinc-100">
                          Release Archive &amp; Notes for {activeMod.name}
                        </h3>
                        <p className="text-[11px] text-zinc-400">
                          Package directly from your load order or choose an existing .zip/.7z/.rar archive.
                        </p>
                      </div>
                      <div className="flex flex-wrap gap-2">
                        <button
                          type="button"
                          className={BTN}
                          onClick={() => {
                            const linkedLocal = allMods.find((m) => m.id === activeMod.localModId);
                            if (linkedLocal) {
                              setPackageTarget({
                                sourcePath: linkedLocal.stagingPath,
                                modName: linkedLocal.name,
                                lane: linkedLocal.lane,
                                version: linkedLocal.version,
                                author: linkedLocal.author,
                              });
                            } else {
                              setPackagePickerOpen(true);
                            }
                          }}
                        >
                          <Package size={13} /> Package Local Mod…
                        </button>
                        <button
                          type="button"
                          className={BTN}
                          onClick={async () => {
                            const p = await openDialog({
                              multiple: false,
                              filters: [{ name: "Mod Archive", extensions: ["zip", "7z", "rar"] }],
                            });
                            if (typeof p === "string") setArchivePath(p);
                          }}
                        >
                          <FolderOpen size={13} /> Choose Archive…
                        </button>
                      </div>
                    </div>

                    <div className="grid md:grid-cols-3 gap-3">
                      <label className="text-xs text-zinc-400 md:col-span-3">
                        Archive path
                        <input
                          className={`${INPUT} mt-1 font-mono`}
                          placeholder="C:\Exports\MyMod-1.0.0.zip"
                          value={archivePath}
                          onChange={(e) => {
                            setArchivePath(e.target.value);
                            setUploadDraftDirty(true);
                          }}
                        />
                      </label>
                      <label className="text-xs text-zinc-400 md:col-span-2">
                        Display name
                        <input
                          className={`${INPUT} mt-1`}
                          value={displayName}
                          onChange={(e) => {
                            setDisplayName(e.target.value);
                            setUploadDraftDirty(true);
                          }}
                        />
                      </label>
                      <label className="text-xs text-zinc-400">
                        Version
                        <input
                          className={`${INPUT} mt-1`}
                          value={version}
                          onChange={(e) => {
                            setVersion(e.target.value);
                            setUploadDraftDirty(true);
                            setGhTag(
                              e.target.value.startsWith("v")
                                ? e.target.value
                                : `v${e.target.value}`
                            );
                          }}
                        />
                      </label>
                      <label className="text-xs text-zinc-400 md:col-span-3">
                        Changelog (synced with Release Changelog above)
                        <textarea
                          rows={3}
                          className={`${INPUT} mt-1 resize-y`}
                          placeholder="- What changed in this update…"
                          value={changelog}
                          onChange={(e) => {
                            setChangelog(e.target.value);
                            setUploadDraftDirty(true);
                          }}
                        />
                      </label>
                    </div>
                  </section>

                  <div className="grid md:grid-cols-3 gap-3">
                    {/* Nexus */}
                    <section className={`${CARD} ${enableNexus ? "border-amber-400/35" : "opacity-70"}`}>
                      <label className="flex items-center justify-between text-xs font-semibold text-zinc-100 cursor-pointer">
                        <span className="flex items-center gap-2">
                          <input
                            type="checkbox"
                            className="accent-amber-400"
                            checked={enableNexus}
                            onChange={(e) => setEnableNexus(e.target.checked)}
                          />
                          Nexus Mods v3
                        </span>
                        <span className="text-[10px] text-zinc-400">
                          {activeMod.nexusModId ? `#${activeMod.nexusModId}` : "Not linked"}
                        </span>
                      </label>
                      {enableNexus && (
                        <div className="space-y-2 text-xs">
                          <div className="flex items-center justify-between">
                            <span className="text-zinc-400">File slot</span>
                            <button
                              type="button"
                              className="text-[11px] text-amber-300 hover:underline"
                              disabled={loadingSlots}
                              onClick={() => void loadSlotsForMod(activeMod)}
                            >
                              {loadingSlots ? "Loading…" : "Reload slots"}
                            </button>
                          </div>
                          <select
                            className={INPUT}
                            value={pubNexusSlotId}
                            onChange={(e) => {
                              setPubNexusSlotId(e.target.value);
                              setUploadDraftDirty(true);
                            }}
                          >
                            <option value="">+ Create new file slot</option>
                            {partitionedSlots.active.length > 0 && (
                              <optgroup label={`Active Slots (${partitionedSlots.active.length})`}>
                                {partitionedSlots.active.map((s) => (
                                  <option key={s.id} value={s.id}>
                                    Update: {formatSlotOptionLabel(s)}
                                  </option>
                                ))}
                              </optgroup>
                            )}
                            {partitionedSlots.inactive.length > 0 && (
                              <optgroup
                                label={`Old & Archived Slots (${partitionedSlots.inactive.length}) — Inactive`}
                              >
                                {partitionedSlots.inactive.map((s) => (
                                  <option key={s.id} value={s.id}>
                                    {formatSlotOptionLabel(s)}
                                  </option>
                                ))}
                              </optgroup>
                            )}
                          </select>
                          <select
                            className={INPUT}
                            value={pubNexusCategory}
                            onChange={(e) => {
                              const cat = e.target.value as "main" | "optional" | "miscellaneous";
                              setPubNexusCategory(cat);
                              if (cat !== "main") setPubNexusPrimaryMm(false);
                            }}
                          >
                            <option value="main">Main file</option>
                            <option value="optional">Optional file</option>
                            <option value="miscellaneous">Miscellaneous</option>
                          </select>
                          <input
                            className={INPUT}
                            maxLength={255}
                            placeholder={`File description (${pubNexusFileDesc.length}/255)`}
                            value={pubNexusFileDesc}
                            onChange={(e) => setPubNexusFileDesc(e.target.value)}
                          />
                          <div className="space-y-1 text-[11px] text-zinc-300">
                            {pubNexusSlotId && (
                              <label className="flex items-center gap-1.5">
                                <input
                                  type="checkbox"
                                  className="accent-amber-400"
                                  checked={pubNexusArchivePrev}
                                  onChange={(e) => setPubNexusArchivePrev(e.target.checked)}
                                />
                                Archive previous version
                              </label>
                            )}
                            <label className="flex items-center gap-1.5">
                              <input
                                type="checkbox"
                                className="accent-amber-400"
                                checked={pubNexusUpdateVer}
                                onChange={(e) => setPubNexusUpdateVer(e.target.checked)}
                              />
                              Update mod version
                            </label>
                            <label className="flex items-center gap-1.5">
                              <input
                                type="checkbox"
                                className="accent-amber-400"
                                disabled={pubNexusCategory !== "main"}
                                checked={pubNexusCategory === "main" && pubNexusPrimaryMm}
                                onChange={(e) => setPubNexusPrimaryMm(e.target.checked)}
                              />
                              Primary Mod Manager download
                            </label>
                            <label className="flex items-center gap-1.5">
                              <input
                                type="checkbox"
                                className="accent-amber-400"
                                checked={pubNexusAllowMm}
                                onChange={(e) => setPubNexusAllowMm(e.target.checked)}
                              />
                              Allow Mod Manager download
                            </label>
                            <label className="flex items-center gap-1.5">
                              <input
                                type="checkbox"
                                className="accent-amber-400"
                                checked={pubNexusReqPopup}
                                onChange={(e) => setPubNexusReqPopup(e.target.checked)}
                              />
                              Show requirements popup
                            </label>
                          </div>
                        </div>
                      )}
                    </section>

                    {/* CurseForge */}
                    <section className={`${CARD} ${enableCurseForge ? "border-orange-400/35" : "opacity-70"}`}>
                      <label className="flex items-center justify-between text-xs font-semibold text-zinc-100 cursor-pointer">
                        <span className="flex items-center gap-2">
                          <input
                            type="checkbox"
                            className="accent-amber-400"
                            checked={enableCurseForge}
                            onChange={(e) => setEnableCurseForge(e.target.checked)}
                          />
                          CurseForge
                        </span>
                        <span className="text-[10px] text-zinc-400">
                          {activeMod.curseforgeProjectId ? `#${activeMod.curseforgeProjectId}` : "Not linked"}
                        </span>
                      </label>
                      {enableCurseForge && (
                        <div className="space-y-2 text-xs">
                          <div className="grid grid-cols-2 gap-1.5">
                            <select
                              className={INPUT}
                              value={cfReleaseType}
                              onChange={(e) =>
                                setCfReleaseType(e.target.value as "release" | "beta" | "alpha")
                              }
                            >
                              <option value="release">Release</option>
                              <option value="beta">Beta</option>
                              <option value="alpha">Alpha</option>
                            </select>
                            <select
                              className={INPUT}
                              value={cfChangelogType}
                              onChange={(e) =>
                                setCfChangelogType(e.target.value as "markdown" | "html" | "text")
                              }
                            >
                              <option value="markdown">Markdown</option>
                              <option value="html">HTML</option>
                              <option value="text">Text</option>
                            </select>
                          </div>
                          <button
                            type="button"
                            className={BTN}
                            disabled={loadingCfVersions}
                            onClick={async () => {
                              setLoadingCfVersions(true);
                              try {
                                const list = await api.authorCurseForgeGameVersions();
                                setCfVersions(list);
                                if (list[0] && cfSelectedVersions.length === 0) {
                                  setCfSelectedVersions([list[0].id]);
                                }
                              } catch (e) {
                                setPublishErrors([String(e)]);
                              } finally {
                                setLoadingCfVersions(false);
                              }
                            }}
                          >
                            {loadingCfVersions ? "Loading…" : "Fetch Game Versions"}
                          </button>
                          {cfVersions.length > 0 && (
                            <div className="max-h-24 overflow-y-auto rounded border border-white/10 bg-black/30 p-1.5 space-y-1 text-[11px]">
                              {cfVersions.slice(0, 10).map((v) => (
                                <label key={v.id} className="flex items-center gap-1.5">
                                  <input
                                    type="checkbox"
                                    className="accent-amber-400"
                                    checked={cfSelectedVersions.includes(v.id)}
                                    onChange={(e) =>
                                      setCfSelectedVersions((prev) =>
                                        e.target.checked
                                          ? [...prev, v.id]
                                          : prev.filter((id) => id !== v.id)
                                      )
                                    }
                                  />
                                  {v.name}
                                </label>
                              ))}
                            </div>
                          )}
                          <label className="flex items-center gap-1.5 text-[11px] text-zinc-300">
                            <input
                              type="checkbox"
                              className="accent-amber-400"
                              checked={cfManualHold}
                              onChange={(e) => setCfManualHold(e.target.checked)}
                            />
                            Hold for manual release
                          </label>
                        </div>
                      )}
                    </section>

                    {/* GitHub */}
                    <section className={`${CARD} ${enableGitHub ? "border-sky-400/35" : "opacity-70"}`}>
                      <label className="flex items-center justify-between text-xs font-semibold text-zinc-100 cursor-pointer">
                        <span className="flex items-center gap-2">
                          <input
                            type="checkbox"
                            className="accent-amber-400"
                            checked={enableGitHub}
                            onChange={(e) => setEnableGitHub(e.target.checked)}
                          />
                          GitHub Releases
                        </span>
                        <span className="text-[10px] text-zinc-400">
                          {linkGithubInput ? linkGithubInput.split("/")[1] : "Optional"}
                        </span>
                      </label>
                      {enableGitHub && (
                        <div className="space-y-2 text-xs">
                          <div className="flex justify-between">
                            <span className="text-zinc-400">Repo</span>
                            <button
                              type="button"
                              className="text-[11px] text-amber-300 hover:underline"
                              disabled={loadingGhRepos}
                              onClick={async () => {
                                setLoadingGhRepos(true);
                                try {
                                  const repos = await api.authorListGitHubRepos();
                                  setGhRepos(repos);
                                  if (repos[0] && !linkGithubInput) setLinkGithubInput(repos[0].fullName);
                                } catch (e) {
                                  setPublishErrors([String(e)]);
                                } finally {
                                  setLoadingGhRepos(false);
                                }
                              }}
                            >
                              {loadingGhRepos ? "Loading…" : "Load repos"}
                            </button>
                          </div>
                          {ghRepos.length > 0 && (
                            <select
                              className={INPUT}
                              value={linkGithubInput}
                              onChange={(e) => setLinkGithubInput(e.target.value)}
                            >
                              <option value="">-- Pick repo --</option>
                              {ghRepos.map((r) => (
                                <option key={r.fullName} value={r.fullName}>
                                  {r.fullName}
                                </option>
                              ))}
                            </select>
                          )}
                          <input
                            className={INPUT}
                            placeholder="owner/repo"
                            value={linkGithubInput}
                            onChange={(e) => setLinkGithubInput(e.target.value)}
                          />
                          <div className="grid grid-cols-2 gap-1.5">
                            <input
                              className={INPUT}
                              placeholder="v1.0.0"
                              value={ghTag}
                              onChange={(e) => setGhTag(e.target.value)}
                            />
                            <input
                              className={INPUT}
                              placeholder="Release title"
                              value={ghReleaseTitle}
                              onChange={(e) => setGhReleaseTitle(e.target.value)}
                            />
                          </div>
                          <div className="space-y-1 text-[11px] text-zinc-300">
                            <label className="flex items-center gap-1.5">
                              <input
                                type="checkbox"
                                className="accent-amber-400"
                                checked={ghDraft}
                                onChange={(e) => setGhDraft(e.target.checked)}
                              />
                              Draft
                            </label>
                            <label className="flex items-center gap-1.5">
                              <input
                                type="checkbox"
                                className="accent-amber-400"
                                checked={ghPrerelease}
                                onChange={(e) => setGhPrerelease(e.target.checked)}
                              />
                              Pre-release
                            </label>
                            <label className="flex items-center gap-1.5">
                              <input
                                type="checkbox"
                                className="accent-amber-400"
                                checked={ghUploadSha}
                                onChange={(e) => setGhUploadSha(e.target.checked)}
                              />
                              Attach SHA256SUMS.txt
                            </label>
                          </div>
                        </div>
                      )}
                    </section>
                  </div>

                  {/* Publish Button & Progress */}
                  <section className={CARD}>
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-xs text-zinc-400">
                        {archivePath ? (
                          <>
                            Archive: <code className="text-zinc-200">{fileBasename(archivePath)}</code>
                          </>
                        ) : (
                          "Choose or package an archive above to publish."
                        )}
                      </span>
                      <button
                        type="button"
                        className={BTN_PRIMARY}
                        disabled={
                          publishing ||
                          !archivePath.trim() ||
                          (!enableNexus && !enableCurseForge && !enableGitHub)
                        }
                        onClick={() => void handlePublishSelected()}
                      >
                        {publishing ? <Loader2 size={14} className="animate-spin" /> : <Send size={14} />}
                        {publishing ? "Publishing…" : "Publish Selected Targets"}
                      </button>
                    </div>

                    {publishing && publishProgress && (
                      <div className="space-y-1">
                        <div className="flex justify-between text-[11px] text-zinc-300">
                          <span>
                            <strong className="text-amber-300">{publishProgress.provider}</strong> ·{" "}
                            {publishProgress.detail}
                          </span>
                          <span>
                            {progressPct}%
                            {publishProgress.total > 0
                              ? ` (${formatBytes(publishProgress.current)} / ${formatBytes(
                                  publishProgress.total
                                )})`
                              : ""}
                          </span>
                        </div>
                        <div className="h-2 rounded-full bg-white/10 overflow-hidden">
                          <div
                            className="h-full bg-amber-400 transition-all"
                            style={{ width: `${Math.max(4, progressPct)}%` }}
                          />
                        </div>
                      </div>
                    )}

                    {publishResults.map((r, i) => (
                      <div
                        key={i}
                        className="rounded-lg border border-emerald-400/30 bg-emerald-500/10 px-3 py-2 flex items-center justify-between text-xs text-emerald-200"
                      >
                        <span className="flex items-center gap-1.5">
                          <CheckCircle2 size={14} /> {r.message}
                        </span>
                        {r.url && (
                          <button
                            type="button"
                            className="underline inline-flex items-center gap-1"
                            onClick={() => openLink(r.url)}
                          >
                            Open <ExternalLink size={12} />
                          </button>
                        )}
                      </div>
                    ))}
                    {publishErrors.map((err, i) => (
                      <p
                        key={i}
                        className="rounded-lg border border-rose-400/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-200 flex items-center gap-1.5"
                      >
                        <AlertCircle size={14} /> {err}
                      </p>
                    ))}
                  </section>
                    </div>
                  </details>
                    </>
                  )}
                </div>
                );
              })()}

              {/* ==================== WORKSPACE TAB 4: CHANGELOGS (NEXUS V3 LIVE) ==================== */}
              {workspaceTab === "changelogs" && (
                <div className="space-y-4">
                  <section className={CARD}>
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <h3 className="text-xs font-semibold text-amber-200 flex items-center gap-1.5">
                          <History size={14} /> Add Version Changelog on Nexus Mods
                        </h3>
                        <p className="text-[11px] text-zinc-400">
                          Posts directly to Nexus Mods v3 (`POST /v3/mods/{`{id}`}/changelogs`). One bullet or sentence per line.
                        </p>
                      </div>
                      <button
                        type="button"
                        className={BTN}
                        disabled={loadingChangelogs || (!activeMod.nexusV3Id && !activeMod.nexusModId)}
                        onClick={() => void loadChangelogsForMod(activeMod)}
                      >
                        <RefreshCw size={12} className={loadingChangelogs ? "animate-spin" : ""} />
                        Refresh
                      </button>
                    </div>
                    <div className="grid sm:grid-cols-[160px_minmax(0,1fr)] gap-3">
                      <label className="text-xs text-zinc-400">
                        Version
                        <input
                          className={`${INPUT} mt-1 font-mono`}
                          placeholder={nexusDetails?.version || version || "1.0.0"}
                          value={newChangelogVer}
                          onChange={(e) => setNewChangelogVer(e.target.value)}
                        />
                      </label>
                      <label className="text-xs text-zinc-400">
                        Changelog entries (one per line)
                        <textarea
                          rows={3}
                          className={`${INPUT} mt-1 resize-y`}
                          placeholder={"Added new greenhouse walls & planters\nFixed wall snap offsets"}
                          value={newChangelogText}
                          onChange={(e) => setNewChangelogText(e.target.value)}
                        />
                      </label>
                    </div>
                    <div className="flex justify-end">
                      <button
                        type="button"
                        className={BTN_PRIMARY}
                        disabled={
                          savingChangelog ||
                          !status?.nexusConfigured ||
                          (!activeMod.nexusV3Id && !activeMod.nexusModId) ||
                          !newChangelogVer.trim() ||
                          !newChangelogText.trim()
                        }
                        onClick={() => void handleAddChangelog()}
                      >
                        {savingChangelog ? <Loader2 size={13} className="animate-spin" /> : <Plus size={13} />}
                        Post Changelog to Nexus
                      </button>
                    </div>
                  </section>

                  <section className={CARD}>
                    <h3 className="text-xs font-semibold text-zinc-100">
                      Published Changelogs ({changelogs.length})
                    </h3>
                    {loadingChangelogs ? (
                      <p className="text-xs text-zinc-400 py-4 text-center">Loading changelogs…</p>
                    ) : changelogs.length === 0 ? (
                      <p className="text-xs text-zinc-500 py-6 text-center">
                        No changelogs published on Nexus for this mod yet.
                      </p>
                    ) : (
                      <div className="space-y-3">
                        {changelogs.map((cl, i) => (
                          <div
                            key={`${cl.version}-${i}`}
                            className="rounded-lg border border-white/10 bg-black/30 p-3 space-y-1.5"
                          >
                            <div className="text-xs font-bold text-amber-200 font-mono">
                              Version {cl.version}
                            </div>
                            <ul className="list-disc pl-5 space-y-1 text-xs text-zinc-300">
                              {cl.entries.map((entry, j) => (
                                <li key={j}>{entry}</li>
                              ))}
                            </ul>
                          </div>
                        ))}
                      </div>
                    )}
                  </section>
                </div>
              )}

              {/* ==================== WORKSPACE TAB 5: BUGS (NEXUS V3 LIVE) ==================== */}
              {workspaceTab === "bugs" && (
                <div className="space-y-4">
                  <section className={CARD}>
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <h3 className="text-xs font-semibold text-rose-200 flex items-center gap-1.5">
                          <Bug size={14} /> Nexus Mod Bug Tracker ({modBugs.length})
                        </h3>
                        <p className="text-[11px] text-zinc-400">
                          Triage player bug reports, update status, and post BBCode author replies directly inside Sync.
                        </p>
                      </div>
                      <div className="flex flex-wrap items-center gap-1.5">
                        {(["open", "closed", "all"] as const).map((f) => (
                          <button
                            key={f}
                            type="button"
                            onClick={() => {
                              setBugFilter(f);
                              if (activeMod) void loadBugsForMod(activeMod, f);
                            }}
                            className={`rounded-lg px-2.5 py-1 text-xs font-medium capitalize border ${
                              bugFilter === f
                                ? "bg-amber-400/15 text-amber-200 border-amber-400/40"
                                : "border-white/10 text-zinc-400 hover:text-zinc-200"
                            }`}
                          >
                            {f}
                          </button>
                        ))}
                        <button
                          type="button"
                          className={BTN}
                          disabled={loadingBugs || (!activeMod.nexusV3Id && !activeMod.nexusModId)}
                          onClick={() => void loadBugsForMod(activeMod, bugFilter)}
                        >
                          <RefreshCw size={12} className={loadingBugs ? "animate-spin" : ""} />
                          Refresh
                        </button>
                        {activeMod.nexusMod && (
                          <button
                            type="button"
                            className={BTN}
                            onClick={() => openLink(activeMod.nexusMod!.bugsUrl)}
                          >
                            <ExternalLink size={12} /> Open on Nexus
                          </button>
                        )}
                      </div>
                    </div>

                    {bugsError && (
                      <div className="rounded-xl border border-rose-400/30 bg-rose-500/10 px-3.5 py-2.5 text-xs text-rose-200 flex items-center gap-2">
                        <AlertCircle size={13} className="shrink-0" />
                        <span>{bugsError}</span>
                      </div>
                    )}

                    {loadingBugs ? (
                      <p className="text-xs text-zinc-400 py-6 text-center">Loading bug reports…</p>
                    ) : modBugs.length === 0 ? (
                      <p className="text-xs text-zinc-500 py-8 text-center">
                        No {bugFilter === "all" ? "" : `${bugFilter} `}bug reports found for this mod.
                      </p>
                    ) : (
                      <div className="space-y-3">
                        {modBugs.map((bug) => {
                          const repliesState = expandedBugReplies[bug.id];
                          return (
                          <div
                            key={bug.id}
                            className="rounded-xl border border-white/10 bg-black/35 p-3.5 space-y-2.5"
                          >
                            <div className="flex flex-wrap items-start justify-between gap-2">
                              <div className="space-y-0.5 min-w-0">
                                <div className="flex items-center gap-2 flex-wrap">
                                  <span className="text-xs font-semibold text-zinc-100">
                                    {bug.title}
                                  </span>
                                  <span className="px-1.5 py-0.2 rounded text-[10px] font-semibold bg-rose-500/15 text-rose-200 border border-rose-400/25 capitalize">
                                    {bug.status.replace(/_/g, " ")}
                                  </span>
                                  {bug.priority && (
                                    <span className="px-1.5 py-0.2 rounded text-[10px] bg-white/10 text-zinc-300 capitalize">
                                      {bug.priority}
                                    </span>
                                  )}
                                  {bug.downloadedVersion && (
                                    <span className="px-1.5 py-0.2 rounded text-[10px] bg-sky-500/15 text-sky-200 font-mono">
                                      v{bug.downloadedVersion}
                                    </span>
                                  )}
                                  {bug.fixedVersion && (
                                    <span className="px-1.5 py-0.2 rounded text-[10px] bg-emerald-500/15 text-emerald-300 font-mono">
                                      Fixed in {bug.fixedVersion}
                                    </span>
                                  )}
                                  {bug.isPrivate && (
                                    <span className="px-1.5 py-0.2 rounded text-[10px] bg-violet-500/15 text-violet-200">
                                      Private
                                    </span>
                                  )}
                                </div>
                                <div className="text-[11px] text-zinc-400">
                                  Reported by <strong className="text-zinc-200">{bug.reporter}</strong> ·{" "}
                                  {bug.createdAt.slice(0, 10)} · {bug.replyCount} repl
                                  {bug.replyCount === 1 ? "y" : "ies"}
                                </div>
                              </div>

                              <div className="flex flex-wrap items-center gap-1.5">
                                <select
                                  className="rounded-lg bg-zinc-950 border border-white/15 px-2 py-1 text-[11px] text-zinc-100"
                                  value={bug.status}
                                  disabled={savingBugId === bug.id}
                                  onChange={(e) => void handleUpdateBugStatus(bug.id, e.target.value)}
                                >
                                  {BUG_STATUS_OPTIONS.map((opt) => (
                                    <option key={opt.id} value={opt.id}>
                                      {opt.label}
                                    </option>
                                  ))}
                                </select>
                                {isBugAcknowledged(bug, ackMap) ? (
                                  <button
                                    type="button"
                                    className={BTN}
                                    title="Restore to unacknowledged notifications"
                                    onClick={() => unacknowledgeBug(bug.id)}
                                  >
                                    <RotateCcw size={11.5} /> Unack
                                  </button>
                                ) : (
                                  <button
                                    type="button"
                                    className={BTN}
                                    title="Acknowledge bug — hides from Notifications until a new reply arrives"
                                    onClick={() =>
                                      acknowledgeBug({
                                        ...bug,
                                        modV3Id: bug.modV3Id || activeMod.nexusV3Id || "",
                                        modId: bug.modId ?? activeMod.nexusModId ?? null,
                                        modName: bug.modName || activeMod.name,
                                      })
                                    }
                                  >
                                    <Check size={11.5} /> Ack
                                  </button>
                                )}
                                {bug.replyCount > 0 && (
                                  <button
                                    type="button"
                                    className={BTN}
                                    onClick={() => void toggleBugReplies(bug.id)}
                                  >
                                    {repliesState !== undefined ? "Hide Replies" : `Replies (${bug.replyCount})`}
                                  </button>
                                )}
                                <button
                                  type="button"
                                  className={BTN}
                                  onClick={() => {
                                    setReplyingBugId((prev) => (prev === bug.id ? null : bug.id));
                                    setBugReplyText("");
                                    setBugFixedVer(nexusDetails?.version || version || "");
                                  }}
                                >
                                  <MessageSquare size={12} /> Reply
                                </button>
                                {(bug.url || activeMod.nexusMod?.bugsUrl) && (
                                  <button
                                    type="button"
                                    className={BTN}
                                    title="Open this bug report on Nexus Mods"
                                    onClick={() => openLink(bug.url || activeMod.nexusMod!.bugsUrl)}
                                  >
                                    <ExternalLink size={11.5} />
                                  </button>
                                )}
                              </div>
                            </div>

                            {bug.description && (
                              <p className="text-xs text-zinc-300 whitespace-pre-wrap leading-relaxed bg-zinc-950/60 rounded-lg p-2.5 border border-white/[.06]">
                                {bug.description}
                              </p>
                            )}

                            {repliesState !== undefined && (
                              <div className="rounded-lg border border-white/[.08] bg-zinc-950/75 p-2.5 space-y-2">
                                {repliesState === "loading" ? (
                                  <div className="text-[11px] text-zinc-400 flex items-center gap-1.5">
                                    <Loader2 size={11} className="animate-spin" /> Loading replies…
                                  </div>
                                ) : typeof repliesState === "string" ? (
                                  <p className="text-[11px] text-rose-300">{repliesState}</p>
                                ) : repliesState.length === 0 ? (
                                  <p className="text-[11px] text-zinc-500">No replies returned.</p>
                                ) : (
                                  repliesState.map((rep) => (
                                    <div
                                      key={rep.id}
                                      className="rounded-lg border border-white/[.06] bg-white/[.02] p-2 space-y-1 text-[11.5px]"
                                    >
                                      <div className="flex items-center justify-between gap-2 text-[10.5px] text-zinc-400">
                                        <strong className="text-amber-200">{rep.author}</strong>
                                        <span>{rep.createdAt.slice(0, 10)}</span>
                                      </div>
                                      <p className="text-zinc-200 whitespace-pre-wrap leading-relaxed">
                                        {rep.content}
                                      </p>
                                    </div>
                                  ))
                                )}
                              </div>
                            )}

                            {replyingBugId === bug.id && (
                              <div className="rounded-lg border border-amber-400/30 bg-zinc-950/80 p-3 space-y-2">
                                <div className="flex flex-wrap items-center gap-1">
                                  <span className="text-[10.5px] text-zinc-400 mr-1">Quick replies:</span>
                                  {CANNED_BUG_REPLIES.map((preset) => (
                                    <button
                                      key={preset.label}
                                      type="button"
                                      onClick={() => setBugReplyText(preset.body)}
                                      className="px-2 py-0.5 rounded-md text-[10.5px] bg-white/[.05] hover:bg-amber-300/15 text-zinc-300 hover:text-amber-100 border border-white/[.08] transition-colors"
                                    >
                                      {preset.label}
                                    </button>
                                  ))}
                                </div>
                                <textarea
                                  rows={3}
                                  className={INPUT}
                                  placeholder="Write your author reply (Nexus BBCode supported)…"
                                  value={bugReplyText}
                                  onChange={(e) => setBugReplyText(e.target.value)}
                                />
                                <div className="flex flex-wrap items-center justify-between gap-2">
                                  <input
                                    className="rounded-lg bg-black/40 border border-white/10 px-2.5 py-1 text-[11px] text-zinc-200 w-44"
                                    placeholder="Fixed version (optional)"
                                    value={bugFixedVer}
                                    onChange={(e) => setBugFixedVer(e.target.value)}
                                  />
                                  <div className="flex gap-1.5">
                                    <button
                                      type="button"
                                      className={BTN}
                                      onClick={() => setReplyingBugId(null)}
                                    >
                                      Cancel
                                    </button>
                                    <button
                                      type="button"
                                      className={BTN_PRIMARY}
                                      disabled={savingBugId === bug.id || !bugReplyText.trim()}
                                      onClick={() => void handleReplyBug(bug.id)}
                                    >
                                      {savingBugId === bug.id ? (
                                        <Loader2 size={12} className="animate-spin" />
                                      ) : (
                                        <Send size={12} />
                                      )}
                                      Post Reply
                                    </button>
                                  </div>
                                </div>
                              </div>
                            )}
                          </div>
                          );
                        })}
                      </div>
                    )}
                  </section>
                </div>
              )}

              {/* ==================== WORKSPACE TAB 6: PERMISSIONS & LINKS ==================== */}
              {workspaceTab === "links" && (
                <div className="space-y-4">
                  {activeMod.nexusMod && (
                    <section className={CARD}>
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div>
                          <h3 className="text-xs font-semibold text-amber-200 flex items-center gap-1.5">
                            <Shield size={14} /> Nexus Permissions &amp; Credits
                          </h3>
                          <p className="text-[11px] text-zinc-400">
                            Manage distribution permissions on Nexus Mods and keep them mirrored inside your packaged `dragonwilds-sync.json`.
                          </p>
                        </div>
                        <button
                          type="button"
                          className={BTN}
                          onClick={() => openLink(activeMod.nexusMod!.permissionsUrl)}
                        >
                          <ExternalLink size={12} /> Open Nexus Permissions
                        </button>
                      </div>
                    </section>
                  )}
                  <section className={CARD}>
                    <div>
                      <h3 className="text-xs font-semibold text-zinc-100">
                        Platform Bindings for {activeMod.name}
                      </h3>
                      <p className="text-[11px] text-zinc-400">
                        Link this mod&apos;s Nexus ID, CurseForge Project, GitHub Repo, and local load-order folder so Mod Page Editor, Gallery, and Publish all stay in sync.
                      </p>
                    </div>

                    <div className="grid md:grid-cols-2 gap-3 text-xs">
                      <label className="text-zinc-400">
                        Nexus Mod ID
                        <input
                          className={`${INPUT} mt-1`}
                          placeholder="e.g. 1100"
                          value={linkNexusInput}
                          onChange={(e) => setLinkNexusInput(e.target.value)}
                        />
                      </label>
                      <label className="text-zinc-400">
                        CurseForge Project ID or URL
                        <input
                          className={`${INPUT} mt-1`}
                          placeholder="e.g. 1700528 or curseforge.com/runescape-dragonwilds/mods/..."
                          value={linkCfInput}
                          onChange={(e) => setLinkCfInput(e.target.value)}
                        />
                      </label>
                      <label className="text-zinc-400">
                        GitHub Repository (owner/repo)
                        <input
                          className={`${INPUT} mt-1`}
                          placeholder="owner/repo"
                          value={linkGithubInput}
                          onChange={(e) => setLinkGithubInput(e.target.value)}
                        />
                      </label>
                      <label className="text-zinc-400">
                        Local Load-Order Mod (for Packaging &amp; Sync Manifest auto-fill)
                        <select
                          className={`${INPUT} mt-1`}
                          value={linkLocalModId}
                          onChange={(e) => setLinkLocalModId(e.target.value)}
                        >
                          <option value="">(None linked)</option>
                          {allMods.map((m) => (
                            <option key={m.id} value={m.id}>
                              {m.name} {m.version ? `v${m.version}` : ""}
                            </option>
                          ))}
                        </select>
                      </label>
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                      {!activeMod.nexusMod && activeMod.link && (
                        <button
                          type="button"
                          className="inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs border border-rose-400/25 bg-rose-500/10 hover:bg-rose-500/20 text-rose-300"
                          onClick={async () => {
                            const updated = await api.authorDeleteWorkspaceLink(activeMod.key);
                            setWorkspaceLinks(updated);
                            onDataChanged?.({ status, nexusMods, links: updated });
                            prevLoadedKeyRef.current = "";
                            setSelectedKey(unifiedMods[0]?.key || "");
                          }}
                        >
                          <Unlink size={12} /> Remove Standalone Mod
                        </button>
                      )}
                      <button
                        type="button"
                        className={BTN_PRIMARY}
                        disabled={savingLink}
                        onClick={() => void handleSaveModLink()}
                      >
                        {savingLink ? <Loader2 size={13} className="animate-spin" /> : <Save size={13} />}
                        Save Platform Links
                      </button>
                    </div>
                  </section>

                  {/* Live CurseForge Project Search Picker */}
                  <section className={CARD}>
                    <h3 className="text-xs font-semibold text-orange-300">
                      Find &amp; Link Your CurseForge Project
                    </h3>
                    <div className="flex gap-2">
                      <input
                        className={INPUT}
                        placeholder="Search Dragonwilds mods on CurseForge by title or author…"
                        value={cfSearchQuery}
                        onChange={(e) => setCfSearchQuery(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") void handleSearchCurseForge();
                        }}
                      />
                      <button
                        type="button"
                        className={BTN}
                        disabled={searchingCf || !status?.curseforgeCoreConfigured}
                        onClick={() => void handleSearchCurseForge()}
                      >
                        {searchingCf ? (
                          <Loader2 size={13} className="animate-spin" />
                        ) : (
                          <Search size={13} />
                        )}
                        Search CF
                      </button>
                    </div>
                    {!status?.curseforgeCoreConfigured && (
                      <p className="text-[11px] text-zinc-400">
                        Add your CurseForge API key in Accounts to search &amp; pull CurseForge mod pages.
                      </p>
                    )}
                    {cfSearchResults.length > 0 && (
                      <div className="divide-y divide-white/[.06] rounded-lg border border-white/10 bg-black/30">
                        {cfSearchResults.map((hit) => (
                          <div
                            key={hit.curseforgeModId ?? hit.name}
                            className="p-2.5 flex items-center justify-between gap-3"
                          >
                            <div className="min-w-0">
                              <div className="text-xs font-medium text-zinc-100 truncate">
                                {hit.name}
                              </div>
                              <div className="text-[11px] text-zinc-400 truncate">
                                CF #{hit.curseforgeModId} · By {hit.author}
                              </div>
                            </div>
                            {hit.curseforgeModId && (
                              <button
                                type="button"
                                className={BTN}
                                onClick={() => {
                                  setLinkCfInput(String(hit.curseforgeModId));
                                  void handleSaveModLink(hit.curseforgeModId ?? undefined);
                                }}
                              >
                                Link #{hit.curseforgeModId}
                              </button>
                            )}
                          </div>
                        ))}
                      </div>
                    )}
                  </section>
                </div>
              )}
            </>
          )}
        </div>
        )}
      </div>

      {activeMod && (
        <AuthorAiChatDrawer
          open={aiDrawerOpen && managementView === "editor"}
          context={{
            modKey: activeMod.key,
            modName: activeMod.name,
            version: nexusDetails?.version || version || "1.0.0",
            status: nexusDetails?.status || activeMod.status,
            categoryName:
              pageExtras.categoryName ||
              nexusDetails?.categoryName ||
              activeMod.nexusMod?.categoryName ||
              "",
            activePlatform: pagePlatformTab,
            nexusSummary,
            nexusBbcode,
            cfHtml,
            galleryImages: nexusGallery,
          }}
          onClose={() => setAiDrawerOpen(false)}
          onApplyEdits={handleApplyInlineAiEdits}
          onUndo={handleUndo}
          canUndo={revisionHistory.past.length > 0}
          onOpenFullAi={onOpenAi}
        />
      )}

      {newModWizardOpen && (
        <NewModWizardModal
          existingNexusMods={nexusMods}
          customTemplates={customTemplates}
          nexusUsername={status?.nexusUsername}
          nexusConfigured={Boolean(status?.nexusConfigured)}
          curseforgeCoreConfigured={Boolean(status?.curseforgeCoreConfigured)}
          onClose={() => setNewModWizardOpen(false)}
          onCompleted={(res) => void handleNewModWizardComplete(res)}
        />
      )}

      {/* Installed Mod Picker for Packaging */}
      {packagePickerOpen && (
        <TopModalDialog
          ariaLabel="Choose installed mod to package"
          onClose={() => setPackagePickerOpen(false)}
          widthClass="w-[min(32rem,94vw)]"
        >
          <div className="w-full rounded-2xl border border-white/15 bg-zinc-950 p-5 space-y-3 shadow-2xl">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold text-zinc-100">
                Choose Installed Mod to Package
              </h3>
              <button type="button" className={BTN} onClick={() => setPackagePickerOpen(false)}>
                Close
              </button>
            </div>
            <div className="max-h-80 overflow-y-auto divide-y divide-white/[.06]">
              {allMods.map((m) => (
                <button
                  key={m.id}
                  type="button"
                  className="w-full text-left py-2.5 px-2 hover:bg-white/[.05] rounded-lg flex items-center justify-between gap-3"
                  onClick={() => {
                    setPackagePickerOpen(false);
                    setPackageTarget({
                      sourcePath: m.stagingPath,
                      modName: m.name,
                      lane: m.lane,
                      version: m.version,
                      author: m.author,
                    });
                  }}
                >
                  <div className="min-w-0">
                    <div className="text-xs font-medium text-zinc-100 truncate">{m.name}</div>
                    <div className="text-[11px] text-zinc-400 truncate">
                      {m.lane} {m.version ? `· v${m.version}` : ""}
                    </div>
                  </div>
                  <span className="text-[11px] text-amber-300 inline-flex items-center gap-1">
                    <FileArchive size={12} /> Package →
                  </span>
                </button>
              ))}
            </div>
          </div>
        </TopModalDialog>
      )}

      {packageTarget && (
        <PackageModModal
          target={packageTarget}
          onClose={() => setPackageTarget(null)}
          onPackaged={(res, manifest) => {
            setArchivePath(res.outputZipPath);
            setLastPackagedManifest(manifest);
            if (manifest.mod.name) setDisplayName(manifest.mod.name);
            if (manifest.mod.version) {
              setVersion(manifest.mod.version);
              setGhTag(
                manifest.mod.version.startsWith("v")
                  ? manifest.mod.version
                  : `v${manifest.mod.version}`
              );
            }
            queueArchivesForUpload([res.outputZipPath]);
            setFilesSubTab("upload");
            setWorkspaceTab("publish");
          }}
        />
      )}
      <MediaCompareModal
        open={mediaModal.open}
        initialMode={mediaModal.mode}
        images={
          mediaModal.adHocImage
            ? [mediaModal.adHocImage, ...allCompareImages]
            : allCompareImages
        }
        initialIndex={mediaModal.index}
        onClose={() => setMediaModal((m) => ({ ...m, open: false, adHocImage: null }))}
        onInsertNexus={(img) => {
          pushUndoSnapshot(`Insert image: ${img.title}`);
          insertIntoNexus(`\n${formatSingleImageSnippet(img, "bbcode", imgInsertStyle)}\n`);
          setDraftDirty(true);
          setWorkspaceTab("page");
          setPagePlatformTab("nexus");
        }}
        onInsertCf={(img) => {
          pushUndoSnapshot(`Insert image: ${img.title}`);
          insertIntoCf(`\n${formatSingleImageSnippet(img, "html", imgInsertStyle)}\n`);
          setDraftDirty(true);
          setWorkspaceTab("page");
          setPagePlatformTab("curseforge");
        }}
      />
    </div>
  );
}
