import { useSyncExternalStore } from "react";
import { resolvePreferredChannel } from "./updateChannelPolicy.ts";
import type {
  ArchiveInspection,
  InstallPayload,
  ModRecord,
  NexusModCard,
  NexusModFile,
} from "../types";

function cardProjectIds(card: NexusModCard): number[] {
  const cf = card.modId < 0 ? -card.modId : card.curseforgeModId;
  return [...(card.modId > 0 ? [card.modId] : []), ...(cf && cf > 0 ? [-cf] : [])];
}

export type DownloadQueueStatus =
  | "queued"
  | "resolving"
  | "downloading"
  | "installing"
  | "needs_review"
  | "needs_manual"
  | "installed"
  | "error"
  | "skipped";

export type DownloadQueueInstallMode = "auto" | "review";

export interface DownloadQueueItem {
  id: string;
  /** Positive = Nexus Mods ID, Negative = CurseForge project ID */
  project: number;
  provider: "nexus" | "curseforge";
  /** Alternate storefront project ID when the mod is published on both Nexus & CurseForge. */
  alternateProject?: number | null;
  alternatePageUrl?: string | null;
  channelReason?: string | null;
  modName: string;
  author?: string;
  version?: string;
  pictureUrl?: string | null;
  pageUrl: string;
  fileId: number | null;
  fileName?: string;
  fileDisplayName?: string;
  sizeBytes?: number | null;
  availableFiles?: NexusModFile[];
  status: DownloadQueueStatus;
  detail?: string;
  addedAt: number;
}

interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

const STORAGE_KEY = "dw_download_queue_v1";
const CHANGE_EVENT = "sync-download-queue-changed";

let cachedRaw: string | null | undefined = undefined;
let cachedList: DownloadQueueItem[] = [];

function defaultStorage(): StorageLike | null {
  try {
    return typeof localStorage !== "undefined" ? localStorage : null;
  } catch {
    return null;
  }
}

function normalizeStatusOnLoad(raw: unknown): DownloadQueueStatus {
  const s = String(raw || "queued");
  // Reset any in-flight statuses from a closed session cleanly back to queued
  if (s === "resolving" || s === "downloading" || s === "installing" || s === "needs_review") {
    return "queued";
  }
  if (
    s === "queued" ||
    s === "needs_manual" ||
    s === "installed" ||
    s === "error" ||
    s === "skipped"
  ) {
    return s;
  }
  return "queued";
}

export function loadDownloadQueue(storage?: StorageLike | null): DownloadQueueItem[] {
  const st = storage !== undefined ? storage : defaultStorage();
  const raw = st ? st.getItem(STORAGE_KEY) : null;
  if (storage === undefined && raw === cachedRaw) return cachedList;
  if (!raw) {
    if (storage === undefined) {
      cachedRaw = raw;
      cachedList = [];
    }
    return [];
  }
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const normalized: DownloadQueueItem[] = parsed
      .filter(
        (x): x is Record<string, unknown> =>
          Boolean(x && typeof x === "object" && typeof (x as Record<string, unknown>).id === "string")
      )
      .map((x) => {
        const project = Number(x.project) || 0;
        return {
          id: String(x.id),
          project,
          provider: (project < 0 ? "curseforge" : "nexus") as "nexus" | "curseforge",
          alternateProject:
            typeof x.alternateProject === "number" && x.alternateProject !== 0
              ? x.alternateProject
              : null,
          alternatePageUrl:
            typeof x.alternatePageUrl === "string" ? x.alternatePageUrl : null,
          channelReason:
            typeof x.channelReason === "string" ? x.channelReason : null,
          modName: String(x.modName || "Mod"),
          author: typeof x.author === "string" ? x.author : undefined,
          version: typeof x.version === "string" ? x.version : undefined,
          pictureUrl: typeof x.pictureUrl === "string" ? x.pictureUrl : null,
          pageUrl: String(x.pageUrl || ""),
          fileId: typeof x.fileId === "number" && x.fileId > 0 ? x.fileId : null,
          fileName: typeof x.fileName === "string" ? x.fileName : undefined,
          fileDisplayName: typeof x.fileDisplayName === "string" ? x.fileDisplayName : undefined,
          sizeBytes: typeof x.sizeBytes === "number" && x.sizeBytes > 0 ? x.sizeBytes : null,
          availableFiles: Array.isArray(x.availableFiles)
            ? (x.availableFiles as NexusModFile[])
            : undefined,
          status: normalizeStatusOnLoad(x.status),
          detail: typeof x.detail === "string" ? x.detail : undefined,
          addedAt: typeof x.addedAt === "number" ? x.addedAt : Date.now(),
        };
      })
      .filter((x) => x.project !== 0);
    if (storage === undefined) {
      cachedRaw = raw;
      cachedList = normalized;
    }
    return normalized;
  } catch {
    return [];
  }
}

