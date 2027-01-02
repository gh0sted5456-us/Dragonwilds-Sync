import type {
  AuthorNexusFileSlot,
  NexusSlotLifecycleStatus,
} from "../types";

export interface QueuedFileUpload {
  id: string;
  archivePath: string;
  displayName: string;
  version: string;
  nexusSlotId: string;
  nexusCategory: "main" | "optional" | "miscellaneous";
  fileDescription: string;
  /** Optional per-file changelog override (falls back to shared release changelog when empty). */
  customChangelog?: string;
  /** Whether this Main file should be marked Primary Mod Manager download on Nexus. */
  isPrimary?: boolean;
  toNexus: boolean;
  toCurseForge: boolean;
  cfReleaseType: "release" | "beta" | "alpha";
  status: "queued" | "staging" | "staged" | "uploading" | "done" | "error";
  /** Pre-staged Nexus v3 upload_id (kept across retries so staged files don't re-upload). */
  stagedUploadId?: string | null;
  /** Local archive size in bytes (for display & smart parallel queue scheduling). */
  fileSizeBytes?: number | null;
  message?: string;
}

export interface StagedUploadDraft {
  savedAt: number;
  fileQueue: QueuedFileUpload[];
  changelog: string;
  changelogVersion: string;
  postChangelogToNexus: boolean;
  /** Default true: stage all queued Nexus archives privately first, then publish them live together. */
  atomicStagePublish?: boolean;
  hideDuringUpload?: boolean;
  archivePath: string;
  displayName: string;
  version: string;
  pubNexusSlotId: string;
  pubNexusCategory: "main" | "optional" | "miscellaneous";
  pubNexusFileDesc: string;
  pubNexusArchivePrev: boolean;
  pubNexusUpdateVer: boolean;
  pubNexusPrimaryMm: boolean;
  pubNexusAllowMm: boolean;
  pubNexusReqPopup: boolean;
  cfReleaseType: "release" | "beta" | "alpha";
  cfChangelogType: "markdown" | "html" | "text";
  cfManualHold: boolean;
  ghTag: string;
  ghReleaseTitle: string;
  ghDraft: boolean;
  ghPrerelease: boolean;
  ghUploadSha: boolean;
}

export interface PartitionedNexusSlots {
  active: AuthorNexusFileSlot[];
  old: AuthorNexusFileSlot[];
  archived: AuthorNexusFileSlot[];
  removed: AuthorNexusFileSlot[];
  inactive: AuthorNexusFileSlot[];
}

export function getEffectiveSlotStatus(
  slot: AuthorNexusFileSlot
): NexusSlotLifecycleStatus {
  if (
    slot.slotStatus === "active" ||
    slot.slotStatus === "old" ||
    slot.slotStatus === "archived" ||
    slot.slotStatus === "removed"
  ) {
    return slot.slotStatus;
  }
  const cat = (slot.category || "").toLowerCase();
  if (cat === "removed") return "removed";
  if (cat === "archived") return "archived";
  if (cat === "old" || cat === "old_version") return "old";
  if (slot.versionsCount > 0 && slot.removedCount >= slot.versionsCount) {
    return "removed";
  }
  if (
    !slot.isActive ||
    (slot.versionsCount > 0 &&
      slot.archivedCount + slot.removedCount >= slot.versionsCount)
  ) {
    return "archived";
  }
  return "active";
}

export function partitionNexusSlots(
  slots: AuthorNexusFileSlot[]
): PartitionedNexusSlots {
  const active: AuthorNexusFileSlot[] = [];
  const old: AuthorNexusFileSlot[] = [];
  const archived: AuthorNexusFileSlot[] = [];
  const removed: AuthorNexusFileSlot[] = [];

  for (const slot of slots) {
    const st = getEffectiveSlotStatus(slot);
    if (st === "active") active.push(slot);
    else if (st === "old") old.push(slot);
    else if (st === "removed") removed.push(slot);
    else archived.push(slot);
  }

  return {
    active,
    old,
    archived,
    removed,
    inactive: [...old, ...archived, ...removed],
  };
}

