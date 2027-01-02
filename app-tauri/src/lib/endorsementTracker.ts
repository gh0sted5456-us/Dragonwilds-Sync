import { useSyncExternalStore } from "react";

export type TrackedEndorsementStatus = "pending" | "endorsed" | "skipped";

export interface TrackedEndorsement {
  /** Positive = Nexus Mods ID, Negative = CurseForge project ID */
  nexusModId: number;
  provider?: "nexus" | "curseforge";
  githubRepo?: string | null;
  githubStarred?: boolean;
  modName: string;
  author?: string | null;
  version?: string | null;
  pageUrl: string;
  pictureUrl?: string | null;
  localModId?: string | null;
  /** Epoch ms when the mod was downloaded/installed (starts the 15-minute Nexus endorsement eligibility window). */
  downloadedAt: number;
  /** Epoch ms when the mod was first seen enabled (for computing days played/active). */
  firstEnabledAt: number;
  /** Accumulated seconds played while the game is running and this mod is enabled. */
  playtimeSeconds: number;
  status: TrackedEndorsementStatus;
  endorsedSource?: "api" | "manual" | null;
  endorsedAt?: number | null;
  /** Epoch ms until which reminders are snoozed ("Remind me later"). */
  snoozeUntil?: number | null;
  /** Epoch ms when the 15-minute notification was last fired for this mod. */
  lastNotifiedAt?: number | null;
}

export interface NexusUserEndorsement {
  modId: number;
  status: string;
  timestamp: number;
  version?: string | null;
}

interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

/** Nexus Mods requires 15 minutes after downloading before a mod can be endorsed. */
export const ENDORSE_REMINDER_DELAY_MS = 15 * 60 * 1000;
export const DEFAULT_SNOOZE_MS = 4 * 60 * 60 * 1000; // 4 hours

const STORAGE_KEY = "dw_endorsement_tracker_v1";
const CHANGE_EVENT = "sync-endorsement-tracker-changed";

let cachedRaw: string | null | undefined = undefined;
let cachedMap: Record<number, TrackedEndorsement> = {};

function defaultStorage(): StorageLike | null {
  try {
    return typeof localStorage !== "undefined" ? localStorage : null;
  } catch {
    return null;
  }
}

export function loadTrackedEndorsements(
  storage?: StorageLike | null
): Record<number, TrackedEndorsement> {
  const st = storage !== undefined ? storage : defaultStorage();
  const raw = st ? st.getItem(STORAGE_KEY) : null;
  if (storage === undefined && raw === cachedRaw) return cachedMap;
  if (!raw) {
    if (storage === undefined) {
      cachedRaw = raw;
      cachedMap = {};
    }
    return {};
  }
  try {
    const parsed = JSON.parse(raw) as Record<string, Partial<TrackedEndorsement>>;
    const out: Record<number, TrackedEndorsement> = {};
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      for (const [k, v] of Object.entries(parsed)) {
        const id = Number(v?.nexusModId ?? k);
        if (!Number.isFinite(id) || id === 0) continue;
        const status: TrackedEndorsementStatus =
          v?.status === "endorsed" || v?.status === "skipped" ? v.status : "pending";
        const downloadedAt =
          typeof v?.downloadedAt === "number" && v.downloadedAt > 0
            ? v.downloadedAt
            : Date.now();
        const provider: "nexus" | "curseforge" =
          v?.provider === "curseforge" || id < 0 ? "curseforge" : "nexus";
        out[id] = {
          nexusModId: id,
          provider,
          githubRepo: typeof v?.githubRepo === "string" ? v.githubRepo : null,
          githubStarred: Boolean(v?.githubStarred),
          modName: typeof v?.modName === "string" && v.modName.trim() ? v.modName : (id < 0 ? `CurseForge #${-id}` : `Nexus #${id}`),
          author: typeof v?.author === "string" ? v.author : null,
          version: typeof v?.version === "string" ? v.version : null,
          pageUrl:
            typeof v?.pageUrl === "string" && v.pageUrl.trim()
              ? v.pageUrl
              : id < 0
                ? "https://www.curseforge.com/runescape-dragonwilds"
                : `https://www.nexusmods.com/runescapedragonwilds/mods/${id}`,
          pictureUrl: typeof v?.pictureUrl === "string" ? v.pictureUrl : null,
          localModId: typeof v?.localModId === "string" ? v.localModId : null,
          downloadedAt,
          firstEnabledAt:
            typeof v?.firstEnabledAt === "number" && v.firstEnabledAt > 0
              ? v.firstEnabledAt
              : downloadedAt,
          playtimeSeconds:
            typeof v?.playtimeSeconds === "number" && v.playtimeSeconds >= 0
              ? v.playtimeSeconds
              : 0,
          status,
          endorsedSource:
            v?.endorsedSource === "api" || v?.endorsedSource === "manual"
              ? v.endorsedSource
              : null,
          endorsedAt: typeof v?.endorsedAt === "number" ? v.endorsedAt : null,
          snoozeUntil: typeof v?.snoozeUntil === "number" ? v.snoozeUntil : null,
          lastNotifiedAt: typeof v?.lastNotifiedAt === "number" ? v.lastNotifiedAt : null,
        };
      }
    }
    if (storage === undefined) {
      cachedRaw = raw;
      cachedMap = out;
    }
    return out;
  } catch {
    return {};
  }
}

