import { DownloadPicker } from "../components/DownloadPicker";
import { projects } from "../lib/browserDownloads";
import { useItemMenu } from "../components/ItemMenu";
import { isVerifiedSelfAuthor, useVerifiedAuthor } from "../lib/verifiedAuthor";
import { useAdvancedSettings } from "../lib/advancedSettings";
import type { EditOwnedModTarget } from "../types";
import { invoke } from "@tauri-apps/api/core";
import { CURSEFORGE_HUB_URL, ProviderBadge } from "../components/ProviderBadge";
import { ModBannerBackdrop } from "../components/ModThumbnail";
import { usePreference, useRemember } from "../lib/navigation";
import { useEffect, useMemo, useRef, useState } from "react";
import { usePresenceFocus } from "../lib/presence";
import {
  Search,
  Bookmark,
  Globe,
  ExternalLink,
  Download,
  PenLine,
  Heart,
  ThumbsUp,
  RefreshCw,
  CheckCircle2,
  FileArchive,
  X,
  LayoutGrid,
  Rows3,
  User,
  Users,
  Clock,
  Calendar,
  Tag,
  Puzzle,
  Sparkles,
  Upload,
  Flag,
  History,
  MessageSquare,
  Bell,
  BellOff,
  Check,
  CheckSquare,
  ListChecks,
  ListPlus,
  Loader2,
  Play,
  Share2,
  SlidersHorizontal,
  EyeOff,
  Layers,
  Link2,
  Unlink,
  Coffee,
  Bug,
  Image as ImageIcon,
} from "lucide-react";
import { resolveModSupportSignals } from "../lib/modBadges";
import {
  applyCrossStoreLinks,
  findBestOppositeStoreMatch,
  findCrossStoreLinkForCard,
  removeCrossStoreLink,
  upsertCrossStoreLink,
  useCrossStoreLinks,
  type LinkedModCard,
} from "../lib/crossStoreLinks";
import { LinkModSourcesModal } from "../components/LinkModSourcesModal";
import {
  AuthorProfileModal,
  type AuthorProfileTarget,
} from "../components/AuthorProfileModal";
import { notify } from "../components/Notifications";
import {
  applyBrowserContentFilters,
  clearHiddenBrowserAuthors,
  countActiveBrowserFilters,
  hideBrowserAuthor,
  resetBrowserFilters,
  setConsolidateByAuthor,
  unhideBrowserAuthor,
  updateBrowserFilter,
  useBrowserFilters,
  type AuthorBundleEntry,
} from "../lib/browserFilters";
import {
  DEFAULT_SNOOZE_MS,
  formatModUsageStats,
  hydrateEndorsementMetadata,
  isReadyForEndorsementReminder,
  isSelfOwnedModForEndorsement,
  markEndorsementStatus,
  needsMetadataHydration,
  snoozeAllPendingEndorsements,
  trackDownloadedNexusMod,
  useTrackedEndorsements,
} from "../lib/endorsementTracker";
import { TopModalDialog } from "../components/TopModalDialog";
import {
  clearAllQueueItems,
  enqueueModCard,
  isCardQueued,
  toggleModCardInQueue,
  useDownloadQueue,
} from "../lib/downloadQueue";
import { buildModCommentsUrl, toggleFollowModBoard, useFollowedBoards } from "../lib/modBoards";
import { ReportModModal } from "../components/ReportModModal";
import { ModChangelogModal, type ModChangelogTarget } from "../components/ModChangelogModal";
import type { ReportModContext } from "../lib/reportMod";
import { buildModSharePayload, copyTextToClipboard, NEXUS_MODS, openLink } from "../lib/providerLinks";
import { stripRichMarkup } from "../lib/richMarkup";
import { safeStorageGet, safeStorageJson, safeStorageSet } from "../lib/storage";
import { api, formatBytes } from "../lib/tauri";
import { NexusModDetailPage } from "../components/NexusModDetailPage";
import type {
  DownloadProgressEvent,
  ModRecord,
  NexusCategory,
  NexusDownloadRecord,
  NexusModCard,
  NexusRequirement,
} from "../types";

type ViewMode = "placard" | "horizontal";

interface NexusBrowserViewProps {
  initialSearch?:string;
  tabCount: number;
  onWWW: () => void;
  installedMods: ModRecord[];
  nexusDownloads: NexusDownloadRecord[];
  nexusConfigured: boolean;
  curseforgeConfigured: boolean;
  onDownloadBatch:(project:number,file:number,others?:number[])=>Promise<void>;
  downloadProgress: DownloadProgressEvent | null;
  initialModCard?: NexusModCard | null;
  onConsumeInitialMod?: () => void;
  onBrowseArchive: () => Promise<void>;
  onDownloadFile: (modId: number, fileId: number) => Promise<void>;
  downloading: boolean;
  queueRunning?: boolean;
  onOpenDownloadQueue: () => void;
  onStartDownloadQueue: () => void;
  onKeySetup: (provider:"nexus"|"curseforge") => void;
  onEndorseMod: (modId: string) => Promise<void>;
  onDismissEndorse: (modId: string) => Promise<void>;
  onEditOwnedMod?: (target: EditOwnedModTarget) => void;
}

function formatShortDate(iso: string | null | undefined): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
    year: "numeric",
  });
}

function isWithin48Hours(iso: string | null | undefined): boolean {
  if (!iso) return false;
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return false;
  const diff = Date.now() - ms;
  return diff >= 0 && diff <= 48 * 60 * 60 * 1000;
}

