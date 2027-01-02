import { useEffect, useMemo, useState } from "react";
import {
  Coffee,
  Download,
  ExternalLink,
  EyeOff,
  Flag,
  Heart,
  Loader2,
  MessageSquare,
  Package,
  Search,
  ThumbsUp,
  User,
  Users,
  X,
} from "lucide-react";
import type { ModDonationLink, NexusModCard } from "../types";
import { api } from "../lib/tauri";
import { openLink } from "../lib/providerLinks";
import { canonicalAuthorQuery } from "../lib/modMatcher";
import { resolveModSupportSignals } from "../lib/modBadges";
import { hideBrowserAuthor } from "../lib/browserFilters";
import {
  applyCrossStoreLinks,
  useCrossStoreLinks,
  type LinkedModCard,
} from "../lib/crossStoreLinks";
import { stripRichMarkup } from "../lib/richMarkup";
import { ProviderBadge } from "./ProviderBadge";
import { ReportModModal } from "./ReportModModal";
import { ContactAuthorModal } from "./ContactAuthorModal";
import { TopModalDialog } from "./TopModalDialog";

export interface AuthorProfileTarget {
  author: string;
  uploaderName?: string | null;
  coManagers?: string[];
  avatarUrl?: string | null;
  nexusUrl?: string | null;
  curseforgeUrl?: string | null;
  githubUrl?: string | null;
  /** Optional mod cards already loaded in the feed to show immediately */
  seedMods?: NexusModCard[];
}

interface AuthorProfileModalProps {
  target: AuthorProfileTarget | null;
  onClose: () => void;
  onOpenMod: (mod: NexusModCard) => void;
}

type AuthorStoreFilter = "all" | "nexus" | "curseforge" | "github";

function deriveCurseForgeProfileUrl(cards: NexusModCard[], fallback?: string | null): string | null {
  if (fallback && /curseforge\.com/i.test(fallback)) return fallback;
  const cfCard = cards.find(
    (c) =>
      c.modId < 0 ||
      Boolean(c.curseforgeUrl) ||
      (c.sources ?? []).includes("curseforge")
  );
  if (!cfCard) return null;
  if (cfCard.authorUrl && /curseforge\.com/i.test(cfCard.authorUrl)) {
    return cfCard.authorUrl;
  }
  const handle = (cfCard.uploaderName || cfCard.author || "").trim();
  if (handle) {
    return `https://www.curseforge.com/members/${encodeURIComponent(handle)}/projects`;
  }
  return cfCard.curseforgeUrl || cfCard.pageUrl || null;
}

function deriveNexusProfileUrl(cards: NexusModCard[], fallback?: string | null): string | null {
  if (fallback && /nexusmods\.com/i.test(fallback)) return fallback;
  const nxCard = cards.find((c) => c.modId > 0 || (c.sources ?? []).includes("nexus"));
  if (!nxCard) return null;
  if (nxCard.authorUrl && /nexusmods\.com/i.test(nxCard.authorUrl)) {
    return nxCard.authorUrl;
  }
  if (nxCard.uploaderMemberId) {
    return `https://www.nexusmods.com/users/${nxCard.uploaderMemberId}`;
  }
  const handle = (nxCard.uploaderName || nxCard.author || "").trim();
  if (handle) {
    return `https://www.nexusmods.com/profile/${encodeURIComponent(handle)}/mods`;
  }
  return null;
}

function deriveGitHubProfileUrl(cards: NexusModCard[], fallback?: string | null): string | null {
  if (fallback && /github\.com/i.test(fallback)) return fallback;
  const ghCard = cards.find((c) => Boolean(c.githubUrl || c.githubRepo));
  if (!ghCard) return null;
  const repo = ghCard.githubRepo?.trim();
  if (repo && repo.includes("/")) {
    const owner = repo.split("/")[0];
    return `https://github.com/${encodeURIComponent(owner)}`;
  }
  return ghCard.githubUrl || null;
}

