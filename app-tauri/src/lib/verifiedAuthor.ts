import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { authorsMatch, normalizeKey } from "./modMatcher.ts";

export interface VerifiedAuthorIdentity {
  verified: boolean;
  username: string | null;
  userId: number | null;
  provider: "nexus" | null;
  isPremium: boolean;
  /** Mod IDs returned by Nexus API as owned/uploaded by this authenticated account. */
  ownedModIds: number[];
  /** Alternate display names observed across this account's API-owned mods. */
  authorAliases: string[];
}

export interface ApiAuthorOwnerRecord {
  owner: string;
  memberId?: number;
  aliases: string[];
}

const AUTHOR_EVENT = "sync-author-identity-changed";
const REGISTRY_STORAGE_KEY = "dw_api_author_owners_v1";
const MOD_OWNER_STORAGE_KEY = "dw_api_mod_owners_v1";

let cachedIdentity: VerifiedAuthorIdentity | null = null;
let inflight: Promise<VerifiedAuthorIdentity> | null = null;

// Live in-memory maps backed by localStorage (safe in Node test environments without localStorage)
let aliasToOwnerCache: Map<string, ApiAuthorOwnerRecord> | null = null;
let modIdToOwnerCache: Map<number, { owner: string; memberId?: number; displayAuthor?: string }> | null = null;

