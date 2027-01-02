import { useCallback, useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { FolderOpen, Loader2, RefreshCw, Trash2 } from "lucide-react";
import { formatModTimestamp } from "../lib/modUpdates";

export interface TrashedManifestSummary {
  fileName: string;
  trashPath: string;
  modName: string;
  folderName: string;
  lane: string;
  version: string | null;
  targetPath: string;
  fileCount: number;
  removedFileCount: number;
  trashedAt: string;
}

export function ManifestTrashCard() {
  const [items, setItems] = useState<TrashedManifestSummary[]>([]);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const list = await invoke<TrashedManifestSummary[]>("list_trashed_manifests");
      setItems(list);
    } catch (e) {
      setError(String(e));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  async function openTrash() {
    setError(null);
    try {
      await invoke<string>("open_manifest_trash_folder");
    } catch (e) {
      setError(String(e));
    }
  }

  async function deleteOne(fileName: string) {
    setBusy(true);
    setError(null);
    setStatus(null);
    try {
      await invoke("delete_trashed_manifest", { fileName });
      await load();
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }

  async function emptyAll() {
    setBusy(true);
    setError(null);
    setStatus(null);
    try {
      const count = await invoke<number>("empty_manifest_trash");
      setStatus(`Emptied ${count} uninstalled manifest${count === 1 ? "" : "s"} from Application Trash.`);
      await load();
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="rounded-xl bg-zinc-950/70 border border-zinc-800 p-4 space-y-3">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <div className="text-sm font-semibold text-zinc-100 flex items-center gap-2">
            <Trash2 className="w-4 h-4 text-amber-400" />
            Application Trash · Uninstalled Mod Manifests
            <span className="rounded-full bg-white/[.08] px-2 py-0.5 text-[10.5px] font-semibold text-zinc-300">
              {items.length}
            </span>
          </div>
          <p className="text-xs text-zinc-400 mt-0.5">
            Every installed mod records its exact file paths in an install manifest. When you uninstall a mod, Sync removes every tracked file and moves the retired manifest here for clean auditing.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-1.5 shrink-0">
          <button
            type="button"
            disabled={loading || busy}
            onClick={() => void load()}
            className="inline-flex h-7 items-center gap-1 rounded-lg border border-white/10 bg-white/[.04] hover:bg-white/[.09] px-2 text-xs text-zinc-300 disabled:opacity-45"
            title="Refresh Application Trash"
          >
            <RefreshCw size={12} className={loading ? "animate-spin" : ""} />
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => void openTrash()}
            className="inline-flex h-7 items-center gap-1.5 rounded-lg border border-white/10 bg-white/[.04] hover:bg-white/[.09] px-2.5 text-xs text-zinc-200"
          >
            <FolderOpen size={12} /> Open Trash
          </button>
          {items.length > 0 && (
            <button
              type="button"
              disabled={busy}
              onClick={() => void emptyAll()}
              className="inline-flex h-7 items-center gap-1.5 rounded-lg border border-rose-400/30 bg-rose-500/10 hover:bg-rose-500/20 px-2.5 text-xs font-medium text-rose-200 disabled:opacity-45"
            >
              {busy ? <Loader2 size={12} className="animate-spin" /> : <Trash2 size={12} />}
              Empty Trash
            </button>
          )}
        </div>
      </div>

      {status && <p role="status" className="text-xs text-emerald-300">{status}</p>}
      {error && <p role="alert" className="text-xs text-rose-300">{error}</p>}

      {items.length === 0 ? (
        <p className="text-xs text-zinc-500">
          Application Trash is empty. Retired manifests appear here after uninstalling mods.
        </p>
      ) : (
        <ul className="divide-y divide-white/[.06] rounded-lg border border-white/10 bg-black/25 max-h-52 overflow-y-auto text-xs">
          {items.slice(0, 30).map((it) => (
            <li
              key={it.fileName}
              className="px-3 py-2 flex items-center justify-between gap-2"
            >
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="font-medium text-zinc-100 truncate">
                    {it.modName}
                  </span>
                  <span className="rounded bg-white/[.07] px-1.5 py-0.5 text-[10px] text-zinc-300">
                    {it.lane}
                  </span>
                  {it.version && (
                    <span className="text-[10.5px] font-mono text-zinc-400">
                      v{it.version.replace(/^v/i, "")}
                    </span>
                  )}
                </div>
                <div className="text-[11px] text-zinc-400 truncate">
                  {it.removedFileCount} file{it.removedFileCount === 1 ? "" : "s"} cleaned ·{" "}
                  {formatModTimestamp(it.trashedAt) || it.trashedAt}
                </div>
              </div>
              <button
                type="button"
                disabled={busy}
                onClick={() => void deleteOne(it.fileName)}
                title="Permanently delete this trashed manifest"
                className="p-1.5 rounded text-zinc-400 hover:bg-rose-500/15 hover:text-rose-200 shrink-0"
              >
                <Trash2 size={12.5} />
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
