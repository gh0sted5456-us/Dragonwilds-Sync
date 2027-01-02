import { useSyncExternalStore } from "react";

export interface RestoredArchiveInfo {
  version: string;
  archivedAt?: string | null;
  restoredAt: string;
  archiveId?: string;
}

export interface AutoUpdatePolicy {
  /** Scope-level "Always Keep Updated" toggles (e.g. "installed", "profile:<id>", "server:<id>"). */
  scopeAutoUpdate: Record<string, boolean>;
  /** Per-mod "Always Keep Updated" toggles keyed by normalized mod key/path/id. */
  modAutoUpdate: Record<string, boolean>;
  /** Subsetting: automatically archive previous mod version before updating so users can revert. */
  archiveBeforeUpdate: boolean;
  /** Maximum number of archived version snapshots kept per mod (default 5). */
  maxArchivesPerMod: number;
  /** Mods currently reverted to an archived version (annotated orange & paused from auto-update). */
  restoredArchives: Record<string, RestoredArchiveInfo>;
}

export interface ModVersionArchive {
  id: string;
  modKey: string;
  modName: string;
  lane: string;
  version: string;
  archivedAt: string;
  sizeBytes: number;
  archivePath: string;
  originalPath: string;
}

export interface RestoredArchiveResult {
  archiveId: string;
  modName: string;
  version: string;
  archivedAt: string;
  restoredAt: string;
  filesRestored: number;
}

interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

const STORAGE_KEY = "dw_auto_update_policy_v1";
const CHANGE_EVENT = "sync-auto-update-policy-changed";

const DEFAULT_POLICY: AutoUpdatePolicy = {
  scopeAutoUpdate: {},
  modAutoUpdate: {},
  archiveBeforeUpdate: true,
  maxArchivesPerMod: 5,
  restoredArchives: {},
};

let cachedRaw: string | null | undefined = undefined;
let cachedPolicy: AutoUpdatePolicy = DEFAULT_POLICY;

function defaultStorage(): StorageLike | null {
  try {
    return typeof localStorage !== "undefined" ? localStorage : null;
  } catch {
    return null;
  }
}

