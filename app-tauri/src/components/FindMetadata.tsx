import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import {
  Check,
  ChevronDown,
  ChevronRight,
  ExternalLink,
  FileArchive,
  Github,
  Link2,
  ListChecks,
  Loader2,
  RefreshCw,
  Search,
  SkipForward,
  Sparkles,
  User,
  X,
} from "lucide-react";
import { api } from "../lib/tauri";
import { openLink } from "../lib/providerLinks";
import {
  canonicalAuthorQuery,
  cleanWords,
  extractMatchClues,
  rankMatches,
  tokenize,
  MATCH_NOISE,
  type MatchCandidate,
  type RankedMatch,
} from "../lib/modMatcher";
import {
  diskKey,
  sourceFor,
  parsePage,
  saveOrigin,
  savedOrigin,
  type Origin,
  type DiskSource,
  type Marker,
  type Receipt,
} from "../lib/modOrigins";
import {
  buildOriginForPageFile,
  findFamilyMasterOrigin,
  matchFilesToLoadOrder,
  matchSingleModToMasterFiles,
  type FamilyMasterResolution,
  type LocalModRef,
} from "../lib/modFamilyMatcher";
import { family } from "../lib/modUpdates";
import { cachedSnapshot, snapshot, type FileOption } from "./SourceCard";
import { ProviderBadge } from "./ProviderBadge";
import { isBundledMod } from "./BundledMod";

type Row = DiskSource & {
  name: string;
  lane: string;
  protected?: boolean;
  folderName?: string;
  path?: string;
};
type Item = { id: string; row: Row; known?: Origin };
type Hit = MatchCandidate;
type Result = { hits: Hit[]; issues: string[]; pending: number };

function itemToLocalRef(item: Item): LocalModRef {
  return {
    key: item.id,
    name: item.row.name,
    folderName: item.row.folderName || item.row.path?.split(/[\\/]/).pop() || item.row.name,
    path: item.row.path,
    managedId: item.row.managedId,
    receiptArchive: item.row.receipt?.archive,
    author: item.row.identity?.author || item.row.receipt?.author || undefined,
    version: item.row.version || item.row.identity?.version || item.row.receipt?.version || null,
    linkedProject: item.known?.project ?? null,
    linkedFileId: item.known?.file ?? null,
  };
}

const button =
  "rounded-lg border border-white/10 px-3 py-2 inline-flex items-center justify-center gap-2 hover:bg-white/5 disabled:opacity-40 text-xs";
const input =
  "rounded-lg border border-white/10 bg-black/25 px-3 py-2 w-full min-w-0 focus:border-amber-200/60 outline-none";
const faint = "text-zinc-400";
const lane = (s: string) =>
  ({
    ue4ss_mod: "UE4SS",
    ue4ss_core: "UE4SS core",
    runeschema_mod: "RuneSchema",
    runeschema_core: "RuneSchema core",
    vanilla_pak: "PAK",
    loose_config: "Config",
  })[s] || s;

const words = cleanWords;
const tokenSet = tokenize;

export function MatchButton({
  active,
  toggle,
  disabled,
}: {
  active: boolean;
  toggle: () => void;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      className={
        button +
        " aria-pressed:bg-amber-300/10 aria-pressed:text-amber-200 aria-pressed:border-amber-200/30"
      }
      disabled={disabled}
      aria-pressed={active}
      onClick={toggle}
    >
      <ListChecks size={15} />
      Match
    </button>
  );
}

function knownSource(m: Row): Origin | undefined {
  const s = sourceFor(m);
  if (s.saved) return s.saved;
  if (s.project && Number.isSafeInteger(s.project)) {
    return {
      project: s.project,
      file: s.file ?? undefined,
      fileName: s.fileName,
      fileCategory: s.fileCategory,
      page:
        s.project > 0
          ? "https://www.nexusmods.com/runescapedragonwilds/mods/" + s.project
          : s.page || "",
    };
  }
  for (const page of [s.page, s.repo && "https://github.com/" + s.repo]) {
    if (page)
      try {
        return parsePage(page);
      } catch {
        /* An unrecognized URL still needs a match. */
      }
  }
}

async function inspect(row: Row, id: string): Promise<Item> {
  const known = knownSource(row);
  if (known || !row.managedId) return { id, row, known };
  const info = await invoke<{ identity: Marker; source?: Receipt }>(
    "profile_mod_origin",
    { id: row.managedId }
  );
  return {
    id,
    row,
    known: knownSource({
      ...row,
      identity: info.identity ?? row.identity,
      receipt: info.source ?? row.receipt,
    }),
  };
}

async function catalog(query: string, provider: "nexus" | "curseforge") {
  const matches = await api.searchNexusMods(
    query,
    "all",
    "endorsements",
    1,
    provider
  );
  const hits: Hit[] = [];
  for (const m of matches) {
    const page =
      provider === "curseforge" ? m.curseforgeUrl || m.pageUrl : m.pageUrl;
    try {
      const origin = parsePage(page);
      if (provider === "curseforge" ? !origin.slug : !origin.project) continue;
      if (origin.slug)
        origin.project = m.curseforgeModId
          ? -Math.abs(m.curseforgeModId)
          : m.modId < 0
            ? m.modId
            : undefined;
      hits.push({
        origin,
        title: m.name,
        author: m.author,
        version: m.version,
        category: m.category,
        tags: m.tags,
      });
    } catch {
      /* Do not offer malformed links. */
    }
  }
  return hits;
}

async function authorCatalog(author: string) {
  const matches = await api.searchModsByAuthor(canonicalAuthorQuery(author), "all");
  const hits: Hit[] = [];
  for (const m of matches) {
    const isCf = m.modId < 0 && !!m.curseforgeUrl;
    const page = isCf ? m.curseforgeUrl || m.pageUrl : m.pageUrl;
    try {
      const origin = parsePage(page);
      if (isCf ? !origin.slug : !origin.project) continue;
      if (origin.slug) {
        origin.project = m.curseforgeModId
          ? -Math.abs(m.curseforgeModId)
          : m.modId < 0
            ? m.modId
            : undefined;
      }
      hits.push({
        origin,
        title: m.name,
        author: m.author,
        version: m.version,
        category: m.category,
        tags: m.tags,
        fromAuthorCatalog: true,
      });
    } catch {
      /* ignore malformed URLs */
    }
  }
  return hits;
}

