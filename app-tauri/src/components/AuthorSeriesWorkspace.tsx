import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { open as openDialog, save as saveDialog } from "@tauri-apps/plugin-dialog";
import {
  AlertCircle,
  ArrowLeft,
  Check,
  CheckCircle2,
  Download,
  ExternalLink,
  FileArchive,
  FileText,
  FolderPlus,
  ImagePlus,
  Layers,
  Loader2,
  Package,
  Plus,
  RefreshCw,
  Search,
  Sparkles,
  Trash2,
  Upload,
  UploadCloud,
  X,
  Zap,
} from "lucide-react";
import { confirm as confirmDialog } from "./ConfirmationDialog";
import { api, formatBytes } from "../lib/tauri";
import { openLink } from "../lib/providerLinks";
import type { AuthorNexusFileSlot, AuthorPublishProgressEvent } from "../types";
import type { UnifiedModEntry } from "./AuthorPublishView";
import {
  formatCompactFileSize,
  formatSlotOptionLabel,
  LARGE_UPLOAD_THRESHOLD_BYTES,
  matchArchiveToActiveSlot,
  partitionNexusSlots,
  runSmartConcurrentQueue,
} from "../lib/authorFileSlots";
import {
  buildSeriesChangelogForMod,
  createAuthorCollection,
  createAuthorCollectionFromSeries,
  createAuthorSeries,
  deleteAuthorCollection,
  deleteAuthorSeries,
  matchArchiveToSeriesMod,
  renameAuthorSeries,
  setSeriesModKeys,
  updateAuthorCollection,
  updateAuthorSeriesMeta,
  useAuthorCollections,
  useAuthorSeries,
  type AuthorCollectionModEntry,
  type SeriesChangelogMode,
} from "../lib/authorSeries";

interface SeriesFileUploadLine {
  id: string;
  targetSlotId: string;
  archivePath: string;
  archiveSizeBytes: number | null;
  versionOverride: string;
  stagedUploadId?: string | null;
  status: "idle" | "staging" | "staged" | "uploading" | "done" | "error";
  message?: string;
}

interface SeriesRowState {
  modKey: string;
  loadingSlots: boolean;
  slotsError?: string | null;
  slots: AuthorNexusFileSlot[];
  entries: SeriesFileUploadLine[];
}

