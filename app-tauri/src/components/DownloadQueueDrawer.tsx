import { useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  Download,
  ExternalLink,
  FileArchive,
  KeyRound,
  Layers,
  Loader2,
  Pause,
  Play,
  RefreshCw,
  RotateCcw,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  X,
} from "lucide-react";
import { invoke } from "@tauri-apps/api/core";
import { TopModalDialog } from "./TopModalDialog";
import { ProviderBadge } from "./ProviderBadge";
import { UpdateChannelQuickSelect } from "./UpdateChannelSettings";
import { formatBytes } from "../lib/tauri";
import { openLink } from "../lib/providerLinks";
import type { DownloadProgressEvent, NexusModFile } from "../types";
import {
  buildQueueItemFilePageUrl,
  clearAllQueueItems,
  clearCompletedQueueItems,
  removeQueueItem,
  resetRetryableQueueItems,
  updateQueueItem,
  type DownloadQueueInstallMode,
  type DownloadQueueItem,
} from "../lib/downloadQueue";

interface DownloadPreflight {
  ok: boolean;
  blockers: string[];
  warnings: string[];
  gameRunning: boolean;
  manualStagingDir: string;
  stagingFreeBytes: number | null;
}

interface DownloadQueueDrawerProps {
  open: boolean;
  items: DownloadQueueItem[];
  running: boolean;
  paused: boolean;
  activeItemId: string | null;
  downloadProgress: DownloadProgressEvent | null;
  installMode: DownloadQueueInstallMode;
  autoDeploy: boolean;
  canAutoDeploy: boolean;
  nexusConfigured?: boolean;
  curseforgeConfigured?: boolean;
  onOpenApiSetup?: () => void;
  targetLabel: string;
  batchNotice: string | null;
  onChangeInstallMode: (mode: DownloadQueueInstallMode) => void;
  onChangeAutoDeploy: (v: boolean) => void;
  onStart: () => void;
  onTogglePause: () => void;
  onReviewItem: (itemId: string) => void;
  onSelectItemFile: (itemId: string, file: NexusModFile) => void;
  onLoadItemFiles: (itemId: string) => Promise<void>;
  onClose: () => void;
}

