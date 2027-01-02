import { useSyncExternalStore } from "react";

export interface AuthorModSeries {
  id: string;
  name: string;
  modKeys: string[];
  /** Optional custom icon (data URL or remote mod thumbnail URL). */
  iconUrl?: string | null;
  /** Optional linked Nexus Collection ID/slug for Nexus v3 sync. */
  nexusCollectionId?: string | null;
  summary?: string | null;
  description?: string | null;
  createdAt: number;
  updatedAt: number;
}

export interface AuthorCollectionModEntry {
  modKey: string;
  optional: boolean;
  phase: number;
  notes: string;
  slotId?: string | null;
}

export interface AuthorCollection {
  id: string;
  name: string;
  iconUrl?: string | null;
  nexusCollectionId?: string | null;
  summary?: string | null;
  description?: string | null;
  sourceSeriesId?: string | null;
  mods: AuthorCollectionModEntry[];
  createdAt: number;
  updatedAt: number;
}

const STORAGE_KEY = "dw_author_mod_series_v1";
const CHANGE_EVENT = "sync-author-series-changed";

const COLLECTIONS_STORAGE_KEY = "dw_author_collections_v1";
const COLLECTIONS_CHANGE_EVENT = "sync-author-collections-changed";

interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

function getDefaultStorage(): StorageLike | null {
  try {
    return typeof localStorage !== "undefined" ? localStorage : null;
  } catch {
    return null;
  }
}

let cachedRaw: string | null | undefined = undefined;
let cachedParsed: AuthorModSeries[] = [];

function readRaw(): string | null {
  try {
    return typeof localStorage !== "undefined" ? localStorage.getItem(STORAGE_KEY) : null;
  } catch {
    return null;
  }
}

export function loadAuthorSeries(): AuthorModSeries[] {
  const raw = readRaw();
  if (raw === cachedRaw) return cachedParsed;
  cachedRaw = raw;
  if (!raw) {
    cachedParsed = [];
    return cachedParsed;
  }
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) {
      cachedParsed = [];
      return cachedParsed;
    }
    cachedParsed = parsed
      .filter((x): x is AuthorModSeries => Boolean(x && typeof x.id === "string" && typeof x.name === "string"))
      .map((x) => ({
        id: x.id,
        name: x.name.trim() || "Untitled Series",
        modKeys: Array.isArray(x.modKeys)
          ? Array.from(new Set(x.modKeys.filter((k): k is string => typeof k === "string" && k.length > 0)))
          : [],
        iconUrl: typeof x.iconUrl === "string" && x.iconUrl.trim() ? x.iconUrl.trim() : null,
        nexusCollectionId:
          typeof x.nexusCollectionId === "string" && x.nexusCollectionId.trim()
            ? x.nexusCollectionId.trim()
            : null,
        summary: typeof x.summary === "string" ? x.summary : null,
        description: typeof x.description === "string" ? x.description : null,
        createdAt: typeof x.createdAt === "number" ? x.createdAt : Date.now(),
        updatedAt: typeof x.updatedAt === "number" ? x.updatedAt : Date.now(),
      }));
    return cachedParsed;
  } catch {
    cachedParsed = [];
    return cachedParsed;
  }
}

function saveAuthorSeries(next: AuthorModSeries[]): AuthorModSeries[] {
  const serialized = JSON.stringify(next);
  cachedRaw = serialized;
  cachedParsed = next;
  try {
    if (typeof localStorage !== "undefined") {
      localStorage.setItem(STORAGE_KEY, serialized);
    }
    if (typeof window !== "undefined") {
      window.dispatchEvent(new Event(CHANGE_EVENT));
    }
  } catch {
    // ignore storage errors
  }
  return next;
}