export function formatSlotCategoryLabel(slot: AuthorNexusFileSlot): string {
  const st = getEffectiveSlotStatus(slot);
  const cat = (slot.category || "").toLowerCase();
  if (st === "removed") return "Removed";
  if (st === "archived") return "Archived";
  if (st === "old") return "Old";
  if (cat === "main") return "Main";
  if (cat === "update") return "Update";
  if (cat === "optional") return "Optional";
  if (cat === "miscellaneous" || cat === "misc") return "Misc";
  return "Active";
}

export function formatCompactFileSize(bytes: number | null | undefined): string {
  if (!bytes || !Number.isFinite(bytes) || bytes <= 0) return "";
  if (bytes >= 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(bytes >= 100 * 1024 * 1024 ? 0 : 1)} MB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(bytes >= 100 * 1024 ? 0 : 1)} KB`;
  return `${Math.round(bytes)} B`;
}

export function formatSlotOptionLabel(slot: AuthorNexusFileSlot): string {
  const st = getEffectiveSlotStatus(slot);
  const catLabel = formatSlotCategoryLabel(slot);
  const primaryTag = slot.isPrimary ? " ★ Primary" : "";
  const ver = slot.latestVersion?.trim() ? ` · v${slot.latestVersion.trim()}` : "";
  const sz = formatCompactFileSize(slot.sizeBytes);
  const sizeTag = sz ? ` · ${sz}` : "";
  if (st === "active") {
    return `${slot.name} [${catLabel}${primaryTag}${ver}${sizeTag}]`;
  }
  return `[${catLabel.toUpperCase()}] ${slot.name}${ver}${sizeTag}`;
}

function stripVersionAndNoiseTokens(raw: string): string[] {
  return raw
    .replace(/\.(zip|7z|rar)$/i, "")
    .replace(/(?:^|[\s._-])v?\d+\.\d+(?:\.\d+){0,3}(?:$|[\s._-])/gi, " ")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .split(/\s+/)
    .filter(
      (t) =>
        t.length > 0 &&
        t !== "vortex" &&
        t !== "standalone" &&
        t !== "mod" &&
        t !== "zip" &&
        t !== "file"
    );
}

export function inferSlotUploadCategory(
  slot: AuthorNexusFileSlot | null,
  inferredName: string
): "main" | "optional" | "miscellaneous" {
  const slotCat = (slot?.category || "").toLowerCase();
  if (slotCat === "optional") return "optional";
  if (slotCat === "miscellaneous" || slotCat === "misc") return "miscellaneous";
  if (slotCat === "main" || slotCat === "update") return "main";
  if (/optional|addon|add-on|patch|compat|extra|standalone|helpy/i.test(inferredName)) {
    return "optional";
  }
  return "main";
}

/**
 * Matches an incoming archive name & filename ONLY against ACTIVE Nexus file slots so
 * archived, old, or removed slots are never accidentally targeted by auto-matching.
 * Scores both the slot display name AND the previous live archive filename (`latestFileName`).
 */
export function matchArchiveToActiveSlot(
  inferredName: string,
  slots: AuthorNexusFileSlot[],
  forcedSlot?: AuthorNexusFileSlot,
  rawArchiveFilename?: string
): {
  slot: AuthorNexusFileSlot | null;
  category: "main" | "optional" | "miscellaneous";
  isPrimary: boolean;
} {
  if (forcedSlot) {
    return {
      slot: forcedSlot,
      category: inferSlotUploadCategory(forcedSlot, inferredName),
      isPrimary: Boolean(forcedSlot.isPrimary),
    };
  }

  const activeSlots = partitionNexusSlots(slots).active;
  if (activeSlots.length === 0) {
    return {
      slot: null,
      category: inferSlotUploadCategory(null, inferredName),
      isPrimary: false,
    };
  }

  const targetTokens = stripVersionAndNoiseTokens(inferredName);
  const targetJoined = targetTokens.join("");
  const fileTokens = rawArchiveFilename
    ? stripVersionAndNoiseTokens(rawArchiveFilename)
    : targetTokens;
  const fileJoined = fileTokens.join("");
  if (!targetJoined && !fileJoined) {
    return {
      slot: null,
      category: inferSlotUploadCategory(null, inferredName),
      isPrimary: false,
    };
  }

  const scoreAgainst = (candTokens: string[], candJoined: string, refTokens: string[], refJoined: string): number => {
    if (candJoined.length < 3 || refJoined.length < 3) return 0;
    if (candJoined === refJoined) return 100;
    const candSet = new Set(candTokens);
    const refSet = new Set(refTokens);
    let shared = 0;
    for (const tok of candSet) {
      if (refSet.has(tok)) shared += 1;
    }
    if (shared > 0) {
      const precision = shared / candSet.size;
      const recall = shared / refSet.size;
      return Math.round(((precision + recall) / 2) * 85);
    }
    if (refJoined.includes(candJoined) || candJoined.includes(refJoined)) {
      const shorter = Math.min(refJoined.length, candJoined.length);
      const longer = Math.max(refJoined.length, candJoined.length);
      return Math.round((shorter / longer) * 60);
    }
    return 0;
  };

  let bestSlot: AuthorNexusFileSlot | null = null;
  let bestScore = 0;

  for (const slot of activeSlots) {
    const slotTokens = stripVersionAndNoiseTokens(slot.name);
    const slotJoined = slotTokens.join("");
    let score = scoreAgainst(slotTokens, slotJoined, targetTokens, targetJoined);

    // Also match against the previous live archive filename in this active slot
    // (e.g. "RuneSchema-Core-1.0.7.3-Vortex.zip" vs previous "RuneSchema-Core-1.0.7.2-Vortex.zip")!
    if (slot.latestFileName) {
      const prevTokens = stripVersionAndNoiseTokens(slot.latestFileName);
      const prevJoined = prevTokens.join("");
      const fnameScore = scoreAgainst(prevTokens, prevJoined, fileTokens, fileJoined);
      if (fnameScore > score) {
        score = fnameScore + 6; // Filename-lineage match is strongest signal for an override
      }
    }

    if (score > 0 && slot.isPrimary) {
      score += 3;
    } else if (score > 0 && (slot.category === "main" || slot.category === "update")) {
      score += 2;
    }

    if (score > bestScore && score >= 45) {
      bestScore = score;
      bestSlot = slot;
    }
  }

  return {
    slot: bestSlot,
    category: inferSlotUploadCategory(bestSlot, inferredName),
    isPrimary: Boolean(bestSlot?.isPrimary),
  };
}

export interface QueueChangelogPlanItem {
  id: string;
  nexusChangelog: string | null;
  curseforgeChangelog: string;
}

export interface ConsolidatedChangelogResult {
  text: string;
  lines: string[];
  generalLineCount: number;
  fileSectionCount: number;
  fileLineCount: number;
}

function cleanChangelogLines(raw: string): string[] {
  return raw
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
    .map((line) => line.replace(/^[-*•]+\s*/, "").trim())
    .filter((line) => line.length > 0);
}

/**
 * Consolidates optional top-level release notes AND every queued file's individual
 * changelog notes into one clean, deduplicated release changelog.
 * - Top-level notes appear first as `- <note>` bullets.
 * - Each queued file with notes is merged cleanly (`- [DisplayName] <note>` when
 *   `prefixWithFileName` is true, or `- <note>` when flat).
 */
export function buildConsolidatedChangelog(
  items: Pick<QueuedFileUpload, "id" | "displayName" | "archivePath" | "customChangelog">[],
  generalNotes: string,
  prefixWithFileName = true
): ConsolidatedChangelogResult {
  const lines: string[] = [];
  const seen = new Set<string>();

  const pushUnique = (formatted: string) => {
    const key = formatted.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    lines.push(formatted);
  };

  const generalLines = cleanChangelogLines(generalNotes || "");
  for (const line of generalLines) {
    pushUnique(`- ${line}`);
  }

  let fileSectionCount = 0;
  let fileLineCount = 0;
  const contributingFiles = items.filter((item) => cleanChangelogLines(item.customChangelog || "").length > 0);
  const shouldPrefix =
    prefixWithFileName && (contributingFiles.length > 1 || generalLines.length > 0);

  for (const item of contributingFiles) {
    const itemLines = cleanChangelogLines(item.customChangelog || "");
    if (itemLines.length === 0) continue;
    fileSectionCount += 1;
    const label =
      (item.displayName || "").trim() ||
      (item.archivePath || "").split(/[\\/]/).pop()?.replace(/\.(zip|7z|rar)$/i, "") ||
      "File";
    for (const line of itemLines) {
      fileLineCount += 1;
      if (shouldPrefix) {
        const alreadyPrefixed = line.toLowerCase().startsWith(`[${label.toLowerCase()}]`);
        pushUnique(alreadyPrefixed ? `- ${line}` : `- [${label}] ${line}`);
      } else {
        pushUnique(`- ${line}`);
      }
    }
  }

  return {
    text: lines.join("\n"),
    lines,
    generalLineCount: generalLines.length,
    fileSectionCount,
    fileLineCount,
  };
}

/**
 * Plans changelog attachment for a multi-file upload batch:
 * - Nexus v3 changelogs live at the mod+version level, so the FULL consolidated changelog
 *   (general notes + all per-file notes for that version) is posted ONCE per unique version.
 * - CurseForge changelogs live per-file, so every CurseForge file receives its own
 *   focused notes (combined with general notes if present), or the consolidated changelog.
 */
export function planQueueChangelogDispatch(
  items: Pick<
    QueuedFileUpload,
    "id" | "version" | "displayName" | "archivePath" | "customChangelog" | "toNexus" | "toCurseForge"
  >[],
  sharedChangelog: string,
  fallbackVersion: string,
  postChangelogToNexus: boolean,
  prefixWithFileName = true
): Map<string, QueueChangelogPlanItem> {
  const plan = new Map<string, QueueChangelogPlanItem>();
  const postedVersions = new Set<string>();

  // Group items by normalized version so Nexus v3 gets ONE consolidated changelog per version.
  const versionGroups = new Map<
    string,
    Pick<
      QueuedFileUpload,
      "id" | "version" | "displayName" | "archivePath" | "customChangelog" | "toNexus" | "toCurseForge"
    >[]
  >();
  for (const item of items) {
    const verKey = (item.version.trim() || fallbackVersion.trim() || "1.0.0").toLowerCase();
    const list = versionGroups.get(verKey) ?? [];
    list.push(item);
    versionGroups.set(verKey, list);
  }

  const consolidatedByVersion = new Map<string, string>();
  for (const [verKey, group] of versionGroups.entries()) {
    consolidatedByVersion.set(
      verKey,
      buildConsolidatedChangelog(group, sharedChangelog, prefixWithFileName).text
    );
  }

  for (const item of items) {
    const verKey = (item.version.trim() || fallbackVersion.trim() || "1.0.0").toLowerCase();
    const consolidatedForVersion = consolidatedByVersion.get(verKey) || "";

    let nexusChangelog: string | null = null;
    if (item.toNexus && postChangelogToNexus && consolidatedForVersion && !postedVersions.has(verKey)) {
      nexusChangelog = consolidatedForVersion;
      postedVersions.add(verKey);
    }

    const customLines = cleanChangelogLines(item.customChangelog || "");
    const curseforgeChangelog =
      customLines.length > 0
        ? buildConsolidatedChangelog([item], sharedChangelog, false).text
        : consolidatedForVersion;

    plan.set(item.id, {
      id: item.id,
      nexusChangelog,
      curseforgeChangelog,
    });
  }

  return plan;
}

const UPLOAD_DRAFT_PREFIX = "sync.author.uploadDraft.v1.";

export function uploadDraftStorageKey(modKey: string): string {
  return `${UPLOAD_DRAFT_PREFIX}${modKey}`;
}

export function isUploadDraftMeaningful(draft: Partial<StagedUploadDraft> | null): boolean {
  if (!draft) return false;
  if (Array.isArray(draft.fileQueue) && draft.fileQueue.length > 0) return true;
  if (typeof draft.changelog === "string" && draft.changelog.trim().length > 0) return true;
  if (typeof draft.archivePath === "string" && draft.archivePath.trim().length > 0) return true;
  if (typeof draft.pubNexusFileDesc === "string" && draft.pubNexusFileDesc.trim().length > 0) {
    return true;
  }
  return false;
}

/**
 * Returns true when an upload queue run should execute two-phase Atomic Staged Publishing:
 * Phase 1 uploads & finalises every queued Nexus file privately (`/v3/uploads/multipart`),
 * and Phase 2 claims all staged `upload_id`s onto their file slots back-to-back (~1–2s)
 * only if 100% of files staged cleanly.
 */
export function shouldUseAtomicStagePublish(
  targets: Pick<QueuedFileUpload, "toNexus" | "status">[],
  atomicEnabled: boolean
): boolean {
  if (!atomicEnabled) return false;
  const nexusCount = targets.filter((t) => t.toNexus && t.status !== "done").length;
  return nexusCount >= 2;
}

export function readStagedUploadDraft(
  modKey: string,
  storage?: Pick<Storage, "getItem">
): StagedUploadDraft | null {
  const store = storage ?? (typeof localStorage !== "undefined" ? localStorage : null);
  if (!store || !modKey) return null;
  try {
    const raw = store.getItem(uploadDraftStorageKey(modKey));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<StagedUploadDraft>;
    if (!isUploadDraftMeaningful(parsed)) return null;
    const sanitizedQueue: QueuedFileUpload[] = Array.isArray(parsed.fileQueue)
      ? parsed.fileQueue
          .filter(
            (q): q is QueuedFileUpload =>
              Boolean(q) && typeof q.archivePath === "string" && q.archivePath.trim().length > 0
          )
          .map((q) => {
            const hasStagedId =
              typeof q.stagedUploadId === "string" && q.stagedUploadId.trim().length > 0;
            const normalizedStatus =
              q.status === "uploading" || q.status === "staging"
                ? hasStagedId
                  ? "staged"
                  : "queued"
                : q.status === "staged" && !hasStagedId
                  ? "queued"
                  : q.status || "queued";
            return {
              ...q,
              stagedUploadId: hasStagedId ? q.stagedUploadId!.trim() : null,
              status: normalizedStatus,
              message:
                q.status === "uploading" || q.status === "staging" ? undefined : q.message,
            };
          })
      : [];
    return {
      savedAt: typeof parsed.savedAt === "number" ? parsed.savedAt : Date.now(),
      fileQueue: sanitizedQueue,
      changelog: typeof parsed.changelog === "string" ? parsed.changelog : "",
      changelogVersion:
        typeof parsed.changelogVersion === "string" ? parsed.changelogVersion : "",
      postChangelogToNexus: parsed.postChangelogToNexus !== false,
      atomicStagePublish: parsed.atomicStagePublish !== false,
      hideDuringUpload: Boolean(parsed.hideDuringUpload),
      archivePath: typeof parsed.archivePath === "string" ? parsed.archivePath : "",
      displayName: typeof parsed.displayName === "string" ? parsed.displayName : "",
      version: typeof parsed.version === "string" ? parsed.version : "",
      pubNexusSlotId: typeof parsed.pubNexusSlotId === "string" ? parsed.pubNexusSlotId : "",
      pubNexusCategory:
        parsed.pubNexusCategory === "optional" || parsed.pubNexusCategory === "miscellaneous"
          ? parsed.pubNexusCategory
          : "main",
      pubNexusFileDesc:
        typeof parsed.pubNexusFileDesc === "string" ? parsed.pubNexusFileDesc : "",
      pubNexusArchivePrev: parsed.pubNexusArchivePrev !== false,
      pubNexusUpdateVer: parsed.pubNexusUpdateVer !== false,
      pubNexusPrimaryMm: parsed.pubNexusPrimaryMm !== false,
      pubNexusAllowMm: parsed.pubNexusAllowMm !== false,
      pubNexusReqPopup: Boolean(parsed.pubNexusReqPopup),
      cfReleaseType:
        parsed.cfReleaseType === "beta" || parsed.cfReleaseType === "alpha"
          ? parsed.cfReleaseType
          : "release",
      cfChangelogType:
        parsed.cfChangelogType === "html" || parsed.cfChangelogType === "text"
          ? parsed.cfChangelogType
          : "markdown",
      cfManualHold: Boolean(parsed.cfManualHold),
      ghTag: typeof parsed.ghTag === "string" ? parsed.ghTag : "",
      ghReleaseTitle:
        typeof parsed.ghReleaseTitle === "string" ? parsed.ghReleaseTitle : "",
      ghDraft: Boolean(parsed.ghDraft),
      ghPrerelease: Boolean(parsed.ghPrerelease),
      ghUploadSha: parsed.ghUploadSha !== false,
    };
  } catch {
    return null;
  }
}

export function writeStagedUploadDraft(
  modKey: string,
  draft: StagedUploadDraft,
  storage?: Pick<Storage, "setItem" | "removeItem">
): boolean {
  const store = storage ?? (typeof localStorage !== "undefined" ? localStorage : null);
  if (!store || !modKey) return false;
  try {
    if (!isUploadDraftMeaningful(draft)) {
      store.removeItem(uploadDraftStorageKey(modKey));
      return false;
    }
    store.setItem(uploadDraftStorageKey(modKey), JSON.stringify(draft));
    return true;
  } catch {
    return false;
  }
}

export function clearStagedUploadDraft(
  modKey: string,
  storage?: Pick<Storage, "removeItem">
): void {
  const store = storage ?? (typeof localStorage !== "undefined" ? localStorage : null);
  if (!store || !modKey) return;
  try {
    store.removeItem(uploadDraftStorageKey(modKey));
  } catch {}
}

export function getStagedUploadDraftSummary(
  modKey: string,
  storage?: Pick<Storage, "getItem">
): { queuedCount: number; hasChangelog: boolean; hasArchive: boolean; savedAt: number } | null {
  const draft = readStagedUploadDraft(modKey, storage);
  if (!draft) return null;
  return {
    queuedCount: draft.fileQueue.filter((q) => q.status !== "done").length,
    hasChangelog: draft.changelog.trim().length > 0,
    hasArchive: draft.archivePath.trim().length > 0,
    savedAt: draft.savedAt,
  };
}

export interface ServerVsLocalClock {
  utcTime: string;
  utcDate: string;
  localTime: string;
  localDate: string;
  localTzLabel: string;
  offsetLabel: string;
  dayDiffers: boolean;
}

/**
 * Formats Nexus Mods / CurseForge server time (UTC) side-by-side with the user's
 * local clock so upload windows, release dates, and daily cutoffs are unmistakable.
 */
export function formatServerVsLocalClock(now: Date = new Date()): ServerVsLocalClock {
  const utcDate = new Intl.DateTimeFormat("en-US", {
    timeZone: "UTC",
    month: "short",
    day: "numeric",
  }).format(now);
  const utcTime = new Intl.DateTimeFormat("en-GB", {
    timeZone: "UTC",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(now);

  const localDate = new Intl.DateTimeFormat(undefined, {
    month: "short",
    day: "numeric",
  }).format(now);
  const localTime = new Intl.DateTimeFormat(undefined, {
    hour: "numeric",
    minute: "2-digit",
  }).format(now);

  const tzParts = new Intl.DateTimeFormat(undefined, {
    timeZoneName: "short",
  }).formatToParts(now);
  const localTzLabel =
    tzParts.find((p) => p.type === "timeZoneName")?.value || "Local";

  // JS getTimezoneOffset() is minutes WEST of UTC (e.g. MST = +420 => UTC-7)
  const offsetMins = -now.getTimezoneOffset();
  const sign = offsetMins >= 0 ? "+" : "-";
  const absMins = Math.abs(offsetMins);
  const hrs = Math.floor(absMins / 60);
  const mins = absMins % 60;
  const offsetLabel =
    mins === 0
      ? `UTC${sign}${hrs}`
      : `UTC${sign}${hrs}:${String(mins).padStart(2, "0")}`;

  const utcYmd = `${now.getUTCFullYear()}-${now.getUTCMonth()}-${now.getUTCDate()}`;
  const localYmd = `${now.getFullYear()}-${now.getMonth()}-${now.getDate()}`;

  return {
    utcTime: `${utcTime} UTC`,
    utcDate,
    localTime,
    localDate,
    localTzLabel,
    offsetLabel,
    dayDiffers: utcYmd !== localYmd,
  };
}

export const LARGE_UPLOAD_THRESHOLD_BYTES = 50 * 1024 * 1024; // 50 MB

/**
 * Smart parallel upload scheduler:
 * - Runs up to `maxConcurrent` (default 3) files in parallel so multiple small archives
 *   finish simultaneously — and small files keep uploading right alongside an in-flight large file!
 * - Caps large archives (`>= largeThresholdBytes`) at `maxLargeConcurrent` (default 1) so
 *   multi-hundred-MB / GB multipart uploads don't fight each other for memory or bandwidth.
 */
export async function runSmartConcurrentQueue<T>(options: {
  items: T[];
  getSizeBytes: (item: T) => number | null | undefined;
  worker: (item: T) => Promise<void>;
  maxConcurrent?: number;
  maxLargeConcurrent?: number;
  largeThresholdBytes?: number;
}): Promise<void> {
  const {
    items,
    getSizeBytes,
    worker,
    maxConcurrent = 3,
    maxLargeConcurrent = 1,
    largeThresholdBytes = LARGE_UPLOAD_THRESHOLD_BYTES,
  } = options;
  if (items.length === 0) return;

  const isLarge = (item: T) => (getSizeBytes(item) ?? 0) >= largeThresholdBytes;
  const pendingLarge: T[] = [];
  const pendingSmall: T[] = [];
  for (const item of items) {
    if (isLarge(item)) pendingLarge.push(item);
    else pendingSmall.push(item);
  }

  let activeTotal = 0;
  let activeLarge = 0;

  await new Promise<void>((resolve) => {
    const pump = () => {
      if (pendingLarge.length === 0 && pendingSmall.length === 0 && activeTotal === 0) {
        resolve();
        return;
      }
      while (activeTotal < maxConcurrent) {
        let next: T | undefined;
        let nextIsLarge = false;
        // Start a large file immediately if the large lane is free so small files overlap with it!
        if (activeLarge < maxLargeConcurrent && pendingLarge.length > 0) {
          next = pendingLarge.shift();
          nextIsLarge = true;
        } else if (pendingSmall.length > 0) {
          next = pendingSmall.shift();
          nextIsLarge = false;
        } else {
          break;
        }
        if (!next) break;
        activeTotal += 1;
        if (nextIsLarge) activeLarge += 1;
        const current = next;
        const currentIsLarge = nextIsLarge;
        void Promise.resolve()
          .then(() => worker(current))
          .finally(() => {
            activeTotal -= 1;
            if (currentIsLarge) activeLarge -= 1;
            pump();
          });
      }
    };
    pump();
  });
}

/**
 * Formats an ISO timestamp (e.g. Nexus `lastFileUploadedAt`) into both Local and UTC
 * strings so authors can read upload timestamps cleanly in either frame of reference.
 */
export function formatDualTimestamp(
  iso: string | null | undefined
): { local: string; utc: string } | null {
  if (!iso || !iso.trim()) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  const local = new Intl.DateTimeFormat(undefined, {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  }).format(d);
  const utc =
    new Intl.DateTimeFormat("en-US", {
      timeZone: "UTC",
      month: "short",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    }).format(d) + " UTC";
  return { local, utc };
}