export function NexusBrowserView({
  initialSearch,
  tabCount,
  onWWW,
  installedMods,
  nexusDownloads,
  nexusConfigured,
  curseforgeConfigured,
  onDownloadBatch,
  downloadProgress,
  initialModCard,
  onConsumeInitialMod,
  onBrowseArchive,
  onDownloadFile,
  downloading,
  queueRunning = false,
  onOpenDownloadQueue,
  onStartDownloadQueue,
  onKeySetup,
  onEndorseMod,
  onDismissEndorse,
  onEditOwnedMod,
}: NexusBrowserViewProps) {
  const verifiedAuthor = useVerifiedAuthor();
  const itemMenu = useItemMenu();
  const queueItems = useDownloadQueue();
  const [selectMode, setSelectMode] = useState(false);
  const activeQueueCount = useMemo(
    () => queueItems.filter((q) => q.status !== "installed" && q.status !== "skipped").length,
    [queueItems]
  );
  const providerKeys = useMemo(
    () => ({ nexusConfigured, curseforgeConfigured }),
    [nexusConfigured, curseforgeConfigured]
  );
  const [saved,setSaved]=useState<NexusModCard[]>(()=>
    safeStorageJson<unknown[]>("sync.saved.mods",[],Array.isArray)
      .filter((m):m is NexusModCard=>!!m&&typeof m==="object"&&Number.isInteger((m as NexusModCard).modId)&&typeof (m as NexusModCard).name==="string"&&Array.isArray((m as NexusModCard).sources)&&Array.isArray((m as NexusModCard).requirements))
  );
  const [savedOnly,setSavedOnly]=useState(false);
  const bookmarked=(m:NexusModCard)=>saved.some(s=>s.modId===m.modId);
  function bookmark(m:NexusModCard){
    const next=bookmarked(m)?saved.filter(s=>s.modId!==m.modId):[m,...saved];
    if(safeStorageSet("sync.saved.mods",JSON.stringify(next)))setSaved(next);
    else setError("Could not store that bookmark. Check local storage.");
  }
  function mark(m:NexusModCard){
    return <button title={bookmarked(m)?"Remove bookmark":"Save for later"} aria-label={"Bookmark "+m.name}
      aria-pressed={bookmarked(m)} onClick={()=>bookmark(m)} className="p-1 shrink-0 text-zinc-400 hover:text-amber-200 aria-pressed:text-amber-200">
      <Bookmark size={14} fill={bookmarked(m)?"currentColor":"none"}/></button>
  }
  const [reportTarget, setReportTarget] = useState<ReportModContext | null>(null);
  const [changelogTarget, setChangelogTarget] = useState<ModChangelogTarget | null>(null);
  const [changelogCounts, setChangelogCounts] = useState<Record<number, number>>({});
  const modMenu = (mod: NexusModCard) => {
    const queued = isCardQueued(queueItems, mod);
    const isOwner = isVerifiedSelfAuthor(mod.author, verifiedAuthor.username, {
      nexusModId: mod.modId > 0 ? mod.modId : null,
      uploaderName: mod.uploaderName,
      uploaderMemberId: mod.uploaderMemberId,
      identity: verifiedAuthor,
    });
    return itemMenu(mod.name, [
    {label:"Details",icon:Search,run:()=>openInAppModPage(mod.modId)},
    isOwner && !!onEditOwnedMod && {
      label: "Edit Mod",
      icon: PenLine,
      run: () =>
        onEditOwnedMod({
          name: mod.name,
          nexusModId: mod.modId > 0 ? mod.modId : null,
          curseforgeModId: mod.curseforgeModId ?? (mod.modId < 0 ? -mod.modId : null),
          token: Date.now(),
        }),
    },
    {
      label: queued ? "Remove from Download Queue" : "Add to Download Queue",
      icon: queued ? Check : ListPlus,
      run: () => toggleModCardInQueue(mod, providerKeys),
    },
    projects(mod).some(hasKey)&&{label:"Download",icon:Download,disabled:downloading,run:()=>handleInspectFiles(mod,true)},
    {label:bookmarked(mod)?"Remove bookmark":"Save for later",icon:Bookmark,run:()=>bookmark(mod)},
    {label:"Files & downloads",icon:FileArchive,run:()=>handleInspectFiles(mod)},
    mod.modId>0&&{label:"Posts & Discussion Forums",icon:MessageSquare,run:()=>openLink(`https://www.nexusmods.com/runescapedragonwilds/mods/${mod.modId}?tab=posts`)},
    mod.modId>0&&{label:"Bug Reports",icon:Bug,run:()=>openLink(`https://www.nexusmods.com/runescapedragonwilds/mods/${mod.modId}?tab=bugs`)},
    mod.modId>0&&{label:"Images / Gallery",icon:ImageIcon,run:()=>openLink(`https://www.nexusmods.com/runescapedragonwilds/mods/${mod.modId}?tab=images`)},
    (mod.modId<0||!!mod.curseforgeUrl)&&{label:"CurseForge Comments",icon:MessageSquare,run:()=>openLink(`${(mod.curseforgeUrl||mod.pageUrl).split("?")[0].split("#")[0].replace(/\/+$/,"")}/comments`)},
    mod.modId>0&&{label:"Track or endorse on Nexus",icon:Heart,run:()=>openLink(mod.pageUrl)},
    (mod.modId<0||!!mod.curseforgeUrl)&&{label:"View or follow on CurseForge",icon:Globe,run:()=>openLink(mod.curseforgeUrl||mod.pageUrl)},
    !!mod.authorUrl && {label:"View author",icon:User,run:()=>openLink(mod.authorUrl)},
    !!(mod.uploaderName || mod.author) && {
      label: `Hide mods by ${mod.uploaderName || mod.author}`,
      icon: EyeOff,
      run: () => hideBrowserAuthor(mod.uploaderName || mod.author),
    },
    {
      label: findCrossStoreLinkForCard(mod, crossStoreLinks)
        ? "Edit Nexus / CurseForge / GitHub links…"
        : "Link Nexus / CurseForge / GitHub…",
      icon: Link2,
      run: () => setLinkTargetMod(mod),
    },
    (() => {
      const existing = findCrossStoreLinkForCard(mod, crossStoreLinks);
      if (existing) {
        return {
          label: "Unlink saved store sources",
          icon: Unlink,
          run: () => {
            removeCrossStoreLink(existing.id);
            notify(`Unlinked saved store sources for “${mod.name}”.`, "system");
          },
        };
      }
      const bestMatch = findBestOppositeStoreMatch(mod, rawDisplayedMods);
      if (!bestMatch) return false;
      const storeLabel = bestMatch.modId < 0 ? "CurseForge" : "Nexus Mods";
      return {
        label: `Quick Link with “${bestMatch.name}” (${storeLabel})`,
        icon: Link2,
        run: () => {
          const nxId = mod.modId > 0 ? mod.modId : bestMatch.modId > 0 ? bestMatch.modId : null;
          const cfId =
            mod.modId < 0
              ? Math.abs(mod.modId)
              : bestMatch.modId < 0
                ? Math.abs(bestMatch.modId)
                : mod.curseforgeModId ?? bestMatch.curseforgeModId ?? null;
          const cfUrl =
            mod.curseforgeUrl ||
            bestMatch.curseforgeUrl ||
            (mod.modId < 0 ? mod.pageUrl : bestMatch.modId < 0 ? bestMatch.pageUrl : null);
          upsertCrossStoreLink({
            label: mod.name,
            nexusModId: nxId,
            nexusUrl: nxId ? `https://www.nexusmods.com/runescapedragonwilds/mods/${nxId}` : null,
            curseforgeModId: cfId,
            curseforgeUrl: cfUrl,
          });
          notify(
            `Linked “${mod.name}” with “${bestMatch.name}” — saved permanently in AppData & Sync Profile.`,
            "system"
          );
        },
      };
    })(),
    {
      label: mod.modId > 0 && mod.curseforgeUrl ? "Share Nexus & CurseForge links" : "Share / Copy mod link",
      icon: Share2,
      run: () => void handleShareCard(mod),
    },
    {label:"Report mod…",icon:Flag,danger:true,run:()=>setReportTarget({
      modName: mod.name,
      author: mod.author,
      version: mod.version,
      nexusModId: mod.modId > 0 ? mod.modId : null,
      nexusUrl: mod.modId > 0 ? mod.pageUrl : null,
      curseforgeModId: mod.curseforgeModId ?? (mod.modId < 0 ? -mod.modId : null),
      curseforgeUrl: mod.curseforgeUrl ?? (mod.modId < 0 ? mod.pageUrl : null),
      pageUrl: mod.pageUrl,
    })},
  ]);
  };
  const [priorQuery,rememberQuery]=useRemember("catalog.query","");
  const [query,setQuery]=useState(initialSearch||priorQuery);
  useEffect(()=>rememberQuery(query),[query]);
  const [sourceFilter, setSourceFilter] = usePreference<"all" | "nexus" | "curseforge">("catalog.source","all",["all","nexus","curseforge"]);
  const effectiveSource: "all" | "nexus" | "curseforge" = curseforgeConfigured ? sourceFilter : "nexus";
  const [category, setCategory] = usePreference<string>("catalog.category","all");
  const lastInitialSearch = useRef(initialSearch);
  const [searchTrigger, setSearchTrigger] = useState(0);
  useEffect(()=>{
    if(!initialSearch){
      lastInitialSearch.current=initialSearch;
      return;
    }
    setQuery(initialSearch);
    setSavedOnly(false);
    setDetailStack([]);
    setSourceFilter("all");
    setCategory("all");
    if(lastInitialSearch.current!==initialSearch){
      lastInitialSearch.current=initialSearch;
      setSearchTrigger(n=>n+1);
    }
  },[initialSearch]);
  const [categories, setCategories] = useState<NexusCategory[]>([]);
  const [sortBy, setSortBy] = usePreference<string>("catalog.sort","all",["all","endorsements","latest","downloads","updated"]);
  const [page, setPage] = useState(1);
  const [last,keep]=useRemember<{key:string;mods:NexusModCard[];page:number;time:number}|null>("catalog.results",null);
  const entering=useRef(true);
  const [mods, setMods] = useState<NexusModCard[]>([]);
  const [sharedModId, setSharedModId] = useState<number | null>(null);

  async function handleShareCard(mod: NexusModCard) {
    const payload = buildModSharePayload({
      name: mod.name,
      nexusModId: mod.modId > 0 ? mod.modId : null,
      nexusUrl: mod.modId > 0 ? mod.pageUrl : null,
      curseforgeUrl: mod.curseforgeUrl ?? (mod.modId < 0 ? mod.pageUrl : null),
      pageUrl: mod.pageUrl,
    });
    if (!payload) return;
    const ok = await copyTextToClipboard(payload.text);
    if (ok) {
      setSharedModId(mod.modId);
      window.setTimeout(() => {
        setSharedModId((curr) => (curr === mod.modId ? null : curr));
      }, 2000);
    }
  }
  const searchRequest = useRef(0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [cfCategories, setCfCategories] = useState<string[]>([]);
  useEffect(() => {
    if (curseforgeConfigured) {
      invoke<string[]>("curseforge_categories").then(setCfCategories).catch(() => {});
    } else if (sourceFilter==="curseforge") {
      setCategory("all");
      setSourceFilter("nexus");
    }
  }, [curseforgeConfigured]);
  const [picker,setPicker]=useState<{card:NexusModCard;quick:boolean}>();
  usePresenceFocus("catalog","catalog",sourceFilter==="all"?undefined:sourceFilter);
  const [detailStack, setDetailStack] = useState<number[]>([]);
  const [cachedCards, setCachedCards] = useState<Record<number, NexusModCard>>({});
  const [viewMode, setViewMode] = useState<ViewMode>(() => {
    const saved = safeStorageGet("dw_nexus_view_mode");
    return saved === "horizontal" ? "horizontal" : "placard";
  });
  const followedBoards = useFollowedBoards();
  const isAdvanced = useAdvancedSettings().uiMode === "advanced";
  const browserFilters = useBrowserFilters();
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [hideAuthorDraft, setHideAuthorDraft] = useState("");
  const [openAuthorBundle, setOpenAuthorBundle] = useState<AuthorBundleEntry | null>(null);
  const [linkTargetMod, setLinkTargetMod] = useState<NexusModCard | null>(null);
  const [authorProfileTarget, setAuthorProfileTarget] = useState<AuthorProfileTarget | null>(null);

  function openAuthorProfile(mod: LinkedModCard) {
    const credits = resolveModCredits(mod);
    const primaryLow = credits.primary.toLowerCase();
    const authorLow = (mod.author || "").toLowerCase();
    const seedMods = displayedMods.filter((m) => {
      const mUp = (m.uploaderName || "").toLowerCase();
      const mAuth = (m.author || "").toLowerCase();
      return (
        mUp === primaryLow ||
        mAuth === primaryLow ||
        (authorLow && (mAuth === authorLow || mUp === authorLow)) ||
        (mod.uploaderMemberId != null && m.uploaderMemberId === mod.uploaderMemberId)
      );
    });
    setAuthorProfileTarget({
      author: mod.author || credits.primary,
      uploaderName: mod.uploaderName || credits.primary,
      coManagers: credits.coManagers,
      avatarUrl: mod.uploaderAvatar,
      nexusUrl:
        mod.modId > 0 || (mod.sources ?? []).includes("nexus")
          ? mod.authorUrl && /nexusmods\.com/i.test(mod.authorUrl)
            ? mod.authorUrl
            : mod.uploaderMemberId
              ? `https://www.nexusmods.com/users/${mod.uploaderMemberId}`
              : null
          : null,
      curseforgeUrl:
        mod.modId < 0 || Boolean(mod.curseforgeUrl) || (mod.sources ?? []).includes("curseforge")
          ? mod.authorUrl && /curseforge\.com/i.test(mod.authorUrl)
            ? mod.authorUrl
            : `https://www.curseforge.com/members/${encodeURIComponent(
                credits.primary
              )}/projects`
          : null,
      githubUrl: mod.githubUrl ?? (mod.githubRepo ? `https://github.com/${mod.githubRepo.split("/")[0]}` : null),
      seedMods: seedMods.length > 0 ? seedMods : [mod],
    });
  }
  const crossStoreLinks = useCrossStoreLinks();
  const trackedEndorsements = useTrackedEndorsements();

  function switchViewMode(mode: ViewMode) {
    setViewMode(mode);
    safeStorageSet("dw_nexus_view_mode", mode);
  }

  async function browseCatalog() {
    const params = new URLSearchParams({ page: "1", pageSize: "20", search: query.trim() });
    if (sortBy === "updated") params.set("sortBy", "latest update");
    try {
      await api.browseCurseforge(query.trim() ? `${CURSEFORGE_HUB_URL}/search?${params}` : CURSEFORGE_HUB_URL);
    } catch (error) {
      setError(String(error));
    }
  }

  async function runSearch(targetPage = 1,restore=false) {
    setSavedOnly(false);
    const key=JSON.stringify([query,category,sortBy,effectiveSource,curseforgeConfigured]);
    if(restore&&last?.key===key&&Date.now()-last.time<90000){
      setMods(last.mods);setPage(last.page);return;
    }
    const request = ++searchRequest.current;
    setMods([]);
    setError(null);
    setLoading(true);
    try {
      const results = await api.searchNexusMods(
        query,
        category,
        sortBy,
        targetPage,
        effectiveSource
      );
      if (request !== searchRequest.current) return;
      keep({key,mods:results,page:targetPage,time:Date.now()});
      setMods(results);
      setPage(targetPage);
    } catch (err) {
      if (request === searchRequest.current) {
        setPage(1);
        setError(String(err));
      }
    } finally {
      if (request === searchRequest.current) setLoading(false);
    }
  }

  useEffect(() => {
    api
      .listNexusCategories()
      .then(setCategories)
      .catch(() => {});
  }, []);

  useEffect(() => {
    void runSearch(1,entering.current&&!initialSearch);
    entering.current=false;
    return () => { searchRequest.current += 1; };
  }, [sortBy, category, sourceFilter, curseforgeConfigured, searchTrigger]);

  useEffect(() => {
    if (initialModCard) {
      setCachedCards((prev) => ({
        ...prev,
        [initialModCard.modId]: initialModCard,
      }));
      setDetailStack([initialModCard.modId]);
      onConsumeInitialMod?.();
    }
  }, [initialModCard]);

  function resolveModCredits(mod: LinkedModCard): { primary: string; coManagers: string[] } {
    const uploader = (mod.uploaderName || "").trim();
    const author = (mod.author || "").trim();
    const seen = new Set<string>();
    const coManagers: string[] = [];

    const addCo = (raw: string) => {
      const cleaned = raw.trim().replace(/^["'(-]+|["')-]+$/g, "").trim();
      if (cleaned.length < 2) return;
      const key = cleaned.toLowerCase();
      if (seen.has(key)) return;
      seen.add(key);
      coManagers.push(cleaned);
    };

    const parts = author
      ? author
          .split(/\s*(?:,|&|\+|\/|\band\b|\bwith\b|\bfeat\.?\b)\s*/i)
          .map((p) => p.trim())
          .filter(Boolean)
      : [];
    const hasMulti = (mod.coAuthors?.length ?? 0) > 0 || parts.length > 1;
    const primary = hasMulti
      ? uploader || parts[0] || author || "Unknown"
      : author || uploader || "Unknown";
    seen.add(primary.toLowerCase());

    if (mod.coAuthors?.length) {
      for (const c of mod.coAuthors) addCo(c);
    }
    if (parts.length > 1) {
      for (const p of parts) addCo(p);
    }
    return { primary, coManagers };
  }

  function hasKey(id:number){return id<0?curseforgeConfigured:nexusConfigured}
  function handleInspectFiles(card:NexusModCard,quick=false){setPicker({card,quick})}
  function fileButtons(mod:NexusModCard){
    const keyed=projects(mod).some(hasKey);
    const queued=isCardQueued(queueItems, mod);
    return <>
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          toggleModCardInQueue(mod, providerKeys);
        }}
        title={queued ? "In Download Queue (click to remove)" : "Add to batch Download Queue"}
        className={`h-7 px-2.5 rounded-md text-[11px] font-medium inline-flex items-center justify-center gap-1 whitespace-nowrap transition-colors border ${
          queued
            ? "border-emerald-400/45 bg-emerald-500/20 text-emerald-200 hover:bg-emerald-500/30"
            : "border-white/10 bg-zinc-800/90 hover:bg-emerald-500/15 hover:border-emerald-400/35 hover:text-emerald-200 text-zinc-200"
        }`}
      >
        {queued ? <Check size={12} /> : <ListPlus size={12} />}
        {queued ? "Queued" : "Queue"}
      </button>
      {keyed ? (
        <button
          type="button"
          disabled={downloading}
          onClick={() => handleInspectFiles(mod, true)}
          className="h-7 px-2.5 rounded-md bg-amber-500/15 hover:bg-amber-500/25 disabled:opacity-50 text-amber-200 text-[11px] font-medium inline-flex items-center justify-center gap-1 whitespace-nowrap transition-colors"
        >
          <Download size={12} />
          Download
        </button>
      ) : (
        <button
          type="button"
          aria-label={"Files for " + mod.name}
          title="Files and versions"
          onClick={() => handleInspectFiles(mod)}
          className="h-7 px-2.5 rounded-md bg-zinc-800 hover:bg-zinc-700 text-zinc-200 text-[11px] font-medium inline-flex items-center justify-center gap-1 whitespace-nowrap transition-colors"
        >
          <FileArchive size={12} />
          Files
        </button>
      )}
    </>;
  }

  const installedByNexusId = useMemo(() => {
    const map = new Map<number, ModRecord>();
    installedMods.forEach((m) => {
      if (m.nexusModId !== null) map.set(m.nexusModId, m);
    });
    return map;
  }, [installedMods]);

  const lastDownloadedByNexusId = useMemo(() => {
    const map = new Map<number, string>();
    nexusDownloads.forEach((d) => map.set(d.nexusModId, d.lastDownloadedAt));
    installedMods.forEach((m) => {
      if (m.nexusModId !== null && !map.has(m.nexusModId)) {
        map.set(m.nexusModId, m.installedAt);
      }
    });
    return map;
  }, [nexusDownloads, installedMods]);

  const rawDisplayedMods = savedOnly?saved.map(s=>mods.find(m=>m.modId===s.modId)??s):mods;
  const displayedMods: LinkedModCard[] = useMemo(
    () => applyCrossStoreLinks(rawDisplayedMods, crossStoreLinks),
    [rawDisplayedMods, crossStoreLinks]
  );
  const installedIdSet = useMemo(() => new Set(installedByNexusId.keys()), [installedByNexusId]);
  const {
    entries: filteredEntries,
    hiddenCount: hiddenByAuthorCount,
    filteredOutCount,
  } = useMemo(
    () => applyBrowserContentFilters(displayedMods, browserFilters, Date.now(), installedIdSet),
    [displayedMods, browserFilters, installedIdSet]
  );
  const activeFilterCount = countActiveBrowserFilters(browserFilters);
  const activeParamPills: Array<{ id: string; label: string; clear: () => void }> = [];
  if (browserFilters.onlyWithDonations) {
    activeParamPills.push({ id: "donations", label: "Has Donations / Ko-fi", clear: () => updateBrowserFilter({ onlyWithDonations: false }) });
  }
  if (browserFilters.onlySyncMentioned) {
    activeParamPills.push({ id: "sync", label: "Dragonwilds: Sync", clear: () => updateBrowserFilter({ onlySyncMentioned: false }) });
  }
  if (browserFilters.onlyModdingCommunity) {
    activeParamPills.push({ id: "community", label: "RSDW Modding Community", clear: () => updateBrowserFilter({ onlyModdingCommunity: false }) });
  }
  if (browserFilters.onlyDualStore) {
    activeParamPills.push({ id: "dual", label: "Nexus + CurseForge", clear: () => updateBrowserFilter({ onlyDualStore: false }) });
  }
  if (browserFilters.requiresRuneschema) {
    activeParamPills.push({ id: "rs", label: "Requires RuneSchema", clear: () => updateBrowserFilter({ requiresRuneschema: false }) });
  }
  if (browserFilters.requiresUe4ss) {
    activeParamPills.push({ id: "ue4ss", label: "Requires UE4SS", clear: () => updateBrowserFilter({ requiresUe4ss: false }) });
  }
  if (browserFilters.requiresSettingsMenu) {
    activeParamPills.push({ id: "sm", label: "Settings / Mod Menu", clear: () => updateBrowserFilter({ requiresSettingsMenu: false }) });
  }
  if (browserFilters.onlyStandalone) {
    activeParamPills.push({ id: "standalone", label: "Standalone / PAK-only", clear: () => updateBrowserFilter({ onlyStandalone: false }) });
  }
  if (browserFilters.onlyRecentlyUpdated) {
    activeParamPills.push({ id: "recent", label: "Updated <48h", clear: () => updateBrowserFilter({ onlyRecentlyUpdated: false }) });
  }
  if (browserFilters.installFilter === "installed") {
    activeParamPills.push({ id: "inst", label: "Installed only", clear: () => updateBrowserFilter({ installFilter: "all" }) });
  } else if (browserFilters.installFilter === "not_installed") {
    activeParamPills.push({ id: "notinst", label: "Not installed", clear: () => updateBrowserFilter({ installFilter: "all" }) });
  }

  const readyTrackedEndorsements = useMemo(() => {
    const now = Date.now();
    return Object.values(trackedEndorsements)
      .filter(
        (e) =>
          isReadyForEndorsementReminder(e, now, verifiedAuthor) &&
          !isVerifiedSelfAuthor(e.author, verifiedAuthor.username, {
            nexusModId: e.nexusModId > 0 ? e.nexusModId : undefined,
            identity: verifiedAuthor,
          })
      )
      .sort((a, b) => b.playtimeSeconds - a.playtimeSeconds || b.downloadedAt - a.downloadedAt);
  }, [trackedEndorsements, verifiedAuthor]);
  const pendingTrackedCount = useMemo(
    () =>
      Object.values(trackedEndorsements).filter(
        (e) =>
          e.status === "pending" &&
          !isSelfOwnedModForEndorsement(e, verifiedAuthor) &&
          !isVerifiedSelfAuthor(e.author, verifiedAuthor.username, {
            nexusModId: e.nexusModId > 0 ? e.nexusModId : undefined,
            identity: verifiedAuthor,
          })
      ).length,
    [trackedEndorsements, verifiedAuthor]
  );

  // Opportunistically hydrate tracked endorsements from already-loaded Mod Browser cards (zero extra API calls)
  useEffect(() => {
    if (!displayedMods.length) return;
    for (const m of displayedMods) {
      const tracked = trackedEndorsements[m.modId];
      if (tracked && needsMetadataHydration(tracked)) {
        hydrateEndorsementMetadata(m.modId, {
          modName: m.name,
          author: m.author || m.uploaderName || null,
          version: m.version,
          pictureUrl: m.pictureUrl,
        });
      }
    }
  }, [displayedMods, trackedEndorsements]);

  function isRequirementInstalled(req: NexusRequirement): { met: boolean; note?: string } {
    const lower = req.name.toLowerCase();
    // UE4SS (Nexus #935 Game Pass & #4 Steam) is automatically fulfilled by Dragonwilds: Sync
    if (req.modId === 4 || req.modId === 935 || lower.includes("ue4ss")) {
      return {
        met: true,
        note: "Provided automatically by Dragonwilds: Sync (UE4SS · NX #935 / #4)",
      };
    }
    // RuneSchema is managed natively by Dragonwilds: Sync (linked to Nexus & GitHub)
    if (lower.includes("runeschema") || lower.includes("rune schema")) {
      return {
        met: true,
        note: "Provided & updated by Dragonwilds: Sync Core Frameworks (RuneSchema · Nexus / GitHub linked)",
      };
    }
    const hasSettingsMenu = installedMods.some(
      (m) =>
        m.nexusModId === 939 ||
        m.folderName.toLowerCase() === "settingsmenu" ||
        m.name.toLowerCase().includes("settings menu")
    );
    const hasModMenu = installedMods.some(
      (m) =>
        m.nexusModId === 548 ||
        m.folderName.toLowerCase() === "modmenu" ||
        m.name.toLowerCase().includes("mod menu")
    );
    // One-way compatibility: Settings Menu fulfills Mod Menu, NOT vice-versa!
    if (req.modId === 548 || lower.includes("mod menu")) {
      if (hasModMenu) return { met: true, note: "Mod Menu installed" };
      if (hasSettingsMenu) {
        return {
          met: true,
          note: "Fulfilled by Settings Menu (satisfies Mod Menu requirements)",
        };
      }
      return { met: false };
    }
    if (req.modId === 939 || lower.includes("settings menu")) {
      return hasSettingsMenu
        ? { met: true, note: "Settings Menu installed" }
        : { met: false, note: "Requires Settings Menu (Mod Menu does not fulfill Settings Menu)" };
    }
    if (req.modId !== null) {
      if (installedByNexusId.has(req.modId)) return { met: true };
      if (lastDownloadedByNexusId.has(req.modId)) return { met: true };
    }
    const found = installedMods.some(
      (m) =>
        m.name.toLowerCase().includes(lower) ||
        m.folderName.toLowerCase().includes(lower) ||
        (lower.includes("runeschema") && m.lane === "runeschema_core")
    );
    return { met: found };
  }

  function openInAppModPage(targetModId: number) {
    setDetailStack((prev) => [...prev, targetModId]);
  }

  function donationBadgeStyle(provider: string): string {
    switch (provider) {
      case "kofi":
        return "bg-rose-500/15 hover:bg-rose-500/25 border-rose-400/35 text-rose-200";
      case "patreon":
        return "bg-orange-500/15 hover:bg-orange-500/25 border-orange-400/35 text-orange-200";
      case "buymeacoffee":
        return "bg-amber-500/15 hover:bg-amber-500/25 border-amber-400/35 text-amber-200";
      case "paypal":
        return "bg-sky-500/15 hover:bg-sky-500/25 border-sky-400/35 text-sky-200";
      case "github_sponsors":
        return "bg-pink-500/15 hover:bg-pink-500/25 border-pink-400/35 text-pink-200";
      default:
        return "bg-emerald-500/15 hover:bg-emerald-500/25 border-emerald-400/35 text-emerald-200";
    }
  }

  function renderSupportBadges(mod: LinkedModCard, compact = false) {
    const signals = resolveModSupportSignals(mod);
    if (
      !signals.syncCompatible &&
      !signals.moddingCommunity &&
      signals.donationLinks.length === 0 &&
      !signals.hasDonationMention
    ) {
      return null;
    }
    return (
      <div className="flex flex-wrap items-center gap-1.5">
        {signals.syncCompatible && (
          <button
            type="button"
            aria-pressed={browserFilters.onlySyncMentioned}
            onClick={(e) => {
              e.stopPropagation();
              setSavedOnly(false);
              updateBrowserFilter({
                onlySyncMentioned: !browserFilters.onlySyncMentioned,
              });
            }}
            title={
              browserFilters.onlySyncMentioned
                ? "Filtering by Dragonwilds: Sync mods — click to clear filter"
                : "Click to filter Mod Browser to all mods with Dragonwilds: Sync support"
            }
            className={`inline-flex items-center gap-1 rounded border font-semibold transition-colors cursor-pointer ${
              browserFilters.onlySyncMentioned
                ? "border-amber-300 bg-amber-400/30 text-amber-50 ring-1 ring-amber-300/60"
                : "border-amber-400/40 bg-amber-400/15 hover:bg-amber-400/25 hover:border-amber-300/60 text-amber-200"
            } ${compact ? "px-1.5 py-0.5 text-[10px]" : "px-2 py-0.5 text-[10px]"}`}
          >
            <Sparkles className="w-2.5 h-2.5" />
            Dragonwilds: Sync
          </button>
        )}
        {signals.moddingCommunity && (
          <button
            type="button"
            aria-pressed={browserFilters.onlyModdingCommunity}
            onClick={(e) => {
              e.stopPropagation();
              setSavedOnly(false);
              updateBrowserFilter({
                onlyModdingCommunity: !browserFilters.onlyModdingCommunity,
              });
            }}
            title={
              browserFilters.onlyModdingCommunity
                ? "Filtering by RSDW Community mods — click to clear filter"
                : "Click to filter Mod Browser to all RSDW Modding Community mods"
            }
            className={`inline-flex items-center gap-1 rounded border font-semibold transition-colors cursor-pointer ${
              browserFilters.onlyModdingCommunity
                ? "border-indigo-300 bg-indigo-500/30 text-indigo-50 ring-1 ring-indigo-300/60"
                : "border-indigo-400/40 bg-indigo-500/15 hover:bg-indigo-500/25 hover:border-indigo-300/60 text-indigo-200"
            } ${compact ? "px-1.5 py-0.5 text-[10px]" : "px-2 py-0.5 text-[10px]"}`}
          >
            <Users className="w-2.5 h-2.5" />
            RSDW Community
          </button>
        )}
        {signals.donationLinks.slice(0, 2).map((link) => (
          <button
            key={`${link.provider}:${link.url}`}
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              void openLink(link.url);
            }}
            title={`Support ${mod.author} on ${link.label} (${link.url})`}
            className={`inline-flex items-center gap-1 rounded border font-semibold transition-colors ${donationBadgeStyle(
              link.provider
            )} ${compact ? "px-1.5 py-0.5 text-[10px]" : "px-2 py-0.5 text-[10px]"}`}
          >
            {link.provider === "kofi" || link.provider === "buymeacoffee" ? (
              <Coffee className="w-2.5 h-2.5" />
            ) : (
              <Heart className="w-2.5 h-2.5" />
            )}
            {link.label}
            <ExternalLink className="w-2.5 h-2.5 opacity-75" />
          </button>
        ))}
        {signals.donationLinks.length === 0 && signals.hasDonationMention && (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              openInAppModPage(mod.modId);
            }}
            title="Author mentions donations / support — open details to view donation link"
            className={`inline-flex items-center gap-1 rounded border border-rose-400/35 bg-rose-500/15 hover:bg-rose-500/25 text-rose-200 font-semibold transition-colors ${
              compact ? "px-1.5 py-0.5 text-[10px]" : "px-2 py-0.5 text-[10px]"
            }`}
          >
            <Coffee className="w-2.5 h-2.5" />
            Donations
          </button>
        )}
      </div>
    );
  }

  function renderRequirements(reqs: NexusRequirement[]) {
    if (!reqs || reqs.length === 0) return null;
    return (
      <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
        <span className="text-[10px] text-zinc-500 inline-flex items-center gap-1">
          <Puzzle className="w-3 h-3" /> Requires:
        </span>
        {reqs.slice(0, 4).map((r, i) => {
          const check = isRequirementInstalled(r);
          const met = check.met;
          return (
            <button
              key={`${r.name}-${i}`}
              type="button"
              onClick={() => {
                if (r.modId !== null) {
                  openInAppModPage(r.modId);
                } else if (r.url) {
                  openLink(r.url);
                }
              }}
              disabled={r.modId === null && !r.url}
              title={
                check.note
                  ? `${r.name} — ${check.note}`
                  : r.notes
                    ? `${r.name} — ${r.notes}`
                    : met
                      ? `${r.name} (Already downloaded/installed)`
                      : `Click to view required mod: ${r.name}`
              }
              className={`px-1.5 py-0.5 rounded text-[10px] font-medium inline-flex items-center gap-1 border transition-colors ${
                met
                  ? "bg-emerald-500/15 text-emerald-300 border-emerald-500/40 hover:bg-emerald-500/25"
                  : "bg-amber-500/10 text-amber-300 border-amber-500/30 hover:bg-amber-500/20"
              }`}
            >
              {met && <CheckCircle2 className="w-2.5 h-2.5" />}
              {r.name}
            </button>
          );
        })}
      </div>
    );
  }

  if (detailStack.length > 0) {
    const activeModId = detailStack[detailStack.length - 1];
    const matchingCard =
      displayedMods.find((m) => m.modId === activeModId) ??
      cachedCards[activeModId] ??
      null;
    return (
      <NexusModDetailPage
        modId={activeModId}
        initialCard={matchingCard}
        backLabel={
          detailStack.length > 1
            ? "Back to Previous Mod"
            : "Back to Mod Browser"
        }
        installedMods={installedMods}
        nexusDownloads={nexusDownloads}
        onBack={() => setDetailStack((prev) => prev.slice(0, -1))}
        onOpenRequiredMod={(reqModId) => openInAppModPage(reqModId)}
        onFilterSupportBadge={(badge) => {
          setDetailStack([]);
          setSavedOnly(false);
          if (badge === "sync") {
            updateBrowserFilter({ onlySyncMentioned: true });
          } else {
            updateBrowserFilter({ onlyModdingCommunity: true });
          }
        }}
        onDownloadFile={onDownloadFile}
        downloading={downloading}
        onEndorseMod={onEndorseMod}
      />
    );
  }

  return (
    <div className="space-y-4 max-w-6xl mx-auto">
      {/* Clean Minimal Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-xl font-semibold text-zinc-100">Mod Browser</h1>

        <div className="flex flex-wrap items-center gap-2">
          {isAdvanced && (
            <button
              type="button"
              aria-pressed={selectMode}
              onClick={() => setSelectMode((v) => !v)}
              title="Select multiple mods across pages to batch-download & install"
              className={`inline-flex h-8 items-center gap-1.5 rounded-lg border px-2.5 text-xs font-medium transition-colors ${
                selectMode
                  ? "border-emerald-400/55 bg-emerald-500/20 text-emerald-100"
                  : "border-white/10 text-zinc-200 hover:bg-white/[.06]"
              }`}
            >
              <CheckSquare size={13} />
              {selectMode ? "Done Selecting" : "Select Multiple"}
            </button>
          )}
          {(isAdvanced || queueItems.length > 0 || queueRunning) && (
            <button
              type="button"
              onClick={onOpenDownloadQueue}
              className={`inline-flex h-8 items-center gap-1.5 rounded-lg border px-2.5 text-xs font-semibold transition-colors ${
                queueRunning
                  ? "border-amber-300/60 bg-amber-400/20 text-amber-100"
                  : activeQueueCount > 0
                    ? "border-emerald-400/45 bg-emerald-500/18 text-emerald-100 hover:bg-emerald-500/28"
                    : "border-white/10 text-zinc-200 hover:bg-white/[.06]"
              }`}
              title="Open Download Queue"
            >
              {queueRunning ? (
                <Loader2 size={13} className="animate-spin text-amber-300" />
              ) : (
                <ListChecks size={13} />
              )}
              Queue
              {queueItems.length > 0 && (
                <span className="inline-flex min-w-[1.25rem] justify-center px-1.5 py-0.2 rounded-full text-[10px] font-bold bg-black/35">
                  {activeQueueCount || queueItems.length}
                </span>
              )}
            </button>
          )}
          {(isAdvanced || savedOnly || saved.length > 0) && (
            <button type="button" aria-pressed={savedOnly} onClick={()=>setSavedOnly(!savedOnly)}
              className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-white/10 px-2.5 text-xs aria-pressed:text-amber-200 aria-pressed:bg-amber-200/10">
              <Bookmark size={13}/>Saved · {saved.length}</button>
          )}
          <button type="button" onClick={() => { void onBrowseArchive().catch(err => setError(String(err))); }}
            disabled={downloading}
            className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-amber-400/40 px-2.5 text-xs font-medium text-amber-200 hover:bg-amber-400/10">
            <Upload size={14} aria-hidden="true" /> Install archive
          </button>
          <div role="group" aria-label="Mod source" className="inline-flex h-8 items-center rounded-lg bg-white/[0.04] border border-white/[0.07] p-0.5">
            {(
              [
                ["all", "All", null],
                ["nexus", "Nexus", "/helpy/icons/nexus.png"],
                ["curseforge", "CurseForge", "/helpy/icons/curseforge.png"],
              ] as ["all" | "nexus" | "curseforge", string, string | null][]
            ).filter(([id]) => id !== "all" || curseforgeConfigured).map(([id, label, icon]) => (
              <button
                key={id}
                type="button"
                aria-pressed={effectiveSource === id}
                title={id === "curseforge" && !curseforgeConfigured ? "Open CurseForge in Sync’s browser" : undefined}
                onClick={() => {
                  if (id === "curseforge" && !curseforgeConfigured) {
                    void browseCatalog();
                    return;
                  }
                  if (effectiveSource !== id) {
                    searchRequest.current += 1;
                    setMods([]);
                    setError(null);
                    setCategory("all");
                    setSourceFilter(id);
                  }
                }}
                className={`h-full px-2.5 rounded-md text-[11px] font-medium transition-colors inline-flex items-center gap-1.5 ${
                  effectiveSource === id
                    ? "bg-white/[0.11] text-zinc-100"
                    : "text-zinc-400 hover:text-zinc-200"
                }`}
              >
                {icon && (
                  <img
                    src={icon}
                    alt=""
                    className="w-3.5 h-3.5 object-contain"
                  />
                )}
                {label}
                {id === "curseforge" && !curseforgeConfigured && <Globe size={12} aria-hidden="true" />}
              </button>
            ))}
          </div>

          {isAdvanced && (
            <button type="button" onClick={onWWW} title="Browse mod websites in tabs" aria-label="Browse mod websites in tabs"
              className="relative inline-flex h-8 w-8 items-center justify-center rounded-lg border border-white/10 bg-white/[0.04] text-zinc-300 hover:border-amber-400/40 hover:text-amber-200 transition-colors">
              <Globe size={15}/>
              {tabCount > 0 && <span className="absolute -top-1 -right-1 min-w-[14px] h-[14px] px-1 rounded-full bg-amber-300 text-[9px] font-bold leading-[14px] text-zinc-950">{tabCount}</span>}
            </button>
          )}

          {/* View Mode Toggle */}
          <div className="inline-flex h-8 items-center rounded-lg bg-white/[0.04] border border-white/[0.07] p-0.5">
            <button
              type="button"
              onClick={() => switchViewMode("placard")}
              aria-label="Grid view"
              aria-pressed={viewMode === "placard"}
              title="Grid view"
              className={`h-full px-1.5 rounded-md inline-flex items-center justify-center transition-colors ${
                viewMode === "placard"
                  ? "bg-white/[0.11] text-amber-300"
                  : "text-zinc-400 hover:text-zinc-200"
              }`}
            >
              <LayoutGrid className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={() => switchViewMode("horizontal")}
              aria-label="List view"
              aria-pressed={viewMode === "horizontal"}
              title="List view"
              className={`h-full px-1.5 rounded-md inline-flex items-center justify-center transition-colors ${
                viewMode === "horizontal"
                  ? "bg-white/[0.11] text-amber-300"
                  : "text-zinc-400 hover:text-zinc-200"
              }`}
            >
              <Rows3 className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      </div>

      {/* Download Progress Bar (inline summary for Mod Browser) */}
      {downloadProgress && downloadProgress.status !== "completed" && (
        <div className="rounded-xl border border-amber-500/40 bg-amber-500/10 p-3.5 space-y-1.5">
          <div className="flex items-center justify-between gap-3 text-xs text-amber-200 tabular-nums">
            <span className="font-medium truncate">
              {downloadProgress.status === "extracting"
                ? "Extracting"
                : downloadProgress.status === "installing"
                ? "Installing"
                : "Downloading"}{" "}
              {downloadProgress.fileName}…
            </span>
            <span className="shrink-0 font-mono">
              {formatBytes(downloadProgress.downloadedBytes)}
              {downloadProgress.totalBytes
                ? ` / ${formatBytes(downloadProgress.totalBytes)} (${Math.round(
                    Math.min(
                      100,
                      (downloadProgress.downloadedBytes /
                        downloadProgress.totalBytes) *
                        100
                    )
                  )}%)`
                : ""}
            </span>
          </div>
          <div className="w-full h-1.5 rounded-full bg-zinc-800 overflow-hidden">
            <div
              className="h-full bg-amber-400 transition-[width] duration-150"
              style={{
                width: downloadProgress.totalBytes
                  ? `${Math.max(
                      2,
                      Math.min(
                        100,
                        (downloadProgress.downloadedBytes /
                          downloadProgress.totalBytes) *
                          100
                      )
                    )}%`
                  : "45%",
              }}
            />
          </div>
        </div>
      )}

      {/* Endorsement Tracker Banner */}
      {(readyTrackedEndorsements.length > 0 || pendingTrackedCount > 0) && (
        <div className="rounded-xl border border-amber-500/30 bg-zinc-900/75 p-4 space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="text-xs font-semibold text-amber-300 flex items-center gap-1.5">
              <Heart className="w-4 h-4 fill-amber-400/25" />
              {readyTrackedEndorsements.length > 0
                ? `${readyTrackedEndorsements.length} mod${readyTrackedEndorsements.length === 1 ? "" : "s"} ready to endorse`
                : `Endorsement Tracker (${pendingTrackedCount} awaiting 15m window)`}
            </div>
            <div className="flex items-center gap-1.5">
              {readyTrackedEndorsements.length > 0 && (
                <button
                  type="button"
                  onClick={() => snoozeAllPendingEndorsements(DEFAULT_SNOOZE_MS)}
                  className="inline-flex h-7 items-center gap-1 rounded-lg border border-white/10 bg-white/[.04] hover:bg-white/[.09] px-2.5 text-[11px] text-zinc-300"
                >
                  <Clock className="w-3 h-3" /> Remind me later
                </button>
              )}
              <button
                type="button"
                onClick={() => window.dispatchEvent(new Event("sync-open-endorsements"))}
                className="inline-flex h-7 items-center gap-1.5 rounded-lg border border-amber-400/40 bg-amber-400/15 hover:bg-amber-400/25 px-2.5 text-[11px] font-semibold text-amber-100"
              >
                <Heart className="w-3 h-3" /> Open Endorsement Tracker
              </button>
            </div>
          </div>
          {readyTrackedEndorsements.length > 0 && (
            <>
              <p className="text-[11px] text-zinc-400">
                {formatModUsageStats(readyTrackedEndorsements[0]).story}
              </p>
              <div className="flex flex-wrap gap-2">
                {readyTrackedEndorsements.slice(0, 6).map((entry) => (
                  <div
                    key={entry.nexusModId}
                    className="flex items-center gap-2 px-2.5 py-1.5 rounded-lg bg-zinc-950 border border-zinc-800 text-xs"
                  >
                    {entry.pictureUrl && (
                      <img
                        src={entry.pictureUrl}
                        alt=""
                        className="w-6 h-5 rounded object-cover border border-white/10 shrink-0"
                      />
                    )}
                    <span className="text-zinc-200 font-medium max-w-[180px] truncate" title={entry.modName}>
                      {entry.modName}
                    </span>
                    {entry.provider === "curseforge" || entry.nexusModId < 0 ? (
                      <button
                        type="button"
                        onClick={() => void api.browseCurseforge(entry.pageUrl)}
                        className="text-orange-300 hover:text-orange-200 font-semibold"
                      >
                        Support
                      </button>
                    ) : nexusConfigured ? (
                      <button
                        type="button"
                        onClick={() => {
                          if (entry.localModId) {
                            void onEndorseMod(entry.localModId);
                          } else {
                            void api
                              .endorseNexusModDirect(entry.nexusModId, entry.version || undefined)
                              .then(() => markEndorsementStatus(entry.nexusModId, "endorsed", "api"))
                              .catch((err) => setError(String(err)));
                          }
                        }}
                        className="text-amber-300 hover:text-amber-200 font-semibold"
                      >
                        Endorse
                      </button>
                    ) : (
                      <>
                        <button
                          type="button"
                          onClick={() => void openLink(entry.pageUrl)}
                          className="text-amber-300 hover:text-amber-200 font-semibold"
                        >
                          Open
                        </button>
                        <button
                          type="button"
                          onClick={() => markEndorsementStatus(entry.nexusModId, "endorsed", "manual")}
                          className="text-emerald-300 hover:text-emerald-200 text-[11px]"
                          title="Confirm you endorsed this mod on Nexus"
                        >
                          Done
                        </button>
                      </>
                    )}
                    <button
                      type="button"
                      aria-label={"Skip endorsement reminder for " + entry.modName}
                      onClick={() => {
                        markEndorsementStatus(entry.nexusModId, "skipped", null);
                        if (entry.localModId) void onDismissEndorse(entry.localModId);
                      }}
                      className="text-zinc-500 hover:text-zinc-300"
                      title="Skip"
                    >
                      <X className="w-3 h-3" />
                    </button>
                  </div>
                ))}
              </div>
            </>
          )}
        </div>
      )}

      {/* Single Crisp Search & Filter Row (no clutter, no tag wall!) */}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void runSearch(1);
        }}
        className="flex flex-wrap sm:flex-nowrap items-center gap-2"
      >
        <div className="relative flex-1 min-w-[200px]">
          <Search className="w-4 h-4 text-zinc-500 absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            data-pad-start value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search RuneScape: Dragonwilds mods..."
            className="w-full h-9 bg-white/[0.04] border border-white/[0.08] rounded-lg pl-9 pr-3 text-sm text-zinc-100 focus:outline-none focus:border-amber-500/60"
          />
        </div>
        <div className="relative">
          <Tag className="w-3.5 h-3.5 text-zinc-500 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
          <select
            aria-label="Mod search category"
            value={category}
            onChange={(e) => setCategory(e.target.value)}
            className="h-9 bg-white/[0.04] border border-white/[0.08] rounded-lg pl-8 pr-3 text-xs text-zinc-200 max-w-[170px]"
          >
            <option value="all">All Categories</option>
            {effectiveSource==="curseforge" ? cfCategories.map(c=><option key={c} value={c}>{c}</option>) : categories.map((c) => (
              <option key={c.id} value={c.name}>
                {c.name}
              </option>
            ))}
          </select>
        </div>
        <select
          aria-label="Sort search results"
          value={sortBy}
          onChange={(e) => setSortBy(e.target.value)}
          className="h-9 bg-white/[0.04] border border-white/[0.08] rounded-lg px-3 text-xs text-zinc-200"
        >
          <option value="all">All</option>
          <option value="endorsements">Most Popular</option>
          <option value="updated">Recently Updated</option>
          <option value="latest">Newest</option>
          <option value="downloads">Most Downloaded</option>
        </select>
        <button
          type="button"
          aria-expanded={filtersOpen}
          onClick={() => setFiltersOpen((v) => !v)}
          title="Content Filters: hide mod authors or consolidate multi-release authors"
          className={`h-9 px-3 rounded-lg border text-xs font-medium inline-flex items-center gap-1.5 whitespace-nowrap transition-colors ${
            filtersOpen || activeFilterCount > 0
              ? "border-amber-400/45 bg-amber-400/15 text-amber-100"
              : "border-white/[0.08] bg-white/[0.04] text-zinc-200 hover:bg-white/[0.08]"
          }`}
        >
          <SlidersHorizontal className="w-3.5 h-3.5" />
          Filters
          {activeFilterCount > 0 && (
            <span className="rounded-full bg-amber-400/25 px-1.5 py-0.2 text-[10px] font-bold">
              {activeFilterCount}
            </span>
          )}
        </button>
        <button
          type="submit"
          disabled={loading}
          className="h-9 px-4 rounded-lg bg-amber-500 hover:bg-amber-400 text-zinc-950 font-semibold text-xs inline-flex items-center justify-center gap-1.5 whitespace-nowrap transition-colors"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? "animate-spin" : ""}`} />
          Search
        </button>
      </form>

      {/* Active Filter Chips Strip when Filters Panel is collapsed */}
      {!filtersOpen && activeParamPills.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
          <span className="text-zinc-500">Active filters:</span>
          {activeParamPills.map((pill) => (
            <span
              key={pill.id}
              className="inline-flex items-center gap-1 rounded-full border border-amber-400/35 bg-amber-400/12 px-2.5 py-0.5 text-amber-100 font-medium"
            >
              {pill.label}
              <button
                type="button"
                aria-label={`Remove ${pill.label} filter`}
                onClick={pill.clear}
                className="text-amber-300/80 hover:text-white"
              >
                <X className="w-3 h-3" />
              </button>
            </span>
          ))}
          <button
            type="button"
            onClick={() => resetBrowserFilters()}
            className="text-zinc-400 hover:text-amber-200 underline ml-1"
          >
            Clear filters
          </button>
        </div>
      )}

      {/* Rich Content Filters Panel */}
      {filtersOpen && (
        <div className="rounded-xl border border-white/10 bg-zinc-900/80 p-4 space-y-3.5 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <span className="font-semibold text-zinc-100">Mod Content Filters</span>
              <span className="text-[11px] text-zinc-400">
                Showing {displayedMods.length - hiddenByAuthorCount - filteredOutCount} of {displayedMods.length} mods on this page
              </span>
            </div>
            {activeParamPills.length > 0 && (
              <button
                type="button"
                onClick={() => resetBrowserFilters()}
                className="text-[11px] text-amber-300 hover:text-amber-200 underline"
              >
                Reset parameter filters ({activeParamPills.length})
              </button>
            )}
          </div>

          {/* Row 1: Community, Support & Store Signals */}
          <div className="space-y-1.5">
            <div className="text-[10px] font-semibold uppercase tracking-wider text-zinc-500">
              Community, Support &amp; Store
            </div>
            <div className="flex flex-wrap gap-1.5">
              {(
                [
                  {
                    active: browserFilters.onlyWithDonations,
                    label: "Donations / Ko-fi",
                    icon: Coffee,
                    activeCls: "border-rose-400/45 bg-rose-500/20 text-rose-100",
                    toggle: () => updateBrowserFilter({ onlyWithDonations: !browserFilters.onlyWithDonations }),
                  },
                  {
                    active: browserFilters.onlySyncMentioned,
                    label: "Dragonwilds: Sync",
                    icon: Sparkles,
                    activeCls: "border-amber-400/45 bg-amber-400/20 text-amber-100",
                    toggle: () => updateBrowserFilter({ onlySyncMentioned: !browserFilters.onlySyncMentioned }),
                  },
                  {
                    active: browserFilters.onlyModdingCommunity,
                    label: "RSDW Modding Community",
                    icon: Users,
                    activeCls: "border-indigo-400/45 bg-indigo-500/20 text-indigo-100",
                    toggle: () => updateBrowserFilter({ onlyModdingCommunity: !browserFilters.onlyModdingCommunity }),
                  },
                  {
                    active: browserFilters.onlyDualStore,
                    label: "Nexus + CurseForge",
                    icon: Globe,
                    activeCls: "border-sky-400/45 bg-sky-500/20 text-sky-100",
                    toggle: () => updateBrowserFilter({ onlyDualStore: !browserFilters.onlyDualStore }),
                  },
                ] as const
              ).map(({ active, label, icon: Icon, activeCls, toggle }) => (
                <button
                  key={label}
                  type="button"
                  onClick={toggle}
                  className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-[11px] font-medium transition-colors ${
                    active
                      ? activeCls
                      : "border-white/10 bg-black/30 text-zinc-300 hover:border-white/20 hover:text-white"
                  }`}
                >
                  <Icon className="w-3 h-3" />
                  {label}
                </button>
              ))}
            </div>
          </div>

          {/* Row 2: Framework / Loader Requirements */}
          <div className="space-y-1.5">
            <div className="text-[10px] font-semibold uppercase tracking-wider text-zinc-500">
              Frameworks &amp; Requirements
            </div>
            <div className="flex flex-wrap gap-1.5">
              {(
                [
                  {
                    active: browserFilters.requiresRuneschema,
                    label: "Requires RuneSchema",
                    toggle: () => updateBrowserFilter({ requiresRuneschema: !browserFilters.requiresRuneschema }),
                  },
                  {
                    active: browserFilters.requiresUe4ss,
                    label: "Requires UE4SS",
                    toggle: () => updateBrowserFilter({ requiresUe4ss: !browserFilters.requiresUe4ss }),
                  },
                  {
                    active: browserFilters.requiresSettingsMenu,
                    label: "Settings / Mod Menu",
                    toggle: () => updateBrowserFilter({ requiresSettingsMenu: !browserFilters.requiresSettingsMenu }),
                  },
                  {
                    active: browserFilters.onlyStandalone,
                    label: "Standalone / No Framework",
                    toggle: () => updateBrowserFilter({ onlyStandalone: !browserFilters.onlyStandalone }),
                  },
                ] as const
              ).map(({ active, label, toggle }) => (
                <button
                  key={label}
                  type="button"
                  onClick={toggle}
                  className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-[11px] font-medium transition-colors ${
                    active
                      ? "border-emerald-400/45 bg-emerald-500/20 text-emerald-100"
                      : "border-white/10 bg-black/30 text-zinc-300 hover:border-white/20 hover:text-white"
                  }`}
                >
                  <Puzzle className="w-3 h-3" />
                  {label}
                </button>
              ))}
            </div>
          </div>

          {/* Row 3: Freshness & Install Status */}
          <div className="flex flex-wrap items-center gap-3 pt-1">
            <button
              type="button"
              onClick={() => updateBrowserFilter({ onlyRecentlyUpdated: !browserFilters.onlyRecentlyUpdated })}
              className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-[11px] font-medium transition-colors ${
                browserFilters.onlyRecentlyUpdated
                  ? "border-amber-400/45 bg-amber-400/20 text-amber-100"
                  : "border-white/10 bg-black/30 text-zinc-300 hover:border-white/20 hover:text-white"
              }`}
            >
              <Clock className="w-3 h-3" />
              Updated / New (&lt;48h)
            </button>

            <div className="inline-flex items-center rounded-lg border border-white/10 bg-black/35 p-0.5 text-[11px]">
              {(
                [
                  { id: "all" as const, label: "All Mods" },
                  { id: "installed" as const, label: "Installed" },
                  { id: "not_installed" as const, label: "Not Installed" },
                ]
              ).map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => updateBrowserFilter({ installFilter: opt.id })}
                  className={`rounded-md px-2.5 py-1 font-medium transition-colors ${
                    browserFilters.installFilter === opt.id
                      ? "bg-amber-400/20 text-amber-100"
                      : "text-zinc-400 hover:text-zinc-200"
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 pt-2.5 border-t border-white/[.07]">
            <label className="inline-flex items-center gap-2.5 cursor-pointer text-zinc-200">
              <input
                type="checkbox"
                checked={browserFilters.consolidateByAuthor}
                onChange={(e) => setConsolidateByAuthor(e.target.checked)}
                className="size-4 accent-amber-400"
              />
              <span>
                <strong className="font-semibold text-zinc-100">Consolidate releases &amp; updates by author</strong>
                <span className="block text-[11px] text-zinc-400">
                  When an author publishes or updates multiple mods at once, group them under one clickable author profile card.
                </span>
              </span>
            </label>
            {hiddenByAuthorCount > 0 && (
              <span className="rounded-md bg-white/[.06] px-2 py-1 text-[11px] text-zinc-300">
                {hiddenByAuthorCount} mod{hiddenByAuthorCount === 1 ? "" : "s"} hidden by author filter
              </span>
            )}
          </div>

          <div className="pt-2 border-t border-white/[.07] space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-medium text-zinc-200 flex items-center gap-1.5">
                <EyeOff className="w-3.5 h-3.5 text-zinc-400" />
                Hidden Mod Authors ({browserFilters.hiddenAuthors.length})
              </span>
              {browserFilters.hiddenAuthors.length > 0 && (
                <button
                  type="button"
                  onClick={() => clearHiddenBrowserAuthors()}
                  className="text-[11px] text-zinc-400 hover:text-amber-200 underline"
                >
                  Show all authors
                </button>
              )}
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <input
                type="text"
                value={hideAuthorDraft}
                onChange={(e) => setHideAuthorDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && hideAuthorDraft.trim()) {
                    e.preventDefault();
                    hideBrowserAuthor(hideAuthorDraft.trim());
                    setHideAuthorDraft("");
                  }
                }}
                placeholder="Type an author name to hide (or right-click any mod card)…"
                className="flex-1 min-w-[200px] h-8 rounded-lg border border-white/10 bg-black/30 px-2.5 text-xs text-zinc-100"
              />
              <button
                type="button"
                disabled={!hideAuthorDraft.trim()}
                onClick={() => {
                  if (!hideAuthorDraft.trim()) return;
                  hideBrowserAuthor(hideAuthorDraft.trim());
                  setHideAuthorDraft("");
                }}
                className="h-8 px-3 rounded-lg border border-white/10 bg-white/[.06] hover:bg-white/[.12] text-zinc-200 disabled:opacity-40"
              >
                Hide Author
              </button>
            </div>
            {browserFilters.hiddenAuthors.length > 0 && (
              <div className="flex flex-wrap gap-1.5 pt-1">
                {browserFilters.hiddenAuthors.map((author) => (
                  <span
                    key={author}
                    className="inline-flex items-center gap-1.5 rounded-full border border-white/10 bg-white/[.05] px-2.5 py-0.5 text-[11px] text-zinc-200"
                  >
                    {author}
                    <button
                      type="button"
                      aria-label={`Unhide ${author}`}
                      onClick={() => unhideBrowserAuthor(author)}
                      className="text-zinc-400 hover:text-rose-300"
                    >
                      <X size={11} />
                    </button>
                  </span>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {error && (
        <div role="alert" className="rounded-xl border border-rose-500/30 bg-rose-500/10 p-3.5 text-sm text-rose-200">
          {error}
        </div>
      )}
      {error && effectiveSource !== "curseforge" && (
        <div className="flex flex-wrap items-center gap-3 text-xs text-zinc-300">
          <button type="button" className="inline-flex items-center gap-1.5 rounded-lg border border-amber-400/30 bg-amber-400/10 px-3 py-2 font-medium text-amber-100 hover:bg-amber-400/20"
            onClick={() => openLink(NEXUS_MODS + (query.trim() ? "?" + new URLSearchParams({keyword:query.trim()}) : ""))}>
            <ProviderBadge provider="nexus" /> Browse in Sync
          </button>
          <p>Use Mod Manager Download or download an archive to review it here.</p>
        </div>
      )}
      {effectiveSource==="curseforge"&&<div className="flex items-center gap-3 text-xs text-zinc-400">
        <p className="flex-1">{error ? "Could not reach CurseForge. You can still browse in Sync." : "Live CurseForge catalog"}</p>
        {error&&<button type="button" className="underline" onClick={()=>void runSearch(1)}>Retry</button>}
        <button type="button" className="inline-flex items-center gap-1.5 hover:text-zinc-100" onClick={browseCatalog}><Globe size={13}/>Open website</button>
      </div>}

      {loading ? (
        <p role="status" className="rounded-lg border border-white/10 p-4 text-sm text-zinc-300">Searching for mods…</p>
      ) : !error && displayedMods.length === 0 && (
        <p role="status" className="rounded-lg border border-white/10 p-4 text-sm text-zinc-300">
          {savedOnly?"Bookmark a mod to save it here.":"No matching mods. Try a different search or provider."}
        </p>
      )}

      {/* Multi-Select / Active Download Queue Batch Bar */}
      {(selectMode || activeQueueCount > 0) && (
        <div className="rounded-xl border border-emerald-400/35 bg-emerald-500/[.08] px-4 py-2.5 flex flex-wrap items-center justify-between gap-2.5 text-xs">
          <div className="flex items-center gap-2.5 min-w-0">
            <ListChecks size={15} className="text-emerald-300 shrink-0" />
            <span className="text-emerald-100 font-medium">
              {activeQueueCount > 0 ? (
                <>
                  <strong>{activeQueueCount}</strong> mod{activeQueueCount === 1 ? "" : "s"} in Download Queue
                </>
              ) : (
                "Click any mod card below to add it to your Download Queue"
              )}
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            {displayedMods.length > 0 && (
              <button
                type="button"
                onClick={() => {
                  for (const m of displayedMods) {
                    if (!installedByNexusId.has(m.modId)) {
                      enqueueModCard(m, providerKeys);
                    }
                  }
                }}
                className="inline-flex h-7 items-center gap-1 rounded-lg border border-white/15 bg-white/[.05] hover:bg-white/[.1] px-2.5 text-[11px] text-zinc-200"
              >
                <CheckSquare size={11.5} /> Queue Page
              </button>
            )}
            {activeQueueCount > 0 && !queueRunning && (
              <button
                type="button"
                onClick={() => clearAllQueueItems()}
                className="h-7 rounded-lg border border-white/10 bg-white/[.04] hover:bg-rose-500/15 hover:text-rose-200 px-2 text-[11px] text-zinc-300"
              >
                Clear
              </button>
            )}
            <button
              type="button"
              onClick={onOpenDownloadQueue}
              className="inline-flex h-7 items-center gap-1 rounded-lg border border-white/15 bg-white/[.07] hover:bg-white/[.12] px-2.5 text-[11px] font-medium text-zinc-100"
            >
              View Queue
            </button>
            {activeQueueCount > 0 && !queueRunning && (
              <button
                type="button"
                onClick={() => {
                  setSelectMode(false);
                  onOpenDownloadQueue();
                  onStartDownloadQueue();
                }}
                className="inline-flex h-7 items-center gap-1 rounded-lg bg-amber-400 hover:bg-amber-300 text-zinc-950 font-semibold px-3 text-[11px]"
              >
                <Play size={11} /> Download &amp; Install All ({activeQueueCount})
              </button>
            )}
          </div>
        </div>
      )}

      {/* Results: Placard Grid OR Horizontal Rows */}
      {viewMode === "placard" ? (
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
          {filteredEntries.map((entry) => {
            if (entry.kind === "author_bundle") {
              const bundle = entry;
              return (
                <div
                  key={bundle.id}
                  role="button"
                  tabIndex={0}
                  onClick={() => setOpenAuthorBundle(bundle)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      setOpenAuthorBundle(bundle);
                    }
                  }}
                  className="group relative rounded-xl border border-amber-400/35 bg-gradient-to-br from-zinc-900/90 via-zinc-950/90 to-amber-500/[.06] hover:border-amber-300/65 p-4 flex flex-col gap-3 cursor-pointer transition-all shadow-sm"
                >
                  <div className="flex items-center gap-3">
                    {bundle.avatarUrl ? (
                      <img
                        src={bundle.avatarUrl}
                        alt={bundle.author}
                        className="w-14 h-14 rounded-full object-cover border-2 border-amber-400/45 shadow shrink-0"
                      />
                    ) : (
                      <div className="w-14 h-14 rounded-full bg-amber-400/15 border-2 border-amber-400/40 flex items-center justify-center text-lg font-bold text-amber-200 shrink-0">
                        {bundle.author.slice(0, 2).toUpperCase()}
                      </div>
                    )}
                    <div className="min-w-0 flex-1">
                      <div className="text-[10px] uppercase tracking-wider font-semibold text-amber-300 flex items-center gap-1">
                        <Layers className="w-3 h-3" /> Author Release Bundle
                      </div>
                      <h3 className="text-base font-bold text-zinc-50 truncate group-hover:text-amber-200 transition-colors">
                        {bundle.author}
                      </h3>
                      {bundle.aliases.length > 0 && (
                        <div className="text-[10.5px] text-zinc-400 truncate" title={`Also credited as: ${bundle.aliases.join(", ")}`}>
                          aka {bundle.aliases.slice(0, 2).join(", ")}
                          {bundle.aliases.length > 2 ? ` +${bundle.aliases.length - 2}` : ""}
                        </div>
                      )}
                      <div className="flex flex-wrap items-center gap-1.5 mt-1 text-[10.5px]">
                        <span className="rounded-md bg-white/[.08] px-1.5 py-0.5 font-semibold text-zinc-200">
                          {bundle.mods.length} mods
                        </span>
                        {bundle.updatedCount > 0 && (
                          <span className="rounded-md bg-amber-500/20 text-amber-200 border border-amber-400/30 px-1.5 py-0.5 font-semibold">
                            {bundle.updatedCount} updated
                          </span>
                        )}
                        {bundle.newCount > 0 && (
                          <span className="rounded-md bg-emerald-500/20 text-emerald-200 border border-emerald-400/30 px-1.5 py-0.5 font-semibold">
                            {bundle.newCount} new
                          </span>
                        )}
                      </div>
                    </div>
                  </div>
                  <div className="space-y-1 flex-1 border-t border-white/[.07] pt-2.5">
                    {bundle.mods.slice(0, 4).map((m) => (
                      <div key={m.modId} className="flex items-center justify-between gap-2 text-xs">
                        <span className="text-zinc-200 truncate">{m.name}</span>
                        <span className="text-[10.5px] font-mono text-zinc-500 shrink-0">v{m.version}</span>
                      </div>
                    ))}
                    {bundle.mods.length > 4 && (
                      <div className="text-[11px] text-amber-300/90 font-medium pt-0.5">
                        +{bundle.mods.length - 4} more mod{bundle.mods.length - 4 === 1 ? "" : "s"} — click to view all
                      </div>
                    )}
                  </div>
                  <div className="flex items-center justify-between gap-2 pt-2 border-t border-white/[.07] text-[11px]">
                    <span className="text-zinc-400">
                      {bundle.latestUpdatedAt ? `Latest: ${formatShortDate(bundle.latestUpdatedAt)}` : "Click to inspect releases"}
                    </span>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        hideBrowserAuthor(bundle.author);
                      }}
                      title={`Hide mods by ${bundle.author}`}
                      className="inline-flex items-center gap-1 rounded-md border border-white/10 bg-white/[.04] hover:bg-rose-500/15 hover:text-rose-200 px-2 py-1 text-[10.5px] text-zinc-400"
                    >
                      <EyeOff className="w-3 h-3" /> Hide author
                    </button>
                  </div>
                </div>
              );
            }
            const mod = entry.mod;
            const installed = installedByNexusId.get(mod.modId);
            const isBuiltinUe4ss = mod.modId === 935 || mod.modId === 4;
            const lastDl = lastDownloadedByNexusId.get(mod.modId);
            const recentNew = isWithin48Hours(mod.createdAt);
            const recentUpdate = isWithin48Hours(mod.updatedAt);
            const queued = isCardQueued(queueItems, mod);
            return (
              <div
                key={mod.modId}
                {...modMenu(mod)}
                className={`group relative rounded-xl border bg-zinc-950/75 overflow-hidden flex flex-col transition-colors ${
                  queued
                    ? "border-emerald-400/55 ring-1 ring-emerald-400/25"
                    : "border-zinc-800 hover:border-amber-300/35"
                }`}
              >
                <div
                  role="button"
                  tabIndex={0}
                  aria-label={selectMode ? `Toggle ${mod.name} in queue` : "Open " + mod.name + " details"}
                  onClick={() => {
                    if (selectMode) toggleModCardInQueue(mod, providerKeys);
                    else openInAppModPage(mod.modId);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      if (selectMode) toggleModCardInQueue(mod, providerKeys);
                      else openInAppModPage(mod.modId);
                    }
                  }}
                  className="relative z-10 h-36 w-full bg-zinc-950 cursor-pointer"
                >
                  {(selectMode || queued) && (
                    <button
                      type="button"
                      aria-label={queued ? `Remove ${mod.name} from queue` : `Add ${mod.name} to queue`}
                      onClick={(e) => {
                        e.stopPropagation();
                        toggleModCardInQueue(mod, providerKeys);
                      }}
                      className={`absolute bottom-2 right-2 z-20 inline-flex h-6 items-center gap-1 rounded-md px-2 text-[10.5px] font-semibold border shadow transition-colors ${
                        queued
                          ? "bg-emerald-400 border-emerald-300 text-zinc-950"
                          : "bg-zinc-950/85 border-white/25 text-zinc-100 hover:border-emerald-400"
                      }`}
                    >
                      {queued ? <Check size={11} /> : <ListPlus size={11} />}
                      {queued ? "In Queue" : "Select"}
                    </button>
                  )}
                  {mod.pictureUrl ? (
                    <img
                      src={mod.pictureUrl} loading="lazy" decoding="async"
                      alt={mod.name}
                      className="h-full w-full object-cover"
                    />
                  ) : (
                    <div className="h-full w-full flex items-center justify-center text-zinc-700 text-xs">
                      No preview image
                    </div>
                  )}
                  <div className="absolute top-2 left-2 flex items-center gap-1 flex-wrap">
                    {(mod.sources ?? ["nexus"]).includes("nexus") && (
                      <ProviderBadge provider="nexus" />
                    )}
                    {(mod.sources ?? []).includes("curseforge") && (
                      <ProviderBadge provider="curseforge" />
                    )}
                    {((mod.sources ?? []).includes("github") || Boolean(mod.githubRepo)) && (
                      mod.githubUrl ? (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            void openLink(mod.githubUrl!);
                          }}
                          title={`Open GitHub repository (${mod.githubRepo || mod.githubUrl})`}
                          className="inline-flex hover:brightness-115 transition"
                        >
                          <ProviderBadge provider="github" />
                        </button>
                      ) : (
                        <ProviderBadge provider="github" />
                      )
                    )}
                  </div>
                  {(recentNew || recentUpdate) && (
                    <span
                      className={`absolute bottom-2 left-2 z-10 inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[10px] font-bold tracking-wide shadow-md backdrop-blur-sm border ${
                        recentNew
                          ? "bg-emerald-400/95 border-emerald-200/60 text-zinc-950"
                          : "bg-amber-400/95 border-amber-200/60 text-zinc-950"
                      }`}
                    >
                      <Sparkles className="w-2.5 h-2.5" />
                      {recentNew ? "NEW" : "UPDATED"}
                    </span>
                  )}
                  {installed ? (
                    <span className="absolute top-2 right-2 inline-flex items-center gap-1 text-[10px] px-2 py-0.5 rounded-md bg-emerald-500/90 text-zinc-950 font-semibold">
                      <CheckCircle2 className="w-3 h-3" /> Installed
                    </span>
                  ) : isBuiltinUe4ss ? (
                    <span className="absolute top-2 right-2 inline-flex items-center gap-1 text-[10px] px-2 py-0.5 rounded-md bg-emerald-500/90 text-zinc-950 font-semibold">
                      <CheckCircle2 className="w-3 h-3" /> Built into Sync (UE4SS)
                    </span>
                  ) : null}
                </div>

                <div className="relative isolate p-4 flex-1 flex flex-col gap-2.5 overflow-hidden [&>*:not([data-banner-bg])]:relative [&>*:not([data-banner-bg])]:z-[1]">
                  <ModBannerBackdrop directUrl={mod.pictureUrl} variant="card" />
                  {(() => {
                    const credits = resolveModCredits(mod);
                    return (
                      <div className="flex flex-col items-center text-center gap-1">
                        <div className="flex items-center justify-center gap-1.5 max-w-full">
                          <button
                            type="button"
                            onClick={() => openInAppModPage(mod.modId)}
                            className="text-center text-sm font-semibold text-zinc-100 hover:text-amber-300 line-clamp-1 transition-colors"
                          >
                            {mod.name}
                          </button>
                          <span className="text-[10.5px] font-mono text-zinc-400 bg-white/[.05] border border-white/[.08] rounded px-1.5 py-0.2 shrink-0">
                            v{mod.version}
                          </span>
                        </div>

                        {/* Centered Original Uploader / Primary Author (opens consolidated Author Page) */}
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            openAuthorProfile(mod);
                          }}
                          title={`View ${credits.primary}'s consolidated author page & storefront profiles`}
                          className="inline-flex items-center justify-center gap-1.5 text-[11.5px] text-zinc-300 hover:text-amber-300 transition-colors max-w-full"
                        >
                          {mod.uploaderAvatar ? (
                            <img
                              src={mod.uploaderAvatar}
                              alt={credits.primary}
                              className="w-4 h-4 rounded-full object-cover shrink-0"
                            />
                          ) : (
                            <User className="w-3.5 h-3.5 text-zinc-500 shrink-0" />
                          )}
                          <span className="underline decoration-zinc-700 hover:decoration-amber-400 underline-offset-2 truncate">
                            {credits.primary}
                          </span>
                        </button>

                        {/* Co-Authors / Multi-Managers underneath original uploader */}
                        {credits.coManagers.length > 0 && (
                          <div
                            className="inline-flex items-center justify-center gap-1 text-[10.5px] text-zinc-400 max-w-full"
                            title={`Also managed / authored by: ${credits.coManagers.join(", ")}`}
                          >
                            <Users className="w-3 h-3 text-amber-300/80 shrink-0" />
                            <span className="truncate">
                              with {credits.coManagers.slice(0, 3).join(", ")}
                              {credits.coManagers.length > 3
                                ? ` +${credits.coManagers.length - 3}`
                                : ""}
                            </span>
                          </div>
                        )}

                        {/* Centered Uploaded & Updated Dates */}
                        <div className="flex flex-wrap items-center justify-center gap-x-3 gap-y-0.5 text-[10px] text-zinc-500">
                          {mod.createdAt && (
                            <span className="inline-flex items-center gap-1">
                              <Upload className="w-2.5 h-2.5" />
                              Uploaded {formatShortDate(mod.createdAt)}
                            </span>
                          )}
                          {mod.updatedAt && (
                            <span
                              className={`inline-flex items-center gap-1 ${
                                recentUpdate ? "text-amber-300 font-medium" : ""
                              }`}
                            >
                              <Calendar className="w-2.5 h-2.5" />
                              Updated {formatShortDate(mod.updatedAt)}
                            </span>
                          )}
                        </div>
                      </div>
                    );
                  })()}

                  <p className="text-xs text-zinc-400 text-center line-clamp-2 flex-1">
                    {stripRichMarkup(mod.summary) || "No summary provided."}
                  </p>

                  <div className="flex flex-col items-center gap-1.5 empty:hidden">
                    {renderSupportBadges(mod)}
                    {renderRequirements(mod.requirements)}
                  </div>

                  {lastDl && (
                    <div className="text-[11px] text-emerald-300/90 inline-flex items-center justify-center gap-1">
                      <Clock className="w-3 h-3" />
                      Last downloaded: {formatShortDate(lastDl)}
                    </div>
                  )}

                  {/* Stats + Two-Row Action Footer (Top: Utility Ribbon · Bottom: Queue / Download / Details) */}
                  <div className="space-y-2 pt-2.5 border-t border-zinc-800/80 text-[11px] text-zinc-400">
                    {/* Compact Stats Strip */}
                    <div className="flex items-center justify-center gap-4 text-[11px]">
                      <span
                        title="Endorsements"
                        className="inline-flex items-center gap-1 text-zinc-200 font-medium"
                      >
                        <ThumbsUp className="w-3.5 h-3.5 text-amber-400" />
                        {mod.endorsements.toLocaleString()}
                      </span>
                      {mod.uniqueDownloads != null && (
                        <span
                          title={`${mod.uniqueDownloads.toLocaleString()} unique downloads (Nexus)`}
                          className="inline-flex items-center gap-1 text-emerald-300/90"
                        >
                          <Users className="w-3.5 h-3.5" />
                          {mod.uniqueDownloads.toLocaleString()}
                        </span>
                      )}
                      <span
                        title={`${(mod.modId < 0 ? (mod.curseforgeDownloads ?? mod.downloads) : mod.downloads + (mod.curseforgeDownloads ?? 0)).toLocaleString()} total downloads`}
                        className="inline-flex items-center gap-1 text-zinc-300"
                      >
                        <Download className="w-3.5 h-3.5 text-sky-400" />
                        {(mod.modId < 0 ? (mod.curseforgeDownloads ?? mod.downloads) : mod.downloads + (mod.curseforgeDownloads ?? 0)).toLocaleString()}
                      </span>
                    </div>

                    {/* Row 1: Top Utility Ribbon (wraps cleanly, never clipped) */}
                    <div className="flex flex-wrap items-center justify-center gap-1.5">
                      <span className="inline-flex h-7 w-7 items-center justify-center rounded-md bg-zinc-800/90 hover:bg-zinc-700 transition-colors">
                        {mark(mod)}
                      </span>
                      <button
                        type="button"
                        aria-label={"Files for " + mod.name}
                        title="Browse files and versions"
                        onClick={() => handleInspectFiles(mod)}
                        className="h-7 w-7 rounded-md bg-zinc-800/90 hover:bg-zinc-700 text-zinc-200 inline-flex items-center justify-center transition-colors"
                      >
                        <FileArchive className="w-3.5 h-3.5" />
                      </button>
                      {mod.modId > 0 && installed && installed.endorseStatus === "unendorsed" && (
                        <button
                          type="button"
                          aria-label={"Endorse " + mod.name}
                          onClick={() => onEndorseMod(installed.id)}
                          title="Endorse this mod"
                          className="h-7 w-7 rounded-md bg-amber-500/20 hover:bg-amber-500/30 text-amber-300 inline-flex items-center justify-center transition-colors"
                        >
                          <Heart className="w-3.5 h-3.5" />
                        </button>
                      )}
                      {isAdvanced && (() => {
                        const boardInfo = buildModCommentsUrl({
                          nexusModId: mod.modId > 0 ? mod.modId : null,
                          curseforgeUrl: mod.curseforgeUrl || (mod.modId < 0 ? mod.pageUrl : null),
                          pageUrl: mod.pageUrl,
                        });
                        if (!boardInfo) return null;
                        const postsHref =
                          mod.modId === 1092
                            ? boardInfo.postsUrl.replace(/\?tab=posts\b/i, "?tab=forum")
                            : boardInfo.postsUrl;
                        const following = followedBoards.some((b) => b.id === boardInfo.id);
                        return (
                          <>
                            <button
                              type="button"
                              aria-label={`Comments for ${mod.name}`}
                              onClick={() => void openLink(postsHref)}
                              title={`Open ${mod.name} posts / forums`}
                              className="h-7 w-7 rounded-md bg-zinc-800/90 hover:bg-zinc-700 text-zinc-300 hover:text-amber-200 inline-flex items-center justify-center transition-colors"
                            >
                              <MessageSquare className="w-3.5 h-3.5" />
                            </button>
                            <button
                              type="button"
                              aria-label={following ? `Unfollow ${mod.name} board` : `Follow ${mod.name} board`}
                              onClick={() =>
                                toggleFollowModBoard({
                                  ...boardInfo,
                                  name: mod.name,
                                  author: mod.author || null,
                                })
                              }
                              title={following ? "Following mod board (click to unfollow)" : "Follow this mod's board for updates & activity"}
                              className={`h-7 w-7 rounded-md inline-flex items-center justify-center transition-colors ${
                                following
                                  ? "bg-amber-400/20 text-amber-300 hover:bg-amber-400/30"
                                  : "bg-zinc-800/90 hover:bg-zinc-700 text-zinc-400 hover:text-zinc-100"
                              }`}
                            >
                              {following ? <BellOff className="w-3.5 h-3.5" /> : <Bell className="w-3.5 h-3.5" />}
                            </button>
                          </>
                        );
                      })()}
                      <button
                        type="button"
                        aria-label={`Link store sources for ${mod.name}`}
                        onClick={(e) => {
                          e.stopPropagation();
                          setLinkTargetMod(mod);
                        }}
                        title={
                          findCrossStoreLinkForCard(mod, crossStoreLinks)
                            ? "Manually linked across stores — click to edit or unlink"
                            : "Link Nexus / CurseForge / GitHub sources"
                        }
                        className={`h-7 w-7 rounded-md inline-flex items-center justify-center transition-colors ${
                          findCrossStoreLinkForCard(mod, crossStoreLinks)
                            ? "bg-amber-400/20 text-amber-300 border border-amber-400/35"
                            : "bg-zinc-800/90 hover:bg-zinc-700 text-zinc-300 hover:text-amber-200"
                        }`}
                      >
                        <Link2 className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        aria-label={`Share ${mod.name}`}
                        onClick={() => void handleShareCard(mod)}
                        title={
                          sharedModId === mod.modId
                            ? "Copied to clipboard!"
                            : mod.modId > 0 && mod.curseforgeUrl
                              ? "Share Nexus & CurseForge links to clipboard"
                              : "Copy mod link to clipboard"
                        }
                        className={`h-7 w-7 rounded-md inline-flex items-center justify-center transition-colors ${
                          sharedModId === mod.modId
                            ? "bg-emerald-500/25 text-emerald-300"
                            : "bg-zinc-800/90 hover:bg-zinc-700 text-zinc-300 hover:text-amber-200"
                        }`}
                      >
                        {sharedModId === mod.modId ? (
                          <Check className="w-3.5 h-3.5" />
                        ) : (
                          <Share2 className="w-3.5 h-3.5" />
                        )}
                      </button>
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
                        className="h-7 w-7 rounded-md bg-zinc-800/90 hover:bg-rose-500/20 text-zinc-400 hover:text-rose-300 inline-flex items-center justify-center transition-colors"
                      >
                        <Flag className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        aria-label={mod.modId > 0 ? "Open " + mod.name + " on Nexus" : "Open " + mod.name + " on CurseForge"}
                        onClick={() => openLink(mod.pageUrl)}
                        title={mod.modId > 0 ? "Open on Nexus Mods in Sync" : "Open on CurseForge in Sync"}
                        className="h-7 w-7 rounded-md bg-zinc-800/90 hover:bg-zinc-700 text-zinc-300 inline-flex items-center justify-center transition-colors"
                      >
                        <ExternalLink className="w-3.5 h-3.5" />
                      </button>
                    </div>

                    {/* Row 2: Bottom Primary Action Row — Queue · Download · Details */}
                    <div className="grid grid-cols-3 gap-1.5">
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          toggleModCardInQueue(mod, providerKeys);
                        }}
                        title={queued ? "In Download Queue (click to remove)" : "Add to batch Download Queue"}
                        className={`h-8 px-2 rounded-lg text-[11px] font-semibold inline-flex items-center justify-center gap-1 whitespace-nowrap transition-colors border ${
                          queued
                            ? "border-emerald-400/45 bg-emerald-500/20 text-emerald-200 hover:bg-emerald-500/30"
                            : "border-white/10 bg-zinc-800/90 hover:bg-emerald-500/15 hover:border-emerald-400/35 hover:text-emerald-200 text-zinc-200"
                        }`}
                      >
                        {queued ? <Check size={12} /> : <ListPlus size={12} />}
                        {queued ? "Queued" : "Queue"}
                      </button>
                      {projects(mod).some(hasKey) ? (
                        <button
                          type="button"
                          disabled={downloading}
                          onClick={() => handleInspectFiles(mod, true)}
                          className="h-8 px-2 rounded-lg border border-amber-400/30 bg-amber-500/15 hover:bg-amber-500/25 disabled:opacity-50 text-amber-200 text-[11px] font-semibold inline-flex items-center justify-center gap-1 whitespace-nowrap transition-colors"
                        >
                          <Download size={12} />
                          Download
                        </button>
                      ) : (
                        <button
                          type="button"
                          onClick={() => handleInspectFiles(mod)}
                          className="h-8 px-2 rounded-lg border border-white/10 bg-zinc-800/90 hover:bg-zinc-700 text-zinc-200 text-[11px] font-semibold inline-flex items-center justify-center gap-1 whitespace-nowrap transition-colors"
                        >
                          <FileArchive size={12} />
                          Files
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => openInAppModPage(mod.modId)}
                        className="h-8 px-2 rounded-lg border border-amber-300/25 bg-amber-400/15 hover:bg-amber-400/25 text-amber-200 text-[11px] font-semibold inline-flex items-center justify-center gap-1 whitespace-nowrap transition-colors"
                      >
                        Details
                      </button>
                    </div>

                    {/* Changelog Strip cleanly underneath the Download Ribbon */}
                    {recentUpdate && !recentNew && changelogCounts[mod.modId] !== 0 && (
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          setChangelogTarget({
                            name: mod.name,
                            version: mod.version,
                            nexusModId: mod.modId > 0 ? mod.modId : null,
                            curseforgeModId:
                              mod.curseforgeModId ?? (mod.modId < 0 ? -mod.modId : null),
                            pageUrl: mod.pageUrl,
                          });
                        }}
                        title="View update changelog (if provided by the author)"
                        className="w-full h-7 rounded-lg border border-amber-400/30 bg-amber-400/[.07] hover:bg-amber-400/20 text-amber-200 text-[11px] font-medium inline-flex items-center justify-center gap-1.5 transition-colors"
                      >
                        <History className="w-3 h-3" />
                        Changelog
                        {typeof changelogCounts[mod.modId] === "number" &&
                        changelogCounts[mod.modId] > 0
                          ? ` (${changelogCounts[mod.modId]})`
                          : ""}
                      </button>
                    )}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      ) : (
        /* Horizontal Row View */
        <div className="space-y-2.5">
          {filteredEntries.map((entry) => {
            if (entry.kind === "author_bundle") {
              const bundle = entry;
              return (
                <div
                  key={bundle.id}
                  role="button"
                  tabIndex={0}
                  onClick={() => setOpenAuthorBundle(bundle)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      setOpenAuthorBundle(bundle);
                    }
                  }}
                  className="rounded-xl border border-amber-400/35 bg-zinc-900/80 hover:border-amber-300/65 p-3 flex items-center gap-3.5 cursor-pointer transition-colors"
                >
                  {bundle.avatarUrl ? (
                    <img
                      src={bundle.avatarUrl}
                      alt={bundle.author}
                      className="w-12 h-12 rounded-full object-cover border-2 border-amber-400/45 shrink-0"
                    />
                  ) : (
                    <div className="w-12 h-12 rounded-full bg-amber-400/15 border-2 border-amber-400/40 flex items-center justify-center text-sm font-bold text-amber-200 shrink-0">
                      {bundle.author.slice(0, 2).toUpperCase()}
                    </div>
                  )}
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-sm font-bold text-zinc-100">{bundle.author}</span>
                      {bundle.aliases.length > 0 && (
                        <span
                          className="rounded bg-white/[.06] border border-white/10 text-zinc-400 px-1.5 py-0.5 text-[10px] truncate max-w-[200px]"
                          title={`Also credited as: ${bundle.aliases.join(", ")}`}
                        >
                          aka {bundle.aliases.slice(0, 2).join(", ")}
                          {bundle.aliases.length > 2 ? ` +${bundle.aliases.length - 2}` : ""}
                        </span>
                      )}
                      <span className="rounded bg-amber-400/20 text-amber-200 px-1.5 py-0.5 text-[10.5px] font-semibold">
                        {bundle.mods.length} mods grouped
                      </span>
                      {bundle.updatedCount > 0 && (
                        <span className="rounded bg-emerald-500/15 text-emerald-300 px-1.5 py-0.5 text-[10.5px] font-semibold">
                          {bundle.updatedCount} updated
                        </span>
                      )}
                    </div>
                    <p className="text-xs text-zinc-400 truncate mt-0.5">
                      {bundle.mods.map((m) => m.name).join(" · ")}
                    </p>
                  </div>
                  <span className="text-xs font-semibold text-amber-200 shrink-0">View updates →</span>
                </div>
              );
            }
            const mod = entry.mod;
            const installed = installedByNexusId.get(mod.modId);
            const lastDl = lastDownloadedByNexusId.get(mod.modId);
            const recentNew = isWithin48Hours(mod.createdAt);
            const recentUpdate = isWithin48Hours(mod.updatedAt);
            const queued = isCardQueued(queueItems, mod);
            return (
              <div
                key={mod.modId}
                {...modMenu(mod)}
                className={`group relative isolate overflow-hidden rounded-xl border bg-zinc-950/75 transition-colors p-3 flex items-center gap-4 [&>*:not([data-banner-bg])]:relative [&>*:not([data-banner-bg])]:z-[1] ${
                  queued
                    ? "border-emerald-400/55 ring-1 ring-emerald-400/20"
                    : "border-zinc-800 hover:border-amber-300/35"
                }`}
              >
                <ModBannerBackdrop directUrl={mod.pictureUrl} variant="row" />
                {selectMode && (
                  <input
                    type="checkbox"
                    aria-label={`Select ${mod.name} for Download Queue`}
                    checked={queued}
                    onChange={() => toggleModCardInQueue(mod, providerKeys)}
                    className="size-4 accent-emerald-400 shrink-0 cursor-pointer"
                  />
                )}
                {/* Thumbnail */}
                <div
                  role="button"
                  tabIndex={0}
                  aria-label={"Open " + mod.name + " details"}
                  onClick={() => openInAppModPage(mod.modId)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      openInAppModPage(mod.modId);
                    }
                  }}
                  className="w-36 h-20 rounded-lg overflow-hidden bg-zinc-950 shrink-0 relative border border-zinc-800 cursor-pointer"
                >
                  {mod.pictureUrl ? (
                    <img
                      src={mod.pictureUrl}
                      alt={mod.name}
                      className="w-full h-full object-cover"
                    />
                  ) : (
                    <div className="w-full h-full flex items-center justify-center text-zinc-700 text-[11px]">
                      No image
                    </div>
                  )}
                </div>

                {/* Main Details */}
                <div className="flex-1 min-w-0 space-y-1">
                  <div className="flex items-center gap-2 flex-wrap">
                    {mark(mod)}<button
                      type="button"
                      onClick={() => openInAppModPage(mod.modId)}
                      className="text-sm font-semibold text-zinc-100 hover:text-amber-300 truncate transition-colors"
                    >
                      {mod.name}
                    </button>
                    <span className="text-[11px] font-mono text-zinc-500">
                      v{mod.version}
                    </span>
                    {(mod.sources ?? ["nexus"]).includes("nexus") && (
                      <ProviderBadge provider="nexus" />
                    )}
                    {(mod.sources ?? []).includes("curseforge") && (
                      <ProviderBadge provider="curseforge" />
                    )}
                    {((mod.sources ?? []).includes("github") || Boolean(mod.githubRepo)) && (
                      mod.githubUrl ? (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            void openLink(mod.githubUrl!);
                          }}
                          title={`Open GitHub repository (${mod.githubRepo || mod.githubUrl})`}
                          className="inline-flex hover:brightness-115 transition"
                        >
                          <ProviderBadge provider="github" />
                        </button>
                      ) : (
                        <ProviderBadge provider="github" />
                      )
                    )}
                    <span className="text-[10px] px-1.5 py-0.5 rounded bg-zinc-800 text-zinc-300">
                      {mod.category}
                    </span>
                    {(recentNew || recentUpdate) && (
                      <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-amber-500 text-zinc-950 text-[10px] font-bold">
                        <Sparkles className="w-2.5 h-2.5" />
                        {recentNew ? "NEW <48H" : "UPDATED <48H"}
                      </span>
                    )}
                    {recentUpdate && !recentNew && changelogCounts[mod.modId] !== 0 && (
                      <button
                        type="button"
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
                        title="View update changelog (if provided by the author)"
                        className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-amber-400/15 hover:bg-amber-400 hover:text-zinc-950 border border-amber-400/40 text-amber-200 text-[10px] font-semibold transition-colors"
                      >
                        <History className="w-2.5 h-2.5" />
                        Changelog
                        {typeof changelogCounts[mod.modId] === "number" &&
                        changelogCounts[mod.modId] > 0
                          ? ` (${changelogCounts[mod.modId]})`
                          : ""}
                      </button>
                    )}
                    {installed && (
                      <span className="inline-flex items-center gap-1 text-[10px] px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-300 font-semibold">
                        <CheckCircle2 className="w-3 h-3" /> Installed
                      </span>
                    )}
                    {renderSupportBadges(mod, true)}
                  </div>

                  <p className="text-xs text-zinc-400 line-clamp-1">
                    {stripRichMarkup(mod.summary) || "No summary provided."}
                  </p>

                  {renderRequirements(mod.requirements)}

                  <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-zinc-400">
                    {(() => {
                      const credits = resolveModCredits(mod);
                      return (
                        <div className="inline-flex flex-col leading-tight">
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              openAuthorProfile(mod);
                            }}
                            title={`View ${credits.primary}'s consolidated author page & storefront profiles`}
                            className="inline-flex items-center gap-1.5 text-zinc-200 hover:text-amber-300 transition-colors"
                          >
                            {mod.uploaderAvatar ? (
                              <img
                                src={mod.uploaderAvatar}
                                alt={credits.primary}
                                className="w-4 h-4 rounded-full object-cover"
                              />
                            ) : (
                              <User className="w-3.5 h-3.5 text-zinc-500" />
                            )}
                            <span className="underline decoration-zinc-700 hover:decoration-amber-400 underline-offset-2">
                              {credits.primary}
                            </span>
                          </button>
                          {credits.coManagers.length > 0 && (
                            <span
                              className="text-[10px] text-zinc-400 pl-5"
                              title={`Also managed / authored by: ${credits.coManagers.join(", ")}`}
                            >
                              with {credits.coManagers.slice(0, 3).join(", ")}
                              {credits.coManagers.length > 3
                                ? ` +${credits.coManagers.length - 3}`
                                : ""}
                            </span>
                          )}
                        </div>
                      );
                    })()}

                    <span className="inline-flex items-center gap-1 text-zinc-200 font-medium">
                      <ThumbsUp className="w-3.5 h-3.5 text-amber-400" />
                      {mod.endorsements.toLocaleString()}
                    </span>

                    {mod.uniqueDownloads != null && (
                      <span
                        title={`${mod.uniqueDownloads.toLocaleString()} unique downloads (Nexus)`}
                        className="inline-flex items-center gap-1 text-emerald-300/90"
                      >
                        <Users className="w-3.5 h-3.5" />
                        {mod.uniqueDownloads.toLocaleString()} unique
                      </span>
                    )}

                    <span
                      title="Total downloads"
                      className="inline-flex items-center gap-1 text-zinc-300"
                    >
                      <Download className="w-3.5 h-3.5 text-sky-400" />
                      {(mod.modId < 0 ? (mod.curseforgeDownloads ?? mod.downloads) : mod.downloads + (mod.curseforgeDownloads ?? 0)).toLocaleString()} total
                    </span>

                    {mod.createdAt && (
                      <span className="inline-flex items-center gap-1 text-zinc-500">
                        <Upload className="w-3 h-3" />
                        Uploaded {formatShortDate(mod.createdAt)}
                      </span>
                    )}

                    {mod.updatedAt && (
                      <span
                        className={`inline-flex items-center gap-1 ${
                          recentUpdate ? "text-amber-300 font-medium" : "text-zinc-500"
                        }`}
                      >
                        <Calendar className="w-3 h-3" />
                        Updated {formatShortDate(mod.updatedAt)}
                      </span>
                    )}

                    {lastDl && (
                      <span className="inline-flex items-center gap-1 text-emerald-300">
                        <Clock className="w-3 h-3" />
                        Last downloaded {formatShortDate(lastDl)}
                      </span>
                    )}
                  </div>
                </div>

                {/* Right Actions — Two Aligned Rows (Top: Utility Ribbon · Bottom: Queue / Download / Details) */}
                <div className="flex flex-col items-end gap-1.5 shrink-0">
                  <div className="flex items-center justify-end gap-1 flex-wrap">
                    <button
                      type="button"
                      aria-label={"Files for " + mod.name}
                      title="Browse files and versions"
                      onClick={() => handleInspectFiles(mod)}
                      className="h-7 w-7 rounded-md bg-zinc-800/90 hover:bg-zinc-700 text-zinc-200 inline-flex items-center justify-center transition-colors"
                    >
                      <FileArchive className="w-3.5 h-3.5" />
                    </button>
                    {mod.modId > 0 && installed && installed.endorseStatus === "unendorsed" && (
                      <button
                        type="button"
                        aria-label={"Endorse " + mod.name}
                        title="Endorse this mod"
                        onClick={() => onEndorseMod(installed.id)}
                        className="h-7 w-7 rounded-md bg-amber-500/20 hover:bg-amber-500/30 text-amber-300 inline-flex items-center justify-center transition-colors"
                      >
                        <Heart className="w-3.5 h-3.5" />
                      </button>
                    )}
                    <button
                      type="button"
                      aria-label={`Link store sources for ${mod.name}`}
                      onClick={(e) => {
                        e.stopPropagation();
                        setLinkTargetMod(mod);
                      }}
                      title={
                        findCrossStoreLinkForCard(mod, crossStoreLinks)
                          ? "Manually linked across stores — click to edit or unlink"
                          : "Link Nexus / CurseForge / GitHub sources"
                      }
                      className={`h-7 w-7 rounded-md inline-flex items-center justify-center transition-colors ${
                        findCrossStoreLinkForCard(mod, crossStoreLinks)
                          ? "bg-amber-400/20 text-amber-300 border border-amber-400/35"
                          : "bg-zinc-800/90 hover:bg-zinc-700 text-zinc-300 hover:text-amber-200"
                      }`}
                    >
                      <Link2 className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      aria-label={`Share ${mod.name}`}
                      onClick={() => void handleShareCard(mod)}
                      title={
                        sharedModId === mod.modId
                          ? "Copied to clipboard!"
                          : mod.modId > 0 && mod.curseforgeUrl
                            ? "Share Nexus & CurseForge links to clipboard"
                            : "Copy mod link to clipboard"
                      }
                      className={`h-7 w-7 rounded-md inline-flex items-center justify-center transition-colors ${
                        sharedModId === mod.modId
                          ? "bg-emerald-500/25 text-emerald-300"
                          : "bg-zinc-800/90 hover:bg-zinc-700 text-zinc-300 hover:text-amber-200"
                      }`}
                    >
                      {sharedModId === mod.modId ? (
                        <Check className="w-3.5 h-3.5" />
                      ) : (
                        <Share2 className="w-3.5 h-3.5" />
                      )}
                    </button>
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
                      className="h-7 w-7 rounded-md bg-zinc-800/90 hover:bg-rose-500/20 text-zinc-400 hover:text-rose-300 inline-flex items-center justify-center transition-colors"
                    >
                      <Flag className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      aria-label={mod.modId > 0 ? "Open " + mod.name + " on Nexus" : "Open " + mod.name + " on CurseForge"}
                      onClick={() => openLink(mod.pageUrl)}
                      title={mod.modId > 0 ? "Track or endorse on Nexus in Sync" : "View or follow on CurseForge in Sync"}
                      className="h-7 w-7 rounded-md bg-zinc-800/90 hover:bg-zinc-700 text-zinc-300 inline-flex items-center justify-center transition-colors"
                    >
                      <ExternalLink className="w-3.5 h-3.5" />
                    </button>
                  </div>
                  <div className="flex items-center justify-end gap-1.5">
                    {fileButtons(mod)}
                    <button
                      type="button"
                      onClick={() => openInAppModPage(mod.modId)}
                      className="h-7 px-2.5 rounded-md bg-amber-500/15 hover:bg-amber-500/25 text-amber-300 text-[11px] font-semibold inline-flex items-center justify-center gap-1 whitespace-nowrap transition-colors"
                    >
                      Details
                    </button>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Pagination */}
      {!savedOnly&&(mods.length > 0 || page > 1) && (
        <div className="flex items-center justify-center gap-3 pt-2">
          <button
            type="button"
            disabled={page <= 1 || loading}
            onClick={() => runSearch(page - 1)}
            className="px-3 py-1.5 rounded-lg bg-zinc-900 border border-zinc-800 text-xs text-zinc-300 disabled:opacity-40"
          >
            Previous
          </button>
          <span className="text-xs text-zinc-400">Page {page}</span>
          <button
            type="button"
            disabled={loading || !mods.length || mods.length < 40}
            onClick={() => runSearch(page + 1)}
            className="px-3 py-1.5 rounded-lg bg-zinc-900 border border-zinc-800 text-xs text-zinc-300 disabled:opacity-40"
          >
            Next
          </button>
        </div>
      )}

      {picker&&<DownloadPicker card={picker.card} quick={picker.quick} enabled={hasKey}
        download={async (project, file, others) => {
          trackDownloadedNexusMod({
            nexusModId: project,
            provider: project < 0 ? "curseforge" : "nexus",
            modName: picker.card.name,
            author: picker.card.author || null,
            version: picker.card.version || null,
            pageUrl: project < 0 ? picker.card.curseforgeUrl || picker.card.pageUrl : picker.card.pageUrl,
            pictureUrl: picker.card.pictureUrl || null,
          });
          await onDownloadBatch(project, file, others);
        }} onOpenQueue={onOpenDownloadQueue} close={()=>setPicker(undefined)} setup={onKeySetup}/>}
      {openAuthorBundle && (
        <TopModalDialog
          ariaLabel={`${openAuthorBundle.author} releases`}
          onClose={() => setOpenAuthorBundle(null)}
          widthClass="w-[min(44rem,94vw)]"
        >
          <section className="w-full max-h-[84vh] flex flex-col rounded-2xl border border-white/15 bg-[#13141a] shadow-2xl overflow-hidden text-xs text-zinc-200">
            <header className="px-5 py-4 border-b border-white/10 flex items-center justify-between gap-3">
              <div className="flex items-center gap-3 min-w-0">
                {openAuthorBundle.avatarUrl ? (
                  <img
                    src={openAuthorBundle.avatarUrl}
                    alt={openAuthorBundle.author}
                    className="w-11 h-11 rounded-full object-cover border-2 border-amber-400/45 shrink-0"
                  />
                ) : (
                  <div className="w-11 h-11 rounded-full bg-amber-400/15 border border-amber-400/40 flex items-center justify-center text-sm font-bold text-amber-200 shrink-0">
                    {openAuthorBundle.author.slice(0, 2).toUpperCase()}
                  </div>
                )}
                <div className="min-w-0">
                  <h2 className="text-base font-semibold text-white truncate">
                    {openAuthorBundle.author} · {openAuthorBundle.mods.length} mod{openAuthorBundle.mods.length === 1 ? "" : "s"}
                  </h2>
                  <p className="text-[11px] text-zinc-400">
                    Consolidated releases &amp; updates from this author on the current feed
                  </p>
                </div>
              </div>
              <div className="flex items-center gap-1.5 shrink-0">
                {openAuthorBundle.authorUrl && (
                  <button
                    type="button"
                    onClick={() => void openLink(openAuthorBundle.authorUrl)}
                    className="inline-flex h-8 items-center gap-1 rounded-lg border border-white/10 bg-white/[.04] hover:bg-white/[.1] px-2.5 text-xs text-zinc-200"
                  >
                    <ExternalLink size={12} /> Profile
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => {
                    hideBrowserAuthor(openAuthorBundle.author);
                    setOpenAuthorBundle(null);
                  }}
                  className="inline-flex h-8 items-center gap-1 rounded-lg border border-rose-400/30 bg-rose-500/10 hover:bg-rose-500/20 px-2.5 text-xs text-rose-200"
                >
                  <EyeOff size={12} /> Hide Author
                </button>
                <button
                  type="button"
                  aria-label="Close"
                  onClick={() => setOpenAuthorBundle(null)}
                  className="p-1.5 rounded hover:bg-white/10 text-zinc-400 hover:text-white"
                >
                  <X size={16} />
                </button>
              </div>
            </header>
            <ul className="min-h-0 overflow-y-auto divide-y divide-white/[.07] p-4 space-y-1">
              {openAuthorBundle.mods.map((m) => (
                <li key={m.modId} className="py-2.5 flex items-center justify-between gap-3">
                  <div className="flex items-center gap-3 min-w-0 flex-1">
                    {m.pictureUrl && (
                      <img
                        src={m.pictureUrl}
                        alt={m.name}
                        className="w-16 h-10 rounded-md object-cover border border-white/10 shrink-0"
                      />
                    )}
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <button
                          type="button"
                          onClick={() => {
                            setOpenAuthorBundle(null);
                            openInAppModPage(m.modId);
                          }}
                          className="font-semibold text-zinc-100 hover:text-amber-300 truncate text-left"
                        >
                          {m.name}
                        </button>
                        <span className="text-[10.5px] font-mono text-zinc-500">v{m.version}</span>
                        {isWithin48Hours(m.updatedAt) && (
                          <span className="rounded bg-amber-500/20 text-amber-200 px-1.5 py-0.2 text-[9.5px] font-semibold">
                            UPDATED
                          </span>
                        )}
                      </div>
                      <p className="text-[11px] text-zinc-400 truncate">
                        {stripRichMarkup(m.summary) || m.category}
                      </p>
                    </div>
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    <button
                      type="button"
                      onClick={() => {
                        setOpenAuthorBundle(null);
                        openInAppModPage(m.modId);
                      }}
                      className="h-7 px-2.5 rounded-md bg-amber-500/15 hover:bg-amber-500/25 text-amber-200 text-[11px] font-medium"
                    >
                      Details
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleShareCard(m)}
                      title="Share mod link"
                      className="h-7 w-7 rounded-md bg-zinc-800 hover:bg-zinc-700 text-zinc-300 inline-flex items-center justify-center"
                    >
                      {sharedModId === m.modId ? <Check size={12} className="text-emerald-300" /> : <Share2 size={12} />}
                    </button>
                  </div>
                </li>
              ))}
            </ul>
          </section>
        </TopModalDialog>
      )}
      {linkTargetMod && (
        <LinkModSourcesModal
          mod={linkTargetMod}
          existingLink={findCrossStoreLinkForCard(linkTargetMod, crossStoreLinks)}
          feedMods={rawDisplayedMods}
          onChanged={(msg) => notify(msg, "system")}
          onClose={() => setLinkTargetMod(null)}
        />
      )}
      {authorProfileTarget && (
        <AuthorProfileModal
          target={authorProfileTarget}
          onClose={() => setAuthorProfileTarget(null)}
          onOpenMod={(picked) => {
            setMods((prev) =>
              prev.some((m) => m.modId === picked.modId) ? prev : [...prev, picked]
            );
            openInAppModPage(picked.modId);
          }}
        />
      )}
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