export function createAuthorSeries(name: string, initialModKeys: string[] = []): AuthorModSeries {
  const clean = name.trim();
  const list = loadAuthorSeries();
  const existing = list.find((s) => s.name.toLowerCase() === clean.toLowerCase());
  if (existing) {
    const mergedKeys = Array.from(new Set([...existing.modKeys, ...initialModKeys]));
    const updated: AuthorModSeries = {
      ...existing,
      modKeys: mergedKeys,
      updatedAt: Date.now(),
    };
    saveAuthorSeries(list.map((s) => (s.id === existing.id ? updated : s)));
    return updated;
  }
  const now = Date.now();
  const created: AuthorModSeries = {
    id: `series-${now}-${Math.random().toString(36).slice(2, 6)}`,
    name: clean || "Untitled Series",
    modKeys: Array.from(new Set(initialModKeys.filter(Boolean))),
    createdAt: now,
    updatedAt: now,
  };
  saveAuthorSeries([...list, created]);
  return created;
}

export function renameAuthorSeries(seriesId: string, newName: string): AuthorModSeries[] {
  const clean = newName.trim();
  if (!clean) return loadAuthorSeries();
  const list = loadAuthorSeries();
  return saveAuthorSeries(
    list.map((s) => (s.id === seriesId ? { ...s, name: clean, updatedAt: Date.now() } : s))
  );
}

export function updateAuthorSeriesMeta(
  seriesId: string,
  patch: Partial<Pick<AuthorModSeries, "name" | "iconUrl" | "nexusCollectionId" | "summary" | "description">>
): AuthorModSeries[] {
  const list = loadAuthorSeries();
  return saveAuthorSeries(
    list.map((s) =>
      s.id === seriesId
        ? {
            ...s,
            ...patch,
            name: patch.name !== undefined ? patch.name.trim() || s.name : s.name,
            updatedAt: Date.now(),
          }
        : s
    )
  );
}

/* ===================== FIRST-CLASS NEXUS COLLECTIONS STORE ===================== */

let cachedCollectionsRaw: string | null | undefined = undefined;
let cachedCollectionsParsed: AuthorCollection[] = [];

function normalizeCollectionEntry(raw: unknown): AuthorCollectionModEntry | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const modKey = typeof r.modKey === "string" ? r.modKey.trim() : "";
  if (!modKey) return null;
  const phaseNum = typeof r.phase === "number" && Number.isFinite(r.phase) ? Math.max(0, Math.min(9, Math.floor(r.phase))) : 0;
  return {
    modKey,
    optional: Boolean(r.optional),
    phase: phaseNum,
    notes: typeof r.notes === "string" ? r.notes : "",
    slotId: typeof r.slotId === "string" && r.slotId.trim() ? r.slotId.trim() : null,
  };
}

export function loadAuthorCollections(storage?: StorageLike | null): AuthorCollection[] {
  const st = storage !== undefined ? storage : getDefaultStorage();
  const raw = st ? st.getItem(COLLECTIONS_STORAGE_KEY) : null;
  if (storage === undefined && raw === cachedCollectionsRaw) {
    return cachedCollectionsParsed;
  }
  if (!raw) {
    if (storage === undefined) {
      cachedCollectionsRaw = raw;
      cachedCollectionsParsed = [];
    }
    return [];
  }
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const normalized: AuthorCollection[] = parsed
      .filter((x): x is Record<string, unknown> => Boolean(x && typeof x === "object" && typeof (x as Record<string, unknown>).id === "string"))
      .map((x) => {
        const seen = new Set<string>();
        const mods: AuthorCollectionModEntry[] = [];
        if (Array.isArray(x.mods)) {
          for (const item of x.mods) {
            const norm = normalizeCollectionEntry(item);
            if (norm && !seen.has(norm.modKey)) {
              seen.add(norm.modKey);
              mods.push(norm);
            }
          }
        }
        return {
          id: String(x.id),
          name: (typeof x.name === "string" ? x.name.trim() : "") || "Untitled Collection",
          iconUrl: typeof x.iconUrl === "string" && x.iconUrl.trim() ? x.iconUrl.trim() : null,
          nexusCollectionId:
            typeof x.nexusCollectionId === "string" && x.nexusCollectionId.trim()
              ? x.nexusCollectionId.trim()
              : null,
          summary: typeof x.summary === "string" ? x.summary : null,
          description: typeof x.description === "string" ? x.description : null,
          sourceSeriesId:
            typeof x.sourceSeriesId === "string" && x.sourceSeriesId.trim()
              ? x.sourceSeriesId.trim()
              : null,
          mods,
          createdAt: typeof x.createdAt === "number" ? x.createdAt : Date.now(),
          updatedAt: typeof x.updatedAt === "number" ? x.updatedAt : Date.now(),
        };
      });
    if (storage === undefined) {
      cachedCollectionsRaw = raw;
      cachedCollectionsParsed = normalized;
    }
    return normalized;
  } catch {
    return [];
  }
}