function saveDownloadQueue(
  next: DownloadQueueItem[],
  storage?: StorageLike | null
): DownloadQueueItem[] {
  const serialized = JSON.stringify(next);
  const st = storage !== undefined ? storage : defaultStorage();
  if (storage === undefined) {
    cachedRaw = serialized;
    cachedList = next;
  }
  try {
    st?.setItem(STORAGE_KEY, serialized);
    if (storage === undefined && typeof window !== "undefined") {
      window.dispatchEvent(new Event(CHANGE_EVENT));
    }
  } catch {
    // ignore quota errors
  }
  return next;
}

export function pickPreferredProjectForCard(
  card: NexusModCard,
  keys: { nexusConfigured: boolean; curseforgeConfigured: boolean },
  estimatedSizeBytes?: number | null
): number {
  const ids = cardProjectIds(card);
  if (ids.length === 0) return card.modId;
  const nexusId = ids.find((id) => id > 0) ?? null;
  const cfId = ids.find((id) => id < 0) ?? null;
  const resolved = resolvePreferredChannel({
    nexusProjectId: nexusId,
    curseforgeProjectId: cfId,
    nexusConfigured: keys.nexusConfigured,
    curseforgeConfigured: keys.curseforgeConfigured,
    estimatedSizeBytes,
  });
  return resolved.project || ids[0];
}

export function enqueueModCard(
  card: NexusModCard,
  keys: { nexusConfigured: boolean; curseforgeConfigured: boolean },
  storage?: StorageLike | null
): { list: DownloadQueueItem[]; added: boolean; item: DownloadQueueItem } {
  const ids = cardProjectIds(card);
  const nexusId = ids.find((id) => id > 0) ?? null;
  const cfId = ids.find((id) => id < 0) ?? null;
  const resolved = resolvePreferredChannel({
    nexusProjectId: nexusId,
    curseforgeProjectId: cfId,
    nexusConfigured: keys.nexusConfigured,
    curseforgeConfigured: keys.curseforgeConfigured,
  });
  const project = resolved.project || card.modId;
  const alternateProject = resolved.alternateProject;
  const list = loadDownloadQueue(storage);
  const existing = list.find(
    (q) =>
      (q.project === project || (alternateProject != null && q.project === alternateProject)) &&
      q.status !== "installed"
  );
  if (existing) {
    return { list, added: false, item: existing };
  }
  const item: DownloadQueueItem = {
    id: `mod:${project}`,
    project,
    provider: project < 0 ? "curseforge" : "nexus",
    alternateProject,
    alternatePageUrl:
      alternateProject == null
        ? null
        : alternateProject < 0
          ? card.curseforgeUrl || card.pageUrl
          : card.pageUrl,
    channelReason: resolved.reason,
    modName: card.name,
    author: card.author || undefined,
    version: card.version || undefined,
    pictureUrl: card.pictureUrl || null,
    pageUrl: project < 0 ? card.curseforgeUrl || card.pageUrl : card.pageUrl,
    fileId: null,
    status: "queued",
    addedAt: Date.now(),
  };
  const next = saveDownloadQueue([...list.filter((q) => q.id !== item.id), item], storage);
  return { list: next, added: true, item };
}

export function toggleModCardInQueue(
  card: NexusModCard,
  keys: { nexusConfigured: boolean; curseforgeConfigured: boolean },
  storage?: StorageLike | null
): { list: DownloadQueueItem[]; queued: boolean } {
  const ids = new Set(cardProjectIds(card));
  ids.add(card.modId);
  const list = loadDownloadQueue(storage);
  const activeMatches = list.filter((q) => ids.has(q.project) && q.status !== "installed");
  if (activeMatches.length > 0) {
    const next = saveDownloadQueue(
      list.filter((q) => !(ids.has(q.project) && q.status !== "installed")),
      storage
    );
    return { list: next, queued: false };
  }
  const { list: next } = enqueueModCard(card, keys, storage);
  return { list: next, queued: true };
}

