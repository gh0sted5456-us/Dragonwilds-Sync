import { useSyncExternalStore } from "react";

export type UpdateChannelMode =
  | "auto"
  | "curseforge_large"
  | "curseforge"
  | "nexus";

export interface UpdateChannelPolicy {
  /** Preferred storefront channel for mod downloads & updates (changeable anytime). */
  mode: UpdateChannelMode;
  /** Size threshold (in MB) for `curseforge_large` mode. Mods >= threshold route to CurseForge to avoid Nexus non-Premium speed caps. */
  largeModThresholdMb: number;
  /** Automatically fall back to the other storefront if the preferred channel is unavailable or lacks a direct download. */
  fallbackToOtherStore: boolean;
}

export interface ChannelResolutionInput {
  nexusProjectId?: number | null;
  curseforgeProjectId?: number | null;
  nexusConfigured: boolean;
  curseforgeConfigured: boolean;
  estimatedSizeBytes?: number | null;
  installedProvider?: "nexus" | "curseforge" | null;
  policy?: UpdateChannelPolicy;
}

export interface ChannelResolution {
  project: number;
  provider: "nexus" | "curseforge";
  alternateProject: number | null;
  switched: boolean;
  needsSizeCheck: boolean;
  reason: string;
}

interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

const STORAGE_KEY = "dw_update_channel_policy_v1";
const CHANGE_EVENT = "sync-update-channel-policy-changed";

export const DEFAULT_UPDATE_CHANNEL_POLICY: UpdateChannelPolicy = {
  mode: "auto",
  largeModThresholdMb: 50,
  fallbackToOtherStore: true,
};

export const LARGE_MOD_THRESHOLD_PRESETS_MB = [15, 25, 50, 100, 250] as const;

let cachedRaw: string | null | undefined = undefined;
let cachedPolicy: UpdateChannelPolicy = DEFAULT_UPDATE_CHANNEL_POLICY;

function defaultStorage(): StorageLike | null {
  try {
    return typeof localStorage !== "undefined" ? localStorage : null;
  } catch {
    return null;
  }
}

function normalizeMode(raw: unknown): UpdateChannelMode {
  if (
    raw === "auto" ||
    raw === "curseforge_large" ||
    raw === "curseforge" ||
    raw === "nexus"
  ) {
    return raw;
  }
  return "auto";
}

function normalizeThresholdMb(raw: unknown): number {
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 5) return 50;
  return Math.min(2000, Math.max(5, Math.round(n)));
}

export function loadUpdateChannelPolicy(
  storage?: StorageLike | null
): UpdateChannelPolicy {
  const st = storage !== undefined ? storage : defaultStorage();
  const raw = st ? st.getItem(STORAGE_KEY) : null;
  if (storage === undefined && raw === cachedRaw) return cachedPolicy;
  if (!raw) {
    if (storage === undefined) {
      cachedRaw = raw;
      cachedPolicy = DEFAULT_UPDATE_CHANNEL_POLICY;
    }
    return DEFAULT_UPDATE_CHANNEL_POLICY;
  }
  try {
    const parsed = JSON.parse(raw) as Partial<UpdateChannelPolicy>;
    const normalized: UpdateChannelPolicy = {
      mode: normalizeMode(parsed?.mode),
      largeModThresholdMb: normalizeThresholdMb(parsed?.largeModThresholdMb),
      fallbackToOtherStore:
        typeof parsed?.fallbackToOtherStore === "boolean"
          ? parsed.fallbackToOtherStore
          : true,
    };
    if (storage === undefined) {
      cachedRaw = raw;
      cachedPolicy = normalized;
    }
    return normalized;
  } catch {
    return DEFAULT_UPDATE_CHANNEL_POLICY;
  }
}

