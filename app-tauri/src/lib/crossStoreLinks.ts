import { useSyncExternalStore } from "react";
import { invoke } from "@tauri-apps/api/core";
import type { NexusModCard } from "../types";

export interface CrossStoreModLink {
  id: string;
  label: string;
  /** Positive Nexus Mods ID (if linked) */
  nexusModId: number | null;
  nexusUrl: string | null;
  /** Positive CurseForge project ID (if linked; browser card uses negative `-curseforgeModId`) */
  curseforgeModId: number | null;
  curseforgeUrl: string | null;
  /** GitHub `owner/repo` slug (if linked) */
  githubRepo: string | null;
  updatedAt: number;
}

export type LinkedModCard = NexusModCard & {
  githubRepo?: string | null;
  githubUrl?: string | null;
  crossStoreLinkId?: string | null;
};

interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

const STORAGE_KEY = "dw_cross_store_mod_links_v1";
const CHANGE_EVENT = "sync-cross-store-links-changed";

let cachedRaw: string | null | undefined = undefined;
let cachedLinks: CrossStoreModLink[] = [];

function defaultStorage(): StorageLike | null {
  try {
    return typeof localStorage !== "undefined" ? localStorage : null;
  } catch {
    return null;
  }
}

export function parseNexusLinkInput(raw: string): { modId: number | null; url: string | null } {
  const s = raw.trim();
  if (!s) return { modId: null, url: null };
  const urlMatch = s.match(/nexusmods\.com\/[^/]+\/mods\/(\d+)/i);
  if (urlMatch) {
    const id = Number(urlMatch[1]);
    if (Number.isFinite(id) && id > 0) {
      return {
        modId: id,
        url: `https://www.nexusmods.com/runescapedragonwilds/mods/${id}`,
      };
    }
  }
  const numMatch = s.match(/^#?(\d+)$/);
  if (numMatch) {
    const id = Number(numMatch[1]);
    if (Number.isFinite(id) && id > 0) {
      return {
        modId: id,
        url: `https://www.nexusmods.com/runescapedragonwilds/mods/${id}`,
      };
    }
  }
  return { modId: null, url: null };
}

export function parseCurseForgeLinkInput(raw: string): { modId: number | null; url: string | null } {
  const s = raw.trim();
  if (!s) return { modId: null, url: null };
  const numMatch = s.match(/^-?#?(\d+)$/);
  if (numMatch) {
    const id = Math.abs(Number(numMatch[1]));
    if (Number.isFinite(id) && id > 0) {
      return { modId: id, url: null };
    }
  }
  if (/^https?:\/\/(?:www\.)?curseforge\.com\//i.test(s)) {
    const cleanUrl = s.split("?")[0].split("#")[0].replace(/\/+$/, "");
    const idMatch = cleanUrl.match(/\/projects\/(\d+)/i);
    return {
      modId: idMatch ? Number(idMatch[1]) : null,
      url: cleanUrl,
    };
  }
  return { modId: null, url: null };
}

export function parseGitHubRepoInput(raw: string): string | null {
  const s = raw.trim();
  if (!s) return null;
  const urlMatch = s.match(/github\.com\/([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)/i);
  if (urlMatch) {
    return urlMatch[1].replace(/\.git$/i, "");
  }
  const slugMatch = s.match(/^([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)$/);
  if (slugMatch) {
    return slugMatch[1].replace(/\.git$/i, "");
  }
  return null;
}

function normalizeUrlForMatch(url: string | null | undefined): string | null {
  const s = (url || "").trim().toLowerCase();
  if (!s) return null;
  return s.replace(/^https?:\/\/(?:www\.)?/, "").replace(/[?#].*$/, "").replace(/\/+$/, "");
}

export function loadCrossStoreLinks(storage?: StorageLike | null): CrossStoreModLink[] {
  const st = storage !== undefined ? storage : defaultStorage();
  const raw = st ? st.getItem(STORAGE_KEY) : null;
  if (storage === undefined && raw === cachedRaw) return cachedLinks;
  if (!raw) {
    if (storage === undefined) {
      cachedRaw = raw;
      cachedLinks = [];
    }
    return [];
  }
  try {
    const parsed = JSON.parse(raw);
    const list: CrossStoreModLink[] = Array.isArray(parsed)
      ? parsed
          .filter((x): x is Partial<CrossStoreModLink> => Boolean(x && typeof x === "object"))
          .map((x, idx) => ({
            id: typeof x.id === "string" && x.id.trim() ? x.id : `link-${idx}`,
            label: typeof x.label === "string" ? x.label : "Linked Mod",
            nexusModId: typeof x.nexusModId === "number" && x.nexusModId > 0 ? x.nexusModId : null,
            nexusUrl: typeof x.nexusUrl === "string" && x.nexusUrl.trim() ? x.nexusUrl.trim() : null,
            curseforgeModId:
              typeof x.curseforgeModId === "number" && x.curseforgeModId > 0
                ? x.curseforgeModId
                : null,
            curseforgeUrl:
              typeof x.curseforgeUrl === "string" && x.curseforgeUrl.trim()
                ? x.curseforgeUrl.trim()
                : null,
            githubRepo:
              typeof x.githubRepo === "string" && x.githubRepo.trim() ? x.githubRepo.trim() : null,
            updatedAt: typeof x.updatedAt === "number" ? x.updatedAt : Date.now(),
          }))
          .filter(
            (x) =>
              [
                Boolean(x.nexusModId || x.nexusUrl),
                Boolean(x.curseforgeModId || x.curseforgeUrl),
                Boolean(x.githubRepo),
              ].filter(Boolean).length >= 2
          )
      : [];
    if (storage === undefined) {
      cachedRaw = raw;
      cachedLinks = list;
    }
    return list;
  } catch {
    return [];
  }
}

function persistToAppDataBackground(links: CrossStoreModLink[]): void {
  if (typeof window === "undefined") return;
  // Avoid calling Tauri IPC in Node unit tests where window.__TAURI_INTERNALS__ does not exist
  if (!(window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__) return;
  void invoke<CrossStoreModLink[]>("save_cross_store_links", { links }).catch(() => {
    // Non-fatal: localStorage copy remains intact
  });
}

function saveCrossStoreLinks(
  links: CrossStoreModLink[],
  storage?: StorageLike | null,
  syncDisk = true
): CrossStoreModLink[] {
  const serialized = JSON.stringify(links);
  const st = storage !== undefined ? storage : defaultStorage();
  if (storage === undefined) {
    cachedRaw = serialized;
    cachedLinks = links;
  }
  try {
    st?.setItem(STORAGE_KEY, serialized);
    if (storage === undefined && typeof window !== "undefined") {
      window.dispatchEvent(new Event(CHANGE_EVENT));
    }
  } catch {
    // ignore quota errors
  }
  if (storage === undefined && syncDisk) {
    persistToAppDataBackground(links);
  }
  return links;
}

/**
 * Loads durable cross-store links from AppData (`cross_store_links.json` + Sync Profile vault)
 * and merges any previously localStorage-only links into AppData so the program never forgets.
 */
export async function hydrateCrossStoreLinksFromAppData(): Promise<CrossStoreModLink[]> {
  if (
    typeof window === "undefined" ||
    !(window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__
  ) {
    return loadCrossStoreLinks();
  }
  try {
    const diskLinks = await invoke<CrossStoreModLink[]>("get_cross_store_links");
    const localLinks = loadCrossStoreLinks();
    const combined: CrossStoreModLink[] = [];
    const addOrMerge = (incoming: CrossStoreModLink) => {
      const idx = combined.findIndex((existing) => linksOverlap(existing, incoming));
      if (idx >= 0) {
        const cur = combined[idx];
        const newer = incoming.updatedAt >= cur.updatedAt;
        combined[idx] = {
          id: cur.id,
          label: newer ? incoming.label || cur.label : cur.label || incoming.label,
          nexusModId: cur.nexusModId ?? incoming.nexusModId,
          nexusUrl: cur.nexusUrl ?? incoming.nexusUrl,
          curseforgeModId: cur.curseforgeModId ?? incoming.curseforgeModId,
          curseforgeUrl: cur.curseforgeUrl ?? incoming.curseforgeUrl,
          githubRepo: cur.githubRepo ?? incoming.githubRepo,
          updatedAt: Math.max(cur.updatedAt, incoming.updatedAt),
        };
      } else {
        combined.push(incoming);
      }
    };
    for (const l of diskLinks) addOrMerge(l);
    for (const l of localLinks) addOrMerge(l);
    combined.sort((a, b) => b.updatedAt - a.updatedAt);

    // If localStorage had links not yet on disk, persist the merged set back to AppData + Profile
    const needsDiskPush =
      combined.length !== diskLinks.length ||
      JSON.stringify(combined) !== JSON.stringify(diskLinks);
    saveCrossStoreLinks(combined, undefined, needsDiskPush);
    return combined;
  } catch {
    return loadCrossStoreLinks();
  }
}

function linksOverlap(a: CrossStoreModLink, b: Omit<CrossStoreModLink, "id" | "updatedAt">): boolean {
  if (a.nexusModId && b.nexusModId && a.nexusModId === b.nexusModId) return true;
  if (a.curseforgeModId && b.curseforgeModId && a.curseforgeModId === b.curseforgeModId) return true;
  const aCf = normalizeUrlForMatch(a.curseforgeUrl);
  const bCf = normalizeUrlForMatch(b.curseforgeUrl);
  if (aCf && bCf && aCf === bCf) return true;
  if (a.githubRepo && b.githubRepo && a.githubRepo.toLowerCase() === b.githubRepo.toLowerCase()) {
    return true;
  }
  return false;
}

export function upsertCrossStoreLink(
  input: {
    label: string;
    nexusModId?: number | null;
    nexusUrl?: string | null;
    curseforgeModId?: number | null;
    curseforgeUrl?: string | null;
    githubRepo?: string | null;
  },
  storage?: StorageLike | null
): CrossStoreModLink[] {
  const nxId =
    typeof input.nexusModId === "number" && input.nexusModId > 0 ? input.nexusModId : null;
  const cfId =
    typeof input.curseforgeModId === "number" && input.curseforgeModId !== 0
      ? Math.abs(input.curseforgeModId)
      : null;
  const nxUrl =
    input.nexusUrl?.trim() ||
    (nxId ? `https://www.nexusmods.com/runescapedragonwilds/mods/${nxId}` : null);
  const cfUrl = input.curseforgeUrl?.trim() || null;
  const ghRepo = input.githubRepo?.trim() ? parseGitHubRepoInput(input.githubRepo) : null;

  const candidate = {
    label: input.label.trim() || "Linked Mod",
    nexusModId: nxId,
    nexusUrl: nxUrl,
    curseforgeModId: cfId,
    curseforgeUrl: cfUrl,
    githubRepo: ghRepo,
  };

  const count = [
    Boolean(candidate.nexusModId || candidate.nexusUrl),
    Boolean(candidate.curseforgeModId || candidate.curseforgeUrl),
    Boolean(candidate.githubRepo),
  ].filter(Boolean).length;
  if (count < 2) {
    return loadCrossStoreLinks(storage);
  }

  const cur = loadCrossStoreLinks(storage);
  const kept: CrossStoreModLink[] = [];
  let merged: CrossStoreModLink = {
    id: `link-${nxId ?? cfId ?? Date.now()}`,
    ...candidate,
    updatedAt: Date.now(),
  };

  for (const existing of cur) {
    if (linksOverlap(existing, candidate)) {
      merged = {
        id: existing.id,
        label: candidate.label || existing.label,
        nexusModId: candidate.nexusModId ?? existing.nexusModId,
        nexusUrl: candidate.nexusUrl ?? existing.nexusUrl,
        curseforgeModId: candidate.curseforgeModId ?? existing.curseforgeModId,
        curseforgeUrl: candidate.curseforgeUrl ?? existing.curseforgeUrl,
        githubRepo: candidate.githubRepo ?? existing.githubRepo,
        updatedAt: Date.now(),
      };
    } else {
      kept.push(existing);
    }
  }
  return saveCrossStoreLinks([merged, ...kept], storage);
}

export function removeCrossStoreLink(
  linkId: string,
  storage?: StorageLike | null
): CrossStoreModLink[] {
  const cur = loadCrossStoreLinks(storage);
  return saveCrossStoreLinks(
    cur.filter((l) => l.id !== linkId),
    storage
  );
}

export function findCrossStoreLinkForCard(
  mod: Pick<NexusModCard, "modId" | "pageUrl" | "curseforgeModId" | "curseforgeUrl">,
  links: CrossStoreModLink[]
): CrossStoreModLink | null {
  const nxId = mod.modId > 0 ? mod.modId : null;
  const cfId =
    mod.curseforgeModId && mod.curseforgeModId > 0
      ? mod.curseforgeModId
      : mod.modId < 0
        ? Math.abs(mod.modId)
        : null;
  const cfUrlNorm = normalizeUrlForMatch(
    mod.curseforgeUrl || (mod.modId < 0 ? mod.pageUrl : null)
  );
  for (const link of links) {
    if (nxId && link.nexusModId === nxId) return link;
    if (cfId && link.curseforgeModId === cfId) return link;
    const linkCfNorm = normalizeUrlForMatch(link.curseforgeUrl);
    if (cfUrlNorm && linkCfNorm && cfUrlNorm === linkCfNorm) return link;
  }
  return null;
}

function mergeTwoCards(
  primary: LinkedModCard,
  secondary: LinkedModCard,
  link: CrossStoreModLink
): LinkedModCard {
  const nxCard = primary.modId > 0 ? primary : secondary.modId > 0 ? secondary : primary;
  const cfCard = primary.modId < 0 ? primary : secondary.modId < 0 ? secondary : null;

  const sources = Array.from(
    new Set([
      ...(nxCard.sources ?? []),
      ...(cfCard?.sources ?? []),
      ...(link.nexusModId || link.nexusUrl ? ["nexus"] : []),
      ...(link.curseforgeModId || link.curseforgeUrl || cfCard ? ["curseforge"] : []),
      ...(link.githubRepo ? ["github"] : []),
    ])
  );

  const cfId =
    link.curseforgeModId ??
    nxCard.curseforgeModId ??
    (cfCard ? Math.abs(cfCard.modId) : null);
  const cfUrl =
    link.curseforgeUrl ??
    nxCard.curseforgeUrl ??
    (cfCard ? cfCard.curseforgeUrl || cfCard.pageUrl : null);

  return {
    ...nxCard,
    pictureUrl: nxCard.pictureUrl || cfCard?.pictureUrl || null,
    summary: nxCard.summary || cfCard?.summary || "",
    sources,
    curseforgeModId: cfId,
    curseforgeUrl: cfUrl,
    curseforgeDownloads:
      nxCard.curseforgeDownloads ?? cfCard?.curseforgeDownloads ?? cfCard?.downloads ?? null,
    curseforgeUpdatedAt:
      nxCard.curseforgeUpdatedAt ?? cfCard?.curseforgeUpdatedAt ?? cfCard?.updatedAt ?? null,
    curseforgeSummary: nxCard.curseforgeSummary ?? cfCard?.summary ?? null,
    syncCompatible: Boolean(nxCard.syncCompatible || cfCard?.syncCompatible),
    moddingCommunity: Boolean(nxCard.moddingCommunity || cfCard?.moddingCommunity),
    donationLinks: [
      ...(nxCard.donationLinks ?? []),
      ...(cfCard?.donationLinks ?? []),
    ].filter(
      (item, idx, arr) =>
        arr.findIndex((x) => x.provider === item.provider) === idx
    ),
    hasDonationMention: Boolean(nxCard.hasDonationMention || cfCard?.hasDonationMention),
    githubRepo: link.githubRepo ?? nxCard.githubRepo ?? null,
    githubUrl: link.githubRepo ? `https://github.com/${link.githubRepo}` : nxCard.githubUrl ?? null,
    crossStoreLinkId: link.id,
  };
}

function cleanTitleForSimilarMatch(name: string): string {
  let s = name.toLowerCase();
  // Strip bracketed/parenthesized noise tags like (UE4SS), [RuneSchema], (v1.2), (Updated)
  s = s.replace(/[(\[][^)\]]*[)\]]/g, (block) => {
    const inner = block.slice(1, -1).trim();
    const isNoise =
      !inner ||
      /^v?\d+(?:\.\d+)*$/.test(inner) ||
      /\b(ue4ss|runeschema|rune schema|steam|gamepass|game pass|wingdk|win64|client|server|mod menu|settings menu|rsdw|updated|beta|alpha|wip|new|fixed|pak)\b/.test(
        inner
      );
    return isNoise ? " " : ` ${inner} `;
  });
  // Strip common game prefixes
  s = s.replace(
    /^\s*(?:runescape:?\s*dragonwilds|rsdragonwilds|dragonwilds|rsdw)\s*[-:|]\s*/i,
    ""
  );
  // Strip trailing version numbers
  s = s.replace(/(?:\s*[-:|]?\s*v?\d+(?:\.\d+)+)+\s*$/i, "");
  return s.replace(/\s+/g, " ").trim();
}

function titleAlnumKey(name: string): string {
  return cleanTitleForSimilarMatch(name).replace(/[^a-z0-9]+/g, "");
}

function titlePrimaryAndSub(name: string): [string, string | null] {
  const clean = cleanTitleForSimilarMatch(name);
  for (const sep of [" | ", " - ", " – ", " — ", ": "]) {
    const idx = clean.indexOf(sep);
    if (idx > 0) {
      const left = clean.slice(0, idx).replace(/[^a-z0-9]+/g, "");
      const right = clean.slice(idx + sep.length).replace(/[^a-z0-9]+/g, "");
      if (left.length >= 4) return [left, right || null];
    }
  }
  return [clean.replace(/[^a-z0-9]+/g, ""), null];
}

function editDistance(a: string, b: string): number {
  if (!a.length) return b.length;
  if (!b.length) return a.length;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  let curr = new Array<number>(b.length + 1).fill(0);
  for (let i = 0; i < a.length; i++) {
    curr[0] = i + 1;
    for (let j = 0; j < b.length; j++) {
      const cost = a[i] === b[j] ? 0 : 1;
      curr[j + 1] = Math.min(prev[j + 1] + 1, curr[j] + 1, prev[j] + cost);
    }
    [prev, curr] = [curr, prev];
  }
  return prev[b.length];
}

function charSimilarity(a: string, b: string): number {
  const maxLen = Math.max(a.length, b.length);
  return maxLen === 0 ? 0 : 1 - editDistance(a, b) / maxLen;
}

const TITLE_STOPWORDS = new Set([
  "the",
  "for",
  "and",
  "of",
  "in",
  "to",
  "with",
  "mod",
  "mods",
  "rsdw",
  "dragonwilds",
  "runescape",
]);

function titleTokens(name: string): string[] {
  return cleanTitleForSimilarMatch(name)
    .split(/[^a-z0-9]+/)
    .filter((t) => t.length >= 2 && !TITLE_STOPWORDS.has(t));
}

function authorsSimilar(a: string, b: string): boolean {
  const ak = a.toLowerCase().replace(/[^a-z0-9]+/g, "");
  const bk = b.toLowerCase().replace(/[^a-z0-9]+/g, "");
  if (!ak || !bk) return false;
  if (ak === bk) return true;
  if (ak.length >= 5 && bk.length >= 5 && editDistance(ak, bk) <= 2) return true;
  const minLen = Math.min(ak.length, bk.length);
  return minLen >= 5 && (ak.includes(bk) || bk.includes(ak));
}

/** High-precision client-side similar-name matcher mirroring the Rust backend. */
export function areOppositeStoreCardsSimilar(a: NexusModCard, b: NexusModCard): boolean {
  // Must be opposite stores (one Nexus, one CurseForge) and neither already merged with the other store
  if ((a.modId > 0) === (b.modId > 0)) return false;
  const nx = a.modId > 0 ? a : b;
  const cf = a.modId < 0 ? a : b;
  if (nx.curseforgeModId && nx.curseforgeModId > 0) return false;

  const nxKey = titleAlnumKey(nx.name);
  const cfKey = titleAlnumKey(cf.name);
  if (!nxKey || !cfKey) return false;
  if (nxKey === cfKey) return true;

  const [nxPrim, nxSub] = titlePrimaryAndSub(nx.name);
  const [cfPrim, cfSub] = titlePrimaryAndSub(cf.name);
  if (nxPrim === cfPrim) {
    if (nxSub && cfSub && nxSub !== cfSub && charSimilarity(nxSub, cfSub) < 0.72) {
      return false;
    }
    if ((Boolean(nxSub) !== Boolean(cfSub)) && nxPrim.length >= 7) {
      return true;
    }
  }

  const sameAuthor = authorsSimilar(nx.author, cf.author);
  const nxToks = titleTokens(nx.name);
  const cfToks = titleTokens(cf.name);
  const cfSet = new Set(cfToks);
  const shared = nxToks.filter((t) => cfSet.has(t)).length;
  const union = nxToks.length + cfToks.length - shared;
  const jaccard = union > 0 ? shared / union : 0;

  if (sameAuthor) {
    if (nxKey.length >= 5 && cfKey.length >= 5 && (nxKey.includes(cfKey) || cfKey.includes(nxKey))) {
      return true;
    }
    if (shared >= 2 && jaccard >= 0.65) return true;
  }
  if (nxKey.length >= 6 && cfKey.length >= 6 && charSimilarity(nxKey, cfKey) >= 0.88) {
    return true;
  }
  if (shared >= 2 && jaccard >= 0.8) {
    return true;
  }
  return false;
}

/**
 * Applies user-defined cross-store mod links AND automatic similar-name matching across a feed:
 * - Saved user links (from AppData + Profile Settings) always win first,
 * - Remaining Nexus & CurseForge entries with similar names auto-merge cleanly into one card,
 * - Attaches linked CurseForge/Nexus/GitHub badges & URLs even when only one store appears on the page.
 */
export function applyCrossStoreLinks(
  mods: NexusModCard[],
  links: CrossStoreModLink[]
): LinkedModCard[] {
  const out: LinkedModCard[] = [];
  const placedByLinkId = new Map<string, number>();

  for (const mod of mods) {
    const link = findCrossStoreLinkForCard(mod, links);
    if (!link) {
      // Check if an already-placed opposite-store card matches by similar name
      const similarIdx = out.findIndex(
        (existing) => !existing.crossStoreLinkId && areOppositeStoreCardsSimilar(existing, mod)
      );
      if (similarIdx >= 0) {
        const existing = out[similarIdx];
        const nxCard = existing.modId > 0 ? existing : mod;
        const cfCard = existing.modId < 0 ? existing : mod;
        const syntheticLink: CrossStoreModLink = {
          id: `auto-${nxCard.modId}-${Math.abs(cfCard.modId)}`,
          label: nxCard.name,
          nexusModId: nxCard.modId > 0 ? nxCard.modId : null,
          nexusUrl: nxCard.modId > 0 ? nxCard.pageUrl : null,
          curseforgeModId: cfCard.curseforgeModId ?? (cfCard.modId < 0 ? Math.abs(cfCard.modId) : null),
          curseforgeUrl: cfCard.curseforgeUrl ?? (cfCard.modId < 0 ? cfCard.pageUrl : null),
          githubRepo: nxCard.githubRepo ?? cfCard.githubRepo ?? null,
          updatedAt: 0,
        };
        const merged = mergeTwoCards(existing, mod, syntheticLink);
        merged.crossStoreLinkId = null; // keep auto-merged cards distinct from manually saved links
        out[similarIdx] = merged;
        continue;
      }
      out.push(mod);
      continue;
    }

    const existingIdx = placedByLinkId.get(link.id);
    if (existingIdx !== undefined) {
      out[existingIdx] = mergeTwoCards(out[existingIdx], mod, link);
      continue;
    }

    const sources = Array.from(
      new Set([
        ...(mod.sources ?? [mod.modId < 0 ? "curseforge" : "nexus"]),
        ...(link.nexusModId || link.nexusUrl ? ["nexus"] : []),
        ...(link.curseforgeModId || link.curseforgeUrl ? ["curseforge"] : []),
        ...(link.githubRepo ? ["github"] : []),
      ])
    );
    const enriched: LinkedModCard = {
      ...mod,
      sources,
      curseforgeModId:
        mod.curseforgeModId ??
        link.curseforgeModId ??
        (mod.modId < 0 ? Math.abs(mod.modId) : null),
      curseforgeUrl:
        mod.curseforgeUrl ??
        link.curseforgeUrl ??
        (mod.modId < 0 ? mod.pageUrl : null),
      githubRepo: link.githubRepo ?? mod.githubRepo ?? null,
      githubUrl: link.githubRepo
        ? `https://github.com/${link.githubRepo}`
        : mod.githubUrl ?? (mod.githubRepo ? `https://github.com/${mod.githubRepo}` : null),
      crossStoreLinkId: link.id,
    };
    placedByLinkId.set(link.id, out.length);
    out.push(enriched);
  }

  return out;
}

/** Finds the single best opposite-store candidate in the feed for 1-click right-click Quick Link. */
export function findBestOppositeStoreMatch(
  target: NexusModCard,
  feedMods: NexusModCard[]
): NexusModCard | null {
  if (target.modId > 0 && target.curseforgeModId && target.curseforgeModId > 0) return null;
  const targetToks = new Set(titleTokens(target.name));
  let best: { mod: NexusModCard; score: number } | null = null;
  for (const cand of feedMods) {
    if (cand.modId === target.modId) continue;
    if ((cand.modId > 0) === (target.modId > 0)) continue;
    if (cand.modId > 0 && cand.curseforgeModId && cand.curseforgeModId > 0) continue;
    let score = 0;
    if (areOppositeStoreCardsSimilar(target, cand)) score += 12;
    const cToks = titleTokens(cand.name);
    for (const t of cToks) {
      if (targetToks.has(t)) score += 3;
    }
    if (authorsSimilar(target.author, cand.author)) score += 4;
    if (score >= 6 && (!best || score > best.score)) {
      best = { mod: cand, score };
    }
  }
  return best?.mod ?? null;
}

/** Scores candidate mods from the opposite store to suggest likely cross-store matches (e.g. "Dragon Mounts"). */
export function rankCrossStoreCandidates(
  target: NexusModCard,
  feedMods: NexusModCard[],
  searchFilter = ""
): NexusModCard[] {
  const targetIsNexus = target.modId > 0;
  const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
  const targetTokens = new Set(norm(target.name).split(" ").filter((t) => t.length >= 2));
  const filterNorm = norm(searchFilter);

  return feedMods
    .filter((m) => {
      if (m.modId === target.modId) return false;
      // Prefer opposite store when no filter is typed; allow searching anything when filter is typed
      if (!filterNorm && targetIsNexus === (m.modId > 0)) return false;
      if (filterNorm) {
        return (
          norm(m.name).includes(filterNorm) ||
          norm(m.author).includes(filterNorm) ||
          String(Math.abs(m.modId)).includes(filterNorm)
        );
      }
      return true;
    })
    .map((m) => {
      const mTokens = norm(m.name).split(" ").filter((t) => t.length >= 2);
      let score = 0;
      for (const tok of mTokens) {
        if (targetTokens.has(tok)) score += 3;
      }
      if (norm(m.name) === norm(target.name)) score += 10;
      if (norm(m.author) && norm(m.author) === norm(target.author)) score += 4;
      return { mod: m, score };
    })
    .sort((a, b) => b.score - a.score || b.mod.downloads - a.mod.downloads)
    .slice(0, 12)
    .map((x) => x.mod);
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

export function useCrossStoreLinks(): CrossStoreModLink[] {
  return useSyncExternalStore(
    subscribe,
    () => loadCrossStoreLinks(),
    () => []
  );
}