function saveAuthorCollections(
  next: AuthorCollection[],
  storage?: StorageLike | null
): AuthorCollection[] {
  const serialized = JSON.stringify(next);
  const st = storage !== undefined ? storage : getDefaultStorage();
  if (storage === undefined) {
    cachedCollectionsRaw = serialized;
    cachedCollectionsParsed = next;
  }
  try {
    st?.setItem(COLLECTIONS_STORAGE_KEY, serialized);
    if (storage === undefined && typeof window !== "undefined") {
      window.dispatchEvent(new Event(COLLECTIONS_CHANGE_EVENT));
    }
  } catch {
    // ignore storage errors
  }
  return next;
}

export function createAuthorCollection(
  name: string,
  initialModKeys: string[] = [],
  storage?: StorageLike | null
): AuthorCollection {
  const clean = name.trim().slice(0, 36) || "Untitled Collection";
  const list = loadAuthorCollections(storage);
  const now = Date.now();
  const created: AuthorCollection = {
    id: `col-${now}-${Math.random().toString(36).slice(2, 6)}`,
    name: clean,
    iconUrl: null,
    nexusCollectionId: null,
    summary: "",
    description: "",
    sourceSeriesId: null,
    mods: Array.from(new Set(initialModKeys.filter(Boolean))).map((modKey) => ({
      modKey,
      optional: false,
      phase: 0,
      notes: "",
      slotId: null,
    })),
    createdAt: now,
    updatedAt: now,
  };
  saveAuthorCollections([...list, created], storage);
  return created;
}

export function createAuthorCollectionFromSeries(
  series: AuthorModSeries,
  storage?: StorageLike | null
): AuthorCollection {
  const list = loadAuthorCollections(storage);
  const existing = list.find((c) => c.sourceSeriesId === series.id);
  if (existing) {
    const existingKeys = new Set(existing.mods.map((m) => m.modKey));
    const added = series.modKeys
      .filter((k) => !existingKeys.has(k))
      .map((modKey) => ({ modKey, optional: false, phase: 0, notes: "", slotId: null }));
    if (added.length > 0 || (!existing.iconUrl && series.iconUrl)) {
      const updated: AuthorCollection = {
        ...existing,
        iconUrl: existing.iconUrl || series.iconUrl || null,
        mods: [...existing.mods, ...added],
        updatedAt: Date.now(),
      };
      saveAuthorCollections(
        list.map((c) => (c.id === existing.id ? updated : c)),
        storage
      );
      return updated;
    }
    return existing;
  }
  const now = Date.now();
  const created: AuthorCollection = {
    id: `col-${now}-${Math.random().toString(36).slice(2, 6)}`,
    name: (series.name.trim() || "Untitled Collection").slice(0, 36),
    iconUrl: series.iconUrl ?? null,
    nexusCollectionId: series.nexusCollectionId ?? null,
    summary: series.summary ?? "",
    description: series.description ?? "",
    sourceSeriesId: series.id,
    mods: series.modKeys.map((modKey) => ({
      modKey,
      optional: false,
      phase: 0,
      notes: "",
      slotId: null,
    })),
    createdAt: now,
    updatedAt: now,
  };
  saveAuthorCollections([...list, created], storage);
  return created;
}

