import { useEffect, useState } from "react";
import {
  AlertTriangle,
  ArrowRight,
  ArrowUpDown,
  CheckCircle2,
  Crown,
  ExternalLink,
  Loader2,
  PauseCircle,
  Power,
  X,
  XCircle,
} from "lucide-react";
import type { LaneSortPlan, LoadOrderAnalysis } from "../lib/loadOrderSorter";
import { LoaderPill } from "./ModCategories";
import { TopModalDialog } from "./TopModalDialog";
import { openLink } from "../lib/providerLinks";

export interface SortLoadOrderModalProps {
  open: boolean;
  title?: string;
  analysis: LoadOrderAnalysis;
  busy?: boolean;
  onClose: () => void;
  onApply: (changedPlans: LaneSortPlan[]) => Promise<void>;
  onEnableDependency?: (depId: string) => Promise<void>;
}

type DetailTab = "primaries" | "deps" | "issues" | "moves";

export function SortLoadOrderModal({
  open,
  title = "Sort Load Order (LOOT-style DAG)",
  analysis,
  busy = false,
  onClose,
  onApply,
  onEnableDependency,
}: SortLoadOrderModalProps) {
  const [applying, setApplying] = useState(false);
  const [enablingId, setEnablingId] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [depFilter, setDepFilter] = useState<"all" | "unfulfilled" | "fulfilled">("all");

  const changedPlans = analysis.lanePlans.filter((p) => p.changed);
  const warningsCount =
    analysis.missingDeps.length +
    analysis.disabledDeps.length +
    analysis.outOfOrderDeps.length +
    analysis.cycles.length;

  const defaultTab: DetailTab =
    warningsCount > 0 ? "issues" : "moves";
  const [activeTab, setActiveTab] = useState<DetailTab>(defaultTab);

  useEffect(() => {
    if (open) {
      setActiveTab(warningsCount > 0 ? "issues" : "moves");
      setError("");
    }
  }, [open, warningsCount]);

  if (!open) return null;

  async function handleApply() {
    if (applying || busy || !changedPlans.length) return;
    setApplying(true);
    setError("");
    try {
      await onApply(changedPlans);
      onClose();
    } catch (e) {
      setError(String(e));
    } finally {
      setApplying(false);
    }
  }

  const requiredDeps = analysis.allDeps.filter((d) => !d.optional);
  const filteredDeps = requiredDeps.filter((d) => {
    if (depFilter === "fulfilled") return d.status === "fulfilled";
    if (depFilter === "unfulfilled") return d.status !== "fulfilled";
    return true;
  });

  return (
    <TopModalDialog
      ariaLabel={title}
      onClose={() => {
        if (!applying) onClose();
      }}
      busy={applying}
      widthClass="w-[min(44rem,94vw)]"
    >
      <section className="w-full max-h-[85vh] flex flex-col rounded-2xl border border-white/15 bg-[#13141a] shadow-2xl overflow-hidden text-xs text-zinc-200">
        <header className="px-5 py-4 border-b border-white/10 flex items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <ArrowUpDown size={17} className="text-amber-300 shrink-0" />
              <h2 className="text-base font-semibold text-white">{title}</h2>
            </div>
            <p className="text-zinc-400 mt-1">
              Click any summary box below to inspect primary files, dependency status, exact issues, or proposed order moves.
            </p>
          </div>
          <button
            type="button"
            disabled={applying}
            aria-label="Close"
            onClick={onClose}
            className="p-1 rounded hover:bg-white/10 text-zinc-400 hover:text-white"
          >
            <X size={17} />
          </button>
        </header>

        <div className="min-h-0 overflow-y-auto p-5 space-y-4">
          {/* Interactive Clickable Summary Strip */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2" role="tablist" aria-label="Load order analysis sections">
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === "primaries"}
              onClick={() => setActiveTab("primaries")}
              className={
                "rounded-xl border p-2.5 text-left transition-all cursor-pointer " +
                (activeTab === "primaries"
                  ? "border-amber-300/70 bg-amber-400/15 ring-1 ring-amber-300/35"
                  : "border-amber-300/25 bg-amber-400/[.06] hover:bg-amber-400/[.11]")
              }
            >
              <div className="text-[10px] uppercase tracking-wider text-amber-200/80 flex items-center gap-1">
                <Crown size={11} /> Main / Primary
              </div>
              <div className="flex items-baseline justify-between gap-1 mt-0.5">
                <span className="text-lg font-bold text-amber-100 tabular-nums">
                  {analysis.primaryCount}
                </span>
                <span className="text-[10px] text-amber-200/70">View</span>
              </div>
            </button>

            <button
              type="button"
              role="tab"
              aria-selected={activeTab === "deps"}
              onClick={() => setActiveTab("deps")}
              className={
                "rounded-xl border p-2.5 text-left transition-all cursor-pointer " +
                (activeTab === "deps"
                  ? "border-emerald-400/70 bg-emerald-500/15 ring-1 ring-emerald-400/35"
                  : "border-emerald-400/25 bg-emerald-500/[.06] hover:bg-emerald-500/[.11]")
              }
            >
              <div className="text-[10px] uppercase tracking-wider text-emerald-200/80 flex items-center gap-1">
                <CheckCircle2 size={11} /> Deps Fulfilled
              </div>
              <div className="flex items-baseline justify-between gap-1 mt-0.5">
                <span className="text-lg font-bold text-emerald-100 tabular-nums">
                  {analysis.fulfilledDeps}/{analysis.totalDeps}
                </span>
                <span className="text-[10px] text-emerald-200/70">View</span>
              </div>
            </button>

            <button
              type="button"
              role="tab"
              aria-selected={activeTab === "issues"}
              onClick={() => setActiveTab("issues")}
              className={
                "rounded-xl border p-2.5 text-left transition-all cursor-pointer " +
                (activeTab === "issues"
                  ? warningsCount > 0
                    ? "border-rose-400/75 bg-rose-500/18 ring-1 ring-rose-400/35"
                    : "border-emerald-400/60 bg-emerald-500/12 ring-1 ring-emerald-400/25"
                  : warningsCount > 0
                    ? "border-rose-400/30 bg-rose-500/[.07] hover:bg-rose-500/[.13]"
                    : "border-white/10 bg-white/[.02] hover:bg-white/[.06]")
              }
            >
              <div className="text-[10px] uppercase tracking-wider text-zinc-300 flex items-center gap-1">
                <AlertTriangle
                  size={11}
                  className={warningsCount > 0 ? "text-rose-300" : "text-zinc-500"}
                />
                Issues
              </div>
              <div className="flex items-baseline justify-between gap-1 mt-0.5">
                <span className="text-lg font-bold text-white tabular-nums">
                  {warningsCount}
                </span>
                <span className="text-[10px] text-zinc-300/75">
                  {warningsCount > 0 ? "Inspect" : "Clean"}
                </span>
              </div>
            </button>

            <button
              type="button"
              role="tab"
              aria-selected={activeTab === "moves"}
              onClick={() => setActiveTab("moves")}
              className={
                "rounded-xl border p-2.5 text-left transition-all cursor-pointer " +
                (activeTab === "moves"
                  ? "border-sky-400/70 bg-sky-500/15 ring-1 ring-sky-400/35"
                  : "border-sky-400/25 bg-sky-500/[.06] hover:bg-sky-500/[.11]")
              }
            >
              <div className="text-[10px] uppercase tracking-wider text-sky-200/80 flex items-center gap-1">
                <ArrowUpDown size={11} /> Order Moves
              </div>
              <div className="flex items-baseline justify-between gap-1 mt-0.5">
                <span className="text-lg font-bold text-sky-100 tabular-nums">
                  {analysis.totalMoves}
                </span>
                <span className="text-[10px] text-sky-200/70">View</span>
              </div>
            </button>
          </div>

          {/* TAB 1: ISSUES (Missing / Disabled / Out of Order / Real Cycles) */}
          {activeTab === "issues" && (
            <div className="space-y-2 rounded-xl border border-white/10 bg-black/25 p-3">
              <div className="flex items-center justify-between gap-2">
                <div className="text-[11px] uppercase tracking-wider font-semibold text-zinc-300">
                  Dependency Issues ({warningsCount})
                </div>
                {warningsCount > 0 && (
                  <span className="text-[11px] text-zinc-400">
                    {[
                      analysis.missingDeps.length ? `${analysis.missingDeps.length} missing` : null,
                      analysis.disabledDeps.length ? `${analysis.disabledDeps.length} disabled` : null,
                      analysis.outOfOrderDeps.length ? `${analysis.outOfOrderDeps.length} out of order` : null,
                      analysis.cycles.length ? `${analysis.cycles.length} cycle` : null,
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                  </span>
                )}
              </div>

              {warningsCount === 0 ? (
                <div className="rounded-lg border border-emerald-400/25 bg-emerald-500/[.07] p-3 flex items-center gap-2.5 text-emerald-100">
                  <CheckCircle2 size={16} className="text-emerald-300 shrink-0" />
                  <span>No missing, disabled, out-of-order, or cyclic dependency issues detected.</span>
                </div>
              ) : (
                <div className="space-y-2 max-h-72 overflow-y-auto pr-1">
                  {analysis.missingDeps.map((m, idx) => (
                    <div
                      key={`miss-${m.modId}-${idx}`}
                      className="flex items-center justify-between gap-2 rounded-lg border border-rose-400/25 bg-rose-500/[.07] px-2.5 py-2"
                    >
                      <div className="min-w-0 flex items-center gap-2">
                        <XCircle size={13} className="text-rose-300 shrink-0" />
                        <span className="break-words">
                          <strong className="text-white">{m.modName}</strong> requires missing{" "}
                          <strong className="text-rose-200">{m.reqName}</strong>
                        </span>
                      </div>
                      {m.url && (
                        <button
                          type="button"
                          onClick={() => void openLink(m.url!)}
                          className="inline-flex items-center gap-1 rounded-md border border-white/10 px-2 py-1 text-[11px] text-zinc-200 hover:bg-white/10 shrink-0"
                        >
                          <ExternalLink size={11} /> Get mod
                        </button>
                      )}
                    </div>
                  ))}

                  {analysis.disabledDeps.map((d, idx) => (
                    <div
                      key={`dis-${d.modId}-${d.depId}-${idx}`}
                      className="flex items-center justify-between gap-2 rounded-lg border border-amber-400/25 bg-amber-500/[.07] px-2.5 py-2"
                    >
                      <div className="min-w-0 flex items-center gap-2">
                        <PauseCircle size={13} className="text-amber-300 shrink-0" />
                        <span className="break-words">
                          <strong className="text-white">{d.modName}</strong> requires disabled{" "}
                          <strong className="text-amber-200">{d.depName}</strong>
                        </span>
                      </div>
                      {onEnableDependency && (
                        <button
                          type="button"
                          disabled={enablingId === d.depId || applying}
                          onClick={async () => {
                            setEnablingId(d.depId);
                            try {
                              await onEnableDependency(d.depId);
                            } catch (e) {
                              setError(String(e));
                            } finally {
                              setEnablingId(null);
                            }
                          }}
                          className="inline-flex items-center gap-1 rounded-md border border-emerald-400/35 bg-emerald-500/15 hover:bg-emerald-500/25 px-2 py-1 text-[11px] font-medium text-emerald-100 shrink-0"
                        >
                          {enablingId === d.depId ? (
                            <Loader2 size={11} className="animate-spin" />
                          ) : (
                            <Power size={11} />
                          )}
                          Enable
                        </button>
                      )}
                    </div>
                  ))}

                  {analysis.outOfOrderDeps.map((o, idx) => (
                    <div
                      key={`ooo-${o.modId}-${o.depId}-${idx}`}
                      className="flex items-center justify-between gap-2 rounded-lg border border-sky-400/25 bg-sky-500/[.07] px-2.5 py-2"
                    >
                      <div className="min-w-0 flex items-center gap-2">
                        <ArrowUpDown size={13} className="text-sky-300 shrink-0" />
                        <span className="break-words">
                          <strong className="text-white">{o.modName}</strong> currently loads before required{" "}
                          <strong className="text-sky-200">{o.depName}</strong>
                        </span>
                      </div>
                      <LoaderPill lane={o.lane} />
                    </div>
                  ))}

                  {analysis.cycles.map((cyc, idx) => (
                    <div
                      key={`cyc-${idx}`}
                      className="flex items-start gap-2 rounded-lg border border-amber-400/30 bg-amber-500/10 px-2.5 py-2 text-amber-100"
                    >
                      <AlertTriangle size={13} className="text-amber-300 shrink-0 mt-0.5" />
                      <span className="break-words">
                        Cyclic dependency broken cleanly: {cyc.join(" ⇄ ")}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* TAB 2: MAIN / PRIMARY MODS */}
          {activeTab === "primaries" && (
            <div className="space-y-2 rounded-xl border border-white/10 bg-black/25 p-3">
              <div className="text-[11px] uppercase tracking-wider font-semibold text-amber-200/90">
                Main / Primary &amp; Framework Files ({analysis.primaryMods.length})
              </div>
              {analysis.primaryMods.length === 0 ? (
                <p className="text-zinc-400 py-2">No primary or framework mods detected in this load order.</p>
              ) : (
                <ul className="divide-y divide-white/[.06] max-h-72 overflow-y-auto pr-1">
                  {analysis.primaryMods.map((pm) => (
                    <li key={pm.id} className="py-2 flex items-start justify-between gap-3">
                      <div className="min-w-0 flex-1 space-y-0.5">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <Crown size={12} className="text-amber-300 shrink-0" />
                          <span className="font-semibold text-zinc-100 break-words">{pm.name}</span>
                          <LoaderPill lane={pm.lane} />
                          <span className="rounded bg-white/[.07] px-1.5 py-0.5 text-[10px] text-zinc-300 capitalize">
                            {pm.tier}
                          </span>
                          {!pm.enabled && (
                            <span className="rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] text-amber-200">
                              Disabled
                            </span>
                          )}
                        </div>
                        {pm.dependents.length > 0 ? (
                          <p className="text-[11px] text-zinc-400 break-words">
                            Required by ({pm.dependents.length}):{" "}
                            {pm.dependents.slice(0, 6).map((d) => d.name).join(", ")}
                            {pm.dependents.length > 6 ? ` +${pm.dependents.length - 6} more` : ""}
                          </p>
                        ) : (
                          <p className="text-[11px] text-zinc-500">
                            Core / framework base file (loads ahead of regular mods).
                          </p>
                        )}
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}

          {/* TAB 3: DEPENDENCIES FULFILLED / UNFULFILLED */}
          {activeTab === "deps" && (
            <div className="space-y-2 rounded-xl border border-white/10 bg-black/25 p-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="text-[11px] uppercase tracking-wider font-semibold text-emerald-200/90">
                  Dependency Resolution ({analysis.fulfilledDeps}/{analysis.totalDeps} fulfilled)
                </div>
                <div className="inline-flex rounded-lg border border-white/10 bg-black/30 p-0.5 text-[10.5px]">
                  {(
                    [
                      ["all", `All (${requiredDeps.length})`],
                      ["unfulfilled", `Unfulfilled (${requiredDeps.length - analysis.fulfilledDeps})`],
                      ["fulfilled", `Fulfilled (${analysis.fulfilledDeps})`],
                    ] as const
                  ).map(([k, lbl]) => (
                    <button
                      key={k}
                      type="button"
                      onClick={() => setDepFilter(k)}
                      className={
                        "px-2 py-0.5 rounded-md transition-colors " +
                        (depFilter === k
                          ? "bg-white/15 text-white font-semibold"
                          : "text-zinc-400 hover:text-zinc-200")
                      }
                    >
                      {lbl}
                    </button>
                  ))}
                </div>
              </div>
              {filteredDeps.length === 0 ? (
                <p className="text-zinc-400 py-2">No dependencies match this filter.</p>
              ) : (
                <ul className="divide-y divide-white/[.06] max-h-72 overflow-y-auto pr-1">
                  {filteredDeps.map((d, idx) => (
                    <li key={`${d.modId}-${d.rawName}-${idx}`} className="py-2 flex items-center justify-between gap-2">
                      <div className="min-w-0 flex-1">
                        <div className="break-words">
                          <span className="font-medium text-zinc-100">{d.modName}</span>
                          <span className="text-zinc-500"> → </span>
                          <span className="text-zinc-200">{d.targetName || d.rawName}</span>
                        </div>
                        {d.reason && (
                          <div className="text-[10.5px] text-zinc-400 truncate">{d.reason}</div>
                        )}
                      </div>
                      <span
                        className={
                          "rounded-md px-1.5 py-0.5 text-[10px] font-semibold shrink-0 " +
                          (d.status === "fulfilled"
                            ? "bg-emerald-500/15 text-emerald-300 border border-emerald-400/25"
                            : d.status === "out_of_order"
                              ? "bg-sky-500/15 text-sky-200 border border-sky-400/25"
                              : d.status === "disabled"
                                ? "bg-amber-500/15 text-amber-200 border border-amber-400/25"
                                : "bg-rose-500/15 text-rose-200 border border-rose-400/25")
                        }
                      >
                        {d.status === "fulfilled"
                          ? "Fulfilled"
                          : d.status === "out_of_order"
                            ? "Out of order"
                            : d.status === "disabled"
                              ? "Disabled"
                              : "Missing"}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}

          {/* TAB 4: ORDER MOVES */}
          {activeTab === "moves" && (
            changedPlans.length === 0 ? (
              <div className="rounded-xl border border-emerald-400/30 bg-emerald-500/[.08] p-4 flex items-center gap-3 text-emerald-100">
                <CheckCircle2 size={20} className="text-emerald-300 shrink-0" />
                <div>
                  <div className="font-semibold text-sm">Load order is already optimal</div>
                  <p className="text-emerald-200/80 mt-0.5">
                    Every primary / main file already loads ahead of its dependents across all loaders.
                  </p>
                </div>
              </div>
            ) : (
              <div className="space-y-3">
                {changedPlans.map((plan) => (
                  <div
                    key={plan.lane}
                    className="rounded-xl border border-white/10 bg-black/25 overflow-hidden"
                  >
                    <div className="px-3 py-2 border-b border-white/[.07] flex items-center justify-between gap-2 bg-white/[.02]">
                      <div className="flex items-center gap-2">
                        <LoaderPill lane={plan.lane} />
                        <span className="font-semibold text-zinc-200">
                          {plan.moves.length} position update{plan.moves.length === 1 ? "" : "s"}
                        </span>
                      </div>
                      <span className="text-[11px] text-zinc-400">
                        {plan.afterIds.length} movable mods
                      </span>
                    </div>
                    <ul className="divide-y divide-white/[.05] max-h-60 overflow-y-auto">
                      {plan.moves.map((mv) => (
                        <li
                          key={mv.id}
                          className="px-3 py-2 flex items-center justify-between gap-3"
                        >
                          <div className="min-w-0 flex-1">
                            <div className="font-medium text-zinc-100 truncate">{mv.name}</div>
                            <div className="text-[11px] text-zinc-400 truncate">{mv.reason}</div>
                          </div>
                          <div className="inline-flex items-center gap-1.5 font-mono text-[11px] shrink-0">
                            <span className="text-zinc-400">#{mv.fromIndex + 1}</span>
                            <ArrowRight size={11} className="text-amber-300" />
                            <span className="text-amber-200 font-semibold">#{mv.toIndex + 1}</span>
                          </div>
                        </li>
                      ))}
                    </ul>
                  </div>
                ))}
              </div>
            )
          )}

          {error && (
            <p role="alert" className="text-rose-300 break-words">
              {error}
            </p>
          )}
        </div>

        <footer className="px-5 py-3.5 border-t border-white/10 flex items-center justify-end gap-2 bg-black/20">
          <button
            type="button"
            disabled={applying}
            onClick={onClose}
            className="inline-flex h-8 items-center rounded-lg border border-white/10 px-3 text-xs text-zinc-300 hover:bg-white/5"
          >
            Close
          </button>
          {changedPlans.length > 0 && (
            <button
              type="button"
              disabled={applying || busy}
              onClick={() => void handleApply()}
              className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-amber-300/45 bg-amber-400/20 hover:bg-amber-400/30 px-3.5 text-xs font-semibold text-amber-100 disabled:opacity-50 transition-colors"
            >
              {applying ? <Loader2 size={13} className="animate-spin" /> : <ArrowUpDown size={13} />}
              Apply Sort ({analysis.totalMoves} move{analysis.totalMoves === 1 ? "" : "s"})
            </button>
          )}
        </footer>
      </section>
    </TopModalDialog>
  );
}
