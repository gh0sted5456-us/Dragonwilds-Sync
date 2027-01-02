import { useEffect, useRef, useState } from "react";
import { Download, FolderArchive, PackageCheck, X } from "lucide-react";
import { formatBytes } from "../lib/tauri";
import type { DownloadProgressEvent } from "../types";

interface SpeedSample {
  ts: number;
  bytes: number;
}

function formatEta(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 1) return "< 1s left";
  const rounded = Math.ceil(seconds);
  if (rounded < 60) return `~${rounded}s left`;
  const mins = Math.floor(rounded / 60);
  const secs = rounded % 60;
  return secs > 0 ? `~${mins}m ${secs}s left` : `~${mins}m left`;
}

function computePercent(ev: DownloadProgressEvent): number | null {
  if (ev.totalBytes && ev.totalBytes > 0) {
    return Math.min(100, Math.max(0, (ev.downloadedBytes / ev.totalBytes) * 100));
  }
  if (ev.totalFiles && ev.totalFiles > 0 && typeof ev.filesDone === "number") {
    return Math.min(100, Math.max(0, (ev.filesDone / ev.totalFiles) * 100));
  }
  return null;
}

export function useTransferMetrics(progress: DownloadProgressEvent | null) {
  const samplesRef = useRef<SpeedSample[]>([]);
  const stageKeyRef = useRef<string>("");
  const [speedBps, setSpeedBps] = useState<number>(0);

  useEffect(() => {
    if (!progress || progress.status === "completed") {
      samplesRef.current = [];
      stageKeyRef.current = "";
      setSpeedBps(0);
      return;
    }

    const now = performance.now();
    const key = `${progress.status}|${progress.modId}|${progress.fileId}|${progress.fileName}`;
    if (stageKeyRef.current !== key || progress.downloadedBytes < (samplesRef.current[samplesRef.current.length - 1]?.bytes ?? 0)) {
      stageKeyRef.current = key;
      samplesRef.current = [{ ts: now, bytes: progress.downloadedBytes }];
      setSpeedBps(0);
      return;
    }

    const list = samplesRef.current;
    list.push({ ts: now, bytes: progress.downloadedBytes });
    // Keep a ~3 second sliding window for smooth speed + ETA
    const cutoff = now - 3200;
    while (list.length > 2 && list[0].ts < cutoff) {
      list.shift();
    }
    const oldest = list[0];
    const dtSec = (now - oldest.ts) / 1000;
    const dBytes = progress.downloadedBytes - oldest.bytes;
    if (dtSec >= 0.25 && dBytes > 0) {
      setSpeedBps(dBytes / dtSec);
    }
  }, [progress]);

  const percent = progress ? computePercent(progress) : null;
  const etaSec =
    progress?.totalBytes &&
    progress.totalBytes > progress.downloadedBytes &&
    speedBps > 1024
      ? (progress.totalBytes - progress.downloadedBytes) / speedBps
      : null;

  return { percent, speedBps, etaSec };
}