async function github(query: string) {
  const repos = await invoke<string[]>("search_mod_repos", { name: query });
  return repos.map((repo) => ({
    origin: parsePage("https://github.com/" + repo),
    title: repo.split("/")[1],
    author: repo.split("/")[0],
  }));
}

async function cacheSource(origin: Origin, id?: string) {
  if (origin.slug && !origin.project) {
    const project = -(await invoke<number>("curseforge_project_for_slug", {
      slug: origin.slug,
    }));
    if (!Number.isSafeInteger(project) || project >= 0)
      throw Error("Unknown CurseForge project.");
    origin = { ...origin, project };
    if (id && savedOrigin(id)?.page === origin.page) saveOrigin(id, origin);
  }
  return snapshot(origin, false);
}

function rankSubmodFiles(files: FileOption[], modName: string): FileOption[] {
  const targetFam = family(modName, "");
  const tokens = tokenSet(modName);
  const score = (f: FileOption) => {
    let s = 0;
    const fFam = family(f.name, f.version);
    const fnFam = family(f.fileName, f.version);
    if (targetFam && (fFam === targetFam || fnFam === targetFam)) s += 12;
    else if (
      targetFam &&
      (fFam.includes(targetFam) ||
        targetFam.includes(fFam) ||
        fnFam.includes(targetFam))
    )
      s += 6;
    const hay = (f.name + " " + f.fileName).toLowerCase();
    for (const t of tokens) {
      if (hay.includes(t)) s += 1.5;
    }
    return s;
  };
  return [...files].sort((a, b) => score(b) - score(a));
}