function saveUpdateChannelPolicy(
  next: UpdateChannelPolicy,
  storage?: StorageLike | null
): UpdateChannelPolicy {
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

export function setUpdateChannelMode(
  mode: UpdateChannelMode,
  storage?: StorageLike | null
): UpdateChannelPolicy {
  const cur = loadUpdateChannelPolicy(storage);
  return saveUpdateChannelPolicy({ ...cur, mode: normalizeMode(mode) }, storage);
}

export function setLargeModThresholdMb(
  mb: number,
  storage?: StorageLike | null
): UpdateChannelPolicy {
  const cur = loadUpdateChannelPolicy(storage);
  return saveUpdateChannelPolicy(
    { ...cur, largeModThresholdMb: normalizeThresholdMb(mb) },
    storage
  );
}

export function setFallbackToOtherStore(
  enabled: boolean,
  storage?: StorageLike | null
): UpdateChannelPolicy {
  const cur = loadUpdateChannelPolicy(storage);
  return saveUpdateChannelPolicy(
    { ...cur, fallbackToOtherStore: Boolean(enabled) },
    storage
  );
}

export function formatChannelShortLabel(policy: UpdateChannelPolicy): string {
  switch (policy.mode) {
    case "curseforge_large":
      return `CF ≥${policy.largeModThresholdMb} MB`;
    case "curseforge":
      return "CurseForge";
    case "nexus":
      return "Nexus Mods";
    default:
      return "Auto";
  }
}

/**
 * Resolves which storefront project ID (`> 0` Nexus, `< 0` CurseForge) should handle
 * a download or update according to the user's Update Channel preference and file size.
 */
export function resolvePreferredChannel(
  input: ChannelResolutionInput
): ChannelResolution {
  const policy = input.policy ?? loadUpdateChannelPolicy();
  const nx =
    typeof input.nexusProjectId === "number" && input.nexusProjectId > 0
      ? input.nexusProjectId
      : null;
  const cfRaw =
    typeof input.curseforgeProjectId === "number" && input.curseforgeProjectId !== 0
      ? -Math.abs(input.curseforgeProjectId)
      : null;

  const nxReady = nx !== null && input.nexusConfigured;
  const cfReady = cfRaw !== null && input.curseforgeConfigured;

  // Single-store mod: always use the only available store
  if (nx !== null && cfRaw === null) {
    return {
      project: nx,
      provider: "nexus",
      alternateProject: null,
      switched: false,
      needsSizeCheck:
        policy.mode === "curseforge_large" &&
        input.curseforgeConfigured &&
        !(input.estimatedSizeBytes && input.estimatedSizeBytes > 0),
      reason: "Available on Nexus Mods",
    };
  }
  if (cfRaw !== null && nx === null) {
    return {
      project: cfRaw,
      provider: "curseforge",
      alternateProject: null,
      switched: false,
      needsSizeCheck: false,
      reason: "Available on CurseForge",
    };
  }
  if (nx === null && cfRaw === null) {
    return {
      project: 0,
      provider: "nexus",
      alternateProject: null,
      switched: false,
      needsSizeCheck: false,
      reason: "No storefront linked",
    };
  }

  // Both Nexus (`nx!`) and CurseForge (`cfRaw!`) are available!
  const nexusId = nx!;
  const cfId = cfRaw!;
  const thresholdBytes = policy.largeModThresholdMb * 1024 * 1024;
  const sizeBytes =
    typeof input.estimatedSizeBytes === "number" && input.estimatedSizeBytes > 0
      ? input.estimatedSizeBytes
      : null;

  const pickNexus = (reason: string, needsSizeCheck = false): ChannelResolution => ({
    project: nexusId,
    provider: "nexus",
    alternateProject: cfId,
    switched: input.installedProvider === "curseforge",
    needsSizeCheck,
    reason,
  });
  const pickCf = (reason: string): ChannelResolution => ({
    project: cfId,
    provider: "curseforge",
    alternateProject: nexusId,
    switched: input.installedProvider !== "curseforge",
    needsSizeCheck: false,
    reason,
  });

  if (policy.mode === "curseforge") {
    if (cfReady || !policy.fallbackToOtherStore || !nxReady) {
      return pickCf("Preferred update channel: CurseForge");
    }
    return pickNexus("CurseForge key not connected — using Nexus Mods fallback");
  }

  if (policy.mode === "nexus") {
    if (nxReady || !policy.fallbackToOtherStore || !cfReady) {
      return pickNexus("Preferred update channel: Nexus Mods");
    }
    return pickCf("Nexus key not connected — using CurseForge fallback");
  }

  if (policy.mode === "curseforge_large") {
    if (sizeBytes !== null) {
      const sizeMb = Math.max(1, Math.round(sizeBytes / (1024 * 1024)));
      if (sizeBytes >= thresholdBytes) {
        if (cfReady || !policy.fallbackToOtherStore || !nxReady) {
          return pickCf(
            `Routed to CurseForge (${sizeMb} MB ≥ ${policy.largeModThresholdMb} MB — full speed)`
          );
        }
        return pickNexus(
          `Large mod (${sizeMb} MB), but CurseForge key not connected — using Nexus fallback`
        );
      }
      if (nxReady || !cfReady) {
        return pickNexus(
          `Small mod (${sizeMb} MB < ${policy.largeModThresholdMb} MB) — using Nexus Mods`
        );
      }
      return pickCf("Nexus key not connected — using CurseForge");
    }
    // Size not yet fetched — start on Nexus (or CF if Nexus not configured) and flag size check
    if (nxReady) {
      return pickNexus(
        `Will route to CurseForge if ≥ ${policy.largeModThresholdMb} MB`,
        cfReady
      );
    }
    if (cfReady) {
      return pickCf("Using CurseForge (no Nexus key)");
    }
    return pickNexus(`Will route to CurseForge if ≥ ${policy.largeModThresholdMb} MB`, true);
  }

  // "auto" mode: honor installed origin if configured, otherwise first configured store
  if (input.installedProvider === "curseforge" && (cfReady || !nxReady)) {
    return pickCf("Installed from CurseForge");
  }
  if (input.installedProvider === "nexus" && (nxReady || !cfReady)) {
    return pickNexus("Installed from Nexus Mods");
  }
  if (nxReady) return pickNexus("Default storefront (Nexus Mods)");
  if (cfReady) return pickCf("Default storefront (CurseForge)");
  return pickNexus("Default storefront (Nexus Mods)");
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

export function useUpdateChannelPolicy(): UpdateChannelPolicy {
  return useSyncExternalStore(
    subscribe,
    () => loadUpdateChannelPolicy(),
    () => DEFAULT_UPDATE_CHANNEL_POLICY
  );
}