export function enqueueSpecificFiles(
  card: NexusModCard,
  project: number,
  files: NexusModFile[],
  storage?: StorageLike | null
): { list: DownloadQueueItem[]; addedCount: number } {
  const list = loadDownloadQueue(storage);
  const next = [...list];
  let addedCount = 0;
  for (const f of files) {
    const id = `file:${project}:${f.fileId}`;
    if (next.some((q) => q.id === id && q.status !== "installed")) continue;
    const filtered = next.filter((q) => q.id !== id && q.id !== `mod:${project}`);
    next.length = 0;
    next.push(...filtered, {
      id,
      project,
      provider: project < 0 ? "curseforge" : "nexus",
      modName: card.name,
      author: card.author || undefined,
      version: f.version || card.version || undefined,
      pictureUrl: card.pictureUrl || null,
      pageUrl: project < 0 ? card.curseforgeUrl || card.pageUrl : card.pageUrl,
      fileId: f.fileId,
      fileName: f.fileName,
      fileDisplayName: f.name,
      sizeBytes: f.sizeKb > 0 ? Math.round(f.sizeKb * 1024) : null,
      status: "queued",
      addedAt: Date.now(),
    });
    addedCount += 1;
  }
  return { list: saveDownloadQueue(next, storage), addedCount };
}

export function enqueueRawEntries(
  entries: {
    project: number;
    fileId: number | null;
    modName: string;
    version?: string;
    fileName?: string;
    sizeBytes?: number | null;
    pageUrl: string;
    author?: string;
    pictureUrl?: string | null;
  }[],
  storage?: StorageLike | null
): { list: DownloadQueueItem[]; addedCount: number } {
  const list = loadDownloadQueue(storage);
  const next = [...list];
  let addedCount = 0;
  for (const e of entries) {
    if (!e.project) continue;
    const id = e.fileId ? `file:${e.project}:${e.fileId}` : `mod:${e.project}`;
    if (next.some((q) => q.id === id && q.status !== "installed")) continue;
    const filtered = next.filter((q) => q.id !== id);
    next.length = 0;
    next.push(...filtered, {
      id,
      project: e.project,
      provider: e.project < 0 ? "curseforge" : "nexus",
      modName: e.modName,
      author: e.author,
      version: e.version,
      pictureUrl: e.pictureUrl ?? null,
      pageUrl: e.pageUrl,
      fileId: e.fileId,
      fileName: e.fileName,
      fileDisplayName: e.modName,
      sizeBytes: e.sizeBytes ?? null,
      status: "queued",
      addedAt: Date.now(),
    });
    addedCount += 1;
  }
  return { list: saveDownloadQueue(next, storage), addedCount };
}

export function updateQueueItem(
  id: string,
  patch: Partial<DownloadQueueItem>,
  storage?: StorageLike | null
): DownloadQueueItem[] {
  const list = loadDownloadQueue(storage);
  return saveDownloadQueue(
    list.map((q) => (q.id === id ? { ...q, ...patch } : q)),
    storage
  );
}

export function removeQueueItem(
  id: string,
  storage?: StorageLike | null
): DownloadQueueItem[] {
  const list = loadDownloadQueue(storage);
  return saveDownloadQueue(
    list.filter((q) => q.id !== id),
    storage
  );
}

export function clearCompletedQueueItems(
  storage?: StorageLike | null
): DownloadQueueItem[] {
  const list = loadDownloadQueue(storage);
  return saveDownloadQueue(
    list.filter((q) => q.status !== "installed" && q.status !== "skipped"),
    storage
  );
}

export function clearAllQueueItems(
  storage?: StorageLike | null
): DownloadQueueItem[] {
  return saveDownloadQueue([], storage);
}

export function resetRetryableQueueItems(
  storage?: StorageLike | null
): DownloadQueueItem[] {
  const list = loadDownloadQueue(storage);
  return saveDownloadQueue(
    list.map((q) =>
      q.status === "error" || q.status === "needs_manual" || q.status === "skipped"
        ? { ...q, status: "queued", detail: undefined }
        : q
    ),
    storage
  );
}

