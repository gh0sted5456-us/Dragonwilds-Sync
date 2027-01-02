import { useMemo, useState } from "react";
import { Check, Link2, Loader2, Search, Unlink, User, X } from "lucide-react";
import type { NexusModCard } from "../types";
import { api } from "../lib/tauri";
import { canonicalAuthorQuery } from "../lib/modMatcher";
import {
  parseCurseForgeLinkInput,
  parseGitHubRepoInput,
  parseNexusLinkInput,
  rankCrossStoreCandidates,
  removeCrossStoreLink,
  upsertCrossStoreLink,
  type CrossStoreModLink,
} from "../lib/crossStoreLinks";
import { ProviderBadge } from "./ProviderBadge";
import { TopModalDialog } from "./TopModalDialog";

interface LinkModSourcesModalProps {
  mod: NexusModCard | null;
  existingLink: CrossStoreModLink | null;
  feedMods: NexusModCard[];
  onClose: () => void;
  onChanged?: (msg: string) => void;
}

type StoreFilter = "all" | "nexus" | "curseforge";

export function LinkModSourcesModal({
  mod,
  existingLink,
  feedMods,
  onClose,
  onChanged,
}: LinkModSourcesModalProps) {
  const [nexusInput, setNexusInput] = useState(() =>
    existingLink?.nexusUrl ||
    (mod && mod.modId > 0
      ? `https://www.nexusmods.com/runescapedragonwilds/mods/${mod.modId}`
      : "")
  );
  const [cfInput, setCfInput] = useState(() =>
    existingLink?.curseforgeUrl ||
    (existingLink?.curseforgeModId ? String(existingLink.curseforgeModId) : "") ||
    (mod?.curseforgeUrl ||
      (mod?.curseforgeModId ? String(mod.curseforgeModId) : "") ||
      (mod && mod.modId < 0 ? mod.pageUrl || String(Math.abs(mod.modId)) : ""))
  );
  const [githubInput, setGithubInput] = useState(() =>
    existingLink?.githubRepo
      ? `https://github.com/${existingLink.githubRepo}`
      : mod?.githubUrl || (mod?.githubRepo ? `https://github.com/${mod.githubRepo}` : "")
  );

  // Broadened live store search + author filter
  const [searchQuery, setSearchQuery] = useState(() => mod?.name || "");
  const [authorFilter, setAuthorFilter] = useState(() =>
    mod?.uploaderName || mod?.author || ""
  );
  const [storeFilter, setStoreFilter] = useState<StoreFilter>(() =>
    mod && mod.modId > 0 ? "curseforge" : mod && mod.modId < 0 ? "nexus" : "all"
  );
  const [liveResults, setLiveResults] = useState<NexusModCard[]>([]);
  const [searching, setSearching] = useState(false);
  const [searchNotice, setSearchNotice] = useState("");
  const [error, setError] = useState("");

  async function runLiveSearch(override?: {
    query?: string;
    author?: string;
    store?: StoreFilter;
  }) {
    const q = (override?.query ?? searchQuery).trim();
    const a = (override?.author ?? authorFilter).trim();
    const s = override?.store ?? storeFilter;
    if (q.length < 2 && a.length < 2) {
      setSearchNotice("Enter at least 2 characters for a mod name or author.");
      return;
    }
    setSearching(true);
    setSearchNotice("");
    try {
      const tasks: Promise<NexusModCard[]>[] = [];
      if (q.length >= 2) {
        tasks.push(
          api.searchNexusMods(q, "all", "endorsements", 1, s).catch(() => [])
        );
      }
      if (a.length >= 2) {
        tasks.push(
          api
            .searchModsByAuthor(canonicalAuthorQuery(a), s)
            .catch(() => [])
        );
      }
      const batches = await Promise.all(tasks);
      const seen = new Set<string>();
      const merged: NexusModCard[] = [];
      for (const batch of batches) {
        for (const card of batch) {
          if (mod && card.modId === mod.modId) continue;
          const k = `${card.modId}:${card.pageUrl}`;
          if (seen.has(k)) continue;
          seen.add(k);
          merged.push(card);
        }
      }
      setLiveResults(merged);
      if (merged.length === 0) {
        setSearchNotice("No live matches found. Try shortening the query, clearing the author filter, or switching stores.");
      }
    } catch (e) {
      setSearchNotice(String(e));
    } finally {
      setSearching(false);
    }
  }

  const combinedCandidates = useMemo(() => {
    if (!mod) return [];
    const poolMap = new Map<string, NexusModCard>();
    // Prefer live search results first, plus any matching feed items
    for (const c of [...liveResults, ...feedMods]) {
      if (c.modId === mod.modId) continue;
      const isCf = c.modId < 0;
      if (storeFilter === "nexus" && isCf) continue;
      if (storeFilter === "curseforge" && !isCf) continue;
      const key = `${c.modId}`;
      if (!poolMap.has(key)) poolMap.set(key, c);
    }
    const pool = Array.from(poolMap.values());
    const authNeedle = authorFilter.trim().toLowerCase();
    const qNeedle = searchQuery.trim().toLowerCase();

    // If liveResults are present, rank across all stores matching storeFilter (not just opposite store)
    if (liveResults.length > 0) {
      const scored = pool.map((c) => {
        let score = 0;
        const nameLow = c.name.toLowerCase();
        const authLow = `${c.author} ${c.uploaderName || ""}`.toLowerCase();
        if (qNeedle && nameLow.includes(qNeedle)) score += 60;
        else if (qNeedle) {
          const toks = qNeedle.split(/\s+/).filter((t) => t.length >= 2);
          for (const t of toks) {
            if (nameLow.includes(t)) score += 18;
          }
        }
        if (authNeedle && authLow.includes(authNeedle)) score += 40;
        // Slight boost for opposite store since cross-store linking is the primary use case
        if ((mod.modId > 0 && c.modId < 0) || (mod.modId < 0 && c.modId > 0)) {
          score += 15;
        }
        return { card: c, score };
      });
      return scored
        .filter((x) => {
          if (authNeedle && !(`${x.card.author} ${x.card.uploaderName || ""}`.toLowerCase().includes(authNeedle))) {
            // Keep high title matches even if author handle differs across Nexus vs CurseForge
            return x.score >= 30;
          }
          return true;
        })
        .sort((a, b) => b.score - a.score)
        .slice(0, 24)
        .map((x) => x.card);
    }

    const baseFeed = rankCrossStoreCandidates(mod, pool, searchQuery);
    if (!authNeedle) return baseFeed;
    const authMatched = baseFeed.filter((c) =>
      `${c.author} ${c.uploaderName || ""}`.toLowerCase().includes(authNeedle)
    );
    return authMatched.length > 0 ? authMatched : baseFeed;
  }, [mod, liveResults, feedMods, storeFilter, searchQuery, authorFilter]);

  if (!mod) return null;

  const parsedNx = parseNexusLinkInput(nexusInput);
  const parsedCf = parseCurseForgeLinkInput(cfInput);
  const parsedGh = parseGitHubRepoInput(githubInput);
  const sourceCount = [
    Boolean(parsedNx.modId || parsedNx.url),
    Boolean(parsedCf.modId || parsedCf.url),
    Boolean(parsedGh),
  ].filter(Boolean).length;

  function handleSave() {
    if (!mod) return;
    if (sourceCount < 2) {
      setError("Provide at least two sources (e.g., Nexus Mods + CurseForge, or Nexus + GitHub) to link this mod.");
      return;
    }
    upsertCrossStoreLink({
      label: mod.name,
      nexusModId: parsedNx.modId ?? (mod.modId > 0 ? mod.modId : null),
      nexusUrl: parsedNx.url,
      curseforgeModId:
        parsedCf.modId ??
        (mod.curseforgeModId ?? (mod.modId < 0 ? Math.abs(mod.modId) : null)),
      curseforgeUrl: parsedCf.url,
      githubRepo: parsedGh,
    });
    onChanged?.(`Linked store sources for “${mod.name}”. Feed updated.`);
    onClose();
  }

  function handleQuickPick(other: NexusModCard) {
    if (!mod) return;
    if (other.modId > 0) {
      setNexusInput(`https://www.nexusmods.com/runescapedragonwilds/mods/${other.modId}`);
    } else {
      setCfInput(other.curseforgeUrl || other.pageUrl || String(Math.abs(other.modId)));
    }
    const nxId = mod.modId > 0 ? mod.modId : other.modId > 0 ? other.modId : parsedNx.modId;
    const cfId =
      mod.modId < 0
        ? Math.abs(mod.modId)
        : other.modId < 0
          ? Math.abs(other.modId)
          : mod.curseforgeModId ?? other.curseforgeModId ?? parsedCf.modId;
    const cfUrl =
      mod.curseforgeUrl ||
      other.curseforgeUrl ||
      (mod.modId < 0 ? mod.pageUrl : other.modId < 0 ? other.pageUrl : parsedCf.url);

    upsertCrossStoreLink({
      label: mod.name,
      nexusModId: nxId,
      nexusUrl: nxId ? `https://www.nexusmods.com/runescapedragonwilds/mods/${nxId}` : parsedNx.url,
      curseforgeModId: cfId,
      curseforgeUrl: cfUrl,
      githubRepo: parsedGh ?? other.githubRepo ?? mod.githubRepo ?? null,
    });
    onChanged?.(`Merged “${mod.name}” with “${other.name}” across stores!`);
    onClose();
  }

  return (
    <TopModalDialog
      ariaLabel={`Link Store Sources for ${mod.name}`}
      onClose={onClose}
      widthClass="w-[min(46rem,95vw)]"
    >
      <div className="w-full max-h-[88vh] flex flex-col rounded-2xl border border-white/15 bg-[#12141c] text-zinc-100 shadow-2xl overflow-hidden text-xs">
        <header className="px-5 py-3.5 border-b border-white/10 flex items-center justify-between gap-3 bg-white/[.02]">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-8 h-8 rounded-xl bg-amber-400/15 border border-amber-400/30 flex items-center justify-center text-amber-300 shrink-0">
              <Link2 size={15} />
            </div>
            <div className="min-w-0">
              <h2 className="text-sm font-semibold text-white truncate">
                Link Store &amp; GitHub Sources · {mod.name}
              </h2>
              <p className="text-[11px] text-zinc-400">
                Search live across Nexus Mods &amp; CurseForge by mod name or author, or paste URLs directly. Saved in AppData &amp; Sync Profiles.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="p-1.5 rounded-lg text-zinc-400 hover:text-white hover:bg-white/10"
          >
            <X size={15} />
          </button>
        </header>

        <div className="flex-1 overflow-y-auto p-5 space-y-4">
          {error && (
            <div className="rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-rose-200">
              {error}
            </div>
          )}

          {/* Live Cross-Store Search & Author Filter */}
          <div className="rounded-xl border border-white/10 bg-black/30 p-3.5 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-semibold text-zinc-100">
                Search Nexus Mods &amp; CurseForge
              </span>
              <div className="inline-flex items-center rounded-lg border border-white/10 bg-zinc-950 p-0.5 text-[10.5px]">
                {(
                  [
                    { id: "all" as const, label: "All Stores" },
                    { id: "nexus" as const, label: "Nexus Mods" },
                    { id: "curseforge" as const, label: "CurseForge" },
                  ]
                ).map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => {
                      setStoreFilter(opt.id);
                      if (liveResults.length > 0) {
                        void runLiveSearch({ store: opt.id });
                      }
                    }}
                    className={`rounded-md px-2.5 py-1 font-medium transition-colors ${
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

            <form
              className="grid sm:grid-cols-[1fr_185px_auto] gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                void runLiveSearch();
              }}
            >
              <div className="relative flex items-center">
                <Search size={12} className="absolute left-2.5 text-zinc-500 pointer-events-none" />
                <input
                  className="w-full h-8 rounded-lg bg-zinc-950 border border-white/10 pl-7 pr-2.5 text-xs text-zinc-100 placeholder:text-zinc-500 focus:outline-none focus:border-amber-400/50"
                  placeholder="Mod name or keywords…"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                />
              </div>
              <div className="relative flex items-center">
                <User size={12} className="absolute left-2.5 text-zinc-500 pointer-events-none" />
                <input
                  className="w-full h-8 rounded-lg bg-zinc-950 border border-white/10 pl-7 pr-6 text-xs text-zinc-100 placeholder:text-zinc-500 focus:outline-none focus:border-amber-400/50"
                  placeholder="Author filter (optional)…"
                  value={authorFilter}
                  onChange={(e) => setAuthorFilter(e.target.value)}
                />
                {authorFilter && (
                  <button
                    type="button"
                    aria-label="Clear author filter"
                    onClick={() => setAuthorFilter("")}
                    className="absolute right-1.5 text-zinc-500 hover:text-zinc-200"
                  >
                    <X size={11} />
                  </button>
                )}
              </div>
              <button
                type="submit"
                disabled={searching}
                className="inline-flex h-8 items-center justify-center gap-1.5 rounded-lg bg-amber-400 hover:bg-amber-300 text-zinc-950 font-semibold px-3 text-xs disabled:opacity-50"
              >
                {searching ? <Loader2 size={12} className="animate-spin" /> : <Search size={12} />}
                Search
              </button>
            </form>

            {searchNotice && (
              <p className="text-[11px] text-amber-200/90">{searchNotice}</p>
            )}

            {combinedCandidates.length === 0 ? (
              <p className="text-[11px] text-zinc-500">
                Click <strong>Search</strong> above to query live Nexus Mods &amp; CurseForge catalogs by name or author, or paste the URL / ID directly below.
              </p>
            ) : (
              <div className="grid sm:grid-cols-2 gap-1.5 max-h-56 overflow-y-auto pr-0.5">
                {combinedCandidates.map((cand) => (
                  <div
                    key={`${cand.modId}-${cand.pageUrl}`}
                    className="flex items-center gap-2 rounded-lg border border-white/10 bg-zinc-950/80 hover:border-amber-400/45 hover:bg-amber-400/[.05] p-2 transition-colors"
                  >
                    {cand.pictureUrl && (
                      <img
                        src={cand.pictureUrl}
                        alt=""
                        className="w-10 h-8 rounded object-cover border border-white/10 shrink-0"
                      />
                    )}
                    <div className="min-w-0 flex-1">
                      <div className="font-medium text-zinc-100 truncate" title={cand.name}>
                        {cand.name}
                      </div>
                      <div className="flex flex-wrap items-center gap-1 text-[10px] text-zinc-400 mt-0.5">
                        <ProviderBadge
                          provider={cand.modId < 0 ? "curseforge" : "nexus"}
                          iconOnly
                        />
                        <span>#{Math.abs(cand.modId)}</span>
                        <span>·</span>
                        <button
                          type="button"
                          onClick={() => {
                            const nextAuth = cand.uploaderName || cand.author;
                            setAuthorFilter(nextAuth);
                            void runLiveSearch({ author: nextAuth });
                          }}
                          title={`Filter by author ${cand.author}`}
                          className="truncate hover:text-amber-300 underline decoration-zinc-700"
                        >
                          {cand.author}
                        </button>
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => handleQuickPick(cand)}
                      className="rounded-md border border-amber-400/35 bg-amber-400/15 hover:bg-amber-400/30 px-2 py-1 text-[10.5px] font-semibold text-amber-200 shrink-0"
                    >
                      Link →
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Manual URL / ID Fields */}
          <div className="rounded-xl border border-white/10 bg-white/[.02] p-3.5 space-y-3">
            <div className="font-semibold text-zinc-100">Store &amp; Repository Links</div>

            <label className="block space-y-1">
              <span className="text-[11px] text-zinc-400">Nexus Mods URL or Mod ID</span>
              <input
                className="w-full h-8 rounded-lg bg-black/50 border border-white/10 px-2.5 text-xs text-zinc-100 placeholder:text-zinc-500 focus:outline-none focus:border-amber-400/50"
                placeholder="https://www.nexusmods.com/runescapedragonwilds/mods/123 or 123"
                value={nexusInput}
                onChange={(e) => {
                  setNexusInput(e.target.value);
                  setError("");
                }}
              />
            </label>

            <label className="block space-y-1">
              <span className="text-[11px] text-zinc-400">CurseForge Mod URL or Project ID</span>
              <input
                className="w-full h-8 rounded-lg bg-black/50 border border-white/10 px-2.5 text-xs text-zinc-100 placeholder:text-zinc-500 focus:outline-none focus:border-amber-400/50"
                placeholder="https://www.curseforge.com/runescape-dragonwilds/mods/dragon-mounts or 1234567"
                value={cfInput}
                onChange={(e) => {
                  setCfInput(e.target.value);
                  setError("");
                }}
              />
            </label>

            <label className="block space-y-1">
              <span className="text-[11px] text-zinc-400">GitHub Repository (optional)</span>
              <input
                className="w-full h-8 rounded-lg bg-black/50 border border-white/10 px-2.5 text-xs text-zinc-100 placeholder:text-zinc-500 focus:outline-none focus:border-amber-400/50"
                placeholder="https://github.com/owner/repo or owner/repo"
                value={githubInput}
                onChange={(e) => {
                  setGithubInput(e.target.value);
                  setError("");
                }}
              />
            </label>
          </div>
        </div>

        <footer className="px-5 py-3 border-t border-white/10 bg-white/[.02] flex items-center justify-between gap-2">
          <div>
            {existingLink && (
              <button
                type="button"
                onClick={() => {
                  removeCrossStoreLink(existingLink.id);
                  onChanged?.(`Removed manual store link for “${mod.name}”.`);
                  onClose();
                }}
                className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-rose-500/35 bg-rose-500/10 hover:bg-rose-500/20 px-3 text-xs font-medium text-rose-200"
              >
                <Unlink size={12.5} /> Unlink
              </button>
            )}
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="inline-flex h-8 items-center rounded-lg border border-white/10 bg-white/[.04] hover:bg-white/[.09] px-3 text-xs text-zinc-200"
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={sourceCount < 2}
              onClick={handleSave}
              className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-amber-400 hover:bg-amber-300 text-zinc-950 font-semibold px-3.5 text-xs disabled:opacity-40"
            >
              <Check size={13} /> Save Store Link
            </button>
          </div>
        </footer>
      </div>
    </TopModalDialog>
  );
}
