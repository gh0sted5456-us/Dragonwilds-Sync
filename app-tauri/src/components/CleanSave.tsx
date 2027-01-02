import { useEffect, useMemo, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";
import { revealItemInDir } from "@tauri-apps/plugin-opener";
import { confirm } from "./ConfirmationDialog";
import { SaveButton } from "./SaveButton";
import { openLink } from "../lib/providerLinks";
import {
  CheckCircle2,
  ChevronDown,
  CloudDownload,
  Database,
  ExternalLink,
  FolderOpen,
  HelpCircle,
  ListChecks,
  Loader2,
  Package,
  RotateCcw,
  ScanSearch,
  Search,
  ShieldCheck,
  Sliders,
  Sparkles,
  Trash2,
} from "lucide-react";
import type { DiscoveredSaveFile } from "../types";

type Level = "targeted" | "confirmed" | "vanilla";
type Ids = Record<string, string[]>;

interface ArchiveStatus {
  bundledVersion: string;
  bundledRevision: string;
  bundledRecords: number;
  liveVersion: string | null;
  liveRevision: string | null;
  liveSyncedAt: string | null;
  liveRecords: number;
  repoUrl: string;
}

interface CatalogInfo {
  packages: number;
  fileIds: number;
  build: string;
  version: string;
  ids: number;
  ledgers: number;
  healthy: number;
  modLabels?: number;
  archive?: {
    source: string;
    version: string;
    revision: string;
    syncedAt: string | null;
    liveRecords: number;
    bundledRecords: number;
  };
}

interface AuditRecordDetail {
  id: string;
  kind: string;
  status: "vanilla" | "modded_removed" | "modded_kept" | "unknown_removed" | "unknown_kept" | string;
  name?: string | null;
  code?: string | null;
  group?: string | null;
  source: string;
  owners: string[];
  locations: string[];
}

interface Preview {
  fingerprint: string;
  version: number;
  characterName?: string | null;
  saveFormat?: string | null;
  rssavesSidecar?: string | null;
  catalog: CatalogInfo;
  summary: {
    changes: Record<string, number>;
    kept: number;
    keptByKind?: Record<string, number>;
    extensionSections?: string[];
    unverified: Ids;
    removed: Ids;
    matched: Record<string, Ids>;
    details?: AuditRecordDetail[];
  };
  destination: string | null;
}

type DetailTab = "overview" | "removed" | "unknown" | "vanilla";

const btn =
  "inline-flex items-center justify-center gap-1.5 rounded-lg border border-white/10 bg-white/5 px-3 py-2 text-xs text-zinc-200 hover:bg-white/10 disabled:opacity-40 transition-colors";
const gold =
  btn + " !border-amber-300/25 !bg-amber-300/10 !text-amber-200 hover:!bg-amber-300/15";
const panel = "rounded-xl border border-white/10 bg-zinc-900/60 p-4 space-y-3";

function kindPillClass(kind: string): string {
  switch (kind) {
    case "Item":
      return "bg-sky-500/15 text-sky-200 border-sky-400/30";
    case "Building":
      return "bg-amber-500/15 text-amber-200 border-amber-400/30";
    case "Recipe":
      return "bg-emerald-500/15 text-emerald-200 border-emerald-400/30";
    case "Spell":
    case "Prayer":
      return "bg-purple-500/15 text-purple-200 border-purple-400/30";
    case "Mount":
      return "bg-orange-500/15 text-orange-200 border-orange-400/30";
    case "Quest":
    case "Journal":
      return "bg-indigo-500/15 text-indigo-200 border-indigo-400/30";
    case "Appearance":
    case "Section":
      return "bg-rose-500/15 text-rose-200 border-rose-400/30";
    default:
      return "bg-white/10 text-zinc-300 border-white/15";
  }
}

export function CleanSave({
  saves,
  initialPath = "",
}: {
  saves: DiscoveredSaveFile[];
  initialPath?: string;
}) {
  const [level, setLevel] = useState<Level>("confirmed");
  const [owners, setOwners] = useState<string[]>([]);
  const [path, setPath] = useState(initialPath);
  const [preview, setPreview] = useState<Preview>();
  const [busy, setBusy] = useState(false);
  const [syncingArchive, setSyncingArchive] = useState(false);
  const [archiveStatus, setArchiveStatus] = useState<ArchiveStatus | null>(null);
  const [error, setError] = useState("");
  const [note, setNote] = useState("");
  const [selected, setSelected] = useState<Ids>({});
  const [review, setReview] = useState<Ids>({});
  const [dirty, setDirty] = useState(false);
  const [detailTab, setDetailTab] = useState<DetailTab>("overview");
  const [showAllMods, setShowAllMods] = useState(false);
  const [search, setSearch] = useState("");
  const [kindFilter, setKindFilter] = useState("all");

  async function loadArchiveStatus() {
    try {
      const s = await invoke<ArchiveStatus>("rsdw_archive_catalog_status");
      setArchiveStatus(s);
    } catch {
      /* optional */
    }
  }

  useEffect(() => {
    void loadArchiveStatus();
  }, []);

  async function syncArchiveFromGitHub() {
    if (syncingArchive || busy) return;
    setSyncingArchive(true);
    setError("");
    setNote("");
    try {
      const res = await invoke<{
        version: string;
        revision: string;
        records: number;
        items: number;
        recipes: number;
        quests: number;
        spells: number;
      }>("sync_rsdw_archive_catalog");
      await loadArchiveStatus();
      setNote(
        `Synced RSDW Archive v${res.version} (${res.revision.slice(0, 7)}) from GitHub · ${res.records.toLocaleString()} labeled records (${res.items} items, ${res.recipes} recipes, ${res.quests} quests, ${res.spells} spells).`
      );
      if (preview && path) {
        setDirty(true);
      }
    } catch (e) {
      setError(String(e));
    } finally {
      setSyncingArchive(false);
    }
  }

  function choose(next: string) {
    setPath(next);
    setOwners([]);
    setPreview(undefined);
    setError("");
    setSelected({});
    setReview({});
    setNote("");
    setDirty(false);
    setDetailTab("overview");
    setSearch("");
    setKindFilter("all");
  }

  useEffect(() => {
    function drop(e: Event) {
      if (!busy) choose((e as CustomEvent<string>).detail);
    }
    window.addEventListener("sync-clean-drop", drop);
    return () => window.removeEventListener("sync-clean-drop", drop);
  }, [busy]);

  async function importManifest() {
    setBusy(true);
    setNote("");
    setError("");
    try {
      const file = await open({
        multiple: false,
        title: "Add save identifiers from a mod",
        filters: [{ name: "Mod save manifest", extensions: ["json", "zip"] }],
      });
      if (typeof file !== "string") return;
      const report = await invoke<{
        name: string;
        modId: string;
        entries: number;
        fingerprint: string;
      }>("import_save_manifest", { path: file });
      choose(path);
      setNote(
        `Added ${report.name} (${report.modId}) · ${report.entries} declared IDs · ${report.fingerprint.slice(0, 12)}. Preview to see matches.`
      );
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }

  async function browse(reference: boolean) {
    setError("");
    let file: string | string[] | null;
    try {
      file = await open({
        multiple: false,
        title: reference ? "Choose a known vanilla character" : "Choose a character save",
      });
    } catch (e) {
      setError(String(e));
      return;
    }
    if (typeof file !== "string") return;
    if (!reference) {
      choose(file);
      return;
    }
    if (
      !(await confirm(
        "Only use a character you know has never used mods. Sync will protect the IDs in this file for the same save version. It stores the IDs and a file fingerprint locally.",
        { title: "Trust this vanilla character?", okLabel: "Trust character" }
      ))
    )
      return;
    setBusy(true);
    setError("");
    try {
      const info = await invoke<CatalogInfo>("clean_character", {
        path: file,
        selected: {},
        healthy: true,
        export: null,
      });
      choose(path);
      setNote(
        `Protected IDs from ${info.healthy} healthy character reference(s) of this save version. Preview again to see the updated list.`
      );
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }

  async function run(exporting: boolean) {
    if (!path || busy) return;
    setBusy(true);
    setError("");
    setNote("");
    try {
      if (
        exporting &&
        level === "vanilla" &&
        !(await confirm(
          "Revert to Vanilla removes every unrecognized ID in supported fields, including newer game content missing from the RSDW Archive catalog. Sync RSDW Archive first if a new patch dropped, review the list, and keep your original save.",
          { title: "Export vanilla character?", kind: "warning", okLabel: "Export character" }
        ))
      )
        return;
      const dir = exporting
        ? await open({
            directory: true,
            multiple: false,
            title: "Choose a folder outside your live saves",
          })
        : null;
      if (exporting && (!dir || dirty || !preview)) return;
      const result = await invoke<Preview>("clean_character", {
        path,
        selected: level === "confirmed" ? selected : {},
        healthy: false,
        policy: { level, owners },
        export: dir ? [preview?.fingerprint, dir] : null,
      });
      setPreview(result);
      const choices = { ...result.summary.unverified };
      for (const [kind, ids] of Object.entries(selected)) {
        if (ids.length)
          choices[kind] = [...new Set([...(choices[kind] || []), ...ids])].sort();
      }
      setReview(choices);
      setDirty(false);
      if (result.destination) setNote("Verified new character file · " + result.destination);
    } catch (e) {
      setError(String(e));
      setPreview(undefined);
    } finally {
      setBusy(false);
    }
  }

  function mark(kind: string, ids: string[]) {
    setSelected({ ...selected, [kind]: ids });
    setDirty(true);
    setNote("");
  }

  function toggleUnknownId(kind: string, id: string, checked: boolean) {
    const cur = selected[kind] ?? [];
    const next = checked ? [...new Set([...cur, id])] : cur.filter((x) => x !== id);
    mark(kind, next);
  }

  const details = preview?.summary.details ?? [];
  const removedDetails = useMemo(
    () => details.filter((d) => d.status === "modded_removed" || d.status === "unknown_removed"),
    [details]
  );
  const moddedDetails = useMemo(
    () => details.filter((d) => d.status === "modded_removed" || d.status === "modded_kept"),
    [details]
  );
  const unknownDetails = useMemo(
    () => details.filter((d) => d.status === "unknown_kept" || d.status === "unknown_removed"),
    [details]
  );
  const vanillaDetails = useMemo(
    () => details.filter((d) => d.status === "vanilla"),
    [details]
  );

  const detailByKey = useMemo(() => {
    const map = new Map<string, AuditRecordDetail>();
    for (const d of details) {
      map.set(`${d.kind}:${d.id}`, d);
    }
    return map;
  }, [details]);

  const changes = Object.entries(preview?.summary.changes ?? {});
  const unknownCount = Object.values(preview?.summary.unverified ?? {}).flat().length;
  const custom = path && !saves.some((s) => s.path === path);

  const filterList = (list: AuditRecordDetail[]) => {
    const q = search.trim().toLowerCase();
    return list.filter((d) => {
      if (kindFilter !== "all" && d.kind !== kindFilter) return false;
      if (!q) return true;
      return (
        d.id.toLowerCase().includes(q) ||
        (d.name || "").toLowerCase().includes(q) ||
        (d.code || "").toLowerCase().includes(q) ||
        d.kind.toLowerCase().includes(q) ||
        d.owners.some((o) => o.toLowerCase().includes(q)) ||
        d.locations.some((l) => l.toLowerCase().includes(q))
      );
    });
  };

  const activeKinds = useMemo(() => {
    const s = new Set<string>();
    for (const d of details) s.add(d.kind);
    return Array.from(s).sort();
  }, [details]);

  function renderDetailRow(d: AuditRecordDetail, selectableUnknown = false) {
    const isChecked = (selected[d.kind] ?? []).includes(d.id);
    const isModded = d.owners.length > 0;
    return (
      <div
        key={`${d.kind}:${d.id}`}
        className="py-2 px-2.5 flex flex-wrap items-start justify-between gap-2 hover:bg-white/[0.025] rounded-lg"
      >
        <div className="flex items-start gap-2.5 min-w-0 flex-1">
          {selectableUnknown && (
            <input
              type="checkbox"
              className="mt-1 accent-amber-400 shrink-0"
              checked={isChecked}
              onChange={(e) => toggleUnknownId(d.kind, d.id, e.target.checked)}
            />
          )}
          <div className="min-w-0 flex-1 space-y-0.5">
            <div className="flex items-center gap-1.5 flex-wrap">
              <span
                className={`px-1.5 py-0.2 rounded border text-[10px] font-semibold ${kindPillClass(
                  d.kind
                )}`}
              >
                {d.kind}
              </span>
              <span className="font-semibold text-zinc-100 break-words">
                {d.name || d.code || d.id}
              </span>
              {d.owners.map((owner) => (
                <span
                  key={owner}
                  className="inline-flex items-center gap-1 px-1.5 py-0.2 rounded bg-amber-400/15 text-amber-200 border border-amber-400/30 text-[10px] font-medium"
                >
                  <Package size={10} /> {owner}
                </span>
              ))}
              {d.status === "vanilla" && (
                <span className="px-1.5 py-0.2 rounded bg-emerald-500/15 text-emerald-300 text-[10px]">
                  RSDW Archive
                </span>
              )}
              {!isModded && d.status !== "vanilla" && (
                <span className="px-1.5 py-0.2 rounded bg-zinc-700/60 text-zinc-300 text-[10px]">
                  Unregistered ID
                </span>
              )}
            </div>
            <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-[11px] text-zinc-400">
              <code className="text-zinc-500 select-text">{d.id}</code>
              {d.code && d.code !== d.name && (
                <span className="font-mono text-zinc-500">{d.code}</span>
              )}
              {d.locations.length > 0 && (
                <span className="text-sky-300/90">
                  Found in: {d.locations.join(" · ")}
                </span>
              )}
            </div>
          </div>
        </div>
      </div>
    );
  }

  const matchedEntries = preview ? Object.entries(preview.summary.matched) : [];
  const visibleMatchedEntries =
    level === "targeted" || showAllMods ? matchedEntries : matchedEntries.slice(0, 8);

  return (
    <fieldset data-clean-save disabled={busy} className="min-w-0 space-y-4 text-xs text-zinc-300">
      {/* Guided 3-Step Character Cleanup Card */}
      <section className={panel + " space-y-5"}>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="flex items-center gap-2 text-base font-semibold text-white">
              <ShieldCheck size={18} className="text-amber-300" />
              Clean a Character Save
            </h2>
            <p className="text-zinc-400 mt-0.5">
              Remove leftover mod items, recipes, and skills in 3 quick steps.
            </p>
          </div>
          <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-400/25 bg-emerald-500/10 px-2.5 py-1 text-[11px] font-medium text-emerald-200">
            <ShieldCheck size={12} /> Safe copy only · original is never modified
          </span>
        </div>

        {/* Step 1: Pick a character */}
        <div className="space-y-2">
          <div className="flex items-center gap-2">
            <span className="inline-flex h-5 w-5 items-center justify-center rounded-full bg-amber-400/20 text-[11px] font-bold text-amber-200">
              1
            </span>
            <span className="font-semibold text-zinc-100">Pick a character save</span>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <select
              aria-label="Character save"
              value={path}
              onChange={(e) => {
                setShowAllMods(false);
                choose(e.target.value);
              }}
              className="min-w-0 flex-1 rounded-lg border border-white/10 bg-zinc-950 px-3 py-2 text-zinc-200 focus:border-amber-400/60 focus:outline-none"
            >
              <option value="">Choose a character save or drop a file here…</option>
              {custom && <option value={path}>{path.split(/[\\/]/).pop()}</option>}
              {saves.map((s) => (
                <option key={s.path} value={s.path}>
                  {s.name} · {s.sourceLabel}
                </option>
              ))}
            </select>
            <button type="button" className={btn} onClick={() => void browse(false)}>
              <FolderOpen size={14} /> Browse…
            </button>
          </div>
        </div>

        {/* Step 2: Choose what to remove */}
        <div className="space-y-2">
          <div className="flex items-center gap-2">
            <span className="inline-flex h-5 w-5 items-center justify-center rounded-full bg-amber-400/20 text-[11px] font-bold text-amber-200">
              2
            </span>
            <span className="font-semibold text-zinc-100">Choose what to remove</span>
          </div>
          <div
            role="group"
            aria-label="Cleanup mode"
            className="grid grid-cols-1 sm:grid-cols-3 gap-2.5"
          >
            {(
              [
                {
                  value: "confirmed" as const,
                  label: "Remove Modded Data",
                  badge: "Recommended",
                  icon: Sparkles,
                  desc: "Removes confirmed mod items, unlocks, and mod sections while keeping vanilla progress safe.",
                },
                {
                  value: "targeted" as const,
                  label: "Pick Specific Mods",
                  badge: null,
                  icon: Sliders,
                  desc: "Choose exactly which mods to strip while leaving all other mods untouched.",
                },
                {
                  value: "vanilla" as const,
                  label: "Reset to Vanilla",
                  badge: null,
                  icon: RotateCcw,
                  desc: "Removes every non-vanilla record so this character loads in an unmodded game.",
                },
              ] as const
            ).map(({ value, label, badge, icon: Icon, desc }) => {
              const active = level === value;
              return (
                <button
                  key={value}
                  type="button"
                  aria-pressed={active}
                  onClick={() => {
                    if (level !== value) {
                      setLevel(value);
                      choose(path);
                    }
                  }}
                  className={`text-left rounded-xl border p-3 transition-all flex flex-col gap-1.5 ${
                    active
                      ? "border-amber-400/60 bg-amber-400/10 text-zinc-100 shadow-[inset_0_1px_0_rgba(255,255,255,0.06)]"
                      : "border-white/10 bg-white/[0.02] text-zinc-300 hover:bg-white/[0.05] hover:border-white/20"
                  }`}
                >
                  <div className="flex items-center gap-2">
                    <Icon size={14} className={active ? "text-amber-300 shrink-0" : "text-zinc-400 shrink-0"} />
                    <span className="font-semibold text-[12.5px]">{label}</span>
                    {badge && (
                      <span className="ml-auto rounded-full bg-amber-400/20 px-1.5 py-0.5 text-[9.5px] font-semibold text-amber-200">
                        {badge}
                      </span>
                    )}
                  </div>
                  <span className="text-[11px] leading-relaxed text-zinc-400">{desc}</span>
                </button>
              );
            })}
          </div>
        </div>

        {/* Step 3: Preview & Export + Compact Catalog Line */}
        <div className="flex flex-wrap items-center justify-between gap-3 pt-1 border-t border-white/[0.07]">
          <div className="flex flex-wrap items-center gap-2.5">
            <span className="inline-flex h-5 w-5 items-center justify-center rounded-full bg-amber-400/20 text-[11px] font-bold text-amber-200">
              3
            </span>
            <button
              type="button"
              className={gold}
              disabled={!path || busy}
              onClick={() => void run(false)}
            >
              <ScanSearch size={15} />
              {busy ? "Scanning save…" : preview ? "Re-scan save" : "Preview changes"}
            </button>
            {preview && !dirty && (
              <SaveButton
                disabled={busy || (level === "targeted" && !changes.length)}
                onClick={() => void run(true)}
              >
                Save clean copy
              </SaveButton>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2 text-[11px] text-zinc-400">
            <span
              className="inline-flex items-center gap-1.5 rounded-lg border border-white/[0.08] bg-black/25 px-2.5 py-1"
              title={
                archiveStatus
                  ? `${archiveStatus.bundledRecords.toLocaleString()} vanilla items, recipes, buildings, journals, spells & quests from RSDW Archive`
                  : "Vanilla item catalog"
              }
            >
              <Database size={12} className="text-amber-300" />
              <span>
                Vanilla catalog{" "}
                {archiveStatus ? `v${archiveStatus.liveVersion || archiveStatus.bundledVersion}` : ""}
              </span>
              {archiveStatus && archiveStatus.liveRecords > 0 && (
                <span className="text-emerald-300">· Live</span>
              )}
            </span>
            <button
              type="button"
              disabled={syncingArchive || busy}
              onClick={() => void syncArchiveFromGitHub()}
              className="inline-flex items-center gap-1 rounded-lg border border-white/10 bg-white/[0.04] hover:bg-white/[0.09] px-2.5 py-1 text-[11px] text-zinc-200 disabled:opacity-40"
              title="Update vanilla item list from RSDW Archive on GitHub after game patches"
            >
              {syncingArchive ? (
                <Loader2 size={12} className="animate-spin" />
              ) : (
                <CloudDownload size={12} />
              )}
              {syncingArchive ? "Updating…" : "Update catalog"}
            </button>
          </div>
        </div>

        {/* Collapsible Advanced Tools (out of the way for normal users) */}
        <details className="rounded-lg border border-white/[0.06] bg-black/20 px-3 py-2">
          <summary className="cursor-pointer select-none text-[11px] font-medium text-zinc-400 hover:text-zinc-200 flex items-center gap-1.5">
            <ChevronDown size={13} className="shrink-0" />
            Advanced options (custom mod IDs, vanilla reference saves, catalog info)
          </summary>
          <div className="pt-3 space-y-2.5">
            {path && (
              <p className="break-all select-text font-mono text-[11px] text-zinc-400">
                Selected file: {path}
              </p>
            )}
            <div className="flex flex-wrap gap-2">
              <button type="button" className={btn} onClick={() => void importManifest()}>
                Import mod IDs (JSON/ZIP)
              </button>
              <button type="button" className={btn} onClick={() => void browse(true)}>
                Trust a vanilla reference save
              </button>
              <button
                type="button"
                onClick={() => void openLink("https://github.com/RSDWArchive/RSDWTools")}
                className={btn}
                title="Open RSDWArchive/RSDWTools on GitHub"
              >
                <ExternalLink size={13} /> RSDW Archive on GitHub
              </button>
            </div>
            {archiveStatus && (
              <p className="text-[11px] text-zinc-500">
                Catalog v{archiveStatus.liveVersion || archiveStatus.bundledVersion} (
                {(archiveStatus.liveRevision || archiveStatus.bundledRevision).slice(0, 7)}) ·{" "}
                {archiveStatus.bundledRecords.toLocaleString()} bundled records
                {archiveStatus.liveSyncedAt
                  ? ` · Synced ${new Date(archiveStatus.liveSyncedAt).toLocaleDateString()}`
                  : ""}
              </p>
            )}
            {preview && (
              <p className="text-[11px] text-zinc-500 select-text">
                Save v{preview.version}
                {preview.saveFormat ? ` (${preview.saveFormat})` : ""} ·{" "}
                {preview.catalog.ids.toLocaleString()} protected IDs ·{" "}
                {preview.catalog.modLabels ?? 0} labeled mod records ·{" "}
                {preview.catalog.ledgers} mod lists
              </p>
            )}
          </div>
        </details>

        {error && (
          <p role="alert" className="rounded-lg border border-rose-400/30 bg-rose-500/10 px-3 py-2 text-rose-200">
            {error}
          </p>
        )}
        {note && (
          <p role="status" className="rounded-lg border border-emerald-400/30 bg-emerald-500/10 px-3 py-2 select-text break-all text-emerald-200">
            {note}
          </p>
        )}
      </section>

      {/* Audit & Preview Results */}
      {preview && (
        <section className={panel}>
          {/* Character Audit Summary Strip */}
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/[0.08] pb-3">
            <div className="space-y-1.5">
              <div className="flex items-center gap-2 flex-wrap">
                <h3 className="text-sm font-semibold text-white">
                  {dirty
                    ? "Selection changed — click Update preview"
                    : preview.characterName
                      ? `${preview.characterName} — Preview Ready`
                      : "Character Preview Ready"}
                </h3>
                {(preview.summary.extensionSections?.length ?? 0) > 0 && (
                  <span className="px-2 py-0.5 rounded-full bg-rose-500/15 text-rose-200 border border-rose-400/30 text-[10px]">
                    Mod data: {preview.summary.extensionSections!.join(", ")}
                  </span>
                )}
                {preview.rssavesSidecar && (
                  <button
                    type="button"
                    onClick={() => void revealItemInDir(preview.rssavesSidecar!)}
                    title={`Open RSSaves sidecar: ${preview.rssavesSidecar}`}
                    className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-emerald-500/15 text-emerald-200 border border-emerald-400/30 hover:bg-emerald-500/25 text-[10px]"
                  >
                    <Database size={10} /> RSSaves sidecar
                  </button>
                )}
              </div>
              <div className="flex flex-wrap items-center gap-2 text-[11px]">
                <span className="inline-flex items-center gap-1 rounded-md bg-emerald-500/10 border border-emerald-400/20 px-2 py-0.5 text-emerald-200">
                  <CheckCircle2 size={12} /> {preview.summary.kept.toLocaleString()} vanilla safe
                </span>
                <span className="inline-flex items-center gap-1 rounded-md bg-amber-400/10 border border-amber-400/20 px-2 py-0.5 text-amber-200">
                  <Package size={12} /> {matchedEntries.length} mod
                  {matchedEntries.length === 1 ? "" : "s"} ({moddedDetails.length.toLocaleString()} records)
                </span>
                <span className="inline-flex items-center gap-1 rounded-md bg-rose-500/10 border border-rose-400/20 px-2 py-0.5 text-rose-200">
                  <Trash2 size={12} /> {removedDetails.length} will remove
                </span>
                {unknownCount > 0 && (
                  <span className="inline-flex items-center gap-1 rounded-md bg-white/[0.05] border border-white/10 px-2 py-0.5 text-zinc-300">
                    <HelpCircle size={12} /> {unknownCount} kept (unverified)
                  </span>
                )}
              </div>
            </div>

            <div className="flex items-center gap-2">
              {dirty ? (
                <button type="button" className={gold} onClick={() => void run(false)}>
                  Update preview
                </button>
              ) : (
                <SaveButton
                  disabled={busy || (level === "targeted" && !changes.length)}
                  onClick={() => void run(true)}
                >
                  Save clean copy
                </SaveButton>
              )}
            </div>
          </div>

          {/* Detected Mods Selector / Chips */}
          <div className="space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h4 className="font-medium text-zinc-200">
                {level === "targeted"
                  ? "Check the mods you want to remove"
                  : `Mods found in this save (${matchedEntries.length})`}
              </h4>
              {level === "targeted" && matchedEntries.length > 0 && (
                <div className="flex items-center gap-2 text-[11px]">
                  <button
                    type="button"
                    onClick={() => {
                      setOwners(matchedEntries.map(([m]) => m));
                      setDirty(true);
                      setNote("");
                    }}
                    className="text-amber-300 hover:underline"
                  >
                    Select all
                  </button>
                  {owners.length > 0 && (
                    <button
                      type="button"
                      onClick={() => {
                        setOwners([]);
                        setDirty(true);
                        setNote("");
                      }}
                      className="text-zinc-400 hover:text-zinc-200 hover:underline"
                    >
                      Clear
                    </button>
                  )}
                </div>
              )}
              {level !== "targeted" && matchedEntries.length > 8 && (
                <button
                  type="button"
                  onClick={() => setShowAllMods((v) => !v)}
                  className="text-[11px] text-amber-300 hover:underline"
                >
                  {showAllMods ? "Show fewer" : `Show all ${matchedEntries.length} mods`}
                </button>
              )}
            </div>
            {matchedEntries.length === 0 ? (
              <p className="text-zinc-500">
                No known mods matched in this save. If you already uninstalled a mod, check the Needs Review tab below.
              </p>
            ) : (
              <div className="flex max-h-44 flex-wrap gap-1.5 overflow-y-auto">
                {visibleMatchedEntries.map(([mod, ids]) => {
                  const total = Object.values(ids).flat().length;
                  const breakdown = Object.entries(ids)
                    .map(([k, list]) => `${k}: ${list.length}`)
                    .join(" · ");
                  const checked = owners.includes(mod);
                  return (
                    <label
                      key={mod}
                      title={breakdown}
                      className={`inline-flex items-center gap-2 rounded-lg border px-2.5 py-1 transition-colors ${
                        level === "targeted" ? "cursor-pointer " : ""
                      }${
                        level === "targeted" && checked
                          ? "border-amber-400/50 bg-amber-400/15 text-amber-100"
                          : "border-white/10 bg-white/[0.04] text-zinc-200 hover:bg-white/[0.08]"
                      }`}
                    >
                      {level === "targeted" && (
                        <input
                          type="checkbox"
                          checked={checked}
                          className="accent-amber-400"
                          onChange={(e) => {
                            setOwners(
                              e.target.checked
                                ? [...owners, mod]
                                : owners.filter((o) => o !== mod)
                            );
                            setDirty(true);
                            setNote("");
                          }}
                        />
                      )}
                      <span className="font-medium">{mod}</span>
                      <span className="text-[10.5px] text-zinc-400 font-mono">
                        {total}
                      </span>
                    </label>
                  );
                })}
              </div>
            )}
          </div>

          {/* Sub-Tabs for Rich Human-Readable Inspection */}
          {!dirty && (
            <>
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/[0.08] pb-2 pt-1">
                <div className="flex flex-wrap items-center gap-1" role="tablist">
                  {(
                    [
                      { id: "overview", label: "Summary", icon: ListChecks, count: changes.length },
                      { id: "removed", label: "Will Remove", icon: Trash2, count: removedDetails.length },
                      {
                        id: "unknown",
                        label: "Needs Review",
                        icon: HelpCircle,
                        count: Object.values(review).flat().length,
                      },
                      {
                        id: "vanilla",
                        label: "Protected Vanilla",
                        icon: ShieldCheck,
                        count: vanillaDetails.length,
                      },
                    ] as const
                  ).map((t) => {
                    const active = detailTab === t.id;
                    const Icon = t.icon;
                    return (
                      <button
                        key={t.id}
                        type="button"
                        role="tab"
                        aria-selected={active}
                        onClick={() => setDetailTab(t.id)}
                        className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium transition-colors ${
                          active
                            ? "bg-amber-400/15 text-amber-200 border border-amber-300/35"
                            : "text-zinc-400 hover:text-zinc-100 hover:bg-white/[.05] border border-transparent"
                        }`}
                      >
                        <Icon size={12} />
                        <span>{t.label}</span>
                        <span className="px-1.5 py-0.2 rounded bg-white/[0.08] text-[10px] font-mono">
                          {t.count}
                        </span>
                      </button>
                    );
                  })}
                </div>

                {detailTab !== "overview" && (
                  <div className="flex items-center gap-2">
                    <select
                      aria-label="Filter by category"
                      value={kindFilter}
                      onChange={(e) => setKindFilter(e.target.value)}
                      className="rounded-lg bg-black/40 border border-white/10 px-2 py-1 text-xs text-zinc-200"
                    >
                      <option value="all">All types</option>
                      {activeKinds.map((k) => (
                        <option key={k} value={k}>
                          {k}
                        </option>
                      ))}
                    </select>
                    <div className="relative">
                      <Search className="w-3 h-3 text-zinc-500 absolute left-2.5 top-1/2 -translate-y-1/2" />
                      <input
                        type="text"
                        value={search}
                        onChange={(e) => setSearch(e.target.value)}
                        placeholder="Filter name, mod, slot, ID…"
                        className="rounded-lg bg-black/40 border border-white/10 pl-7 pr-2.5 py-1 text-xs text-zinc-200 w-52 focus:outline-none focus:border-amber-400/60"
                      />
                    </div>
                  </div>
                )}
              </div>

              {detailTab === "overview" && (
                <div className="space-y-3">
                  {changes.length > 0 ? (
                    <div className="grid gap-x-6 gap-y-1 sm:grid-cols-2">
                      {changes.map(([label, n]) => (
                        <div
                          key={label}
                          className="flex justify-between border-b border-white/5 py-1.5"
                        >
                          <span className="text-zinc-200">{label}</span>
                          <span className="text-amber-200 font-mono font-semibold">{n}</span>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <p className="text-zinc-400">
                      {level === "targeted" && !owners.length
                        ? "Select one or more mods above, then click Update preview."
                        : "Nothing marked for removal — this character looks clean for the selected policy."}
                    </p>
                  )}

                  {preview.summary.keptByKind &&
                    Object.keys(preview.summary.keptByKind).length > 0 && (
                      <div className="rounded-lg border border-white/[0.07] bg-black/25 p-3 space-y-1.5">
                        <div className="text-[11px] font-semibold text-emerald-300">
                          Vanilla Progress Protected (via RSDW Archive)
                        </div>
                        <div className="flex flex-wrap gap-1.5">
                          {Object.entries(preview.summary.keptByKind).map(([k, n]) => (
                            <span
                              key={k}
                              className="px-2 py-0.5 rounded bg-white/[0.05] border border-white/[0.07] text-[11px] text-zinc-300 font-mono"
                            >
                              {k}: {n}
                            </span>
                          ))}
                        </div>
                      </div>
                    )}
                </div>
              )}

              {detailTab === "removed" && (
                <div className="max-h-72 overflow-y-auto divide-y divide-white/[0.05]">
                  {filterList(removedDetails).length === 0 ? (
                    <p className="py-6 text-center text-zinc-500">
                      No entries marked for removal match this filter.
                    </p>
                  ) : (
                    filterList(removedDetails).map((d) => renderDetailRow(d, false))
                  )}
                </div>
              )}

              {detailTab === "unknown" && (
                <div className="space-y-2.5">
                  <p className="text-[11px] text-zinc-400 leading-relaxed">
                    Entries below are not in the RSDW Archive vanilla catalog and did not match an indexed mod manifest. Check where each ID lives (e.g. Inventory slot or Buildings Unlocked) before selecting it for removal.
                  </p>
                  {level === "confirmed" ? (
                    Object.keys(review).length === 0 ? (
                      <p className="py-4 text-center text-emerald-300">
                        Zero unknown IDs — every record in this character save is accounted for!
                      </p>
                    ) : (
                      <div className="space-y-2 max-h-80 overflow-y-auto pr-1">
                        {Object.entries(review)
                          .filter(([k]) => kindFilter === "all" || k === kindFilter)
                          .map(([kind, ids]) => {
                            const marked = selected[kind] ?? [];
                            const matchingRows = ids
                              .map(
                                (id) =>
                                  detailByKey.get(`${kind}:${id}`) ?? {
                                    id,
                                    kind,
                                    status: "unknown_kept",
                                    source: "unknown",
                                    owners: [],
                                    locations: [],
                                  }
                              )
                              .filter((d) => {
                                const q = search.trim().toLowerCase();
                                if (!q) return true;
                                return (
                                  d.id.toLowerCase().includes(q) ||
                                  (d.name || "").toLowerCase().includes(q) ||
                                  d.locations.some((l) => l.toLowerCase().includes(q))
                                );
                              });
                            if (!matchingRows.length) return null;
                            return (
                              <details
                                key={kind}
                                open
                                className="rounded-lg border border-white/10 bg-black/20 px-3"
                              >
                                <summary className="cursor-pointer py-2 text-zinc-200 flex items-center justify-between">
                                  <span>
                                    {kind} · {matchingRows.length} entries · {marked.length} marked
                                  </span>
                                  <span className="flex items-center gap-2">
                                    <button
                                      type="button"
                                      onClick={(e) => {
                                        e.preventDefault();
                                        mark(kind, [...new Set([...marked, ...matchingRows.map((r) => r.id)])]);
                                      }}
                                      className="text-[11px] text-amber-300 hover:underline"
                                    >
                                      Select all
                                    </button>
                                    {marked.length > 0 && (
                                      <button
                                        type="button"
                                        onClick={(e) => {
                                          e.preventDefault();
                                          mark(kind, []);
                                        }}
                                        className="text-[11px] text-zinc-400 hover:underline"
                                      >
                                        Clear
                                      </button>
                                    )}
                                  </span>
                                </summary>
                                <div className="mb-2 divide-y divide-white/[0.04]">
                                  {matchingRows.map((d) => renderDetailRow(d, true))}
                                </div>
                              </details>
                            );
                          })}
                      </div>
                    )
                  ) : (
                    <div className="max-h-72 overflow-y-auto divide-y divide-white/[0.05]">
                      {filterList(unknownDetails).length === 0 ? (
                        <p className="py-6 text-center text-emerald-300">
                          No unknown IDs found.
                        </p>
                      ) : (
                        filterList(unknownDetails).map((d) => renderDetailRow(d, false))
                      )}
                    </div>
                  )}
                </div>
              )}

              {detailTab === "vanilla" && (
                <div className="max-h-72 overflow-y-auto divide-y divide-white/[0.05]">
                  {filterList(vanillaDetails).slice(0, 200).map((d) => renderDetailRow(d, false))}
                  {filterList(vanillaDetails).length > 200 && (
                    <p className="py-2 text-center text-zinc-500">
                      Showing first 200 of {filterList(vanillaDetails).length.toLocaleString()} protected vanilla records. Use the filter above to narrow down.
                    </p>
                  )}
                </div>
              )}
            </>
          )}

          <p className="text-[11px] text-zinc-500 pt-1">
            Exports to a folder outside your live saves, preserving your character ID and original save encoding ({preview.saveFormat || "JSON"}).
          </p>
        </section>
      )}
    </fieldset>
  );
}