export function isCardQueued(list: DownloadQueueItem[], card: NexusModCard): boolean {
  const ids = cardProjectIds(card);
  return list.some(
    (q) =>
      q.status !== "installed" &&
      q.status !== "skipped" &&
      (q.project === card.modId || ids.includes(q.project))
  );
}

export function buildQueueItemFilePageUrl(item: DownloadQueueItem): string {
  if (item.project < 0) {
    const base = item.pageUrl.replace(/\/$/, "");
    return item.fileId ? `${base}/download/${item.fileId}` : item.pageUrl;
  }
  const base = `https://www.nexusmods.com/runescapedragonwilds/mods/${item.project}`;
  return item.fileId ? `${base}?tab=files&file_id=${item.fileId}` : `${base}?tab=files`;
}

export function isPremiumRequiredError(errorMessage: string): boolean {
  const low = (errorMessage || "").toLowerCase();
  return (
    low.includes("premium") ||
    low.includes("eligible") ||
    low.includes("403") ||
    low.includes("non-premium") ||
    low.includes("mod manager download")
  );
}

export interface AutoInstallClassification {
  autoInstall: boolean;
  reason?: string;
  payload?: InstallPayload;
  existingProfileMod?: ModRecord;
}

/**
 * Determines whether a freshly downloaded ArchiveInspection can be safely
 * installed hands-free during a batch Download Queue run, or if it must
 * pause for interactive user review (FOMOD wizard, multi-component archive,
 * save files, UE4SS core variant selection, or confirmation-flagged archives).
 */
export function classifyQueueAutoInstall(
  inspection: ArchiveInspection,
  installedProfileMods: ModRecord[],
  directMode: boolean
): AutoInstallClassification {
  if (inspection.saves && inspection.saves.length > 0) {
    return { autoInstall: false, reason: "Contains save files — review in Save Importer." };
  }
  if (inspection.hasFomod && inspection.fomod) {
    return { autoInstall: false, reason: "FOMOD installer requires your option choices." };
  }
  if (!inspection.payloads || inspection.payloads.length === 0) {
    return { autoInstall: false, reason: "Could not detect installable mod payload." };
  }
  if (inspection.payloads.length > 1) {
    return {
      autoInstall: false,
      reason: `Archive contains ${inspection.payloads.length} components — choose what to install.`,
    };
  }
  const payload = inspection.payloads[0];
  if (inspection.needsConfirmation || payload.needsConfirmation) {
    return { autoInstall: false, reason: payload.reason || "Archive needs manual review before installing." };
  }
  if (payload.suggestedLane === "ue4ss_core") {
    return { autoInstall: false, reason: "Core UE4SS framework requires platform confirmation." };
  }
  if (payload.suggestedLane === "loose_config") {
    return { autoInstall: false, reason: "Loose config files should be reviewed before installing." };
  }

  let existingProfileMod: ModRecord | undefined;
  if (!directMode) {
    const projectId =
      inspection.downloadSource?.project ??
      (inspection.nexusModId && inspection.nexusModId > 0 ? inspection.nexusModId : null);
    if (projectId && projectId > 0) {
      const byProject = installedProfileMods.filter((m) => m.nexusModId === projectId);
      if (byProject.length === 1) {
        existingProfileMod = byProject[0];
      }
    }
    if (!existingProfileMod) {
      const byFolder = installedProfileMods.filter(
        (m) =>
          m.lane === payload.suggestedLane &&
          m.folderName.toLowerCase() === payload.suggestedFolderName.toLowerCase()
      );
      if (byFolder.length === 1) {
        existingProfileMod = byFolder[0];
      }
    }
  }

  return {
    autoInstall: true,
    payload,
    existingProfileMod,
  };
}

function subscribeQueue(cb: () => void): () => void {
  if (typeof window === "undefined") return () => {};
  const handler = () => cb();
  window.addEventListener(CHANGE_EVENT, handler);
  window.addEventListener("storage", handler);
  return () => {
    window.removeEventListener(CHANGE_EVENT, handler);
    window.removeEventListener("storage", handler);
  };
}

export function useDownloadQueue(): DownloadQueueItem[] {
  return useSyncExternalStore(
    subscribeQueue,
    () => loadDownloadQueue(),
    () => []
  );
}