export function AuthorProfileModal({
  target,
  onClose,
  onOpenMod,
}: AuthorProfileModalProps) {
  const crossStoreLinks = useCrossStoreLinks();
  const [liveMods, setLiveMods] = useState<NexusModCard[]>([]);
  const [loading, setLoading] = useState(false);
  const [filterText, setFilterText] = useState("");
  const [storeFilter, setStoreFilter] = useState<AuthorStoreFilter>("all");
  const [reportOpen, setReportOpen] = useState(false);
  const [contactOpen, setContactOpen] = useState(false);

  useEffect(() => {
    if (!target) {
      setLiveMods([]);
      setReportOpen(false);
      setContactOpen(false);
      return;
    }
    let live = true;
    setLoading(true);
    setFilterText("");
    setStoreFilter("all");
    setReportOpen(false);
    setContactOpen(false);
    const lookupName = (target.uploaderName || target.author || "").trim();
    const altName = target.author.trim();
    const queries = Array.from(
      new Set(
        [canonicalAuthorQuery(lookupName), canonicalAuthorQuery(altName)].filter(
          (s) => s.length >= 2
        )
      )
    );
    Promise.all(
      queries.map((q) => api.searchModsByAuthor(q, "all").catch(() => [] as NexusModCard[]))
    )
      .then((batches) => {
        if (!live) return;
        const map = new Map<string, NexusModCard>();
        for (const batch of batches) {
          for (const m of batch) {
            const key = `${m.modId}:${m.pageUrl}`;
            if (!map.has(key)) map.set(key, m);
          }
        }
        setLiveMods(Array.from(map.values()));
      })
      .finally(() => {
        if (live) setLoading(false);
      });
    return () => {
      live = false;
    };
  }, [target?.author, target?.uploaderName]);

  // Combine seeded + live mods and automatically merge cross-store duplicates (Nexus + CurseForge + GitHub)
  const allAuthorMods: LinkedModCard[] = useMemo(() => {
    if (!target) return [];
    const map = new Map<number, NexusModCard>();
    const add = (m: NexusModCard) => {
      const existing = map.get(m.modId);
      if (!existing) {
        map.set(m.modId, m);
      } else {
        const sources = Array.from(
          new Set([...(existing.sources ?? []), ...(m.sources ?? [])])
        );
        map.set(m.modId, {
          ...existing,
          sources,
          curseforgeModId: existing.curseforgeModId ?? m.curseforgeModId,
          curseforgeUrl: existing.curseforgeUrl ?? m.curseforgeUrl,
          curseforgeDownloads: existing.curseforgeDownloads ?? m.curseforgeDownloads,
          githubRepo: existing.githubRepo ?? m.githubRepo,
          githubUrl: existing.githubUrl ?? m.githubUrl,
          uploaderAvatar: existing.uploaderAvatar ?? m.uploaderAvatar,
        });
      }
    };
    for (const m of target.seedMods ?? []) add(m);
    for (const m of liveMods) add(m);
    const merged = applyCrossStoreLinks(Array.from(map.values()), crossStoreLinks);
    return merged.sort(
      (a, b) =>
        (b.downloads + (b.curseforgeDownloads ?? 0)) -
        (a.downloads + (a.curseforgeDownloads ?? 0))
    );
  }, [target, liveMods, crossStoreLinks]);

  const filteredMods = useMemo(() => {
    const q = filterText.trim().toLowerCase();
    return allAuthorMods.filter((m) => {
      const sources = m.sources ?? [m.modId < 0 ? "curseforge" : "nexus"];
      if (storeFilter === "nexus" && !(m.modId > 0 || sources.includes("nexus"))) return false;
      if (
        storeFilter === "curseforge" &&
        !(m.modId < 0 || Boolean(m.curseforgeUrl) || sources.includes("curseforge"))
      ) {
        return false;
      }
      if (storeFilter === "github" && !(Boolean(m.githubRepo) || sources.includes("github"))) {
        return false;
      }
      if (!q) return true;
      return `${m.name} ${m.summary} ${m.category}`.toLowerCase().includes(q);
    });
  }, [allAuthorMods, filterText, storeFilter]);

  const stats = useMemo(() => {
    let totalDownloads = 0;
    let totalEndorsements = 0;
    const aliases = new Set<string>();
    const donationsMap = new Map<string, ModDonationLink>();
    const primaryLow = (target?.uploaderName || target?.author || "").toLowerCase();

    for (const m of allAuthorMods) {
      totalDownloads +=
        m.modId < 0
          ? m.curseforgeDownloads ?? m.downloads
          : m.downloads + (m.curseforgeDownloads ?? 0);
      totalEndorsements += m.endorsements || 0;
      if (m.author && m.author.toLowerCase() !== primaryLow) {
        aliases.add(m.author);
      }
      if (m.uploaderName && m.uploaderName.toLowerCase() !== primaryLow) {
        aliases.add(m.uploaderName);
      }
      const sig = resolveModSupportSignals(m);
      for (const d of sig.donationLinks) {
        if (!donationsMap.has(d.url)) donationsMap.set(d.url, d);
      }
    }
    return {
      totalDownloads,
      totalEndorsements,
      aliases: Array.from(aliases),
      donations: Array.from(donationsMap.values()),
    };
  }, [allAuthorMods, target]);

  if (!target) return null;

  const displayName = target.uploaderName?.trim() || target.author.trim() || "Unknown Author";
  const avatarUrl =
    target.avatarUrl ||
    allAuthorMods.find((m) => m.uploaderAvatar)?.uploaderAvatar ||
    null;
  const nexusProfileUrl = deriveNexusProfileUrl(allAuthorMods, target.nexusUrl);
  const curseforgeProfileUrl = deriveCurseForgeProfileUrl(allAuthorMods, target.curseforgeUrl);
  const githubProfileUrl = deriveGitHubProfileUrl(allAuthorMods, target.githubUrl);

  const hasNexus = Boolean(nexusProfileUrl);
  const hasCurseForge = Boolean(curseforgeProfileUrl);
  const hasGitHub = Boolean(githubProfileUrl);

  const primaryModForReport =
    allAuthorMods.find((m) => m.modId > 0) ?? allAuthorMods[0] ?? null;
  const primaryGitHubMod = allAuthorMods.find((m) => Boolean(m.githubRepo || m.githubUrl)) ?? null;

  return (
    <>
      <TopModalDialog
        ariaLabel={`Author profile for ${displayName}`}
        onClose={onClose}
        widthClass="w-[min(54rem,95vw)]"
      >
        <div className="w-full max-h-[88vh] flex flex-col rounded-2xl border border-white/15 bg-[#12141c] text-zinc-100 shadow-2xl overflow-hidden text-xs">
          {/* Centered Author Header */}
          <header className="relative px-6 py-5 border-b border-white/10 bg-gradient-to-b from-amber-500/[.09] via-white/[.02] to-transparent flex flex-col items-center text-center gap-2">
            <button
              type="button"
              onClick={onClose}
              aria-label="Close author profile"
              className="absolute top-3.5 right-3.5 p-1.5 rounded-lg text-zinc-400 hover:text-white hover:bg-white/10"
            >
              <X size={16} />
            </button>

            {avatarUrl ? (
              <img
                src={avatarUrl}
                alt={displayName}
                className="w-16 h-16 rounded-full object-cover border-2 border-amber-400/55 shadow-lg"
              />
            ) : (
              <div className="w-16 h-16 rounded-full bg-amber-400/15 border-2 border-amber-400/40 flex items-center justify-center text-xl font-bold text-amber-200 shadow-lg">
                {displayName.slice(0, 2).toUpperCase()}
              </div>
            )}

            <h2 className="text-lg font-bold text-white tracking-tight">
              {displayName}
            </h2>

            {/* Centered Storefront / Location Ribbon directly beneath Author Name */}
            <div className="flex flex-wrap items-center justify-center gap-1.5">
              {nexusProfileUrl && (
                <button
                  type="button"
                  onClick={() => void openLink(nexusProfileUrl)}
                  title="Open Nexus Mods profile"
                  className="inline-flex hover:brightness-115 transition"
                >
                  <ProviderBadge provider="nexus" />
                </button>
              )}
              {curseforgeProfileUrl && (
                <button
                  type="button"
                  onClick={() => void openLink(curseforgeProfileUrl)}
                  title="Open CurseForge profile"
                  className="inline-flex hover:brightness-115 transition"
                >
                  <ProviderBadge provider="curseforge" />
                </button>
              )}
              {githubProfileUrl && (
                <button
                  type="button"
                  onClick={() => void openLink(githubProfileUrl)}
                  title="Open GitHub profile"
                  className="inline-flex hover:brightness-115 transition"
                >
                  <ProviderBadge provider="github" />
                </button>
              )}
              {stats.donations.slice(0, 2).map((d) => (
                <button
                  key={d.url}
                  type="button"
                  onClick={() => void openLink(d.url)}
                  className="inline-flex items-center gap-1 rounded px-2 py-0.5 text-[10.5px] font-semibold border border-rose-400/35 bg-rose-500/15 hover:bg-rose-500/25 text-rose-100 transition-colors"
                >
                  {d.provider === "kofi" || d.provider === "buymeacoffee" ? (
                    <Coffee size={11} />
                  ) : (
                    <Heart size={11} />
                  )}
                  {d.label}
                </button>
              ))}
            </div>

            {(stats.aliases.length > 0 || (target.coManagers?.length ?? 0) > 0) && (
              <div className="flex flex-wrap items-center justify-center gap-3 text-[11px] text-zinc-400">
                {stats.aliases.length > 0 && (
                  <span className="inline-flex items-center gap-1">
                    <User size={11} className="text-zinc-500" />
                    Also credited as: {stats.aliases.slice(0, 3).join(", ")}
                  </span>
                )}
                {(target.coManagers?.length ?? 0) > 0 && (
                  <span className="inline-flex items-center gap-1 text-amber-200/90">
                    <Users size={11} />
                    Collaborators: {target.coManagers!.slice(0, 4).join(", ")}
                  </span>
                )}
              </div>
            )}

            <div className="flex flex-wrap items-center justify-center gap-4 text-[11.5px] text-zinc-300 pt-0.5">
              <span className="inline-flex items-center gap-1">
                <Package size={12} className="text-amber-300" />
                <strong>{allAuthorMods.length}</strong> mod{allAuthorMods.length === 1 ? "" : "s"}
              </span>
              <span className="inline-flex items-center gap-1">
                <Download size={12} className="text-sky-400" />
                <strong>{stats.totalDownloads.toLocaleString()}</strong> downloads
              </span>
              <span className="inline-flex items-center gap-1">
                <ThumbsUp size={12} className="text-amber-400" />
                <strong>{stats.totalEndorsements.toLocaleString()}</strong> endorsements
              </span>
            </div>
          </header>

          {/* Filter & Search Bar */}
          <div className="px-5 py-2.5 border-b border-white/[.07] bg-black/25 flex flex-wrap items-center justify-between gap-2">
            <div className="inline-flex items-center rounded-lg border border-white/10 bg-zinc-950 p-0.5 text-[11px]">
              {(
                [
                  { id: "all" as const, label: `All (${allAuthorMods.length})` },
                  ...(hasNexus ? [{ id: "nexus" as const, label: "Nexus Mods" }] : []),
                  ...(hasCurseForge ? [{ id: "curseforge" as const, label: "CurseForge" }] : []),
                  ...(hasGitHub ? [{ id: "github" as const, label: "GitHub" }] : []),
                ]
              ).map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => setStoreFilter(opt.id)}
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

            <div className="relative w-56">
              <Search size={12} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-zinc-500" />
              <input
                type="search"
                value={filterText}
                onChange={(e) => setFilterText(e.target.value)}
                placeholder={`Search ${displayName}'s mods…`}
                className="w-full h-7 rounded-lg bg-zinc-950 border border-white/10 pl-7 pr-2.5 text-[11px] text-zinc-100 placeholder:text-zinc-500 focus:outline-none focus:border-amber-400/50"
              />
            </div>
          </div>

          {/* Author Mods Grid */}
          <div className="flex-1 overflow-y-auto p-5">
            {loading && allAuthorMods.length === 0 ? (
              <div className="py-12 flex items-center justify-center gap-2 text-zinc-400">
                <Loader2 size={16} className="animate-spin text-amber-300" />
                Loading {displayName}&apos;s mods across Nexus Mods &amp; CurseForge…
              </div>
            ) : filteredMods.length === 0 ? (
              <p className="py-10 text-center text-zinc-500">
                No matching mods found for this author.
              </p>
            ) : (
              <div className="grid sm:grid-cols-2 gap-3">
                {filteredMods.map((m) => (
                  <button
                    key={`${m.modId}-${m.pageUrl}`}
                    type="button"
                    onClick={() => {
                      onClose();
                      onOpenMod(m);
                    }}
                    className="group flex items-start gap-3 rounded-xl border border-white/10 bg-zinc-950/80 hover:border-amber-400/45 hover:bg-amber-400/[.05] p-2.5 text-left transition-colors"
                  >
                    {m.pictureUrl ? (
                      <img
                        src={m.pictureUrl}
                        alt={m.name}
                        loading="lazy"
                        className="w-20 h-14 rounded-lg object-cover border border-white/10 shrink-0"
                      />
                    ) : (
                      <div className="w-20 h-14 rounded-lg bg-zinc-900 border border-white/10 flex items-center justify-center text-zinc-600 shrink-0">
                        <Package size={16} />
                      </div>
                    )}
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex items-center justify-between gap-1.5">
                        <span className="font-semibold text-zinc-100 group-hover:text-amber-200 truncate">
                          {m.name}
                        </span>
                        <span className="text-[10px] font-mono text-zinc-500 shrink-0">
                          v{m.version}
                        </span>
                      </div>
                      <p className="text-[11px] text-zinc-400 line-clamp-1">
                        {stripRichMarkup(m.summary) || "Open details to inspect this mod."}
                      </p>
                      <div className="flex flex-wrap items-center gap-1.5 pt-0.5 text-[10px] text-zinc-400">
                        {(m.sources ?? [m.modId < 0 ? "curseforge" : "nexus"]).includes("nexus") && (
                          <ProviderBadge provider="nexus" iconOnly />
                        )}
                        {((m.sources ?? []).includes("curseforge") || Boolean(m.curseforgeUrl)) && (
                          <ProviderBadge provider="curseforge" iconOnly />
                        )}
                        {((m.sources ?? []).includes("github") || Boolean(m.githubRepo)) && (
                          <ProviderBadge provider="github" iconOnly />
                        )}
                        <span className="inline-flex items-center gap-0.5 text-zinc-300">
                          <ThumbsUp size={10} className="text-amber-400" />
                          {m.endorsements.toLocaleString()}
                        </span>
                        <span className="inline-flex items-center gap-0.5 text-zinc-300">
                          <Download size={10} className="text-sky-400" />
                          {(
                            m.modId < 0
                              ? m.curseforgeDownloads ?? m.downloads
                              : m.downloads + (m.curseforgeDownloads ?? 0)
                          ).toLocaleString()}
                        </span>
                      </div>
                    </div>
                  </button>
                ))}
              </div>
            )}
          </div>

          {/* Bottom Storefront, Report & Hide Footer */}
          <footer className="px-5 py-3 border-t border-white/10 bg-white/[.02] flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-[10.5px] font-semibold uppercase tracking-wider text-zinc-500 mr-0.5">
                Author Pages:
              </span>
              {nexusProfileUrl && (
                <button
                  type="button"
                  onClick={() => void openLink(nexusProfileUrl)}
                  className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-amber-400/30 bg-amber-400/10 hover:bg-amber-400/20 px-2.5 text-[11px] font-semibold text-amber-100 transition-colors"
                >
                  <ProviderBadge provider="nexus" iconOnly />
                  Nexus Mods
                  <ExternalLink size={11} className="opacity-75" />
                </button>
              )}
              {curseforgeProfileUrl && (
                <button
                  type="button"
                  onClick={() => void openLink(curseforgeProfileUrl)}
                  className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-orange-400/30 bg-orange-500/10 hover:bg-orange-500/20 px-2.5 text-[11px] font-semibold text-orange-100 transition-colors"
                >
                  <ProviderBadge provider="curseforge" iconOnly />
                  CurseForge
                  <ExternalLink size={11} className="opacity-75" />
                </button>
              )}
              {githubProfileUrl && (
                <button
                  type="button"
                  onClick={() => void openLink(githubProfileUrl)}
                  className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-white/20 bg-white/[.06] hover:bg-white/[.12] px-2.5 text-[11px] font-semibold text-zinc-100 transition-colors"
                >
                  <ProviderBadge provider="github" iconOnly />
                  GitHub
                  <ExternalLink size={11} className="opacity-75" />
                </button>
              )}
            </div>

            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => setContactOpen(true)}
                title={`Send a message or bug report to ${displayName} via Nexus Mods, CurseForge, or GitHub`}
                className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-amber-400 hover:bg-amber-300 px-3 text-[11px] font-semibold text-zinc-950 transition-colors"
              >
                <MessageSquare size={12} /> Message Author
              </button>
              <button
                type="button"
                onClick={() => setReportOpen(true)}
                title={`Report ${displayName} or their mods via Nexus Mods, CurseForge, or GitHub`}
                className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-rose-400/30 bg-rose-500/10 hover:bg-rose-500/20 px-2.5 text-[11px] font-medium text-rose-200 transition-colors"
              >
                <Flag size={12} /> Report
              </button>
              <button
                type="button"
                onClick={() => {
                  hideBrowserAuthor(displayName);
                  onClose();
                }}
                title={`Hide all mods by ${displayName} in Mod Browser`}
                className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-white/10 bg-white/[.04] hover:bg-rose-500/15 hover:text-rose-200 hover:border-rose-400/30 px-2.5 text-[11px] text-zinc-400 transition-colors"
              >
                <EyeOff size={12} /> Hide Author
              </button>
            </div>
          </footer>
        </div>
      </TopModalDialog>

      {contactOpen && (
        <ContactAuthorModal
          target={{
            author: displayName,
            avatarUrl,
            nexusProfileUrl,
            curseforgeProfileUrl,
            githubProfileUrl,
            authorMods: allAuthorMods.map((m) => ({
              name: m.name,
              version: m.version,
              nexusModId: m.modId > 0 ? m.modId : null,
              nexusUrl: m.modId > 0 ? m.pageUrl : null,
              curseforgeModId: m.curseforgeModId ?? (m.modId < 0 ? Math.abs(m.modId) : null),
              curseforgeUrl: m.curseforgeUrl ?? (m.modId < 0 ? m.pageUrl : null),
              githubRepo: m.githubRepo ?? null,
              githubUrl: m.githubUrl ?? null,
              pageUrl: m.pageUrl,
            })),
            initialMode: "message",
          }}
          onClose={() => setContactOpen(false)}
        />
      )}

      {reportOpen && (
        <ReportModModal
          mod={{
            modName: primaryModForReport
              ? `${displayName} (${primaryModForReport.name})`
              : `${displayName} (Author Profile)`,
            author: displayName,
            version: primaryModForReport?.version ?? null,
            nexusModId:
              primaryModForReport && primaryModForReport.modId > 0
                ? primaryModForReport.modId
                : null,
            nexusUrl:
              nexusProfileUrl ||
              (primaryModForReport && primaryModForReport.modId > 0
                ? primaryModForReport.pageUrl
                : null),
            curseforgeModId:
              primaryModForReport?.curseforgeModId ??
              (primaryModForReport && primaryModForReport.modId < 0
                ? Math.abs(primaryModForReport.modId)
                : null),
            curseforgeUrl:
              curseforgeProfileUrl || primaryModForReport?.curseforgeUrl || null,
            githubRepo: primaryGitHubMod?.githubRepo ?? null,
            pageUrl:
              nexusProfileUrl ||
              curseforgeProfileUrl ||
              githubProfileUrl ||
              primaryModForReport?.pageUrl ||
              null,
          }}
          onClose={() => setReportOpen(false)}
        />
      )}
    </>
  );
}
