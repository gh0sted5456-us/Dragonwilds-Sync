import { useSyncExternalStore } from "react";
import { authorsMatch, normalizeKey } from "./modMatcher.ts";
import { resolveModSupportSignals } from "./modBadges.ts";
import type { NexusModCard } from "../types";

export type InstallStatusFilter = "all" | "installed" | "not_installed";

export interface BrowserContentFilters {
  /** Author names/handles hidden from the Mod Browser feed. */
  hiddenAuthors: string[];
  /** When enabled, consolidates multiple releases/updates by the same author into one clickable author-avatar card. */
  consolidateByAuthor: boolean;
  /** Minimum number of mods by the same author on the current feed page before grouping them (default 2). */
  consolidateMinMods: number;
  /** Only show mods with author donation links (Ko-fi, Patreon, PayPal, etc.) or donation mentions. */
  onlyWithDonations: boolean;
  /** Only show mods mentioning Dragonwilds: Sync support/integration. */
  onlySyncMentioned: boolean;
  /** Only show mods mentioning the RSDW Modding Community. */
  onlyModdingCommunity: boolean;
  /** Only show mods available on both Nexus Mods and CurseForge. */
  onlyDualStore: boolean;
  /** Only show mods requiring RuneSchema. */
  requiresRuneschema: boolean;
  /** Only show mods requiring UE4SS. */
  requiresUe4ss: boolean;
  /** Only show mods requiring Settings Menu or Mod Menu. */
  requiresSettingsMenu: boolean;
  /** Only show standalone / PAK-only mods (no RuneSchema or UE4SS requirement). */
  onlyStandalone: boolean;
  /** Only show mods newly released or updated within the last 48 hours. */
  onlyRecentlyUpdated: boolean;
  /** Filter by local installation status. */
  installFilter: InstallStatusFilter;
}

export interface AuthorBundleEntry {
  kind: "author_bundle";
  id: string;
  author: string;
  /** Alternate credit/display names used by this same uploader in the grouped mods (e.g. "j4s", "xxiLLWiLLxx and Claude AI"). */
  aliases: string[];
  authorUrl: string;
  avatarUrl: string | null;
  mods: NexusModCard[];
  updatedCount: number;
  newCount: number;
  latestUpdatedAt: string | null;
}

export interface SingleModEntry {
  kind: "mod";
  mod: NexusModCard;
}

export type BrowserFeedEntry = SingleModEntry | AuthorBundleEntry;

interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

const STORAGE_KEY = "dw_browser_filters_v1";
const CHANGE_EVENT = "sync-browser-filters-changed";

export const DEFAULT_BROWSER_FILTERS: BrowserContentFilters = {
  hiddenAuthors: [],
  consolidateByAuthor: false,
  consolidateMinMods: 2,
  onlyWithDonations: false,
  onlySyncMentioned: false,
  onlyModdingCommunity: false,
  onlyDualStore: false,
  requiresRuneschema: false,
  requiresUe4ss: false,
  requiresSettingsMenu: false,
  onlyStandalone: false,
  onlyRecentlyUpdated: false,
  installFilter: "all",
};

let cachedRaw: string | null | undefined = undefined;
let cachedFilters: BrowserContentFilters = DEFAULT_BROWSER_FILTERS;

function defaultStorage(): StorageLike | null {
  try {
    return typeof localStorage !== "undefined" ? localStorage : null;
  } catch {
    return null;
  }
}

