import { useEffect, useMemo, useState } from "react";
import { usePresenceFocus } from "../lib/presence";
import { invoke } from "@tauri-apps/api/core";
import {
  CheckCircle2,
  Circle,
  ExternalLink,
  FileArchive,
  FileText,
  Flag,
  FolderGit2,
  Layers,
  Link2,
  Loader2,
  Plus,
  Power,
  RefreshCw,
  ScrollText,
  Search,
  ShieldCheck,
  Sparkles,
  Trash2,
  Unlink,
  User,
} from "lucide-react";
import { api } from "../lib/tauri";
import { openLink } from "../lib/providerLinks";
import { stripRichMarkup } from "../lib/richMarkup";
import {
  canonicalAuthorQuery,
  extractMatchClues,
  rankMatches,
  type MatchCandidate,
  type RankedMatch,
} from "../lib/modMatcher";
import {
  buildOriginForPageFile,
  findBundledCompanionFolders,
  findFamilyMasterOrigin,
  matchFilesToLoadOrder,
  matchSingleModToMasterFiles,
  type FamilyFileMatch,
  type LocalModRef,
} from "../lib/modFamilyMatcher";
import { registerApiAuthorMapping } from "../lib/verifiedAuthor";
import {
  diskKey,
  parsePage,
  saveOrigin,
  sourceFor,
  type DiskSource,
  type Marker,
  type Origin,
} from "../lib/modOrigins";
import { family, formatModTimestamp } from "../lib/modUpdates";
import {
  buildNexusPermissionsUrl,
  extractCredits,
  extractPermissions,
  extractUsageNotes,
  resolveLicenseBadges,
  type LicenseBadge,
} from "../lib/licenses";
import {
  PermissionsCreditsModal,
  type SourcePermissionsLink,
} from "./PermissionsCreditsModal";
import {
  permissionStateLabel,
  type SyncModManifest,
} from "../lib/syncManifest";
import { ReportModModal } from "./ReportModModal";
import type { ReportCategoryId } from "../lib/reportMod";
import { ensureModThumbnail } from "./ModThumbnail";
import { ProviderBadge } from "./ProviderBadge";
import type {
  ModLegalDoc,
  ModSource,
  NexusModFile,
  NexusRequirement,
} from "../types";
import { lookup } from "./GitHubUpdates";

export type FileOption = Pick<
  NexusModFile,
  "fileId" | "name" | "version" | "categoryName" | "fileName" | "uploadedAt"
>;
export type Snapshot = {
  title: string;
  summary?: string;
  author?: string;
  fileName?: string;
  fileCategory?: string;
  category?: string;
  page: string;
  fileVersion?: string;
  image?: string;
  license?: string;
  permissions?: string;
  credits?: string;
  usage?: string;
  permissionsUrl?: string;
  requirements?: NexusRequirement[];
  files?: FileOption[];
};

const pending = new Map<string, Promise<Snapshot>>();

function metaKey(origin: Origin) {
  return (
    "sync.metadata.v1." +
    JSON.stringify([origin.repo, origin.project, origin.file, origin.tag])
  );
}

function pageMetaKey(origin: Origin) {
  return (
    "sync.metadata.v1." +
    JSON.stringify([origin.repo, origin.project, undefined, origin.tag])
  );
}

export function cachedSnapshot(origin?: Origin): Snapshot | undefined {
  if (!origin) return undefined;
  for (const key of [metaKey(origin), pageMetaKey(origin)]) {
    try {
      const data = JSON.parse(localStorage.getItem(key) || "null");
      if (data?.title) return data as Snapshot;
    } catch {
      // ignore storage errors
    }
  }
  return undefined;
}

export function authorFor(
  m: DiskSource,
  explicitAuthor?: string | null
): string | undefined {
  const direct = (
    explicitAuthor ||
    m.identity?.author ||
    m.receipt?.author ||
    ""
  ).trim();
  if (direct && direct.toLowerCase() !== "unknown") return direct;
  const s = sourceFor(m);
  const origin: Origin | undefined = s.repo
    ? { repo: s.repo, page: "", tag: s.saved?.tag }
    : s.project
      ? { project: s.project, file: s.file ?? undefined, page: "" }
      : s.saved;
  const cached = cachedSnapshot(origin)?.author?.trim();
  if (cached && cached.toLowerCase() !== "unknown") return cached;
  return undefined;
}

export function snapshot(origin: Origin, refresh: boolean) {
  const key = metaKey(origin);
  if (!refresh) {
    try {
      const data = JSON.parse(localStorage.getItem(key) || "null");
      if (data?.title && Array.isArray(data.requirements)) {
        return Promise.resolve(data as Snapshot);
      }
    } catch {
      // ignore storage errors
    }
  }
  const existing = pending.get(key);
  if (existing) return existing;
  async function fetchCard(): Promise<Snapshot> {
    if (origin.repo) {
      const result = await lookup(origin.repo, refresh);
      if (!result.release) throw Error(result.error);
      const release = result.release;
      const same = !origin.tag || origin.tag === release.tag_name;
      return {
        title: origin.repo,
        author: origin.repo!.split("/")[0],
        category: "GitHub release",
        summary: same ? release.name || release.tag_name : origin.tag,
        page:
          origin.page +
          "/releases" +
          (origin.tag ? "/tag/" + encodeURIComponent(origin.tag) : ""),
        fileName: origin.archive,
        fileVersion: origin.tag,
        license: release.license_name || release.license || undefined,
        permissionsUrl: release.license_url || "https://github.com/" + origin.repo,
        requirements: [],
      };
    }
    if (!origin.project)
      throw Error("Add a CurseForge API key in Mod sources to fetch details.");
    const d = await api.getNexusModDetail(origin.project);
    registerApiAuthorMapping({
      author: d.author,
      uploaderName: d.uploaderName,
      uploaderMemberId: d.uploaderMemberId,
      modId: d.modId,
    });
    const f = d.files.find((file) => file.fileId === origin.file);
    const page =
      origin.project > 0
        ? "https://www.nexusmods.com/runescapedragonwilds/mods/" +
          origin.project
        : parsePage(d.pageUrl).page.split("/files")[0];
    const files: FileOption[] = d.files
      .filter(
        (file) =>
          file.fileId > 0 &&
          (origin.project! < 0
            ? true
            : /^(MAIN|OPTIONAL|UPDATE|MISCELLANEOUS)$/i.test(file.categoryName))
      )
      .slice(0, 80)
      .map(({ fileId, name, version, categoryName, fileName, uploadedAt }) => ({
        fileId,
        name,
        version,
        categoryName,
        fileName,
        uploadedAt,
      }));
    return {
      title: d.name,
      author: d.author,
      summary: stripRichMarkup(d.summary).slice(0, 500),
      category: d.category,
      image: d.pictureUrl?.startsWith("https://") ? d.pictureUrl : undefined,
      fileName: f?.name || f?.fileName || origin.fileName,
      fileCategory: f?.categoryName || origin.fileCategory,
      fileVersion: f?.version,
      license: d.license || undefined,
      permissions: extractPermissions(d.description),
      credits: extractCredits(d.description),
      usage: extractUsageNotes(d.description),
      permissionsUrl:
        d.permissionsUrl ||
        (origin.project > 0 ? buildNexusPermissionsUrl(origin.project) : page),
      requirements: d.requirements ?? [],
      files,
      page:
        page +
        (origin.file
          ? (origin.project > 0 ? "?tab=files&file_id=" : "/files/") +
            origin.file
          : ""),
    };
  }
  const promise = fetchCard()
    .then((data) => {
      try {
        localStorage.setItem(key, JSON.stringify(data));
      } catch {
        // ignore quota errors
      }
      return data;
    })
    .finally(() => pending.delete(key));
  pending.set(key, promise);
  return promise;
}

// The receipt is committed before this optional network request. A metadata
// failure must never turn a successful install into an install retry.
export function cacheDownload(source?: ModSource) {
  if (!source?.project) return;
  void snapshot(
    { project: source.project, file: source.file ?? undefined, page: "" },
    false
  ).catch(() => {});
}

const normToken = (s: string) =>
  s
    .toLowerCase()
    .replace(/\.pak(?:\.disabled)?$/i, "")
    .replace(/_p$/i, "")
    .replace(/[^a-z0-9]+/g, "");

function matchesLoadOrder(reqName: string, loadOrder: string[]) {
  const target = normToken(reqName);
  if (!target || target.length < 2) return false;
  const coreAliases: Record<string, string[]> = {
    runeschema: ["runeschema"],
    ue4ss: ["ue4ss", "cheatmanagerenablermod", "consolecommandsmod"],
    settingsmenu: ["settingsmenu"],
    jonesysbuildingcore: ["jonesysbuildingcore", "buildingessentials", "buildingkit"],
    buildingessentials: ["jonesysbuildingcore", "buildingessentials"],
  };
  const needles = [target, ...(coreAliases[target] ?? [])];
  return loadOrder.some((entry) => {
    const candidate = normToken(entry);
    if (!candidate) return false;
    return needles.some(
      (n) =>
        candidate === n ||
        (n.length >= 4 && candidate.includes(n)) ||
        (candidate.length >= 4 && n.includes(candidate))
    );
  });
}

