import { useEffect, useState } from "react";
import { AlertTriangle, ArrowDownToLine, Check, ExternalLink, Layers, ListPlus, Search, SlidersHorizontal, X } from "lucide-react";
import type { ModRecord, NexusDownloadRecord } from "../types";
import { openLink } from "../lib/providerLinks";
import { formatBytes } from "../lib/tauri";
import { enqueueRawEntries } from "../lib/downloadQueue";
import { TopModalDialog } from "./TopModalDialog";

type Step = {
  name: string;
  optional: boolean;
  version?: string;
  kind: string;
  project: number | null;
  file: number | null;
  filename?: string;
  policy?: string;
  url?: string;
  category?: string;
  notes?: string;
  md5?: string;
  sizeBytes?: number;
  fileHashCount?: number;
  bundled?: boolean;
  choicesSummary?: string[];
  patchesCount?: number;
  overridesCount?: number;
  custom: boolean;
  reasons: string[];
  blocked: boolean;
  phase: number;
};

export type Collection = {
  name: string;
  author?: string;
  summary?: string;
  slug?: string;
  revision?: number;
  sourceUrl?: string;
  manifestSource?: "vortex_archive" | "vortex_file" | "nexus_graphql" | string;
  stamp: string;
  instructions?: string;
  warnings: string[];
  mods: Step[];
};

type Props = {
  plan: Collection;
  library: ModRecord[];
  downloads: NexusDownloadRecord[];
  canDownload: boolean;
  close: () => void;
  download: (project: number, file: number) => Promise<void>;
  onOpenQueue?: () => void;
};

const button =
  "shrink-0 inline-flex justify-center items-center gap-1.5 rounded-lg border border-white/10 bg-white/5 px-3 py-2 hover:bg-white/10 disabled:opacity-45 transition-colors";

function filePage(m: Step) {
  if (!m.project) return m.url;
  const url = new URL("https://www.nexusmods.com/runescapedragonwilds/mods/" + m.project);
  url.searchParams.set("tab", "files");
  if (m.file) url.searchParams.set("file_id", String(m.file));
  return url.href;
}

