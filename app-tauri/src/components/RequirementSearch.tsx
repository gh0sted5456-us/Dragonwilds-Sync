import { useEffect, useMemo, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import {
  ArrowDown,
  ArrowUp,
  Check,
  Download,
  ExternalLink,
  FolderOpen,
  ImagePlus,
  Link2,
  LoaderCircle,
  Plus,
  Search,
  Sparkles,
  Trash2,
} from "lucide-react";
import { api } from "../lib/tauri";
import { openLink } from "../lib/providerLinks";
import { ProviderBadge } from "./ProviderBadge";
import {
  CORE_REQUIREMENT_PRESETS,
  move,
  type Project,
  type Requirement,
} from "../lib/builderProject";
import { parseRequirementReference } from "../lib/syncManifest";
import type { AuthorNexusMod, ModRecord, NexusModCard } from "../types";

type SearchSource = "online" | "mine" | "installed" | "github" | "link";

interface UnifiedModResult {
  key: string;
  name: string;
  author: string;
  version?: string;
  url: string;
  plugin?: string;
  summary?: string;
  thumbnailUrl?: string;
  downloads?: number;
  isDraft?: boolean;
  nexusModId?: number;
  provider: "nexus" | "curseforge" | "github" | "local";
}

interface InstalledDiskRow {
  name?: string;
  path?: string;
  lane?: string;
  version?: string | null;
  identity?: { author?: string; name?: string; modId?: string; githubRepo?: string };
  receipt?: { author?: string; project?: number | null };
  page?: string;
  project?: number | null;
}

interface StudioHit {
  source: "Nexus" | "CurseForge" | "GitHub";
  name: string;
  author: string;
  version: string;
  link: string;
  id: number;
  summary: string;
  thumbnail: string;
  offline: boolean;
}

function bytesToDataUrl(bytes?: number[]): string | null {
  if (!bytes || !bytes.length) return null;
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.slice(i, i + chunk));
  }
  return "data:image/png;base64," + btoa(binary);
}