export function loadBrowserFilters(
  storage?: StorageLike | null
): BrowserContentFilters {
  const st = storage !== undefined ? storage : defaultStorage();
  const raw = st ? st.getItem(STORAGE_KEY) : null;
  if (storage === undefined && raw === cachedRaw) return cachedFilters;
  if (!raw) {
    if (storage === undefined) {
      cachedRaw = raw;
      cachedFilters = DEFAULT_BROWSER_FILTERS;
    }
    return DEFAULT_BROWSER_FILTERS;
  }
  try {
    const parsed = JSON.parse(raw) as Partial<BrowserContentFilters>;
    const hiddenAuthors = Array.isArray(parsed?.hiddenAuthors)
      ? parsed.hiddenAuthors
          .filter((a): a is string => typeof a === "string" && a.trim().length > 0)
          .map((a) => a.trim())
      : [];
    const installFilter: InstallStatusFilter =
      parsed?.installFilter === "installed" || parsed?.installFilter === "not_installed"
        ? parsed.installFilter
        : "all";
    const normalized: BrowserContentFilters = {
      hiddenAuthors,
      consolidateByAuthor: Boolean(parsed?.consolidateByAuthor),
      consolidateMinMods:
        typeof parsed?.consolidateMinMods === "number" && parsed.consolidateMinMods >= 2
          ? Math.min(10, Math.round(parsed.consolidateMinMods))
          : 2,
      onlyWithDonations: Boolean(parsed?.onlyWithDonations),
      onlySyncMentioned: Boolean(parsed?.onlySyncMentioned),
      onlyModdingCommunity: Boolean(parsed?.onlyModdingCommunity),
      onlyDualStore: Boolean(parsed?.onlyDualStore),
      requiresRuneschema: Boolean(parsed?.requiresRuneschema),
      requiresUe4ss: Boolean(parsed?.requiresUe4ss),
      requiresSettingsMenu: Boolean(parsed?.requiresSettingsMenu),
      onlyStandalone: Boolean(parsed?.onlyStandalone),
      onlyRecentlyUpdated: Boolean(parsed?.onlyRecentlyUpdated),
      installFilter,
    };
    if (storage === undefined) {
      cachedRaw = raw;
      cachedFilters = normalized;
    }
    return normalized;
  } catch {
    return DEFAULT_BROWSER_FILTERS;
  }
}

function saveBrowserFilters(
  next: BrowserContentFilters,
  storage?: StorageLike | null
): BrowserContentFilters {
  const serialized = JSON.stringify(next);
  const st = storage !== undefined ? storage : defaultStorage();
  if (storage === undefined) {
    cachedRaw = serialized;
    cachedFilters = next;
  }
  try {
    st?.setItem(STORAGE_KEY, serialized);
    if (storage === undefined && typeof window !== "undefined") {
      window.dispatchEvent(new Event(CHANGE_EVENT));
    }
  } catch {
    // ignore storage quota errors
  }
  return next;
}

export function hideBrowserAuthor(
  author: string,
  storage?: StorageLike | null
): BrowserContentFilters {
  const clean = author.trim();
  const cur = loadBrowserFilters(storage);
  if (!clean) return cur;
  if (cur.hiddenAuthors.some((a) => a.toLowerCase() === clean.toLowerCase())) {
    return cur;
  }
  return saveBrowserFilters(
    { ...cur, hiddenAuthors: [...cur.hiddenAuthors, clean] },
    storage
  );
}

export function unhideBrowserAuthor(
  author: string,
  storage?: StorageLike | null
): BrowserContentFilters {
  const cur = loadBrowserFilters(storage);
  const lower = author.trim().toLowerCase();
  return saveBrowserFilters(
    {
      ...cur,
      hiddenAuthors: cur.hiddenAuthors.filter((a) => a.toLowerCase() !== lower),
    },
    storage
  );
}

export function clearHiddenBrowserAuthors(
  storage?: StorageLike | null
): BrowserContentFilters {
  const cur = loadBrowserFilters(storage);
  return saveBrowserFilters({ ...cur, hiddenAuthors: [] }, storage);
}

export function setConsolidateByAuthor(
  enabled: boolean,
  storage?: StorageLike | null
): BrowserContentFilters {
  const cur = loadBrowserFilters(storage);
  return saveBrowserFilters({ ...cur, consolidateByAuthor: Boolean(enabled) }, storage);
}

