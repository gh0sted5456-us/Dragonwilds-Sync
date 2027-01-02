import { useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";
import { confirm } from "./ConfirmationDialog";
import { SaveButton } from "./SaveButton";
import {
  CheckCircle2,
  FolderOpen,
  Hammer,
  HelpCircle,
  Package,
  RotateCcw,
  ScanSearch,
  ShieldCheck,
  Sparkles,
  Trash2,
  Wrench,
} from "lucide-react";
import type { DiscoveredSaveFile } from "../types";

type WorldPiece = {
  id: string;
  key: number;
  xyz: number[];
  owners?: string[];
  name?: string;
  group?: string;
  status?: "vanilla" | "modded" | "unknown";
};

type Report = {
  pieces: WorldPiece[];
  actors: number;
  count: number;
  links: number;
  repair: boolean;
  changed: boolean;
  ticket: string;
  destination?: string;
  summary?: {
    vanilla: number;
    modded: number;
    unknown: number;
    byMod: Record<string, number>;
  };
};

const modes = [
  {
    id: "clean",
    name: "Repair World",
    badge: "Recommended",
    icon: Wrench,
    description: "Fixes broken building links and damaged records without wiping your base.",
  },
  {
    id: "pieces",
    name: "Remove Pieces",
    badge: null,
    icon: Hammer,
    description: "Pick modded, unknown, or specific building pieces by mod or name.",
  },
  {
    id: "clear",
    name: "Clear Buildings",
    badge: null,
    icon: Trash2,
    description: "Removes all player-built pieces while keeping the rest of the world.",
  },
  {
    id: "reset",
    name: "Reset World",
    badge: null,
    icon: RotateCcw,
    description: "Resets terrain & progress from a fresh empty world while keeping this world's name.",
  },
] as const;
const btn =
  "inline-flex items-center justify-center gap-2 border border-white/10 rounded-lg bg-white/5 hover:bg-white/10 px-3 py-2 text-xs disabled:opacity-40 transition-colors";
const gold =
  "inline-flex items-center justify-center gap-2 rounded-lg border border-amber-300/35 bg-amber-400/15 px-3.5 py-2 text-xs font-semibold text-amber-200 hover:bg-amber-400/25 disabled:opacity-40 transition-colors";
const field = "px-3 py-2 rounded-lg bg-zinc-950 border border-white/10 text-xs text-zinc-200";

export function WorldCleanup({
  worlds,
  initialPath = "",
}: {
  worlds: DiscoveredSaveFile[];
  initialPath?: string;
}) {
  const [path, setPath] = useState(initialPath);
  const [template, setTemplate] = useState("");
  const [mode, setMode] = useState("clean");
  const [selected, setSelected] = useState(new Set<number>());
  const [report, setReport] = useState<Report>();
  const [busy, setBusy] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [error, setError] = useState("");
  const [filter, setFilter] = useState("");
  const [statusFilter, setStatusFilter] = useState<"all" | "modded" | "unknown" | "vanilla">("all");
  const [page, setPage] = useState(0);

  function reset(file: string, next: string) {
    setPath(file);
    setMode(next);
    setTemplate("");
    setSelected(new Set());
    setReport(undefined);
    setDirty(false);
    setError("");
    setPage(0);
    setFilter("");
    setStatusFilter("all");
  }

  async function browse(fresh: boolean) {
    const file = await open({
      multiple: false,
      title: fresh ? "Choose a newly created empty world" : "Open world save",
    });
    if (typeof file !== "string") return;
    if (fresh) {
      setTemplate(file);
      setReport(undefined);
      setError("");
    } else {
      reset(file, mode);
    }
  }

  async function review(write: boolean, overrideMode?: string, overrideSelected?: Set<number>) {
    if (!path || busy) return;
    const effectiveMode = overrideMode ?? mode;
    const effectiveSelected = overrideSelected ?? selected;
    setBusy(true);
    setError("");
    try {
      let output = null;
      if (write) {
        if (dirty || !report?.changed) return;
        if (
          !(await confirm(
            "The exported copy may lose dependent structures, station contents or mod state. Keep the original and test the copy separately.",
            { title: "Export world copy?", kind: "warning", okLabel: "Export copy" }
          ))
        )
          return;
        const folder = await open({
          directory: true,
          multiple: false,
          title: "Export outside the live saves folder",
        });
        if (!folder) return;
        output = [report.ticket, folder];
      }
      const r = await invoke<Report>("world_cleanup", {
        path,
        mode: effectiveMode,
        template: template || null,
        selected: [...effectiveSelected],
        export: output,
      });
      setReport(r);
      setDirty(false);
    } catch (e) {
      setError(String(e));
      setDirty(true);
    } finally {
      setBusy(false);
    }
  }

  function selectPiecesMatching(pred: (p: WorldPiece) => boolean) {
    if (!report) return;
    const next = new Set(selected);
    for (const p of report.pieces) {
      if (pred(p)) next.add(p.key);
    }
    if (mode !== "pieces") {
      setMode("pieces");
    }
    setSelected(next);
    setDirty(true);
  }

  const pieces = (report?.pieces ?? []).filter((r) => {
    if (statusFilter !== "all" && (r.status ?? "unknown") !== statusFilter) return false;
    const q = filter.trim().toLowerCase();
    if (!q) return true;
    return (
      `${r.name ?? ""} ${r.id} #${r.key} ${r.xyz.join(", ")} ${(r.owners ?? []).join(" ")} ${r.status ?? ""}`
        .toLowerCase()
        .includes(q)
    );
  });

  const summary = report?.summary;

  return (
    <div className="space-y-4 text-xs">
      <fieldset
        disabled={busy}
        className="rounded-xl bg-zinc-900/60 border border-white/10 p-5 space-y-5"
      >
        <legend className="sr-only">Clean World</legend>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="flex items-center gap-2 text-base font-semibold text-white">
              <Sparkles size={18} className="text-amber-300" />
              Clean or Repair a World Save
            </h2>
            <p className="text-zinc-400 mt-0.5">
              Fix broken structures or remove leftover modded building pieces in 3 simple steps.
            </p>
          </div>
          <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-400/25 bg-emerald-500/10 px-2.5 py-1 text-[11px] font-medium text-emerald-200">
            <ShieldCheck size={12} /> Safe copy only · original is never modified
          </span>
        </div>

        {/* Step 1: Pick a world */}
        <div className="space-y-2">
          <div className="flex items-center gap-2">
            <span className="inline-flex h-5 w-5 items-center justify-center rounded-full bg-amber-400/20 text-[11px] font-bold text-amber-200">
              1
            </span>
            <span className="font-semibold text-zinc-100">Pick a world save</span>
          </div>
          <div className="flex gap-2">
            <select
              aria-label="World save"
              className={field + " min-w-0 flex-1 focus:border-amber-400/60 focus:outline-none"}
              value={path}
              onChange={(e) => reset(e.target.value, mode)}
            >
              <option value="">Choose a world save…</option>
              {path && !worlds.some((w) => w.path === path) && <option value={path}>{path}</option>}
              {worlds.map((w) => (
                <option key={w.path} value={w.path}>
                  {w.name} · {w.sourceLabel}
                </option>
              ))}
            </select>
            <button type="button" className={btn} onClick={() => void browse(false)}>
              <FolderOpen size={14} /> Browse…
            </button>
          </div>
        </div>

        {/* Step 2: Choose action */}
        <div className="space-y-2">
          <div className="flex items-center gap-2">
            <span className="inline-flex h-5 w-5 items-center justify-center rounded-full bg-amber-400/20 text-[11px] font-bold text-amber-200">
              2
            </span>
            <span className="font-semibold text-zinc-100">Choose what to do</span>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5">
            {modes.map(({ id, name, badge, icon: Icon, description }) => {
              const active = mode === id;
              return (
                <button
                  key={id}
                  type="button"
                  aria-pressed={active}
                  className={
                    "text-left flex flex-col gap-1.5 rounded-xl border p-3 transition-all " +
                    (active
                      ? "border-amber-400/60 bg-amber-400/10 text-zinc-100 shadow-[inset_0_1px_0_rgba(255,255,255,0.06)]"
                      : "border-white/10 bg-white/[0.02] text-zinc-300 hover:bg-white/[0.05] hover:border-white/20")
                  }
                  onClick={() => reset(path, id)}
                >
                  <div className="flex items-center gap-2">
                    <Icon size={14} className={active ? "text-amber-300 shrink-0" : "text-zinc-400 shrink-0"} />
                    <span className="font-semibold text-[12.5px]">{name}</span>
                    {badge && (
                      <span className="ml-auto rounded-full bg-amber-400/20 px-1.5 py-0.5 text-[9.5px] font-semibold text-amber-200">
                        {badge}
                      </span>
                    )}
                  </div>
                  <span className="text-[11px] leading-relaxed text-zinc-400">{description}</span>
                </button>
              );
            })}
          </div>
        </div>

        {mode === "reset" && (
          <div className="rounded-lg border border-amber-400/25 bg-amber-500/10 p-3 space-y-2">
            <p className="text-amber-200">
              Create a fresh empty world in Dragonwilds with the same map and difficulty, then select it below.
            </p>
            <button type="button" className={btn + " max-w-full break-all"} onClick={() => void browse(true)}>
              <FolderOpen size={14} /> {template || "Choose fresh empty world…"}
            </button>
          </div>
        )}

        {/* Step 3: Preview & Save */}
        <div className="flex flex-wrap items-center gap-3 pt-1 border-t border-white/[0.07]">
          <span className="inline-flex h-5 w-5 items-center justify-center rounded-full bg-amber-400/20 text-[11px] font-bold text-amber-200">
            3
          </span>
          <button
            type="button"
            className={gold}
            disabled={!path || (mode === "reset" && !template)}
            onClick={() => void review(false)}
          >
            <ScanSearch size={15} />
            {busy ? "Scanning world…" : dirty ? "Update preview" : "Preview world"}
          </button>
          {report && (
            <span className="text-zinc-400">
              {report.pieces.length.toLocaleString()} building pieces found
            </span>
          )}
        </div>
      </fieldset>

      {error && (
        <p role="alert" className="text-rose-300">
          {error}
        </p>
      )}

      {report && (
        <fieldset
          disabled={busy}
          className="rounded-xl bg-zinc-900/60 border border-white/10 p-5 space-y-3"
        >
          {/* World Piece Audit Breakdown */}
          {summary && (
            <div className="rounded-lg border border-white/[0.08] bg-black/25 p-3 space-y-2">
              <div className="flex flex-wrap items-center gap-3 text-[11px]">
                <span className="inline-flex items-center gap-1 text-emerald-300">
                  <CheckCircle2 size={12} /> {summary.vanilla.toLocaleString()} vanilla (RSDW Archive)
                </span>
                <span className="inline-flex items-center gap-1 text-amber-200">
                  <Package size={12} /> {summary.modded.toLocaleString()} confirmed modded
                </span>
                <span className="inline-flex items-center gap-1 text-rose-300">
                  <HelpCircle size={12} /> {summary.unknown.toLocaleString()} unknown / uninstalled mod
                </span>
              </div>
              {(summary.modded > 0 || summary.unknown > 0) && (
                <div className="flex flex-wrap items-center gap-1.5 pt-1">
                  {summary.modded > 0 && (
                    <button
                      type="button"
                      onClick={() => selectPiecesMatching((p) => p.status === "modded")}
                      className="px-2.5 py-1 rounded-md border border-amber-400/35 bg-amber-400/15 hover:bg-amber-400/25 text-amber-200 text-[11px] font-medium"
                    >
                      Select all modded ({summary.modded})
                    </button>
                  )}
                  {summary.unknown > 0 && (
                    <button
                      type="button"
                      onClick={() => selectPiecesMatching((p) => p.status === "unknown")}
                      className="px-2.5 py-1 rounded-md border border-rose-400/35 bg-rose-500/15 hover:bg-rose-500/25 text-rose-200 text-[11px] font-medium"
                    >
                      Select unknown / orphaned ({summary.unknown})
                    </button>
                  )}
                  {Object.entries(summary.byMod).map(([modName, cnt]) => (
                    <button
                      key={modName}
                      type="button"
                      onClick={() =>
                        selectPiecesMatching((p) => Boolean(p.owners?.includes(modName)))
                      }
                      className="px-2 py-1 rounded-md border border-white/10 bg-white/[0.05] hover:bg-white/10 text-zinc-200 text-[11px]"
                    >
                      + {modName} ({cnt})
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}

          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="space-y-1">
              <h3 className="text-sm font-semibold text-white">
                {dirty
                  ? "Update the preview to review changes"
                  : mode === "reset"
                    ? "Replace world state from the fresh world"
                    : report.changed
                      ? "Changes to the copy"
                      : "No changes selected"}
              </h3>
              {!dirty && mode !== "reset" && (
                <p className="text-zinc-400">
                  {report.count} {report.count === 1 ? "piece" : "pieces"} · {report.actors} linked{" "}
                  {report.actors === 1 ? "object" : "objects"} · {report.links}{" "}
                  {report.links === 1 ? "link" : "links"} removed
                </p>
              )}
              {report.repair && mode !== "reset" && (
                <p className="text-amber-200">
                  The building manager record length will also be repaired.
                </p>
              )}
            </div>
            {dirty ? (
              <button
                type="button"
                className={btn + " !border-amber-300/30 !bg-amber-300/10 !text-amber-200"}
                onClick={() => void review(false)}
              >
                Update preview
              </button>
            ) : (
              <SaveButton
                disabled={busy || !report.changed || dirty}
                onClick={() => void review(true)}
              >
                Save world copy
              </SaveButton>
            )}
          </div>

          {!dirty && report.destination && (
            <p className="text-emerald-300 break-all">Verified copy · {report.destination}</p>
          )}

          {mode === "pieces" && (
            <>
              <div className="flex flex-wrap gap-2 items-center">
                <select
                  aria-label="Filter piece status"
                  value={statusFilter}
                  onChange={(e) => {
                    setStatusFilter(e.target.value as typeof statusFilter);
                    setPage(0);
                  }}
                  className={field}
                >
                  <option value="all">All pieces</option>
                  <option value="modded">Modded only</option>
                  <option value="unknown">Unknown only</option>
                  <option value="vanilla">Vanilla only</option>
                </select>
                <input
                  placeholder="Filter by building name, mod, piece #, ID or coordinates"
                  className={field + " flex-1 min-w-44"}
                  value={filter}
                  onChange={(e) => {
                    setFilter(e.target.value);
                    setPage(0);
                  }}
                />
                <button
                  className={btn}
                  onClick={() => {
                    setSelected(new Set([...selected, ...pieces.map((p) => p.key)]));
                    setDirty(true);
                  }}
                >
                  Select matches ({pieces.length})
                </button>
                <button
                  className={btn}
                  onClick={() => {
                    setSelected(new Set());
                    setDirty(true);
                  }}
                >
                  Clear ({selected.size})
                </button>
              </div>
              <div className="max-h-72 overflow-auto divide-y divide-white/5">
                {pieces.slice(page * 100, page * 100 + 100).map((r) => (
                  <label
                    className="flex flex-wrap gap-2.5 items-center py-2 px-1 hover:bg-white/[0.025] rounded cursor-pointer"
                    key={r.key}
                  >
                    <input
                      type="checkbox"
                      className="accent-amber-400"
                      checked={selected.has(r.key)}
                      onChange={(e) => {
                        const next = new Set(selected);
                        if (e.target.checked) next.add(r.key);
                        else next.delete(r.key);
                        setSelected(next);
                        setDirty(true);
                      }}
                    />
                    <span className="font-mono text-zinc-500 w-14">#{r.key}</span>
                    <span
                      className={`px-1.5 py-0.2 rounded text-[10px] font-semibold ${
                        r.status === "modded"
                          ? "bg-amber-400/15 text-amber-200 border border-amber-400/30"
                          : r.status === "vanilla"
                            ? "bg-emerald-500/15 text-emerald-300"
                            : "bg-rose-500/15 text-rose-200 border border-rose-400/30"
                      }`}
                    >
                      {r.status === "modded"
                        ? "Modded"
                        : r.status === "vanilla"
                          ? "Vanilla"
                          : "Unknown"}
                    </span>
                    <span className="font-medium text-zinc-100">
                      {r.name || r.id}
                    </span>
                    {r.name && (
                      <code className="text-[10.5px] text-zinc-500">{r.id}</code>
                    )}
                    {r.owners && (
                      <span className="text-amber-200 text-[11px] truncate">
                        {r.owners.join(", ")}
                      </span>
                    )}
                    <span className="ml-auto font-mono text-[11px] text-zinc-500">
                      XYZ · {r.xyz.join(", ")}
                    </span>
                  </label>
                ))}
              </div>
              {pieces.length > 100 && (
                <div className="flex justify-end gap-2">
                  <button
                    className={btn}
                    disabled={!page}
                    onClick={() => setPage(page - 1)}
                  >
                    Previous
                  </button>
                  <button
                    className={btn}
                    disabled={(page + 1) * 100 >= pieces.length}
                    onClick={() => setPage(page + 1)}
                  >
                    Next
                  </button>
                </div>
              )}
            </>
          )}
        </fieldset>
      )}
    </div>
  );
}
