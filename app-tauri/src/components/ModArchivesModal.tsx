import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import {
  Archive,
  ArchiveRestore,
  Clock,
  Loader2,
  Plus,
  RefreshCw,
  Trash2,
  X,
} from "lucide-react";
import {
  clearModRestoredArchive,
  getRestoredArchiveInfo,
  markModRestoredFromArchive,
  setArchiveBeforeUpdate,
  setScopeAutoUpdate,
  useAutoUpdatePolicy,
  type ModVersionArchive,
  type RestoredArchiveResult,
} from "../lib/autoUpdatePolicy";
import { formatModTimestamp } from "../lib/modUpdates";
import { formatBytes } from "../lib/tauri";
import { confirm } from "./ConfirmationDialog";
import { TopModalDialog } from "./TopModalDialog";
import { UpdateChannelQuickSelect } from "./UpdateChannelSettings";

export interface ArchiveTarget {
  modKey: string;
  modName: string;
  lane: string;
  path: string;
  version?: string | null;
  manifestArchived?: { version?: string | null; archivedAt?: string | null; restoredAt?: string | null } | null;
}

export function ModArchivesModal({
  target,
  onClose,
  onRestored,
}: {
  target: ArchiveTarget | null;
  onClose: () => void;
  onRestored: (res: RestoredArchiveResult) => void;
}) {
  const policy = useAutoUpdatePolicy();
  const [archives, setArchives] = useState<ModVersionArchive[]>([]);
  const [loading, setLoading] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");

  async function loadList() {
    if (!target) return;
    setLoading(true);
    setError("");
    try {
      const list = await invoke<ModVersionArchive[]>("list_mod_version_archives", {
        targetPath: target.path,
        modName: target.modName,
      });
      setArchives(list);
    } catch (e) {
      setError(String(e));
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    if (target) {
      setStatus("");
      setError("");
      void loadList();
    }
  }, [target?.path, target?.modName]);

  if (!target) return null;

  const restoredInfo = getRestoredArchiveInfo(policy, target.modKey, target.manifestArchived);

  async function handleArchiveNow() {
    if (!target || creating) return;
    setCreating(true);
    setError("");
    setStatus("");
    try {
      const created = await invoke<ModVersionArchive>("archive_mod_version", {
        targetPath: target.path,
        modName: target.modName,
        lane: target.lane,
        version: target.version || null,
        keepMax: policy.maxArchivesPerMod,
      });
      setStatus(`Saved snapshot v${created.version} (${formatBytes(created.sizeBytes)}).`);
      await loadList();
    } catch (e) {
      setError(String(e));
    } finally {
      setCreating(false);
    }
  }

  async function handleRestore(arch: ModVersionArchive) {
    if (!target || busyId) return;
    if (
      !(await confirm(
        `Restore “${target.modName}” to archived version v${arch.version} (saved ${formatModTimestamp(arch.archivedAt)})?\n\nThis mod will be marked in orange as an archived version in your load order and paused from auto-updates until you update it again.`,
        {
          title: `Restore archived v${arch.version}?`,
          kind: "warning",
          okLabel: `Restore v${arch.version}`,
        }
      ))
    ) {
      return;
    }
    setBusyId(arch.id);
    setError("");
    setStatus("");
    try {
      const res = await invoke<RestoredArchiveResult>("restore_mod_version_archive", {
        archiveId: arch.id,
        targetPath: target.path,
      });
      markModRestoredFromArchive(target.modKey, {
        version: res.version,
        archivedAt: res.archivedAt,
        restoredAt: res.restoredAt,
        archiveId: res.archiveId,
      });
      onRestored(res);
      onClose();
    } catch (e) {
      setError(String(e));
    } finally {
      setBusyId(null);
    }
  }

  async function handleDelete(arch: ModVersionArchive) {
    if (busyId) return;
    setBusyId(arch.id);
    setError("");
    try {
      await invoke("delete_mod_version_archive", { archiveId: arch.id });
      setArchives((prev) => prev.filter((a) => a.id !== arch.id));
      setStatus(`Deleted archived v${arch.version}.`);
    } catch (e) {
      setError(String(e));
    } finally {
      setBusyId(null);
    }
  }

  return (
    <TopModalDialog
      ariaLabel={`Version archives for ${target.modName}`}
      onClose={() => {
        if (!busyId && !creating) onClose();
      }}
      busy={Boolean(busyId || creating)}
      widthClass="w-[min(36rem,94vw)]"
    >
      <section className="w-full max-h-[85vh] flex flex-col rounded-2xl border border-white/15 bg-[#13141a] shadow-2xl overflow-hidden text-xs text-zinc-200">
        <header className="px-5 py-4 border-b border-white/10 flex items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <ArchiveRestore size={17} className="text-orange-300 shrink-0" />
              <h2 className="text-base font-semibold text-white truncate">
                Version Archives · {target.modName}
              </h2>
            </div>
            <p className="text-zinc-400 mt-1">
              Snapshot the current copy or revert to a previously archived version. Restored versions are highlighted in orange in your load order.
            </p>
          </div>
          <button
            type="button"
            disabled={Boolean(busyId || creating)}
            aria-label="Close"
            onClick={onClose}
            className="p-1 rounded hover:bg-white/10 text-zinc-400 hover:text-white"
          >
            <X size={16} />
          </button>
        </header>

        <div className="min-h-0 overflow-y-auto p-5 space-y-4">
          {restoredInfo && (
            <div className="rounded-xl border border-orange-400/45 bg-orange-500/12 p-3 flex flex-wrap items-center justify-between gap-2">
              <div className="min-w-0 flex-1 space-y-0.5">
                <div className="font-semibold text-orange-200 flex items-center gap-1.5">
                  <ArchiveRestore size={13} />
                  Currently running archived version v{restoredInfo.version.replace(/^v/i, "")}
                </div>
                <p className="text-[11px] text-orange-200/80">
                  Restored {formatModTimestamp(restoredInfo.restoredAt) || "recently"} · Auto-updates are paused so this rollback stays intact.
                </p>
              </div>
              <button
                type="button"
                onClick={() => {
                  clearModRestoredArchive(target.modKey);
                  setStatus("Cleared local archived pin (update to latest to clear manifest badge).");
                }}
                className="inline-flex h-7 items-center rounded-md border border-orange-400/35 px-2 text-[11px] text-orange-100 hover:bg-orange-500/20 shrink-0"
              >
                Unpin auto-update
              </button>
            </div>
          )}

          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="text-zinc-400">
              Current on disk: <strong className="text-zinc-100">{target.version ? `v${target.version.replace(/^v/i, "")}` : "Unknown version"}</strong> ({target.lane})
            </div>
            <button
              type="button"
              disabled={creating || Boolean(busyId)}
              onClick={() => void handleArchiveNow()}
              className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-amber-300/40 bg-amber-400/15 hover:bg-amber-400/25 px-3 text-xs font-semibold text-amber-100 disabled:opacity-50 transition-colors"
            >
              {creating ? <Loader2 size={13} className="animate-spin" /> : <Plus size={13} />}
              Archive current copy
            </button>
          </div>

          {status && <p role="status" className="text-emerald-300">{status}</p>}
          {error && <p role="alert" className="text-rose-300 break-words">{error}</p>}

          {loading ? (
            <p className="text-zinc-400 flex items-center gap-2 py-6 justify-center">
              <Loader2 size={14} className="animate-spin" /> Loading saved archives…
            </p>
          ) : archives.length === 0 ? (
            <div className="rounded-xl border border-dashed border-white/10 p-6 text-center text-zinc-400 space-y-1">
              <Archive size={20} className="mx-auto text-zinc-500" />
              <p>No archived versions saved for this mod yet.</p>
              <p className="text-[11px] text-zinc-500">
                Click <strong>Archive current copy</strong> above or turn on <strong>Archive before updating</strong> to save automatic rollback snapshots.
              </p>
            </div>
          ) : (
            <ul className="divide-y divide-white/[.07] rounded-xl border border-white/10 bg-black/25">
              {archives.map((arch) => (
                <li
                  key={arch.id}
                  className="px-3 py-2.5 flex items-center justify-between gap-3"
                >
                  <div className="min-w-0 flex-1 space-y-0.5">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="font-semibold text-zinc-100">
                        v{arch.version.replace(/^v/i, "")}
                      </span>
                      <span className="text-[11px] text-zinc-400">
                        {formatBytes(arch.sizeBytes)}
                      </span>
                    </div>
                    <div className="text-[11px] text-zinc-400 flex items-center gap-1">
                      <Clock size={10.5} />
                      <span>Archived {formatModTimestamp(arch.archivedAt)}</span>
                    </div>
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    <button
                      type="button"
                      disabled={Boolean(busyId || creating)}
                      onClick={() => void handleRestore(arch)}
                      className="inline-flex h-7 items-center gap-1 rounded-md border border-orange-400/40 bg-orange-500/15 hover:bg-orange-500/25 px-2.5 text-[11px] font-semibold text-orange-200 disabled:opacity-50 transition-colors"
                    >
                      {busyId === arch.id ? (
                        <Loader2 size={11} className="animate-spin" />
                      ) : (
                        <ArchiveRestore size={11} />
                      )}
                      Restore
                    </button>
                    <button
                      type="button"
                      disabled={Boolean(busyId || creating)}
                      onClick={() => void handleDelete(arch)}
                      title="Delete saved archive"
                      aria-label={`Delete archive v${arch.version}`}
                      className="p-1.5 rounded-md text-zinc-400 hover:text-rose-300 hover:bg-rose-500/15 disabled:opacity-40"
                    >
                      <Trash2 size={12.5} />
                    </button>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </div>

        <footer className="px-5 py-3 border-t border-white/10 flex justify-end bg-black/20">
          <button
            type="button"
            disabled={Boolean(busyId || creating)}
            onClick={onClose}
            className="inline-flex h-8 items-center rounded-lg border border-white/10 px-3 text-xs text-zinc-300 hover:bg-white/5"
          >
            Close
          </button>
        </footer>
      </section>
    </TopModalDialog>
  );
}

/**
 * Compact inline toggle pair ("Always Keep Updated" + "Archive before update" subsetting)
 * rendered uniformly in Installed Mods, Profiles, and Server Load Order bars.
 */
export function AutoUpdatePolicyBar({ scopeId }: { scopeId: string }) {
  const policy = useAutoUpdatePolicy();
  const keepUpdated = Boolean(policy.scopeAutoUpdate[scopeId]);
  return (
    <div className="inline-flex flex-wrap items-center gap-2">
      <button
        type="button"
        role="switch"
        aria-checked={keepUpdated}
        onClick={() => setScopeAutoUpdate(scopeId, !keepUpdated)}
        title="Automatically feed updates for this load order into the Download Queue while Sync is running (asks for confirmation on app restart)"
        className={
          "inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-[11px] font-medium transition-colors " +
          (keepUpdated
            ? "border-emerald-400/40 bg-emerald-500/15 text-emerald-200"
            : "border-white/10 bg-white/[.03] text-zinc-300 hover:bg-white/[.07]")
        }
      >
        <RefreshCw size={11.5} className={keepUpdated ? "text-emerald-300" : "text-zinc-400"} />
        <span>Always Keep Updated</span>
        <span
          className={
            "w-6 h-3.5 rounded-full flex items-center px-0.5 transition-colors " +
            (keepUpdated ? "bg-emerald-400/35 justify-end" : "bg-white/10 justify-start")
          }
        >
          <span
            className={
              "w-2.5 h-2.5 rounded-full " +
              (keepUpdated ? "bg-emerald-300" : "bg-zinc-400")
            }
          />
        </span>
      </button>

      <button
        type="button"
        role="switch"
        aria-checked={policy.archiveBeforeUpdate}
        onClick={() => setArchiveBeforeUpdate(!policy.archiveBeforeUpdate)}
        title="Save a revertible ZIP snapshot of each mod before updating it so you can restore previous versions anytime"
        className={
          "inline-flex items-center gap-1.5 rounded-lg border px-2 py-1 text-[11px] font-medium transition-colors " +
          (policy.archiveBeforeUpdate
            ? "border-orange-400/35 bg-orange-500/12 text-orange-200"
            : "border-white/10 bg-white/[.03] text-zinc-400 hover:text-zinc-200")
        }
      >
        <Archive size={11.5} className={policy.archiveBeforeUpdate ? "text-orange-300" : "text-zinc-500"} />
        <span>Archive before update</span>
      </button>

      <UpdateChannelQuickSelect />
    </div>
  );
}
