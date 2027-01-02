import { useCallback, useEffect, useMemo, useState } from "react";
import { revealItemInDir } from "@tauri-apps/plugin-opener";
import {
  Archive,
  CheckCircle2,
  Database,
  FolderOpen,
  Globe,
  HardDrive,
  Loader2,
  Puzzle,
  RefreshCw,
  RotateCcw,
  Save,
  Search,
  ShieldCheck,
  Sparkles,
  Trash2,
  User,
} from "lucide-react";
import { api, formatBytes } from "../lib/tauri";
import { confirm } from "./ConfirmationDialog";
import type { RsSavesBackupRecord, RsSavesStatus } from "../types";

interface RsSavesPanelProps {
  onOpenCleanSave: (path: string) => void;
  onOpenFrameworks?: () => void;
  onNotify: (msg: string) => void;
}

export function RsSavesPanel({
  onOpenCleanSave,
  onOpenFrameworks,
  onNotify,
}: RsSavesPanelProps) {
  const [status, setStatus] = useState<RsSavesStatus | null>(null);
  const [backups, setBackups] = useState<RsSavesBackupRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [filter, setFilter] = useState("");
  const [kindFilter, setKindFilter] = useState<"all" | "character" | "world" | "vault_backup">("all");
  const [selectedBackupIds, setSelectedBackupIds] = useState<string[]>([]);
  const [selectedEntryPaths, setSelectedEntryPaths] = useState<string[]>([]);
  const [backupLabel, setBackupLabel] = useState("rssaves_snapshot");
  const [feedback, setFeedback] = useState("");
  const [error, setError] = useState("");

  const refresh = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const [st, bks] = await Promise.all([
        api.rssavesStatus(),
        api.rssavesListBackups(),
      ]);
      setStatus(st);
      setBackups(bks);
      setSelectedBackupIds((prev) => prev.filter((id) => bks.some((b) => b.id === id)));
      const entryPaths = new Set((st?.entries ?? []).map((e) => e.path));
      setSelectedEntryPaths((prev) => prev.filter((p) => entryPaths.has(p)));
    } catch (e) {
      setError(String(e));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  useEffect(() => {
    const onFw = () => void refresh();
    window.addEventListener("sync-frameworks-changed", onFw);
    return () => window.removeEventListener("sync-frameworks-changed", onFw);
  }, [refresh]);

  const filteredEntries = useMemo(() => {
    const rows = status?.entries ?? [];
    const q = filter.trim().toLowerCase();
    return rows.filter((e) => {
      if (kindFilter !== "all" && e.kind !== kindFilter) return false;
      if (!q) return true;
      return [e.name, e.kind, e.note ?? "", e.path]
        .join(" ")
        .toLowerCase()
        .includes(q);
    });
  }, [status, filter, kindFilter]);

  async function handleBackup() {
    if (busy) return;
    setBusy(true);
    setFeedback("");
    setError("");
    try {
      const rec = await api.rssavesBackup(backupLabel.trim() || "rssaves_snapshot");
      await refresh();
      const msg = `Backed up ${rec.fileCount} RSSaves file${rec.fileCount === 1 ? "" : "s"} (${formatBytes(rec.sizeBytes)}).`;
      setFeedback(msg);
      onNotify(msg);
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }

  async function handleRestore(b: RsSavesBackupRecord) {
    const ok = await confirm(
      `Restore RSSaves snapshot "${b.label}" (${b.fileCount} files)?\n\nSync will create a safety backup of your current RSSaves folder first. Close the game before restoring.`,
      {
        title: "Restore RSSaves Snapshot?",
        kind: "warning",
        okLabel: "Restore Snapshot",
        cancelLabel: "Cancel",
      }
    );
    if (!ok) return;
    setBusy(true);
    setError("");
    try {
      const count = await api.rssavesRestoreBackup(b.id);
      await refresh();
      const msg = `Restored ${count} RSSaves file${count === 1 ? "" : "s"} (safety backup created).`;
      setFeedback(msg);
      onNotify(msg);
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }

  async function handleDeleteBackup(b: RsSavesBackupRecord) {
    const ok = await confirm(
      `Delete RSSaves backup "${b.label}" (${formatBytes(b.sizeBytes)})? Your live RSSaves files stay untouched.`,
      {
        title: "Delete RSSaves Backup?",
        kind: "warning",
        okLabel: "Delete Backup",
        cancelLabel: "Cancel",
      }
    );
    if (!ok) return;
    setBusy(true);
    try {
      await api.rssavesDeleteBackup(b.id);
      await refresh();
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }

  async function handleBulkDeleteBackups() {
    if (!selectedBackupIds.length || busy) return;
    const ok = await confirm(
      `Delete ${selectedBackupIds.length} selected RSSaves snapshot${selectedBackupIds.length === 1 ? "" : "s"}? Your live RSSaves files stay untouched.`,
      {
        title: `Delete ${selectedBackupIds.length} RSSaves Snapshot${selectedBackupIds.length === 1 ? "" : "s"}?`,
        kind: "warning",
        okLabel: `Delete (${selectedBackupIds.length})`,
        cancelLabel: "Cancel",
      }
    );
    if (!ok) return;
    setBusy(true);
    setError("");
    try {
      for (const id of selectedBackupIds) {
        await api.rssavesDeleteBackup(id);
      }
      const msg = `Deleted ${selectedBackupIds.length} RSSaves snapshot${selectedBackupIds.length === 1 ? "" : "s"}.`;
      setSelectedBackupIds([]);
      await refresh();
      setFeedback(msg);
      onNotify(msg);
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }

  async function handleDeleteEntry(entry: { name: string; path: string; sizeBytes: number; kind: string }) {
    const kindLabel =
      entry.kind === "vault_backup"
        ? "RSSaves vault backup"
        : entry.kind === "world"
          ? "RSSaves world sidecar"
          : "RSSaves character sidecar";
    const ok = await confirm(
      `Permanently delete ${kindLabel} "${entry.name}" (${formatBytes(entry.sizeBytes)})?`,
      {
        title: "Delete RSSaves File?",
        kind: "warning",
        okLabel: "Delete",
        cancelLabel: "Cancel",
      }
    );
    if (!ok) return;
    setBusy(true);
    setError("");
    try {
      await api.rssavesDeleteEntry(entry.path);
      await refresh();
      const msg = `Deleted ${entry.name}.`;
      setFeedback(msg);
      onNotify(msg);
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }

  async function handleBulkDeleteEntries() {
    if (!selectedEntryPaths.length || busy) return;
    const ok = await confirm(
      `Permanently delete ${selectedEntryPaths.length} selected RSSaves file${selectedEntryPaths.length === 1 ? "" : "s"}?`,
      {
        title: `Delete ${selectedEntryPaths.length} RSSaves File${selectedEntryPaths.length === 1 ? "" : "s"}?`,
        kind: "warning",
        okLabel: `Delete (${selectedEntryPaths.length})`,
        cancelLabel: "Cancel",
      }
    );
    if (!ok) return;
    setBusy(true);
    setError("");
    try {
      const deleted = await api.rssavesDeleteEntries(selectedEntryPaths);
      setSelectedEntryPaths([]);
      await refresh();
      const msg = `Deleted ${deleted} RSSaves file${deleted === 1 ? "" : "s"}.`;
      setFeedback(msg);
      onNotify(msg);
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }

  if (loading && !status) {
    return (
      <div className="rounded-xl border border-white/10 bg-zinc-900/50 p-6 flex items-center gap-2 text-xs text-zinc-400">
        <Loader2 size={15} className="animate-spin text-amber-300" />
        Scanning RuneSchema &amp; RSSaves data…
      </div>
    );
  }

  return (
    <div className="space-y-4 text-xs">
      {/* Status Hero */}
      <section className="rounded-xl border border-white/10 bg-zinc-900/60 p-4 space-y-3">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex items-start gap-3">
            <div
              className={`w-10 h-10 rounded-xl border flex items-center justify-center shrink-0 ${
                status?.runeschemaInstalled
                  ? "border-emerald-400/35 bg-emerald-500/10 text-emerald-300"
                  : "border-white/10 bg-white/[.04] text-zinc-400"
              }`}
            >
              <Database size={18} />
            </div>
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="text-sm font-semibold text-zinc-100">
                  RSSaves (RuneSchema Save Extensions)
                </h2>
                {status?.runeschemaInstalled ? (
                  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10.5px] font-medium bg-emerald-500/15 text-emerald-200 border border-emerald-400/30">
                    <CheckCircle2 size={11} /> RuneSchema
                    {status.runeschemaVersion ? ` v${status.runeschemaVersion}` : " Active"}
                  </span>
                ) : (
                  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10.5px] font-medium bg-white/[.06] text-zinc-400 border border-white/10">
                    RuneSchema not installed (optional)
                  </span>
                )}
                {status?.rssavesPluginInstalled && (
                  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10.5px] font-medium bg-amber-400/15 text-amber-200 border border-amber-300/30">
                    <Puzzle size={11} /> RSSaves Plugin
                    {status.rssavesVersion ? ` v${status.rssavesVersion}` : ""}
                  </span>
                )}
              </div>
              <p className="text-[11px] text-zinc-400 mt-1 leading-relaxed">
                Inspect and back up RuneSchema&apos;s extended mod save database, character &amp; world sidecar files, Recovery Vault, and attribution catalogs.
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {status?.dataDir && (
              <button
                type="button"
                onClick={() => void revealItemInDir(status.dataDir!)}
                className="inline-flex items-center gap-1.5 rounded-lg border border-white/10 bg-white/[.04] hover:bg-white/[.09] px-3 py-1.5 text-zinc-200"
              >
                <FolderOpen size={13} /> Open Folder
              </button>
            )}
            {!status?.runeschemaInstalled && onOpenFrameworks && (
              <button
                type="button"
                onClick={onOpenFrameworks}
                className="inline-flex items-center gap-1.5 rounded-lg border border-amber-300/35 bg-amber-400/15 hover:bg-amber-400/25 px-3 py-1.5 font-medium text-amber-100"
              >
                <Puzzle size={13} /> Manage Core Frameworks
              </button>
            )}
            <button
              type="button"
              disabled={loading || busy}
              onClick={() => void refresh()}
              className="inline-flex items-center gap-1.5 rounded-lg border border-white/10 bg-white/[.04] hover:bg-white/[.09] px-3 py-1.5 text-zinc-200 disabled:opacity-45"
            >
              <RefreshCw size={13} className={loading ? "animate-spin" : ""} /> Rescan
            </button>
          </div>
        </div>

        {/* Metric Tiles */}
        {status?.dataDir ? (
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 pt-1">
            <div className="rounded-lg border border-white/[.07] bg-black/25 p-2.5">
              <div className="text-[10.5px] text-zinc-500">SQLite Stores</div>
              <div className="text-xs font-semibold text-zinc-100 mt-0.5">
                {status.sqlitePresent ? `RSSaves (${formatBytes(status.sqliteBytes)})` : "None"}
              </div>
              {status.wingdkSqlitePresent && (
                <div className="text-[10px] text-emerald-300/90 mt-0.5">
                  + WinGDK Native ({formatBytes(status.wingdkSqliteBytes)})
                </div>
              )}
            </div>
            <div className="rounded-lg border border-white/[.07] bg-black/25 p-2.5">
              <div className="text-[10.5px] text-zinc-500">Sidecars</div>
              <div className="text-xs font-semibold text-zinc-100 mt-0.5">
                {status.characterSidecarCount} Characters · {status.worldSidecarCount} Worlds
              </div>
              <div className="text-[10px] text-zinc-400 mt-0.5">
                Total store: {formatBytes(status.totalBytes)}
              </div>
            </div>
            <div className="rounded-lg border border-white/[.07] bg-black/25 p-2.5">
              <div className="text-[10.5px] text-zinc-500">Recovery Vault</div>
              <div className="text-xs font-semibold text-zinc-100 mt-0.5">
                {status.recoveryVaultPresent ? "Active" : "Not created"}
              </div>
              <div className="text-[10px] text-zinc-400 mt-0.5">
                {status.vaultBackupCount} vault backups · {status.previewRecoveryCount} preview
              </div>
            </div>
            <div className="rounded-lg border border-white/[.07] bg-black/25 p-2.5">
              <div className="text-[10.5px] text-zinc-500">Clean Save Catalogs</div>
              <div className="text-xs font-semibold text-zinc-100 mt-0.5 flex items-center gap-1">
                <ShieldCheck size={12} className="text-emerald-300" />
                {status.recoveryCatalogPresent || status.attributionCatalogPresent
                  ? "Linked to Clean Save"
                  : "Pending game run"}
              </div>
              <div className="text-[10px] text-zinc-400 mt-0.5 truncate" title={status.dataDir}>
                {status.dataDir}
              </div>
            </div>
          </div>
        ) : (
          <div className="rounded-lg border border-dashed border-white/10 bg-black/20 p-4 text-zinc-400">
            No RSSaves data folder found on this PC yet. Once optional RuneSchema runs in-game, RSSaves sidecar saves and recovery catalogs appear here automatically.
          </div>
        )}
      </section>

      {feedback && (
        <div role="status" className="rounded-lg border border-emerald-400/30 bg-emerald-500/10 px-3 py-2 text-emerald-200 flex items-center gap-2">
          <CheckCircle2 size={14} /> {feedback}
        </div>
      )}
      {error && (
        <div role="alert" className="rounded-lg border border-rose-400/30 bg-rose-500/10 px-3 py-2 text-rose-200">
          {error}
        </div>
      )}

      {/* Backup & Snapshots */}
      {status?.dataDir && (
        <section className="rounded-xl border border-white/10 bg-zinc-900/55 p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-xs font-semibold text-zinc-100 flex items-center gap-2">
              <HardDrive size={14} className="text-amber-300" />
              RSSaves Snapshots ({backups.length})
            </h3>
            <form
              className="flex items-center gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                void handleBackup();
              }}
            >
              <input
                value={backupLabel}
                onChange={(e) => setBackupLabel(e.target.value)}
                placeholder="Snapshot label…"
                className="rounded-lg border border-white/10 bg-black/35 px-2.5 py-1.5 text-xs text-zinc-100 w-44"
              />
              <button
                type="submit"
                disabled={busy}
                className="inline-flex items-center gap-1.5 rounded-lg border border-amber-300/35 bg-amber-400/15 hover:bg-amber-400/25 px-3 py-1.5 font-semibold text-amber-100 disabled:opacity-45"
              >
                <Save size={13} /> Back up RSSaves
              </button>
            </form>
          </div>

          {backups.length > 0 && (
            <div className="space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-zinc-400">
                <label className="inline-flex items-center gap-1.5 cursor-pointer hover:text-zinc-200">
                  <input
                    type="checkbox"
                    className="accent-amber-400"
                    checked={backups.length > 0 && selectedBackupIds.length === backups.length}
                    onChange={(e) =>
                      setSelectedBackupIds(e.target.checked ? backups.map((b) => b.id) : [])
                    }
                  />
                  Select all snapshots ({backups.length})
                </label>
                {selectedBackupIds.length > 0 && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void handleBulkDeleteBackups()}
                    className="inline-flex items-center gap-1 rounded-md border border-rose-400/35 bg-rose-500/15 hover:bg-rose-500/25 px-2.5 py-1 text-[11px] font-medium text-rose-200 disabled:opacity-45"
                  >
                    <Trash2 size={12} /> Delete selected ({selectedBackupIds.length})
                  </button>
                )}
              </div>
              <div className="divide-y divide-white/[.06] rounded-lg border border-white/[.07] bg-black/20">
                {backups.map((b) => {
                  const checked = selectedBackupIds.includes(b.id);
                  return (
                    <div key={b.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
                      <div className="flex items-center gap-2.5 min-w-0 flex-1">
                        <input
                          type="checkbox"
                          className="accent-amber-400 shrink-0"
                          checked={checked}
                          onChange={(e) =>
                            setSelectedBackupIds((prev) =>
                              e.target.checked
                                ? [...prev, b.id]
                                : prev.filter((id) => id !== b.id)
                            )
                          }
                        />
                        <div className="min-w-0 flex-1">
                          <div className="font-medium text-zinc-100 truncate">{b.label}</div>
                          <div className="text-[10.5px] text-zinc-500">
                            {b.fileCount} files · {formatBytes(b.sizeBytes)} · {b.createdAt.slice(0, 19).replace("T", " ")}
                          </div>
                        </div>
                      </div>
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void handleRestore(b)}
                          className="inline-flex items-center gap-1 rounded-md border border-white/10 bg-white/[.05] hover:bg-white/[.12] px-2.5 py-1 text-[11px] text-amber-200"
                        >
                          <RotateCcw size={12} /> Restore
                        </button>
                        <button
                          type="button"
                          onClick={() => void revealItemInDir(b.archivePath)}
                          title="Show ZIP in Explorer"
                          className="rounded-md border border-white/10 bg-white/[.04] hover:bg-white/[.1] p-1 text-zinc-400 hover:text-zinc-100"
                        >
                          <FolderOpen size={12} />
                        </button>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void handleDeleteBackup(b)}
                          title="Delete snapshot"
                          className="rounded-md border border-white/10 bg-white/[.04] hover:bg-rose-500/20 p-1 text-zinc-400 hover:text-rose-200"
                        >
                          <Trash2 size={12} />
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </section>
      )}

      {/* Sidecar Files Browser */}
      {status?.dataDir && (
        <section className="rounded-xl border border-white/10 bg-zinc-900/55 p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-1.5">
              {(
                [
                  ["all", `All (${status.entries.length})`],
                  ["character", `Characters (${status.characterSidecarCount})`],
                  ["world", `Worlds (${status.worldSidecarCount})`],
                  ["vault_backup", `Vault Backups (${status.vaultBackupCount})`],
                ] as const
              ).map(([id, lbl]) => (
                <button
                  key={id}
                  type="button"
                  onClick={() => setKindFilter(id)}
                  className={`rounded-lg px-2.5 py-1 text-[11px] font-medium border transition-colors ${
                    kindFilter === id
                      ? "border-amber-400/40 bg-amber-400/15 text-amber-200"
                      : "border-white/10 bg-white/[.03] text-zinc-400 hover:text-zinc-100"
                  }`}
                >
                  {lbl}
                </button>
              ))}
            </div>
            <label className="relative">
              <Search size={12} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-zinc-500" />
              <input
                type="search"
                value={filter}
                onChange={(e) => setFilter(e.target.value)}
                placeholder="Filter RSSaves files…"
                className="rounded-lg border border-white/10 bg-black/35 pl-7 pr-2.5 py-1 text-xs text-zinc-100 w-52"
              />
            </label>
          </div>

          {filteredEntries.length > 0 && (
            <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-zinc-400">
              <label className="inline-flex items-center gap-1.5 cursor-pointer hover:text-zinc-200">
                <input
                  type="checkbox"
                  className="accent-amber-400"
                  checked={
                    filteredEntries.length > 0 &&
                    filteredEntries.every((e) => selectedEntryPaths.includes(e.path))
                  }
                  onChange={(e) => {
                    const visiblePaths = filteredEntries.map((x) => x.path);
                    setSelectedEntryPaths((prev) =>
                      e.target.checked
                        ? Array.from(new Set([...prev, ...visiblePaths]))
                        : prev.filter((p) => !visiblePaths.includes(p))
                    );
                  }}
                />
                Select all shown ({filteredEntries.length})
              </label>
              {selectedEntryPaths.length > 0 && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void handleBulkDeleteEntries()}
                  className="inline-flex items-center gap-1 rounded-md border border-rose-400/35 bg-rose-500/15 hover:bg-rose-500/25 px-2.5 py-1 text-[11px] font-medium text-rose-200 disabled:opacity-45"
                >
                  <Trash2 size={12} /> Delete selected ({selectedEntryPaths.length})
                </button>
              )}
            </div>
          )}

          <div className="max-h-[420px] overflow-y-auto divide-y divide-white/[.05] rounded-lg border border-white/[.07] bg-black/20">
            {filteredEntries.map((entry) => {
              const Icon =
                entry.kind === "character"
                  ? User
                  : entry.kind === "world"
                    ? Globe
                    : Archive;
              const checked = selectedEntryPaths.includes(entry.path);
              return (
                <div
                  key={entry.id}
                  className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 hover:bg-white/[.03]"
                >
                  <div className="flex items-center gap-2.5 min-w-0 flex-1">
                    <input
                      type="checkbox"
                      className="accent-amber-400 shrink-0"
                      checked={checked}
                      onChange={(e) =>
                        setSelectedEntryPaths((prev) =>
                          e.target.checked
                            ? [...prev, entry.path]
                            : prev.filter((p) => p !== entry.path)
                        )
                      }
                    />
                    <Icon
                      size={14}
                      className={
                        entry.kind === "character"
                          ? "text-sky-300 shrink-0"
                          : entry.kind === "world"
                            ? "text-emerald-300 shrink-0"
                            : "text-amber-300 shrink-0"
                      }
                    />
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2">
                        <span className="font-medium text-zinc-100 truncate">
                          {entry.name}
                        </span>
                        {entry.sectionCount > 0 && (
                          <span className="rounded px-1.5 py-0.5 text-[10px] bg-amber-400/15 text-amber-200">
                            {entry.sectionCount} mod section{entry.sectionCount === 1 ? "" : "s"}
                          </span>
                        )}
                      </div>
                      <div className="text-[10.5px] text-zinc-500 truncate">
                        {entry.note ? `${entry.note} · ` : ""}
                        {formatBytes(entry.sizeBytes)} · {entry.modifiedAt.slice(0, 19).replace("T", " ")}
                      </div>
                    </div>
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    {entry.kind === "character" && (
                      <button
                        type="button"
                        onClick={() => onOpenCleanSave(entry.path)}
                        className="inline-flex items-center gap-1 rounded-md border border-amber-300/30 bg-amber-400/10 hover:bg-amber-400/20 px-2 py-1 text-[11px] text-amber-200"
                      >
                        <Sparkles size={11} /> Clean Save
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => void revealItemInDir(entry.path)}
                      title="Reveal in Explorer"
                      className="rounded-md border border-white/10 bg-white/[.04] hover:bg-white/[.1] p-1 text-zinc-400 hover:text-zinc-100"
                    >
                      <FolderOpen size={12} />
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void handleDeleteEntry(entry)}
                      title="Delete RSSaves file"
                      className="rounded-md border border-white/10 bg-white/[.04] hover:bg-rose-500/20 p-1 text-zinc-400 hover:text-rose-200 disabled:opacity-45"
                    >
                      <Trash2 size={12} />
                    </button>
                  </div>
                </div>
              );
            })}
            {!filteredEntries.length && (
              <p className="py-8 text-center text-zinc-500">
                No matching RSSaves sidecar files found.
              </p>
            )}
          </div>
        </section>
      )}
    </div>
  );
}
