import { useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  ExternalLink,
  FileArchive,
  Layers,
  Link2,
  Loader2,
  PackageCheck,
  Search,
  Sparkles,
  Unlink,
  X,
} from "lucide-react";
import { api } from "../lib/tauri";
import type { ArchiveInspection, ModLane, NexusModCard } from "../types";
import { LANE_LABELS } from "../types";

export interface BatchInstallSelection {
  path: string;
  inspection: ArchiveInspection;
  lane: ModLane;
  name: string;
  folderName: string;
  nexusModId: number | null;
  curseforgeModId: number | null;
  matchedCard: NexusModCard | null;
}

interface BatchItemState {
  path: string;
  fileName: string;
  status: "inspecting" | "ready" | "installing" | "done" | "error";
  selected: boolean;
  inspection: ArchiveInspection | null;
  lane: ModLane;
  name: string;
  folderName: string;
  nexusModId: number | null;
  curseforgeModId: number | null;
  matchStatus: "idle" | "searching" | "matched" | "none";
  matchedCard: NexusModCard | null;
  candidates: NexusModCard[];
  error?: string;
}

interface Props {
  archivePaths: string[];
  targetLabel: string;
  onInstallOne: (item: BatchInstallSelection) => Promise<void>;
  onComplete: (installedCount: number, deferredFomods: ArchiveInspection[]) => void;
  onClose: () => void;
}

const RUNTIME_OPTIONS: { value: ModLane; label: string }[] = [
  { value: "runeschema_mod", label: LANE_LABELS.runeschema_mod },
  { value: "ue4ss_mod", label: LANE_LABELS.ue4ss_mod },
  { value: "vanilla_pak", label: LANE_LABELS.vanilla_pak },
  { value: "loose_config", label: LANE_LABELS.loose_config },
  { value: "runeschema_core", label: LANE_LABELS.runeschema_core },
  { value: "ue4ss_core", label: LANE_LABELS.ue4ss_core },
];

function cleanSearchName(raw: string): string {
  return raw
    .replace(/\.(zip|7z|rar)$/i, "")
    .replace(/-\d+(?:-\d+)*(?:-\d{9,})?$/, "")
    .replace(/[_\-.]+/g, " ")
    .replace(/\bv?\d+(?:\.\d+){1,3}\b/gi, "")
    .replace(/\b(main|optional|fomod|pak|ue4ss|runeschema|win64|wingdk|steam|gamepass)\b/gi, "")
    .replace(/\s+/g, " ")
    .trim();
}

function scoreCatalogMatch(queryName: string, author: string, card: NexusModCard): number {
  const qTokens = cleanSearchName(queryName)
    .toLowerCase()
    .split(/\s+/)
    .filter((t) => t.length >= 2);
  const cTokens = card.name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .split(/\s+/)
    .filter((t) => t.length >= 2);
  if (!qTokens.length || !cTokens.length) return 0;

  let hits = 0;
  for (const qt of qTokens) {
    if (cTokens.some((ct) => ct === qt || ct.startsWith(qt) || qt.startsWith(ct))) {
      hits += 1;
    }
  }
  let score = hits / Math.max(qTokens.length, cTokens.length);
  if (card.name.toLowerCase() === cleanSearchName(queryName).toLowerCase()) {
    score = Math.max(score, 0.98);
  }
  if (
    author.trim().length >= 3 &&
    card.author.toLowerCase().includes(author.trim().toLowerCase())
  ) {
    score += 0.25;
  }
  return Math.min(1, score);
}