export function updateBrowserFilter(
  patch: Partial<BrowserContentFilters>,
  storage?: StorageLike | null
): BrowserContentFilters {
  const cur = loadBrowserFilters(storage);
  const next: BrowserContentFilters = { ...cur, ...patch };
  // Mutual exclusivity between Standalone (no framework) and requiring UE4SS / RuneSchema / Settings Menu
  if (patch.onlyStandalone === true) {
    next.requiresRuneschema = false;
    next.requiresUe4ss = false;
    next.requiresSettingsMenu = false;
  } else if (
    patch.requiresRuneschema === true ||
    patch.requiresUe4ss === true ||
    patch.requiresSettingsMenu === true
  ) {
    next.onlyStandalone = false;
  }
  return saveBrowserFilters(next, storage);
}

export function resetBrowserFilters(
  storage?: StorageLike | null
): BrowserContentFilters {
  const cur = loadBrowserFilters(storage);
  return saveBrowserFilters(
    {
      ...DEFAULT_BROWSER_FILTERS,
      // Keep user's explicit hidden authors & consolidation preference unless they clear them separately
      hiddenAuthors: cur.hiddenAuthors,
      consolidateByAuthor: cur.consolidateByAuthor,
    },
    storage
  );
}

export function countActiveBrowserFilters(filters: BrowserContentFilters): number {
  let count = filters.hiddenAuthors.length;
  if (filters.consolidateByAuthor) count += 1;
  if (filters.onlyWithDonations) count += 1;
  if (filters.onlySyncMentioned) count += 1;
  if (filters.onlyModdingCommunity) count += 1;
  if (filters.onlyDualStore) count += 1;
  if (filters.requiresRuneschema) count += 1;
  if (filters.requiresUe4ss) count += 1;
  if (filters.requiresSettingsMenu) count += 1;
  if (filters.onlyStandalone) count += 1;
  if (filters.onlyRecentlyUpdated) count += 1;
  if (filters.installFilter !== "all") count += 1;
  return count;
}

function modRequiresKeyword(
  mod: NexusModCard,
  kind: "runeschema" | "ue4ss" | "settingsmenu"
): boolean {
  const reqs = mod.requirements ?? [];
  const tags = mod.tags ?? [];
  const hay = `${mod.name} ${mod.summary || ""} ${mod.curseforgeSummary || ""}`.toLowerCase();

  if (kind === "runeschema") {
    return (
      reqs.some((r) => /rune\s*schema/i.test(r.name)) ||
      tags.some((t) => /rune\s*schema/i.test(t)) ||
      /\brune\s*schema\b/i.test(hay)
    );
  }
  if (kind === "ue4ss") {
    return (
      reqs.some((r) => r.modId === 4 || r.modId === 935 || /\bue4ss\b/i.test(r.name)) ||
      tags.some((t) => /\bue4ss\b/i.test(t)) ||
      /\bue4ss\b/i.test(hay)
    );
  }
  return (
    reqs.some(
      (r) =>
        r.modId === 939 ||
        r.modId === 548 ||
        /\b(?:settings|mod)\s*menu\b/i.test(r.name)
    ) ||
    tags.some((t) => /\b(?:settings|mod)\s*menu\b/i.test(t)) ||
    /\b(?:settings|mod)\s*menu\b/i.test(hay)
  );
}