function readStorageJson<T>(key: string, fallback: T): T {
  try {
    if (typeof localStorage === "undefined") return fallback;
    const raw = localStorage.getItem(key);
    if (!raw) return fallback;
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function writeStorageJson(key: string, value: unknown): void {
  try {
    if (typeof localStorage === "undefined") return;
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // ignore storage quota errors
  }
}

function ensureRegistryLoaded(): {
  aliasMap: Map<string, ApiAuthorOwnerRecord>;
  modMap: Map<number, { owner: string; memberId?: number; displayAuthor?: string }>;
} {
  if (!aliasToOwnerCache) {
    aliasToOwnerCache = new Map();
    const raw = readStorageJson<Record<string, ApiAuthorOwnerRecord>>(REGISTRY_STORAGE_KEY, {});
    for (const [k, v] of Object.entries(raw)) {
      if (k && v?.owner) aliasToOwnerCache.set(k, v);
    }
  }
  if (!modIdToOwnerCache) {
    modIdToOwnerCache = new Map();
    const raw = readStorageJson<Record<string, { owner: string; memberId?: number; displayAuthor?: string }>>(
      MOD_OWNER_STORAGE_KEY,
      {}
    );
    for (const [k, v] of Object.entries(raw)) {
      const id = Number(k);
      if (Number.isFinite(id) && id !== 0 && v?.owner) {
        modIdToOwnerCache.set(id, v);
      }
    }
  }
  return { aliasMap: aliasToOwnerCache, modMap: modIdToOwnerCache };
}

function persistRegistry(): void {
  if (aliasToOwnerCache) {
    const obj: Record<string, ApiAuthorOwnerRecord> = {};
    let count = 0;
    for (const [k, v] of aliasToOwnerCache.entries()) {
      if (count++ > 600) break;
      obj[k] = v;
    }
    writeStorageJson(REGISTRY_STORAGE_KEY, obj);
  }
  if (modIdToOwnerCache) {
    const obj: Record<string, { owner: string; memberId?: number; displayAuthor?: string }> = {};
    let count = 0;
    for (const [k, v] of modIdToOwnerCache.entries()) {
      if (count++ > 800) break;
      obj[String(k)] = v;
    }
    writeStorageJson(MOD_OWNER_STORAGE_KEY, obj);
  }
}

/**
 * Records an API-authoritative association between a mod's display `author` credit,
 * its real Nexus/CurseForge account owner (`uploaderName`), optional `uploaderMemberId`,
 * and `modId`. Enables automatic alias association across different display names.
 */
export function registerApiAuthorMapping(entry: {
  author?: string | null;
  uploaderName?: string | null;
  uploaderMemberId?: number | null;
  modId?: number | null;
}): void {
  const owner = (entry.uploaderName || "").trim();
  const display = (entry.author || "").trim();
  const memberId =
    typeof entry.uploaderMemberId === "number" && entry.uploaderMemberId > 0
      ? entry.uploaderMemberId
      : undefined;
  const modId =
    typeof entry.modId === "number" && entry.modId !== 0 ? entry.modId : undefined;
  if (!owner && !display) return;

  const { aliasMap, modMap } = ensureRegistryLoaded();
  const canonicalOwner = owner || display;
  const ownerKey = normalizeKey(canonicalOwner);
  let changed = false;

  if (modId) {
    const prev = modMap.get(modId);
    if (
      !prev ||
      prev.owner !== canonicalOwner ||
      prev.memberId !== memberId ||
      prev.displayAuthor !== (display || undefined)
    ) {
      modMap.set(modId, {
        owner: canonicalOwner,
        memberId,
        displayAuthor: display || undefined,
      });
      changed = true;
    }
  }

  // Only register display->owner alias when API actually gave us an uploader owner name
  if (owner && ownerKey.length >= 2) {
    const existing = aliasMap.get(ownerKey) ?? {
      owner,
      memberId,
      aliases: [owner],
    };
    if (memberId && !existing.memberId) {
      existing.memberId = memberId;
      changed = true;
    }
    for (const candidate of [owner, display]) {
      const trimmed = candidate.trim();
      if (!trimmed || trimmed.toLowerCase() === "unknown") continue;
      if (!existing.aliases.some((a) => a.toLowerCase() === trimmed.toLowerCase())) {
        existing.aliases.push(trimmed);
        changed = true;
      }
      const norm = normalizeKey(trimmed);
      // Do not overwrite an alias owned by a *different* memberId unless it's a single-author credit
      if (norm.length >= 2 && !trimmed.includes(",") && !trimmed.includes("&")) {
        const cur = aliasMap.get(norm);
        if (!cur || cur.owner.toLowerCase() === owner.toLowerCase()) {
          aliasMap.set(norm, existing);
          changed = true;
        }
      }
    }
    aliasMap.set(ownerKey, existing);
  }

  if (changed) {
    persistRegistry();
  }
}

/**
 * Resolves the canonical API owner account for a mod's display author and/or mod ID.
 */
export function resolveApiAuthorOwner(
  author?: string | null,
  opts?: { nexusModId?: number | null; curseforgeModId?: number | null }
): { owner: string; memberId?: number; viaApi: boolean } | null {
  const { aliasMap, modMap } = ensureRegistryLoaded();
  if (opts?.nexusModId && opts.nexusModId > 0) {
    const byMod = modMap.get(opts.nexusModId);
    if (byMod) return { owner: byMod.owner, memberId: byMod.memberId, viaApi: true };
    if (cachedIdentity?.username && cachedIdentity.ownedModIds.includes(opts.nexusModId)) {
      return {
        owner: cachedIdentity.username,
        memberId: cachedIdentity.userId ?? undefined,
        viaApi: true,
      };
    }
  }
  if (opts?.curseforgeModId && opts.curseforgeModId > 0) {
    const byCf = modMap.get(-Math.abs(opts.curseforgeModId));
    if (byCf) return { owner: byCf.owner, memberId: byCf.memberId, viaApi: true };
  }
  const clean = (author || "").trim();
  if (!clean) return null;
  const norm = normalizeKey(clean);
  const direct = aliasMap.get(norm);
  if (direct) {
    return { owner: direct.owner, memberId: direct.memberId, viaApi: true };
  }
  // Check individual parts in compound credits like "RuneSchema Community - J4S"
  const parts = clean
    .split(/[-,&/|•·]+/)
    .map((p) => p.trim())
    .filter(Boolean);
  for (const part of parts) {
    const hit = aliasMap.get(normalizeKey(part));
    if (hit) return { owner: hit.owner, memberId: hit.memberId, viaApi: true };
  }
  return null;
}

/**
 * Returns true if two display author names refer to the same modder, combining
 * string/alias matching with API-learned uploader ownership mappings.
 */
export function areAuthorsSameOwner(
  a?: string | null,
  b?: string | null
): boolean {
  if (!a || !b) return false;
  if (authorsMatch(a, b)) return true;
  const oa = resolveApiAuthorOwner(a);
  const ob = resolveApiAuthorOwner(b);
  if (oa && ob) {
    if (oa.memberId && ob.memberId && oa.memberId === ob.memberId) return true;
    if (authorsMatch(oa.owner, ob.owner)) return true;
  }
  if (oa && authorsMatch(oa.owner, b)) return true;
  if (ob && authorsMatch(a, ob.owner)) return true;
  return false;
}

export function setVerifiedAuthorIdentityForTest(identity: VerifiedAuthorIdentity | null): void {
  cachedIdentity = identity;
  aliasToOwnerCache = new Map();
  modIdToOwnerCache = new Map();
  if (identity?.verified && identity.username) {
    for (const alias of identity.authorAliases) {
      registerApiAuthorMapping({
        author: alias,
        uploaderName: identity.username,
        uploaderMemberId: identity.userId,
      });
    }
    for (const modId of identity.ownedModIds) {
      registerApiAuthorMapping({
        uploaderName: identity.username,
        uploaderMemberId: identity.userId,
        modId,
      });
    }
  }
}

export function notifyAuthorIdentityChanged(): void {
  cachedIdentity = null;
  inflight = null;
  if (typeof window !== "undefined") {
    window.dispatchEvent(new Event(AUTHOR_EVENT));
  }
}

const EMPTY_IDENTITY: VerifiedAuthorIdentity = {
  verified: false,
  username: null,
  userId: null,
  provider: null,
  isPremium: false,
  ownedModIds: [],
  authorAliases: [],
};

export async function fetchVerifiedAuthorIdentity(
  forceRefresh = false
): Promise<VerifiedAuthorIdentity> {
  if (!forceRefresh && cachedIdentity) return cachedIdentity;
  if (!forceRefresh && inflight) return inflight;
  const req = invoke<Partial<VerifiedAuthorIdentity>>("get_verified_author_identity", {
    forceRefresh,
  })
    .then((res) => {
      const normalized: VerifiedAuthorIdentity = {
        verified: Boolean(res?.verified && res?.username),
        username: res?.username?.trim() || null,
        userId: typeof res?.userId === "number" ? res.userId : null,
        provider: res?.provider ?? null,
        isPremium: Boolean(res?.isPremium),
        ownedModIds: Array.isArray(res?.ownedModIds)
          ? res!.ownedModIds.filter((n): n is number => typeof n === "number" && n > 0)
          : [],
        authorAliases: Array.isArray(res?.authorAliases)
          ? res!.authorAliases.filter((s): s is string => typeof s === "string" && s.trim().length > 0)
          : [],
      };
      cachedIdentity = normalized;
      // Seed the API Author-to-Owner registry with every alias & owned mod ID returned by Nexus API
      if (normalized.verified && normalized.username) {
        for (const alias of normalized.authorAliases) {
          registerApiAuthorMapping({
            author: alias,
            uploaderName: normalized.username,
            uploaderMemberId: normalized.userId,
          });
        }
        for (const modId of normalized.ownedModIds) {
          registerApiAuthorMapping({
            uploaderName: normalized.username,
            uploaderMemberId: normalized.userId,
            modId,
          });
        }
      }
      return normalized;
    })
    .catch((): VerifiedAuthorIdentity => EMPTY_IDENTITY)
    .finally(() => {
      if (inflight === req) inflight = null;
    });
  inflight = req;
  return req;
}

export interface SelfAuthorCheckOpts {
  nexusModId?: number | null;
  curseforgeModId?: number | null;
  uploaderName?: string | null;
  uploaderMemberId?: number | null;
  identity?: VerifiedAuthorIdentity | null;
}

/**
 * Checks whether a mod belongs to the user's API-verified Nexus account.
 * Associates different display names with the real owner via:
 *  1. Direct Nexus API `ownedModIds` match (works even if local author string differs or is blank),
 *  2. Immutable Nexus `uploaderMemberId` === `userId`,
 *  3. API `uploaderName` === `username`,
 *  4. API-learned `authorAliases` and live Author-to-Owner Registry mappings, and
 *  5. Normalized username / alias matching.
 */
export function isVerifiedSelfAuthor(
  modAuthor: string | null | undefined,
  verifiedUsername: string | null | undefined,
  opts?: SelfAuthorCheckOpts
): boolean {
  const id = opts?.identity ?? cachedIdentity;
  const cleanUser = (verifiedUsername || id?.username || "").trim();
  if (!cleanUser && !id?.userId) return false;

  // 1. Direct API-verified mod ID ownership (highest authority)
  if (
    opts?.nexusModId &&
    opts.nexusModId > 0 &&
    id?.ownedModIds?.includes(opts.nexusModId)
  ) {
    return true;
  }

  // 2. Immutable Nexus member ID match
  if (
    opts?.uploaderMemberId &&
    id?.userId &&
    opts.uploaderMemberId === id.userId
  ) {
    return true;
  }

  // 3. Direct API uploader username match
  if (opts?.uploaderName && cleanUser && authorsMatch(opts.uploaderName, cleanUser)) {
    return true;
  }

  // 4. Lookup mod ID in live API Author-to-Owner registry
  if (opts?.nexusModId && opts.nexusModId > 0) {
    const resolvedByMod = resolveApiAuthorOwner(null, { nexusModId: opts.nexusModId });
    if (resolvedByMod) {
      if (id?.userId && resolvedByMod.memberId && resolvedByMod.memberId === id.userId) {
        return true;
      }
      if (cleanUser && authorsMatch(resolvedByMod.owner, cleanUser)) {
        return true;
      }
    }
  }

  if (!modAuthor) return false;
  const cleanMod = modAuthor.trim();
  if (!cleanMod) return false;
  if (cleanUser && cleanMod.toLowerCase() === cleanUser.toLowerCase()) return true;

  // 5. Check API-learned author aliases for this account (e.g. "J4S", "The Goblin Forge")
  const knownAliases = id?.authorAliases ?? [];
  const parts = cleanMod
    .split(/[-,&/|•·]+/)
    .map((p) => p.trim())
    .filter(Boolean);

  for (const part of [cleanMod, ...parts]) {
    if (cleanUser && authorsMatch(part, cleanUser)) return true;
    if (knownAliases.some((alias) => authorsMatch(part, alias))) return true;
    const resolved = resolveApiAuthorOwner(part);
    if (resolved) {
      if (id?.userId && resolved.memberId && resolved.memberId === id.userId) return true;
      if (cleanUser && authorsMatch(resolved.owner, cleanUser)) return true;
    }
  }
  return false;
}

export function useVerifiedAuthor(): VerifiedAuthorIdentity {
  const [identity, setIdentity] = useState<VerifiedAuthorIdentity>(
    () => cachedIdentity ?? EMPTY_IDENTITY
  );

  useEffect(() => {
    let live = true;
    const load = (force = false) => {
      void fetchVerifiedAuthorIdentity(force).then((res) => {
        if (live) setIdentity(res);
      });
    };
    load(false);
    const onChanged = () => load(true);
    window.addEventListener(AUTHOR_EVENT, onChanged);
    return () => {
      live = false;
      window.removeEventListener(AUTHOR_EVENT, onChanged);
    };
  }, []);

  return identity;
}