export function updateAuthorCollection(
  collectionId: string,
  patch: Partial<
    Pick<
      AuthorCollection,
      "name" | "iconUrl" | "nexusCollectionId" | "summary" | "description" | "mods"
    >
  >,
  storage?: StorageLike | null
): AuthorCollection[] {
  const list = loadAuthorCollections(storage);
  return saveAuthorCollections(
    list.map((c) =>
      c.id === collectionId
        ? {
            ...c,
            ...patch,
            name: patch.name !== undefined ? patch.name.trim().slice(0, 36) || c.name : c.name,
            updatedAt: Date.now(),
          }
        : c
    ),
    storage
  );
}

export function deleteAuthorCollection(
  collectionId: string,
  storage?: StorageLike | null
): AuthorCollection[] {
  const list = loadAuthorCollections(storage);
  return saveAuthorCollections(
    list.filter((c) => c.id !== collectionId),
    storage
  );
}

function subscribeCollections(callback: () => void): () => void {
  if (typeof window === "undefined") return () => {};
  const handler = () => callback();
  window.addEventListener(COLLECTIONS_CHANGE_EVENT, handler);
  window.addEventListener("storage", handler);
  return () => {
    window.removeEventListener(COLLECTIONS_CHANGE_EVENT, handler);
    window.removeEventListener("storage", handler);
  };
}

export function useAuthorCollections(): AuthorCollection[] {
  return useSyncExternalStore(
    subscribeCollections,
    () => loadAuthorCollections(),
    () => []
  );
}

export type SeriesChangelogMode = "individual" | "merged";

/**
 * Builds the exact changelog text to post for a mod in a Series batch update.
 * - `individual`: combines optional shared notes + that mod's own notes (or shared notes alone).
 * - `merged`: combines shared notes + every updated mod's notes prefixed by mod name and pushes to all.
 */
export function buildSeriesChangelogForMod(options: {
  mode: SeriesChangelogMode;
  sharedNotes: string;
  perModNotes: Record<string, string>;
  modKey: string;
  targetMods: { key: string; name: string }[];
}): string {
  const { mode, sharedNotes, perModNotes, modKey, targetMods } = options;
  const cleanLines = (raw: string | undefined) =>
    (raw || "")
      .replace(/\r\n/g, "\n")
      .split("\n")
      .map((l) => l.trim())
      .filter(Boolean);

  const shared = cleanLines(sharedNotes);

  if (mode === "merged") {
    const out: string[] = [...shared];
    for (const m of targetMods) {
      const modLines = cleanLines(perModNotes[m.key]);
      for (const line of modLines) {
        const stripped = line.replace(/^[-*•]\s*/, "");
        out.push(`- [${m.name}] ${stripped}`);
      }
    }
    return out.join("\n").trim();
  }

  const own = cleanLines(perModNotes[modKey]);
  if (own.length === 0) return shared.join("\n").trim();
  if (shared.length === 0) return own.join("\n").trim();
  return [...shared, ...own].join("\n").trim();
}

export function deleteAuthorSeries(seriesId: string): AuthorModSeries[] {
  const list = loadAuthorSeries();
  return saveAuthorSeries(list.filter((s) => s.id !== seriesId));
}

export function toggleModInSeries(seriesId: string, modKey: string): {
  list: AuthorModSeries[];
  included: boolean;
} {
  const list = loadAuthorSeries();
  let included = false;
  const next = list.map((s) => {
    if (s.id !== seriesId) return s;
    const has = s.modKeys.includes(modKey);
    included = !has;
    return {
      ...s,
      modKeys: has ? s.modKeys.filter((k) => k !== modKey) : [...s.modKeys, modKey],
      updatedAt: Date.now(),
    };
  });
  saveAuthorSeries(next);
  return { list: next, included };
}