export function normalizePolicyModKey(key: string): string {
  return key.replace(/\//g, "\\").replace(/\\+$/, "").toLowerCase();
}

export function loadAutoUpdatePolicy(storage?: StorageLike | null): AutoUpdatePolicy {
  const st = storage !== undefined ? storage : defaultStorage();
  const raw = st ? st.getItem(STORAGE_KEY) : null;
  if (storage === undefined && raw === cachedRaw) return cachedPolicy;
  if (!raw) {
    if (storage === undefined) {
      cachedRaw = raw;
      cachedPolicy = DEFAULT_POLICY;
    }
    return DEFAULT_POLICY;
  }
  try {
    const parsed = JSON.parse(raw) as Partial<AutoUpdatePolicy>;
    const normalized: AutoUpdatePolicy = {
      scopeAutoUpdate:
        parsed && typeof parsed.scopeAutoUpdate === "object" && parsed.scopeAutoUpdate
          ? { ...parsed.scopeAutoUpdate }
          : {},
      modAutoUpdate:
        parsed && typeof parsed.modAutoUpdate === "object" && parsed.modAutoUpdate
          ? { ...parsed.modAutoUpdate }
          : {},
      archiveBeforeUpdate:
        typeof parsed?.archiveBeforeUpdate === "boolean"
          ? parsed.archiveBeforeUpdate
          : true,
      maxArchivesPerMod:
        typeof parsed?.maxArchivesPerMod === "number" && parsed.maxArchivesPerMod >= 1
          ? Math.min(25, Math.round(parsed.maxArchivesPerMod))
          : 5,
      restoredArchives:
        parsed && typeof parsed.restoredArchives === "object" && parsed.restoredArchives
          ? { ...parsed.restoredArchives }
          : {},
    };
    if (storage === undefined) {
      cachedRaw = raw;
      cachedPolicy = normalized;
    }
    return normalized;
  } catch {
    return DEFAULT_POLICY;
  }
}

function saveAutoUpdatePolicy(
  next: AutoUpdatePolicy,
  storage?: StorageLike | null
): AutoUpdatePolicy {
  const serialized = JSON.stringify(next);
  const st = storage !== undefined ? storage : defaultStorage();
  if (storage === undefined) {
    cachedRaw = serialized;
    cachedPolicy = next;
  }
  try {
    st?.setItem(STORAGE_KEY, serialized);
    if (storage === undefined && typeof window !== "undefined") {
      window.dispatchEvent(new Event(CHANGE_EVENT));
    }
  } catch {
    // ignore storage errors
  }
  return next;
}

export function setScopeAutoUpdate(
  scopeId: string,
  enabled: boolean,
  storage?: StorageLike | null
): AutoUpdatePolicy {
  const cur = loadAutoUpdatePolicy(storage);
  const nextScope = { ...cur.scopeAutoUpdate };
  if (enabled) nextScope[scopeId] = true;
  else delete nextScope[scopeId];
  return saveAutoUpdatePolicy({ ...cur, scopeAutoUpdate: nextScope }, storage);
}

export function setModAutoUpdate(
  modKey: string,
  enabled: boolean | null,
  storage?: StorageLike | null
): AutoUpdatePolicy {
  const cur = loadAutoUpdatePolicy(storage);
  const k = normalizePolicyModKey(modKey);
  const nextMods = { ...cur.modAutoUpdate };
  if (enabled === null) delete nextMods[k];
  else nextMods[k] = enabled;
  return saveAutoUpdatePolicy({ ...cur, modAutoUpdate: nextMods }, storage);
}

export function setArchiveBeforeUpdate(
  enabled: boolean,
  storage?: StorageLike | null
): AutoUpdatePolicy {
  const cur = loadAutoUpdatePolicy(storage);
  return saveAutoUpdatePolicy({ ...cur, archiveBeforeUpdate: enabled }, storage);
}

export function markModRestoredFromArchive(
  modKey: string,
  info: RestoredArchiveInfo,
  storage?: StorageLike | null
): AutoUpdatePolicy {
  const cur = loadAutoUpdatePolicy(storage);
  const k = normalizePolicyModKey(modKey);
  return saveAutoUpdatePolicy(
    {
      ...cur,
      restoredArchives: {
        ...cur.restoredArchives,
        [k]: info,
      },
    },
    storage
  );
}

export function clearModRestoredArchive(
  modKey: string,
  storage?: StorageLike | null
): AutoUpdatePolicy {
  const cur = loadAutoUpdatePolicy(storage);
  const k = normalizePolicyModKey(modKey);
  if (!(k in cur.restoredArchives)) return cur;
  const next = { ...cur.restoredArchives };
  delete next[k];
  return saveAutoUpdatePolicy({ ...cur, restoredArchives: next }, storage);
}

export function getRestoredArchiveInfo(
  policy: AutoUpdatePolicy,
  modKey: string,
  manifestArchived?: { version?: string | null; archivedAt?: string | null; restoredAt?: string | null } | null
): RestoredArchiveInfo | null {
  if (manifestArchived?.version || manifestArchived?.restoredAt) {
    return {
      version: manifestArchived.version || "Archived",
      archivedAt: manifestArchived.archivedAt ?? null,
      restoredAt: manifestArchived.restoredAt || manifestArchived.archivedAt || "",
    };
  }
  const k = normalizePolicyModKey(modKey);
  return policy.restoredArchives[k] ?? null;
}

/**
 * Returns true if a mod should be auto-fed into the Download Queue when updates arrive.
 * Mods currently reverted to an archived version are automatically held back from auto-updating
 * so Sync never overwrites a deliberate rollback!
 */
export function isModAutoUpdateEnabled(
  policy: AutoUpdatePolicy,
  scopeId: string,
  modKey: string,
  manifestArchived?: { version?: string | null; restoredAt?: string | null } | null
): boolean {
  if (getRestoredArchiveInfo(policy, modKey, manifestArchived)) {
    return false;
  }
  const k = normalizePolicyModKey(modKey);
  if (k in policy.modAutoUpdate) {
    return Boolean(policy.modAutoUpdate[k]);
  }
  return Boolean(policy.scopeAutoUpdate[scopeId]);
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

export function useAutoUpdatePolicy(): AutoUpdatePolicy {
  return useSyncExternalStore(
    subscribe,
    () => loadAutoUpdatePolicy(),
    () => DEFAULT_POLICY
  );
}
