import { useSyncExternalStore } from "react";

export type PollChannelId =
  | "launcher"
  | "frameworks"
  | "nexus"
  | "curseforge"
  | "github"
  | "boards"
  | "youtube";

export type PollStatus = "idle" | "checking" | "ok" | "cooldown" | "error";

export interface PollChannelState {
  id: PollChannelId;
  label: string;
  status: PollStatus;
  lastCheckedAt: number | null;
  summary: string;
  error: string | null;
  updatesFound: number;
}

const DEFAULT_CHANNELS: Record<PollChannelId, PollChannelState> = {
  launcher: {
    id: "launcher",
    label: "Sync App",
    status: "idle",
    lastCheckedAt: null,
    summary: "Not checked yet",
    error: null,
    updatesFound: 0,
  },
  frameworks: {
    id: "frameworks",
    label: "Core Frameworks",
    status: "idle",
    lastCheckedAt: null,
    summary: "UE4SS · RuneSchema · Settings Menu",
    error: null,
    updatesFound: 0,
  },
  nexus: {
    id: "nexus",
    label: "Nexus Mods",
    status: "idle",
    lastCheckedAt: null,
    summary: "Ready",
    error: null,
    updatesFound: 0,
  },
  curseforge: {
    id: "curseforge",
    label: "CurseForge",
    status: "idle",
    lastCheckedAt: null,
    summary: "Ready",
    error: null,
    updatesFound: 0,
  },
  github: {
    id: "github",
    label: "GitHub",
    status: "idle",
    lastCheckedAt: null,
    summary: "Ready",
    error: null,
    updatesFound: 0,
  },
  boards: {
    id: "boards",
    label: "Mod Boards",
    status: "idle",
    lastCheckedAt: null,
    summary: "Posts, replies & bugs",
    error: null,
    updatesFound: 0,
  },
  youtube: {
    id: "youtube",
    label: "YouTube",
    status: "idle",
    lastCheckedAt: null,
    summary: "Author channel feed",
    error: null,
    updatesFound: 0,
  },
};

const listeners = new Set<() => void>();
let snapshot: Record<PollChannelId, PollChannelState> = { ...DEFAULT_CHANNELS };
const handlers = new Map<PollChannelId, (force: boolean) => Promise<void>>();
const inFlight = new Set<PollChannelId>();
const lastRunAt = new Map<PollChannelId, number>();

/** Minimum quiet window (ms) between non-forced polls per channel to prevent 429 bursts. */
export const CHANNEL_MIN_INTERVAL_MS: Record<PollChannelId, number> = {
  launcher: 30 * 60_000,
  frameworks: 25 * 60_000,
  nexus: 15 * 60_000,
  curseforge: 15 * 60_000,
  github: 30 * 60_000,
  boards: 15 * 60_000,
  youtube: 30 * 60_000,
};

function emit() {
  listeners.forEach((fn) => fn());
}

export function subscribePollChannels(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function getPollChannelsSnapshot(): Record<PollChannelId, PollChannelState> {
  return snapshot;
}

export function usePollChannels(): Record<PollChannelId, PollChannelState> {
  return useSyncExternalStore(subscribePollChannels, getPollChannelsSnapshot);
}

export function updatePollChannel(
  id: PollChannelId,
  patch: Partial<Omit<PollChannelState, "id" | "label">>
) {
  const prev = snapshot[id];
  const next: PollChannelState = { ...prev, ...patch };
  snapshot = { ...snapshot, [id]: next };
  emit();
}

export function registerPollHandler(
  id: PollChannelId,
  handler: (force: boolean) => Promise<void>
): () => void {
  handlers.set(id, handler);
  return () => {
    if (handlers.get(id) === handler) {
      handlers.delete(id);
    }
  };
}

export async function runPollChannel(
  id: PollChannelId,
  force = false
): Promise<boolean> {
  const handler = handlers.get(id);
  if (!handler || inFlight.has(id)) return false;
  const now = Date.now();
  const prev = lastRunAt.get(id) ?? 0;
  if (!force && now - prev < CHANNEL_MIN_INTERVAL_MS[id]) {
    return false;
  }
  inFlight.add(id);
  updatePollChannel(id, { status: "checking", error: null });
  try {
    await handler(force);
    lastRunAt.set(id, Date.now());
    const current = snapshot[id];
    if (current.status === "checking") {
      updatePollChannel(id, { status: "ok", lastCheckedAt: Date.now() });
    }
    return true;
  } catch (err) {
    const msg = String(err);
    const is429 = /\b429\b|rate limit|cooling down/i.test(msg);
    updatePollChannel(id, {
      status: is429 ? "cooldown" : "error",
      lastCheckedAt: Date.now(),
      error: msg.slice(0, 180),
    });
    return false;
  } finally {
    inFlight.delete(id);
  }
}

/**
 * Staggers all registered external channels politely (350ms apart) so a manual
 * "Check all updates" never fires a burst of simultaneous API calls.
 */
export async function pollAllSources(force = false): Promise<void> {
  const order: PollChannelId[] = [
    "launcher",
    "frameworks",
    "nexus",
    "curseforge",
    "github",
    "boards",
    "youtube",
  ];
  for (const id of order) {
    if (!handlers.has(id)) continue;
    await runPollChannel(id, force);
    if (force) {
      await new Promise((r) => window.setTimeout(r, 250));
    }
  }
}

export function formatPollAge(ts: number | null): string {
  if (!ts) return "Not checked";
  const secs = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (secs < 45) return "Just now";
  const mins = Math.floor(secs / 60);
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  return `${hrs}h ago`;
}