export function CollectionPlan({ plan, library, downloads, canDownload, close, download, onOpenQueue }: Props) {
  const storage = "dw_collection_" + plan.stamp;
  const [checked, setChecked] = useState<number[]>(() => {
    try {
      const ids = JSON.parse(localStorage.getItem(storage) ?? "[]");
      return Array.isArray(ids) ? ids : [];
    } catch {
      return [];
    }
  });
  const [filter, search] = useState("");
  const [pending, setPending] = useState<number>();
  const [error, report] = useState("");
  const [unfinished, showRemaining] = useState(false);
  const [includeOptional, optional] = useState(true);

  useEffect(() => {
    function key(event: KeyboardEvent) {
      if (event.key === "Escape" && pending === undefined) close();
    }
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [pending, close]);

  function mark(i: number, value: boolean) {
    const ids = value ? (checked.includes(i) ? checked : [...checked, i]) : checked.filter((x) => x !== i);
    setChecked(ids);
    try {
      localStorage.setItem(storage, JSON.stringify(ids));
    } catch {
      report("Could not save progress on this computer.");
    }
  }

  const knownExact = new Set(library.map((m) => m.nexusModId + "/" + m.nexusFileId));
  const knownProjects = new Set(library.map((m) => m.nexusModId).filter((id): id is number => !!id));
  const history = new Set(downloads.map((m) => m.nexusModId + "/" + m.nexusFileId));

  const steps = plan.mods.map((m, i) => {
    const key = m.project + "/" + m.file;
    const installedExact = !!m.project && !!m.file && knownExact.has(key);
    const installedOtherFile = !installedExact && !!m.project && knownProjects.has(m.project);
    const done = installedExact || checked.includes(i);
    return {
      m,
      i,
      installed: installedExact,
      installedOtherFile,
      done,
      prior: !!m.file && history.has(key),
      page: filePage(m),
    };
  });

  const required = steps.filter((s) => !s.m.optional);
  const complete = required.filter((s) => s.done).length;
  const visible = steps.filter(
    ({ m, done }) =>
      (includeOptional || !m.optional) &&
      (!unfinished || !done) &&
      [m.name, m.filename, m.category, m.project, m.file, ...(m.choicesSummary ?? [])]
        .join(" ")
        .toLowerCase()
        .includes(filter.trim().toLowerCase())
  );
  const next = steps.find((s) => !s.done && !s.m.optional && !s.m.blocked);
  const queueableRemaining = steps.filter(
    (s) => !s.done && !s.m.optional && !s.m.blocked && Boolean(s.m.project && s.m.project > 0)
  );

  async function get(m: Step, i: number) {
    if (!m.project || !m.file || pending !== undefined) return;
    setPending(i);
    report("");
    try {
      // Keep the Collection Plan open so finishing InstallModModal returns straight here for the next mod.
      await download(m.project, m.file);
    } catch (e) {
      const msg = String(e || "");
      report(
        msg.toLowerCase().includes("eligible") || msg.toLowerCase().includes("401") || msg.toLowerCase().includes("403")
          ? `Direct API download for ${m.name} requires Nexus Premium. Click "File page" and choose Mod Manager Download to send it straight to Sync.`
          : `Sync couldn't download ${m.name}. Open the file page to sign in or download it manually.`
      );
    } finally {
      setPending(undefined);
    }
  }

  const manifestBadge =
    plan.manifestSource === "vortex_archive" || plan.manifestSource === "vortex_file"
      ? { label: "Vortex Manifest", cls: "border-emerald-400/30 bg-emerald-500/15 text-emerald-200" }
      : plan.manifestSource === "nexus_graphql"
      ? { label: "Nexus Live", cls: "border-amber-400/30 bg-amber-500/15 text-amber-200" }
      : null;

  return (
    <TopModalDialog
      ariaLabel="Collection download plan"
      onClose={close}
      busy={pending !== undefined}
      dismissOnBackdrop={false}
      widthClass="w-[min(56rem,94vw)]"
    >
      <section className="w-full max-h-[88vh] rounded-2xl border border-white/15 bg-[#111217] shadow-2xl overflow-hidden flex flex-col">
        <header className="p-5 space-y-3 border-b border-white/10">
          <div className="flex gap-4 items-start">
            <div className="flex-1 min-w-0">
              <div className="flex flex-wrap items-center gap-2 text-amber-300 font-semibold">
                <span className="inline-flex items-center gap-1.5">
                  <Layers size={15} />
                  Collection download plan
                </span>
                {manifestBadge && (
                  <span className={`rounded-full border px-2 py-0.5 text-[10px] font-medium ${manifestBadge.cls}`}>
                    {manifestBadge.label}
                  </span>
                )}
                {plan.revision != null && (
                  <span className="rounded-full border border-white/10 bg-white/5 px-2 py-0.5 text-[10px] font-mono text-zinc-300">
                    Rev #{plan.revision}
                  </span>
                )}
              </div>
              <h2 className="font-semibold text-xl mt-1 truncate">{plan.name}</h2>
              <p className="text-zinc-400 mt-1">
                {plan.author && plan.author + " · "}
                {complete} of {required.length} required complete · {steps.length - required.length} optional
              </p>
              {plan.summary && (
                <p className="text-zinc-400/90 mt-1 line-clamp-2 leading-relaxed">{plan.summary}</p>
              )}
            </div>
            <div className="flex items-center gap-2 shrink-0 flex-wrap">
              {queueableRemaining.length > 1 && onOpenQueue && (
                <button
                  type="button"
                  disabled={pending !== undefined}
                  onClick={() => {
                    enqueueRawEntries(
                      queueableRemaining.map(({ m, page }) => ({
                        project: m.project!,
                        fileId: m.file ?? null,
                        modName: m.name,
                        version: m.version,
                        fileName: m.filename,
                        sizeBytes: m.sizeBytes ?? null,
                        pageUrl: page || `https://www.nexusmods.com/runescapedragonwilds/mods/${m.project}`,
                      }))
                    );
                    close();
                    onOpenQueue();
                  }}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-400/40 bg-emerald-500/20 hover:bg-emerald-500/30 px-3 py-2 text-xs font-semibold text-emerald-100 disabled:opacity-45 transition-colors"
                >
                  <ListPlus size={14} />
                  Queue All Required ({queueableRemaining.length})
                </button>
              )}
              {canDownload && next?.m.project && next?.m.file && (
                <button
                  type="button"
                  disabled={pending !== undefined}
                  onClick={() => void get(next.m, next.i)}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-amber-400 px-3 py-2 text-xs font-semibold text-black hover:bg-amber-300 disabled:opacity-45 transition-colors"
                >
                  <ArrowDownToLine size={14} />
                  {pending === next.i ? "Downloading…" : "Download next required"}
                </button>
              )}
              {plan.sourceUrl && (
                <button
                  type="button"
                  className={button}
                  onClick={() => void openLink(plan.sourceUrl!)}
                  title={plan.sourceUrl}
                >
                  Nexus <ExternalLink size={13} />
                </button>
              )}
              <button className={button} disabled={pending !== undefined} onClick={close} aria-label="Close plan">
                <X size={16} />
              </button>
            </div>
          </div>
          <div
            role="progressbar"
            aria-label="Required mods complete"
            aria-valuenow={complete}
            aria-valuemax={required.length || 1}
            className="w-full h-1.5 rounded-full overflow-hidden bg-white/10"
          >
            <div
              className="h-full bg-amber-400 transition-all"
              style={{ width: (100 * complete) / (required.length || 1) + "%" }}
            />
          </div>
          <div className="flex flex-wrap gap-3 items-center">
            <label className="flex gap-2 flex-1 items-center border border-white/10 bg-black/30 rounded-lg px-3 py-2">
              <Search size={14} />
              <input
                className="min-w-0 flex-1 bg-transparent outline-none"
                placeholder="Find a mod, filename, FOMOD choice or ID"
                value={filter}
                onChange={(e) => search(e.target.value)}
              />
            </label>
            <label className="flex gap-1.5 items-center">
              <input
                type="checkbox"
                className="accent-amber-400"
                checked={includeOptional}
                onChange={(e) => optional(e.target.checked)}
              />
              Optional mods
            </label>
            <label className="flex gap-1.5 items-center">
              <input
                type="checkbox"
                className="accent-amber-400"
                checked={unfinished}
                onChange={(e) => showRemaining(e.target.checked)}
              />
              Remaining only
            </label>
          </div>
          {error && (
            <p role="alert" className="rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-rose-200">
              {error}
            </p>
          )}
        </header>
        <div className="overflow-auto min-h-0 px-5 py-2 divide-y divide-white/10">
          <p className="text-zinc-400 leading-relaxed py-2">
            Follow the numbered steps. Dependencies come first, then Vortex collection phase and original order. Finishing an install returns right back to this checklist so you can keep going without losing your place.
          </p>
          {plan.instructions && (
            <details className="py-3">
              <summary className="cursor-pointer text-amber-200">Author instructions</summary>
              <p className="whitespace-pre-wrap select-text break-words py-2">{plan.instructions}</p>
            </details>
          )}
          {!!plan.warnings.length && (
            <details open className="py-3 text-amber-200">
              <summary className="cursor-pointer">
                <AlertTriangle className="inline mr-2" size={14} />
                Rules to review · {plan.warnings.length}
              </summary>
              <ul className="mt-2 pl-5 list-disc break-words">
                {plan.warnings.map((s, i) => (
                  <li key={i}>{s}</li>
                ))}
              </ul>
            </details>
          )}
          {visible.map(({ m, i, done, installed, installedOtherFile, prior, page }) => (
            <div key={i} className="flex items-start gap-3 py-3">
              <span className="w-7 pt-0.5 shrink-0 font-mono text-zinc-400">{String(i + 1).padStart(2, "0")}</span>
              <input
                type="checkbox"
                aria-label={"Completed " + m.name}
                disabled={installed || pending !== undefined}
                className="size-4 mt-0.5 accent-amber-400"
                checked={done}
                onChange={(e) => mark(i, e.target.checked)}
              />
              <div className="flex-1 min-w-0 space-y-1 break-words">
                <div className="flex flex-wrap gap-2 items-baseline">
                  <strong className="text-sm">{m.name}</strong>
                  {m.version && <span className="text-zinc-400">{m.version}</span>}
                  {m.optional && <span className="text-zinc-400">Optional</span>}
                  {m.blocked ? (
                    <span className="text-amber-300">Order unresolved</span>
                  ) : next?.i === i ? (
                    <span className="text-amber-300 font-medium">Next required</span>
                  ) : null}
                  {done ? (
                    <span className="text-emerald-300">
                      <Check className="inline" size={13} /> {installed ? "In library" : "Done"}
                    </span>
                  ) : installedOtherFile ? (
                    <span className="text-sky-300">Installed (different file)</span>
                  ) : prior ? (
                    <span className="text-sky-300">Previously downloaded</span>
                  ) : null}
                </div>
                <p className="text-zinc-400 select-text">
                  {[
                    m.phase ? "Phase " + m.phase : null,
                    m.kind,
                    m.file ? "File " + m.file : null,
                    m.sizeBytes ? formatBytes(m.sizeBytes) : null,
                    m.filename,
                    m.policy ? "Policy · " + m.policy : null,
                    m.category,
                    m.md5 ? "MD5 " + m.md5.slice(0, 8) : null,
                    m.fileHashCount ? `${m.fileHashCount} file hashes` : null,
                    m.patchesCount ? `${m.patchesCount} patch${m.patchesCount === 1 ? "" : "es"}` : null,
                    m.overridesCount ? `${m.overridesCount} override${m.overridesCount === 1 ? "" : "s"}` : null,
                    m.custom && !m.choicesSummary?.length ? "Custom install" : null,
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                </p>
                {!!m.choicesSummary?.length && (
                  <div className="rounded-lg border border-amber-400/20 bg-amber-500/[.06] px-2.5 py-1.5 text-[11px] text-amber-100/90 space-y-0.5">
                    <div className="font-medium text-amber-200 flex items-center gap-1.5">
                      <SlidersHorizontal size={11} />
                      Curator FOMOD choices
                    </div>
                    {m.choicesSummary.map((line, idx) => (
                      <div key={idx} className="text-zinc-200/90">
                        • {line}
                      </div>
                    ))}
                  </div>
                )}
                {!!m.reasons.length && <p className="text-amber-100/80">{m.reasons.join(" · ")}</p>}
                {m.notes && <p className="whitespace-pre-wrap select-text text-zinc-300">{m.notes}</p>}
              </div>
              <div className="flex gap-2 flex-wrap justify-end max-w-[40%]">
                {m.project && m.file && canDownload && !installed && (
                  <button
                    className={button + " text-amber-200"}
                    disabled={pending !== undefined}
                    onClick={() => void get(m, i)}
                  >
                    <ArrowDownToLine size={14} />
                    {pending === i ? "Downloading…" : "Download"}
                  </button>
                )}
                {page ? (
                  <button
                    title={page}
                    disabled={pending !== undefined}
                    className={button + " max-w-full"}
                    onClick={() => void openLink(page)}
                  >
                    <span className="truncate">
                      {m.project ? (m.file ? "File page" : "Nexus files") : new URL(page).hostname}
                    </span>
                    <ExternalLink size={13} />
                  </button>
                ) : (
                  <span className="text-zinc-400">
                    {m.bundled || m.kind === "bundle" ? "Bundled in collection archive" : "Manual step"}
                  </span>
                )}
              </div>
            </div>
          ))}
          {!visible.length && <p className="p-6 text-center text-zinc-400">No steps match these filters.</p>}
        </div>
        <footer className="border-t border-white/10 px-5 py-3 text-zinc-400">
          {canDownload
            ? "Direct API downloads use your Nexus account; Free accounts can click File page → Mod Manager Download to send files into Sync."
            : "Connect Nexus in Settings for direct downloads, or click File page → Mod Manager Download to install any mod."}{" "}
          Check off manual steps to save progress locally.
        </footer>
      </section>
    </TopModalDialog>
  );
}