export function DownloadQueueDrawer({
  open,
  items,
  running,
  paused,
  activeItemId,
  downloadProgress,
  installMode,
  autoDeploy,
  canAutoDeploy,
  nexusConfigured = false,
  curseforgeConfigured = false,
  onOpenApiSetup,
  targetLabel,
  batchNotice,
  onChangeInstallMode,
  onChangeAutoDeploy,
  onStart,
  onTogglePause,
  onReviewItem,
  onSelectItemFile,
  onLoadItemFiles,
  onClose,
}: DownloadQueueDrawerProps) {
  const [preflight, setPreflight] = useState<DownloadPreflight | null>(null);
  const [loadingFilesId, setLoadingFilesId] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    let live = true;
    invoke<DownloadPreflight>("preflight_mod_download", { worldId: null })
      .then((res) => {
        if (live) setPreflight(res);
      })
      .catch(() => {
        if (live) setPreflight(null);
      });
    return () => {
      live = false;
    };
  }, [open, running]);

  const counts = useMemo(() => {
    let queued = 0;
    let installed = 0;
    let review = 0;
    let manual = 0;
    let failed = 0;
    let totalBytes = 0;
    for (const q of items) {
      if (q.sizeBytes && q.sizeBytes > 0) totalBytes += q.sizeBytes;
      if (q.status === "queued" || q.status === "resolving" || q.status === "downloading" || q.status === "installing") {
        queued += 1;
      } else if (q.status === "installed") {
        installed += 1;
      } else if (q.status === "needs_review") {
        review += 1;
      } else if (q.status === "needs_manual") {
        manual += 1;
      } else if (q.status === "error") {
        failed += 1;
      }
    }
    return { queued, installed, review, manual, failed, totalBytes };
  }, [items]);

  const completedPct =
    items.length > 0 ? Math.round(((counts.installed) / items.length) * 100) : 0;

  if (!open) return null;

  return (
    <TopModalDialog
      ariaLabel="Download Queue"
      onClose={onClose}
      widthClass="w-[min(56rem,95vw)]"
    >
      <div className="w-full max-h-[calc(100dvh-2rem)] flex flex-col rounded-2xl border border-white/15 bg-zinc-950 text-zinc-100 shadow-2xl overflow-hidden">
        {/* Header */}
        <header className="px-5 py-3.5 border-b border-white/10 bg-zinc-900/75 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-9 h-9 rounded-xl bg-amber-400/15 border border-amber-300/35 flex items-center justify-center text-amber-200 shrink-0">
              <Download size={17} />
            </div>
            <div className="min-w-0">
              <h2 className="text-sm font-semibold text-zinc-50 flex items-center gap-2 flex-wrap">
                Download Queue
                <span className="px-2 py-0.5 rounded-full text-[10.5px] font-semibold bg-white/[.08] text-zinc-200">
                  {items.length} item{items.length === 1 ? "" : "s"}
                </span>
                {counts.totalBytes > 0 && (
                  <span className="text-[11px] font-mono text-zinc-400">
                    {formatBytes(counts.totalBytes)}
                  </span>
                )}
              </h2>
              <p className="text-[11px] text-zinc-400 truncate">
                Installing into <span className="text-zinc-200 font-medium">{targetLabel}</span>
                {counts.installed > 0 ? ` · ${counts.installed} installed` : ""}
                {counts.review > 0 ? ` · ${counts.review} waiting for review/FOMOD` : ""}
                {counts.manual > 0 ? ` · ${counts.manual} manual` : ""}
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="Close Download Queue"
            className="p-1.5 rounded-lg text-zinc-400 hover:text-zinc-100 hover:bg-white/[.08]"
          >
            <X size={16} />
          </button>
        </header>

        {/* Controls Bar */}
        <div className="px-5 py-3 border-b border-white/[.08] bg-zinc-900/45 flex flex-wrap items-center justify-between gap-2.5">
          <div className="flex flex-wrap items-center gap-2.5">
            <div className="inline-flex items-center rounded-xl border border-white/10 bg-zinc-950 p-0.5 text-[11px]">
              <button
                type="button"
                disabled={running}
                onClick={() => onChangeInstallMode("auto")}
                className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg font-medium transition-colors ${
                  installMode === "auto"
                    ? "bg-emerald-500/25 text-emerald-100 border border-emerald-400/35"
                    : "text-zinc-400 hover:text-zinc-200"
                }`}
                title="Automatically installs clean single-component mods hands-free; only pauses for FOMOD wizards or multi-component archives"
              >
                <Sparkles size={11} /> Auto-Install (Hands-Free)
              </button>
              <button
                type="button"
                disabled={running}
                onClick={() => onChangeInstallMode("review")}
                className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg font-medium transition-colors ${
                  installMode === "review"
                    ? "bg-amber-400/20 text-amber-100 border border-amber-300/35"
                    : "text-zinc-400 hover:text-zinc-200"
                }`}
                title="Opens the Install Review dialog for every downloaded mod"
              >
                <SlidersHorizontal size={11} /> Review Each
              </button>
            </div>

            {canAutoDeploy && (
              <label className="inline-flex items-center gap-1.5 text-[11.5px] text-zinc-300 cursor-pointer">
                <input
                  type="checkbox"
                  checked={autoDeploy}
                  disabled={running}
                  onChange={(e) => onChangeAutoDeploy(e.target.checked)}
                  className="accent-amber-400"
                />
                Deploy once when batch finishes
              </label>
            )}
            <UpdateChannelQuickSelect />
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            {(counts.failed > 0 || counts.manual > 0) && !running && (
              <button
                type="button"
                onClick={() => resetRetryableQueueItems()}
                className="inline-flex h-8 items-center gap-1 rounded-xl border border-amber-300/30 bg-amber-300/10 hover:bg-amber-300/20 px-2.5 text-xs text-amber-100"
              >
                <RotateCcw size={12} /> Re-Queue Failed
              </button>
            )}
            {counts.installed > 0 && !running && (
              <button
                type="button"
                onClick={() => clearCompletedQueueItems()}
                className="inline-flex h-8 items-center gap-1 rounded-xl border border-white/10 bg-white/[.04] hover:bg-white/[.08] px-2.5 text-xs text-zinc-300"
              >
                Clear Installed
              </button>
            )}
            {items.length > 0 && !running && (
              <button
                type="button"
                onClick={() => clearAllQueueItems()}
                className="inline-flex h-8 items-center gap-1 rounded-xl border border-rose-400/25 bg-rose-500/10 hover:bg-rose-500/20 px-2.5 text-xs text-rose-200"
                title="Clear entire queue"
              >
                <Trash2 size={12} /> Clear All
              </button>
            )}
          </div>
        </div>

        {/* Explicit API Key Notice for Advanced Download / Update / Upload Queues */}
        <div
          className={`px-5 py-2.5 border-b text-[11.5px] flex flex-wrap items-center justify-between gap-2.5 ${
            !nexusConfigured || !curseforgeConfigured
              ? "border-amber-300/25 bg-amber-400/[.07] text-amber-100"
              : "border-white/[.07] bg-white/[.02] text-zinc-300"
          }`}
        >
          <div className="flex items-start gap-2 min-w-0 flex-1">
            <KeyRound
              size={14}
              className={`shrink-0 mt-0.5 ${
                !nexusConfigured || !curseforgeConfigured ? "text-amber-300" : "text-emerald-400"
              }`}
            />
            <div className="leading-relaxed">
              {!nexusConfigured && !curseforgeConfigured ? (
                <>
                  <strong className="text-amber-100">API Keys Required for Automated Queues:</strong>{" "}
                  Hands-free batch downloads, automatic mod updates, CurseForge routing, and Mod Author upload queues require your personal{" "}
                  <strong>Nexus Mods</strong> and/or <strong>CurseForge</strong> API keys (Nexus automated downloads also require Nexus Premium; free accounts open the file page for 1-click download). Without API keys, use Drag &amp; Drop or the built-in WWW browser.
                </>
              ) : !nexusConfigured || !curseforgeConfigured ? (
                <>
                  <strong className="text-amber-100">
                    {nexusConfigured ? "Nexus API connected" : "CurseForge API connected"} ·{" "}
                    {!nexusConfigured ? "Nexus API key missing" : "CurseForge API key optional"}:
                  </strong>{" "}
                  Advanced batch downloads, auto-updates, cross-store channel routing, and Mod Author upload queues rely on your personal store API keys. Connect{" "}
                  <strong>{!nexusConfigured ? "Nexus Mods" : "CurseForge"}</strong> anytime to unlock full dual-store queueing.
                </>
              ) : (
                <>
                  <strong className="text-emerald-300">Nexus &amp; CurseForge API Keys Connected:</strong>{" "}
                  Automated download queues, update checks, and author upload queues run directly from this PC using your personal API keys (Nexus free accounts still prompt a 1-click file download on Nexus).
                </>
              )}
            </div>
          </div>
          {onOpenApiSetup && (
            <button
              type="button"
              onClick={onOpenApiSetup}
              className={`inline-flex h-7 shrink-0 items-center gap-1.5 rounded-lg border px-2.5 text-[11px] font-medium transition-colors ${
                !nexusConfigured || !curseforgeConfigured
                  ? "border-amber-300/40 bg-amber-300/15 hover:bg-amber-300/25 text-amber-100"
                  : "border-white/10 bg-white/[.04] hover:bg-white/[.09] text-zinc-300"
              }`}
            >
              <KeyRound size={11} />
              {!nexusConfigured || !curseforgeConfigured ? "Connect API Keys" : "Manage API Keys"}
            </button>
          )}
        </div>

        {/* Overall Progress Bar when items exist */}
        {items.length > 0 && (
          <div className="h-1 w-full bg-zinc-900 overflow-hidden">
            <div
              className="h-full bg-gradient-to-r from-amber-400 to-emerald-400 transition-all duration-300"
              style={{ width: `${Math.max(running ? 6 : 0, completedPct)}%` }}
            />
          </div>
        )}

        {/* Body */}
        <div className="flex-1 overflow-y-auto px-5 py-4 space-y-3">
          {preflight && preflight.blockers.length > 0 && (
            <div className="rounded-xl border border-rose-400/40 bg-rose-500/10 px-3.5 py-2.5 text-xs text-rose-200 flex items-start gap-2.5">
              <AlertTriangle size={15} className="shrink-0 mt-0.5" />
              <div className="space-y-1">
                {preflight.blockers.map((b, i) => (
                  <p key={i} className="font-medium">{b}</p>
                ))}
              </div>
            </div>
          )}

          {batchNotice && (
            <div className="rounded-xl border border-amber-300/25 bg-amber-300/[.07] px-3.5 py-2 text-xs text-amber-100">
              {batchNotice}
            </div>
          )}

          {items.length === 0 ? (
            <div className="rounded-2xl border border-dashed border-white/15 bg-zinc-900/40 p-10 text-center space-y-2.5">
              <Layers size={28} className="mx-auto text-amber-300/75" />
              <h3 className="text-sm font-semibold text-zinc-100">
                Your Download Queue is empty
              </h3>
              <p className="text-xs text-zinc-400 max-w-md mx-auto">
                Click <strong className="text-zinc-200">+ Queue</strong> on any mod in the Mod Browser, turn on <strong className="text-zinc-200">Select Multiple</strong> to pick across pages, or send an entire Nexus Collection here to download &amp; install everything in one seamless batch.
              </p>
            </div>
          ) : (
            <div className="space-y-2">
              {items.map((item, idx) => {
                const isActive = activeItemId === item.id;
                const showDlBar =
                  isActive &&
                  item.status === "downloading" &&
                  downloadProgress &&
                  downloadProgress.status !== "completed";
                const dlPct =
                  showDlBar && downloadProgress.totalBytes
                    ? Math.min(
                        100,
                        Math.round(
                          (downloadProgress.downloadedBytes / downloadProgress.totalBytes) * 100
                        )
                      )
                    : 0;

                return (
                  <div
                    key={item.id}
                    className={`rounded-xl border p-3 space-y-2 transition-colors ${
                      item.status === "installed"
                        ? "border-emerald-400/30 bg-emerald-500/[.05]"
                        : isActive || item.status === "downloading" || item.status === "installing"
                          ? "border-amber-300/45 bg-amber-300/[.07]"
                          : item.status === "needs_review"
                            ? "border-violet-400/40 bg-violet-500/[.07]"
                            : item.status === "needs_manual"
                              ? "border-orange-400/35 bg-orange-500/[.06]"
                              : item.status === "error"
                                ? "border-rose-400/35 bg-rose-500/[.06]"
                                : "border-white/[.08] bg-zinc-900/55"
                    }`}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2.5">
                      <div className="flex items-center gap-2.5 min-w-0 flex-1">
                        <span className="text-[10.5px] font-mono text-zinc-500 w-5 text-right shrink-0">
                          {String(idx + 1).padStart(2, "0")}
                        </span>
                        {item.pictureUrl ? (
                          <img
                            src={item.pictureUrl}
                            alt=""
                            className="w-10 h-10 rounded-lg object-cover border border-white/10 shrink-0 bg-zinc-950"
                          />
                        ) : (
                          <div className="w-10 h-10 rounded-lg border border-white/10 bg-zinc-950 flex items-center justify-center text-zinc-500 shrink-0">
                            <FileArchive size={15} />
                          </div>
                        )}
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-1.5 flex-wrap">
                            <span className="text-xs font-semibold text-zinc-100 truncate">
                              {item.modName}
                            </span>
                            <ProviderBadge provider={item.provider} iconOnly />
                            {item.version && (
                              <span className="text-[10px] font-mono text-zinc-400">
                                v{item.version}
                              </span>
                            )}
                            {item.sizeBytes ? (
                              <span className="text-[10px] font-mono px-1.5 py-0.2 rounded bg-white/[.07] text-zinc-300">
                                {formatBytes(item.sizeBytes)}
                              </span>
                            ) : null}
                          </div>

                          <div className="flex items-center gap-2 flex-wrap mt-0.5 text-[11px] text-zinc-400">
                            {item.fileDisplayName || item.fileName ? (
                              <span className="truncate max-w-[260px] text-zinc-300">
                                {item.fileDisplayName || item.fileName}
                              </span>
                            ) : (
                              <span>Auto-picks Primary Main file</span>
                            )}
                            {item.detail && (
                              <span
                                className={
                                  item.status === "error"
                                    ? "text-rose-300"
                                    : item.status === "needs_manual"
                                      ? "text-orange-200"
                                      : item.status === "needs_review"
                                        ? "text-violet-200"
                                        : item.status === "installed"
                                          ? "text-emerald-300"
                                          : "text-zinc-400"
                                }
                              >
                                · {item.detail}
                              </span>
                            )}
                          </div>
                        </div>
                      </div>

                      {/* Status Badge & Row Actions */}
                      <div className="flex items-center gap-1.5 shrink-0">
                        {item.status === "installed" && (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10.5px] font-semibold bg-emerald-500/20 text-emerald-200">
                            <CheckCircle2 size={11} /> Installed
                          </span>
                        )}
                        {(item.status === "resolving" ||
                          item.status === "downloading" ||
                          item.status === "installing") && (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10.5px] font-semibold bg-amber-400/20 text-amber-200">
                            <Loader2 size={11} className="animate-spin" />
                            {item.status === "resolving"
                              ? "Resolving"
                              : item.status === "installing"
                                ? "Installing"
                                : "Downloading"}
                          </span>
                        )}
                        {item.status === "needs_review" && (
                          <button
                            type="button"
                            onClick={() => onReviewItem(item.id)}
                            className="inline-flex h-7 items-center gap-1 rounded-lg bg-violet-400 hover:bg-violet-300 text-zinc-950 font-semibold px-2.5 text-[11px]"
                          >
                            <SlidersHorizontal size={11} /> Open Installer
                          </button>
                        )}
                        {item.status === "needs_manual" && (
                          <>
                            <button
                              type="button"
                              onClick={() => openLink(buildQueueItemFilePageUrl(item))}
                              className="inline-flex h-7 items-center gap-1 rounded-lg border border-orange-400/40 bg-orange-500/20 hover:bg-orange-500/30 text-orange-100 font-medium px-2.5 text-[11px]"
                              title="Open File Page in Sync and click Mod Manager Download"
                            >
                              <ExternalLink size={11} /> File Page (NXM)
                            </button>
                            <button
                              type="button"
                              onClick={() =>
                                updateQueueItem(item.id, {
                                  status: "skipped",
                                  detail: "Skipped",
                                })
                              }
                              className="h-7 px-2 rounded-lg text-[11px] text-zinc-400 hover:text-zinc-200"
                            >
                              Skip
                            </button>
                          </>
                        )}
                        {item.status === "error" && !running && (
                          <button
                            type="button"
                            onClick={() =>
                              updateQueueItem(item.id, { status: "queued", detail: undefined })
                            }
                            className="inline-flex h-7 items-center gap-1 rounded-lg border border-amber-300/35 bg-amber-300/15 hover:bg-amber-300/25 px-2 text-[11px] text-amber-100"
                          >
                            <RotateCcw size={11} /> Retry
                          </button>
                        )}
                        {item.status === "queued" && !running && (
                          <button
                            type="button"
                            disabled={loadingFilesId === item.id}
                            onClick={async () => {
                              setLoadingFilesId(item.id);
                              try {
                                await onLoadItemFiles(item.id);
                              } finally {
                                setLoadingFilesId(null);
                              }
                            }}
                            className="inline-flex h-7 items-center gap-1 rounded-lg border border-white/10 bg-white/[.04] hover:bg-white/[.09] px-2 text-[11px] text-zinc-300"
                            title="Choose a specific file version for this mod"
                          >
                            {loadingFilesId === item.id ? (
                              <Loader2 size={11} className="animate-spin" />
                            ) : (
                              <RefreshCw size={11} />
                            )}
                            Files
                          </button>
                        )}
                        {!isActive && (
                          <button
                            type="button"
                            onClick={() => removeQueueItem(item.id)}
                            className="p-1 text-zinc-500 hover:text-rose-300"
                            title="Remove from queue"
                          >
                            <X size={13.5} />
                          </button>
                        )}
                      </div>
                    </div>

                    {/* Optional File Selector (when multiple files were fetched for this mod) */}
                    {item.availableFiles &&
                      item.availableFiles.length > 1 &&
                      item.status !== "installed" &&
                      !isActive && (
                        <div className="pl-7">
                          <select
                            aria-label={`Choose file for ${item.modName}`}
                            value={item.fileId ?? ""}
                            disabled={running}
                            onChange={(e) => {
                              const picked = item.availableFiles?.find(
                                (f) => String(f.fileId) === e.target.value
                              );
                              if (picked) onSelectItemFile(item.id, picked);
                            }}
                            className="w-full h-7 rounded-lg border border-white/10 bg-zinc-950 px-2.5 text-[11px] text-zinc-200"
                          >
                            {item.availableFiles.map((f) => (
                              <option key={f.fileId} value={f.fileId} className="bg-zinc-950">
                                {f.name} [{f.categoryName} · v{f.version} ·{" "}
                                {formatBytes(f.sizeKb * 1024)}]
                              </option>
                            ))}
                          </select>
                        </div>
                      )}

                    {/* Live Download Progress Bar */}
                    {showDlBar && (
                      <div className="pl-7 space-y-1">
                        <div className="flex justify-between text-[10.5px] text-amber-200 tabular-nums">
                          <span className="truncate">{downloadProgress.fileName}</span>
                          <span className="font-mono shrink-0 ml-2">
                            {formatBytes(downloadProgress.downloadedBytes)}
                            {downloadProgress.totalBytes
                              ? ` / ${formatBytes(downloadProgress.totalBytes)} (${dlPct}%)`
                              : ""}
                          </span>
                        </div>
                        <div className="h-1.5 rounded-full bg-white/10 overflow-hidden">
                          <div
                            className="h-full bg-gradient-to-r from-amber-400 to-amber-200 transition-all"
                            style={{ width: `${Math.max(4, dlPct)}%` }}
                          />
                        </div>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* Footer */}
        <footer className="px-5 py-3 border-t border-white/10 bg-zinc-900/75 flex flex-wrap items-center justify-between gap-3">
          <div className="text-xs text-zinc-400">
            {running ? (
              paused ? (
                "Queue paused — click Resume to continue."
              ) : (
                "Running automated batch download & install…"
              )
            ) : counts.queued > 0 ? (
              <>
                <strong className="text-zinc-100">{counts.queued}</strong> mod
                {counts.queued === 1 ? "" : "s"} ready to download &amp; install
              </>
            ) : counts.installed > 0 ? (
              <span className="text-emerald-300">
                All done — {counts.installed} mod{counts.installed === 1 ? "" : "s"} installed ✓
              </span>
            ) : (
              "Add mods from the Mod Browser or a Collection to batch-install."
            )}
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="h-9 rounded-xl border border-white/10 bg-white/[.04] hover:bg-white/[.09] px-3.5 text-xs text-zinc-300"
            >
              {running ? "Minimize (Keep Running)" : "Close"}
            </button>

            {running ? (
              <button
                type="button"
                onClick={onTogglePause}
                className="inline-flex h-9 items-center gap-1.5 rounded-xl bg-amber-400 hover:bg-amber-300 text-zinc-950 font-semibold px-4 text-xs"
              >
                {paused ? (
                  <>
                    <Play size={13} /> Resume Queue
                  </>
                ) : (
                  <>
                    <Pause size={13} /> Pause Queue
                  </>
                )}
              </button>
            ) : (
              <button
                type="button"
                disabled={
                  counts.queued === 0 || Boolean(preflight && !preflight.ok)
                }
                onClick={onStart}
                className="inline-flex h-9 items-center gap-1.5 rounded-xl bg-amber-400 hover:bg-amber-300 text-zinc-950 font-semibold px-4 text-xs disabled:opacity-40"
              >
                <Play size={13} /> Start Download Queue ({counts.queued})
              </button>
            )}
          </div>
        </footer>
      </div>
    </TopModalDialog>
  );
}