function matchesParameterFilters(
  mod: NexusModCard,
  filters: BrowserContentFilters,
  nowMs: number,
  installedModIds?: Set<number>
): boolean {
  const signals = resolveModSupportSignals(mod);
  if (filters.onlyWithDonations && signals.donationLinks.length === 0 && !signals.hasDonationMention) {
    return false;
  }
  if (filters.onlySyncMentioned && !signals.syncCompatible) {
    return false;
  }
  if (filters.onlyModdingCommunity && !signals.moddingCommunity) {
    return false;
  }
  if (filters.onlyDualStore) {
    const sources = mod.sources ?? [];
    const hasBoth =
      (sources.includes("nexus") && sources.includes("curseforge")) ||
      (mod.modId > 0 && Boolean(mod.curseforgeModId || mod.curseforgeUrl));
    if (!hasBoth) return false;
  }
  if (filters.requiresRuneschema && !modRequiresKeyword(mod, "runeschema")) {
    return false;
  }
  if (filters.requiresUe4ss && !modRequiresKeyword(mod, "ue4ss")) {
    return false;
  }
  if (filters.requiresSettingsMenu && !modRequiresKeyword(mod, "settingsmenu")) {
    return false;
  }
  if (filters.onlyStandalone) {
    if (
      modRequiresKeyword(mod, "runeschema") ||
      modRequiresKeyword(mod, "ue4ss") ||
      modRequiresKeyword(mod, "settingsmenu")
    ) {
      return false;
    }
  }
  if (filters.onlyRecentlyUpdated) {
    if (!isRecent48h(mod.updatedAt, nowMs) && !isRecent48h(mod.createdAt, nowMs)) {
      return false;
    }
  }
  if (filters.installFilter !== "all" && installedModIds) {
    const isInstalled =
      installedModIds.has(mod.modId) ||
      (mod.curseforgeModId ? installedModIds.has(-mod.curseforgeModId) : false);
    if (filters.installFilter === "installed" && !isInstalled) return false;
    if (filters.installFilter === "not_installed" && isInstalled) return false;
  }
  return true;
}

interface UploaderSignals {
  memberId: number | null;
  profileUrlKey: string | null;
  avatarKey: string | null;
  uploaderKey: string | null;
  uploaderRaw: string | null;
  authorKey: string | null;
  authorTokens: string[];
}