function HitRow({
  hit,
  rowName,
  onLink,
  onFilterAuthor,
}: {
  hit: RankedMatch;
  rowName: string;
  onLink: (origin: Origin) => void;
  onFilterAuthor?: (author: string) => void;
}) {
  const { origin, title, author, version, confidence, reasons } = hit;
  const [expanded, setExpanded] = useState(false);
  const [files, setFiles] = useState<FileOption[] | null>(null);
  const [loadingFiles, setLoadingFiles] = useState(false);
  const [fileErr, setFileErr] = useState("");
  const canPickFile = !origin.repo && (!!origin.project || !!origin.slug);

  async function toggleFiles() {
    if (expanded) {
      setExpanded(false);
      return;
    }
    setExpanded(true);
    if (files !== null) return;
    setLoadingFiles(true);
    setFileErr("");
    try {
      let resolved = origin;
      if (resolved.slug && !resolved.project) {
        const project = -(await invoke<number>("curseforge_project_for_slug", {
          slug: resolved.slug,
        }));
        resolved = { ...resolved, project };
      }
      const detail = await snapshot(resolved, false);
      setFiles(rankSubmodFiles(detail.files ?? [], rowName));
    } catch (e) {
      setFileErr(String(e));
    } finally {
      setLoadingFiles(false);
    }
  }

  function linkFile(f: FileOption) {
    const basePage = origin.page.split("?")[0].split("/files")[0];
    const project = origin.project;
    const next: Origin = {
      ...origin,
      file: f.fileId,
      fileName: f.name || f.fileName,
      fileCategory: f.categoryName,
      version: f.version || origin.version,
      page:
        project && project > 0
          ? basePage + "?tab=files&file_id=" + f.fileId
          : basePage + "/files/" + f.fileId,
    };
    onLink(next);
  }

  return (
    <div className="py-3 space-y-2">
      <div className="flex flex-wrap gap-3 items-center">
        <button
          type="button"
          className="flex-1 text-left min-w-[145px] space-y-1 group"
          title={origin.page}
          onClick={() => void openLink(origin.page)}
        >
          <div className="flex items-center gap-2 flex-wrap">
            {origin.repo ? (
              <span className="inline-flex gap-1 items-center">
                <Github size={13} />
                GitHub
              </span>
            ) : (
              <ProviderBadge provider={origin.slug ? "curseforge" : "nexus"} />
            )}
            {confidence === "high" && (
              <span className="rounded bg-emerald-400/15 border border-emerald-400/35 px-1.5 py-0.5 text-[10px] font-medium text-emerald-200 inline-flex items-center gap-1">
                <Sparkles size={10} /> High match
              </span>
            )}
            {confidence === "likely" && (
              <span className="rounded bg-amber-400/15 border border-amber-300/30 px-1.5 py-0.5 text-[10px] font-medium text-amber-200">
                Likely match
              </span>
            )}
            {reasons.map((r) => (
              <span
                key={r}
                className="rounded bg-white/[0.06] border border-white/10 px-1.5 py-0.5 text-[10px] text-zinc-300"
              >
                {r}
              </span>
            ))}
          </div>
          <span className="block font-semibold break-words group-hover:text-amber-200">
            {title} <ExternalLink size={12} className="inline" />
          </span>
          <span className={"block break-all " + faint}>
            {[author ? "By: " + author : null, version]
              .filter(Boolean)
              .join(" · ") || origin.page}
          </span>
        </button>
        <div className="flex items-center gap-1.5 shrink-0 flex-wrap">
          {author && onFilterAuthor && (
            <button
              type="button"
              className={button + " !px-2"}
              title={`Search all Dragonwilds mods by ${author}`}
              onClick={() => onFilterAuthor(author)}
            >
              <User size={12} />
              More by author
            </button>
          )}
          {canPickFile && (
            <button
              type="button"
              className={button}
              title="Attach a specific Main, Optional, or Misc file from this page"
              onClick={() => void toggleFiles()}
            >
              <FileArchive size={13} />
              Pick file
              <ChevronDown
                size={12}
                className={expanded ? "rotate-180 transition-transform" : ""}
              />
            </button>
          )}
          <button
            type="button"
            className={button + " text-amber-200"}
            title={"Link " + rowName + " to " + origin.page}
            onClick={() => onLink(origin)}
          >
            Link page
          </button>
        </div>
      </div>

      {expanded && (
        <div className="rounded-lg border border-white/10 bg-black/30 p-2.5 space-y-2">
          <div className="text-[11px] text-zinc-400">
            Attach <strong>{rowName}</strong> to its exact Main, Optional, or
            Misc download so updates track this submod:
          </div>
          {loadingFiles ? (
            <p className="flex items-center gap-2 text-zinc-400">
              <Loader2 size={13} className="animate-spin" /> Loading mod files…
            </p>
          ) : fileErr ? (
            <p className="text-rose-300">{fileErr}</p>
          ) : !files?.length ? (
            <p className="text-zinc-400">
              No individual files listed on this page. Use Link page instead.
            </p>
          ) : (
            <div className="max-h-48 overflow-y-auto divide-y divide-white/[.07]">
              {files.map((f, idx) => (
                <div
                  key={f.fileId}
                  className="py-2 flex items-center justify-between gap-2"
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5 flex-wrap">
                      <span className="font-medium text-zinc-200 break-words">
                        {f.name}
                      </span>
                      <span className="rounded bg-white/10 px-1.5 py-0.5 text-[10px] uppercase text-zinc-300">
                        {f.categoryName}
                      </span>
                      {idx === 0 && (
                        <span className="rounded bg-amber-400/15 border border-amber-300/30 px-1.5 py-0.5 text-[10px] text-amber-200">
                          Best match
                        </span>
                      )}
                    </div>
                    <div className="text-[11px] text-zinc-400 truncate">
                      v{f.version} · {f.fileName}
                    </div>
                  </div>
                  <button
                    type="button"
                    className={button + " !py-1 !px-2.5 text-amber-200 shrink-0"}
                    onClick={() => linkFile(f)}
                  >
                    Link file
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function Suggestions({
  item,
  sharedPages,
  detectedFamily,
  allLocalRefs,
  skip,
  link,
  cache,
}: {
  item: Item;
  sharedPages: Hit[];
  detectedFamily: FamilyMasterResolution | null;
  allLocalRefs: LocalModRef[];
  skip: () => void;
  link: (o: Origin) => void;
  cache: Map<string, Result>;
}) {
  const { row } = item;
  const clues = extractMatchClues(row, sharedPages);
  const chips = clues.queryChips;
  const [query, type] = useState(chips[0] || words(row.name));
  const [authorQuery, setAuthorQuery] = useState(clues.inferredAuthor || clues.author || "");
  const [request, search] = useState({
    term: query,
    author: clues.inferredAuthor || clues.author || "",
    force: false,
  });
  const [manual, edit] = useState(false);
  const [url, paste] = useState("");
  const [error, warn] = useState("");
  const [result, set] = useState<Result>({ hits: [], issues: [], pending: 3 });
  const [familyPreview, setFamilyPreview] = useState<{
    loading: boolean;
    title?: string;
    basePage: string;
    matchedFile?: FileOption;
    matchedReason?: string;
  } | null>(null);
  const manualInput = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (manual) manualInput.current?.focus();
  }, [manual]);

  // If a linked sibling in the same mod family already exists (e.g. Dye -> Dye_Quests),
  // automatically resolve the master mod page and identify the exact file download for this item.
  useEffect(() => {
    if (!detectedFamily) {
      setFamilyPreview(null);
      return;
    }
    let live = true;
    const basePage =
      detectedFamily.project > 0
        ? `https://www.nexusmods.com/runescapedragonwilds/mods/${detectedFamily.project}`
        : sharedPages.find((sp) => sp.origin.project === detectedFamily.project)?.origin.page || "";
    setFamilyPreview({ loading: true, basePage });
    void snapshot({ project: detectedFamily.project, page: basePage }, false)
      .then((detail) => {
        if (!live) return;
        const matched =
          detail.files?.length
            ? matchSingleModToMasterFiles({
                mod: itemToLocalRef(item),
                project: detectedFamily.project,
                pageTitle: detail.title || detectedFamily.masterMod.name,
                pageAuthor: detail.author || detectedFamily.masterMod.author,
                files: detail.files,
                localMods: allLocalRefs,
              })
            : null;
        setFamilyPreview({
          loading: false,
          title: detail.title || detectedFamily.masterMod.name,
          basePage: detail.page ? detail.page.split("?")[0].split("/files")[0] : basePage,
          matchedFile: matched?.file,
          matchedReason: matched?.reason,
        });
      })
      .catch(() => {
        if (!live) return;
        setFamilyPreview({
          loading: false,
          title: detectedFamily.masterMod.name,
          basePage,
        });
      });
    return () => {
      live = false;
    };
  }, [detectedFamily?.project, item.id]);

  // Suggest already-linked mod pages in the user's load order that share tokens or author with this mod
  const rowTokens = tokenSet(row.name).filter((t) => !MATCH_NOISE.has(t));
  const relatedShared = sharedPages.filter((sp) => {
    const spTokens = tokenSet(sp.title + " " + (sp.author || ""));
    const tokenHit = rowTokens.some((t) =>
      spTokens.some((s) => s === t || (t.length >= 3 && s.includes(t)))
    );
    const sameAuthor =
      Boolean(request.author) &&
      Boolean(sp.author) &&
      sp.author!.toLowerCase().includes(request.author.toLowerCase());
    return tokenHit || sameAuthor;
  });

  useEffect(() => {
    const term = request.term.trim();
    const author = request.author.trim();
    const key = `${term.toLowerCase()}|by:${author.toLowerCase()}`;
    const cached = cache.get(key);
    if (!request.force && cached) {
      set(cached);
      return;
    }
    if (
      (term.length < 2 && author.length < 2) ||
      term.includes("://") ||
      /[\\/]/.test(term)
    ) {
      set({
        hits: [],
        issues: ["Enter a mod name or author, or use Manual match."],
        pending: 0,
      });
      return;
    }
    let live = true;
    // Broadened fallback query (e.g. first segment "Dye" for "Dye - Bronze Trim Armor")
    const broadTerm =
      term.length >= 2
        ? chips.find(
            (c) =>
              c.toLowerCase() !== term.toLowerCase() &&
              c.length >= 3 &&
              c.split(/\s+/).length < term.split(/\s+/).length
          )
        : undefined;
    const hasTitle = term.length >= 2;
    const hasAuthor = author.length >= 2;
    const totalPending =
      (hasTitle ? 3 : 0) + (broadTerm ? 1 : 0) + (hasAuthor ? 1 : 0);
    let next: Result = { hits: [], issues: [], pending: totalPending };
    set(next);
    const timer = window.setTimeout(() => {
      function finish(hits: Hit[], issue?: string) {
        if (!live) return;
        next = {
          hits: [...next.hits, ...hits],
          issues: issue ? [...next.issues, issue] : next.issues,
          pending: next.pending - 1,
        };
        if (!next.pending && !next.issues.length) cache.set(key, next);
        set(next);
      }
      if (hasTitle) {
        void catalog(term, "nexus").then(
          (h) => finish(h),
          () => finish([], "Nexus unavailable")
        );
        void catalog(term, "curseforge").then(
          (h) => finish(h),
          () => finish([], "CurseForge unavailable · check API key")
        );
        void github(term).then(
          (h) => finish(h),
          () => finish([], "GitHub unavailable")
        );
      }
      if (broadTerm) {
        void catalog(broadTerm, "nexus").then(
          (h) => finish(h),
          () => finish([])
        );
      }
      if (hasAuthor) {
        void authorCatalog(author).then(
          (h) => finish(h),
          () => finish([], `Author lookup for "${author}" unavailable`)
        );
      }
    }, 220);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [request, cache]);

  const [storeFilter, setStoreFilter] = useState<"all" | "nexus" | "curseforge" | "github">("all");
  const combinedHits = rankMatches(
    [...relatedShared, ...result.hits],
    request.term,
    clues,
    request.author
  ).filter((hit) => {
    if (storeFilter === "nexus") return Boolean(hit.origin.project && hit.origin.project > 0);
    if (storeFilter === "curseforge") return Boolean(hit.origin.slug || (hit.origin.project && hit.origin.project < 0));
    if (storeFilter === "github") return Boolean(hit.origin.repo);
    return true;
  });

  return (
    <article className="min-w-0 space-y-4 p-4">
      <div className="flex items-start gap-3">
        <div className="flex-1 min-w-0 space-y-1">
          <h3 className="text-base font-semibold break-words">{row.name}</h3>
          <p className={faint}>
            {[
              lane(row.lane),
              row.version,
              clues.author
                ? "Author: " + clues.author
                : clues.inferredAuthor
                  ? "Inferred author: " + clues.inferredAuthor
                  : null,
              row.folderName && row.folderName !== row.name
                ? row.folderName
                : null,
            ]
              .filter(Boolean)
              .join(" · ")}
          </p>
        </div>
        <button type="button" className={button} onClick={skip}>
          <SkipForward size={13} />
          Skip
        </button>
      </div>
      {detectedFamily && familyPreview && (
        <div className="rounded-lg border border-sky-400/35 bg-sky-500/[.08] p-3 flex flex-wrap items-center justify-between gap-3">
          <div className="min-w-0 flex-1 space-y-0.5">
            <div className="flex items-center gap-1.5 text-xs font-semibold text-sky-100">
              <Sparkles size={13} className="text-sky-300 shrink-0" />
              <span className="truncate">
                Detected master mod: {familyPreview.title || detectedFamily.masterMod.name}
              </span>
              <span className="rounded bg-sky-400/15 px-1.5 py-0.5 text-[10px] font-medium text-sky-200 shrink-0">
                Family match
              </span>
            </div>
            <p className="text-[11px] text-sky-200/80 break-words">
              {familyPreview.loading ? (
                "Checking master mod files to identify this submod's download…"
              ) : familyPreview.matchedFile ? (
                <>
                  Matched download:{" "}
                  <strong className="text-white">{familyPreview.matchedFile.name}</strong>{" "}
                  ({familyPreview.matchedFile.categoryName} · v{familyPreview.matchedFile.version} · #{familyPreview.matchedFile.fileId})
                </>
              ) : (
                `${detectedFamily.reason}. Link to master mod page or pick a file below.`
              )}
            </p>
          </div>
          <button
            type="button"
            disabled={familyPreview.loading}
            onClick={() => {
              const targetOrigin: Origin = familyPreview.matchedFile
                ? buildOriginForPageFile({
                    project: detectedFamily.project,
                    basePageUrl: familyPreview.basePage,
                    file: familyPreview.matchedFile,
                    fallbackVersion: row.version || undefined,
                  })
                : {
                    project: detectedFamily.project,
                    page: familyPreview.basePage,
                    version: row.version || undefined,
                  };
              link(targetOrigin);
            }}
            className={
              button +
              " border-amber-300/45 bg-amber-400/15 hover:bg-amber-400/25 text-amber-100 font-semibold shrink-0"
            }
          >
            <Link2 size={13} />
            {familyPreview.matchedFile ? "Smart link file" : "Link to master"}
          </button>
        </div>
      )}
      <div className="space-y-2">
        <form
          className="grid sm:grid-cols-[1fr_200px_auto] gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            search({
              term: query.trim(),
              author: authorQuery.trim(),
              force: true,
            });
          }}
        >
          <input
            aria-label="Search mod name"
            value={query}
            onChange={(e) => type(e.target.value)}
            placeholder="Mod name or keywords…"
            className={input}
          />
          <div className="relative flex items-center">
            <User
              size={13}
              className="text-zinc-500 absolute left-2.5 pointer-events-none"
            />
            <input
              aria-label="Filter by author"
              value={authorQuery}
              onChange={(e) => setAuthorQuery(e.target.value)}
              placeholder="Author (optional)…"
              className={input + " pl-7"}
            />
          </div>
          <button
            className={button}
            disabled={!query.trim() && !authorQuery.trim()}
          >
            <Search size={13} />
            Search
          </button>
        </form>
        {(chips.length > 1 || clues.inferredAuthor) && (
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-[11px] text-zinc-500">Quick search:</span>
            {chips.map((c) => (
              <button
                key={c}
                type="button"
                onClick={() => {
                  type(c);
                  search({ term: c, author: authorQuery.trim(), force: false });
                }}
                className={
                  "rounded-md border px-2 py-0.5 text-[11px] transition-colors " +
                  (c.toLowerCase() === request.term.toLowerCase()
                    ? "border-amber-300/40 bg-amber-300/10 text-amber-200"
                    : "border-white/10 bg-white/[.03] text-zinc-300 hover:bg-white/[.08]")
                }
              >
                {c}
              </button>
            ))}
            {clues.inferredAuthor && (
              <button
                type="button"
                onClick={() => {
                  const a = clues.inferredAuthor!;
                  setAuthorQuery(a);
                  search({ term: query.trim(), author: a, force: false });
                }}
                className={
                  "rounded-md border px-2 py-0.5 text-[11px] inline-flex items-center gap-1 transition-colors " +
                  (clues.inferredAuthor.toLowerCase() ===
                  request.author.toLowerCase()
                    ? "border-emerald-400/40 bg-emerald-400/10 text-emerald-200"
                    : "border-white/10 bg-white/[.03] text-zinc-300 hover:bg-white/[.08]")
                }
              >
                <User size={10} /> By {clues.inferredAuthor}
              </button>
            )}
          </div>
        )}
      </div>
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <div className="flex items-center gap-2 flex-wrap">
          <h4 className="font-medium">
            Potential matches{" "}
            {combinedHits.length > 0 && (
              <span className={faint}>({combinedHits.length})</span>
            )}
          </h4>
          <div className="inline-flex items-center rounded-md border border-white/10 bg-black/35 p-0.5 text-[10.5px]">
            {(
              [
                { id: "all" as const, label: "All" },
                { id: "nexus" as const, label: "Nexus" },
                { id: "curseforge" as const, label: "CurseForge" },
                { id: "github" as const, label: "GitHub" },
              ]
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => setStoreFilter(opt.id)}
                className={`rounded px-2 py-0.5 font-medium transition-colors ${
                  storeFilter === opt.id
                    ? "bg-amber-400/20 text-amber-100"
                    : "text-zinc-400 hover:text-zinc-200"
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>
        <button
          type="button"
          className="inline-flex gap-1.5 items-center text-amber-200 hover:underline"
          aria-expanded={manual}
          onClick={() => edit(!manual)}
        >
          <Link2 size={14} />
          Manual match
        </button>
      </div>
      {manual && (
        <form
          className="rounded-lg border border-white/10 p-3 bg-white/[.025] space-y-2"
          onSubmit={(e) => {
            e.preventDefault();
            try {
              link(parsePage(url));
            } catch (e) {
              warn(e instanceof Error ? e.message : String(e));
            }
          }}
        >
          <label className="block space-y-2">
            <span>Nexus Mods, CurseForge or GitHub link (page or specific file)</span>
            <input
              ref={manualInput}
              className={input}
              placeholder="https://…"
              autoComplete="off"
              value={url}
              onChange={(e) => {
                paste(e.target.value);
                warn("");
              }}
            />
          </label>
          {error && (
            <p role="alert" className="text-rose-300">
              {error}
            </p>
          )}
          <button className={button + " text-amber-200"} disabled={!url.trim()}>
            Save link
          </button>
        </form>
      )}
      <div aria-live="polite" className="space-y-1">
        {!!result.pending && <p className={faint}>Searching for matches…</p>}
        {!result.pending && !combinedHits.length && (
          <p>
            No matches found. Try a shorter quick-search chip above or paste a
            link with Manual match.
          </p>
        )}
        {!!result.issues.length && (
          <p className={"text-[11px] " + faint}>{result.issues.join(" · ")}</p>
        )}
      </div>
      <div className="divide-y divide-white/[.07] max-h-[46vh] overflow-y-auto">
        {combinedHits.map((hit) => (
          <HitRow
            key={hit.origin.page}
            hit={hit}
            rowName={row.name}
            onLink={link}
            onFilterAuthor={(a) => {
              setAuthorQuery(a);
              search({ term: query.trim(), author: a, force: false });
            }}
          />
        ))}
      </div>
    </article>
  );
}

export function FindMetadata({
  rows,
  close,
}: {
  rows: Row[];
  close: () => void;
}) {
  const [items, setItems] = useState<Item[]>([]);
  const [selected, select] = useState("");
  const [skipped, skip] = useState<string[]>([]);
  const [ready, setReady] = useState(false);
  const [failed, setFailed] = useState(0);
  const [scan, rescan] = useState(0);
  const [msg, notify] = useState("");
  const [fetching, setFetching] = useState(false);
  const [smartLinking, setSmartLinking] = useState(false);
  const [siblingSuggestion, setSiblingSuggestion] = useState<{
    project: number;
    title: string;
    basePage: string;
    slug?: string;
    pairs: Array<{ itemId: string; modName: string; file: FileOption; fallbackVersion?: string | null }>;
  } | null>(null);
  const results = useRef(new Map<string, Result>());
  const generation = useRef(0);
  const inventory = JSON.stringify(
    rows.map((r) => [
      diskKey(r),
      r.name,
      r.lane,
      r.folderName,
      r.path,
      r.protected,
      r.version,
      r.project,
      r.page,
      r.identity,
      r.receipt,
    ])
  );
  useEffect(() => {
    const current = ++generation.current;
    setReady(false);
    setFetching(false);
    setFailed(0);
    setItems([]);
    notify("");
    skip([]);
    select("");
    const candidates = new Map<string, Row>();
    for (const row of rows) {
      const id = diskKey(row);
      if (
        !id ||
        row.protected ||
        isBundledMod(row.lane, row.folderName || row.path || row.name)
      )
        continue;
      candidates.set(id, row);
    }
    async function read() {
      const found: Item[] = [];
      let errors = 0;
      for (const [id, row] of candidates) {
        if (current !== generation.current) return;
        try {
          found.push(await inspect(row, id));
        } catch {
          errors++;
        }
      }
      if (current !== generation.current) return;
      setItems(found);
      setFailed(errors);
      setReady(true);
    }
    void read();
    return () => {
      generation.current++;
    };
  }, [inventory, scan]);

  const pending = items.filter((x) => !x.known);
  const queue = pending.filter((x) => !skipped.includes(x.id));
  const current = queue.find((x) => x.id === selected) ?? queue[0];
  const known = items.filter((x) => x.known);
  const allLocalRefs = items.map(itemToLocalRef);

  // Detect all unmatched mods that belong to an already-linked master mod family
  const familyLinkablePending = pending
    .map((item) => {
      const master = findFamilyMasterOrigin({
        currentMod: itemToLocalRef(item),
        localMods: allLocalRefs,
      });
      return master ? { item, master } : null;
    })
    .filter((entry): entry is { item: Item; master: FamilyMasterResolution } => Boolean(entry));

  const currentDetectedFamily = current
    ? familyLinkablePending.find((f) => f.item.id === current.id)?.master ?? null
    : null;

  // Build shared mod-page pool from already-linked items so submods (e.g. Dye mods)
  // immediately suggest the parent page for 1-click Optional/Misc file attachment.
  const sharedMap = new Map<string, Hit>();
  for (const item of known) {
    const origin = item.known!;
    if (!origin.project) continue;
    const basePage = origin.page.split("?")[0].split("/files")[0];
    if (sharedMap.has(basePage)) continue;
    const meta = cachedSnapshot(origin);
    sharedMap.set(basePage, {
      origin: { project: origin.project, slug: origin.slug, page: basePage },
      title: meta?.title || item.row.name,
      author: meta?.author || item.row.identity?.author || undefined,
      version: meta?.fileVersion || item.row.version || undefined,
      fromLoadOrder: true,
    });
  }
  const sharedPages = [...sharedMap.values()];

  async function smartLinkAllFamilies() {
    if (!familyLinkablePending.length || smartLinking) return;
    setSmartLinking(true);
    const token = generation.current;
    try {
      const byProject = new Map<number, Array<{ item: Item; master: FamilyMasterResolution }>>();
      for (const entry of familyLinkablePending) {
        const list = byProject.get(entry.master.project) ?? [];
        list.push(entry);
        byProject.set(entry.master.project, list);
      }

      const updates = new Map<string, Origin>();
      const linkedLabels: string[] = [];

      for (const [project, entries] of byProject.entries()) {
        if (token !== generation.current) return;
        const knownForProject = known.find((k) => k.known?.project === project)?.known;
        const basePage =
          project > 0
            ? `https://www.nexusmods.com/runescapedragonwilds/mods/${project}`
            : (knownForProject?.page || "").split("?")[0].split("/files")[0];
        let detail;
        try {
          detail = await snapshot({ project, slug: knownForProject?.slug, page: basePage }, false);
        } catch {
          detail = undefined;
        }
        if (token !== generation.current) return;

        const cleanBase = detail?.page ? detail.page.split("?")[0].split("/files")[0] : basePage;
        const analysis =
          detail?.files?.length
            ? matchFilesToLoadOrder({
                project,
                pageTitle: detail.title || entries[0].master.masterMod.name,
                pageAuthor: detail.author || entries[0].master.masterMod.author,
                files: detail.files,
                localMods: allLocalRefs,
              })
            : null;

        for (const { item } of entries) {
          if (savedOrigin(item.id)) continue;
          const fileMatch =
            analysis?.matches.find((m) => m.localMod?.key === item.id)?.file ??
            (detail?.files?.length
              ? matchSingleModToMasterFiles({
                  mod: itemToLocalRef(item),
                  project,
                  pageTitle: detail.title || entries[0].master.masterMod.name,
                  pageAuthor: detail.author || entries[0].master.masterMod.author,
                  files: detail.files,
                  localMods: allLocalRefs,
                })?.file
              : undefined);

          const nextOrigin: Origin = fileMatch
            ? buildOriginForPageFile({
                project,
                basePageUrl: cleanBase,
                slug: knownForProject?.slug,
                file: fileMatch,
                fallbackVersion: item.row.version || undefined,
              })
            : {
                project,
                slug: knownForProject?.slug,
                page: cleanBase,
                version: item.row.version || detail?.fileVersion || undefined,
              };

          saveOrigin(item.id, nextOrigin);
          updates.set(item.id, nextOrigin);
          linkedLabels.push(
            fileMatch ? `${item.row.name} → ${fileMatch.name}` : item.row.name
          );
          void cacheSource(nextOrigin, item.id).catch(() => {});
        }
      }

      if (token !== generation.current) return;
      if (updates.size > 0) {
        setItems((old) =>
          old.map((x) => {
            const next = updates.get(x.id);
            return next ? { ...x, known: next } : x;
          })
        );
        setSiblingSuggestion(null);
        const preview = linkedLabels.slice(0, 3).join(", ");
        notify(
          `Smart-linked ${updates.size} family mod${updates.size === 1 ? "" : "s"} to their exact downloads` +
            (preview ? ` (${preview}${linkedLabels.length > 3 ? ", …" : ""})` : "") +
            "."
        );
      } else {
        notify("No additional unlinked family mods needed linking.");
      }
    } finally {
      if (token === generation.current) setSmartLinking(false);
    }
  }

  function applySiblingSuggestion() {
    if (!siblingSuggestion) return;
    const updates = new Map<string, Origin>();
    for (const pair of siblingSuggestion.pairs) {
      if (savedOrigin(pair.itemId)) continue;
      const next = buildOriginForPageFile({
        project: siblingSuggestion.project,
        basePageUrl: siblingSuggestion.basePage,
        slug: siblingSuggestion.slug,
        file: pair.file,
        fallbackVersion: pair.fallbackVersion,
      });
      saveOrigin(pair.itemId, next);
      updates.set(pair.itemId, next);
      void cacheSource(next, pair.itemId).catch(() => {});
    }
    if (updates.size > 0) {
      setItems((old) =>
        old.map((x) => {
          const next = updates.get(x.id);
          return next ? { ...x, known: next } : x;
        })
      );
      notify(
        `Smart-linked ${updates.size} sibling mod${updates.size === 1 ? "" : "s"} to their downloads on ${siblingSuggestion.title}.`
      );
    }
    setSiblingSuggestion(null);
  }

  const active = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const el = active.current;
    if (!el) return;
    const list = el.parentElement!;
    const top =
      el.getBoundingClientRect().top - list.getBoundingClientRect().top;
    if (top < 0 || top + el.offsetHeight > list.clientHeight)
      list.scrollTop += top;
  }, [current?.id]);
  function reviewSkipped() {
    select(skipped[0] || "");
    skip([]);
    notify("");
  }
  function advance(item: Item) {
    const i = queue.indexOf(item);
    select((queue[i + 1] ?? queue[0])?.id || "");
  }
  function link(item: Item, origin: Origin) {
    if (savedOrigin(item.id)) {
      notify("This mod has already been linked. Refresh the queue.");
      return;
    }
    try {
      saveOrigin(item.id, origin);
    } catch {
      notify("Could not save this link. Check local storage.");
      return;
    }
    setItems((old) =>
      old.map((x) => (x.id === item.id ? { ...x, known: origin } : x))
    );
    advance(item);
    notify(
      "Linked " +
        item.row.name +
        " to " +
        (origin.fileName
          ? origin.fileName + " (" + (origin.fileCategory || "file") + ")"
          : origin.repo
            ? "GitHub"
            : origin.slug
              ? "CurseForge"
              : "Nexus Mods") +
        "."
    );
    void cacheSource(origin, item.id).catch(() => {});

    // Automatically inspect master mod files to:
    // 1) refine this mod's exact file download when linked at the page level, and
    // 2) offer 1-click Smart Link for any sibling mods in the unmatched queue.
    if (origin.project) {
      const token = generation.current;
      const project = origin.project;
      const remainingPending = pending.filter((p) => p.id !== item.id);
      const updatedRefs = items.map((x) =>
        x.id === item.id
          ? { ...itemToLocalRef(x), linkedProject: project, linkedFileId: origin.file ?? null }
          : itemToLocalRef(x)
      );
      void snapshot(origin, false)
        .then((detail) => {
          if (token !== generation.current || !detail.files?.length) return;
          const basePage =
            project > 0
              ? `https://www.nexusmods.com/runescapedragonwilds/mods/${project}`
              : (detail.page || origin.page || "").split("?")[0].split("/files")[0];

          // Refine newly linked item to its exact download slot if linked at page level
          if (!origin.file) {
            const selfMatch = matchSingleModToMasterFiles({
              mod: { ...itemToLocalRef(item), linkedProject: project, linkedFileId: null },
              project,
              pageTitle: detail.title || item.row.name,
              pageAuthor: detail.author || item.row.identity?.author || undefined,
              files: detail.files,
              localMods: updatedRefs,
            });
            if (
              selfMatch &&
              (selfMatch.confidence === "exact" || selfMatch.confidence === "high" || detail.files.length === 1)
            ) {
              const refined = buildOriginForPageFile({
                project,
                basePageUrl: basePage,
                slug: origin.slug,
                file: selfMatch.file,
                fallbackVersion: origin.version || item.row.version,
              });
              saveOrigin(item.id, refined);
              setItems((old) =>
                old.map((x) => (x.id === item.id ? { ...x, known: refined } : x))
              );
            }
          }

          // Check if any remaining unmatched mods belong to this newly linked master mod
          if (remainingPending.length > 0) {
            const analysis = matchFilesToLoadOrder({
              project,
              pageTitle: detail.title || item.row.name,
              pageAuthor: detail.author || item.row.identity?.author || undefined,
              files: detail.files,
              localMods: updatedRefs,
              currentModKey: item.id,
              currentFileId: origin.file ?? null,
            });
            const pendingIdSet = new Set(remainingPending.map((p) => p.id));
            const pairs = analysis.unlinkedMatches
              .filter((m) => m.localMod && pendingIdSet.has(m.localMod.key))
              .map((m) => ({
                itemId: m.localMod!.key,
                modName: m.localMod!.name,
                file: m.file,
                fallbackVersion: m.localMod!.version,
              }));
            if (pairs.length > 0) {
              setSiblingSuggestion({
                project,
                title: detail.title || item.row.name,
                basePage,
                slug: origin.slug,
                pairs,
              });
            }
          }
        })
        .catch(() => {});
    }
  }
  async function refresh() {
    setFetching(true);
    const token = generation.current;
    let count = 0;
    for (const [i, item] of known.entries()) {
      if (token !== generation.current) return;
      notify("Fetching known sources · " + (i + 1) + " of " + known.length);
      try {
        await cacheSource(item.known!, item.id);
        count++;
      } catch {
        // continue
      }
    }
    if (token === generation.current) {
      notify(
        count +
          " sources cached · " +
          (known.length - count) +
          " unavailable."
      );
      setFetching(false);
    }
  }

  return (
    <section aria-label="Match mod sources" className="text-xs space-y-3">
      <div className="flex gap-3 flex-wrap items-center">
        <div className="flex-1 min-w-44">
          <h2 className="font-semibold text-sm">Match mod sources</h2>
          <p className={faint + " mt-1"}>
            Link mods to their Nexus, CurseForge, or GitHub page—or use{" "}
            <strong>Pick file</strong> to attach Optional/Misc submods to their
            specific download on a shared page.
          </p>
        </div>
        {familyLinkablePending.length > 0 && (
          <button
            type="button"
            disabled={smartLinking || fetching}
            className={
              button +
              " border-amber-300/45 bg-amber-400/15 hover:bg-amber-400/25 text-amber-100 font-semibold"
            }
            onClick={() => void smartLinkAllFamilies()}
            title="Automatically link sibling mods to their master mod page and match each one to its exact file download"
          >
            {smartLinking ? (
              <Loader2 size={13} className="animate-spin" />
            ) : (
              <Sparkles size={13} />
            )}
            Smart Link Families ({familyLinkablePending.length})
          </button>
        )}
        {!!known.length && (
          <button
            type="button"
            disabled={fetching}
            className={button}
            onClick={refresh}
          >
            <RefreshCw size={13} />
            Fetch known sources ({known.length})
          </button>
        )}
        <button type="button" className={button} onClick={close}>
          <X size={14} />
          Back to mods
        </button>
      </div>
      {siblingSuggestion && siblingSuggestion.pairs.length > 0 && (
        <div className="rounded-xl border border-emerald-400/35 bg-emerald-500/[.09] px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2.5">
          <div className="min-w-0 flex-1 space-y-0.5">
            <div className="flex items-center gap-1.5 font-semibold text-emerald-100">
              <Sparkles size={13} className="text-emerald-300 shrink-0" />
              <span>
                Found {siblingSuggestion.pairs.length} sibling mod
                {siblingSuggestion.pairs.length === 1 ? "" : "s"} for {siblingSuggestion.title}
              </span>
            </div>
            <p className="text-[11px] text-emerald-200/80 break-words">
              {siblingSuggestion.pairs
                .slice(0, 4)
                .map((p) => `${p.modName} → ${p.file.name}`)
                .join(" · ")}
              {siblingSuggestion.pairs.length > 4 ? ` · +${siblingSuggestion.pairs.length - 4} more` : ""}
            </p>
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={applySiblingSuggestion}
              className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-emerald-400/45 bg-emerald-500/20 hover:bg-emerald-500/30 px-2.5 text-xs font-semibold text-emerald-100 transition-colors"
            >
              <Link2 size={12.5} />
              Smart link all ({siblingSuggestion.pairs.length})
            </button>
            <button
              type="button"
              onClick={() => setSiblingSuggestion(null)}
              className="p-1.5 rounded-lg text-zinc-400 hover:text-zinc-200 hover:bg-white/10"
              aria-label="Dismiss sibling suggestion"
            >
              <X size={13} />
            </button>
          </div>
        </div>
      )}
      {failed > 0 && (
        <p role="alert" className="text-amber-200">
          Couldn’t check {failed} mod(s).{" "}
          <button
            className="underline"
            type="button"
            onClick={() => rescan((n) => n + 1)}
          >
            Retry
          </button>
        </p>
      )}
      {msg && (
        <p role="status" className="text-amber-200 break-words">
          {msg}
        </p>
      )}
      {!ready ? (
        <p className={faint}>Checking local sources…</p>
      ) : !current ? (
        <div className="rounded-xl border border-white/10 bg-black/20 text-center space-y-3 py-9">
          {!failed && <Check className="mx-auto text-emerald-300" size={22} />}
          <p>
            {pending.length
              ? pending.length + " skipped · Queue reviewed."
              : failed
                ? "Retry to check the remaining mods."
                : "No unmatched mods to review."}
          </p>
          {!!pending.length && (
            <button className={button} onClick={reviewSkipped}>
              Review skipped
            </button>
          )}
        </div>
      ) : (
        <div className="grid md:grid-cols-[minmax(190px,30%)_minmax(0,1fr)] rounded-xl border border-white/10 overflow-hidden bg-black/20">
          <aside className="border-b md:border-b-0 md:border-r border-white/10 p-2 space-y-2 min-w-0">
            <div className="px-2 py-2 flex flex-wrap gap-2 justify-between">
              <b>Unmatched ({queue.length})</b>
              {!!skipped.length && (
                <button className="text-amber-200" onClick={reviewSkipped}>
                  Review skipped ({skipped.length})
                </button>
              )}
            </div>
            <div className="max-h-40 md:max-h-[56vh] overflow-y-auto space-y-1">
              {queue.map((item) => (
                <button
                  type="button"
                  key={item.id}
                  aria-pressed={current.id === item.id}
                  ref={item === current ? active : undefined}
                  className="text-left flex justify-between gap-1 items-center w-full rounded-lg p-2.5 hover:bg-white/5 aria-pressed:bg-amber-300/10 aria-pressed:text-amber-200"
                  onClick={() => {
                    select(item.id);
                    notify("");
                  }}
                >
                  <span className="min-w-0 break-words">
                    {item.row.name}
                    <span className={"mt-1 block text-[11px] " + faint}>
                      {[lane(item.row.lane), item.row.version]
                        .filter(Boolean)
                        .join(" · ")}
                    </span>
                  </span>
                  {item === current && (
                    <ChevronRight className="shrink-0" size={13} />
                  )}
                </button>
              ))}
            </div>
          </aside>
          <Suggestions
            key={current.id}
            item={current}
            sharedPages={sharedPages}
            detectedFamily={currentDetectedFamily}
            allLocalRefs={allLocalRefs}
            cache={results.current}
            link={(o) => link(current, o)}
            skip={() => {
              skip((old) => [...old, current.id]);
              advance(current);
              notify("");
            }}
          />
        </div>
      )}
    </section>
  );
}