function saveTrackedEndorsements(
  next: Record<number, TrackedEndorsement>,
  storage?: StorageLike | null
): Record<number, TrackedEndorsement> {
  const serialized = JSON.stringify(next);
  const st = storage !== undefined ? storage : defaultStorage();
  if (storage === undefined) {
    cachedRaw = serialized;
    cachedMap = next;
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

export function isPlaceholderModName(name: string | null | undefined): boolean {
  const s = (name || "").trim();
  return !s || /^(?:nexus|curseforge)\s*#\d+$/i.test(s);
}

export function needsMetadataHydration(entry: TrackedEndorsement): boolean {
  return (
    isPlaceholderModName(entry.modName) ||
    !entry.pictureUrl ||
    !entry.author
  );
}

/** Hydrates missing real title, author, version, and thumbnail icon onto an existing tracked mod. */
export function hydrateEndorsementMetadata(
  nexusModId: number,
  meta: {
    modName?: string | null;
    author?: string | null;
    version?: string | null;
    pictureUrl?: string | null;
    pageUrl?: string | null;
  },
  storage?: StorageLike | null
): Record<number, TrackedEndorsement> {
  const cur = loadTrackedEndorsements(storage);
  const existing = cur[nexusModId];
  if (!existing) return cur;

  const incomingName = (meta.modName || "").trim();
  const nextName =
    incomingName && !isPlaceholderModName(incomingName)
      ? incomingName
      : existing.modName;
  const nextAuthor = (meta.author || "").trim() || existing.author || null;
  const nextVersion = (meta.version || "").trim() || existing.version || null;
  const nextPicture = (meta.pictureUrl || "").trim() || existing.pictureUrl || null;
  const nextPage = (meta.pageUrl || "").trim() || existing.pageUrl;

  if (
    nextName === existing.modName &&
    nextAuthor === existing.author &&
    nextVersion === existing.version &&
    nextPicture === existing.pictureUrl &&
    nextPage === existing.pageUrl
  ) {
    return cur;
  }

  return saveTrackedEndorsements(
    {
      ...cur,
      [nexusModId]: {
        ...existing,
        modName: nextName,
        author: nextAuthor,
        version: nextVersion,
        pictureUrl: nextPicture,
        pageUrl: nextPage,
      },
    },
    storage
  );
}

/** Records or updates a downloaded/installed Nexus mod in the Endorsement Tracker. */
export function trackDownloadedNexusMod(
  input: {
    /** Positive = Nexus Mods ID, Negative = CurseForge project ID */
    nexusModId: number;
    provider?: "nexus" | "curseforge";
    githubRepo?: string | null;
    modName: string;
    author?: string | null;
    version?: string | null;
    pageUrl?: string | null;
    pictureUrl?: string | null;
    localModId?: string | null;
    downloadedAt?: number;
    initialStatus?: TrackedEndorsementStatus;
  },
  storage?: StorageLike | null
): TrackedEndorsement | null {
  if (!input.nexusModId || input.nexusModId === 0) return null;
  const cur = loadTrackedEndorsements(storage);
  const existing = cur[input.nexusModId];
  const now = input.downloadedAt ?? Date.now();
  const provider: "nexus" | "curseforge" =
    input.provider ?? (input.nexusModId < 0 ? "curseforge" : "nexus");

  const incomingName = (input.modName || "").trim();
  const resolvedName = existing
    ? incomingName && (!isPlaceholderModName(incomingName) || isPlaceholderModName(existing.modName))
      ? incomingName
      : existing.modName
    : incomingName ||
      (input.nexusModId < 0 ? `CurseForge #${-input.nexusModId}` : `Nexus #${input.nexusModId}`);

  const merged: TrackedEndorsement = existing
    ? {
        ...existing,
        provider,
        githubRepo: input.githubRepo ?? existing.githubRepo ?? null,
        modName: resolvedName,
        author: input.author || existing.author,
        version: input.version || existing.version,
        pageUrl: input.pageUrl || existing.pageUrl,
        pictureUrl: input.pictureUrl || existing.pictureUrl,
        localModId: input.localModId ?? existing.localModId,
        downloadedAt: Math.min(existing.downloadedAt, now),
        status:
          existing.status === "endorsed" || existing.status === "skipped"
            ? existing.status
            : input.initialStatus ?? existing.status,
      }
    : {
        nexusModId: input.nexusModId,
        provider,
        githubRepo: input.githubRepo ?? null,
        githubStarred: false,
        modName: resolvedName,
        author: input.author ?? null,
        version: input.version ?? null,
        pageUrl:
          input.pageUrl ||
          (input.nexusModId < 0
            ? "https://www.curseforge.com/runescape-dragonwilds"
            : `https://www.nexusmods.com/runescapedragonwilds/mods/${input.nexusModId}`),
        pictureUrl: input.pictureUrl ?? null,
        localModId: input.localModId ?? null,
        downloadedAt: now,
        firstEnabledAt: now,
        playtimeSeconds: 0,
        status: input.initialStatus ?? "pending",
        endorsedSource: input.initialStatus === "endorsed" ? "api" : null,
        endorsedAt: input.initialStatus === "endorsed" ? now : null,
        snoozeUntil: null,
        lastNotifiedAt: null,
      };

  saveTrackedEndorsements({ ...cur, [input.nexusModId]: merged }, storage);
  return merged;
}

export function markGitHubStarred(
  nexusModId: number,
  starred: boolean,
  storage?: StorageLike | null
): Record<number, TrackedEndorsement> {
  const cur = loadTrackedEndorsements(storage);
  const existing = cur[nexusModId];
  if (!existing) return cur;
  return saveTrackedEndorsements(
    {
      ...cur,
      [nexusModId]: {
        ...existing,
        githubStarred: starred,
      },
    },
    storage
  );
}

export function markEndorsementStatus(
  nexusModId: number,
  status: TrackedEndorsementStatus,
  source: "api" | "manual" | null = null,
  storage?: StorageLike | null
): Record<number, TrackedEndorsement> {
  const cur = loadTrackedEndorsements(storage);
  const existing = cur[nexusModId];
  if (!existing) return cur;
  const updated: TrackedEndorsement = {
    ...existing,
    status,
    endorsedSource: status === "endorsed" ? source ?? existing.endorsedSource ?? "manual" : null,
    endorsedAt: status === "endorsed" ? Date.now() : null,
    snoozeUntil: null,
  };
  return saveTrackedEndorsements({ ...cur, [nexusModId]: updated }, storage);
}

export function snoozeEndorsementReminder(
  nexusModId: number,
  snoozeMs = DEFAULT_SNOOZE_MS,
  nowMs = Date.now(),
  storage?: StorageLike | null
): Record<number, TrackedEndorsement> {
  const cur = loadTrackedEndorsements(storage);
  const existing = cur[nexusModId];
  if (!existing) return cur;
  return saveTrackedEndorsements(
    {
      ...cur,
      [nexusModId]: {
        ...existing,
        snoozeUntil: nowMs + snoozeMs,
        lastNotifiedAt: nowMs,
      },
    },
    storage
  );
}

export function snoozeAllPendingEndorsements(
  snoozeMs = DEFAULT_SNOOZE_MS,
  nowMs = Date.now(),
  storage?: StorageLike | null
): Record<number, TrackedEndorsement> {
  const cur = loadTrackedEndorsements(storage);
  const next: Record<number, TrackedEndorsement> = { ...cur };
  for (const [k, v] of Object.entries(cur)) {
    if (v.status === "pending") {
      next[Number(k)] = {
        ...v,
        snoozeUntil: nowMs + snoozeMs,
        lastNotifiedAt: nowMs,
      };
    }
  }
  return saveTrackedEndorsements(next, storage);
}

export function markEndorsementNotified(
  nexusModIds: number[],
  nowMs = Date.now(),
  storage?: StorageLike | null
): Record<number, TrackedEndorsement> {
  if (!nexusModIds.length) return loadTrackedEndorsements(storage);
  const cur = loadTrackedEndorsements(storage);
  const next: Record<number, TrackedEndorsement> = { ...cur };
  let changed = false;
  for (const id of nexusModIds) {
    const existing = next[id];
    if (existing) {
      next[id] = { ...existing, lastNotifiedAt: nowMs };
      changed = true;
    }
  }
  return changed ? saveTrackedEndorsements(next, storage) : cur;
}

/** Adds `deltaSeconds` of active playtime to every currently enabled Nexus mod. */
export function recordActiveModPlaytime(
  enabledNexusModIds: number[],
  deltaSeconds: number,
  storage?: StorageLike | null
): Record<number, TrackedEndorsement> {
  if (!enabledNexusModIds.length || deltaSeconds <= 0) {
    return loadTrackedEndorsements(storage);
  }
  const cur = loadTrackedEndorsements(storage);
  const next: Record<number, TrackedEndorsement> = { ...cur };
  let changed = false;
  for (const id of enabledNexusModIds) {
    const existing = next[id];
    if (existing) {
      next[id] = {
        ...existing,
        playtimeSeconds: Math.round(existing.playtimeSeconds + deltaSeconds),
      };
      changed = true;
    }
  }
  return changed ? saveTrackedEndorsements(next, storage) : cur;
}

/** Syncs official Nexus API endorsement states onto tracked mods. */
export function syncApiEndorsements(
  apiEntries: NexusUserEndorsement[],
  storage?: StorageLike | null
): Record<number, TrackedEndorsement> {
  const cur = loadTrackedEndorsements(storage);
  const next: Record<number, TrackedEndorsement> = { ...cur };
  let changed = false;
  for (const apiItem of apiEntries) {
    const existing = next[apiItem.modId];
    if (!existing) continue;
    const isEndorsed = /^endorsed$/i.test(apiItem.status);
    if (isEndorsed && existing.status !== "endorsed") {
      next[apiItem.modId] = {
        ...existing,
        status: "endorsed",
        endorsedSource: "api",
        endorsedAt: apiItem.timestamp > 0 ? apiItem.timestamp * 1000 : Date.now(),
        snoozeUntil: null,
      };
      changed = true;
    }
  }
  return changed ? saveTrackedEndorsements(next, storage) : cur;
}

export interface SelfAuthorIdentityLike {
  verified?: boolean;
  username?: string | null;
  ownedModIds?: number[];
  authorAliases?: string[];
}

function normAuthorName(raw: string | null | undefined): string {
  return (raw || "").toLowerCase().replace(/[^a-z0-9]/g, "");
}

/**
 * Returns true if the tracked mod belongs to the signed-in mod author themselves
 * (matched by API-verified owned mod ID, Nexus username, or known author alias).
 * Modders cannot endorse their own mods on Nexus Mods, so they are automatically
 * exempt from endorsement prompts and reminders for their own mods.
 */
export function isSelfOwnedModForEndorsement(
  entry: Pick<TrackedEndorsement, "nexusModId" | "author">,
  identity?: SelfAuthorIdentityLike | null
): boolean {
  if (!identity) return false;
  if (
    entry.nexusModId > 0 &&
    Array.isArray(identity.ownedModIds) &&
    identity.ownedModIds.includes(entry.nexusModId)
  ) {
    return true;
  }
  const modAuthorNorm = normAuthorName(entry.author);
  if (!modAuthorNorm) return false;
  const userNorm = normAuthorName(identity.username);
  if (userNorm && (modAuthorNorm === userNorm || entry.author?.toLowerCase().trim() === identity.username?.toLowerCase().trim())) {
    return true;
  }
  const parts = (entry.author || "")
    .split(/[-,&/|•·]+/)
    .map((p) => normAuthorName(p))
    .filter(Boolean);
  const candidates = [modAuthorNorm, ...parts];
  if (userNorm && candidates.includes(userNorm)) return true;
  if (Array.isArray(identity.authorAliases)) {
    for (const alias of identity.authorAliases) {
      const aliasNorm = normAuthorName(alias);
      if (aliasNorm && candidates.includes(aliasNorm)) return true;
    }
  }
  return false;
}

/** True when a pending mod has passed the 15-minute post-download window, isn't snoozed, and isn't the user's own mod. */
export function isReadyForEndorsementReminder(
  entry: TrackedEndorsement,
  nowMs = Date.now(),
  identity?: SelfAuthorIdentityLike | null
): boolean {
  if (entry.status !== "pending") return false;
  if (isSelfOwnedModForEndorsement(entry, identity)) return false;
  if (nowMs - entry.downloadedAt < ENDORSE_REMINDER_DELAY_MS) return false;
  if (entry.snoozeUntil && nowMs < entry.snoozeUntil) return false;
  return true;
}

/** Formats hours / days played with the mod enabled for a warm, human-friendly endorsement prompt. */
export function formatModUsageStats(
  entry: TrackedEndorsement,
  nowMs = Date.now()
): { hoursLabel: string | null; daysActive: number; story: string } {
  const hours = entry.playtimeSeconds / 3600;
  const mins = Math.floor(entry.playtimeSeconds / 60);
  const hoursLabel =
    hours >= 1
      ? `${hours.toFixed(1)} hr${hours >= 1.05 ? "s" : ""}`
      : mins >= 5
        ? `${mins} min`
        : null;
  const daysActive = Math.max(
    0,
    Math.floor((nowMs - entry.firstEnabledAt) / (24 * 60 * 60 * 1000))
  );

  if (hoursLabel && daysActive >= 1) {
    return {
      hoursLabel,
      daysActive,
      story: `You've played ${hoursLabel} over ${daysActive} day${daysActive === 1 ? "" : "s"} with this mod enabled. Leaving a quick endorsement on a free mod is a kind, zero-cost way to thank the creator!`,
    };
  }
  if (hoursLabel) {
    return {
      hoursLabel,
      daysActive,
      story: `You've played ${hoursLabel} with this mod enabled. Mod authors build and maintain free mods on their own time — an endorsement helps others discover their work!`,
    };
  }
  if (daysActive >= 1) {
    return {
      hoursLabel,
      daysActive,
      story: `Enabled in your load order for ${daysActive} day${daysActive === 1 ? "" : "s"}. Endorsing a free mod takes one click and means a lot to the mod author!`,
    };
  }
  return {
    hoursLabel: null,
    daysActive: 0,
    story:
      "Ready to endorse (15+ min since download). Mod authors share their work for free — a quick endorsement is a kind way to say thanks!",
  };
}

function subscribe(cb: () => void): () => void {
  if (typeof window === "undefined") return () => {};
  const handler = () => cb();
  window.addEventListener(CHANGE_EVENT, handler);
  window.addEventListener("storage", handler);
  return () => {
    window.removeEventListener(CHANGE_EVENT, handler);
    window.removeEventListener("storage", handler);
  };
}

export function useTrackedEndorsements(): Record<number, TrackedEndorsement> {
  return useSyncExternalStore(
    subscribe,
    () => loadTrackedEndorsements(),
    () => ({})
  );
}