function extractNexusMemberIdFromUrl(url: string | null | undefined): number | null {
  if (!url) return null;
  const userMatch = url.match(/nexusmods\.com\/(?:[^/]+\/)?users\/(\d+)/i);
  if (userMatch) {
    const n = Number(userMatch[1]);
    if (Number.isFinite(n) && n > 0) return n;
  }
  const avatarMatch = url.match(/avatars\.nexusmods\.com\/(\d+)\//i);
  if (avatarMatch) {
    const n = Number(avatarMatch[1]);
    if (Number.isFinite(n) && n > 0) return n;
  }
  return null;
}

function normalizeProfileUrl(url: string | null | undefined): string | null {
  const s = (url || "").trim().toLowerCase();
  if (!s || !/^https?:\/\//.test(s)) return null;
  return s.replace(/^https?:\/\/(?:www\.)?/, "").replace(/[?#].*$/, "").replace(/\/+$/, "");
}

function normalizeAvatarKey(url: string | null | undefined): string | null {
  const s = (url || "").trim().toLowerCase();
  if (!s || !/^https?:\/\//.test(s)) return null;
  // Ignore generic placeholder avatars so unrelated users never merge on a default icon
  if (s.includes("default") || s.includes("placeholder") || s.includes("no-avatar")) {
    return null;
  }
  return s.replace(/[?#].*$/, "");
}

function splitAuthorCreditTokens(raw: string | null | undefined): string[] {
  const clean = (raw || "").trim();
  if (!clean) return [];
  const rawParts = clean
    .split(/\s+(?:and|with|ft\.?|feat\.?|x)\s+|[,&/|•·+]+/i)
    .map((p) => normalizeKey(p))
    .filter((k) => k.length >= 2);
  const full = normalizeKey(clean);
  return Array.from(new Set(full ? [full, ...rawParts] : rawParts));
}

export function extractUploaderSignals(mod: Pick<
  NexusModCard,
  "author" | "uploaderName" | "uploaderMemberId" | "authorUrl" | "uploaderAvatar"
>): UploaderSignals {
  const memberId =
    typeof mod.uploaderMemberId === "number" && mod.uploaderMemberId > 0
      ? mod.uploaderMemberId
      : extractNexusMemberIdFromUrl(mod.authorUrl) ??
        extractNexusMemberIdFromUrl(mod.uploaderAvatar);
  const uploaderRaw = (mod.uploaderName || "").trim() || null;
  const uploaderKey = uploaderRaw ? normalizeKey(uploaderRaw) || null : null;
  const authorKey = normalizeKey(mod.author || "") || null;
  return {
    memberId,
    profileUrlKey: normalizeProfileUrl(mod.authorUrl),
    avatarKey: normalizeAvatarKey(mod.uploaderAvatar),
    uploaderKey,
    uploaderRaw,
    authorKey,
    authorTokens: splitAuthorCreditTokens(mod.author),
  };
}

export function isAuthorHidden(
  author: string | null | undefined,
  hiddenAuthors: string[]
): boolean {
  const clean = (author || "").trim();
  if (!clean || hiddenAuthors.length === 0) return false;
  const tokens = splitAuthorCreditTokens(clean);
  return hiddenAuthors.some((h) => {
    const hClean = h.trim();
    if (!hClean) return false;
    if (hClean.toLowerCase() === clean.toLowerCase() || authorsMatch(hClean, clean)) {
      return true;
    }
    const hKey = normalizeKey(hClean);
    return Boolean(hKey && tokens.includes(hKey));
  });
}

function isModClusterHidden(
  cluster: NexusModCard[],
  hiddenAuthors: string[]
): boolean {
  if (hiddenAuthors.length === 0) return false;
  for (const mod of cluster) {
    if (isAuthorHidden(mod.uploaderName, hiddenAuthors)) return true;
    if (isAuthorHidden(mod.author, hiddenAuthors)) return true;
  }
  return false;
}

function isRecent48h(iso: string | null | undefined, nowMs: number): boolean {
  if (!iso) return false;
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return false;
  const diff = nowMs - ts;
  return diff >= 0 && diff <= 48 * 60 * 60 * 1000;
}

/**
 * Groups mods by their canonical uploader identity using Union-Find across:
 *   1. Immutable Nexus `uploaderMemberId` (including IDs embedded in `authorUrl` / `uploaderAvatar`)
 *   2. Exact normalized `authorUrl` profile URL
 *   3. Exact non-default `uploaderAvatar` URL
 *   4. Canonical `uploaderName` (merging e.g. Nexus + CurseForge releases by the same uploader)
 *   5. Primary credit token matching another mod's `uploaderName` / `author` (e.g. "xxiLLWiLLxx and Claude AI" -> "xxiLLWiLLxx")
 * Never merges two mods that explicitly carry different positive `memberId`s.
 */
function buildCanonicalUploaderClusters(mods: NexusModCard[]): {
  groupIdByIndex: number[];
  clusters: Map<number, NexusModCard[]>;
} {
  const n = mods.length;
  const parent = Array.from({ length: n }, (_, i) => i);
  const signals = mods.map((m) => extractUploaderSignals(m));
  const rootMemberId = signals.map((s) => s.memberId);

  const find = (i: number): number => {
    while (parent[i] !== i) {
      parent[i] = parent[parent[i]];
      i = parent[i];
    }
    return i;
  };

  const union = (a: number, b: number) => {
    const ra = find(a);
    const rb = find(b);
    if (ra === rb) return;
    // Safety guard: never merge two explicitly different Nexus member IDs
    if (rootMemberId[ra] && rootMemberId[rb] && rootMemberId[ra] !== rootMemberId[rb]) {
      return;
    }
    // Keep lower index as root to preserve feed ordering
    const keep = Math.min(ra, rb);
    const drop = Math.max(ra, rb);
    parent[drop] = keep;
    if (!rootMemberId[keep] && rootMemberId[drop]) {
      rootMemberId[keep] = rootMemberId[drop];
    }
  };

  const byMemberId = new Map<number, number>();
  const byProfileUrl = new Map<string, number>();
  const byAvatar = new Map<string, number>();
  const byUploader = new Map<string, number>();
  const byExactAuthor = new Map<string, number>();

  // Pass 1: Strong authoritative identity signals (memberId, profile URL, avatar, uploaderName)
  for (let i = 0; i < n; i++) {
    const s = signals[i];
    if (s.memberId) {
      const prev = byMemberId.get(s.memberId);
      if (prev !== undefined) union(prev, i);
      else byMemberId.set(s.memberId, i);
    }
    if (s.profileUrlKey) {
      const prev = byProfileUrl.get(s.profileUrlKey);
      if (prev !== undefined) union(prev, i);
      else byProfileUrl.set(s.profileUrlKey, i);
    }
    if (s.avatarKey) {
      const prev = byAvatar.get(s.avatarKey);
      if (prev !== undefined) union(prev, i);
      else byAvatar.set(s.avatarKey, i);
    }
    if (s.uploaderKey) {
      const prev = byUploader.get(s.uploaderKey);
      if (prev !== undefined) union(prev, i);
      else byUploader.set(s.uploaderKey, i);
    }
    if (s.authorKey) {
      const prev = byExactAuthor.get(s.authorKey);
      if (prev !== undefined) union(prev, i);
      else byExactAuthor.set(s.authorKey, i);
    }
  }

  // Pass 2: Cross-link credit variants & multi-store releases (e.g. "xxiLLWiLLxx and Claude AI" -> "xxiLLWiLLxx")
  for (let i = 0; i < n; i++) {
    const s = signals[i];
    if (s.authorKey) {
      const upMatch = byUploader.get(s.authorKey);
      if (upMatch !== undefined) union(upMatch, i);
    }
    if (s.uploaderKey) {
      const authMatch = byExactAuthor.get(s.uploaderKey);
      if (authMatch !== undefined) union(authMatch, i);
    }
    // Check primary author credit token (first token before "and" / "&" / ",") against known uploaders/authors
    const primaryToken = s.authorTokens.length > 1 ? s.authorTokens[1] : s.authorTokens[0];
    if (primaryToken) {
      const upMatch = byUploader.get(primaryToken);
      if (upMatch !== undefined) union(upMatch, i);
      const authMatch = byExactAuthor.get(primaryToken);
      if (authMatch !== undefined) union(authMatch, i);
    }
  }

  const groupIdByIndex = Array.from({ length: n }, (_, i) => find(i));
  const clusters = new Map<number, NexusModCard[]>();
  for (let i = 0; i < n; i++) {
    const root = groupIdByIndex[i];
    const list = clusters.get(root) ?? [];
    list.push(mods[i]);
    clusters.set(root, list);
  }
  return { groupIdByIndex, clusters };
}

function pickCanonicalAuthorAndAliases(group: NexusModCard[]): {
  author: string;
  aliases: string[];
} {
  const uploaderCounts = new Map<string, { label: string; count: number }>();
  const authorCounts = new Map<string, { label: string; count: number }>();

  for (const m of group) {
    const up = (m.uploaderName || "").trim();
    if (up) {
      const k = up.toLowerCase();
      const prev = uploaderCounts.get(k);
      uploaderCounts.set(k, { label: prev?.label ?? up, count: (prev?.count ?? 0) + 1 });
    }
    const au = (m.author || "").trim();
    if (au) {
      const k = au.toLowerCase();
      const prev = authorCounts.get(k);
      authorCounts.set(k, { label: prev?.label ?? au, count: (prev?.count ?? 0) + 1 });
    }
  }

  let canonical = "Unknown Author";
  if (uploaderCounts.size > 0) {
    canonical = Array.from(uploaderCounts.values()).sort((a, b) => b.count - a.count)[0].label;
  } else if (authorCounts.size > 0) {
    // Prefer highest count, breaking ties in favor of the shorter base handle (e.g. "xxiLLWiLLxx" over "xxiLLWiLLxx and Claude AI")
    canonical = Array.from(authorCounts.values()).sort(
      (a, b) => b.count - a.count || a.label.length - b.label.length
    )[0].label;
  }

  const canonicalLower = canonical.toLowerCase();
  const aliases = Array.from(authorCounts.values())
    .map((x) => x.label)
    .filter((label) => label.toLowerCase() !== canonicalLower);

  return { author: canonical, aliases };
}

/**
 * Applies Mod Browser content filters:
 * 1. Hides mods by any blocked/hidden mod author (resolving canonical uploader identity + aliases),
 * 2. Optionally consolidates multiple releases/updates by the same canonical uploader into one
 *    clickable Author Bundle card carrying the uploader's profile pic, aliases, and mod list.
 */
export function applyBrowserContentFilters(
  mods: NexusModCard[],
  filters: BrowserContentFilters,
  nowMs = Date.now(),
  installedModIds?: Set<number>
): { entries: BrowserFeedEntry[]; hiddenCount: number; filteredOutCount: number } {
  // Cluster first so hiding an uploader (e.g. "jonesing4space" or "xxiLLWiLLxx")
  // also hides their alias-credited mods (e.g. "j4s" or "xxiLLWiLLxx and Claude AI")!
  const { groupIdByIndex, clusters } = buildCanonicalUploaderClusters(mods);

  const hiddenRoots = new Set<number>();
  for (const [root, cluster] of clusters.entries()) {
    if (isModClusterHidden(cluster, filters.hiddenAuthors)) {
      hiddenRoots.add(root);
    }
  }

  const visibleIndices: number[] = [];
  let hiddenCount = 0;
  let filteredOutCount = 0;
  for (let i = 0; i < mods.length; i++) {
    if (hiddenRoots.has(groupIdByIndex[i])) {
      hiddenCount += 1;
    } else if (!matchesParameterFilters(mods[i], filters, nowMs, installedModIds)) {
      filteredOutCount += 1;
    } else {
      visibleIndices.push(i);
    }
  }

  if (!filters.consolidateByAuthor) {
    return {
      entries: visibleIndices.map((i) => ({ kind: "mod", mod: mods[i] })),
      hiddenCount,
      filteredOutCount,
    };
  }

  const visibleSet = new Set(visibleIndices);
  const emitted = new Set<number>();
  const entries: BrowserFeedEntry[] = [];
  const minCount = Math.max(2, filters.consolidateMinMods || 2);

  for (const idx of visibleIndices) {
    const root = groupIdByIndex[idx];
    if (emitted.has(root)) continue;
    const group = (clusters.get(root) ?? [mods[idx]]).filter((m) =>
      visibleSet.has(mods.indexOf(m))
    );
    const sig = extractUploaderSignals(group[0]);
    const hasIdentity = Boolean(
      sig.memberId || sig.profileUrlKey || sig.uploaderKey || sig.authorKey
    );
    if (group.length < minCount || !hasIdentity) {
      entries.push({ kind: "mod", mod: mods[idx] });
      continue;
    }
    emitted.add(root);
    const { author, aliases } = pickCanonicalAuthorAndAliases(group);
    const avatarUrl =
      group.find((m) => Boolean(m.uploaderAvatar))?.uploaderAvatar ?? null;
    const authorUrl =
      group.find((m) => Boolean(m.authorUrl))?.authorUrl ?? "";
    let updatedCount = 0;
    let newCount = 0;
    let latestUpdatedAt: string | null = null;
    let latestTs = 0;
    for (const m of group) {
      if (isRecent48h(m.createdAt, nowMs)) newCount += 1;
      else if (isRecent48h(m.updatedAt, nowMs)) updatedCount += 1;
      const ts = m.updatedAt ? Date.parse(m.updatedAt) : m.createdAt ? Date.parse(m.createdAt) : 0;
      if (!Number.isNaN(ts) && ts > latestTs) {
        latestTs = ts;
        latestUpdatedAt = m.updatedAt || m.createdAt || null;
      }
    }
    entries.push({
      kind: "author_bundle",
      id: `author:${sig.memberId ? `uid-${sig.memberId}` : normalizeKey(author) || root}`,
      author,
      aliases,
      authorUrl,
      avatarUrl,
      mods: group,
      updatedCount,
      newCount,
      latestUpdatedAt,
    });
  }

  return { entries, hiddenCount, filteredOutCount };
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

export function useBrowserFilters(): BrowserContentFilters {
  return useSyncExternalStore(
    subscribe,
    () => loadBrowserFilters(),
    () => DEFAULT_BROWSER_FILTERS
  );
}
