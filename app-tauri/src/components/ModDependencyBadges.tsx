import { useState } from "react";
import {
  AlertTriangle,
  ArrowUpDown,
  CheckCircle2,
  Crown,
  ExternalLink,
  GitBranch,
  PauseCircle,
  X,
  XCircle,
} from "lucide-react";
import type { ModDependencyInfo } from "../lib/loadOrderSorter";
import { TopModalDialog } from "./TopModalDialog";
import { openLink } from "../lib/providerLinks";

export function ModDependencyBadges({
  modName,
  info,
  onOpenSort,
}: {
  modName: string;
  info?: ModDependencyInfo;
  onOpenSort?: () => void;
}) {
  const [open, setOpen] = useState(false);
  if (!info) return null;

  const showPrimary = info.isPrimary || info.dependents.length > 0;
  const showDeps = info.requiredTotal > 0;
  if (!showPrimary && !showDeps) return null;

  const depSummaryTitle = info.dependencies
    .filter((d) => !d.optional)
    .map((d) => `${d.rawName}: ${d.reason || d.status}`)
    .join("\n");

  const primaryTitle =
    info.dependents.length > 0
      ? `Main / Primary file · Required by ${info.dependents.length} mod${info.dependents.length === 1 ? "" : "s"}:\n${info.dependents.map((d) => `• ${d.name}`).join("\n")}`
      : info.tier === "framework"
        ? "Core framework · Loads before dependent mods"
        : "Main / Primary file · Loads first in its group";

  return (
    <>
      {showPrimary && (
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            setOpen(true);
          }}
          title={primaryTitle}
          className="inline-flex items-center gap-1 rounded-md border border-amber-300/35 bg-amber-400/12 hover:bg-amber-400/20 px-1.5 py-0.5 text-[10px] font-semibold text-amber-200 transition-colors shrink-0"
        >
          <Crown size={10} className="shrink-0" />
          <span>
            {info.dependents.length > 0
              ? `Main · ${info.dependents.length} req`
              : "Main"}
          </span>
        </button>
      )}

      {showDeps && (
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            setOpen(true);
          }}
          title={depSummaryTitle}
          className={
            "inline-flex items-center gap-1 rounded-md border px-1.5 py-0.5 text-[10px] font-medium transition-colors shrink-0 " +
            (info.missingCount > 0
              ? "border-rose-400/40 bg-rose-500/15 hover:bg-rose-500/25 text-rose-200"
              : info.disabledCount > 0 || info.outOfOrderCount > 0
                ? "border-amber-400/40 bg-amber-500/15 hover:bg-amber-500/25 text-amber-200"
                : "border-emerald-400/30 bg-emerald-500/10 hover:bg-emerald-500/20 text-emerald-200")
          }
        >
          {info.missingCount > 0 ? (
            <>
              <XCircle size={10} className="shrink-0" />
              <span>Missing {info.missingCount}</span>
            </>
          ) : info.disabledCount > 0 ? (
            <>
              <PauseCircle size={10} className="shrink-0" />
              <span>{info.disabledCount} disabled</span>
            </>
          ) : info.outOfOrderCount > 0 ? (
            <>
              <ArrowUpDown size={10} className="shrink-0" />
              <span>Sort order</span>
            </>
          ) : (
            <>
              <CheckCircle2 size={10} className="shrink-0" />
              <span>
                {info.fulfilledCount}/{info.requiredTotal} deps
              </span>
            </>
          )}
        </button>
      )}

      {open && (
        <TopModalDialog
          ariaLabel={`Dependencies for ${modName}`}
          onClose={() => setOpen(false)}
          widthClass="w-[min(32rem,92vw)]"
        >
          <section className="w-full rounded-2xl border border-white/15 bg-[#13141a] p-5 shadow-2xl space-y-4 text-xs text-zinc-200">
            <header className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <div className="flex items-center gap-2 flex-wrap">
                  <GitBranch size={16} className="text-amber-300 shrink-0" />
                  <h3 className="font-semibold text-sm text-white break-words">
                    {modName}
                  </h3>
                  {showPrimary && (
                    <span className="inline-flex items-center gap-1 rounded-full border border-amber-300/35 bg-amber-400/15 px-2 py-0.5 text-[10px] font-semibold text-amber-200">
                      <Crown size={10} /> Primary / Main
                    </span>
                  )}
                </div>
                <p className="text-zinc-400 mt-1">
                  Bidirectional dependency status (requires &amp; required by)
                </p>
              </div>
              <button
                type="button"
                aria-label="Close"
                onClick={() => setOpen(false)}
                className="p-1 rounded hover:bg-white/10 text-zinc-400 hover:text-white"
              >
                <X size={16} />
              </button>
            </header>

            {info.dependents.length > 0 && (
              <div className="space-y-1.5">
                <div className="text-[11px] uppercase tracking-wider text-amber-300/90 font-semibold">
                  Required by ({info.dependents.length} mod{info.dependents.length === 1 ? "" : "s"})
                </div>
                <ul className="max-h-40 overflow-y-auto divide-y divide-white/[.06] rounded-xl border border-white/10 bg-black/25">
                  {info.dependents.map((dep) => (
                    <li
                      key={dep.id}
                      className="flex items-center justify-between gap-2 px-3 py-2"
                    >
                      <span className="font-medium text-zinc-100 truncate">
                        {dep.name}
                      </span>
                      <span className="inline-flex items-center gap-1.5 text-[11px] text-zinc-400 shrink-0">
                        <span
                          className={
                            "h-1.5 w-1.5 rounded-full " +
                            (dep.enabled ? "bg-emerald-300" : "bg-zinc-500")
                          }
                        />
                        {dep.lane} · {dep.enabled ? "Enabled" : "Disabled"}
                      </span>
                    </li>
                  ))}
                </ul>
              </div>
            )}

            {info.dependencies.length > 0 && (
              <div className="space-y-1.5">
                <div className="text-[11px] uppercase tracking-wider text-zinc-400 font-semibold">
                  Requires ({info.fulfilledCount}/{info.requiredTotal} fulfilled)
                </div>
                <ul className="max-h-48 overflow-y-auto divide-y divide-white/[.06] rounded-xl border border-white/10 bg-black/25">
                  {info.dependencies.map((d, idx) => (
                    <li
                      key={`${d.rawName}-${idx}`}
                      className="flex items-center justify-between gap-2 px-3 py-2"
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          {d.status === "fulfilled" ? (
                            <CheckCircle2 size={12} className="text-emerald-300 shrink-0" />
                          ) : d.status === "missing" ? (
                            <XCircle size={12} className="text-rose-300 shrink-0" />
                          ) : (
                            <AlertTriangle size={12} className="text-amber-300 shrink-0" />
                          )}
                          <span className="font-medium text-zinc-100 truncate">
                            {d.targetName || d.rawName}
                          </span>
                          {d.optional && (
                            <span className="rounded bg-white/10 px-1.5 py-0.2 text-[10px] text-zinc-400">
                              Optional
                            </span>
                          )}
                        </div>
                        {d.reason && (
                          <div className="text-[11px] text-zinc-400 mt-0.5 truncate">
                            {d.reason}
                          </div>
                        )}
                      </div>
                      <div className="flex items-center gap-1.5 shrink-0">
                        <span
                          className={
                            "text-[10.5px] font-medium " +
                            (d.status === "fulfilled"
                              ? "text-emerald-300"
                              : d.status === "missing"
                                ? "text-rose-300"
                                : "text-amber-200")
                          }
                        >
                          {d.status === "fulfilled"
                            ? "Fulfilled"
                            : d.status === "disabled"
                              ? "Disabled"
                              : d.status === "out_of_order"
                                ? "Loads after"
                                : "Missing"}
                        </span>
                        {d.url && (
                          <button
                            type="button"
                            onClick={() => void openLink(d.url!)}
                            title={`Open ${d.rawName}`}
                            className="p-1 rounded hover:bg-white/10 text-zinc-300"
                          >
                            <ExternalLink size={11} />
                          </button>
                        )}
                      </div>
                    </li>
                  ))}
                </ul>
              </div>
            )}

            <div className="flex items-center justify-end gap-2 pt-1">
              {info.outOfOrderCount > 0 && onOpenSort && (
                <button
                  type="button"
                  onClick={() => {
                    setOpen(false);
                    onOpenSort();
                  }}
                  className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-amber-300/45 bg-amber-400/15 hover:bg-amber-400/25 px-3 text-xs font-semibold text-amber-100 transition-colors"
                >
                  <ArrowUpDown size={12.5} />
                  Sort Load Order
                </button>
              )}
              <button
                type="button"
                onClick={() => setOpen(false)}
                className="inline-flex h-8 items-center rounded-lg border border-white/10 px-3 text-xs text-zinc-300 hover:bg-white/5"
              >
                Close
              </button>
            </div>
          </section>
        </TopModalDialog>
      )}
    </>
  );
}