function makeUploadLine(targetSlotId = ""): SeriesFileUploadLine {
  return {
    id: `line-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    targetSlotId,
    archivePath: "",
    archiveSizeBytes: null,
    versionOverride: "",
    status: "idle",
  };
}

interface AuthorSeriesWorkspaceProps {
  mode: "series" | "collection";
  activeId: string;
  allMods: UnifiedModEntry[];
  authorName?: string;
  onSelectId: (id: string) => void;
  onBack: () => void;
  onOpenCollection?: (collectionId: string) => void;
  onCompleted?: () => void;
}

function fileBasename(p: string): string {
  return p.split(/[\\/]/).pop() || p;
}

function pickDefaultMainSlot(slots: AuthorNexusFileSlot[]): AuthorNexusFileSlot | null {
  const { active } = partitionNexusSlots(slots);
  if (active.length === 0) return null;
  return (
    active.find((s) => s.isPrimary) ??
    active.find((s) => (s.category || "").toLowerCase() === "main") ??
    active[0]
  );
}

function parseCollectionIdInput(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return "";
  const m = trimmed.match(/collections\/([A-Za-z0-9_-]+)/i);
  if (m && m[1]) return m[1];
  return trimmed;
}

async function resizeImageFileToDataUrl(file: File, size = 128): Promise<string> {
  const dataUrl = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ""));
    reader.onerror = () => reject(new Error("Could not read icon file."));
    reader.readAsDataURL(file);
  });
  return new Promise<string>((resolve, reject) => {
    const img = new Image();
    img.onload = () => {
      try {
        const canvas = document.createElement("canvas");
        canvas.width = size;
        canvas.height = size;
        const ctx = canvas.getContext("2d");
        if (!ctx) {
          resolve(dataUrl);
          return;
        }
        const srcSize = Math.min(img.width, img.height);
        const sx = Math.max(0, (img.width - srcSize) / 2);
        const sy = Math.max(0, (img.height - srcSize) / 2);
        ctx.drawImage(img, sx, sy, srcSize, srcSize, 0, 0, size, size);
        const out = canvas.toDataURL("image/webp", 0.86);
        resolve(out.startsWith("data:image/") ? out : canvas.toDataURL("image/png"));
      } catch {
        resolve(dataUrl);
      }
    };
    img.onerror = () => reject(new Error("Unsupported image format."));
    img.src = dataUrl;
  });
}

function countNonEmptyLines(raw: string | undefined): number {
  if (!raw) return 0;
  return raw
    .replace(/\r\n/g, "\n")
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean).length;
}

export function AuthorSeriesWorkspace({
  mode,
  activeId,
  allMods,
  authorName = "",
  onSelectId,
  onBack,
  onOpenCollection,
  onCompleted,
}: AuthorSeriesWorkspaceProps) {
  const seriesList = useAuthorSeries();
  const collectionsList = useAuthorCollections();

  const [creatingName, setCreatingName] = useState("");
  const [showCreateForm, setShowCreateForm] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const [renameDraft, setRenameDraft] = useState("");
  const [editingMembers, setEditingMembers] = useState(false);
  const [memberSearch, setMemberSearch] = useState("");
  const [iconPickerOpen, setIconPickerOpen] = useState(false);
  const iconFileInputRef = useRef<HTMLInputElement | null>(null);

  // Series Batch Update state
  const [sharedVersion, setSharedVersion] = useState("");
  const [sharedChangelog, setSharedChangelog] = useState("");
  const [changelogMode, setChangelogMode] = useState<SeriesChangelogMode>("individual");
  const [perModNotes, setPerModNotes] = useState<Record<string, string>>({});
  const [expandedNotesByKey, setExpandedNotesByKey] = useState<Record<string, boolean>>({});
  const [showMergedPreview, setShowMergedPreview] = useState(false);
  const [postChangelog, setPostChangelog] = useState(true);
  const [archivePrevious, setArchivePrevious] = useState(true);
  const [updateModVersion, setUpdateModVersion] = useState(true);
  const [atomicStagePublish, setAtomicStagePublish] = useState(true);
  const [atomicPhase, setAtomicPhase] = useState<{
    step: "staging" | "publishing" | "collection";
    done: number;
    total: number;
  } | null>(null);

  const [rowsByKey, setRowsByKey] = useState<Record<string, SeriesRowState>>({});
  const [running, setRunning] = useState(false);
  const [notice, setNotice] = useState<{ text: string; url?: string } | null>(null);
  const [progressByFile, setProgressByFile] = useState<Record<string, AuthorPublishProgressEvent>>({});

  // Collection Builder state
  const [colPushRevision, setColPushRevision] = useState(true);
  const [colBusy, setColBusy] = useState(false);

  const activeSeries = useMemo(
    () => (mode === "series" ? seriesList.find((s) => s.id === activeId) ?? null : null),
    [mode, seriesList, activeId]
  );

  const activeCollection = useMemo(
    () => (mode === "collection" ? collectionsList.find((c) => c.id === activeId) ?? null : null),
    [mode, collectionsList, activeId]
  );

  const byModKey = useMemo(() => new Map(allMods.map((m) => [m.key, m])), [allMods]);

  const memberModKeys = useMemo(() => {
    if (mode === "series") return activeSeries?.modKeys ?? [];
    return (activeCollection?.mods ?? []).map((m) => m.modKey);
  }, [mode, activeSeries, activeCollection]);

  const memberMods = useMemo(
    () =>
      memberModKeys
        .map((k) => byModKey.get(k))
        .filter((m): m is UnifiedModEntry => Boolean(m)),
    [memberModKeys, byModKey]
  );

  const activeIconUrl =
    mode === "series" ? activeSeries?.iconUrl ?? null : activeCollection?.iconUrl ?? null;
  const activeName =
    mode === "series"
      ? activeSeries?.name ?? "Series"
      : activeCollection?.name ?? "Collection";
  const heroBgUrl = activeIconUrl || memberMods.find((m) => m.thumbnailUrl)?.thumbnailUrl || null;

  // Listen for live per-file upload progress
  useEffect(() => {
    let unlisten: (() => void) | undefined;
    void listen<AuthorPublishProgressEvent>("author-publish-progress", (e) => {
      const fn = e.payload.fileName?.trim();
      if (!fn) return;
      setProgressByFile((prev) => ({ ...prev, [fn]: e.payload }));
    }).then((fn) => {
      unlisten = fn;
    });
    return () => {
      unlisten?.();
    };
  }, []);

  // Load live Nexus file slots for member mods
  const loadSlotsForMods = useCallback(async (mods: UnifiedModEntry[]) => {
    const nexusMods = mods.filter((m) => Boolean(m.nexusV3Id || m.nexusModId));
    setRowsByKey((prev) => {
      const next = { ...prev };
      for (const m of mods) {
        if (!next[m.key]) {
          next[m.key] = {
            modKey: m.key,
            loadingSlots: Boolean(m.nexusV3Id || m.nexusModId),
            slots: [],
            entries: [makeUploadLine("")],
          };
        }
      }
      return next;
    });

    await runSmartConcurrentQueue({
      items: nexusMods,
      getSizeBytes: () => 0,
      maxConcurrent: 3,
      worker: async (mod) => {
        setRowsByKey((prev) => ({
          ...prev,
          [mod.key]: {
            ...(prev[mod.key] ?? {
              modKey: mod.key,
              slots: [],
              entries: [makeUploadLine("")],
            }),
            loadingSlots: true,
            slotsError: null,
          },
        }));
        try {
          const [, slots] = await api.authorListNexusModFiles(
            mod.nexusV3Id || null,
            mod.nexusModId || null
          );
          const defSlot = pickDefaultMainSlot(slots);
          setRowsByKey((prev) => {
            const cur = prev[mod.key];
            const existingEntries =
              cur && cur.entries.length > 0 ? cur.entries : [makeUploadLine(defSlot?.id ?? "")];
            const hydratedEntries = existingEntries.map((line, idx) => {
              const keep = line.targetSlotId && slots.some((s) => s.id === line.targetSlotId);
              if (keep) return line;
              if (idx === 0) return { ...line, targetSlotId: defSlot?.id ?? "" };
              return line;
            });
            return {
              ...prev,
              [mod.key]: {
                ...(cur ?? { modKey: mod.key, entries: hydratedEntries }),
                loadingSlots: false,
                slotsError: null,
                slots,
                entries: hydratedEntries,
              },
            };
          });
        } catch (e) {
          setRowsByKey((prev) => ({
            ...prev,
            [mod.key]: {
              ...(prev[mod.key] ?? {
                modKey: mod.key,
                slots: [],
                entries: [makeUploadLine("")],
              }),
              loadingSlots: false,
              slotsError: String(e),
            },
          }));
        }
      },
    });
  }, []);

  useEffect(() => {
    if (memberMods.length === 0) return;
    void loadSlotsForMods(memberMods);
  }, [mode, activeId, memberMods.length, loadSlotsForMods]);

  const setActiveIcon = useCallback(
    (iconUrl: string | null) => {
      if (mode === "series" && activeSeries) {
        updateAuthorSeriesMeta(activeSeries.id, { iconUrl });
      } else if (mode === "collection" && activeCollection) {
        updateAuthorCollection(activeCollection.id, { iconUrl });
      }
    },
    [mode, activeSeries, activeCollection]
  );

  const updateLine = useCallback(
    (modKey: string, lineId: string, patch: Partial<SeriesFileUploadLine>) => {
      setRowsByKey((prev) => {
        const cur = prev[modKey];
        if (!cur) return prev;
        return {
          ...prev,
          [modKey]: {
            ...cur,
            entries: cur.entries.map((l) => (l.id === lineId ? { ...l, ...patch } : l)),
          },
        };
      });
    },
    []
  );

  const addFileLineToMod = useCallback((modKey: string) => {
    setRowsByKey((prev) => {
      const cur = prev[modKey] ?? {
        modKey,
        loadingSlots: false,
        slots: [],
        entries: [makeUploadLine("")],
      };
      const usedSlotIds = new Set(cur.entries.map((e) => e.targetSlotId).filter(Boolean));
      const { active } = partitionNexusSlots(cur.slots);
      const nextUnusedSlot = active.find((s) => !usedSlotIds.has(s.id));
      return {
        ...prev,
        [modKey]: {
          ...cur,
          entries: [...cur.entries, makeUploadLine(nextUnusedSlot?.id ?? "")],
        },
      };
    });
  }, []);

  const removeFileLineFromMod = useCallback((modKey: string, lineId: string) => {
    setRowsByKey((prev) => {
      const cur = prev[modKey];
      if (!cur || cur.entries.length <= 1) return prev;
      return {
        ...prev,
        [modKey]: {
          ...cur,
          entries: cur.entries.filter((l) => l.id !== lineId),
        },
      };
    });
  }, []);

  const assignArchiveToLine = useCallback(
    async (modKey: string, lineId: string, path: string) => {
      const sizes = await api.authorStatArchiveSizes([path]).catch(() => [null]);
      const sz = sizes[0] ?? null;
      setRowsByKey((prev) => {
        const cur = prev[modKey] ?? {
          modKey,
          loadingSlots: false,
          slots: [],
          entries: [makeUploadLine("")],
        };
        const fn = fileBasename(path);
        const slotMatch =
          cur.slots.length > 0 ? matchArchiveToActiveSlot(fn, cur.slots, undefined, fn) : null;
        return {
          ...prev,
          [modKey]: {
            ...cur,
            entries: cur.entries.map((l) =>
              l.id === lineId
                ? {
                    ...l,
                    archivePath: path,
                    archiveSizeBytes: sz,
                    targetSlotId: l.targetSlotId || slotMatch?.slot?.id || "",
                    stagedUploadId: null,
                    status: "idle",
                    message: undefined,
                  }
                : l
            ),
          },
        };
      });
    },
    []
  );

  const handleBulkPickArchives = useCallback(async () => {
    if (memberMods.length === 0) return;
    const picked = await openDialog({
      multiple: true,
      title: `Pick archives for "${activeName}"`,
      filters: [{ name: "Mod Archives", extensions: ["zip", "7z", "rar"] }],
    });
    const paths = Array.isArray(picked) ? picked : typeof picked === "string" && picked ? [picked] : [];
    if (paths.length === 0) return;

    const sizes = await api.authorStatArchiveSizes(paths).catch(() => paths.map(() => null));
    const candidates = memberMods.map((m) => ({
      key: m.key,
      name: m.name,
      latestFileNames: (rowsByKey[m.key]?.slots ?? [])
        .map((s) => s.latestFileName)
        .filter((x): x is string => Boolean(x)),
    }));

    let matchedCount = 0;
    const unmatched: string[] = [];
    const grouped: Record<string, { path: string; size: number | null; fn: string }[]> = {};

    paths.forEach((p, idx) => {
      const fn = fileBasename(p);
      const hit = matchArchiveToSeriesMod(fn, candidates);
      if (hit) {
        if (!grouped[hit.key]) grouped[hit.key] = [];
        grouped[hit.key].push({ path: p, size: sizes[idx] ?? null, fn });
        matchedCount += 1;
      } else {
        unmatched.push(fn);
      }
    });

    if (matchedCount > 0) {
      setRowsByKey((prev) => {
        const next = { ...prev };
        for (const [k, files] of Object.entries(grouped)) {
          const cur = next[k] ?? {
            modKey: k,
            loadingSlots: false,
            slots: [],
            entries: [makeUploadLine("")],
          };
          const updatedEntries = [...cur.entries];
          for (const f of files) {
            const matchedSlot =
              cur.slots.length > 0
                ? matchArchiveToActiveSlot(f.fn, cur.slots, undefined, f.fn).slot
                : null;
            // Reuse a matching slot line, or an empty line, or append a new line for multi-file mods!
            let idx = matchedSlot
              ? updatedEntries.findIndex(
                  (e) => e.targetSlotId === matchedSlot.id && !e.archivePath.trim()
                )
              : -1;
            if (idx === -1) {
              idx = updatedEntries.findIndex((e) => !e.archivePath.trim());
            }
            if (idx === -1 && matchedSlot) {
              idx = updatedEntries.findIndex((e) => e.targetSlotId === matchedSlot.id);
            }
            if (idx >= 0) {
              updatedEntries[idx] = {
                ...updatedEntries[idx],
                targetSlotId: matchedSlot?.id || updatedEntries[idx].targetSlotId,
                archivePath: f.path,
                archiveSizeBytes: f.size,
                stagedUploadId: null,
                status: "idle",
                message: undefined,
              };
            } else {
              updatedEntries.push({
                ...makeUploadLine(matchedSlot?.id ?? ""),
                archivePath: f.path,
                archiveSizeBytes: f.size,
              });
            }
          }
          next[k] = { ...cur, entries: updatedEntries };
        }
        return next;
      });
    }
    setNotice({
      text:
        unmatched.length === 0
          ? `Auto-matched all ${matchedCount} archive${matchedCount === 1 ? "" : "s"} to mods in "${activeName}".`
          : `Matched ${matchedCount} archive${matchedCount === 1 ? "" : "s"}. Could not auto-match: ${unmatched.join(", ")} — assign manually below.`,
    });
  }, [memberMods, activeName, rowsByKey]);

  const readyUploadTasks = useMemo(() => {
    const tasks: { mod: UnifiedModEntry; line: SeriesFileUploadLine }[] = [];
    for (const mod of memberMods) {
      if (!mod.nexusV3Id && !mod.nexusModId) continue;
      const row = rowsByKey[mod.key];
      if (!row) continue;
      for (const line of row.entries) {
        if (line.archivePath.trim() && line.status !== "done") {
          tasks.push({ mod, line });
        }
      }
    }
    return tasks;
  }, [memberMods, rowsByKey]);

  const readyMods = useMemo(() => {
    const seen = new Set<string>();
    const out: UnifiedModEntry[] = [];
    for (const t of readyUploadTasks) {
      if (!seen.has(t.mod.key)) {
        seen.add(t.mod.key);
        out.push(t.mod);
      }
    }
    return out;
  }, [readyUploadTasks]);

  const totalSelectedBytes = useMemo(
    () =>
      readyUploadTasks.reduce((sum, t) => sum + (t.line.archiveSizeBytes ?? 0), 0),
    [readyUploadTasks]
  );

  const mergedChangelogPreview = useMemo(() => {
    const scope = readyMods.length > 0 ? readyMods : memberMods;
    return buildSeriesChangelogForMod({
      mode: "merged",
      sharedNotes: sharedChangelog,
      perModNotes,
      modKey: scope[0]?.key || "",
      targetMods: scope.map((m) => ({ key: m.key, name: m.name })),
    });
  }, [readyMods, memberMods, sharedChangelog, perModNotes]);

  const mergedPreviewLines = useMemo(
    () => countNonEmptyLines(mergedChangelogPreview),
    [mergedChangelogPreview]
  );

  /**
   * Shared atomic batch publisher used by BOTH Series and Collections.
   * When `atomicStagePublish` is on and 2+ files are queued:
   *  - Phase 1 stages EVERY archive on Nexus v3 (`/v3/uploads`) in parallel (up to 3x, max 1 large >= 50 MB).
   *    Nothing goes live yet. Already-staged files reuse their `stagedUploadId` cleanly on retry!
   *  - If any archive fails staging, aborts BEFORE publishing any mod.
   *  - Phase 2 commits all staged files rapidly together so every mod goes live in one sweep!
   */
  const executeAtomicUploadBatch = async (
    tasks: { mod: UnifiedModEntry; line: SeriesFileUploadLine }[]
  ): Promise<{ succeeded: number; failed: number; abortedAtStage: boolean }> => {
    const useAtomic = atomicStagePublish && tasks.length >= 2;
    const stagedIds = new Map<string, string>();
    for (const t of tasks) {
      if (t.line.stagedUploadId) stagedIds.set(t.line.id, t.line.stagedUploadId);
    }

    if (useAtomic) {
      let stageDone = 0;
      let stageFailed = 0;
      setAtomicPhase({ step: "staging", done: 0, total: tasks.length });

      await runSmartConcurrentQueue({
        items: tasks,
        getSizeBytes: (t) => t.line.archiveSizeBytes ?? 0,
        maxConcurrent: 3,
        maxLargeConcurrent: 1,
        largeThresholdBytes: LARGE_UPLOAD_THRESHOLD_BYTES,
        worker: async ({ mod, line }) => {
          if (stagedIds.has(line.id)) {
            stageDone += 1;
            setAtomicPhase({ step: "staging", done: stageDone, total: tasks.length });
            return;
          }
          updateLine(mod.key, line.id, {
            status: "staging",
            message: "Staging on Nexus (not live yet)…",
          });
          try {
            const staged = await api.authorStageNexusUpload(line.archivePath);
            stagedIds.set(line.id, staged.uploadId);
            stageDone += 1;
            setAtomicPhase({ step: "staging", done: stageDone, total: tasks.length });
            updateLine(mod.key, line.id, {
              stagedUploadId: staged.uploadId,
              status: "staged",
              message: "Staged on Nexus — waiting to publish together",
            });
          } catch (e) {
            stageFailed += 1;
            updateLine(mod.key, line.id, {
              stagedUploadId: null,
              status: "error",
              message: `Staging failed: ${String(e)}`,
            });
          }
        },
      });

      if (stageFailed > 0) {
        setAtomicPhase(null);
        return { succeeded: 0, failed: stageFailed, abortedAtStage: true };
      }
    }

    // Phase 2 (or direct single-file upload): Publish all staged files together
    let succeeded = 0;
    let failed = 0;
    let publishDone = 0;
    if (useAtomic) {
      setAtomicPhase({ step: "publishing", done: 0, total: tasks.length });
    }
    const targetList = readyMods.map((m) => ({ key: m.key, name: m.name }));
    const postedChangelogKeys = new Set<string>();

    await runSmartConcurrentQueue({
      items: tasks,
      getSizeBytes: (t) => (useAtomic ? 0 : t.line.archiveSizeBytes ?? 0),
      maxConcurrent: 3,
      maxLargeConcurrent: 1,
      largeThresholdBytes: LARGE_UPLOAD_THRESHOLD_BYTES,
      worker: async ({ mod, line }) => {
        const row = rowsByKey[mod.key];
        if (!row || !line.archivePath.trim()) return;
        const targetSlot = row.slots.find((s) => s.id === line.targetSlotId) ?? null;
        const ver =
          line.versionOverride.trim() ||
          sharedVersion.trim() ||
          targetSlot?.latestVersion?.trim() ||
          "1.0.0";
        const displayName =
          targetSlot?.name ||
          fileBasename(line.archivePath).replace(/\.(zip|7z|rar)$/i, "") ||
          mod.name;
        const catRaw = (targetSlot?.category || "main").toLowerCase();
        const category: "main" | "optional" | "miscellaneous" =
          catRaw === "optional"
            ? "optional"
            : catRaw === "miscellaneous" || catRaw === "misc"
              ? "miscellaneous"
              : "main";

        const changelogDedupKey = `${mod.key}::${ver.toLowerCase()}`;
        let computedChangelog = "";
        if (postChangelog && !postedChangelogKeys.has(changelogDedupKey)) {
          postedChangelogKeys.add(changelogDedupKey);
          computedChangelog = buildSeriesChangelogForMod({
            mode: changelogMode,
            sharedNotes: sharedChangelog,
            perModNotes,
            modKey: mod.key,
            targetMods: targetList,
          });
        }

        const stagedId = stagedIds.get(line.id) ?? line.stagedUploadId ?? null;
        updateLine(mod.key, line.id, {
          status: "uploading",
          message: stagedId ? "Publishing staged file…" : "Uploading to Nexus Mods…",
        });

        try {
          const res = await api.authorPublishNexus({
            v3ModId: mod.nexusV3Id || null,
            gameScopedModId: mod.nexusModId || null,
            fileId: targetSlot?.id || null,
            archivePath: line.archivePath,
            displayName,
            version: ver,
            category,
            description: null,
            changelog: computedChangelog || null,
            archiveExistingVersion: archivePrevious,
            updateModVersion: category === "main" && updateModVersion,
            primaryModManagerDownload: category === "main" && Boolean(targetSlot?.isPrimary),
            allowModManagerDownload: true,
            showRequirementsPopUp: false,
            stagedUploadId: stagedId,
          });
          succeeded += 1;
          publishDone += 1;
          if (useAtomic) {
            setAtomicPhase({ step: "publishing", done: publishDone, total: tasks.length });
          }
          updateLine(mod.key, line.id, {
            stagedUploadId: null,
            status: "done",
            message: res.message,
          });
        } catch (e) {
          failed += 1;
          publishDone += 1;
          if (useAtomic) {
            setAtomicPhase({ step: "publishing", done: publishDone, total: tasks.length });
          }
          updateLine(mod.key, line.id, {
            status: "error",
            message: String(e),
          });
        }
      },
    });

    setAtomicPhase(null);
    return { succeeded, failed, abortedAtStage: false };
  };

  const handleRunSeriesUpdate = async () => {
    if (running || readyUploadTasks.length === 0 || !activeSeries) return;
    setRunning(true);
    setNotice(null);
    setProgressByFile({});
    const { succeeded, failed, abortedAtStage } = await executeAtomicUploadBatch(readyUploadTasks);
    setRunning(false);
    if (abortedAtStage) {
      setNotice({
        text: `Staging paused: ${failed} file${failed === 1 ? "" : "s"} failed to stage — zero mods went live. Fix or click Update again; already-staged files will be reused.`,
      });
      return;
    }
    setNotice({
      text:
        failed === 0
          ? `Published all ${succeeded} file${succeeded === 1 ? "" : "s"} in "${activeSeries.name}" together ✓`
          : `Published ${succeeded} file${succeeded === 1 ? "" : "s"} · ${failed} failed — fix or click Update to retry failed files.`,
    });
    if (succeeded > 0) {
      onCompleted?.();
      void loadSlotsForMods(memberMods);
    }
  };

  /* ===================== COLLECTION ACTIONS ===================== */

  const updateCollectionMod = useCallback(
    (modKey: string, patch: Partial<AuthorCollectionModEntry>) => {
      if (!activeCollection) return;
      const nextMods = activeCollection.mods.map((m) =>
        m.modKey === modKey ? { ...m, ...patch } : m
      );
      updateAuthorCollection(activeCollection.id, { mods: nextMods });
    },
    [activeCollection]
  );

  const removeCollectionMod = useCallback(
    (modKey: string) => {
      if (!activeCollection) return;
      updateAuthorCollection(activeCollection.id, {
        mods: activeCollection.mods.filter((m) => m.modKey !== modKey),
      });
    },
    [activeCollection]
  );

  const collectionModPayload = useMemo(() => {
    if (!activeCollection) return [];
    return activeCollection.mods
      .map((entry) => {
        const m = byModKey.get(entry.modKey);
        if (!m || !m.nexusModId || m.nexusModId <= 0) return null;
        const row = rowsByKey[m.key];
        const preferredSlotId = entry.slotId || row?.entries[0]?.targetSlotId || "";
        const slot =
          row?.slots.find((s) => s.id === preferredSlotId) ??
          pickDefaultMainSlot(row?.slots ?? []);
        return {
          name: m.name,
          version: slot?.latestVersion?.trim() || "1.0.0",
          nexusModId: m.nexusModId,
          fileId: slot?.liveFileId ?? null,
          fileName: slot?.latestFileName ?? null,
          sizeBytes: slot?.sizeBytes ?? null,
          optional: entry.optional,
          phase: entry.phase,
          author: authorName || null,
          notes: entry.notes.trim() || null,
        };
      })
      .filter((x): x is NonNullable<typeof x> => Boolean(x));
  }, [activeCollection, byModKey, rowsByKey, authorName]);

  const handleExportCollectionZip = async () => {
    if (!activeCollection || colBusy) return;
    const cleanName = activeCollection.name.trim();
    if (!cleanName) {
      setNotice({ text: "Enter a collection name before exporting." });
      return;
    }
    const safeSlug =
      cleanName.replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "") || "collection";
    const outPath = await saveDialog({
      title: `Export Nexus/Vortex Collection Bundle (${cleanName})`,
      defaultPath: `${safeSlug}-collection.zip`,
      filters: [{ name: "Collection Bundle (.zip)", extensions: ["zip"] }],
    });
    if (!outPath) return;

    setColBusy(true);
    setNotice(null);
    try {
      const res = await api.authorExportNexusCollection({
        name: cleanName,
        author: authorName.trim() || "Dragonwilds Author",
        summary: (activeCollection.summary || "").trim(),
        description: (activeCollection.description || "").trim(),
        gameDomain: "runescapedragonwilds",
        outputZipPath: outPath,
        mods: collectionModPayload,
      });
      setNotice({ text: res.message, url: res.url });
    } catch (e) {
      setNotice({ text: `Export failed: ${String(e)}` });
    } finally {
      setColBusy(false);
    }
  };

  const handlePushNexusCollection = async () => {
    if (!activeCollection || colBusy) return;
    const cid = parseCollectionIdInput(activeCollection.nexusCollectionId || "");
    const cleanName = activeCollection.name.trim();
    const hasModUploads = readyUploadTasks.length > 0;

    if (!hasModUploads && !cid) {
      setNotice({
        text: "Paste your Nexus Collection ID/URL to push to Nexus, or attach updated mod archives below to stage & publish mods together.",
      });
      return;
    }
    if (cid && (cleanName.length < 3 || cleanName.length > 36)) {
      setNotice({ text: "Nexus Mods requires collection names to be between 3 and 36 characters." });
      return;
    }

    setColBusy(true);
    setNotice(null);
    setProgressByFile({});
    try {
      let publishedFilesCount = 0;

      // Phase 1 & 2: If any mods in this Collection have staged archives, stage all on Nexus first and publish together!
      if (hasModUploads) {
        const batchRes = await executeAtomicUploadBatch(readyUploadTasks);
        if (batchRes.abortedAtStage) {
          setNotice({
            text: `Collection staging paused: ${batchRes.failed} file${batchRes.failed === 1 ? "" : "s"} failed to stage — zero mods or collection revisions were published. Retry to reuse already-staged files.`,
          });
          return;
        }
        publishedFilesCount = batchRes.succeeded;
        if (batchRes.failed > 0) {
          setNotice({
            text: `Published ${batchRes.succeeded} file${batchRes.succeeded === 1 ? "" : "s"} · ${batchRes.failed} failed — collection revision was held so it doesn't reference stale files. Retry failed files.`,
          });
          if (batchRes.succeeded > 0) {
            onCompleted?.();
            await loadSlotsForMods(memberMods);
          }
          return;
        }
      }

      // Refresh live Nexus file IDs so the pushed collection revision references the brand-new published files!
      let freshModsPayload = collectionModPayload;
      if (publishedFilesCount > 0) {
        const freshSlotsByKey = new Map<string, AuthorNexusFileSlot[]>();
        await runSmartConcurrentQueue({
          items: memberMods.filter((m) => Boolean(m.nexusV3Id || m.nexusModId)),
          getSizeBytes: () => 0,
          maxConcurrent: 3,
          worker: async (m) => {
            try {
              const [, slots] = await api.authorListNexusModFiles(
                m.nexusV3Id || null,
                m.nexusModId || null
              );
              freshSlotsByKey.set(m.key, slots);
            } catch {
              // fallback to cached slots
            }
          },
        });
        freshModsPayload = activeCollection.mods
          .map((entry) => {
            const m = byModKey.get(entry.modKey);
            if (!m || !m.nexusModId || m.nexusModId <= 0) return null;
            const slots = freshSlotsByKey.get(m.key) ?? rowsByKey[m.key]?.slots ?? [];
            const preferredSlotId = entry.slotId || rowsByKey[m.key]?.entries[0]?.targetSlotId || "";
            const slot =
              slots.find((s) => s.id === preferredSlotId) ?? pickDefaultMainSlot(slots);
            return {
              name: m.name,
              version: slot?.latestVersion?.trim() || "1.0.0",
              nexusModId: m.nexusModId,
              fileId: slot?.liveFileId ?? null,
              fileName: slot?.latestFileName ?? null,
              sizeBytes: slot?.sizeBytes ?? null,
              optional: entry.optional,
              phase: entry.phase,
              author: authorName || null,
              notes: entry.notes.trim() || null,
            };
          })
          .filter((x): x is NonNullable<typeof x> => Boolean(x));
        onCompleted?.();
        void loadSlotsForMods(memberMods);
      }

      if (!cid) {
        setNotice({
          text: `Staged & published all ${publishedFilesCount} mod file${publishedFilesCount === 1 ? "" : "s"} in "${cleanName}" together ✓ (Add a Nexus Collection ID to also push a collection revision.)`,
        });
        return;
      }

      // Phase 3: Stage & push collection.json revision + update collection metadata via Nexus v3
      setAtomicPhase({ step: "collection", done: 0, total: 1 });
      updateAuthorCollection(activeCollection.id, { nexusCollectionId: cid });
      const res = await api.authorPushNexusCollection({
        collectionId: cid,
        name: cleanName,
        summary: (activeCollection.summary || "").trim(),
        description: (activeCollection.description || "").trim(),
        author: authorName.trim() || "Dragonwilds Author",
        gameDomain: "runescapedragonwilds",
        mods: freshModsPayload,
        pushRevision: colPushRevision,
      });
      setAtomicPhase(null);
      setNotice({
        text:
          publishedFilesCount > 0
            ? `Published ${publishedFilesCount} mod file${publishedFilesCount === 1 ? "" : "s"} together + ${res.message}`
            : res.message,
        url: res.url,
      });
    } catch (e) {
      setAtomicPhase(null);
      setNotice({ text: `Nexus Collection publish failed: ${String(e)}` });
    } finally {
      setColBusy(false);
    }
  };

  const filteredMemberCandidates = useMemo(() => {
    const q = memberSearch.trim().toLowerCase();
    return allMods.filter((m) => {
      if (!q) return true;
      return (
        m.name.toLowerCase().includes(q) ||
        String(m.nexusModId ?? "").includes(q) ||
        (m.nexusMod?.categoryName || "").toLowerCase().includes(q)
      );
    });
  }, [allMods, memberSearch]);

  const thumbCandidates = useMemo(
    () => memberMods.filter((m) => Boolean(m.thumbnailUrl)),
    [memberMods]
  );

  const isBusy = running || colBusy;
  const isSeries = mode === "series";

  if ((isSeries && !activeSeries) || (!isSeries && !activeCollection)) {
    return (
      <section className="rounded-2xl border border-white/[.08] bg-zinc-900/50 p-8 text-center space-y-3">
        <p className="text-xs text-zinc-400">
          {isSeries ? "Series not found." : "Collection not found."}
        </p>
        <button
          type="button"
          onClick={onBack}
          className="inline-flex h-8 items-center gap-1.5 rounded-xl border border-white/10 bg-white/[.05] hover:bg-white/[.1] px-3 text-xs text-zinc-200"
        >
          <ArrowLeft size={13} /> Back
        </button>
      </section>
    );
  }

  return (
    <div className="min-w-0 space-y-4">
      {/* Slim Workspace Back Bar (matches Mod Editor) */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2 min-w-0">
          <button
            type="button"
            disabled={isBusy}
            onClick={onBack}
            className={`inline-flex h-8 items-center gap-1.5 rounded-xl border px-3 text-xs font-semibold transition-colors disabled:opacity-40 ${
              isSeries
                ? "border-purple-400/35 bg-purple-500/15 hover:bg-purple-500/25 text-purple-100"
                : "border-orange-400/35 bg-orange-500/15 hover:bg-orange-500/25 text-orange-100"
            }`}
          >
            <ArrowLeft size={13} /> {isSeries ? "My Series" : "My Collections"}
          </button>

          {isSeries && seriesList.length > 1 && (
            <select
              aria-label="Quick switch series"
              value={activeId}
              disabled={isBusy}
              onChange={(e) => {
                setNotice(null);
                setEditingMembers(false);
                setIconPickerOpen(false);
                onSelectId(e.target.value);
              }}
              className="h-8 max-w-[260px] rounded-xl border border-purple-400/30 bg-zinc-950/80 px-2.5 text-xs text-zinc-100 cursor-pointer"
            >
              {seriesList.map((s) => (
                <option key={s.id} value={s.id} className="bg-zinc-950">
                  {s.name} ({s.modKeys.length} mods)
                </option>
              ))}
            </select>
          )}

          {!isSeries && collectionsList.length > 1 && (
            <select
              aria-label="Quick switch collection"
              value={activeId}
              disabled={isBusy}
              onChange={(e) => {
                setNotice(null);
                setEditingMembers(false);
                setIconPickerOpen(false);
                onSelectId(e.target.value);
              }}
              className="h-8 max-w-[260px] rounded-xl border border-orange-400/30 bg-zinc-950/80 px-2.5 text-xs text-zinc-100 cursor-pointer"
            >
              {collectionsList.map((c) => (
                <option key={c.id} value={c.id} className="bg-zinc-950">
                  {c.name} ({c.mods.length} mods)
                </option>
              ))}
            </select>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            disabled={isBusy}
            onClick={() => setShowCreateForm((v) => !v)}
            className="inline-flex h-8 items-center gap-1 rounded-xl border border-white/[.09] bg-white/[.04] hover:bg-white/[.09] px-2.5 text-xs text-zinc-200 disabled:opacity-40"
          >
            <Plus size={12} /> {isSeries ? "New Series" : "New Collection"}
          </button>

          {isSeries && activeSeries && onOpenCollection && (
            <button
              type="button"
              disabled={isBusy}
              onClick={() => {
                const col = createAuthorCollectionFromSeries(activeSeries);
                onOpenCollection(col.id);
              }}
              className="inline-flex h-8 items-center gap-1.5 rounded-xl border border-orange-400/35 bg-orange-500/15 hover:bg-orange-500/25 px-3 text-xs font-semibold text-orange-100 disabled:opacity-40"
              title="Open or create a Nexus Mod Collection pre-filled with this series' mods"
            >
              <Package size={12} /> Open as Collection
            </button>
          )}

          {!isSeries && activeCollection && seriesList.length > 0 && (
            <select
              aria-label="Import mods from a Series"
              value=""
              disabled={isBusy}
              onChange={(e) => {
                const s = seriesList.find((x) => x.id === e.target.value);
                if (!s) return;
                const existing = new Set(activeCollection.mods.map((m) => m.modKey));
                const added = s.modKeys
                  .filter((k) => !existing.has(k))
                  .map((modKey) => ({
                    modKey,
                    optional: false,
                    phase: 0,
                    notes: "",
                    slotId: null,
                  }));
                if (added.length > 0) {
                  updateAuthorCollection(activeCollection.id, {
                    mods: [...activeCollection.mods, ...added],
                    iconUrl: activeCollection.iconUrl || s.iconUrl || null,
                  });
                  setNotice({
                    text: `Imported ${added.length} mod${added.length === 1 ? "" : "s"} from Series "${s.name}".`,
                  });
                } else {
                  setNotice({ text: `All mods from "${s.name}" are already in this collection.` });
                }
              }}
              className="h-8 rounded-xl border border-purple-400/30 bg-purple-500/15 px-2.5 text-xs text-purple-100 cursor-pointer"
            >
              <option value="" className="bg-zinc-950">
                + Import from Series…
              </option>
              {seriesList.map((s) => (
                <option key={s.id} value={s.id} className="bg-zinc-950">
                  {s.name} ({s.modKeys.length} mods)
                </option>
              ))}
            </select>
          )}

          {!isSeries && (
            <button
              type="button"
              onClick={() => openLink("https://next.nexusmods.com/runescapedragonwilds/collections")}
              className="inline-flex h-8 items-center gap-1.5 rounded-xl border border-white/[.09] bg-white/[.04] hover:bg-white/[.09] px-2.5 text-xs text-zinc-200"
            >
              <ExternalLink size={12} /> Nexus Collections
            </button>
          )}

          <button
            type="button"
            disabled={isBusy}
            onClick={async () => {
              const ok = await confirmDialog(
                isSeries
                  ? `Delete series "${activeName}"? None of your mods will be deleted.`
                  : `Delete collection "${activeName}" from Sync? Nothing on Nexus Mods will be deleted.`,
                {
                  title: `Delete "${activeName}"?`,
                  kind: "warning",
                  okLabel: isSeries ? "Delete series" : "Delete collection",
                }
              );
              if (!ok) return;
              if (isSeries && activeSeries) {
                deleteAuthorSeries(activeSeries.id);
              } else if (!isSeries && activeCollection) {
                deleteAuthorCollection(activeCollection.id);
              }
              onBack();
            }}
            className="inline-flex h-8 items-center gap-1 rounded-xl border border-rose-400/25 bg-rose-500/10 hover:bg-rose-500/20 px-2.5 text-xs text-rose-200 disabled:opacity-40"
            title={isSeries ? "Delete series" : "Delete collection"}
          >
            <Trash2 size={12} />
          </button>
        </div>
      </div>

      {/* Inline Quick Create Form */}
      {showCreateForm && (
        <div className="rounded-xl border border-white/15 bg-zinc-900/75 px-4 py-3 flex flex-wrap items-center gap-2 text-xs">
          <span className="font-semibold text-zinc-100">
            {isSeries ? "New Series Name:" : "New Collection Name:"}
          </span>
          <input
            className="h-8 flex-1 min-w-[200px] rounded-lg border border-white/15 bg-zinc-950 px-3 text-xs text-zinc-100 focus:outline-none focus:border-amber-300/50"
            placeholder={isSeries ? "e.g. Settings Menu, Building Kit…" : "e.g. Dragonwilds Essentials…"}
            value={creatingName}
            onChange={(e) => setCreatingName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && creatingName.trim()) {
                if (isSeries) {
                  const created = createAuthorSeries(creatingName.trim());
                  onSelectId(created.id);
                } else {
                  const created = createAuthorCollection(creatingName.trim());
                  onSelectId(created.id);
                }
                setCreatingName("");
                setShowCreateForm(false);
                setEditingMembers(true);
              }
            }}
          />
          <button
            type="button"
            disabled={!creatingName.trim()}
            onClick={() => {
              if (isSeries) {
                const created = createAuthorSeries(creatingName.trim());
                onSelectId(created.id);
              } else {
                const created = createAuthorCollection(creatingName.trim());
                onSelectId(created.id);
              }
              setCreatingName("");
              setShowCreateForm(false);
              setEditingMembers(true);
            }}
            className="h-8 rounded-lg bg-amber-400 hover:bg-amber-300 text-zinc-950 font-semibold px-3 disabled:opacity-40"
          >
            Create &amp; Pick Mods
          </button>
          <button
            type="button"
            onClick={() => setShowCreateForm(false)}
            className="h-8 rounded-lg px-2 text-zinc-400 hover:text-zinc-100"
          >
            Cancel
          </button>
        </div>
      )}

      {/* Hero Header Card (mirrors Mod Editor hero style with fainted backdrop!) */}
      <section className="relative isolate overflow-hidden rounded-2xl border border-white/[.09] bg-zinc-900/60 p-4 sm:p-5 space-y-3">
        {heroBgUrl && (
          <>
            <img
              src={heroBgUrl}
              alt=""
              aria-hidden="true"
              className="pointer-events-none select-none absolute inset-0 h-full w-full object-cover object-center opacity-[0.16]"
            />
            <div
              aria-hidden="true"
              className="pointer-events-none absolute inset-0 bg-gradient-to-r from-zinc-950/92 via-zinc-950/82 to-zinc-950/65"
            />
          </>
        )}

        <div className="relative z-[1] flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3.5 min-w-0">
            {/* Clickable Series / Collection Icon */}
            <button
              type="button"
              disabled={isBusy}
              onClick={() => setIconPickerOpen((v) => !v)}
              title={`Click to set or change ${isSeries ? "Series" : "Collection"} icon`}
              className={`group relative w-14 h-14 rounded-2xl border flex items-center justify-center shrink-0 overflow-hidden transition-colors ${
                isSeries
                  ? "bg-purple-500/15 border-purple-400/40 hover:border-amber-300/60 text-purple-200"
                  : "bg-orange-500/15 border-orange-400/40 hover:border-amber-300/60 text-orange-200"
              }`}
            >
              {activeIconUrl ? (
                <img src={activeIconUrl} alt="" className="w-full h-full object-cover" />
              ) : isSeries ? (
                <Layers size={22} />
              ) : (
                <Package size={22} />
              )}
              <span className="absolute inset-0 bg-black/55 opacity-0 group-hover:opacity-100 flex items-center justify-center text-amber-200 transition-opacity">
                <ImagePlus size={16} />
              </span>
            </button>

            <div className="min-w-0 space-y-1">
              <div className="flex items-center gap-2 flex-wrap">
                <h2 className="text-base font-semibold text-zinc-50 truncate">{activeName}</h2>
                <span
                  className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10.5px] font-semibold border ${
                    isSeries
                      ? "bg-purple-500/20 text-purple-200 border-purple-400/35"
                      : "bg-orange-500/20 text-orange-200 border-orange-400/35"
                  }`}
                >
                  {isSeries ? <Layers size={10} /> : <Package size={10} />}
                  {isSeries ? `Series · ${memberMods.length} mods` : `Collection · ${memberMods.length} mods`}
                </span>
                {isSeries && (
                  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-medium bg-emerald-400/10 text-emerald-300 border border-emerald-400/25">
                    <Zap size={10} /> Smart Parallel (up to 3x)
                  </span>
                )}
                {!isSeries && activeCollection?.nexusCollectionId && (
                  <span className="text-[10.5px] font-mono px-2 py-0.5 rounded-full bg-amber-400/15 text-amber-200 border border-amber-400/30">
                    NX Collection #{activeCollection.nexusCollectionId}
                  </span>
                )}
              </div>
              <p className="text-xs text-zinc-400">
                {isSeries
                  ? "Update the main files of every mod in this series in parallel with individual or merged changelogs."
                  : "Curate mod phases, optional flags, install notes, and export a Vortex/Nexus collection.json bundle or push directly via Nexus v3."}
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              disabled={isBusy}
              onClick={() => setEditingMembers((v) => !v)}
              className={`inline-flex h-8 items-center gap-1.5 rounded-xl border px-3 text-xs font-medium transition-colors ${
                editingMembers
                  ? isSeries
                    ? "border-purple-400/50 bg-purple-500/25 text-purple-100"
                    : "border-orange-400/50 bg-orange-500/25 text-orange-100"
                  : "border-white/10 bg-white/[.05] hover:bg-white/[.1] text-zinc-200"
              }`}
            >
              <FolderPlus size={12.5} />
              {editingMembers ? "Done Picking Mods" : `Edit Mods (${memberMods.length})`}
            </button>

            <button
              type="button"
              disabled={isBusy}
              onClick={() => setIconPickerOpen((v) => !v)}
              className={`inline-flex h-8 items-center gap-1.5 rounded-xl border px-2.5 text-xs transition-colors ${
                iconPickerOpen
                  ? "border-amber-300/45 bg-amber-300/15 text-amber-100"
                  : "border-white/10 bg-white/[.04] hover:bg-white/[.09] text-zinc-300"
              }`}
            >
              <ImagePlus size={12.5} /> Icon
            </button>

            {isSeries && activeSeries && (
              <button
                type="button"
                disabled={isBusy}
                onClick={() => {
                  setRenameDraft(activeSeries.name);
                  setRenaming((v) => !v);
                }}
                className="inline-flex h-8 items-center rounded-xl border border-white/10 bg-white/[.04] hover:bg-white/[.09] px-2.5 text-xs text-zinc-300"
              >
                Rename
              </button>
            )}

            {memberMods.length > 0 && (
              <button
                type="button"
                disabled={isBusy}
                onClick={() => void handleBulkPickArchives()}
                className="inline-flex h-8 items-center gap-1.5 rounded-xl border border-amber-300/35 bg-amber-300/15 hover:bg-amber-300/25 px-3 text-xs font-semibold text-amber-100 disabled:opacity-40"
              >
                <Upload size={12} /> Auto-Match Archives…
              </button>
            )}

            {memberMods.length > 0 && (
              <button
                type="button"
                disabled={isBusy}
                onClick={() => void loadSlotsForMods(memberMods)}
                className="inline-flex h-8 w-8 items-center justify-center rounded-xl border border-white/10 bg-white/[.04] hover:bg-white/[.09] text-zinc-300 disabled:opacity-40"
                title="Refresh live Nexus file slots"
              >
                <RefreshCw size={12.5} />
              </button>
            )}
          </div>
        </div>

        {/* Inline Rename Strip for Series */}
        {isSeries && activeSeries && renaming && (
          <div className="relative z-[1] pt-2 border-t border-white/[.08] flex flex-wrap items-center gap-2 text-xs">
            <span className="font-semibold text-purple-200">Rename Series:</span>
            <input
              className="h-8 flex-1 min-w-[200px] rounded-lg border border-white/15 bg-zinc-950 px-3 text-xs text-zinc-100"
              value={renameDraft}
              onChange={(e) => setRenameDraft(e.target.value)}
            />
            <button
              type="button"
              disabled={!renameDraft.trim()}
              onClick={() => {
                renameAuthorSeries(activeSeries.id, renameDraft.trim());
                setRenaming(false);
              }}
              className="h-8 rounded-lg bg-amber-400 hover:bg-amber-300 text-zinc-950 font-semibold px-3 disabled:opacity-40"
            >
              Save Name
            </button>
            <button
              type="button"
              onClick={() => setRenaming(false)}
              className="h-8 rounded-lg px-2 text-zinc-400 hover:text-zinc-100"
            >
              Cancel
            </button>
          </div>
        )}

        {/* Icon Picker Strip */}
        {iconPickerOpen && (
          <div className="relative z-[1] pt-2.5 border-t border-white/[.08] flex flex-wrap items-center justify-between gap-2.5 text-xs">
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-semibold text-zinc-200">
                {isSeries ? "Series Icon:" : "Collection Icon:"}
              </span>
              <input
                ref={iconFileInputRef}
                type="file"
                accept="image/png,image/jpeg,image/webp,image/gif"
                className="hidden"
                onChange={async (e) => {
                  const file = e.target.files?.[0];
                  e.target.value = "";
                  if (!file) return;
                  try {
                    const url = await resizeImageFileToDataUrl(file, 128);
                    setActiveIcon(url);
                    setIconPickerOpen(false);
                  } catch (err) {
                    setNotice({ text: String(err) });
                  }
                }}
              />
              <button
                type="button"
                onClick={() => iconFileInputRef.current?.click()}
                className="inline-flex h-7 items-center gap-1.5 rounded-lg border border-amber-300/35 bg-amber-300/15 hover:bg-amber-300/25 px-2.5 text-[11px] font-semibold text-amber-100"
              >
                <ImagePlus size={12} /> Upload Custom Icon…
              </button>
              {thumbCandidates.length > 0 && (
                <div className="flex items-center gap-1.5 flex-wrap">
                  <span className="text-[11px] text-zinc-400">Or pick from mod:</span>
                  {thumbCandidates.slice(0, 10).map((m) => (
                    <button
                      key={m.key}
                      type="button"
                      title={`Use "${m.name}" artwork`}
                      onClick={() => {
                        setActiveIcon(m.thumbnailUrl || null);
                        setIconPickerOpen(false);
                      }}
                      className={`w-7 h-7 rounded-lg overflow-hidden border transition-all ${
                        activeIconUrl === m.thumbnailUrl
                          ? "border-amber-300 ring-1 ring-amber-300"
                          : "border-white/15 hover:border-amber-300/60"
                      }`}
                    >
                      <img src={m.thumbnailUrl!} alt="" className="w-full h-full object-cover" />
                    </button>
                  ))}
                </div>
              )}
              {activeIconUrl && (
                <button
                  type="button"
                  onClick={() => {
                    setActiveIcon(null);
                    setIconPickerOpen(false);
                  }}
                  className="h-7 rounded-lg border border-white/10 bg-white/[.04] hover:bg-rose-500/15 hover:text-rose-200 px-2 text-[11px] text-zinc-300"
                >
                  Clear Icon
                </button>
              )}
            </div>
            <button
              type="button"
              onClick={() => setIconPickerOpen(false)}
              className="p-1 text-zinc-400 hover:text-zinc-100"
            >
              <X size={13} />
            </button>
          </div>
        )}
      </section>

      {atomicPhase && (
        <div className="rounded-xl border border-emerald-400/35 bg-emerald-500/[.08] px-4 py-2.5 text-xs text-emerald-100 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <Loader2 size={14} className="animate-spin text-emerald-300 shrink-0" />
            <span className="font-semibold">
              {atomicPhase.step === "staging"
                ? `Phase 1: Staging all files on Nexus (nothing live yet) · ${atomicPhase.done}/${atomicPhase.total}`
                : atomicPhase.step === "publishing"
                  ? `Phase 2: Publishing all staged files together · ${atomicPhase.done}/${atomicPhase.total}`
                  : "Phase 3: Pushing updated Nexus Collection revision…"}
            </span>
          </div>
          <span className="font-mono text-[11px] text-emerald-200">
            {atomicPhase.total > 0
              ? `${Math.round((atomicPhase.done / atomicPhase.total) * 100)}%`
              : ""}
          </span>
        </div>
      )}

      {notice && (
        <div className="rounded-xl border border-amber-300/25 bg-amber-300/[.07] px-3.5 py-2.5 text-xs text-amber-100 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0 flex-wrap">
            <span>{notice.text}</span>
            {notice.url && (
              <button
                type="button"
                onClick={() => openLink(notice.url!)}
                className="inline-flex items-center gap-1 underline text-amber-200 hover:text-amber-100 shrink-0"
              >
                Open on Nexus <ExternalLink size={11} />
              </button>
            )}
          </div>
          <button
            type="button"
            onClick={() => setNotice(null)}
            className="p-0.5 text-zinc-400 hover:text-zinc-100 shrink-0"
          >
            <X size={13} />
          </button>
        </div>
      )}

      {/* Member Picker Drawer */}
      {editingMembers && (
        <section
          className={`rounded-2xl border p-4 space-y-3 ${
            isSeries
              ? "border-purple-400/30 bg-purple-500/[.05]"
              : "border-orange-400/30 bg-orange-500/[.05]"
          }`}
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-xs font-semibold text-zinc-100">
                Choose mods in “{activeName}”
              </h3>
              <p className="text-[11px] text-zinc-400">
                Check any mods from your library to include in this {isSeries ? "series" : "collection"}.
              </p>
            </div>
            <div className="relative w-60">
              <Search size={12} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-zinc-500" />
              <input
                className="w-full h-8 rounded-xl bg-zinc-950 border border-white/10 pl-7 pr-2.5 text-xs text-zinc-100 placeholder:text-zinc-500"
                placeholder="Filter mods…"
                value={memberSearch}
                onChange={(e) => setMemberSearch(e.target.value)}
              />
            </div>
          </div>
          <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-1.5 max-h-64 overflow-y-auto pr-1">
            {filteredMemberCandidates.map((m) => {
              const checked = memberModKeys.includes(m.key);
              return (
                <button
                  key={m.key}
                  type="button"
                  onClick={() => {
                    if (isSeries && activeSeries) {
                      const next = checked
                        ? activeSeries.modKeys.filter((k) => k !== m.key)
                        : [...activeSeries.modKeys, m.key];
                      setSeriesModKeys(activeSeries.id, next);
                    } else if (!isSeries && activeCollection) {
                      const next = checked
                        ? activeCollection.mods.filter((x) => x.modKey !== m.key)
                        : [
                            ...activeCollection.mods,
                            { modKey: m.key, optional: false, phase: 0, notes: "", slotId: null },
                          ];
                      updateAuthorCollection(activeCollection.id, { mods: next });
                    }
                  }}
                  className={`text-left px-2.5 py-2 rounded-lg border text-xs flex items-center gap-2 transition-colors ${
                    checked
                      ? isSeries
                        ? "border-purple-400/45 bg-purple-500/20 text-purple-100"
                        : "border-orange-400/45 bg-orange-500/20 text-orange-100"
                      : "border-white/[.07] bg-zinc-950/60 text-zinc-300 hover:bg-white/[.05]"
                  }`}
                >
                  <span
                    className={`w-4 h-4 rounded flex items-center justify-center shrink-0 border ${
                      checked
                        ? isSeries
                          ? "border-purple-300 bg-purple-400 text-zinc-950"
                          : "border-orange-300 bg-orange-400 text-zinc-950"
                        : "border-white/20 bg-zinc-900"
                    }`}
                  >
                    {checked && <Check size={11} />}
                  </span>
                  <span className="truncate flex-1">{m.name}</span>
                  {m.nexusModId && (
                    <span className="text-[10px] font-mono text-amber-300/80 shrink-0">
                      #{m.nexusModId}
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        </section>
      )}

      {/* ==================== SERIES BATCH UPDATER WORKSPACE ==================== */}
      {isSeries && activeSeries ? (
        <>
          <section className="rounded-2xl border border-white/[.08] bg-zinc-900/55 p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-xs font-semibold text-zinc-100">
                  Release Settings &amp; Changelog
                </span>
                <div className="inline-flex items-center rounded-lg border border-white/10 bg-zinc-950 p-0.5 text-[10.5px]">
                  <button
                    type="button"
                    disabled={running}
                    onClick={() => setChangelogMode("individual")}
                    className={`px-2.5 py-0.5 rounded-md font-medium transition-colors ${
                      changelogMode === "individual"
                        ? "bg-amber-400/20 text-amber-100"
                        : "text-zinc-400 hover:text-zinc-200"
                    }`}
                  >
                    Individual (+ shared)
                  </button>
                  <button
                    type="button"
                    disabled={running}
                    onClick={() => setChangelogMode("merged")}
                    className={`px-2.5 py-0.5 rounded-md font-medium transition-colors ${
                      changelogMode === "merged"
                        ? "bg-purple-500/25 text-purple-100"
                        : "text-zinc-400 hover:text-zinc-200"
                    }`}
                  >
                    Merged (push to all)
                  </button>
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-3 text-[11px] text-zinc-300">
                <label className="inline-flex items-center gap-1.5 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={postChangelog}
                    onChange={(e) => setPostChangelog(e.target.checked)}
                    className="accent-amber-400"
                  />
                  Post changelog to Nexus
                </label>
                <label className="inline-flex items-center gap-1.5 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={archivePrevious}
                    onChange={(e) => setArchivePrevious(e.target.checked)}
                    className="accent-amber-400"
                  />
                  Archive previous version
                </label>
                <label className="inline-flex items-center gap-1.5 cursor-pointer" title="Uploads every file to Nexus staging first so nothing goes live until all files succeed, then publishes all together">
                  <input
                    type="checkbox"
                    checked={atomicStagePublish}
                    disabled={isBusy}
                    onChange={(e) => setAtomicStagePublish(e.target.checked)}
                    className="accent-emerald-400"
                  />
                  <span className="text-emerald-200 font-medium">Stage all first, publish together</span>
                </label>
                <label className="inline-flex items-center gap-1.5 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={updateModVersion}
                    onChange={(e) => setUpdateModVersion(e.target.checked)}
                    className="accent-amber-400"
                  />
                  Update mod version (Main)
                </label>
              </div>
            </div>

            <div className="grid sm:grid-cols-[170px_1fr] gap-2.5">
              <input
                className="h-9 rounded-lg border border-white/10 bg-zinc-950 px-3 text-xs font-mono text-zinc-100 placeholder:text-zinc-500"
                placeholder="Version (e.g. 1.4.0)"
                value={sharedVersion}
                disabled={running}
                onChange={(e) => setSharedVersion(e.target.value)}
              />
              <textarea
                rows={2}
                className="rounded-lg border border-white/10 bg-zinc-950 px-3 py-2 text-xs text-zinc-100 placeholder:text-zinc-500 resize-y"
                placeholder={
                  changelogMode === "merged"
                    ? "Top-level shared notes (combined with each mod's notes below and pushed to every updated mod)…"
                    : "Shared notes added to every updated mod (you can also click + Notes on any mod below for per-mod bullets)…"
                }
                value={sharedChangelog}
                disabled={running}
                onChange={(e) => setSharedChangelog(e.target.value)}
              />
            </div>

            {changelogMode === "merged" && mergedPreviewLines > 0 && (
              <div className="rounded-lg border border-purple-400/25 bg-purple-500/[.06] px-3 py-2 space-y-1.5">
                <div className="flex items-center justify-between gap-2 text-[11px]">
                  <span className="text-purple-200 font-medium flex items-center gap-1.5">
                    <Sparkles size={11} />
                    Merged changelog ready ({mergedPreviewLines} line
                    {mergedPreviewLines === 1 ? "" : "s"} will be pushed to all updated mods)
                  </span>
                  <button
                    type="button"
                    onClick={() => setShowMergedPreview((v) => !v)}
                    className="text-purple-300 hover:underline text-[10.5px]"
                  >
                    {showMergedPreview ? "Hide preview" : "Preview merged notes"}
                  </button>
                </div>
                {showMergedPreview && (
                  <pre className="text-[11px] font-mono text-zinc-200 whitespace-pre-wrap bg-zinc-950/80 border border-white/10 rounded-lg p-2.5 max-h-40 overflow-y-auto">
                    {mergedChangelogPreview}
                  </pre>
                )}
              </div>
            )}
          </section>

          {memberMods.length === 0 ? (
            <div className="rounded-2xl border border-dashed border-white/15 bg-zinc-900/40 p-10 text-center space-y-2.5">
              <p className="text-xs text-zinc-300">No mods are tagged in “{activeSeries.name}” yet.</p>
              <button
                type="button"
                onClick={() => setEditingMembers(true)}
                className="inline-flex h-8 items-center gap-1.5 rounded-xl bg-purple-500/20 hover:bg-purple-500/30 border border-purple-400/35 text-purple-100 px-3 text-xs font-medium"
              >
                <FolderPlus size={12} /> Pick Mods for Series
              </button>
            </div>
          ) : (
            <div className="space-y-2.5">
              {memberMods.map((mod) => {
                const row = rowsByKey[mod.key];
                const entries = row?.entries && row.entries.length > 0 ? row.entries : [makeUploadLine("")];
                const activeSlots = row ? partitionNexusSlots(row.slots).active : [];
                const primarySlot =
                  row?.slots.find((s) => s.id === entries[0]?.targetSlotId) ??
                  pickDefaultMainSlot(row?.slots ?? []);
                const noteLineCount = countNonEmptyLines(perModNotes[mod.key]);
                const notesOpen = Boolean(expandedNotesByKey[mod.key]);

                const stagedCount = entries.filter((e) => e.archivePath.trim() && e.status !== "error").length;
                const doneCount = entries.filter((e) => e.status === "done").length;
                const uploadingAny = entries.some(
                  (e) => e.status === "uploading" || e.status === "staging"
                );
                const stagedOnNexusAny = entries.some((e) => e.status === "staged");
                const errorAny = entries.some((e) => e.status === "error");
                const allStagedDone = stagedCount > 0 && doneCount === stagedCount;

                return (
                  <div
                    key={mod.key}
                    className={`rounded-xl border p-3.5 space-y-2.5 transition-colors ${
                      allStagedDone
                        ? "border-emerald-400/30 bg-emerald-500/[.05]"
                        : uploadingAny
                          ? "border-amber-300/40 bg-amber-300/[.06]"
                          : errorAny
                            ? "border-rose-400/35 bg-rose-500/[.06]"
                            : "border-white/[.08] bg-zinc-900/55"
                    }`}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2.5 min-w-0">
                        {mod.thumbnailUrl ? (
                          <img
                            src={mod.thumbnailUrl}
                            alt=""
                            className="w-9 h-9 rounded-lg object-cover border border-white/10 shrink-0"
                          />
                        ) : (
                          <div className="w-9 h-9 rounded-lg border border-white/10 bg-zinc-950 flex items-center justify-center text-zinc-500 shrink-0">
                            <FileArchive size={14} />
                          </div>
                        )}
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5 flex-wrap">
                            {stagedCount > 0 && (
                              <CheckCircle2
                                size={13.5}
                                className={
                                  allStagedDone
                                    ? "text-emerald-400 shrink-0"
                                    : "text-zinc-400 shrink-0"
                                }
                              />
                            )}
                            <span className="text-xs font-semibold text-zinc-100 truncate">
                              {mod.name}
                            </span>
                            {mod.nexusModId && (
                              <span className="text-[10px] font-mono px-1.5 py-0.2 rounded bg-amber-400/15 text-amber-200 border border-amber-400/25">
                                NX #{mod.nexusModId}
                              </span>
                            )}
                            {primarySlot?.latestVersion && (
                              <span className="text-[10px] font-mono text-zinc-400">
                                Live v{primarySlot.latestVersion}
                              </span>
                            )}
                            {activeSlots.length > 1 && (
                              <span className="text-[10px] px-1.5 py-0.2 rounded bg-white/[.06] text-zinc-300">
                                {activeSlots.length} live slots
                              </span>
                            )}
                            {stagedCount > 1 && (
                              <span className="text-[10px] px-1.5 py-0.2 rounded bg-zinc-500/20 text-zinc-200 border border-white/10">
                                {stagedCount} files staged
                              </span>
                            )}
                          </div>
                          {row?.slotsError && (
                            <p className="text-[10.5px] text-rose-300 truncate">{row.slotsError}</p>
                          )}
                        </div>
                      </div>

                      <div className="flex items-center gap-1.5 shrink-0 flex-wrap">
                        {allStagedDone && (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10.5px] font-semibold bg-emerald-500/20 text-emerald-200">
                            <CheckCircle2 size={11} /> Published
                          </span>
                        )}
                        {uploadingAny && (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10.5px] font-semibold bg-amber-400/20 text-amber-200">
                            <Loader2 size={11} className="animate-spin" />
                            {entries.some((e) => e.status === "staging") ? "Staging" : "Publishing"}
                          </span>
                        )}
                        {!uploadingAny && stagedOnNexusAny && !allStagedDone && (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10.5px] font-semibold bg-emerald-500/15 text-emerald-200 border border-emerald-400/30">
                            <Check size={11} /> Staged on Nexus
                          </span>
                        )}
                        {errorAny && !uploadingAny && (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10.5px] font-semibold bg-rose-500/20 text-rose-200">
                            <AlertCircle size={11} /> Failed
                          </span>
                        )}
                        <button
                          type="button"
                          disabled={running}
                          onClick={() => addFileLineToMod(mod.key)}
                          className="inline-flex h-7 items-center gap-1 rounded-lg border border-white/10 bg-white/[.04] hover:bg-white/[.1] px-2 text-[11px] font-medium text-zinc-200 disabled:opacity-40"
                          title="Add another file upload line underneath this mod"
                        >
                          <Plus size={11} /> Add File
                        </button>
                        <button
                          type="button"
                          disabled={running}
                          onClick={() =>
                            setExpandedNotesByKey((prev) => ({
                              ...prev,
                              [mod.key]: !prev[mod.key],
                            }))
                          }
                          className={`inline-flex h-7 items-center gap-1 rounded-lg border px-2 text-[11px] font-medium transition-colors ${
                            noteLineCount > 0
                              ? "border-amber-300/40 bg-amber-300/15 text-amber-100"
                              : notesOpen
                                ? "border-purple-400/40 bg-purple-500/15 text-purple-100"
                                : "border-white/10 bg-white/[.03] hover:bg-white/[.08] text-zinc-300"
                          }`}
                        >
                          <FileText size={11} />
                          {noteLineCount > 0 ? `Notes (${noteLineCount})` : "+ Notes"}
                        </button>
                      </div>
                    </div>

                    {/* One or more File Upload Lines under this mod */}
                    <div className="space-y-2">
                      {entries.map((line, lineIdx) => {
                        const selectedSlot =
                          row?.slots.find((s) => s.id === line.targetSlotId) ?? null;
                        const archiveName = line.archivePath ? fileBasename(line.archivePath) : "";
                        const liveProg = archiveName ? progressByFile[archiveName] : undefined;
                        const progPct =
                          liveProg && liveProg.total > 0
                            ? Math.min(100, Math.round((liveProg.current / liveProg.total) * 100))
                            : 0;
                        const isLarge =
                          (line.archiveSizeBytes ?? 0) >= LARGE_UPLOAD_THRESHOLD_BYTES;

                        return (
                          <div
                            key={line.id}
                            className={`space-y-1.5 ${
                              entries.length > 1
                                ? "rounded-lg border border-white/[.06] bg-zinc-950/45 p-2"
                                : ""
                            }`}
                          >
                            <div className="grid sm:grid-cols-[1fr_110px_1fr_auto] gap-2 items-center text-xs">
                              <select
                                aria-label={`Target slot ${lineIdx + 1} for ${mod.name}`}
                                disabled={running || row?.loadingSlots}
                                value={line.targetSlotId}
                                onChange={(e) =>
                                  updateLine(mod.key, line.id, { targetSlotId: e.target.value })
                                }
                                className="h-8 rounded-lg border border-white/10 bg-zinc-950 px-2.5 text-[11.5px] text-zinc-200"
                              >
                                {row?.loadingSlots ? (
                                  <option value="">Loading active Nexus slots…</option>
                                ) : (
                                  <>
                                    <option value="">+ Create new file slot</option>
                                    {activeSlots.map((s) => (
                                      <option key={s.id} value={s.id} className="bg-zinc-950">
                                        {formatSlotOptionLabel(s)}
                                      </option>
                                    ))}
                                  </>
                                )}
                              </select>

                              <input
                                className="h-8 rounded-lg border border-white/10 bg-zinc-950 px-2.5 text-[11.5px] font-mono text-zinc-100 placeholder:text-zinc-500"
                                placeholder={
                                  sharedVersion.trim() || selectedSlot?.latestVersion || "Version"
                                }
                                value={line.versionOverride}
                                disabled={running}
                                onChange={(e) =>
                                  updateLine(mod.key, line.id, { versionOverride: e.target.value })
                                }
                              />

                              <div className="min-w-0 flex items-center gap-1.5 px-2.5 h-8 rounded-lg border border-white/[.07] bg-zinc-950/70">
                                {line.archivePath && line.status !== "error" ? (
                                  <CheckCircle2
                                    size={12}
                                    className={
                                      line.status === "done"
                                        ? "text-emerald-400 shrink-0"
                                        : "text-zinc-400 shrink-0"
                                    }
                                  />
                                ) : (
                                  <FileArchive size={12} className="text-zinc-600 shrink-0" />
                                )}
                                <span
                                  className={`font-mono text-[11px] truncate flex-1 ${
                                    line.archivePath ? "text-zinc-100" : "text-zinc-500"
                                  }`}
                                  title={line.archivePath || "No archive selected yet"}
                                >
                                  {archiveName || "No file chosen (skipped)"}
                                </span>
                                {line.archiveSizeBytes ? (
                                  <span
                                    className={`text-[10px] font-mono px-1.5 py-0.2 rounded shrink-0 ${
                                      isLarge
                                        ? "bg-amber-400/15 text-amber-200"
                                        : "bg-white/[.07] text-zinc-300"
                                    }`}
                                  >
                                    {formatCompactFileSize(line.archiveSizeBytes)}
                                  </span>
                                ) : null}
                              </div>

                              <div className="flex items-center gap-1 shrink-0">
                                <button
                                  type="button"
                                  disabled={running}
                                  onClick={async () => {
                                    const picked = await openDialog({
                                      multiple: false,
                                      title: `Choose updated archive for "${mod.name}"`,
                                      filters: [
                                        { name: "Mod Archive", extensions: ["zip", "7z", "rar"] },
                                      ],
                                    });
                                    if (typeof picked === "string" && picked) {
                                      void assignArchiveToLine(mod.key, line.id, picked);
                                    }
                                  }}
                                  className="inline-flex h-8 items-center gap-1 rounded-lg border border-white/10 bg-white/[.04] hover:bg-white/[.1] px-2.5 text-[11px] font-medium text-zinc-200 disabled:opacity-40"
                                >
                                  <Upload size={11} />
                                  {line.archivePath ? "Change…" : "Choose…"}
                                </button>
                                {line.archivePath && !running && (
                                  <button
                                    type="button"
                                    onClick={() =>
                                      updateLine(mod.key, line.id, {
                                        archivePath: "",
                                        archiveSizeBytes: null,
                                        stagedUploadId: null,
                                        status: "idle",
                                        message: undefined,
                                      })
                                    }
                                    className="p-1.5 text-zinc-500 hover:text-amber-200"
                                    title="Clear chosen archive"
                                  >
                                    <X size={13} />
                                  </button>
                                )}
                                {entries.length > 1 && !running && (
                                  <button
                                    type="button"
                                    onClick={() => removeFileLineFromMod(mod.key, line.id)}
                                    className="p-1.5 text-zinc-500 hover:text-rose-300"
                                    title="Remove this file line"
                                  >
                                    <Trash2 size={12.5} />
                                  </button>
                                )}
                              </div>
                            </div>

                            {(line.status === "uploading" || line.status === "staging") && liveProg && (
                              <div className="space-y-1 pt-0.5">
                                <div className="flex justify-between text-[10.5px] text-zinc-300">
                                  <span className="truncate">{liveProg.detail}</span>
                                  <span className="font-mono text-amber-200 shrink-0 ml-2">
                                    {progPct}%
                                    {liveProg.total > 0
                                      ? ` (${formatBytes(liveProg.current)} / ${formatBytes(liveProg.total)})`
                                      : ""}
                                  </span>
                                </div>
                                <div className="h-1.5 rounded-full bg-white/10 overflow-hidden">
                                  <div
                                    className="h-full bg-gradient-to-r from-amber-400 to-amber-200 transition-all"
                                    style={{ width: `${Math.max(4, progPct)}%` }}
                                  />
                                </div>
                              </div>
                            )}

                            {line.message && line.status !== "uploading" && (
                              <p
                                className={`text-[11px] ${
                                  line.status === "error" ? "text-rose-300" : "text-emerald-300"
                                }`}
                              >
                                {line.message}
                              </p>
                            )}
                          </div>
                        );
                      })}
                    </div>

                    {notesOpen && (
                      <div className="pt-0.5">
                        <textarea
                          rows={2}
                          disabled={running}
                          className="w-full rounded-lg border border-amber-300/25 bg-zinc-950 px-2.5 py-1.5 text-[11.5px] text-zinc-100 placeholder:text-zinc-500 resize-y"
                          placeholder={
                            changelogMode === "merged"
                              ? `Per-mod notes for ${mod.name} (merged as "- [${mod.name}] …" and pushed to all updated mods)…`
                              : `Changelog notes specific to ${mod.name} (appended below shared notes)…`
                          }
                          value={perModNotes[mod.key] || ""}
                          onChange={(e) =>
                            setPerModNotes((prev) => ({ ...prev, [mod.key]: e.target.value }))
                          }
                        />
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}

          {/* Bottom Publish Bar */}
          <div className="rounded-2xl border border-white/[.09] bg-zinc-900/70 px-4 py-3 flex flex-wrap items-center justify-between gap-3">
            <div className="text-xs text-zinc-400">
              {readyUploadTasks.length > 0 ? (
                <>
                  <strong className="text-zinc-100">{readyUploadTasks.length}</strong> file
                  {readyUploadTasks.length === 1 ? "" : "s"} across{" "}
                  <strong className="text-zinc-100">{readyMods.length}</strong> mod
                  {readyMods.length === 1 ? "" : "s"} ready
                  {totalSelectedBytes > 0 ? ` · ${formatBytes(totalSelectedBytes)} total` : ""}
                  {postChangelog && changelogMode === "merged" && mergedPreviewLines > 0
                    ? ` · Merged changelog (${mergedPreviewLines} lines)`
                    : ""}
                </>
              ) : (
                "Pick archives (or click Auto-Match Archives…) to update files in parallel."
              )}
            </div>
            <button
              type="button"
              disabled={running || readyUploadTasks.length === 0}
              onClick={() => void handleRunSeriesUpdate()}
              className="inline-flex h-9 items-center gap-1.5 rounded-xl bg-amber-400 hover:bg-amber-300 text-zinc-950 font-semibold px-4 text-xs disabled:opacity-40"
            >
              {running ? (
                <>
                  <Loader2 size={13} className="animate-spin" /> Updating Series…
                </>
              ) : (
                <>
                  <UploadCloud size={13.5} /> Update {readyUploadTasks.length || ""} File
                  {readyUploadTasks.length === 1 ? "" : "s"} in Series
                </>
              )}
            </button>
          </div>
        </>
      ) : activeCollection ? (
        /* ==================== NEXUS COLLECTION BUILDER WORKSPACE ==================== */
        <>
          <section className="rounded-2xl border border-orange-400/20 bg-zinc-900/55 p-4 space-y-3">
            <div className="grid sm:grid-cols-2 gap-3">
              <label className="space-y-1 text-xs">
                <span className="flex items-center justify-between text-[11px] text-zinc-400">
                  <span>Collection Name (3–36 chars)</span>
                  <span
                    className={`font-mono ${
                      activeCollection.name.trim().length < 3 ||
                      activeCollection.name.trim().length > 36
                        ? "text-rose-300"
                        : "text-zinc-500"
                    }`}
                  >
                    {activeCollection.name.trim().length}/36
                  </span>
                </span>
                <input
                  maxLength={36}
                  value={activeCollection.name}
                  onChange={(e) =>
                    updateAuthorCollection(activeCollection.id, { name: e.target.value })
                  }
                  placeholder="e.g. Settings Menu Suite"
                  className="w-full h-9 rounded-lg border border-white/10 bg-zinc-950 px-3 text-xs text-zinc-100"
                />
              </label>

              <label className="space-y-1 text-xs">
                <span className="flex items-center justify-between text-[11px] text-zinc-400">
                  <span>Linked Nexus Collection ID or URL (for v3 Push)</span>
                  <span className="text-[10px] text-zinc-500">Optional for ZIP export</span>
                </span>
                <input
                  value={activeCollection.nexusCollectionId || ""}
                  onChange={(e) =>
                    updateAuthorCollection(activeCollection.id, {
                      nexusCollectionId: parseCollectionIdInput(e.target.value) || null,
                    })
                  }
                  placeholder="e.g. ab12cd or next.nexusmods.com/.../collections/ab12cd"
                  className="w-full h-9 rounded-lg border border-white/10 bg-zinc-950 px-3 text-xs font-mono text-zinc-100 placeholder:text-zinc-500"
                />
              </label>
            </div>

            <label className="block space-y-1 text-xs">
              <span className="flex items-center justify-between text-[11px] text-zinc-400">
                <span>One-Line Summary</span>
                <span className="font-mono text-zinc-500">
                  {(activeCollection.summary || "").length}/255
                </span>
              </span>
              <input
                maxLength={255}
                value={activeCollection.summary || ""}
                onChange={(e) =>
                  updateAuthorCollection(activeCollection.id, { summary: e.target.value })
                }
                placeholder="Short collection summary shown on Nexus Collections cards…"
                className="w-full h-9 rounded-lg border border-white/10 bg-zinc-950 px-3 text-xs text-zinc-100 placeholder:text-zinc-500"
              />
            </label>

            <label className="block space-y-1 text-xs">
              <span className="text-[11px] text-zinc-400">Collection Description (BBCode)</span>
              <textarea
                rows={4}
                value={activeCollection.description || ""}
                onChange={(e) =>
                  updateAuthorCollection(activeCollection.id, { description: e.target.value })
                }
                placeholder="Full Nexus collection overview, load order notes, and requirements…"
                className="w-full rounded-lg border border-white/10 bg-zinc-950 px-3 py-2 text-xs text-zinc-100 placeholder:text-zinc-500 resize-y"
              />
            </label>
          </section>

          <section className="space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h4 className="text-xs font-semibold text-zinc-200">
                Collection Mods ({collectionModPayload.length} Nexus-linked of {activeCollection.mods.length})
              </h4>
              <span className="text-[11px] text-zinc-400">
                Phase 0 = core frameworks (e.g. RuneSchema, Settings Menu), Phase 1+ = addons.
              </span>
            </div>

            {activeCollection.mods.length === 0 ? (
              <div className="rounded-2xl border border-dashed border-white/15 bg-zinc-900/40 p-10 text-center space-y-2.5">
                <p className="text-xs text-zinc-300">
                  No mods in “{activeCollection.name}” yet. Pick mods or import from a Series above.
                </p>
                <button
                  type="button"
                  onClick={() => setEditingMembers(true)}
                  className="inline-flex h-8 items-center gap-1.5 rounded-xl bg-orange-500/20 hover:bg-orange-500/30 border border-orange-400/35 text-orange-100 px-3 text-xs font-medium"
                >
                  <FolderPlus size={12} /> Pick Mods for Collection
                </button>
              </div>
            ) : (
              <div className="space-y-2">
                {activeCollection.mods.map((entry) => {
                  const mod = byModKey.get(entry.modKey);
                  if (!mod) return null;
                  const hasNexus = Boolean(mod.nexusModId && mod.nexusModId > 0);
                  const row = rowsByKey[mod.key];
                  const colEntries = row?.entries && row.entries.length > 0 ? row.entries : [makeUploadLine("")];
                  const activeSlots = row ? partitionNexusSlots(row.slots).active : [];
                  const selectedSlotId = entry.slotId || colEntries[0]?.targetSlotId || "";
                  const slot =
                    row?.slots.find((s) => s.id === selectedSlotId) ??
                    pickDefaultMainSlot(row?.slots ?? []);
                  const stagedFilesForMod = colEntries.filter((e) => e.archivePath.trim());

                  return (
                    <div
                      key={mod.key}
                      className={`rounded-xl border p-3 space-y-2.5 text-xs ${
                        !hasNexus
                          ? "border-white/[.05] bg-zinc-950/50 opacity-65"
                          : stagedFilesForMod.length > 0
                            ? "border-orange-400/35 bg-orange-500/[.05]"
                            : "border-white/[.09] bg-zinc-900/60"
                      }`}
                    >
                      <div className="flex flex-wrap items-center gap-3">
                      {mod.thumbnailUrl ? (
                        <img
                          src={mod.thumbnailUrl}
                          alt=""
                          className="w-9 h-9 rounded-lg object-cover border border-white/10 shrink-0"
                        />
                      ) : (
                        <div className="w-9 h-9 rounded-lg border border-white/10 bg-zinc-950 flex items-center justify-center text-zinc-500 shrink-0">
                          <FileArchive size={13} />
                        </div>
                      )}

                      <div className="min-w-[200px] flex-1 space-y-1">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          {stagedFilesForMod.length > 0 && (
                            <CheckCircle2
                              size={13}
                              className={
                                stagedFilesForMod.every((e) => e.status === "done")
                                  ? "text-emerald-400 shrink-0"
                                  : "text-zinc-400 shrink-0"
                              }
                            />
                          )}
                          <span className="font-semibold text-zinc-100 truncate">{mod.name}</span>
                          {hasNexus ? (
                            <span className="text-[10px] font-mono px-1.5 py-0.2 rounded bg-amber-400/15 text-amber-200 border border-amber-400/25">
                              NX #{mod.nexusModId}
                            </span>
                          ) : (
                            <span className="text-[10px] px-1.5 py-0.2 rounded bg-rose-500/15 text-rose-200">
                              No Nexus ID
                            </span>
                          )}
                          {mod.status === "not_published" && (
                            <span className="text-[10px] px-1.5 py-0.2 rounded bg-zinc-500/25 text-zinc-300">
                              Draft
                            </span>
                          )}
                          {slot?.liveFileId ? (
                            <span className="text-[10px] font-mono text-zinc-400">
                              File #{slot.liveFileId}
                            </span>
                          ) : null}
                          {slot?.sizeBytes ? (
                            <span className="text-[10px] font-mono text-zinc-400">
                              · {formatBytes(slot.sizeBytes)}
                            </span>
                          ) : null}
                        </div>

                        <div className="flex flex-wrap items-center gap-2">
                          {activeSlots.length > 1 && (
                            <select
                              aria-label={`Collection file slot for ${mod.name}`}
                              value={selectedSlotId}
                              disabled={colBusy}
                              onChange={(e) =>
                                updateCollectionMod(mod.key, { slotId: e.target.value || null })
                              }
                              className="h-7 rounded-md border border-white/10 bg-zinc-950 px-2 text-[11px] text-zinc-200 max-w-[240px]"
                            >
                              {activeSlots.map((s) => (
                                <option key={s.id} value={s.id} className="bg-zinc-950">
                                  {formatSlotOptionLabel(s)}
                                </option>
                              ))}
                            </select>
                          )}
                          <input
                            value={entry.notes}
                            disabled={!hasNexus || colBusy}
                            onChange={(e) => updateCollectionMod(mod.key, { notes: e.target.value })}
                            placeholder="Optional install note for users…"
                            className="h-7 flex-1 min-w-[180px] rounded-md border border-white/[.08] bg-zinc-950/80 px-2.5 text-[11px] text-zinc-200 placeholder:text-zinc-500"
                          />
                        </div>
                      </div>

                      <div className="flex items-center gap-1.5 shrink-0 flex-wrap">
                        {hasNexus && (
                          <button
                            type="button"
                            disabled={colBusy}
                            onClick={async () => {
                              const picked = await openDialog({
                                multiple: false,
                                title: `Stage updated archive for "${mod.name}"`,
                                filters: [{ name: "Mod Archive", extensions: ["zip", "7z", "rar"] }],
                              });
                              if (typeof picked === "string" && picked) {
                                const emptyLine = colEntries.find((l) => !l.archivePath.trim());
                                if (emptyLine) {
                                  void assignArchiveToLine(mod.key, emptyLine.id, picked);
                                } else {
                                  const created = makeUploadLine("");
                                  setRowsByKey((prev) => {
                                    const cur = prev[mod.key] ?? {
                                      modKey: mod.key,
                                      loadingSlots: false,
                                      slots: [],
                                      entries: [],
                                    };
                                    return {
                                      ...prev,
                                      [mod.key]: { ...cur, entries: [...cur.entries, created] },
                                    };
                                  });
                                  void assignArchiveToLine(mod.key, created.id, picked);
                                }
                              }
                            }}
                            className="inline-flex h-7 items-center gap-1 rounded-lg border border-amber-300/30 bg-amber-300/10 hover:bg-amber-300/20 px-2 text-[10.5px] font-medium text-amber-100 disabled:opacity-40"
                            title="Attach an updated archive for this mod to stage & publish atomically with the collection"
                          >
                            <Upload size={11} />
                            {stagedFilesForMod.length > 0 ? "+ Add File" : "Update File…"}
                          </button>
                        )}
                        <button
                          type="button"
                          disabled={!hasNexus || colBusy}
                          onClick={() => updateCollectionMod(mod.key, { optional: !entry.optional })}
                          className={`h-7 px-2.5 rounded-lg border text-[10.5px] font-medium ${
                            entry.optional
                              ? "border-white/10 bg-white/[.04] text-zinc-300"
                              : "border-emerald-400/35 bg-emerald-500/15 text-emerald-200"
                          }`}
                        >
                          {entry.optional ? "Optional" : "Required"}
                        </button>
                        <label className="inline-flex items-center gap-1 text-[10.5px] text-zinc-400">
                          <span>Phase</span>
                          <input
                            type="number"
                            min={0}
                            max={9}
                            disabled={!hasNexus || colBusy}
                            value={entry.phase}
                            onChange={(e) =>
                              updateCollectionMod(mod.key, {
                                phase: Math.max(0, Math.min(9, Number(e.target.value) || 0)),
                              })
                            }
                            className="w-11 h-7 rounded-lg border border-white/10 bg-zinc-950 px-1.5 text-center font-mono text-xs text-zinc-100"
                          />
                        </label>
                        <button
                          type="button"
                          disabled={colBusy}
                          onClick={() => removeCollectionMod(mod.key)}
                          className="p-1 text-zinc-500 hover:text-rose-300"
                          title="Remove from collection"
                        >
                          <X size={13} />
                        </button>
                      </div>
                      </div>

                      {/* Staged File Update Lines attached to this Collection mod */}
                      {stagedFilesForMod.length > 0 && (
                        <div className="pl-12 space-y-1.5 pt-1 border-t border-white/[.06]">
                          {stagedFilesForMod.map((line) => {
                            const fn = fileBasename(line.archivePath);
                            const lp = progressByFile[fn];
                            const pct =
                              lp && lp.total > 0
                                ? Math.min(100, Math.round((lp.current / lp.total) * 100))
                                : 0;
                            return (
                              <div key={line.id} className="space-y-1">
                                <div className="grid sm:grid-cols-[1fr_95px_1fr_auto] gap-1.5 items-center">
                                  <select
                                    value={line.targetSlotId}
                                    disabled={colBusy}
                                    onChange={(e) =>
                                      updateLine(mod.key, line.id, { targetSlotId: e.target.value })
                                    }
                                    className="h-7 rounded-md border border-white/10 bg-zinc-950 px-2 text-[11px] text-zinc-200"
                                  >
                                    <option value="">+ New file slot</option>
                                    {activeSlots.map((s) => (
                                      <option key={s.id} value={s.id} className="bg-zinc-950">
                                        {formatSlotOptionLabel(s)}
                                      </option>
                                    ))}
                                  </select>
                                  <input
                                    value={line.versionOverride}
                                    disabled={colBusy}
                                    placeholder={slot?.latestVersion || "Version"}
                                    onChange={(e) =>
                                      updateLine(mod.key, line.id, {
                                        versionOverride: e.target.value,
                                      })
                                    }
                                    className="h-7 rounded-md border border-white/10 bg-zinc-950 px-2 text-[11px] font-mono text-zinc-100 placeholder:text-zinc-500"
                                  />
                                  <div className="min-w-0 flex items-center gap-1.5 px-2 h-7 rounded-md border border-white/[.08] bg-zinc-950/75">
                                    <CheckCircle2
                                      size={11}
                                      className={
                                        line.status === "done"
                                          ? "text-emerald-400 shrink-0"
                                          : line.status === "staged"
                                            ? "text-violet-300 shrink-0"
                                            : "text-zinc-400 shrink-0"
                                      }
                                    />
                                    <span className="font-mono text-[10.5px] text-zinc-200 truncate flex-1">
                                      {fn}
                                    </span>
                                    {line.archiveSizeBytes ? (
                                      <span className="text-[10px] font-mono text-zinc-400 shrink-0">
                                        {formatCompactFileSize(line.archiveSizeBytes)}
                                      </span>
                                    ) : null}
                                  </div>
                                  <button
                                    type="button"
                                    disabled={colBusy}
                                    onClick={() =>
                                      updateLine(mod.key, line.id, {
                                        archivePath: "",
                                        archiveSizeBytes: null,
                                        stagedUploadId: null,
                                        status: "idle",
                                        message: undefined,
                                      })
                                    }
                                    className="p-1 text-zinc-500 hover:text-rose-300"
                                    title="Remove staged file update"
                                  >
                                    <X size={12.5} />
                                  </button>
                                </div>
                                {(line.status === "staging" || line.status === "uploading") && lp && (
                                  <div className="h-1.5 rounded-full bg-white/10 overflow-hidden">
                                    <div
                                      className="h-full bg-gradient-to-r from-amber-400 to-emerald-300 transition-all"
                                      style={{ width: `${Math.max(4, pct)}%` }}
                                    />
                                  </div>
                                )}
                                {line.message && line.status !== "uploading" && line.status !== "staging" && (
                                  <p
                                    className={`text-[10.5px] ${
                                      line.status === "error"
                                        ? "text-rose-300"
                                        : line.status === "staged"
                                          ? "text-violet-200"
                                          : "text-emerald-300"
                                    }`}
                                  >
                                    {line.message}
                                  </p>
                                )}
                              </div>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </section>

          {/* Bottom Export / Atomic Stage & Push Bar */}
          <div className="rounded-2xl border border-white/[.09] bg-zinc-900/70 px-4 py-3 flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-4 text-xs text-zinc-300">
              <label className="inline-flex items-center gap-2 cursor-pointer" title="Stages all mod updates on Nexus first so zero mods go live prematurely, then publishes everything together with the collection revision">
                <input
                  type="checkbox"
                  checked={atomicStagePublish}
                  disabled={colBusy}
                  onChange={(e) => setAtomicStagePublish(e.target.checked)}
                  className="accent-emerald-400"
                />
                <span className="text-emerald-200 font-medium">
                  Stage all first, publish together
                </span>
              </label>
              <label className="inline-flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={colPushRevision}
                  disabled={colBusy}
                  onChange={(e) => setColPushRevision(e.target.checked)}
                  className="accent-orange-400"
                />
                Upload new draft revision ({collectionModPayload.length} mod
                {collectionModPayload.length === 1 ? "" : "s"})
              </label>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={colBusy || collectionModPayload.length === 0}
                onClick={() => void handleExportCollectionZip()}
                className="inline-flex h-9 items-center gap-1.5 rounded-xl border border-orange-400/40 bg-orange-500/20 hover:bg-orange-500/30 text-orange-100 font-semibold px-3.5 text-xs disabled:opacity-40"
              >
                <Download size={13} /> Export collection.json (.zip)
              </button>
              <button
                type="button"
                disabled={
                  colBusy ||
                  (readyUploadTasks.length === 0 &&
                    (!parseCollectionIdInput(activeCollection.nexusCollectionId || "") ||
                      activeCollection.name.trim().length < 3 ||
                      activeCollection.name.trim().length > 36))
                }
                onClick={() => void handlePushNexusCollection()}
                className="inline-flex h-9 items-center gap-1.5 rounded-xl bg-amber-400 hover:bg-amber-300 text-zinc-950 font-semibold px-4 text-xs disabled:opacity-40"
              >
                {colBusy ? (
                  <>
                    <Loader2 size={13} className="animate-spin" />
                    {atomicPhase?.step === "staging"
                      ? "Staging on Nexus…"
                      : atomicPhase?.step === "publishing"
                        ? "Publishing Together…"
                        : "Pushing Collection…"}
                  </>
                ) : readyUploadTasks.length > 0 ? (
                  <>
                    <UploadCloud size={13.5} /> Stage &amp; Publish {readyUploadTasks.length} File
                    {readyUploadTasks.length === 1 ? "" : "s"}
                    {parseCollectionIdInput(activeCollection.nexusCollectionId || "")
                      ? " + Collection"
                      : ""}
                  </>
                ) : (
                  <>
                    <UploadCloud size={13.5} /> Push to Nexus Collection
                  </>
                )}
              </button>
            </div>
          </div>
        </>
      ) : null}
    </div>
  );
}