export function setSeriesModKeys(seriesId: string, modKeys: string[]): AuthorModSeries[] {
  const list = loadAuthorSeries();
  const unique = Array.from(new Set(modKeys.filter(Boolean)));
  return saveAuthorSeries(
    list.map((s) => (s.id === seriesId ? { ...s, modKeys: unique, updatedAt: Date.now() } : s))
  );
}

export function getSeriesForMod(seriesList: AuthorModSeries[], modKey: string): AuthorModSeries[] {
  return seriesList.filter((s) => s.modKeys.includes(modKey));
}

function subscribeSeries(callback: () => void): () => void {
  if (typeof window === "undefined") return () => {};
  const handler = () => callback();
  window.addEventListener(CHANGE_EVENT, handler);
  window.addEventListener("storage", handler);
  return () => {
    window.removeEventListener(CHANGE_EVENT, handler);
    window.removeEventListener("storage", handler);
  };
}

export function useAuthorSeries(): AuthorModSeries[] {
  return useSyncExternalStore(subscribeSeries, loadAuthorSeries, () => []);
}

function tokenizeForMatch(raw: string): string[] {
  return raw
    .replace(/\.(zip|7z|rar)$/i, "")
    .replace(/(?:^|[\s._-])v?\d+\.\d+(?:\.\d+){0,3}(?:$|[\s._-])/gi, " ")
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .split(/\s+/)
    .filter(
      (t) =>
        t.length >= 2 &&
        t !== "mod" &&
        t !== "zip" &&
        t !== "vortex" &&
        t !== "standalone" &&
        t !== "rsdw" &&
        t !== "settings" &&
        t !== "menu"
    );
}

export interface SeriesMatchCandidate {
  key: string;
  name: string;
  latestFileNames?: string[];
}

/**
 * Matches a dropped archive filename to the best-fitting mod inside a Series
 * so authors can bulk-drop 5–10 archives and have them auto-assigned to each mod's main slot.
 */
export function matchArchiveToSeriesMod(
  archiveFilename: string,
  candidates: SeriesMatchCandidate[]
): SeriesMatchCandidate | null {
  const fileTokensList = tokenizeForMatch(archiveFilename);
  const fileNorm = fileTokensList.join("");
  const fileTokens = new Set(fileTokensList);
  if (!fileNorm && fileTokens.size === 0) return null;

  let best: { cand: SeriesMatchCandidate; score: number } | null = null;
  for (const cand of candidates) {
    let score = 0;
    const nameTokens = tokenizeForMatch(cand.name);
    const nameNorm = nameTokens.join("");
    if (nameNorm && fileNorm && (fileNorm.includes(nameNorm) || nameNorm.includes(fileNorm))) {
      score = Math.max(score, 85);
    }

    if (nameTokens.length > 0 && fileTokens.size > 0) {
      let overlap = 0;
      for (const tok of nameTokens) {
        if (fileTokens.has(tok)) overlap += 1;
      }
      if (overlap > 0) {
        const ratio = overlap / Math.max(nameTokens.length, fileTokens.size);
        score = Math.max(score, Math.round(overlap * 22 + ratio * 50));
      }
    }

    for (const prevFile of cand.latestFileNames ?? []) {
      const prevTokens = tokenizeForMatch(prevFile);
      if (prevTokens.length === 0) continue;
      let overlap = 0;
      for (const tok of prevTokens) {
        if (fileTokens.has(tok)) overlap += 1;
      }
      if (overlap > 0) {
        const ratio = overlap / Math.max(prevTokens.length, fileTokens.size);
        score = Math.max(score, Math.round(overlap * 26 + ratio * 65));
      }
    }

    if (score >= 38 && (!best || score > best.score)) {
      best = { cand, score };
    }
  }
  return best?.cand ?? null;
}
