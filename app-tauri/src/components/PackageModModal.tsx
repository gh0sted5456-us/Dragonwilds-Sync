import { useEffect, useMemo, useState } from "react";
import { open as openDialog, save as saveDialog } from "@tauri-apps/plugin-dialog";
import { TopModalDialog } from "./TopModalDialog";
import { revealItemInDir } from "@tauri-apps/plugin-opener";
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Copy,
  FileArchive,
  FileCheck2,
  FileJson2,
  FilePlus2,
  FileWarning,
  FolderOpen,
  Package,
  Scale,
  Search,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Trash2,
  X,
} from "lucide-react";
import { api } from "../lib/tauri";
import { SyncManifestEditor } from "./SyncManifestEditor";
import {
  createDefaultSyncManifest,
  type SyncModManifest,
} from "../lib/syncManifest";
import type {
  ExtraLegalFile,
  ModPackageInspection,
  PackageModResult,
} from "../types";

export interface PackageModTarget {
  sourcePath: string;
  modName: string;
  lane: string;
  version?: string | null;
  author?: string | null;
}

interface PackageModModalProps {
  target: PackageModTarget;
  onClose: () => void;
  onSourceCleaned?: () => void;
  /** Optional hook when launched from Author → My Mods so the freshly packaged ZIP flows right into Publish/Page Studio. */
  onPackaged?: (result: PackageModResult, manifest: SyncModManifest) => void;
}

type ModalTab = "files" | "legal" | "manifest" | "sterilize";
type FileFilter = "all" | "included" | "legal" | "junk";

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