export function ModTransferBar({
  progress,
  hasToastAbove = false,
  onDismiss,
}: {
  progress: DownloadProgressEvent | null;
  hasToastAbove?: boolean;
  onDismiss?: () => void;
}) {
  const { percent, speedBps, etaSec } = useTransferMetrics(progress);

  if (!progress || progress.status === "completed") return null;

  const stage = progress.status;
  const isExtract = stage === "extracting";
  const isInstall = stage === "installing";

  const stageLabel = isInstall
    ? "Installing"
    : isExtract
    ? "Extracting"
    : "Downloading";

  const accent = isInstall
    ? {
        border: "border-emerald-400/35",
        badge: "bg-emerald-500/15 text-emerald-200 border-emerald-400/30",
        bar: "bg-gradient-to-r from-emerald-500 to-teal-300",
        text: "text-emerald-200",
      }
    : isExtract
    ? {
        border: "border-sky-400/35",
        badge: "bg-sky-500/15 text-sky-200 border-sky-400/30",
        bar: "bg-gradient-to-r from-sky-500 to-cyan-300",
        text: "text-sky-200",
      }
    : {
        border: "border-amber-400/40",
        badge: "bg-amber-500/15 text-amber-200 border-amber-400/30",
        bar: "bg-gradient-to-r from-amber-500 to-yellow-300",
        text: "text-amber-200",
      };

  const Icon = isInstall
    ? PackageCheck
    : isExtract
    ? FolderArchive
    : Download;

  const pctText = percent !== null ? `${Math.round(percent)}%` : null;
  const bytesText =
    progress.totalBytes && progress.totalBytes > 0
      ? `${formatBytes(progress.downloadedBytes)} / ${formatBytes(progress.totalBytes)}`
      : progress.downloadedBytes > 0
      ? formatBytes(progress.downloadedBytes)
      : null;
  const filesText =
    typeof progress.filesDone === "number"
      ? progress.totalFiles && progress.totalFiles > 0
        ? `${progress.filesDone} / ${progress.totalFiles} files`
        : `${progress.filesDone} files`
      : null;

  return (
    <div
      role="status"
      aria-live="polite"
      className={`fixed right-5 z-[60] w-[min(420px,calc(100vw-2.5rem))] rounded-xl border ${accent.border} bg-[#12131a]/95 backdrop-blur-md shadow-2xl px-4 py-3 space-y-2 transition-all ${
        hasToastAbove ? "bottom-20" : "bottom-4"
      }`}
    >
      <div className="flex items-center justify-between gap-2.5 text-xs">
        <div className="flex items-center gap-2 min-w-0">
          <span
            className={`inline-flex items-center gap-1 rounded-md border px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide shrink-0 ${accent.badge}`}
          >
            <Icon className="w-3 h-3" />
            {stageLabel}
          </span>
          <span className="font-semibold text-zinc-100 truncate">
            {progress.fileName || "Mod archive"}
          </span>
        </div>
        <div className="flex items-center gap-1.5 shrink-0">
          {pctText && (
            <span className={`font-mono font-semibold tabular-nums ${accent.text}`}>
              {pctText}
            </span>
          )}
          {onDismiss && (
            <button
              type="button"
              onClick={onDismiss}
              title="Dismiss transfer bar"
              aria-label="Dismiss transfer bar"
              className="p-0.5 rounded text-zinc-500 hover:text-zinc-200 hover:bg-white/10 transition-colors"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      </div>

      {/* Progress Track */}
      <div className="w-full h-2 rounded-full bg-white/[0.08] overflow-hidden">
        {percent !== null ? (
          <div
            className={`h-full rounded-full ${accent.bar} transition-[width] duration-150 ease-out`}
            style={{ width: `${Math.max(2, percent)}%` }}
          />
        ) : (
          <div
            className={`h-full w-2/5 rounded-full ${accent.bar} animate-pulse`}
          />
        )}
      </div>

      {/* Transfer Telemetry Row */}
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-0.5 text-[11px] text-zinc-400 tabular-nums">
        <div className="flex items-center gap-2 min-w-0">
          {progress.provider && (
            <span className="text-zinc-300 font-medium">{progress.provider}</span>
          )}
          {bytesText && <span>{bytesText}</span>}
          {filesText && <span>· {filesText}</span>}
        </div>
        <div className="flex items-center gap-2 shrink-0">
          {speedBps >= 1024 && (
            <span className="text-zinc-300">{formatBytes(speedBps)}/s</span>
          )}
          {etaSec !== null && <span>{formatEta(etaSec)}</span>}
        </div>
      </div>

      {progress.currentFile && (
        <div className="text-[10.5px] font-mono text-zinc-500 truncate">
          {progress.currentFile}
        </div>
      )}
    </div>
  );
}
