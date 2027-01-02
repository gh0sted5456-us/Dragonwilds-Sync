import { useState } from "react";
import {
  Archive,
  ArrowRight,
  Download,
  RefreshCw,
  ShieldCheck,
  X,
} from "lucide-react";
import { formatModTimestamp, formatUpdateTimeDelta, type ModUpdate } from "../lib/modUpdates";
import { formatBytes } from "../lib/tauri";
import {
  setArchiveBeforeUpdate,
  useAutoUpdatePolicy,
} from "../lib/autoUpdatePolicy";
import { TopModalDialog } from "./TopModalDialog";

export interface StartupUpdateCandidate {
  key: string;
  update: ModUpdate;
  autoUpdateEnabled: boolean;
}

export function StartupUpdatesModal({
  open,
  candidates,
  onConfirm,
  onDismiss,
}: {
  open: boolean;
  candidates: StartupUpdateCandidate[];
  onConfirm: (selected: ModUpdate[]) => void;
  onDismiss: () => void;
}) {
  const policy = useAutoUpdatePolicy();
  const [selectedKeys, setSelectedKeys] = useState<Record<string, boolean>>(() => {
    const init: Record<string, boolean> = {};
    for (const c of candidates) {
      init[c.key] = true;
    }
    return init;
  });

  if (!open || candidates.length === 0) return null;

  const chosen = candidates.filter((c) => selectedKeys[c.key] !== false);

  return (
    <TopModalDialog
      ariaLabel="Available updates on startup"
      onClose={onDismiss}
      widthClass="w-[min(38rem,94vw)]"
    >
      <section className="w-full max-h-[85vh] flex flex-col rounded-2xl border border-amber-300/25 bg-[#13141a] shadow-2xl overflow-hidden text-xs text-zinc-200">
        <header className="px-5 py-4 border-b border-white/10 flex items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <RefreshCw size={16} className="text-amber-300 shrink-0" />
              <h2 className="text-base font-semibold text-white">
                Updates Ready ({candidates.length})
              </h2>
            </div>
            <p className="text-zinc-400 mt-1">
              Confirm which updates to send to the Download Queue after startup. While Sync stays open, future updates for opted-in mods will queue automatically.
            </p>
          </div>
          <button
            type="button"
            aria-label="Close"
            onClick={onDismiss}
            className="p-1 rounded hover:bg-white/10 text-zinc-400 hover:text-white"
          >
            <X size={16} />
          </button>
        </header>

        <div className="min-h-0 overflow-y-auto p-5 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-white/10 bg-white/[.02] px-3 py-2">
            <label className="inline-flex items-center gap-2 cursor-pointer text-zinc-200">
              <input
                type="checkbox"
                className="accent-amber-400"
                checked={policy.archiveBeforeUpdate}
                onChange={(e) => setArchiveBeforeUpdate(e.target.checked)}
              />
              <Archive size={13} className="text-orange-300 shrink-0" />
              <span className="font-medium">Archive previous version before updating</span>
            </label>
            <span className="text-[11px] text-zinc-400">
              Lets you revert cleanly anytime
            </span>
          </div>

          <ul className="divide-y divide-white/[.07] rounded-xl border border-white/10 bg-black/25">
            {candidates.map((c) => {
              const checked = selectedKeys[c.key] !== false;
              const { installed, file } = c.update;
              const instDate = formatModTimestamp(installed.installedAt);
              const newDate = formatModTimestamp(file.uploadedAt);
              const delta = formatUpdateTimeDelta(installed.installedAt, file.uploadedAt);
              return (
                <li
                  key={c.key}
                  className="px-3 py-2.5 flex items-start gap-2.5 hover:bg-white/[.025]"
                >
                  <input
                    type="checkbox"
                    checked={checked}
                    onChange={(e) =>
                      setSelectedKeys((prev) => ({ ...prev, [c.key]: e.target.checked }))
                    }
                    className="mt-0.5 accent-amber-400 cursor-pointer"
                  />
                  <div className="min-w-0 flex-1 space-y-0.5">
                    <div className="flex items-center gap-1.5 flex-wrap">
                      <span className="font-semibold text-zinc-100 truncate">
                        {installed.name}
                      </span>
                      {c.autoUpdateEnabled && (
                        <span className="inline-flex items-center gap-1 rounded bg-emerald-500/15 border border-emerald-400/30 px-1.5 py-0.2 text-[10px] text-emerald-200">
                          <ShieldCheck size={10} /> Always Updated
                        </span>
                      )}
                      {delta && (
                        <span className="rounded bg-amber-400/15 px-1.5 py-0.2 text-[10px] text-amber-200">
                          {delta}
                        </span>
                      )}
                    </div>
                    <div className="flex items-center gap-1.5 flex-wrap text-[11px] text-zinc-400">
                      <span>
                        v{installed.version.replace(/^v/i, "")}
                        {instDate ? ` (${instDate})` : ""}
                      </span>
                      <ArrowRight size={10} className="text-amber-300 shrink-0" />
                      <span className="text-amber-200 font-medium">
                        v{file.version.replace(/^v/i, "")}
                        {newDate ? ` (${newDate})` : ""}
                      </span>
                      {file.sizeKb > 0 && (
                        <span>· {formatBytes(file.sizeKb * 1024)}</span>
                      )}
                    </div>
                  </div>
                </li>
              );
            })}
          </ul>
        </div>

        <footer className="px-5 py-3.5 border-t border-white/10 flex items-center justify-between gap-2 bg-black/20">
          <button
            type="button"
            onClick={() => {
              const allOn = chosen.length === candidates.length;
              const next: Record<string, boolean> = {};
              for (const c of candidates) next[c.key] = !allOn;
              setSelectedKeys(next);
            }}
            className="text-xs text-zinc-400 hover:text-zinc-200"
          >
            {chosen.length === candidates.length ? "Deselect all" : "Select all"}
          </button>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onDismiss}
              className="inline-flex h-8 items-center rounded-lg border border-white/10 px-3 text-xs text-zinc-300 hover:bg-white/5"
            >
              Skip for now
            </button>
            <button
              type="button"
              disabled={chosen.length === 0}
              onClick={() => onConfirm(chosen.map((c) => c.update))}
              className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-amber-300/45 bg-amber-400/15 hover:bg-amber-400/25 px-3.5 text-xs font-semibold text-amber-100 disabled:opacity-45 transition-colors"
            >
              <Download size={13} />
              Queue &amp; Update ({chosen.length})
            </button>
          </div>
        </footer>
      </section>
    </TopModalDialog>
  );
}