function rankFilesForMod(files: FileOption[], modName?: string): FileOption[] {
  if (!modName) return files;
  const targetFam = family(modName, "");
  const targetTokens = modName
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((t) => t.length >= 2);
  const score = (f: FileOption) => {
    let s = 0;
    const fFam = family(f.name, f.version);
    const fnFam = family(f.fileName, f.version);
    if (targetFam && (fFam === targetFam || fnFam === targetFam)) s += 10;
    else if (
      targetFam &&
      (fFam.includes(targetFam) ||
        targetFam.includes(fFam) ||
        fnFam.includes(targetFam))
    )
      s += 5;
    const hay = (f.name + " " + f.fileName).toLowerCase();
    for (const tok of targetTokens) {
      if (hay.includes(tok)) s += 1;
    }
    return s;
  };
  return [...files].sort((a, b) => score(b) - score(a));
}

const btn =
  "inline-flex items-center gap-1.5 rounded-lg border border-white/10 px-2.5 py-1.5 hover:bg-white/5 disabled:opacity-40";

export function SourceCard({
  item,
  profile,
  modName,
  localPath,
  loadOrder = [],
  siblings = [],
  onToggleMods,
  onUninstallMods,
}: {
  item: DiskSource;
  profile?: string;
  modName?: string;
  localPath?: string;
  loadOrder?: string[];
  siblings?: LocalModRef[];
  onToggleMods?: (mods: LocalModRef[], enabled: boolean) => Promise<void>;
  onUninstallMods?: (mods: LocalModRef[]) => Promise<void>;
}) {
  const [base, setBase] = useState(item);
  const [ready, setReady] = useState(!profile);
  const [url, setUrl] = useState("");
  const [version, setVersion] = useState("");
  const [card, setCard] = useState<Snapshot>();
  const [message, setMessage] = useState("");
  const [edit, setEdit] = useState(false);
  const [pickFile, setPickFile] = useState(false);
  const [busy, setBusy] = useState(false);
  const [revision, refresh] = useState(0);
  const [retry, setRetry] = useState(0);
  const [smartQuery, setSmartQuery] = useState("");
  const [smartAuthor, setSmartAuthor] = useState("");
  const [smartStore, setSmartStore] = useState<"all" | "nexus" | "curseforge" | "github">("all");
  const [smartHits, setSmartHits] = useState<RankedMatch[]>([]);
  const [smartSearching, setSmartSearching] = useState(false);
  const [legalDocs, setLegalDocs] = useState<ModLegalDoc[]>([]);
  const [syncManifest, setSyncManifest] = useState<SyncModManifest | null>(null);
  const [legalModalOpen, setLegalModalOpen] = useState(false);
  const [reportModalOpen, setReportModalOpen] = useState(false);
  const [reportCategory, setReportCategory] = useState<ReportCategoryId>("copyright");
  const [legalInitialTab, setLegalInitialTab] = useState<"overview" | "credits" | "files" | undefined>(undefined);
  const [legalInitialDocIndex, setLegalInitialDocIndex] = useState<number>(0);
  const [familyStatus, setFamilyStatus] = useState("");
  const [familyBusy, setFamilyBusy] = useState(false);
  const [addCompanionKey, setAddCompanionKey] = useState("");

  useEffect(() => {
    let live = true;
    if (!localPath) {
      setLegalDocs([]);
      setSyncManifest(null);
      return;
    }
    api
      .readModLegalDocs(localPath)
      .then((docs) => {
        if (live) setLegalDocs(docs);
      })
      .catch(() => {
        if (live) setLegalDocs([]);
      });
    api
      .readSyncManifest(localPath)
      .then((manifest) => {
        if (live) setSyncManifest(manifest);
      })
      .catch(() => {
        if (live) setSyncManifest(null);
      });
    return () => {
      live = false;
    };
  }, [localPath]);
  useEffect(() => {
    if (!profile) return;
    let live = true;
    void invoke<{ identity: Marker; source?: ModSource }>(
      "profile_mod_origin",
      { id: profile }
    )
      .then((data) => {
        if (live)
          setBase({
            ...item,
            identity: data.identity,
            receipt: { ...item.receipt, ...data.source },
          });
      })
      .catch(() => {})
      .finally(() => {
        if (live) setReady(true);
      });
    return () => {
      live = false;
    };
  }, [profile]);
  const key = diskKey(base);
  const directSource = sourceFor(base);
  const {
    project: directProject,
    repo,
    saved,
    page: directPage,
    file: directFile,
    fileName: directFileName,
    fileCategory: directFileCategory,
  } = directSource;
  const receipt = base.receipt;
  const fromGitHub =
    !!repo && (!directProject || !!(saved?.asset && receipt?.archive === saved.archive));

  // Reverse family inheritance: if this mod isn't directly linked yet (e.g. `Dye_Quests`
  // or `Dye - Dyed Armor`), check if a sibling in the same mod family IS linked to a
  // master mod page (e.g. `Dye` or `Dye - Core - Stations and Supplies`).
  const rawLocalRef = useMemo<LocalModRef | null>(() => {
    if (!key) return null;
    const existing = siblings.find((s) => s.key === key);
    if (existing) {
      return {
        ...existing,
        linkedProject: directProject ?? existing.linkedProject ?? null,
        linkedFileId: directFile ?? existing.linkedFileId ?? null,
      };
    }
    return {
      key,
      name: modName || base.identity?.name || "Mod",
      folderName: localPath?.split(/[\\/]/).pop() || modName,
      path: localPath,
      managedId: base.managedId,
      receiptArchive: base.receipt?.archive,
      author: base.identity?.author || base.receipt?.author,
      version: base.version || base.identity?.version || base.receipt?.version,
      linkedProject: directProject ?? null,
      linkedFileId: directFile ?? null,
    };
  }, [key, siblings, directProject, directFile, modName, base, localPath]);

  const inheritedMaster = useMemo(() => {
    if (directProject || repo || directPage || !rawLocalRef || !siblings.length) {
      return null;
    }
    return findFamilyMasterOrigin({
      currentMod: rawLocalRef,
      localMods: siblings,
    });
  }, [directProject, repo, directPage, rawLocalRef, siblings]);

  const isInheritedMaster = Boolean(!directProject && !repo && inheritedMaster);
  const project = directProject ?? inheritedMaster?.project;
  const page = directPage;
  const file = directFile;
  const fileName = directFileName;
  const fileCategory = directFileCategory;

  usePresenceFocus(
    "source",
    card ? "profiles" : "",
    fromGitHub ? "github" : project ? (project < 0 ? "curseforge" : "nexus") : undefined,
    card?.title
  );
  const label = fromGitHub
    ? "GitHub"
    : project
      ? project < 0
        ? "CurseForge"
        : "Nexus Mods"
      : page?.includes("curseforge.com/")
        ? "CurseForge"
        : "";
  const fallback = fromGitHub
    ? "https://github.com/" + repo
    : project && project > 0
      ? "https://www.nexusmods.com/runescapedragonwilds/mods/" +
        project +
        (file ? "?tab=files&file_id=" + file : "")
      : page;
  useEffect(() => {
    if (!ready) return;
    let live = true;
    setMessage("");
    setCard(undefined);
    async function read() {
      let origin: Origin | undefined;
      if (fromGitHub)
        origin = {
          repo: repo!,
          page: fallback!,
          tag: saved?.tag,
          archive: saved?.archive,
        };
      else if (project)
        origin = {
          project,
          file: file ?? undefined,
          fileName: fileName ?? undefined,
          fileCategory: fileCategory ?? undefined,
          page: fallback || "",
        };
      else if (page) origin = parsePage(page);
      if (!origin) return;
      if (origin.slug && !origin.project) {
        origin.version = saved?.version;
        origin.project = -(await invoke<number>("curseforge_project_for_slug", {
          slug: origin.slug,
        }));
        if (live && key) {
          saveOrigin(key, origin);
          refresh((n) => n + 1);
          return;
        }
      }
      const detail = await snapshot(origin, retry > 0);
      if (live) {
        setCard(detail);
        if (localPath && detail.image) {
          void ensureModThumbnail(localPath, origin.project ?? null, detail.image, retry > 0).catch(() => {});
        }
      }
    }
    void read().catch((e) => {
      if (live) setMessage(String(e));
    });
    return () => {
      live = false;
    };
  }, [ready, revision, retry, project, repo, page, file]);

  async function runSmartFind(override?: {
    query?: string;
    author?: string;
    store?: "all" | "nexus" | "curseforge" | "github";
  }) {
    const clues = extractMatchClues({
      name: modName || base.identity?.name || "",
      identity: base.identity,
    });
    const authorTerm = (
      override?.author ??
      (smartAuthor.trim() || clues.inferredAuthor || clues.author || "")
    ).trim();
    const titleTerm = (
      override?.query ??
      (smartQuery.trim() || clues.queryChips[0] || modName || "")
    ).trim();
    const targetStore = override?.store ?? smartStore;
    if (!titleTerm && !authorTerm) return;
    setSmartSearching(true);
    setMessage("");
    try {
      const candidates: MatchCandidate[] = [];
      const tasks: Promise<void>[] = [];
      const storeParam =
        targetStore === "nexus" || targetStore === "curseforge"
          ? targetStore
          : "all";
      if (targetStore !== "github" && titleTerm.length >= 2) {
        tasks.push(
          api
            .searchNexusMods(titleTerm, "all", "endorsements", 1, storeParam)
            .then((list) => {
              for (const m of list) {
                const isCf = m.modId < 0 && !!m.curseforgeUrl;
                const pageUrl = isCf ? m.curseforgeUrl || m.pageUrl : m.pageUrl;
                try {
                  const origin = parsePage(pageUrl);
                  if (origin.slug) {
                    origin.project = m.curseforgeModId
                      ? -Math.abs(m.curseforgeModId)
                      : m.modId < 0
                        ? m.modId
                        : undefined;
                  }
                  candidates.push({
                    origin,
                    title: m.name,
                    author: m.author,
                    version: m.version,
                    category: m.category,
                    tags: m.tags,
                  });
                } catch {
                  // skip
                }
              }
            })
            .catch(() => {})
        );
      }
      if (targetStore !== "github" && authorTerm.length >= 2) {
        tasks.push(
          api
            .searchModsByAuthor(canonicalAuthorQuery(authorTerm), storeParam)
            .then((list) => {
              for (const m of list) {
                const isCf = m.modId < 0 && !!m.curseforgeUrl;
                const pageUrl = isCf ? m.curseforgeUrl || m.pageUrl : m.pageUrl;
                try {
                  const origin = parsePage(pageUrl);
                  if (origin.slug) {
                    origin.project = m.curseforgeModId
                      ? -Math.abs(m.curseforgeModId)
                      : m.modId < 0
                        ? m.modId
                        : undefined;
                  }
                  candidates.push({
                    origin,
                    title: m.name,
                    author: m.author,
                    version: m.version,
                    category: m.category,
                    tags: m.tags,
                    fromAuthorCatalog: true,
                  });
                } catch {
                  // skip
                }
              }
            })
            .catch(() => {})
        );
      }
      if ((targetStore === "all" || targetStore === "github") && titleTerm.length >= 2) {
        tasks.push(
          invoke<string[]>("search_mod_repos", { name: titleTerm })
            .then((repos) => {
              for (const repo of repos) {
                try {
                  candidates.push({
                    origin: parsePage("https://github.com/" + repo),
                    title: repo.split("/")[1] || repo,
                    author: repo.split("/")[0] || "",
                  });
                } catch {
                  // skip
                }
              }
            })
            .catch(() => {})
        );
      }
      await Promise.all(tasks);
      const ranked = rankMatches(candidates, titleTerm, clues, authorTerm)
        .filter((h) => {
          if (targetStore === "github") return Boolean(h.origin.repo);
          if (targetStore === "curseforge") return Boolean(h.origin.slug || (h.origin.project && h.origin.project < 0));
          if (targetStore === "nexus") return Boolean(h.origin.project && h.origin.project > 0);
          return true;
        })
        .slice(0, 12);
      setSmartHits(ranked);
      if (!ranked.length) {
        setMessage("No automatic matches found. Try a shorter search term, author filter, or paste a URL.");
      }
    } finally {
      setSmartSearching(false);
    }
  }

  async function associate(directOrigin?: Origin) {
    if (!key) return;
    setBusy(true);
    try {
      let link = directOrigin ? { ...directOrigin } : parsePage(url);
      if (version.trim()) link.version = version.trim();
      // Smart file identification: when linking to a master mod page without an explicit
      // file_id, inspect its file list and automatically bind the matching file download
      // for this mod (e.g. `Dye - Dyed Armor` -> `Dyed Armor`, `Dye_Quests` -> `Quests`).
      if (link.project && !link.file && rawLocalRef) {
        try {
          const detail = await snapshot(link, false);
          if (detail.files && detail.files.length > 0) {
            const matched = matchSingleModToMasterFiles({
              mod: rawLocalRef,
              project: link.project,
              pageTitle: detail.title || modName || "",
              pageAuthor: detail.author || rawLocalRef.author,
              files: detail.files,
              localMods: siblings,
            });
            if (matched && (matched.confidence === "exact" || matched.confidence === "high" || detail.files.length === 1)) {
              const basePage =
                link.project > 0
                  ? "https://www.nexusmods.com/runescapedragonwilds/mods/" + link.project
                  : (detail.page || link.page || "").split("/files")[0];
              link = buildOriginForPageFile({
                project: link.project,
                basePageUrl: basePage,
                slug: link.slug,
                file: matched.file,
                fallbackVersion: link.version || base.version || rawLocalRef.version,
              });
              setFamilyStatus(
                `Matched download “${matched.file.name}” (${matched.file.categoryName}) on master page.`
              );
            }
          }
        } catch {
          // Proceed with page-level link if live file fetch fails
        }
      }
      saveOrigin(key, link);
      refresh((n) => n + 1);
      setEdit(false);
      setUrl("");
      setSmartHits([]);
    } catch (e) {
      setMessage(String(e));
    } finally {
      setBusy(false);
    }
  }

  function bindSpecificFile(chosen: FileOption) {
    if (!key || !project) return;
    const basePage =
      project > 0
        ? "https://www.nexusmods.com/runescapedragonwilds/mods/" + project
        : (card?.page || fallback || "").split("/files")[0];
    const next: Origin = {
      project,
      slug: saved?.slug,
      file: chosen.fileId,
      fileName: chosen.name || chosen.fileName,
      fileCategory: chosen.categoryName,
      version: chosen.version || base.version || saved?.version || undefined,
      page:
        basePage +
        (project > 0
          ? "?tab=files&file_id=" + chosen.fileId
          : "/files/" + chosen.fileId),
    };
    saveOrigin(key, next);
    setPickFile(false);
    refresh((n) => n + 1);
  }

  // Smart Mod Family analysis:
  // 1) Multi-file mod pages (e.g. Dye + optional/misc submods)
  // 2) Multi-folder bundled single downloads (e.g. StainedGlassWalls + StainedGlassWindows)
  const currentLocalRef = useMemo<LocalModRef | null>(() => {
    if (!rawLocalRef) return null;
    return {
      ...rawLocalRef,
      author: card?.author || rawLocalRef.author,
      linkedProject: directProject ?? rawLocalRef.linkedProject ?? null,
      linkedFileId: directFile ?? rawLocalRef.linkedFileId ?? null,
    };
  }, [rawLocalRef, card?.author, directProject, directFile]);

  const familyAnalysis = useMemo(() => {
    if (!project || !card?.files || card.files.length < 2 || !siblings.length) {
      return null;
    }
    return matchFilesToLoadOrder({
      project,
      pageTitle: card.title || modName || "",
      pageAuthor: card.author || base.identity?.author || base.receipt?.author,
      files: card.files,
      localMods: siblings,
      currentModKey: key,
      currentFileId: file ?? null,
    });
  }, [project, card, siblings, key, file, modName, base.identity?.author, base.receipt?.author]);

  // Smart single-file identification within the master mod page for the currently inspected mod
  const autoMatchedFile = useMemo(() => {
    if (!project || !card?.files || !card.files.length || !currentLocalRef) return null;
    if (file && !isInheritedMaster) return null;
    return matchSingleModToMasterFiles({
      mod: currentLocalRef,
      project,
      pageTitle: card.title || modName || "",
      pageAuthor: card.author || base.identity?.author || base.receipt?.author,
      files: card.files,
      localMods: siblings,
    });
  }, [project, card, currentLocalRef, file, isInheritedMaster, modName, base.identity?.author, base.receipt?.author, siblings]);

  function saveInheritedLink(chosenFile?: FileOption) {
    if (!key || !project) return;
    const basePage =
      project > 0
        ? "https://www.nexusmods.com/runescapedragonwilds/mods/" + project
        : (card?.page || fallback || "").split("/files")[0];
    const targetFile = chosenFile ?? autoMatchedFile?.file;
    const next: Origin = targetFile
      ? buildOriginForPageFile({
          project,
          basePageUrl: basePage,
          slug: saved?.slug,
          file: targetFile,
          fallbackVersion: base.version || saved?.version || undefined,
        })
      : {
          project,
          slug: saved?.slug,
          version: base.version || card?.fileVersion || undefined,
          page: basePage,
        };
    saveOrigin(key, next);
    setFamilyStatus(
      targetFile
        ? `Linked “${modName || "Mod"}” → ${targetFile.name} (#${targetFile.fileId}).`
        : `Linked “${modName || "Mod"}” to master mod page.`
    );
    refresh((n) => n + 1);
  }

  const companionFolders = useMemo(() => {
    if (!currentLocalRef || !siblings.length) return [];
    // Exclude siblings already matched to *different* optional files on this same page
    const otherOptionalFileKeys = new Set<string>();
    if (familyAnalysis) {
      for (const m of familyAnalysis.matches) {
        if (m.localMod && m.localMod.key !== currentLocalRef.key && m.file.fileId !== file) {
          otherOptionalFileKeys.add(m.localMod.key);
        }
      }
    }
    return findBundledCompanionFolders({
      currentMod: currentLocalRef,
      localMods: siblings,
      project: project ?? null,
      fileId: file ?? null,
      pageAuthor: card?.author || base.identity?.author || base.receipt?.author,
      excludeKeys: otherOptionalFileKeys,
    });
  }, [currentLocalRef, siblings, familyAnalysis, file, project, card?.author, base.identity?.author, base.receipt?.author]);

  function linkMatchedFile(match: FamilyFileMatch) {
    if (!project || !match.localMod) return;
    const basePage =
      project > 0
        ? "https://www.nexusmods.com/runescapedragonwilds/mods/" + project
        : (card?.page || fallback || "").split("/files")[0];
    const next = buildOriginForPageFile({
      project,
      basePageUrl: basePage,
      slug: saved?.slug,
      file: match.file,
      fallbackVersion: match.localMod.version,
    });
    saveOrigin(match.localMod.key, next);
    setFamilyStatus(`Linked “${match.localMod.name}” → ${match.file.name}.`);
    refresh((n) => n + 1);
  }

  function autoLinkAllMatchedFiles() {
    if (!project) return;
    const basePage =
      project > 0
        ? "https://www.nexusmods.com/runescapedragonwilds/mods/" + project
        : (card?.page || fallback || "").split("/files")[0];
    let count = 0;
    const savedKeys = new Set<string>();
    // Also persist the currently inspected mod if it inherited its master page or lacks a file_id
    if (key && (isInheritedMaster || !file)) {
      const targetFile =
        autoMatchedFile?.file ??
        familyAnalysis?.matches.find((m) => m.localMod?.key === key)?.file;
      if (targetFile) {
        saveOrigin(
          key,
          buildOriginForPageFile({
            project,
            basePageUrl: basePage,
            slug: saved?.slug,
            file: targetFile,
            fallbackVersion: base.version || saved?.version || undefined,
          })
        );
        savedKeys.add(key);
        count++;
      } else if (isInheritedMaster) {
        saveOrigin(key, {
          project,
          slug: saved?.slug,
          version: base.version || card?.fileVersion || undefined,
          page: basePage,
        });
        savedKeys.add(key);
        count++;
      }
    }
    for (const match of familyAnalysis?.unlinkedMatches ?? []) {
      if (!match.localMod || savedKeys.has(match.localMod.key)) continue;
      const next = buildOriginForPageFile({
        project,
        basePageUrl: basePage,
        slug: saved?.slug,
        file: match.file,
        fallbackVersion: match.localMod.version,
      });
      saveOrigin(match.localMod.key, next);
      savedKeys.add(match.localMod.key);
      count++;
    }
    if (count > 0) {
      setFamilyStatus(
        `Smart-linked ${count} mod${count === 1 ? "" : "s"} to their exact downloads on this master page.`
      );
      refresh((n) => n + 1);
    }
  }

  function linkCompanionToSameDownload(target: LocalModRef) {
    const basePage =
      project && project > 0
        ? "https://www.nexusmods.com/runescapedragonwilds/mods/" + project
        : (card?.page || saved?.page || fallback || "").split("/files")[0];
    if (!project && !repo && !basePage) {
      setFamilyStatus("Link this mod's source page first so companion folders share the same page.");
      return;
    }
    const next: Origin = saved
      ? {
          ...saved,
          version: target.version || saved.version,
        }
      : {
          project: project ?? undefined,
          repo: repo ?? undefined,
          file: file ?? undefined,
          fileName: fileName || card?.fileName,
          fileCategory: fileCategory || card?.fileCategory,
          version: target.version || card?.fileVersion || base.version || undefined,
          page:
            repo
              ? "https://github.com/" + repo
              : basePage +
                (project && file
                  ? project > 0
                    ? "?tab=files&file_id=" + file
                    : "/files/" + file
                  : ""),
        };
    saveOrigin(target.key, next);
    setFamilyStatus(`Grouped “${target.name}” with this mod download.`);
    refresh((n) => n + 1);
  }

  function autoLinkAllCompanions() {
    const candidates = companionFolders.filter((c) => c.status === "candidate");
    if (!candidates.length) return;
    for (const c of candidates) {
      linkCompanionToSameDownload(c.mod);
    }
    setFamilyStatus(
      `Grouped ${candidates.length} companion folder${candidates.length === 1 ? "" : "s"} with this mod.`
    );
  }

  const bundledGroupMods: LocalModRef[] = useMemo(() => {
    if (!currentLocalRef) return [];
    const linked = companionFolders.filter((c) => c.status === "bundled").map((c) => c.mod);
    return [currentLocalRef, ...linked];
  }, [currentLocalRef, companionFolders]);

  const ungroupedManualOptions = useMemo(() => {
    if (!currentLocalRef || !siblings.length) return [];
    const taken = new Set<string>([
      currentLocalRef.key,
      ...companionFolders.map((c) => c.mod.key),
    ]);
    return siblings
      .filter((s) => !taken.has(s.key) && (!s.linkedProject || s.linkedProject === project))
      .sort((a, b) => a.name.localeCompare(b.name));
  }, [currentLocalRef, siblings, companionFolders, project]);

  if (!ready) return <p>Reading installation details…</p>;
  const download = fileName || card?.fileName || receipt?.archive;
  const categoryTag = fileCategory || card?.fileCategory;
  const link = card?.page || fallback;

  // Merge local + online requirements (deduped)
  const reqMap = new Map<
    string,
    { name: string; url?: string | null; notes?: string; source: "local" | "online" }
  >();
  for (const r of base.identity?.requires ?? []) {
    const norm = normToken(r);
    if (norm && !reqMap.has(norm)) {
      reqMap.set(norm, { name: r, source: "local" });
    }
  }
  for (const r of syncManifest?.requires ?? []) {
    const norm = normToken(r.name || r.id || "");
    if (!norm) continue;
    const prev = reqMap.get(norm);
    if (!prev) {
      reqMap.set(norm, {
        name: r.name || r.id || "",
        url: r.url,
        notes: r.notes || undefined,
        source: "local",
      });
    } else if (!prev.url && r.url) {
      reqMap.set(norm, { ...prev, url: r.url, notes: prev.notes || r.notes || undefined });
    }
  }
  for (const r of card?.requirements ?? []) {
    const norm = normToken(r.name);
    if (!norm) continue;
    const prev = reqMap.get(norm);
    if (!prev) {
      reqMap.set(norm, {
        name: r.name,
        url: r.url,
        notes: r.notes,
        source: "online",
      });
    } else if (!prev.url && r.url) {
      reqMap.set(norm, { ...prev, url: r.url, notes: prev.notes || r.notes });
    }
  }
  const requirements = [...reqMap.values()];
  const licenseText =
    syncManifest?.legal?.permissionsNotes ||
    base.identity?.license ||
    card?.permissions ||
    card?.license;
  const providerKind: "nexus" | "curseforge" | "github" | undefined = fromGitHub
    ? "github"
    : project
      ? project < 0
        ? "curseforge"
        : "nexus"
      : undefined;
  const directPermissionsUrl =
    fromGitHub && repo
      ? card?.permissionsUrl || "https://github.com/" + repo
      : project && project > 0
        ? buildNexusPermissionsUrl(project)
        : card?.permissionsUrl || link || undefined;
  const sourcePermissionLinks: SourcePermissionsLink[] = [];
  if (directPermissionsUrl) {
    sourcePermissionLinks.push({
      label:
        providerKind === "nexus"
          ? "Permissions on Nexus Mods"
          : providerKind === "curseforge"
            ? "Permissions on CurseForge"
            : providerKind === "github"
              ? "License on GitHub"
              : "Open Source Page",
      url: directPermissionsUrl,
      provider: providerKind ?? "other",
      hint:
        providerKind === "nexus"
          ? "Opens this mod's Description & Permissions tab in Sync's browser and jumps to Permissions and credits"
          : `Opens ${directPermissionsUrl}`,
    });
  }
  const badges = resolveLicenseBadges({
    texts: [
      base.identity?.license,
      card?.license,
      card?.permissions,
      ...legalDocs.map((d) => `${d.title}\n${d.content.slice(0, 600)}`),
    ],
    provider: providerKind,
    permissionsUrl: directPermissionsUrl,
    repo: fromGitHub ? repo ?? undefined : undefined,
  });
  const badgeTone = (tone: LicenseBadge["tone"]) =>
    tone === "emerald"
      ? "border-emerald-400/35 bg-emerald-400/10 text-emerald-200 hover:bg-emerald-400/20"
      : tone === "sky"
        ? "border-sky-400/35 bg-sky-400/10 text-sky-200 hover:bg-sky-400/20"
        : tone === "amber"
          ? "border-amber-300/35 bg-amber-300/10 text-amber-200 hover:bg-amber-300/20"
          : "border-white/15 bg-white/[.04] text-zinc-200 hover:bg-white/[.09]";
  const showSecondPlacard = Boolean(
    licenseText ||
      badges.length > 0 ||
      legalDocs.length > 0 ||
      sourcePermissionLinks.length > 0 ||
      requirements.length > 0 ||
      syncManifest?.legal?.permissions ||
      (syncManifest?.legal?.sharingExceptions?.length ?? 0) > 0
  );
  const rankedFiles = card?.files ? rankFilesForMod(card.files, modName) : [];

  return (
    <div className="space-y-3 text-xs">
      <section className="rounded-xl border border-white/10 bg-white/[.025] overflow-hidden">
        {card?.image && (
          <img
            className="w-full h-32 object-cover"
            alt=""
            src={card.image}
            referrerPolicy="no-referrer"
            onError={(e) => (e.currentTarget.hidden = true)}
          />
        )}
        <div className="p-4 space-y-2">
          <div className="flex justify-between items-center text-amber-200">
            <span className="inline-flex items-center gap-1.5 flex-wrap">
              <span>
                {label || "Source not linked"}
                {project && !fromGitHub ? " · #" + Math.abs(project) : ""}
              </span>
              {isInheritedMaster && inheritedMaster && (
                <span
                  title={inheritedMaster.reason}
                  className="inline-flex items-center gap-1 rounded-md border border-sky-400/35 bg-sky-500/15 px-1.5 py-0.5 text-[10px] font-medium text-sky-200"
                >
                  <Sparkles size={10} />
                  Family master
                </span>
              )}
            </span>
            {label && (
              <button
                type="button"
                title="Refresh metadata"
                aria-label="Refresh metadata"
                onClick={() => setRetry((n) => n + 1)}
              >
                <RefreshCw size={13} />
              </button>
            )}
          </div>
          {isInheritedMaster && inheritedMaster && key && (
            <div className="rounded-lg border border-sky-400/30 bg-sky-500/[.08] p-2.5 space-y-2">
              <div className="flex items-start gap-2">
                <Sparkles size={13} className="text-sky-300 shrink-0 mt-0.5" />
                <div className="min-w-0 flex-1 space-y-0.5">
                  <div className="text-[11px] font-semibold text-sky-100">
                    Showing master mod page via “{inheritedMaster.masterMod.name}”
                  </div>
                  <div className="text-[11px] text-sky-200/80 break-words">
                    {autoMatchedFile ? (
                      <>
                        Detected download:{" "}
                        <strong className="text-white">{autoMatchedFile.file.name}</strong>{" "}
                        <span className="text-sky-200/75">
                          ({autoMatchedFile.file.categoryName} · v{autoMatchedFile.file.version} · #{autoMatchedFile.file.fileId})
                        </span>
                      </>
                    ) : card ? (
                      "Part of this mod family. Save the link or pick its specific file download below."
                    ) : (
                      "Loading master mod page and identifying this mod's file download…"
                    )}
                  </div>
                </div>
              </div>
              <div className="flex flex-wrap gap-1.5">
                <button
                  type="button"
                  onClick={() => saveInheritedLink()}
                  className="inline-flex h-7 items-center gap-1.5 rounded-lg border border-amber-300/45 bg-amber-400/15 hover:bg-amber-400/25 px-2.5 text-[11px] font-semibold text-amber-100 transition-colors"
                >
                  <Link2 size={11.5} />
                  {autoMatchedFile ? "Save link to this file" : "Save link to master"}
                </button>
                {familyAnalysis && (familyAnalysis.unlinkedMatches.length > 0 || isInheritedMaster) && (
                  <button
                    type="button"
                    onClick={autoLinkAllMatchedFiles}
                    className="inline-flex h-7 items-center gap-1.5 rounded-lg border border-emerald-400/40 bg-emerald-500/15 hover:bg-emerald-500/25 px-2.5 text-[11px] font-semibold text-emerald-100 transition-colors"
                  >
                    <Sparkles size={11.5} />
                    Smart link family ({familyAnalysis.unlinkedMatches.length + (isInheritedMaster ? 1 : 0)})
                  </button>
                )}
              </div>
            </div>
          )}
          {!isInheritedMaster && !file && autoMatchedFile && key && project && (card?.files?.length ?? 0) > 1 && (
            <div className="rounded-lg border border-amber-300/25 bg-amber-400/[.07] px-2.5 py-2 flex flex-wrap items-center justify-between gap-2">
              <div className="min-w-0 flex-1 text-[11px] text-amber-100">
                <span className="text-amber-300 font-medium">Detected file:</span>{" "}
                <strong className="break-words">{autoMatchedFile.file.name}</strong>{" "}
                <span className="text-zinc-400">
                  ({autoMatchedFile.file.categoryName} · v{autoMatchedFile.file.version})
                </span>
              </div>
              <button
                type="button"
                onClick={() => bindSpecificFile(autoMatchedFile.file)}
                className="inline-flex h-7 items-center gap-1 rounded-md border border-amber-300/40 bg-amber-400/15 hover:bg-amber-400/25 px-2 text-[11px] font-semibold text-amber-100 shrink-0"
              >
                <FileArchive size={11} />
                Bind file
              </button>
            </div>
          )}
          {card && (
            <>
              <h3 className="text-sm font-semibold break-words">{card.title}</h3>
              <p className="text-zinc-400">
                {[card.author, card.category].filter(Boolean).join(" · ")}
              </p>
              <p className="leading-relaxed break-words">{card.summary}</p>
            </>
          )}
          {download && (
            <div className="rounded-lg p-2 bg-black/25 break-all select-text space-y-0.5">
              <div className="flex items-center gap-1.5 flex-wrap">
                <span className="font-medium text-zinc-200">{download}</span>
                {categoryTag && (
                  <span className="rounded bg-white/10 px-1.5 py-0.5 text-[10px] uppercase tracking-wide text-amber-200">
                    {categoryTag}
                  </span>
                )}
              </div>
              <p className="text-zinc-400">
                {[
                  receipt?.version || card?.fileVersion || saved?.version,
                  fromGitHub ? saved?.tag : file ? "File #" + file : null,
                ]
                  .filter(Boolean)
                  .join(" · ")}
              </p>
            </div>
          )}
          <div className="flex gap-1.5 flex-wrap items-center">
            {link && (
              <button
                className={btn}
                type="button"
                onClick={() => void openLink(link)}
              >
                <ExternalLink size={13} />
                Open {file && !fromGitHub ? "file" : "source"}
              </button>
            )}
            <button
              className="inline-flex h-8 items-center gap-1 rounded-lg px-2.5 border border-rose-500/25 bg-rose-500/10 hover:bg-rose-500/20 text-rose-300 text-xs font-medium whitespace-nowrap transition-colors"
              type="button"
              onClick={() => {
                setReportCategory("copyright");
                setReportModalOpen(true);
              }}
              title="Report for copyright, stolen assets, inappropriate content, or malware"
            >
              <Flag size={12.5} />
              Report
            </button>
            {key && !fromGitHub && !!project && rankedFiles.length > 1 && (
              <button
                className={
                  btn +
                  (pickFile ? " border-amber-300/40 text-amber-200" : "")
                }
                type="button"
                onClick={() => {
                  setPickFile((v) => !v);
                  setEdit(false);
                }}
              >
                <FileArchive size={13} />
                {file ? "Change file" : "Bind file (Opt/Misc)"}
              </button>
            )}
            {key && !edit && (
              <button
                className={btn}
                type="button"
                onClick={() => {
                  setEdit(true);
                  setPickFile(false);
                  setUrl(saved?.page || fallback || "");
                  const detectedAuthor =
                    base.identity?.author ||
                    extractMatchClues({
                      name: modName || base.identity?.name || "",
                      identity: base.identity,
                    }).inferredAuthor ||
                    "";
                  setSmartAuthor(detectedAuthor);
                  setSmartHits([]);
                  setMessage("");
                }}
              >
                <Link2 size={13} />
                {saved || project ? "Edit link" : "Link source"}
              </button>
            )}
          </div>
          {pickFile && rankedFiles.length > 0 && (
            <div className="rounded-lg border border-white/10 bg-black/30 p-2.5 space-y-2">
              <div className="flex items-center justify-between gap-2">
                <span className="font-medium text-zinc-200">
                  Attach specific download (Main / Optional / Misc)
                </span>
                <button
                  type="button"
                  className="text-zinc-400 hover:text-zinc-200"
                  onClick={() => setPickFile(false)}
                >
                  Close
                </button>
              </div>
              <div className="max-h-48 overflow-y-auto divide-y divide-white/[.07]">
                {rankedFiles.map((f) => {
                  const selected = f.fileId === file;
                  return (
                    <button
                      key={f.fileId}
                      type="button"
                      onClick={() => bindSpecificFile(f)}
                      className={
                        "w-full text-left py-2 px-1.5 rounded flex items-center justify-between gap-2 hover:bg-white/5 " +
                        (selected ? "bg-amber-300/10 text-amber-100" : "")
                      }
                    >
                      <div className="min-w-0 flex-1">
                        <div className="font-medium break-words">
                          {f.name}
                        </div>
                        <div className="text-[11px] text-zinc-400">
                          {f.categoryName} · v{f.version} · #{f.fileId}
                          {f.uploadedAt ? ` · ${formatModTimestamp(f.uploadedAt)}` : ""}
                        </div>
                      </div>
                      <span className="shrink-0 text-[11px] text-amber-200">
                        {selected ? "Linked" : "Bind"}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
          )}
          {edit && key && (
            <div className="space-y-2.5 pt-1">
              <div className="rounded-lg border border-white/10 bg-black/25 p-2.5 space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-[11px] font-medium text-zinc-200 inline-flex items-center gap-1.5">
                    <Sparkles size={12} className="text-amber-300" /> Search Nexus, CurseForge &amp; GitHub
                  </span>
                  <div className="inline-flex items-center rounded-md border border-white/10 bg-black/40 p-0.5 text-[10px]">
                    {(
                      [
                        { id: "all" as const, label: "All" },
                        { id: "nexus" as const, label: "Nexus" },
                        { id: "curseforge" as const, label: "CurseForge" },
                        { id: "github" as const, label: "GitHub" },
                      ]
                    ).map((opt) => (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => {
                          setSmartStore(opt.id);
                          if (smartHits.length > 0) {
                            void runSmartFind({ store: opt.id });
                          }
                        }}
                        className={`rounded px-2 py-0.5 font-medium transition-colors ${
                          smartStore === opt.id
                            ? "bg-amber-400/20 text-amber-100"
                            : "text-zinc-400 hover:text-zinc-200"
                        }`}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>
                </div>
                <div className="grid sm:grid-cols-[1fr_1fr_auto] gap-1.5">
                  <div className="relative flex items-center">
                    <Search size={12} className="text-zinc-500 absolute left-2.5 pointer-events-none" />
                    <input
                      className="w-full pl-7 pr-2.5 py-1.5 bg-black/30 border border-white/10 rounded-lg text-[11px] text-zinc-100 placeholder:text-zinc-500"
                      placeholder={modName || "Mod name or keywords…"}
                      value={smartQuery}
                      onChange={(e) => setSmartQuery(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") {
                          e.preventDefault();
                          void runSmartFind();
                        }
                      }}
                    />
                  </div>
                  <div className="relative flex items-center">
                    <User size={12} className="text-zinc-500 absolute left-2.5 pointer-events-none" />
                    <input
                      className="w-full pl-7 pr-2.5 py-1.5 bg-black/30 border border-white/10 rounded-lg text-[11px] text-zinc-100 placeholder:text-zinc-500"
                      placeholder="Author filter (e.g. J4S)…"
                      value={smartAuthor}
                      onChange={(e) => setSmartAuthor(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") {
                          e.preventDefault();
                          void runSmartFind();
                        }
                      }}
                    />
                  </div>
                  <button
                    type="button"
                    disabled={smartSearching}
                    onClick={() => void runSmartFind()}
                    className={btn + " !py-1.5 !px-2.5 text-amber-200 justify-center"}
                  >
                    {smartSearching ? (
                      <Loader2 size={12} className="animate-spin" />
                    ) : (
                      <Search size={12} />
                    )}
                    {smartSearching ? "Searching…" : "Search"}
                  </button>
                </div>
                {smartHits.length > 0 && (
                  <div className="max-h-44 overflow-y-auto divide-y divide-white/[.07] pt-1">
                    {smartHits.map((h) => (
                      <div
                        key={h.origin.page}
                        className="py-1.5 flex items-center justify-between gap-2"
                      >
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-1.5">
                            <ProviderBadge
                              provider={
                                h.origin.repo
                                  ? "github"
                                  : h.origin.slug || (h.origin.project && h.origin.project < 0)
                                    ? "curseforge"
                                    : "nexus"
                              }
                              iconOnly
                            />
                            <span className="font-medium text-zinc-100 truncate" title={h.title}>
                              {h.title}
                            </span>
                            {h.version && (
                              <span className="text-[10px] font-mono text-zinc-500 shrink-0">
                                v{h.version}
                              </span>
                            )}
                          </div>
                          <div className="text-[10px] text-zinc-400 flex flex-wrap items-center gap-1 mt-0.5">
                            {h.author && (
                              <button
                                type="button"
                                onClick={() => {
                                  setSmartAuthor(h.author!);
                                  void runSmartFind({ author: h.author! });
                                }}
                                title={`Filter by author ${h.author}`}
                                className="hover:text-amber-300 underline decoration-zinc-700"
                              >
                                By: {h.author}
                              </button>
                            )}
                            {h.confidence === "high" && (
                              <span className="rounded bg-emerald-400/15 px-1 text-emerald-200">
                                High
                              </span>
                            )}
                            {h.reasons.slice(0, 2).map((r) => (
                              <span
                                key={r}
                                className="rounded bg-white/[0.06] px-1 text-zinc-300"
                              >
                                {r}
                              </span>
                            ))}
                          </div>
                        </div>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void associate(h.origin)}
                          className={btn + " !py-1 !px-2 text-amber-200 shrink-0"}
                        >
                          Link
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <label className="block">
                Or paste Nexus Mods, CurseForge or GitHub URL
                <input
                  autoFocus
                  className="block mt-1 w-full p-2 bg-black/30 border border-white/10 rounded-lg"
                  placeholder="https://…"
                  value={url}
                  onChange={(e) => setUrl(e.target.value)}
                />
              </label>
              {!base.version && !base.identity?.version && (
                <input
                  className="w-full p-2 bg-black/30 rounded-lg"
                  placeholder="Installed version (optional)"
                  value={version}
                  onChange={(e) => setVersion(e.target.value)}
                />
              )}
              <p className="text-zinc-400">
                Saved locally for this copy. The mod files stay unchanged.
              </p>
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  className={btn + " text-amber-200"}
                  disabled={busy || !url.trim()}
                  onClick={() => void associate()}
                >
                  Save source
                </button>
                <button
                  type="button"
                  className={btn}
                  disabled={busy}
                  onClick={() => setEdit(false)}
                >
                  Cancel
                </button>
                {saved && (
                  <button
                    type="button"
                    className={btn}
                    disabled={busy}
                    onClick={() => {
                      saveOrigin(key);
                      refresh((n) => n + 1);
                      setEdit(false);
                    }}
                  >
                    Remove link
                  </button>
                )}
              </div>
            </div>
          )}
          {message && (
            <p role="status" className="text-amber-200 break-words">
              {message}
            </p>
          )}
        </div>
      </section>

      {/* Mod Family: Counterpart Optional Downloads & Multi-Folder Companion Bundles */}
      {((familyAnalysis && familyAnalysis.matches.length > 1) ||
        companionFolders.length > 0 ||
        (Boolean(project || repo) && ungroupedManualOptions.length > 0)) && (
        <section
          aria-label="Mod family and companion folders"
          className="rounded-xl border border-white/10 bg-white/[.02] p-4 space-y-3"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-zinc-200 font-semibold">
              <Layers size={14} className="text-amber-300 shrink-0" />
              <span>Mod Family &amp; Companion Folders</span>
            </div>
            {familyAnalysis && (
              <span className="text-[11px] text-zinc-400">
                {familyAnalysis.inLoadOrderCount}/{familyAnalysis.matches.length} downloads in load order
              </span>
            )}
          </div>

          {familyStatus && (
            <p role="status" className="text-[11px] text-emerald-300 break-words">
              {familyStatus}
            </p>
          )}

          {/* 1. Multi-File Page Counterparts (e.g. Dye Core + Optional/Misc submods) */}
          {familyAnalysis && familyAnalysis.matches.length > 1 && (
            <div className="space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="text-[11px] uppercase tracking-wider text-zinc-400">
                  Downloads on this mod page
                </div>
                {familyAnalysis && (familyAnalysis.unlinkedMatches.length > 0 || isInheritedMaster) && (
                  <button
                    type="button"
                    onClick={autoLinkAllMatchedFiles}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-amber-400/40 bg-amber-500/15 hover:bg-amber-500/25 px-2.5 py-1 text-[11px] font-semibold text-amber-200 transition-colors"
                  >
                    <Sparkles size={11} />
                    Smart link all ({familyAnalysis.unlinkedMatches.length + (isInheritedMaster ? 1 : 0)})
                  </button>
                )}
              </div>

              <ul className="space-y-1.5">
                {familyAnalysis.matches
                  .filter((m) => m.status !== "missing")
                  .map((m) => {
                    const isCurrent = m.status === "current";
                    const isLinked = m.status === "linked";
                    const fileUrl =
                      project && project > 0
                        ? `https://www.nexusmods.com/runescapedragonwilds/mods/${project}?tab=files&file_id=${m.file.fileId}`
                        : (card?.page || fallback || "").split("/files")[0] +
                          `/files/${m.file.fileId}`;
                    return (
                      <li
                        key={m.file.fileId}
                        className={
                          "flex items-center justify-between gap-2 rounded-lg border px-2.5 py-2 " +
                          (isCurrent
                            ? "border-amber-400/35 bg-amber-500/10 text-amber-100"
                            : isLinked
                            ? "border-emerald-400/30 bg-emerald-500/[.07] text-emerald-100"
                            : "border-sky-400/35 bg-sky-500/10 text-sky-100")
                        }
                      >
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-1.5 flex-wrap">
                            <span className="font-medium truncate">
                              {m.localMod?.name || m.file.name}
                            </span>
                            <span className="px-1.5 py-0.2 rounded bg-black/30 text-[10px] text-zinc-300">
                              {m.file.categoryName}
                            </span>
                          </div>
                          <div className="text-[11px] text-zinc-400 truncate mt-0.5">
                            {m.file.name} · v{m.file.version}
                            {m.reason && !isCurrent ? ` · ${m.reason}` : ""}
                          </div>
                        </div>
                        <div className="flex items-center gap-1.5 shrink-0">
                          {isCurrent ? (
                            <span className="text-[10px] font-semibold text-amber-200">
                              Viewing
                            </span>
                          ) : isLinked ? (
                            <span className="inline-flex items-center gap-1 text-[10px] font-medium text-emerald-300">
                              <CheckCircle2 size={12} /> Linked
                            </span>
                          ) : (
                            <button
                              type="button"
                              onClick={() => linkMatchedFile(m)}
                              className="inline-flex items-center gap-1 rounded-md border border-amber-300/40 bg-amber-500/15 hover:bg-amber-500/25 px-2 py-1 text-[11px] font-semibold text-amber-200"
                            >
                              <Link2 size={11} /> Link
                            </button>
                          )}
                          <button
                            type="button"
                            title={`Open ${m.file.name} online`}
                            onClick={() => void openLink(fileUrl)}
                            className="p-1 rounded hover:bg-white/10 text-zinc-300"
                          >
                            <ExternalLink size={11} />
                          </button>
                        </div>
                      </li>
                    );
                  })}
              </ul>

              {familyAnalysis.missingFiles.length > 0 && (
                <details className="rounded-lg border border-white/[.07] bg-black/20 px-2.5 py-2">
                  <summary className="cursor-pointer text-[11px] text-zinc-400 hover:text-zinc-200">
                    Other optional / misc downloads on this page ({familyAnalysis.missingFiles.length} not installed)
                  </summary>
                  <ul className="mt-2 space-y-1.5">
                    {familyAnalysis.missingFiles.slice(0, 16).map((m) => {
                      const fileUrl =
                        project && project > 0
                          ? `https://www.nexusmods.com/runescapedragonwilds/mods/${project}?tab=files&file_id=${m.file.fileId}`
                          : (card?.page || fallback || "").split("/files")[0] +
                            `/files/${m.file.fileId}`;
                      return (
                        <li
                          key={m.file.fileId}
                          className="flex items-center justify-between gap-2 text-[11px] text-zinc-300"
                        >
                          <div className="min-w-0 flex-1">
                            <span className="truncate block">{m.file.name}</span>
                            <span className="text-[10px] text-zinc-500">
                              {m.file.categoryName} · v{m.file.version}
                            </span>
                          </div>
                          <button
                            type="button"
                            onClick={() => void openLink(fileUrl)}
                            className="inline-flex items-center gap-1 rounded border border-white/10 px-2 py-0.5 text-[10px] text-zinc-300 hover:bg-white/10 shrink-0"
                          >
                            <ExternalLink size={10} /> Open
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                </details>
              )}
            </div>
          )}

          {/* 2. Multi-Folder Companion Bundles (e.g. StainedGlassWalls + StainedGlassWindows) */}
          {(companionFolders.length > 0 || (Boolean(project || repo) && ungroupedManualOptions.length > 0)) && (
            <div className="space-y-2 pt-1 border-t border-white/[.07]">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="text-[11px] uppercase tracking-wider text-zinc-400 flex items-center gap-1.5">
                  <FolderGit2 size={12} className="text-sky-300" />
                  <span>Bundled / same-mod folders ({bundledGroupMods.length})</span>
                </div>
                {companionFolders.some((c) => c.status === "candidate") && Boolean(project || repo) && (
                  <button
                    type="button"
                    onClick={autoLinkAllCompanions}
                    className="inline-flex items-center gap-1 rounded-md border border-sky-400/35 bg-sky-500/15 hover:bg-sky-500/25 px-2 py-0.5 text-[11px] font-medium text-sky-200"
                  >
                    <Sparkles size={11} />
                    Group detected ({companionFolders.filter((c) => c.status === "candidate").length})
                  </button>
                )}
              </div>

              {companionFolders.length > 0 && (
                <ul className="space-y-1.5">
                  {companionFolders.map((c) => {
                    const bundled = c.status === "bundled";
                    return (
                      <li
                        key={c.mod.key}
                        className={
                          "flex items-center justify-between gap-2 rounded-lg border px-2.5 py-2 " +
                          (bundled
                            ? "border-emerald-400/30 bg-emerald-500/[.07] text-emerald-100"
                            : "border-white/10 bg-black/25 text-zinc-200")
                        }
                      >
                        <div className="min-w-0 flex-1">
                          <div className="font-medium truncate">{c.mod.name}</div>
                          <div className="text-[10.5px] text-zinc-400 truncate">
                            {c.mod.folderName ? `${c.mod.folderName} · ` : ""}
                            {c.reason}
                          </div>
                        </div>
                        <div className="flex items-center gap-1.5 shrink-0">
                          {bundled ? (
                            <button
                              type="button"
                              title="Unlink companion folder from this bundle"
                              onClick={() => {
                                saveOrigin(c.mod.key);
                                setFamilyStatus(`Unlinked “${c.mod.name}” from this bundle.`);
                                refresh((n) => n + 1);
                              }}
                              className="inline-flex items-center gap-1 rounded border border-white/10 px-2 py-0.5 text-[10px] text-zinc-300 hover:bg-white/10"
                            >
                              <Unlink size={10} /> Unlink
                            </button>
                          ) : (
                            <button
                              type="button"
                              onClick={() => linkCompanionToSameDownload(c.mod)}
                              className="inline-flex items-center gap-1 rounded border border-sky-400/35 bg-sky-500/15 hover:bg-sky-500/25 px-2 py-0.5 text-[10px] font-medium text-sky-200"
                            >
                              <Link2 size={10} /> Group
                            </button>
                          )}
                        </div>
                      </li>
                    );
                  })}
                </ul>
              )}

              {/* Clean Family Actions when 2+ folders belong to the same bundled mod */}
              {bundledGroupMods.length > 1 && (onToggleMods || onUninstallMods) && (
                <div className="flex flex-wrap gap-1.5 pt-1">
                  {onToggleMods && (
                    <>
                      <button
                        type="button"
                        disabled={familyBusy}
                        onClick={async () => {
                          setFamilyBusy(true);
                          try {
                            await onToggleMods(bundledGroupMods, true);
                          } finally {
                            setFamilyBusy(false);
                          }
                        }}
                        className={btn + " !py-1 !px-2 text-[11px] text-emerald-200"}
                      >
                        <Power size={11} /> Enable all ({bundledGroupMods.length})
                      </button>
                      <button
                        type="button"
                        disabled={familyBusy}
                        onClick={async () => {
                          setFamilyBusy(true);
                          try {
                            await onToggleMods(bundledGroupMods, false);
                          } finally {
                            setFamilyBusy(false);
                          }
                        }}
                        className={btn + " !py-1 !px-2 text-[11px]"}
                      >
                        <Power size={11} /> Disable all
                      </button>
                    </>
                  )}
                  {onUninstallMods && (
                    <button
                      type="button"
                      disabled={familyBusy}
                      onClick={async () => {
                        setFamilyBusy(true);
                        try {
                          await onUninstallMods(bundledGroupMods);
                        } finally {
                          setFamilyBusy(false);
                        }
                      }}
                      className={btn + " !py-1 !px-2 text-[11px] border-rose-400/35 text-rose-200 hover:bg-rose-500/15"}
                    >
                      <Trash2 size={11} /> Clean uninstall all ({bundledGroupMods.length})
                    </button>
                  )}
                </div>
              )}

              {/* Manual companion picker for multi-folder mods with distinct folder names */}
              {Boolean(project || repo) && ungroupedManualOptions.length > 0 && (
                <div className="flex items-center gap-1.5 pt-1">
                  <select
                    aria-label="Group another folder with this mod"
                    value={addCompanionKey}
                    onChange={(e) => setAddCompanionKey(e.target.value)}
                    className="flex-1 min-w-0 rounded-lg border border-white/10 bg-black/30 px-2 py-1 text-[11px] text-zinc-200"
                  >
                    <option value="">Group another folder from load order…</option>
                    {ungroupedManualOptions.map((opt) => (
                      <option key={opt.key} value={opt.key}>
                        {opt.name}
                        {opt.folderName && opt.folderName !== opt.name ? ` (${opt.folderName})` : ""}
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    disabled={!addCompanionKey}
                    onClick={() => {
                      const found = ungroupedManualOptions.find((o) => o.key === addCompanionKey);
                      if (found) {
                        linkCompanionToSameDownload(found);
                        setAddCompanionKey("");
                      }
                    }}
                    className={btn + " !py-1 !px-2 text-[11px] shrink-0"}
                  >
                    <Plus size={11} /> Group
                  </button>
                </div>
              )}
            </div>
          )}
        </section>
      )}

      {/* Second placard: Permissions / License / Credits & Required Files */}
      {showSecondPlacard && (
        <section
          aria-label="Permissions, credits and required files"
          className="rounded-xl border border-white/10 bg-white/[.02] p-4 space-y-3"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-zinc-200 font-semibold">
              <ShieldCheck size={14} className="text-amber-200 shrink-0" />
              <span>Permissions, Credits &amp; Requirements</span>
            </div>
            <button
              type="button"
              onClick={() => {
                setLegalInitialTab(undefined);
                setLegalInitialDocIndex(0);
                setLegalModalOpen(true);
              }}
              className="inline-flex items-center gap-1.5 rounded-lg border border-amber-400/40 bg-amber-500/15 hover:bg-amber-500/25 px-2.5 py-1 text-[11px] font-semibold text-amber-200 transition-colors"
            >
              <ScrollText size={12} />
              <span>
                Licenses &amp; Credits
                {legalDocs.length > 0 ? ` (${legalDocs.length})` : ""}
              </span>
            </button>
          </div>

          {(badges.length > 0 ||
            licenseText ||
            legalDocs.length > 0 ||
            syncManifest?.legal?.permissions ||
            (syncManifest?.legal?.sharingExceptions?.length ?? 0) > 0) && (
            <div className="space-y-2">
              <div className="text-[11px] uppercase tracking-wider text-zinc-400">
                License, Permissions &amp; Credits
              </div>
              {syncManifest?.legal?.permissions && (
                <div className="flex flex-wrap gap-1.5">
                  {syncManifest.legal.licenseName && (
                    <span className="inline-flex items-center gap-1 rounded-md border border-amber-400/35 bg-amber-500/15 px-2 py-0.5 text-[11px] font-semibold text-amber-200">
                      {syncManifest.legal.licenseName}
                    </span>
                  )}
                  {(
                    [
                      ["Server Sync", syncManifest.legal.permissions.serverSync],
                      ["Collections", syncManifest.legal.permissions.collections],
                      ["Re-upload", syncManifest.legal.permissions.reupload],
                      ["Modify", syncManifest.legal.permissions.modify],
                    ] as const
                  ).map(([lbl, st]) => (
                    <span
                      key={lbl}
                      className={`inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-[10.5px] font-medium ${
                        st === "allowed"
                          ? "border-emerald-400/35 bg-emerald-500/10 text-emerald-200"
                          : st === "ask"
                            ? "border-amber-400/35 bg-amber-500/10 text-amber-200"
                            : "border-rose-400/35 bg-rose-500/10 text-rose-200"
                      }`}
                    >
                      {lbl}: {permissionStateLabel(st)}
                    </span>
                  ))}
                  {(syncManifest.legal.sharingExceptions?.length ?? 0) > 0 && (
                    <button
                      type="button"
                      onClick={() => {
                        setLegalInitialTab("overview");
                        setLegalModalOpen(true);
                      }}
                      className="inline-flex items-center gap-1 rounded-md border border-sky-400/35 bg-sky-500/15 hover:bg-sky-500/25 px-2 py-0.5 text-[10.5px] font-medium text-sky-200 transition-colors"
                    >
                      +{syncManifest.legal.sharingExceptions!.length} sharing exception
                      {syncManifest.legal.sharingExceptions!.length === 1 ? "" : "s"}
                    </button>
                  )}
                </div>
              )}
              {badges.length > 0 && (
                <div className="flex flex-wrap gap-1.5">
                  {badges.map((b) => (
                    <button
                      key={b.id}
                      type="button"
                      title={b.title}
                      onClick={() => void openLink(b.url)}
                      className={
                        "inline-flex items-center gap-1 rounded-md border px-2 py-1 text-[11px] font-medium transition-colors " +
                        badgeTone(b.tone)
                      }
                    >
                      <span>{b.label}</span>
                      <ExternalLink size={10} />
                    </button>
                  ))}
                </div>
              )}
              {legalDocs.length > 0 && (
                <div className="flex flex-wrap gap-1.5">
                  {legalDocs.map((doc, idx) => (
                    <button
                      key={doc.relativePath}
                      type="button"
                      onClick={() => {
                        setLegalInitialTab("files");
                        setLegalInitialDocIndex(idx);
                        setLegalModalOpen(true);
                      }}
                      title={`View ${doc.relativePath} in Licenses & Credits popup`}
                      className="inline-flex items-center gap-1 rounded-md border border-sky-400/30 bg-sky-500/10 hover:bg-sky-500/20 px-2 py-1 text-[11px] text-sky-200 transition-colors"
                    >
                      <FileText size={10} />
                      <span className="font-mono">{doc.filename}</span>
                    </button>
                  ))}
                </div>
              )}
              {licenseText && (
                <p className="rounded-lg border border-white/[.07] bg-black/25 p-2.5 leading-relaxed text-zinc-300 break-words line-clamp-3">
                  {licenseText}
                </p>
              )}
            </div>
          )}

          {requirements.length > 0 && (
            <div className="space-y-1.5">
              <div className="flex items-center justify-between text-[11px] uppercase tracking-wider text-zinc-400">
                <span>Required files</span>
                <span className="normal-case text-zinc-400">
                  {
                    requirements.filter((r) =>
                      matchesLoadOrder(r.name, loadOrder)
                    ).length
                  }
                  /{requirements.length} in load order
                </span>
              </div>
              <ul className="space-y-1.5">
                {requirements.map((req) => {
                  const present = matchesLoadOrder(req.name, loadOrder);
                  return (
                    <li
                      key={req.name}
                      className={
                        "flex items-center justify-between gap-2 rounded-lg border px-2.5 py-2 " +
                        (present
                          ? "border-emerald-400/35 bg-emerald-400/10 text-emerald-200"
                          : "border-white/10 bg-black/20 text-zinc-300")
                      }
                    >
                      <div className="flex items-center gap-2 min-w-0">
                        {present ? (
                          <CheckCircle2
                            size={14}
                            className="shrink-0 text-emerald-300"
                          />
                        ) : (
                          <Circle
                            size={13}
                            className="shrink-0 text-amber-300/75"
                          />
                        )}
                        <div className="min-w-0">
                          <div className="font-medium break-words">
                            {req.name}
                          </div>
                          {req.notes && (
                            <div className="text-[11px] text-zinc-400 break-words">
                              {req.notes}
                            </div>
                          )}
                        </div>
                      </div>
                      <div className="flex items-center gap-1.5 shrink-0">
                        <span
                          className={
                            "text-[10px] font-medium " +
                            (present ? "text-emerald-300" : "text-amber-200/90")
                          }
                        >
                          {present ? "In load order" : "Missing"}
                        </span>
                        {req.url && (
                          <button
                            type="button"
                            title={"Open " + req.name}
                            onClick={() => void openLink(req.url!)}
                            className="p-1 rounded hover:bg-white/10 text-zinc-300"
                          >
                            <ExternalLink size={12} />
                          </button>
                        )}
                      </div>
                    </li>
                  );
                })}
              </ul>
            </div>
          )}
        </section>
      )}
      <PermissionsCreditsModal
        open={legalModalOpen}
        onClose={() => setLegalModalOpen(false)}
        modName={card?.title || modName || "Installed Mod"}
        author={card?.author || base.identity?.author || base.receipt?.author}
        badges={badges}
        licenseSummary={base.identity?.license || card?.license}
        permissionsText={card?.permissions}
        creditsText={card?.credits}
        usageText={card?.usage}
        legalDocs={legalDocs}
        sourceLinks={sourcePermissionLinks}
        syncManifest={syncManifest}
        initialTab={legalInitialTab}
        initialDocIndex={legalInitialDocIndex}
      />
      {reportModalOpen && (
        <ReportModModal
          initialCategory={reportCategory}
          mod={{
            modName: card?.title || modName || "Installed Mod",
            author: card?.author || base.identity?.author || base.receipt?.author,
            version: receipt?.version || card?.fileVersion || saved?.version || base.version,
            nexusModId: project && project > 0 ? project : null,
            nexusUrl:
              project && project > 0
                ? `https://www.nexusmods.com/runescapedragonwilds/mods/${project}`
                : null,
            curseforgeModId: project && project < 0 ? -project : null,
            curseforgeUrl:
              project && project < 0 ? card?.page || fallback || link : null,
            githubRepo: repo || null,
            githubUrl: repo ? `https://github.com/${repo}` : null,
            pageUrl: link || card?.page || fallback || null,
          }}
          onClose={() => setReportModalOpen(false)}
        />
      )}
    </div>
  );
}
