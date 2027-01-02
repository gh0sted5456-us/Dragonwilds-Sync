import { useSyncExternalStore } from "react";
import type { AuthorNexusModBug } from "../types";

export interface AcknowledgedBugRecord {
  bugId: string;
  modId?: number | null;
  modV3Id?: string;
  modName?: string;
  title: string;
  replyCount: number;
  lastActivityAt: string;
  status: string;
  acknowledgedAt: number;
}

export type AcknowledgedBugsMap = Record<string, AcknowledgedBugRecord>;

export interface ConsolidatedModBugGroup {
  groupKey: string;
  modV3Id: string;
  modId: number | null;
  modName: string;
  bugs: AuthorNexusModBug[];
  unacknowledgedBugs: AuthorNexusModBug[];
  acknowledgedBugs: AuthorNexusModBug[];
  newReplyCount: number;
  latestActivityAt: string;
}

export const CANNED_BUG_REPLIES: Array<{ label: string; body: string }> = [
  {
    label: "Fixed next update",
    body: "Thanks for reporting this! I've tracked it down and the fix will be included in the next release.",
  },
  {
    label: "Need log / load order",
    body: "Could you please share your game version, RuneSchema/UE4SS versions, and your load order or crash report ZIP so I can reproduce this?",
  },
  {
    label: "Test latest version",
    body: "Please update to the latest version and let me know if you can still reproduce this issue.",
  },
  {
    label: "Known issue",
    body: "Thanks for the report — this is a known issue and is being tracked for an upcoming update.",
  },
  {
    label: "Cannot reproduce",
    body: "I wasn't able to reproduce this on a clean profile with the latest release. Could you share exact repro steps?",
  },
];

const ACK_STORAGE_KEY = "sync.author.acknowledgedBugs.v1";

let ackMap: AcknowledgedBugsMap = loadAckMapFromStorage();
const listeners = new Set<() => void>();