export function BatchInstallModal({
  archivePaths,
  targetLabel,
  onInstallOne,
  onComplete,
  onClose,
}: Props) {
  const [items, setItems] = useState<BatchItemState[]>(() =>
    archivePaths.map((p) => ({
      path: p,
      fileName: p.split(/[\\/]/).pop() ?? p,
      status: "inspecting",
      selected: true,
      inspection: null,
      lane: "ue4ss_mod",
      name: cleanSearchName(p.split(/[\\/]/).pop() ?? p) || "Mod",
      folderName: "",
      nexusModId: null,
      curseforgeModId: null,
      matchStatus: "idle",
      matchedCard: null,
      candidates: [],
    }))
  );
  const [installing, setInstalling] = useState(false);
  const [pickerIdx, setPickerIdx] = useState<number | null>(null);
  const cancelledRef = useRef(false);

  useEffect(() => {
    cancelledRef.current = false;
    async function inspectAll() {
      for (let i = 0; i < archivePaths.length; i++) {
        if (cancelledRef.current) return;
        const path = archivePaths[i];
        try {
          const insp = await api.inspectModArchive(path);
          if (cancelledRef.current) return;
          const initialNexus =
            insp.nexusModId && insp.nexusModId > 0
              ? insp.nexusModId
              : insp.identity?.provider === "nexus" && insp.identity.projectId
                ? insp.identity.projectId
                : null;
          const initialCf =
            insp.identity?.provider === "curseforge" && insp.identity.projectId
              ? insp.identity.projectId
              : null;
          setItems((prev) =>
            prev.map((it, idx) =>
              idx === i
                ? {
                    ...it,
                    status: "ready",
                    inspection: insp,
                    lane: insp.suggestedLane,
                    name: insp.suggestedName || it.name,
                    folderName: insp.suggestedFolderName || it.name,
                    nexusModId: initialNexus,
                    curseforgeModId: initialCf,
                    matchStatus: initialNexus || initialCf ? "matched" : "searching",
                  }
                : it
            )
          );

          // Auto-identify on Nexus / CurseForge if not already embedded
          const query = cleanSearchName(insp.suggestedName || itNameFallback(path));
          if (query.length >= 2) {
            try {
              const cards: NexusModCard[] = await api.searchNexusMods(
                query,
                "",
                "downloads",
                1,
                "all"
              );
              if (cancelledRef.current) return;
              const ranked = cards
                .map((card: NexusModCard) => ({
                  card,
                  score: scoreCatalogMatch(query, insp.author || "", card),
                }))
                .sort((a, b) => b.score - a.score);
              const best = ranked[0];
              setItems((prev) =>
                prev.map((it, idx) => {
                  if (idx !== i) return it;
                  if (initialNexus || initialCf) {
                    const exact = cards.find(
                      (c: NexusModCard) =>
                        (initialNexus && c.modId === initialNexus) ||
                        (initialCf && c.curseforgeModId === initialCf)
                    );
                    return {
                      ...it,
                      matchedCard: exact ?? it.matchedCard,
                      candidates: ranked.slice(0, 6).map((r) => r.card),
                      matchStatus: "matched",
                    };
                  }
                  if (best && best.score >= 0.45) {
                    const nxId = best.card.modId > 0 ? best.card.modId : null;
                    const cfId = best.card.curseforgeModId ?? null;
                    return {
                      ...it,
                      matchedCard: best.card,
                      nexusModId: nxId,
                      curseforgeModId: cfId,
                      candidates: ranked.slice(0, 6).map((r) => r.card),
                      matchStatus: "matched",
                    };
                  }
                  return {
                    ...it,
                    candidates: ranked.slice(0, 6).map((r) => r.card),
                    matchStatus: "none",
                  };
                })
              );
            } catch {
              if (!cancelledRef.current) {
                setItems((prev) =>
                  prev.map((it, idx) =>
                    idx === i
                      ? { ...it, matchStatus: initialNexus || initialCf ? "matched" : "none" }
                      : it
                  )
                );
              }
            }
          } else {
            setItems((prev) =>
              prev.map((it, idx) =>
                idx === i
                  ? { ...it, matchStatus: initialNexus || initialCf ? "matched" : "none" }
                  : it
              )
            );
          }
        } catch (err) {
          if (cancelledRef.current) return;
          setItems((prev) =>
            prev.map((it, idx) =>
              idx === i
                ? {
                    ...it,
                    status: "error",
                    selected: false,
                    error: String(err),
                  }
                : it
            )
          );
        }
      }
    }
    void inspectAll();
    return () => {
      cancelledRef.current = true;
    };
  }, [archivePaths]);

  const readySelected = useMemo(
    () => items.filter((i) => i.selected && i.status === "ready" && i.inspection),
    [items]
  );
  const inspectingCount = useMemo(
    () => items.filter((i) => i.status === "inspecting").length,
    [items]
  );

  async function handleInstallSelected() {
    if (installing || readySelected.length === 0) return;
    setInstalling(true);
    let installedCount = 0;
    const deferredFomods: ArchiveInspection[] = [];

    for (let i = 0; i < items.length; i++) {
      const it = items[i];
      if (!it.selected || it.status !== "ready" || !it.inspection) continue;
      if (it.inspection.hasFomod) {
        deferredFomods.push({
          ...it.inspection,
          suggestedLane: it.lane,
          suggestedName: it.name,
          suggestedFolderName: it.folderName,
          nexusModId: it.nexusModId ?? it.inspection.nexusModId,
        });
        setItems((prev) =>
          prev.map((row, idx) => (idx === i ? { ...row, status: "done" } : row))
        );
        continue;
      }

      setItems((prev) =>
        prev.map((row, idx) => (idx === i ? { ...row, status: "installing" } : row))
      );
      try {
        await onInstallOne({
          path: it.path,
          inspection: it.inspection,
          lane: it.lane,
          name: it.name,
          folderName: it.folderName,
          nexusModId: it.nexusModId,
          curseforgeModId: it.curseforgeModId,
          matchedCard: it.matchedCard,
        });
        installedCount += 1;
        setItems((prev) =>
          prev.map((row, idx) => (idx === i ? { ...row, status: "done" } : row))
        );
      } catch (err) {
        setItems((prev) =>
          prev.map((row, idx) =>
            idx === i ? { ...row, status: "error", error: String(err) } : row
          )
        );
      }
    }

    setInstalling(false);
    onComplete(installedCount, deferredFomods);
  }

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Batch Drop & Install"
      className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm flex items-center justify-center p-4"
    >
      <div className="w-full max-w-4xl max-h-[86vh] rounded-2xl border border-white/15 bg-[#12141c] shadow-2xl flex flex-col overflow-hidden">
        {/* Header */}
        <div className="px-5 py-4 border-b border-white/[0.08] flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-9 h-9 rounded-xl bg-amber-400/15 border border-amber-400/30 flex items-center justify-center text-amber-300 shrink-0">
              <PackageCheck size={18} />
            </div>
            <div className="min-w-0">
              <h2 className="text-base font-semibold text-zinc-100 truncate">
                Batch Install ({archivePaths.length} archives)
              </h2>
              <p className="text-xs text-zinc-400 truncate">
                Installing into <strong className="text-zinc-200">{targetLabel}</strong> ·
                Review runtimes &amp; auto-matched Nexus / CurseForge links before installing.
              </p>
            </div>
          </div>
          <button
            type="button"
            disabled={installing}
            onClick={onClose}
            className="p-1.5 rounded-lg text-zinc-400 hover:text-white hover:bg-white/10 disabled:opacity-40"
          >
            <X size={16} />
          </button>
        </div>

        {/* Rows */}
        <div className="flex-1 overflow-y-auto p-4 space-y-2.5">
          {items.map((item, idx) => (
            <div
              key={item.path}
              className={`rounded-xl border p-3.5 transition-colors ${
                item.status === "error"
                  ? "border-rose-500/35 bg-rose-500/[0.07]"
                  : item.status === "done"
                    ? "border-emerald-500/35 bg-emerald-500/[0.07]"
                    : item.selected
                      ? "border-white/12 bg-white/[0.03]"
                      : "border-white/[0.06] bg-white/[0.015] opacity-60"
              }`}
            >
              <div className="flex flex-wrap items-center gap-3">
                {/* Select Checkbox */}
                <input
                  type="checkbox"
                  checked={item.selected}
                  disabled={installing || item.status !== "ready"}
                  onChange={(e) =>
                    setItems((prev) =>
                      prev.map((row, i) =>
                        i === idx ? { ...row, selected: e.target.checked } : row
                      )
                    )
                  }
                  className="w-4 h-4 accent-amber-400 rounded cursor-pointer"
                />

                {/* Icon + Mod Name + File */}
                <div className="min-w-[180px] flex-1 space-y-0.5">
                  <div className="flex items-center gap-2">
                    {item.status === "inspecting" || item.status === "installing" ? (
                      <Loader2 size={14} className="animate-spin text-amber-300 shrink-0" />
                    ) : item.status === "done" ? (
                      <CheckCircle2 size={14} className="text-emerald-400 shrink-0" />
                    ) : item.status === "error" ? (
                      <AlertTriangle size={14} className="text-rose-400 shrink-0" />
                    ) : (
                      <FileArchive size={14} className="text-zinc-400 shrink-0" />
                    )}
                    <input
                      type="text"
                      value={item.name}
                      disabled={installing || item.status !== "ready"}
                      onChange={(e) =>
                        setItems((prev) =>
                          prev.map((row, i) =>
                            i === idx ? { ...row, name: e.target.value } : row
                          )
                        )
                      }
                      className="bg-transparent text-[13px] font-semibold text-zinc-100 focus:bg-black/40 focus:outline-none rounded px-1 -ml-1 w-full max-w-[260px]"
                    />
                    {item.inspection?.hasFomod && (
                      <span className="px-1.5 py-0.5 rounded bg-violet-500/20 border border-violet-400/35 text-[10px] font-medium text-violet-200 shrink-0">
                        FOMOD
                      </span>
                    )}
                  </div>
                  <div className="text-[11px] text-zinc-500 truncate flex items-center gap-2">
                    <span>{item.fileName}</span>
                    {item.inspection?.version && (
                      <span>· v{item.inspection.version}</span>
                    )}
                    {item.inspection?.author && (
                      <span>· by {item.inspection.author}</span>
                    )}
                  </div>
                  {item.error && (
                    <div className="text-[11px] text-rose-300 pt-0.5">{item.error}</div>
                  )}
                </div>

                {/* Runtime Lane Selector */}
                <div className="flex items-center gap-1.5 shrink-0">
                  <Layers size={13} className="text-zinc-500" />
                  <select
                    aria-label={`Runtime for ${item.name}`}
                    disabled={installing || item.status !== "ready"}
                    value={item.lane}
                    onChange={(e) =>
                      setItems((prev) =>
                        prev.map((row, i) =>
                          i === idx ? { ...row, lane: e.target.value as ModLane } : row
                        )
                      )
                    }
                    className="bg-zinc-950/90 border border-white/15 rounded-lg px-2.5 py-1.5 text-xs text-zinc-100 focus:border-amber-400/60 focus:outline-none"
                  >
                    {RUNTIME_OPTIONS.map((opt) => (
                      <option key={opt.value} value={opt.value}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                </div>

                {/* Storefront Auto-Identification Pill */}
                <div className="flex items-center gap-1.5 shrink-0">
                  {item.matchStatus === "searching" ? (
                    <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-white/[0.04] border border-white/10 text-[11px] text-zinc-400">
                      <Loader2 size={11} className="animate-spin" /> Matching…
                    </span>
                  ) : item.nexusModId || item.curseforgeModId ? (
                    <div className="inline-flex items-center gap-1">
                      <button
                        type="button"
                        disabled={installing}
                        onClick={() => setPickerIdx(pickerIdx === idx ? null : idx)}
                        className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-400/35 text-[11px] font-medium text-emerald-200 transition-colors"
                        title={
                          item.matchedCard
                            ? `Matched: ${item.matchedCard.name} by ${item.matchedCard.author}`
                            : "Associated storefront mod"
                        }
                      >
                        <Sparkles size={11} />
                        {item.nexusModId
                          ? `Nexus #${item.nexusModId}`
                          : `CF #${item.curseforgeModId}`}
                      </button>
                      <button
                        type="button"
                        disabled={installing}
                        title="Unlink association"
                        onClick={() =>
                          setItems((prev) =>
                            prev.map((row, i) =>
                              i === idx
                                ? {
                                    ...row,
                                    nexusModId: null,
                                    curseforgeModId: null,
                                    matchedCard: null,
                                    matchStatus: "none",
                                  }
                                : row
                            )
                          )
                        }
                        className="p-1 rounded-md text-zinc-500 hover:text-zinc-200 hover:bg-white/10"
                      >
                        <Unlink size={12} />
                      </button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      disabled={installing || item.status !== "ready"}
                      onClick={() => setPickerIdx(pickerIdx === idx ? null : idx)}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-white/[0.04] hover:bg-white/[0.08] border border-white/10 text-[11px] text-zinc-300"
                    >
                      <Link2 size={11} />
                      {item.candidates.length > 0 ? "Pick match" : "Unlinked"}
                    </button>
                  )}
                </div>
              </div>

              {/* Candidate Picker Popover Row */}
              {pickerIdx === idx && item.status === "ready" && (
                <div className="mt-3 pt-3 border-t border-white/[0.07] space-y-2">
                  <div className="flex items-center justify-between text-[11px] text-zinc-400">
                    <span className="inline-flex items-center gap-1.5">
                      <Search size={12} /> Storefront Matches (Nexus &amp; CurseForge)
                    </span>
                    <button
                      type="button"
                      onClick={() => setPickerIdx(null)}
                      className="text-zinc-400 hover:text-zinc-100"
                    >
                      Close
                    </button>
                  </div>
                  {item.candidates.length === 0 ? (
                    <p className="text-[11px] text-zinc-500">
                      No automatic catalog matches found for "{item.name}".
                    </p>
                  ) : (
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
                      {item.candidates.map((cand) => {
                        const nxId = cand.modId > 0 ? cand.modId : null;
                        const cfId = cand.curseforgeModId ?? null;
                        const active =
                          (nxId !== null && item.nexusModId === nxId) ||
                          (cfId !== null && item.curseforgeModId === cfId);
                        return (
                          <button
                            key={`${cand.modId}-${cfId ?? 0}`}
                            type="button"
                            onClick={() => {
                              setItems((prev) =>
                                prev.map((row, i) =>
                                  i === idx
                                    ? {
                                        ...row,
                                        matchedCard: cand,
                                        nexusModId: nxId,
                                        curseforgeModId: cfId,
                                        matchStatus: "matched",
                                      }
                                    : row
                                )
                              );
                              setPickerIdx(null);
                            }}
                            className={`flex items-center justify-between gap-2 px-2.5 py-2 rounded-lg border text-left text-xs transition-colors ${
                              active
                                ? "border-emerald-400/50 bg-emerald-500/15 text-emerald-100"
                                : "border-white/10 bg-black/30 hover:bg-white/[0.06] text-zinc-200"
                            }`}
                          >
                            <div className="min-w-0">
                              <div className="font-medium truncate">{cand.name}</div>
                              <div className="text-[10px] text-zinc-400 truncate">
                                {nxId ? `Nexus #${nxId}` : `CurseForge #${cfId}`}
                                {nxId && cfId ? ` · CF #${cfId}` : ""} · by {cand.author}
                              </div>
                            </div>
                            {active ? (
                              <Check size={13} className="text-emerald-300 shrink-0" />
                            ) : (
                              <ExternalLink size={12} className="text-zinc-500 shrink-0" />
                            )}
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}
            </div>
          ))}
        </div>

        {/* Footer */}
        <div className="px-5 py-3.5 border-t border-white/[0.08] bg-black/25 flex flex-wrap items-center justify-between gap-3">
          <div className="text-xs text-zinc-400">
            {inspectingCount > 0
              ? `Inspecting archives (${archivePaths.length - inspectingCount}/${archivePaths.length})…`
              : `${readySelected.length} of ${items.length} mod${items.length === 1 ? "" : "s"} selected to install`}
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={installing}
              onClick={onClose}
              className="px-3.5 py-1.5 rounded-lg text-xs font-medium bg-white/[0.05] hover:bg-white/[0.09] text-zinc-200 border border-white/10 disabled:opacity-40"
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={installing || inspectingCount > 0 || readySelected.length === 0}
              onClick={() => void handleInstallSelected()}
              className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-lg text-xs font-semibold bg-amber-400 hover:bg-amber-300 text-zinc-950 disabled:opacity-40 transition-colors"
            >
              {installing ? (
                <Loader2 size={14} className="animate-spin" />
              ) : (
                <Check size={14} />
              )}
              {installing
                ? "Installing…"
                : `Install Selected (${readySelected.length})`}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

function itNameFallback(path: string): string {
  return path.split(/[\\/]/).pop() ?? path;
}