export function PackageModModal({
  target,
  onClose,
  onSourceCleaned,
  onPackaged,
}: PackageModModalProps) {
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [inspection, setInspection] = useState<ModPackageInspection | null>(null);

  const [tab, setTab] = useState<ModalTab>("files");
  const [filter, setFilter] = useState<FileFilter>("all");
  const [search, setSearch] = useState("");

  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const [extraLegal, setExtraLegal] = useState<ExtraLegalFile[]>([]);
  const [showInlineLegal, setShowInlineLegal] = useState(false);
  const [inlineFilename, setInlineFilename] = useState("ATTRIBUTIONS.txt");
  const [inlineContent, setInlineContent] = useState("");
  const [expandedLegalPath, setExpandedLegalPath] = useState<string | null>(null);

  const [rootLayout, setRootLayout] = useState<
    "mod_folder" | "loader_relative" | "flat"
  >("mod_folder");
  const [wrapperFolderName, setWrapperFolderName] = useState("");
  const [zipFilename, setZipFilename] = useState("");

  const [scrubLocalPaths, setScrubLocalPaths] = useState(true);
  const [normalizeTimestamps, setNormalizeTimestamps] = useState(true);
  const [writeSha256Sidecar, setWriteSha256Sidecar] = useState(false);
  const [cleanSourceFolder, setCleanSourceFolder] = useState(false);
  const [stripEmptyDirs, setStripEmptyDirs] = useState(true);

  const [includeSyncManifest, setIncludeSyncManifest] = useState(true);
  const [embedLegalInManifest, setEmbedLegalInManifest] = useState(true);
  const [keepStandaloneLegal, setKeepStandaloneLegal] = useState(true);
  const [syncRequiresToModJson, setSyncRequiresToModJson] = useState(true);
  const [syncManifest, setSyncManifest] = useState<SyncModManifest>(() =>
    createDefaultSyncManifest({
      name: target.modName,
      version: target.version,
      author: target.author,
      lane: target.lane,
    })
  );

  const [packaging, setPackaging] = useState(false);
  const [result, setResult] = useState<PackageModResult | null>(null);
  const [copiedHash, setCopiedHash] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    api
      .inspectModForPackage(
        target.sourcePath,
        target.lane,
        target.modName,
        target.version,
        target.author
      )
      .then((data) => {
        if (cancelled) return;
        setInspection(data);
        setSelected(
          new Set(
            data.files.filter((f) => f.includeByDefault).map((f) => f.relativePath)
          )
        );
        setWrapperFolderName(data.folderName);
        setZipFilename(data.suggestedZipName);
        setRootLayout(
          data.isDirectory && !data.lane.toLowerCase().includes("pak")
            ? "mod_folder"
            : "flat"
        );
        setScrubLocalPaths(
          data.findings.some((f) => f.kind === "local_path" && f.autoScrubbable)
        );
        if (data.existingSyncManifest) {
          setSyncManifest(data.existingSyncManifest);
        } else {
          const hasJ4sLicense =
            data.legalDocs.some((d) =>
              d.filename.toLowerCase().includes("jonesing4space")
            ) ||
            (data.author || "").toLowerCase().includes("jonesing4space");
          setSyncManifest(
            createDefaultSyncManifest({
              id: data.modId || data.folderName,
              name: data.modName,
              version: data.version,
              author: data.author,
              lane: data.lane,
              runtimeRole: data.detectedRuntimeRole || "both",
              projectUrl: data.detectedSourceUrl || undefined,
              githubRepo: data.detectedGithubRepo || undefined,
              requires: (data.detectedRequires ?? []).map((r) => ({
                id: r,
                name: r,
              })),
              presetId: hasJ4sLicense ? "jonesing4space" : "all-rights-reserved",
            })
          );
        }
      })
      .catch((e) => {
        if (!cancelled) setError(String(e));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [target]);

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape" && !packaging) {
        e.preventDefault();
        onClose();
      }
    }
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [onClose, packaging]);

  const stats = useMemo(() => {
    if (!inspection) {
      return {
        includedCount: 0,
        includedBytes: 0,
        excludedCount: 0,
        excludedBytes: 0,
        legalSelectedCount: 0,
        junkTotalCount: 0,
        highFindingsOnIncluded: 0,
        pathFindingsOnIncluded: 0,
      };
    }
    let includedCount = 0;
    let includedBytes = 0;
    let excludedCount = 0;
    let excludedBytes = 0;
    let legalSelectedCount = 0;
    let junkTotalCount = 0;
    for (const f of inspection.files) {
      if (f.category === "junk") junkTotalCount++;
      if (selected.has(f.relativePath)) {
        includedCount++;
        includedBytes += f.sizeBytes;
        if (f.category === "legal") legalSelectedCount++;
      } else {
        excludedCount++;
        excludedBytes += f.sizeBytes;
      }
    }
    let highFindingsOnIncluded = 0;
    let pathFindingsOnIncluded = 0;
    for (const finding of inspection.findings) {
      if (!selected.has(finding.relativePath)) continue;
      if (finding.severity === "high") highFindingsOnIncluded++;
      else pathFindingsOnIncluded++;
    }
    return {
      includedCount: includedCount + extraLegal.length,
      includedBytes,
      excludedCount,
      excludedBytes,
      legalSelectedCount: legalSelectedCount + extraLegal.length,
      junkTotalCount,
      highFindingsOnIncluded,
      pathFindingsOnIncluded,
    };
  }, [inspection, selected, extraLegal]);

  const filteredFiles = useMemo(() => {
    if (!inspection) return [];
    const q = search.trim().toLowerCase();
    return inspection.files.filter((f) => {
      if (filter === "included" && !selected.has(f.relativePath)) return false;
      if (filter === "legal" && f.category !== "legal") return false;
      if (filter === "junk" && f.category !== "junk") return false;
      if (
        q &&
        !f.relativePath.toLowerCase().includes(q) &&
        !f.reason.toLowerCase().includes(q)
      ) {
        return false;
      }
      return true;
    });
  }, [inspection, filter, search, selected]);

  const activeFindings = useMemo(() => {
    if (!inspection) return [];
    return inspection.findings.filter((f) => selected.has(f.relativePath));
  }, [inspection, selected]);

  function toggleFile(relPath: string) {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(relPath)) next.delete(relPath);
      else next.add(relPath);
      return next;
    });
  }

  function applyCleanDefaults() {
    if (!inspection) return;
    setSelected(
      new Set(
        inspection.files
          .filter((f) => f.includeByDefault)
          .map((f) => f.relativePath)
      )
    );
  }

  function excludeAllJunk() {
    if (!inspection) return;
    setSelected((prev) => {
      const next = new Set(prev);
      for (const f of inspection.files) {
        if (f.category === "junk") next.delete(f.relativePath);
      }
      return next;
    });
  }

  function includeAllFiles() {
    if (!inspection) return;
    setSelected(new Set(inspection.files.map((f) => f.relativePath)));
  }

  async function handleAttachLegalFile() {
    try {
      const picked = await openDialog({
        title: "Attach license, credits, or attribution file",
        multiple: true,
        filters: [
          {
            name: "License & Text Files",
            extensions: ["txt", "md", "markdown", "rst", "rtf"],
          },
        ],
      });
      if (!picked) return;
      const paths = Array.isArray(picked) ? picked : [picked];
      setExtraLegal((prev) => {
        const next = [...prev];
        for (const p of paths) {
          const filename = p.split(/[\\/]/).pop() || "LICENSE.txt";
          if (!next.some((e) => e.filename.toLowerCase() === filename.toLowerCase())) {
            next.push({ filename, sourcePath: p, content: null });
          }
        }
        return next;
      });
    } catch (e) {
      setError(String(e));
    }
  }

  function handleSaveInlineLegal() {
    const cleanName = inlineFilename.trim().replace(/[\\/]/g, "");
    const cleanBody = inlineContent.trim();
    if (!cleanName || !cleanBody) return;
    setExtraLegal((prev) => {
      const filtered = prev.filter(
        (e) => e.filename.toLowerCase() !== cleanName.toLowerCase()
      );
      return [...filtered, { filename: cleanName, content: cleanBody + "\n", sourcePath: null }];
    });
    setInlineContent("");
    setShowInlineLegal(false);
  }

  async function handleBuildZip() {
    if (!inspection) return;
    setError(null);
    const defaultName = (zipFilename.trim() || inspection.suggestedZipName).endsWith(".zip")
      ? zipFilename.trim() || inspection.suggestedZipName
      : `${zipFilename.trim()}.zip`;
    const sep = inspection.suggestedOutputDir.includes("\\") ? "\\" : "/";
    const defaultPath = `${inspection.suggestedOutputDir.replace(/[\\/]+$/, "")}${sep}${defaultName}`;

    try {
      const outPath = await saveDialog({
        title: `Package ${inspection.modName}`,
        defaultPath,
        filters: [{ name: "ZIP Archive", extensions: ["zip"] }],
      });
      if (!outPath) return;

      setPackaging(true);
      const includedFiles = inspection.files
        .filter((f) => selected.has(f.relativePath))
        .map((f) => f.relativePath);
      const deleteFromSource = cleanSourceFolder
        ? inspection.files
            .filter((f) => !selected.has(f.relativePath))
            .map((f) => f.relativePath)
        : [];

      const res = await api.packageModArchive({
        sourcePath: inspection.sourcePath,
        outputZipPath: outPath,
        rootLayout,
        lane: inspection.lane,
        wrapperFolderName: wrapperFolderName.trim() || inspection.folderName,
        includedFiles,
        extraLegalFiles: extraLegal,
        scrubLocalPaths,
        normalizeTimestamps,
        writeSha256Sidecar,
        cleanSourceFolder,
        deleteFromSource,
        stripEmptyDirsOnSource: stripEmptyDirs,
        syncManifest: includeSyncManifest ? syncManifest : null,
        embedLegalDocsInManifest: embedLegalInManifest,
        keepStandaloneLegalFiles: keepStandaloneLegal,
        syncRequiresToModJson: includeSyncManifest && syncRequiresToModJson,
      });
      setResult(res);
      if (res.sourceFilesDeleted > 0 || res.sourceDirsRemoved > 0) {
        onSourceCleaned?.();
      }
    } catch (e) {
      setError(String(e));
    } finally {
      setPackaging(false);
    }
  }

  return (
    <TopModalDialog
      ariaLabel={`Package ${target.modName}`}
      onClose={onClose}
      busy={packaging}
      widthClass="w-[min(56rem,94vw)]"
      allowContextMenu={false}
    >
      <section className="w-full max-h-[88vh] flex flex-col rounded-2xl border border-white/15 bg-[#121319] shadow-2xl overflow-hidden">
        {/* Header */}
        <header className="flex items-start gap-3 px-5 py-4 border-b border-white/10 bg-white/[.02]">
          <div className="p-2 rounded-xl bg-amber-400/15 border border-amber-300/30 text-amber-300 shrink-0">
            <Package size={20} />
          </div>
          <div className="flex-1 min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-base font-semibold text-white truncate">
                Package Mod: {inspection?.modName || target.modName}
              </h2>
              <span className="px-2 py-0.5 rounded-md bg-white/[.06] border border-white/10 text-[11px] text-zinc-300">
                {inspection?.lane || target.lane}
              </span>
              {(inspection?.version || target.version) && (
                <span className="px-2 py-0.5 rounded-md bg-amber-400/10 border border-amber-300/25 text-[11px] text-amber-200 font-mono">
                  v{inspection?.version || target.version}
                </span>
              )}
            </div>
            <p
              className="text-[11px] text-zinc-400 truncate mt-0.5 font-mono"
              title={target.sourcePath}
            >
              {target.sourcePath}
            </p>
          </div>
          <button
            type="button"
            disabled={packaging}
            onClick={onClose}
            aria-label="Close"
            className="p-1.5 rounded-lg text-zinc-400 hover:text-white hover:bg-white/10 disabled:opacity-40"
          >
            <X size={18} />
          </button>
        </header>

        {/* Body */}
        {loading ? (
          <div className="p-10 text-center space-y-2 text-zinc-300">
            <Sparkles size={24} className="mx-auto text-amber-300 animate-pulse" />
            <p className="text-sm font-medium">
              Inspecting mod files, licenses, and sterilization checks…
            </p>
            <p className="text-zinc-400">
              Scanning for logs, cache thumbnails, editor clutter, and local path leaks.
            </p>
          </div>
        ) : result ? (
          <div className="p-6 space-y-5 overflow-y-auto">
            <div className="flex items-start gap-3 p-4 rounded-xl border border-emerald-400/30 bg-emerald-500/10">
              <CheckCircle2 size={22} className="text-emerald-300 shrink-0 mt-0.5" />
              <div className="space-y-1 min-w-0 flex-1">
                <h3 className="text-sm font-semibold text-emerald-100">
                  Sterilized mod archive ready to ship
                </h3>
                <p className="font-mono text-[11px] text-emerald-200/90 break-all">
                  {result.outputZipPath}
                </p>
              </div>
              <button
                type="button"
                onClick={() => void revealItemInDir(result.outputZipPath)}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-400/20 hover:bg-emerald-400/30 border border-emerald-300/35 text-emerald-100 font-medium shrink-0"
              >
                <FolderOpen size={14} /> Show in folder
              </button>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
              <div className="p-3 rounded-xl border border-white/10 bg-white/[.03]">
                <div className="text-[11px] text-zinc-400">Packaged files</div>
                <div className="text-base font-semibold text-white mt-0.5">
                  {result.packagedFiles}
                </div>
                <div className="text-[11px] text-zinc-500">
                  {formatBytes(result.zipSizeBytes)} ZIP
                </div>
              </div>
              <div className="p-3 rounded-xl border border-white/10 bg-white/[.03]">
                <div className="text-[11px] text-zinc-400">Licenses carried over</div>
                <div className="text-base font-semibold text-emerald-300 mt-0.5">
                  {result.legalFilesIncluded}
                </div>
                <div className="text-[11px] text-zinc-500">Bundled in archive</div>
              </div>
              <div className="p-3 rounded-xl border border-white/10 bg-white/[.03]">
                <div className="text-[11px] text-zinc-400">Paths scrubbed</div>
                <div className="text-base font-semibold text-sky-300 mt-0.5">
                  {result.filesScrubbed}
                </div>
                <div className="text-[11px] text-zinc-500">Text/config files</div>
              </div>
              <div className="p-3 rounded-xl border border-white/10 bg-white/[.03]">
                <div className="text-[11px] text-zinc-400">Live folder cleaned</div>
                <div className="text-base font-semibold text-amber-200 mt-0.5">
                  {result.sourceFilesDeleted}
                </div>
                <div className="text-[11px] text-zinc-500">
                  {result.sourceDirsRemoved > 0
                    ? `+ ${result.sourceDirsRemoved} empty dir(s)`
                    : "Source untouched"}
                </div>
              </div>
            </div>

            <div className="space-y-1.5">
              <div className="text-[11px] font-medium text-zinc-400">
                Archive SHA-256 checksum
              </div>
              <button
                type="button"
                onClick={async () => {
                  try {
                    await navigator.clipboard.writeText(result.sha256);
                    setCopiedHash(true);
                    setTimeout(() => setCopiedHash(false), 2000);
                  } catch {
                    // ignore clipboard denial
                  }
                }}
                className="flex items-center gap-3 w-full px-3.5 py-2.5 rounded-xl bg-black/35 border border-white/10 hover:border-white/20 text-left font-mono text-[11px] text-zinc-200 break-all"
              >
                <span className="flex-1">{result.sha256}</span>
                {copiedHash ? (
                  <Check size={15} className="text-emerald-300 shrink-0" />
                ) : (
                  <Copy size={15} className="text-zinc-400 shrink-0" />
                )}
              </button>
              {result.sha256SidecarPath && (
                <p className="text-[11px] text-zinc-400 font-mono break-all">
                  Sidecar written: {result.sha256SidecarPath}
                </p>
              )}
            </div>
          </div>
        ) : inspection ? (
          <div className="flex-1 min-h-0 flex flex-col">
            {/* Summary Strip */}
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 px-5 py-3 border-b border-white/10 bg-black/20">
              <div className="px-3 py-2 rounded-xl border border-white/10 bg-white/[.03]">
                <div className="text-[10px] uppercase tracking-wider text-zinc-400">
                  Shipping
                </div>
                <div className="text-sm font-semibold text-white mt-0.5">
                  {stats.includedCount} files{" "}
                  <span className="text-zinc-400 font-normal text-xs">
                    · {formatBytes(stats.includedBytes)}
                  </span>
                </div>
              </div>
              <div
                className={`px-3 py-2 rounded-xl border ${
                  stats.legalSelectedCount > 0
                    ? "border-emerald-400/25 bg-emerald-400/[.06]"
                    : "border-amber-400/30 bg-amber-400/[.07]"
                }`}
              >
                <div className="text-[10px] uppercase tracking-wider text-zinc-400">
                  Licenses &amp; Credits
                </div>
                <div
                  className={`text-sm font-semibold mt-0.5 ${
                    stats.legalSelectedCount > 0
                      ? "text-emerald-200"
                      : "text-amber-200"
                  }`}
                >
                  {stats.legalSelectedCount > 0
                    ? `${stats.legalSelectedCount} carried over`
                    : "None detected"}
                </div>
              </div>
              <div className="px-3 py-2 rounded-xl border border-white/10 bg-white/[.03]">
                <div className="text-[10px] uppercase tracking-wider text-zinc-400">
                  Stripped / Excluded
                </div>
                <div className="text-sm font-semibold text-zinc-200 mt-0.5">
                  {stats.excludedCount} files{" "}
                  <span className="text-zinc-400 font-normal text-xs">
                    · {formatBytes(stats.excludedBytes)}
                  </span>
                </div>
              </div>
              <div
                className={`px-3 py-2 rounded-xl border ${
                  stats.highFindingsOnIncluded > 0
                    ? "border-rose-400/35 bg-rose-500/10"
                    : stats.pathFindingsOnIncluded > 0
                      ? "border-amber-400/30 bg-amber-400/[.07]"
                      : "border-emerald-400/25 bg-emerald-400/[.06]"
                }`}
              >
                <div className="text-[10px] uppercase tracking-wider text-zinc-400">
                  Sterilization
                </div>
                <div
                  className={`text-sm font-semibold mt-0.5 ${
                    stats.highFindingsOnIncluded > 0
                      ? "text-rose-200"
                      : stats.pathFindingsOnIncluded > 0
                        ? "text-amber-200"
                        : "text-emerald-200"
                  }`}
                >
                  {stats.highFindingsOnIncluded > 0
                    ? `${stats.highFindingsOnIncluded} secret alert(s)`
                    : stats.pathFindingsOnIncluded > 0
                      ? `${stats.pathFindingsOnIncluded} local path(s)`
                      : "Clean"}
                </div>
              </div>
            </div>

            {/* Sub-tabs */}
            <div className="flex items-center gap-1 px-5 pt-2.5 border-b border-white/10">
              <button
                type="button"
                onClick={() => setTab("files")}
                className={`inline-flex items-center gap-1.5 px-3 py-2 border-b-2 font-medium transition-colors ${
                  tab === "files"
                    ? "border-amber-400 text-amber-200"
                    : "border-transparent text-zinc-400 hover:text-zinc-200"
                }`}
              >
                <FileArchive size={14} />
                Files &amp; Cleanup ({inspection.totalFiles})
              </button>
              <button
                type="button"
                onClick={() => setTab("legal")}
                className={`inline-flex items-center gap-1.5 px-3 py-2 border-b-2 font-medium transition-colors ${
                  tab === "legal"
                    ? "border-amber-400 text-amber-200"
                    : "border-transparent text-zinc-400 hover:text-zinc-200"
                }`}
              >
                <Scale size={14} />
                Licenses &amp; Attributions ({stats.legalSelectedCount})
              </button>
              <button
                type="button"
                onClick={() => setTab("manifest")}
                className={`inline-flex items-center gap-1.5 px-3 py-2 border-b-2 font-medium transition-colors ${
                  tab === "manifest"
                    ? "border-amber-400 text-amber-200"
                    : "border-transparent text-zinc-400 hover:text-zinc-200"
                }`}
              >
                <FileJson2 size={14} className={includeSyncManifest ? "text-amber-300" : ""} />
                Sync Manifest
                {includeSyncManifest && (
                  <span className="px-1.5 py-0.2 rounded-full bg-emerald-400/15 text-emerald-200 text-[10px]">
                    {(syncManifest.requires?.length ?? 0) > 0
                      ? `On · ${syncManifest.requires!.length} req${syncManifest.requires!.length === 1 ? "" : "s"}`
                      : "On"}
                  </span>
                )}
              </button>
              <button
                type="button"
                onClick={() => setTab("sterilize")}
                className={`inline-flex items-center gap-1.5 px-3 py-2 border-b-2 font-medium transition-colors ${
                  tab === "sterilize"
                    ? "border-amber-400 text-amber-200"
                    : "border-transparent text-zinc-400 hover:text-zinc-200"
                }`}
              >
                {activeFindings.length > 0 ? (
                  <ShieldAlert size={14} className="text-amber-300" />
                ) : (
                  <ShieldCheck size={14} className="text-emerald-300" />
                )}
                Sterilize &amp; Output
                {activeFindings.length > 0 && (
                  <span className="ml-0.5 px-1.5 py-0.2 rounded-full bg-amber-400/20 text-amber-200 text-[10px]">
                    {activeFindings.length}
                  </span>
                )}
              </button>
            </div>

            {error && (
              <div
                role="alert"
                className="mx-5 mt-3 px-3.5 py-2.5 rounded-xl border border-rose-400/35 bg-rose-500/15 text-rose-200 flex items-center gap-2"
              >
                <AlertTriangle size={15} className="shrink-0" />
                <span className="flex-1 break-words">{error}</span>
              </div>
            )}

            {/* Tab 1: Files & Folder Cleanup */}
            {tab === "files" && (
              <div className="flex-1 min-h-0 flex flex-col px-5 py-3 space-y-2.5">
                <div className="flex flex-wrap items-center gap-2 justify-between">
                  <div className="flex flex-wrap items-center gap-1.5">
                    {(
                      [
                        ["all", `All (${inspection.totalFiles})`],
                        ["included", `Shipping (${selected.size})`],
                        ["legal", `Licenses (${inspection.legalCount})`],
                        ["junk", `Junk & Logs (${stats.junkTotalCount})`],
                      ] as const
                    ).map(([id, label]) => (
                      <button
                        key={id}
                        type="button"
                        onClick={() => setFilter(id)}
                        className={`px-2.5 py-1 rounded-lg border text-[11px] transition-colors ${
                          filter === id
                            ? "border-amber-300/40 bg-amber-400/15 text-amber-100 font-medium"
                            : "border-white/10 bg-white/[.03] text-zinc-400 hover:text-zinc-200"
                        }`}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    <div className="relative">
                      <Search
                        size={13}
                        className="absolute left-2.5 top-1/2 -translate-y-1/2 text-zinc-500 pointer-events-none"
                      />
                      <input
                        type="text"
                        value={search}
                        onChange={(e) => setSearch(e.target.value)}
                        placeholder="Filter files…"
                        className="pl-7 pr-2.5 py-1 w-44 rounded-lg bg-black/35 border border-white/10 text-xs text-zinc-200 placeholder:text-zinc-500 focus:outline-none focus:border-amber-300/50"
                      />
                    </div>
                    <button
                      type="button"
                      onClick={applyCleanDefaults}
                      className="px-2.5 py-1 rounded-lg border border-white/10 bg-white/[.04] hover:bg-white/[.08] text-[11px] text-zinc-200"
                      title="Include mod files and licenses, exclude detected logs/junk"
                    >
                      Clean defaults
                    </button>
                    {stats.junkTotalCount > 0 && (
                      <button
                        type="button"
                        onClick={excludeAllJunk}
                        className="px-2.5 py-1 rounded-lg border border-rose-400/25 bg-rose-500/10 hover:bg-rose-500/20 text-[11px] text-rose-200"
                      >
                        Strip junk
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={includeAllFiles}
                      className="px-2.5 py-1 rounded-lg border border-white/10 bg-white/[.04] hover:bg-white/[.08] text-[11px] text-zinc-300"
                    >
                      All
                    </button>
                  </div>
                </div>

                <div className="flex-1 min-h-[200px] overflow-y-auto rounded-xl border border-white/10 bg-black/25 divide-y divide-white/[.05]">
                  {filteredFiles.length === 0 ? (
                    <div className="p-8 text-center text-zinc-500">
                      No files match this filter.
                    </div>
                  ) : (
                    filteredFiles.map((f) => {
                      const isChecked = selected.has(f.relativePath);
                      return (
                        <label
                          key={f.relativePath}
                          className={`flex items-center gap-3 px-3 py-2 cursor-pointer transition-colors ${
                            isChecked
                              ? "hover:bg-white/[.03]"
                              : "opacity-60 hover:opacity-85 bg-black/20"
                          }`}
                        >
                          <input
                            type="checkbox"
                            checked={isChecked}
                            onChange={() => toggleFile(f.relativePath)}
                            className="size-3.5 accent-amber-400 shrink-0"
                          />
                          <div className="flex-1 min-w-0">
                            <div className="flex items-center gap-2 min-w-0">
                              <span
                                className={`font-mono truncate ${
                                  isChecked
                                    ? "text-zinc-100"
                                    : "text-zinc-400 line-through"
                                }`}
                                title={f.relativePath}
                              >
                                {f.relativePath}
                              </span>
                              {f.hasFindings && isChecked && (
                                <span
                                  className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-amber-400/15 border border-amber-300/30 text-[10px] text-amber-200 shrink-0"
                                  title="Flagged by sterilization scanner — check Sterilize & Output tab"
                                >
                                  <FileWarning size={10} /> Check
                                </span>
                              )}
                            </div>
                          </div>
                          <span
                            className={`px-2 py-0.5 rounded-md border text-[10px] shrink-0 ${
                              f.category === "legal"
                                ? "border-emerald-400/35 bg-emerald-400/10 text-emerald-200"
                                : f.category === "junk"
                                  ? "border-rose-400/30 bg-rose-500/10 text-rose-200"
                                  : "border-white/10 bg-white/[.04] text-zinc-400"
                            }`}
                          >
                            {f.reason}
                          </span>
                          <span className="text-[11px] text-zinc-500 font-mono w-16 text-right shrink-0">
                            {formatBytes(f.sizeBytes)}
                          </span>
                        </label>
                      );
                    })
                  )}
                </div>

                {inspection.skippedSymlinks > 0 && (
                  <p className="text-[11px] text-amber-200/80">
                    Skipped {inspection.skippedSymlinks} nested symlink/junction
                    entry for safety.
                  </p>
                )}
              </div>
            )}

            {/* Tab 2: Licenses & Attributions */}
            {tab === "legal" && (
              <div className="flex-1 min-h-0 overflow-y-auto px-5 py-4 space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h3 className="text-sm font-semibold text-white">
                      Carried-over licenses, credits &amp; third-party notices
                    </h3>
                    <p className="text-[11px] text-zinc-400 mt-0.5">
                      Detected legal files in your mod folder are automatically
                      selected to ship. Attach additional license or attribution
                      files below if needed.
                    </p>
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => void handleAttachLegalFile()}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-white/15 bg-white/[.05] hover:bg-white/[.1] text-zinc-100"
                    >
                      <FilePlus2 size={14} /> Attach file…
                    </button>
                    <button
                      type="button"
                      onClick={() => setShowInlineLegal((v) => !v)}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-amber-300/35 bg-amber-400/10 hover:bg-amber-400/20 text-amber-100"
                    >
                      <Scale size={14} /> Write notice
                    </button>
                  </div>
                </div>

                {showInlineLegal && (
                  <div className="p-3.5 rounded-xl border border-amber-300/30 bg-amber-400/[.05] space-y-2.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <label className="text-[11px] text-zinc-300">
                        Filename in archive:
                      </label>
                      <input
                        type="text"
                        value={inlineFilename}
                        onChange={(e) => setInlineFilename(e.target.value)}
                        placeholder="ATTRIBUTIONS.txt"
                        className="px-2.5 py-1 rounded-lg bg-black/40 border border-white/15 font-mono text-xs text-zinc-100 w-56"
                      />
                      <div className="flex items-center gap-1 text-[10px]">
                        {["LICENSE.txt", "ATTRIBUTIONS.txt", "CREDITS.txt", "THIRD_PARTY_NOTICES.txt"].map(
                          (preset) => (
                            <button
                              key={preset}
                              type="button"
                              onClick={() => setInlineFilename(preset)}
                              className="px-2 py-0.5 rounded bg-white/[.06] hover:bg-white/[.12] text-zinc-300"
                            >
                              {preset}
                            </button>
                          )
                        )}
                      </div>
                    </div>
                    <textarea
                      rows={5}
                      value={inlineContent}
                      onChange={(e) => setInlineContent(e.target.value)}
                      placeholder="Paste license text, third-party credits, or usage terms to bundle in the release ZIP…"
                      className="w-full p-2.5 rounded-lg bg-black/40 border border-white/15 font-mono text-xs text-zinc-100 placeholder:text-zinc-500"
                    />
                    <div className="flex justify-end gap-2">
                      <button
                        type="button"
                        onClick={() => setShowInlineLegal(false)}
                        className="px-3 py-1.5 rounded-lg border border-white/10 text-zinc-400 hover:text-zinc-200"
                      >
                        Cancel
                      </button>
                      <button
                        type="button"
                        disabled={!inlineFilename.trim() || !inlineContent.trim()}
                        onClick={handleSaveInlineLegal}
                        className="px-3 py-1.5 rounded-lg bg-amber-400 text-zinc-950 font-semibold disabled:opacity-40"
                      >
                        Add to package
                      </button>
                    </div>
                  </div>
                )}

                {inspection.legalDocs.length === 0 && extraLegal.length === 0 ? (
                  <div className="p-5 rounded-xl border border-amber-400/25 bg-amber-400/[.06] text-amber-100/90 space-y-1">
                    <div className="font-medium flex items-center gap-1.5">
                      <AlertTriangle size={14} className="text-amber-300" />
                      No license or attribution files found in this mod folder
                    </div>
                    <p className="text-[11px] text-amber-200/75">
                      You can still package without one, or use{" "}
                      <strong>Attach file…</strong> /{" "}
                      <strong>Write notice</strong> above to include your license
                      and credits in the shipped ZIP.
                    </p>
                  </div>
                ) : (
                  <div className="space-y-2">
                    {inspection.legalDocs.map((doc) => {
                      const included = selected.has(doc.relativePath);
                      const expanded = expandedLegalPath === doc.relativePath;
                      return (
                        <div
                          key={doc.relativePath}
                          className="rounded-xl border border-emerald-400/25 bg-emerald-400/[.05] overflow-hidden"
                        >
                          <div className="flex items-center gap-3 px-3.5 py-2.5">
                            <input
                              type="checkbox"
                              checked={included}
                              onChange={() => toggleFile(doc.relativePath)}
                              className="size-3.5 accent-emerald-400 shrink-0"
                            />
                            <FileCheck2
                              size={15}
                              className="text-emerald-300 shrink-0"
                            />
                            <div className="flex-1 min-w-0">
                              <div className="font-medium text-emerald-100 truncate">
                                {doc.title}
                              </div>
                              <div className="font-mono text-[11px] text-zinc-400 truncate">
                                {doc.relativePath}
                              </div>
                            </div>
                            <button
                              type="button"
                              onClick={() =>
                                setExpandedLegalPath(
                                  expanded ? null : doc.relativePath
                                )
                              }
                              className="px-2.5 py-1 rounded-lg border border-white/10 bg-white/[.04] hover:bg-white/[.08] text-[11px] text-zinc-200"
                            >
                              {expanded ? "Hide preview" : "Preview"}
                            </button>
                          </div>
                          {expanded && (
                            <pre className="px-4 py-3 border-t border-white/10 bg-black/35 text-[11px] font-mono text-zinc-300 whitespace-pre-wrap max-h-48 overflow-y-auto">
                              {doc.content}
                            </pre>
                          )}
                        </div>
                      );
                    })}

                    {extraLegal.map((extra) => (
                      <div
                        key={extra.filename}
                        className="flex items-center gap-3 px-3.5 py-2.5 rounded-xl border border-sky-400/30 bg-sky-400/[.07]"
                      >
                        <FilePlus2 size={15} className="text-sky-300 shrink-0" />
                        <div className="flex-1 min-w-0">
                          <div className="font-mono font-medium text-sky-100 truncate">
                            {extra.filename}
                          </div>
                          <div className="text-[11px] text-zinc-400 truncate">
                            {extra.sourcePath
                              ? `Attached from ${extra.sourcePath}`
                              : "Added inline for this package"}
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={() =>
                            setExtraLegal((prev) =>
                              prev.filter((e) => e.filename !== extra.filename)
                            )
                          }
                          className="p-1 rounded-lg text-zinc-400 hover:text-rose-300 hover:bg-white/10"
                          title="Remove attached file"
                        >
                          <Trash2 size={14} />
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}

            {/* Tab 3: Sterilize & Output */}
            {tab === "sterilize" && (
              <div className="flex-1 min-h-0 overflow-y-auto px-5 py-4 space-y-4">
                {/* Findings */}
                <div className="space-y-2">
                  <h3 className="text-sm font-semibold text-white">
                    Sterilization scan on selected files
                  </h3>
                  {activeFindings.length === 0 ? (
                    <div className="flex items-center gap-2.5 p-3.5 rounded-xl border border-emerald-400/25 bg-emerald-400/[.06] text-emerald-200">
                      <ShieldCheck size={16} className="shrink-0" />
                      <span>
                        No hardcoded local user paths, API keys, or webhooks detected
                        in the files selected to ship.
                      </span>
                    </div>
                  ) : (
                    <div className="space-y-2">
                      {activeFindings.map((f, idx) => (
                        <div
                          key={`${f.relativePath}-${f.line}-${idx}`}
                          className={`flex items-start gap-3 p-3 rounded-xl border ${
                            f.severity === "high"
                              ? "border-rose-400/35 bg-rose-500/10"
                              : "border-amber-400/30 bg-amber-400/[.07]"
                          }`}
                        >
                          <AlertTriangle
                            size={15}
                            className={`shrink-0 mt-0.5 ${
                              f.severity === "high"
                                ? "text-rose-300"
                                : "text-amber-300"
                            }`}
                          />
                          <div className="flex-1 min-w-0 space-y-0.5">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="font-mono text-zinc-100">
                                {f.relativePath}:{f.line}
                              </span>
                              <span className="text-[11px] text-zinc-300">
                                {f.summary}
                              </span>
                            </div>
                            <div className="font-mono text-[11px] text-zinc-400 truncate">
                              {f.snippet}
                            </div>
                          </div>
                          <button
                            type="button"
                            onClick={() => toggleFile(f.relativePath)}
                            className="px-2.5 py-1 rounded-lg border border-white/15 bg-black/30 hover:bg-black/50 text-[11px] text-zinc-200 shrink-0"
                          >
                            Exclude file
                          </button>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                {/* Sterilization & Hygiene options */}
                <div className="grid sm:grid-cols-2 gap-3">
                  <div className="p-3.5 rounded-xl border border-white/10 bg-white/[.02] space-y-3">
                    <h4 className="font-semibold text-zinc-100">
                      Sterilization &amp; archive hygiene
                    </h4>
                    <label className="flex items-start gap-2.5 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={scrubLocalPaths}
                        onChange={(e) => setScrubLocalPaths(e.target.checked)}
                        className="size-3.5 mt-0.5 accent-amber-400 shrink-0"
                      />
                      <span>
                        <strong className="block text-zinc-100">
                          Scrub local machine paths in packaged text files
                        </strong>
                        <span className="text-[11px] text-zinc-400">
                          Replaces detected user/project paths with{" "}
                          <code className="font-mono">&lt;LOCAL_PATH&gt;</code>{" "}
                          inside the ZIP copy only (never modifies your local files).
                        </span>
                      </span>
                    </label>
                    <label className="flex items-start gap-2.5 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={normalizeTimestamps}
                        onChange={(e) => setNormalizeTimestamps(e.target.checked)}
                        className="size-3.5 mt-0.5 accent-amber-400 shrink-0"
                      />
                      <span>
                        <strong className="block text-zinc-100">
                          Normalize ZIP timestamps &amp; permissions
                        </strong>
                        <span className="text-[11px] text-zinc-400">
                          Strips local filesystem timestamps for cleaner, reproducible
                          releases.
                        </span>
                      </span>
                    </label>
                    <label className="flex items-start gap-2.5 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={writeSha256Sidecar}
                        onChange={(e) => setWriteSha256Sidecar(e.target.checked)}
                        className="size-3.5 mt-0.5 accent-amber-400 shrink-0"
                      />
                      <span>
                        <strong className="block text-zinc-100">
                          Write <code className="font-mono">.sha256</code> sidecar
                        </strong>
                        <span className="text-[11px] text-zinc-400">
                          Saves a SHA-256 verification file next to the exported ZIP.
                        </span>
                      </span>
                    </label>
                  </div>

                  {/* Output layout + Optional live folder cleanup */}
                  <div className="p-3.5 rounded-xl border border-white/10 bg-white/[.02] space-y-3">
                    <h4 className="font-semibold text-zinc-100">
                      ZIP layout &amp; folder cleanup
                    </h4>
                    <div className="space-y-1.5">
                      <label className="block text-[11px] text-zinc-400">
                        Archive folder structure
                      </label>
                      <select
                        value={rootLayout}
                        onChange={(e) =>
                          setRootLayout(
                            e.target.value as
                              | "mod_folder"
                              | "loader_relative"
                              | "flat"
                          )
                        }
                        className="w-full px-2.5 py-1.5 rounded-lg bg-black/40 border border-white/15 text-xs text-zinc-100"
                      >
                        <option value="mod_folder">
                          Mod folder at root (Recommended for Nexus / Sync)
                        </option>
                        <option value="loader_relative">
                          Loader-relative path (RuneSchema/mods/… or Mods/…)
                        </option>
                        <option value="flat">Flat contents at ZIP root</option>
                      </select>
                    </div>
                    {rootLayout !== "flat" && (
                      <div className="space-y-1">
                        <label className="block text-[11px] text-zinc-400">
                          Packaged folder name
                        </label>
                        <input
                          type="text"
                          value={wrapperFolderName}
                          onChange={(e) => setWrapperFolderName(e.target.value)}
                          className="w-full px-2.5 py-1.5 rounded-lg bg-black/40 border border-white/15 font-mono text-xs text-zinc-100"
                        />
                      </div>
                    )}
                    <div className="space-y-1">
                      <label className="block text-[11px] text-zinc-400">
                        Default ZIP filename
                      </label>
                      <input
                        type="text"
                        value={zipFilename}
                        onChange={(e) => setZipFilename(e.target.value)}
                        className="w-full px-2.5 py-1.5 rounded-lg bg-black/40 border border-white/15 font-mono text-xs text-zinc-100"
                      />
                    </div>
                  </div>
                </div>

                {/* Live folder cleanup opt-in */}
                {stats.excludedCount > 0 && (
                  <div
                    className={`p-3.5 rounded-xl border space-y-2 ${
                      cleanSourceFolder
                        ? "border-amber-400/45 bg-amber-400/10"
                        : "border-white/10 bg-white/[.02]"
                    }`}
                  >
                    <label className="flex items-start gap-2.5 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={cleanSourceFolder}
                        onChange={(e) => setCleanSourceFolder(e.target.checked)}
                        className="size-3.5 mt-0.5 accent-amber-400 shrink-0"
                      />
                      <span>
                        <strong className="block text-zinc-100">
                          Also delete the {stats.excludedCount} unchecked file
                          {stats.excludedCount === 1 ? "" : "s"} from my live mod
                          folder ({formatBytes(stats.excludedBytes)})
                        </strong>
                        <span className="text-[11px] text-zinc-400">
                          Optional — cleans excluded logs, caches, and backups right
                          out of your tested load-order folder after the ZIP finishes.
                          Included mod files and licenses are never touched.
                        </span>
                      </span>
                    </label>
                    {cleanSourceFolder && inspection.isDirectory && (
                      <label className="flex items-center gap-2 pl-6 cursor-pointer text-[11px] text-amber-100">
                        <input
                          type="checkbox"
                          checked={stripEmptyDirs}
                          onChange={(e) => setStripEmptyDirs(e.target.checked)}
                          className="size-3.5 accent-amber-400"
                        />
                        Remove empty junk folders left behind (e.g.{" "}
                        <code className="font-mono">logs/</code>)
                      </label>
                    )}
                  </div>
                )}
              </div>
            )}

            {tab === "manifest" && (
              <div className="flex-1 min-h-0 overflow-y-auto p-5 space-y-4">
                <div className="rounded-xl border border-white/10 bg-white/[.025] p-3.5 space-y-2.5">
                  <label className="flex items-start gap-2.5 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={includeSyncManifest}
                      onChange={(e) => setIncludeSyncManifest(e.target.checked)}
                      className="size-3.5 mt-0.5 accent-amber-400 shrink-0"
                    />
                    <span>
                      <strong className="block text-zinc-100">
                        Include unified <code className="font-mono text-amber-200">dragonwilds-sync.json</code> in release ZIP
                      </strong>
                      <span className="text-[11px] text-zinc-400">
                        Plain UTF-8 JSON (no nested ZIPs — passes Nexus security cleanly). Auto-fills metadata, license, permissions matrix, sharing exceptions, and attributions when downloaded through Sync.
                      </span>
                    </span>
                  </label>
                  {includeSyncManifest && (
                    <div className="pl-6 space-y-1.5 text-[11px] text-zinc-300">
                      <label className="flex items-center gap-2 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={embedLegalInManifest}
                          onChange={(e) => setEmbedLegalInManifest(e.target.checked)}
                          className="size-3.5 accent-amber-400"
                        />
                        Embed detected &amp; attached license/credits text inside <code className="font-mono">dragonwilds-sync.json</code>
                      </label>
                      <label className="flex items-center gap-2 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={keepStandaloneLegal}
                          onChange={(e) => setKeepStandaloneLegal(e.target.checked)}
                          className="size-3.5 accent-amber-400"
                        />
                        Also keep standalone license/credits <code className="font-mono">.txt</code>/<code className="font-mono">.md</code> files at mod root (recommended for license compliance)
                      </label>
                      {inspection.files.some((f) => f.relativePath.toLowerCase() === "mod.json") && (
                        <label className="flex items-center gap-2 cursor-pointer">
                          <input
                            type="checkbox"
                            checked={syncRequiresToModJson}
                            onChange={(e) => setSyncRequiresToModJson(e.target.checked)}
                            className="size-3.5 accent-amber-400"
                          />
                          Sync non-optional Requirement IDs into packaged <code className="font-mono text-amber-200">mod.json &rarr; requires[]</code> (source folder untouched)
                        </label>
                      )}
                    </div>
                  )}
                </div>

                {includeSyncManifest && (
                  <SyncManifestEditor
                    value={syncManifest}
                    onChange={setSyncManifest}
                    showIdentityFields
                    compact
                  />
                )}
              </div>
            )}
          </div>
        ) : (
          <div className="p-6 text-rose-300">{error || "Unable to inspect mod."}</div>
        )}

        {/* Footer */}
        <footer className="flex flex-wrap items-center justify-between gap-3 px-5 py-3.5 border-t border-white/10 bg-white/[.02]">
          {result ? (
            <>
              <span className="text-[11px] text-zinc-400">
                Ready to upload to Nexus Mods, CurseForge, or GitHub Releases.
              </span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setResult(null)}
                  className="px-3.5 py-2 rounded-lg border border-white/15 bg-white/[.04] hover:bg-white/[.08] text-zinc-200"
                >
                  Package again
                </button>
                {onPackaged && (
                  <button
                    type="button"
                    onClick={() => {
                      onPackaged(result, syncManifest);
                      onClose();
                    }}
                    className="px-4 py-2 rounded-lg bg-emerald-400 hover:bg-emerald-300 text-zinc-950 font-semibold"
                  >
                    Use in Publisher →
                  </button>
                )}
                <button
                  type="button"
                  onClick={onClose}
                  className="px-4 py-2 rounded-lg bg-amber-400 hover:bg-amber-300 text-zinc-950 font-semibold"
                >
                  Done
                </button>
              </div>
            </>
          ) : (
            <>
              <div className="text-[11px] text-zinc-400">
                {inspection ? (
                  <>
                    Shipping <strong className="text-zinc-200">{stats.includedCount}</strong>{" "}
                    file{stats.includedCount === 1 ? "" : "s"}
                    {stats.legalSelectedCount > 0 && (
                      <>
                        {" "}
                        ·{" "}
                        <span className="text-emerald-300">
                          {stats.legalSelectedCount} license/attribution
                          {stats.legalSelectedCount === 1 ? "" : "s"}
                        </span>
                      </>
                    )}
                    {cleanSourceFolder && stats.excludedCount > 0 && (
                      <>
                        {" "}
                        ·{" "}
                        <span className="text-amber-300">
                          cleaning {stats.excludedCount} live file
                          {stats.excludedCount === 1 ? "" : "s"}
                        </span>
                      </>
                    )}
                  </>
                ) : null}
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={packaging}
                  onClick={onClose}
                  className="px-3.5 py-2 rounded-lg border border-white/10 bg-white/[.04] hover:bg-white/[.08] text-zinc-300 disabled:opacity-40"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={
                    loading ||
                    packaging ||
                    !inspection ||
                    stats.includedCount === 0
                  }
                  onClick={() => void handleBuildZip()}
                  className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-amber-400 hover:bg-amber-300 text-zinc-950 font-semibold disabled:opacity-40"
                >
                  <Package size={15} />
                  {packaging ? "Packaging ZIP…" : "Package ZIP…"}
                </button>
              </div>
            </>
          )}
        </footer>
      </section>
    </TopModalDialog>
  );
}