function base64ToBytes(b64: string): number[] {
  const bin = atob(b64);
  const out = new Array<number>(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function formatDownloads(n?: number): string | null {
  if (!n || n <= 0) return null;
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`;
  return String(n);
}

function detectProviderFromUrl(url: string): "nexus" | "curseforge" | "github" | null {
  if (/nexusmods\.com\//i.test(url)) return "nexus";
  if (/curseforge\.com\//i.test(url)) return "curseforge";
  if (/github\.com\//i.test(url)) return "github";
  return null;
}

function isAlreadyListed(reqs: Requirement[], name: string, url: string): boolean {
  const normName = name.trim().toLowerCase();
  const normUrl = url.trim().toLowerCase().replace(/\/+$/, "");
  return reqs.some((r) => {
    if (normUrl && r.Url.trim().toLowerCase().replace(/\/+$/, "") === normUrl) return true;
    if (normName && r.Name.trim().toLowerCase() === normName) return true;
    return false;
  });
}

async function fetchThumbnailBytes(
  provider: UnifiedModResult["provider"],
  thumbnailUrl?: string
): Promise<number[] | undefined> {
  if (!thumbnailUrl || !/^https?:\/\//i.test(thumbnailUrl)) return undefined;
  const studioProvider =
    provider === "curseforge"
      ? "CurseForge"
      : provider === "github"
      ? "GitHub"
      : "Nexus";
  try {
    const b64 = await invoke<string>("fomod_builder", {
      request: { action: "studioThumbnail", provider: studioProvider, term: thumbnailUrl },
    });
    return b64 ? base64ToBytes(b64) : undefined;
  } catch {
    return undefined;
  }
}

export function RequirementSearch({
  p,
  edit,
  onStatus,
  compact = false,
}: {
  p: Project;
  edit: (fn: (p: Project) => void) => void;
  onStatus?: (msg: string) => void;
  compact?: boolean;
}) {
  const [source, setSource] = useState<SearchSource>("online");
  const [query, setQuery] = useState("");
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState("");
  const [results, setResults] = useState<UnifiedModResult[]>([]);
  const [hasSearched, setHasSearched] = useState(false);
  const [includeThumbs, setIncludeThumbs] = useState(true);
  const [addingKey, setAddingKey] = useState<string | null>(null);
  const [localMods, setLocalMods] = useState<UnifiedModResult[]>([]);
  const [localLoaded, setLocalLoaded] = useState(false);
  const [myNexusMods, setMyNexusMods] = useState<UnifiedModResult[]>([]);
  const [myNexusLoaded, setMyNexusLoaded] = useState(false);
  const [myNexusLoading, setMyNexusLoading] = useState(false);
  const [expandedIndex, setExpandedIndex] = useState<number | null>(null);

  // Load author's own Nexus mods (including unpublished drafts!) once when needed
  useEffect(() => {
    if (myNexusLoaded) return;
    let live = true;
    setMyNexusLoading(true);
    api
      .authorListNexusMods(true)
      .then((list: AuthorNexusMod[]) => {
        if (!live) return;
        const mapped: UnifiedModResult[] = list
          .filter((m) => m.modId > 0)
          .map((m) => {
            const isDraft = m.status.toLowerCase() !== "published";
            return {
              key: `my-nx:${m.v3Id}`,
              name: m.name,
              author: "You (Nexus)",
              version: "",
              url:
                m.pageUrl ||
                `https://www.nexusmods.com/${m.gameDomain || "runescapedragonwilds"}/mods/${m.modId}`,
              summary: isDraft
                ? `${m.status === "hidden" ? "Hidden" : "Unpublished Draft"} · NX #${m.modId}${m.categoryName ? ` · ${m.categoryName}` : ""}`
                : `Published · NX #${m.modId}${m.categoryName ? ` · ${m.categoryName}` : ""}`,
              thumbnailUrl: m.thumbnailUrl || undefined,
              downloads: m.downloads,
              isDraft,
              nexusModId: m.modId,
              provider: "nexus",
            };
          });
        setMyNexusMods(mapped);
        setMyNexusLoaded(true);
      })
      .catch(() => {
        if (live) setMyNexusLoaded(true);
      })
      .finally(() => {
        if (live) setMyNexusLoading(false);
      });
    return () => {
      live = false;
    };
  }, [myNexusLoaded]);

  const filteredMyNexus = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return myNexusMods;
    return myNexusMods.filter(
      (m) =>
        m.name.toLowerCase().includes(q) ||
        String(m.nexusModId ?? "").includes(q) ||
        (m.summary || "").toLowerCase().includes(q)
    );
  }, [myNexusMods, query]);

  // Load installed & staged mods once when switching to "installed" or on mount
  useEffect(() => {
    if (localLoaded) return;
    let live = true;
    Promise.all([
      api.listAllMods().catch((): ModRecord[] => []),
      invoke<InstalledDiskRow[]>("installed_mods").catch((): InstalledDiskRow[] => []),
    ]).then(([staged, installed]) => {
      if (!live) return;
      const seen = new Set<string>();
      const combined: UnifiedModResult[] = [];

      for (const m of staged) {
        const url =
          m.nexusUrl ||
          (m.nexusModId && m.nexusModId > 0
            ? `https://www.nexusmods.com/runescapedragonwilds/mods/${m.nexusModId}`
            : "");
        const key = (m.name || m.folderName).toLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);
        combined.push({
          key: `staged:${m.id}`,
          name: m.name || m.folderName,
          author: m.author || "",
          version: m.version || "",
          url,
          plugin: "",
          provider: detectProviderFromUrl(url) ?? "local",
        });
      }

      for (const row of installed) {
        const name = row.identity?.name || row.name || "";
        if (!name) continue;
        const key = name.toLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);
        const proj = row.project ?? row.receipt?.project ?? null;
        const url =
          row.page ||
          (proj && proj > 0
            ? `https://www.nexusmods.com/runescapedragonwilds/mods/${proj}`
            : row.identity?.githubRepo
            ? `https://github.com/${row.identity.githubRepo}`
            : "");
        combined.push({
          key: `installed:${row.path || name}`,
          name,
          author: row.identity?.author || row.receipt?.author || "",
          version: row.version || "",
          url,
          plugin: "",
          provider: detectProviderFromUrl(url) ?? "local",
        });
      }

      combined.sort((a, b) => a.name.localeCompare(b.name));
      setLocalMods(combined);
      setLocalLoaded(true);
    });
    return () => {
      live = false;
    };
  }, [localLoaded]);

  const filteredLocal = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return localMods.slice(0, 24);
    return localMods
      .filter(
        (m) =>
          m.name.toLowerCase().includes(q) ||
          m.author.toLowerCase().includes(q) ||
          m.url.toLowerCase().includes(q)
      )
      .slice(0, 30);
  }, [localMods, query]);

  async function runSearch(overrideQuery?: string, overrideSource?: SearchSource) {
    const q = (overrideQuery ?? query).trim();
    const src = overrideSource ?? source;
    if (src === "installed" || src === "mine") return;
    if (!q) return;

    setSearching(true);
    setSearchError("");
    setHasSearched(true);

    try {
      // Support bare Nexus Mod # (e.g. `1078`, `#1078`, `NX #1078`) or Nexus Edit URLs for unpublished drafts!
      const parsedRef = parseRequirementReference(q);
      if (parsedRef?.provider === "nexus" && parsedRef.nexusModId) {
        const ownMatch = myNexusMods.find((m) => m.nexusModId === parsedRef.nexusModId);
        if (ownMatch) {
          setResults([ownMatch]);
          return;
        }
        // Try live lookup first, falling back cleanly to an unpublished-draft Nexus mod link!
        try {
          const hits = await invoke<StudioHit[]>("fomod_builder", {
            request: {
              action: "studioSearch",
              provider: "nexus",
              domain: "runescapedragonwilds",
              term: parsedRef.url,
              offline: false,
            },
          });
          if (hits.length > 0) {
            setResults(
              hits.map((h, idx) => ({
                key: `nxnum:${parsedRef.nexusModId}:${idx}`,
                name: h.name || `Nexus Mod #${parsedRef.nexusModId}`,
                author: h.author,
                version: h.version,
                url: parsedRef.url,
                summary: h.summary,
                thumbnailUrl: h.thumbnail || undefined,
                nexusModId: parsedRef.nexusModId,
                provider: "nexus",
              }))
            );
            return;
          }
        } catch {
          // Unpublished or private draft mod — link cleanly by its Nexus mod number!
        }
        setResults([
          {
            key: `draft-nx:${parsedRef.nexusModId}`,
            name: `Nexus Mod #${parsedRef.nexusModId}`,
            author: "Unpublished Draft / Direct Link",
            url: parsedRef.url,
            summary: `Direct link to Nexus Mods #${parsedRef.nexusModId} (rename in the requirements list below once added).`,
            isDraft: true,
            nexusModId: parsedRef.nexusModId,
            provider: "nexus",
          },
        ]);
        return;
      }

      // Auto-detect pasted URL regardless of selected tab
      if (src === "link" || /^https?:\/\//i.test(q)) {
        const providerHint = /github\.com\//i.test(q)
          ? "github"
          : /curseforge\.com\//i.test(q)
          ? "curseforge"
          : "nexus";
        const hits = await invoke<StudioHit[]>("fomod_builder", {
          request: {
            action: "studioSearch",
            provider: providerHint,
            domain: "runescapedragonwilds",
            term: q,
            offline: false,
          },
        }).catch(async () =>
          invoke<StudioHit[]>("fomod_builder", {
            request: {
              action: "studioSearch",
              provider: providerHint,
              domain: "runescapedragonwilds",
              term: q,
              offline: true,
            },
          })
        );
        setResults(
          hits.map((h, idx) => ({
            key: `link:${h.link}:${idx}`,
            name: h.name,
            author: h.author,
            version: h.version,
            url: h.link,
            summary: h.summary,
            thumbnailUrl: h.thumbnail || undefined,
            provider:
              h.source === "CurseForge"
                ? "curseforge"
                : h.source === "GitHub"
                ? "github"
                : "nexus",
          }))
        );
        return;
      }

      if (src === "github") {
        const hits = await invoke<StudioHit[]>("fomod_builder", {
          request: {
            action: "studioSearch",
            provider: "github",
            domain: "runescapedragonwilds",
            term: q,
            offline: false,
          },
        });
        setResults(
          hits.map((h, idx) => ({
            key: `gh:${h.link}:${idx}`,
            name: h.name,
            author: h.author,
            version: h.version,
            url: h.link,
            summary: h.summary,
            thumbnailUrl: h.thumbnail || undefined,
            provider: "github",
          }))
        );
        return;
      }

      // Default: Unified live search across BOTH Nexus Mods & CurseForge
      const cards: NexusModCard[] = await api.searchNexusMods(q, "", "downloads", 1, "all");
      setResults(
        cards.slice(0, 18).map((c) => {
          const isCf = c.modId < 0 || (c.sources.includes("curseforge") && !c.sources.includes("nexus"));
          const url =
            (isCf ? c.curseforgeUrl || c.pageUrl : c.pageUrl) ||
            (c.modId > 0
              ? `https://www.nexusmods.com/runescapedragonwilds/mods/${c.modId}`
              : "");
          return {
            key: `card:${isCf ? "cf" : "nx"}:${c.modId}`,
            name: c.name,
            author: c.author,
            version: c.version,
            url,
            summary: c.summary?.replace(/<[^>]*>/g, " ").trim(),
            thumbnailUrl: c.pictureUrl || undefined,
            downloads: c.downloads,
            provider: isCf ? "curseforge" : "nexus",
          };
        })
      );
    } catch (e) {
      setSearchError(String(e));
      setResults([]);
    } finally {
      setSearching(false);
    }
  }

  async function addFromResult(item: UnifiedModResult) {
    if (isAlreadyListed(p.Requirements, item.name, item.url)) {
      onStatus?.(`“${item.name}” is already in Requirements.`);
      return;
    }
    setAddingKey(item.key);
    try {
      const thumb =
        includeThumbs && item.thumbnailUrl
          ? await fetchThumbnailBytes(item.provider, item.thumbnailUrl)
          : undefined;
      const entry: Requirement = {
        Name: item.name,
        Url: item.url,
        Plugin: item.plugin ?? "",
        Note: "",
        ...(thumb ? { Thumbnail: thumb } : {}),
      };
      edit((d) => {
        if (!isAlreadyListed(d.Requirements, entry.Name, entry.Url)) {
          d.Requirements.push(entry);
        }
      });
      onStatus?.(`Added requirement “${item.name}”.`);
    } finally {
      setAddingKey(null);
    }
  }

  function addPreset(presetItem: (typeof CORE_REQUIREMENT_PRESETS)[number]) {
    if (isAlreadyListed(p.Requirements, presetItem.name, presetItem.url)) {
      onStatus?.(`“${presetItem.name}” is already in Requirements.`);
      return;
    }
    edit((d) => {
      d.Requirements.push({
        Name: presetItem.name,
        Url: presetItem.url,
        Plugin: presetItem.plugin,
        Note: presetItem.note,
      });
    });
    onStatus?.(`Added ${presetItem.name} as a requirement.`);
  }

  const displayedResults =
    source === "installed"
      ? filteredLocal
      : source === "mine"
        ? filteredMyNexus
        : results;

  return (
    <div className="space-y-3">
      {/* Search & Quick-Add Card */}
      <section>
        <div className="line">
          <div>
            <h3>Find &amp; add requirements</h3>
            <p className="mt-0.5">
              Search Nexus Mods, CurseForge, GitHub, or your installed mods — click once to attach as a requirement.
            </p>
          </div>
          <label className="flex items-center gap-1.5 text-[11px] text-zinc-400 shrink-0 cursor-pointer">
            <input
              type="checkbox"
              checked={includeThumbs}
              onChange={(e) => setIncludeThumbs(e.target.checked)}
            />
            Embed thumbnails
          </label>
        </div>

        {/* One-click Core Dragonwilds Presets */}
        <div className="space-y-1.5">
          <div className="text-[11px] text-zinc-400 flex items-center gap-1.5">
            <Sparkles size={12} className="text-amber-300" />
            <span>Quick-add common Dragonwilds dependencies</span>
          </div>
          <div className="flex flex-wrap gap-1.5">
            {CORE_REQUIREMENT_PRESETS.map((presetItem) => {
              const added = isAlreadyListed(p.Requirements, presetItem.name, presetItem.url);
              return (
                <button
                  key={presetItem.id}
                  type="button"
                  disabled={added}
                  onClick={() => addPreset(presetItem)}
                  className={
                    added
                      ? "!border-emerald-400/35 !bg-emerald-500/10 !text-emerald-200"
                      : "hover:!border-amber-400/40"
                  }
                  title={presetItem.note}
                >
                  {added ? <Check size={12} /> : <Plus size={12} />}
                  <span>{presetItem.name}</span>
                  <span className="text-[10px] opacity-70">{presetItem.badge}</span>
                </button>
              );
            })}
          </div>
        </div>

        {/* Source tabs */}
        <div className="flex flex-wrap items-center gap-1.5 pt-1">
          {(
            [
              ["online", "Nexus & CurseForge"],
              ["mine", `My Nexus & Drafts (${myNexusMods.length})`],
              ["installed", `Installed (${localMods.length})`],
              ["github", "GitHub"],
              ["link", "Paste URL / Mod #"],
            ] as [SearchSource, string][]
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              aria-pressed={source === id}
              onClick={() => {
                setSource(id);
                setSearchError("");
                setHasSearched(false);
              }}
            >
              {label}
            </button>
          ))}
        </div>

        {/* Search input */}
        <div className="flex gap-2 items-center">
          <input
            aria-label="Search mods to add as requirements"
            placeholder={
              source === "mine"
                ? "Filter your published Nexus mods & unpublished drafts by name or mod #…"
                : source === "installed"
                ? "Filter your installed or staged mods…"
                : source === "github"
                ? "Search GitHub repos (e.g. RSDW-SettingsMenu)…"
                : source === "link"
                ? "Enter a Nexus Mod # (e.g. 1078 for a draft), Edit URL, or CurseForge / GitHub URL…"
                : "Search by name OR enter any Nexus Mod # (e.g. 1078 for unpublished drafts)…"
            }
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && source !== "installed" && source !== "mine" && query.trim()) {
                e.preventDefault();
                void runSearch();
              }
            }}
          />
          {source !== "installed" && source !== "mine" && (
            <button
              type="button"
              className="accent shrink-0"
              disabled={searching || !query.trim()}
              onClick={() => void runSearch()}
            >
              {searching ? (
                <LoaderCircle size={14} className="animate-spin" />
              ) : source === "link" ? (
                <Link2 size={14} />
              ) : (
                <Search size={14} />
              )}
              <span>{source === "link" ? "Resolve" : "Search"}</span>
            </button>
          )}
        </div>

        {searchError && (
          <p role="alert" className="text-xs text-rose-300 break-words">
            {searchError}
          </p>
        )}

        {/* Search results list */}
        {(source === "installed" || source === "mine" || hasSearched) && (
          <div className="space-y-1.5 max-h-72 overflow-y-auto pr-1">
            {displayedResults.length === 0 ? (
              <p className="text-xs text-zinc-400 py-2">
                {searching || (source === "mine" && myNexusLoading)
                  ? "Searching…"
                  : source === "installed"
                  ? "No local mods matched that filter."
                  : "No mods found. Try a shorter name, switch to GitHub, or paste a direct URL."}
              </p>
            ) : (
              displayedResults.map((item) => {
                const already = isAlreadyListed(p.Requirements, item.name, item.url);
                const busy = addingKey === item.key;
                const dl = formatDownloads(item.downloads);
                return (
                  <div
                    key={item.key}
                    className="req-result-row flex items-center gap-3 rounded-lg border border-white/10 bg-black/25 px-3 py-2 hover:border-white/20 transition-colors"
                  >
                    {item.thumbnailUrl ? (
                      <img
                        src={item.thumbnailUrl}
                        alt=""
                        className="w-12 h-9 rounded object-cover shrink-0 border border-white/10 bg-black/40"
                      />
                    ) : (
                      <div className="w-12 h-9 rounded shrink-0 border border-white/10 bg-white/[0.04] flex items-center justify-center text-zinc-500">
                        <FolderOpen size={14} />
                      </div>
                    )}
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <span className="font-semibold text-zinc-100 truncate">
                          {item.name}
                        </span>
                        {item.provider === "nexus" || item.provider === "curseforge" ? (
                          <ProviderBadge provider={item.provider} />
                        ) : item.provider === "github" ? (
                          <span className="px-1.5 py-0.5 rounded text-[10px] border border-white/15 bg-white/[0.06] text-zinc-300">
                            GitHub
                          </span>
                        ) : (
                          <span className="px-1.5 py-0.5 rounded text-[10px] border border-white/15 bg-white/[0.06] text-zinc-300">
                            Installed
                          </span>
                        )}
                      </div>
                      <div className="flex items-center gap-2 text-[11px] text-zinc-400 truncate mt-0.5">
                        {item.author && <span>By {item.author}</span>}
                        {item.version && <span>v{item.version}</span>}
                        {dl && (
                          <span className="inline-flex items-center gap-0.5">
                            <Download size={10} /> {dl}
                          </span>
                        )}
                      </div>
                    </div>
                    <button
                      type="button"
                      disabled={already || busy}
                      className={
                        already
                          ? "!border-emerald-400/35 !bg-emerald-500/15 !text-emerald-200 shrink-0"
                          : "accent shrink-0"
                      }
                      onClick={() => void addFromResult(item)}
                    >
                      {busy ? (
                        <LoaderCircle size={13} className="animate-spin" />
                      ) : already ? (
                        <Check size={13} />
                      ) : (
                        <Plus size={13} />
                      )}
                      <span>{already ? "Added" : "Add"}</span>
                    </button>
                  </div>
                );
              })
            )}
          </div>
        )}
      </section>

      {/* Current Requirements List */}
      <section>
        <div className="line">
          <h3>
            Configured requirements · {p.Requirements.length}
          </h3>
          <button
            type="button"
            onClick={() => {
              const nextIdx = p.Requirements.length;
              edit((d) => d.Requirements.push({ Name: "", Plugin: "", Url: "", Note: "" }));
              setExpandedIndex(nextIdx);
            }}
          >
            <Plus size={13} />
            Manual entry
          </button>
        </div>

        {p.Requirements.length === 0 ? (
          <p className="text-zinc-400">
            No requirements added yet. Use the search bar or quick-add buttons above, or leave empty for standalone mods.
          </p>
        ) : (
          <div className="space-y-2.5">
            {p.Requirements.map((r, i) => {
              const thumbSrc = bytesToDataUrl(r.Thumbnail);
              const prov = detectProviderFromUrl(r.Url);
              const isOpen = !compact || expandedIndex === i || !r.Name.trim();
              return (
                <div
                  key={i}
                  className="rounded-xl border border-white/10 bg-black/25 p-3 space-y-2.5"
                >
                  <div className="flex items-center gap-3">
                    {thumbSrc ? (
                      <img
                        src={thumbSrc}
                        alt=""
                        className="w-12 h-9 rounded object-cover shrink-0 border border-white/10"
                      />
                    ) : (
                      <div className="w-12 h-9 rounded shrink-0 border border-white/10 bg-white/[0.03] flex items-center justify-center text-zinc-500">
                        <ImagePlus size={14} />
                      </div>
                    )}
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <strong className="text-zinc-100 truncate">
                          {r.Name || "Untitled requirement"}
                        </strong>
                        {prov === "nexus" || prov === "curseforge" ? (
                          <ProviderBadge provider={prov} />
                        ) : prov === "github" ? (
                          <span className="px-1.5 py-0.5 rounded text-[10px] border border-white/15 bg-white/[0.06] text-zinc-300">
                            GitHub
                          </span>
                        ) : null}
                        {r.Plugin && (
                          <span className="px-1.5 py-0.5 rounded text-[10px] font-mono border border-sky-400/30 bg-sky-500/10 text-sky-200">
                            Check: {r.Plugin}
                          </span>
                        )}
                      </div>
                      {r.Url && (
                        <div className="text-[11px] text-zinc-400 truncate">
                          {r.Url}
                        </div>
                      )}
                    </div>
                    <div className="flex items-center gap-1 shrink-0">
                      {r.Url && (
                        <button
                          type="button"
                          title="Open requirement page"
                          onClick={() => void openLink(r.Url)}
                        >
                          <ExternalLink size={12} />
                        </button>
                      )}
                      {compact && (
                        <button
                          type="button"
                          onClick={() => setExpandedIndex(isOpen ? null : i)}
                        >
                          {isOpen ? "Hide" : "Edit"}
                        </button>
                      )}
                      {p.Requirements.length > 1 && (
                        <>
                          <button
                            type="button"
                            disabled={i === 0}
                            title="Move requirement up"
                            onClick={() => edit((d) => move(d.Requirements, i, i - 1))}
                          >
                            <ArrowUp size={12} />
                          </button>
                          <button
                            type="button"
                            disabled={i === p.Requirements.length - 1}
                            title="Move requirement down"
                            onClick={() => edit((d) => move(d.Requirements, i, i + 1))}
                          >
                            <ArrowDown size={12} />
                          </button>
                        </>
                      )}
                      <button
                        type="button"
                        title="Remove requirement"
                        onClick={() => edit((d) => d.Requirements.splice(i, 1))}
                      >
                        <Trash2 size={12} />
                      </button>
                    </div>
                  </div>

                  {isOpen && (
                    <div className="space-y-2 pt-1 border-t border-white/[0.07]">
                      <div className="grid2">
                        <label>
                          Mod name
                          <input
                            value={r.Name ?? ""}
                            placeholder="e.g. Building Essentials"
                            onChange={(e) =>
                              edit((d) => {
                                d.Requirements[i].Name = e.target.value;
                              })
                            }
                          />
                        </label>
                        <label>
                          Website / Mod URL
                          <input
                            value={r.Url ?? ""}
                            placeholder="https://www.nexusmods.com/..."
                            onChange={(e) =>
                              edit((d) => {
                                d.Requirements[i].Url = e.target.value;
                              })
                            }
                          />
                        </label>
                        <label>
                          Plugin / File check (optional)
                          <input
                            value={r.Plugin ?? ""}
                            placeholder="e.g. SomeMod.esp or leave blank"
                            onChange={(e) =>
                              edit((d) => {
                                d.Requirements[i].Plugin = e.target.value;
                              })
                            }
                          />
                        </label>
                        <label>
                          Note for players
                          <input
                            value={r.Note ?? ""}
                            placeholder="e.g. Required for custom crafting stations"
                            onChange={(e) =>
                              edit((d) => {
                                d.Requirements[i].Note = e.target.value;
                              })
                            }
                          />
                        </label>
                      </div>
                      {r.Thumbnail && (
                        <div className="flex justify-end">
                          <button
                            type="button"
                            onClick={() =>
                              edit((d) => {
                                delete d.Requirements[i].Thumbnail;
                              })
                            }
                          >
                            Remove embedded thumbnail
                          </button>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}