function loadAckMapFromStorage(
  storage?: Pick<Storage, "getItem">
): AcknowledgedBugsMap {
  const store = storage ?? (typeof localStorage !== "undefined" ? localStorage : null);
  if (!store) return {};
  try {
    const raw = store.getItem(ACK_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return {};
    return parsed as AcknowledgedBugsMap;
  } catch {
    return {};
  }
}

function saveAckMapToStorage(
  next: AcknowledgedBugsMap,
  storage?: Pick<Storage, "setItem">
) {
  const store = storage ?? (typeof localStorage !== "undefined" ? localStorage : null);
  if (!store) return;
  try {
    // Cap to latest 500 entries so localStorage stays lean
    const entries = Object.entries(next);
    const trimmed =
      entries.length > 500
        ? Object.fromEntries(
            entries
              .sort((a, b) => (b[1].acknowledgedAt || 0) - (a[1].acknowledgedAt || 0))
              .slice(0, 500)
          )
        : next;
    store.setItem(ACK_STORAGE_KEY, JSON.stringify(trimmed));
  } catch {
    // ignore storage quota errors
  }
}

function emitChange() {
  for (const fn of listeners) fn();
}

const subscribe = (fn: () => void) => {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
};

const getSnapshot = () => ackMap;

export function useAcknowledgedBugs(): AcknowledgedBugsMap {
  return useSyncExternalStore(subscribe, getSnapshot);
}

export function getAcknowledgedBugsSnapshot(): AcknowledgedBugsMap {
  return ackMap;
}

export function bugActivityTimestamp(bug: Pick<AuthorNexusModBug, "lastActivityAt" | "createdAt">): string {
  return (bug.lastActivityAt || bug.createdAt || "").trim();
}

/**
 * Returns true if the author previously acknowledged this bug AND no new reply
 * or newer activity has occurred since that acknowledgment.
 * Automatically returns false (resurfacing the bug) if a new reply arrives!
 */
export function isBugAcknowledged(
  bug: Pick<AuthorNexusModBug, "id" | "replyCount" | "lastActivityAt" | "createdAt">,
  map: AcknowledgedBugsMap = ackMap
): boolean {
  const rec = map[bug.id];
  if (!rec) return false;
  if (bug.replyCount > rec.replyCount) return false;
  const currentTs = bugActivityTimestamp(bug);
  if (currentTs && rec.lastActivityAt && currentTs > rec.lastActivityAt) {
    return false;
  }
  return true;
}

/**
 * Returns true when a previously acknowledged bug has resurfaced because a new
 * response or activity occurred after acknowledgment.
 */
export function hasNewActivitySinceAck(
  bug: Pick<AuthorNexusModBug, "id" | "replyCount" | "lastActivityAt" | "createdAt">,
  map: AcknowledgedBugsMap = ackMap
): boolean {
  const rec = map[bug.id];
  if (!rec) return false;
  return !isBugAcknowledged(bug, map);
}

export function createAckRecord(
  bug: Pick<
    AuthorNexusModBug,
    "id" | "modId" | "modV3Id" | "modName" | "title" | "replyCount" | "lastActivityAt" | "createdAt" | "status"
  >,
  now = Date.now()
): AcknowledgedBugRecord {
  return {
    bugId: bug.id,
    modId: bug.modId ?? null,
    modV3Id: bug.modV3Id || "",
    modName: bug.modName || "",
    title: bug.title,
    replyCount: bug.replyCount,
    lastActivityAt: bugActivityTimestamp(bug),
    status: bug.status,
    acknowledgedAt: now,
  };
}

export function acknowledgeBug(bug: AuthorNexusModBug): void {
  ackMap = {
    ...ackMap,
    [bug.id]: createAckRecord(bug),
  };
  saveAckMapToStorage(ackMap);
  emitChange();
}

export function acknowledgeBugs(bugs: AuthorNexusModBug[]): void {
  if (bugs.length === 0) return;
  const now = Date.now();
  const next: AcknowledgedBugsMap = { ...ackMap };
  for (const bug of bugs) {
    next[bug.id] = createAckRecord(bug, now);
  }
  ackMap = next;
  saveAckMapToStorage(ackMap);
  emitChange();
}

export function unacknowledgeBug(bugId: string): void {
  if (!ackMap[bugId]) return;
  const next = { ...ackMap };
  delete next[bugId];
  ackMap = next;
  saveAckMapToStorage(ackMap);
  emitChange();
}

export function clearAllAcknowledgedBugs(): void {
  ackMap = {};
  saveAckMapToStorage(ackMap);
  emitChange();
}

/**
 * Consolidates a flat list of Nexus bug reports into per-mod groups, separating
 * unacknowledged vs acknowledged bugs and sorting groups with unacknowledged
 * activity first.
 */
export function groupBugsByMod(
  bugs: AuthorNexusModBug[],
  map: AcknowledgedBugsMap = ackMap
): ConsolidatedModBugGroup[] {
  const byMod = new Map<string, ConsolidatedModBugGroup>();

  for (const bug of bugs) {
    const modV3Id = (bug.modV3Id || "").trim();
    const modId = typeof bug.modId === "number" && bug.modId > 0 ? bug.modId : null;
    const modName =
      (bug.modName || "").trim() || (modId ? `Nexus Mod #${modId}` : "Nexus Mod");
    const groupKey = modV3Id
      ? `nexus:${modV3Id}`
      : modId
        ? `modid:${modId}`
        : `name:${modName.toLowerCase()}`;

    let group = byMod.get(groupKey);
    if (!group) {
      group = {
        groupKey,
        modV3Id,
        modId,
        modName,
        bugs: [],
        unacknowledgedBugs: [],
        acknowledgedBugs: [],
        newReplyCount: 0,
        latestActivityAt: "",
      };
      byMod.set(groupKey, group);
    }

    group.bugs.push(bug);
    const acked = isBugAcknowledged(bug, map);
    if (acked) {
      group.acknowledgedBugs.push(bug);
    } else {
      group.unacknowledgedBugs.push(bug);
      if (hasNewActivitySinceAck(bug, map)) {
        group.newReplyCount += 1;
      }
    }
    const ts = bugActivityTimestamp(bug);
    if (ts && (!group.latestActivityAt || ts > group.latestActivityAt)) {
      group.latestActivityAt = ts;
    }
  }

  return Array.from(byMod.values()).sort((a, b) => {
    // Groups with unacknowledged bugs always sort above fully-acknowledged groups
    const aActive = a.unacknowledgedBugs.length > 0 ? 1 : 0;
    const bActive = b.unacknowledgedBugs.length > 0 ? 1 : 0;
    if (aActive !== bActive) return bActive - aActive;
    // New replies bubble to the very top
    if (a.newReplyCount !== b.newReplyCount) return b.newReplyCount - a.newReplyCount;
    // Then most recent activity
    return b.latestActivityAt.localeCompare(a.latestActivityAt);
  });
}
