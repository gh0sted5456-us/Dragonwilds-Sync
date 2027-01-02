import { ProviderBadge } from "./ProviderBadge";
import { useEffect, useMemo, useState } from "react";
import { usePresenceFocus } from "../lib/presence";
import {
  ArrowLeft,
  Bell,
  BellRing,
  Check,
  Copy,
  ExternalLink,
  ThumbsUp,
  Download,
  User,
  Users,
  Upload,
  Calendar,
  Clock,
  Coffee,
  Sparkles,
  CheckCircle2,
  Puzzle,
  FileArchive,
  FolderTree,
  Heart,
  BookOpen,
  Bug,
  FileText,
  Film,
  Image as ImageIcon,
  Loader2,
  AlertCircle,
  MessageSquare,
  Plus,
  Scale,
  ScrollText,
  Share2,
  ShieldAlert,
  ShieldCheck,
  Tag,
  Flag,
  History,
  X,
} from "lucide-react";
import { ReportModModal } from "./ReportModModal";
import {
  AuthorProfileModal,
  type AuthorProfileTarget,
} from "./AuthorProfileModal";
import { ModChangelogModal } from "./ModChangelogModal";
import {
  rememberModSupportSignals,
  resolveModSupportSignals,
} from "../lib/modBadges";
import type { ReportCategoryId } from "../lib/reportMod";
import {
  buildModCommentsUrl,
  buildModPageSectionLinks,
  toggleFollowModBoard,
  useFollowedBoards,
} from "../lib/modBoards";
import {
  DRAGONWILDS_CURATED_TAGS,
  formatTagSuggestionNote,
  loadRecommendedTags,
  saveRecommendedTags,
  suggestTagsForMod,
} from "../lib/modTags";
import { RichDescription } from "./RichDescription";
import { stripRichMarkup } from "../lib/richMarkup";
import { buildModSharePayload, copyTextToClipboard, openLink } from "../lib/providerLinks";
import { api, formatBytes } from "../lib/tauri";
import {
  buildNexusPermissionsUrl,
  extractCredits,
  extractPermissions,
  extractUsageNotes,
  resolveLicenseBadges,
  type LicenseBadge,
} from "../lib/licenses";
import {
  PermissionsCreditsModal,
  type SourcePermissionsLink,
} from "./PermissionsCreditsModal";
import type {
  ModLegalDoc,
  ModChangelogVersion,
  ModRecord,
  NexusContentPreview,
  NexusDownloadRecord,
  NexusModCard,
  NexusModDetail,
  NexusModFile,
  NexusPagePermissions,
  NexusRequirement,
} from "../types";
import { useTauriEvent } from "../lib/useTauriEvent";

interface NexusModDetailPageProps {
  modId: number;
  initialCard?: NexusModCard | null;
  backLabel: string;
  installedMods: ModRecord[];
  nexusDownloads: NexusDownloadRecord[];
  onBack: () => void;
  onDownloadFile: (modId: number, fileId: number) => Promise<void>;
  downloading: boolean;
  onOpenRequiredMod: (modId: number) => void;
  onFilterSupportBadge?: (badge: "sync" | "community") => void;
  onEndorseMod: (localModId: string) => Promise<void>;
}

function formatShortDate(iso: string | null | undefined): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
    year: "numeric",
  });
}

function isWithin48Hours(iso: string | null | undefined): boolean {
  if (!iso) return false;
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return false;
  const diff = Date.now() - ms;
  return diff >= 0 && diff <= 48 * 60 * 60 * 1000;
}

function cardToFallbackDetail(card: NexusModCard): NexusModDetail {
  return {
    modId: card.modId,
    name: card.name,
    summary: card.summary,
    description: card.summary,
    author: card.author,
    authorUrl: card.authorUrl,
    uploaderAvatar: card.uploaderAvatar,
    version: card.version,
    endorsements: card.endorsements,
    downloads: card.downloads,
    pictureUrl: card.pictureUrl,
    category: card.category,
    tags: card.tags,
    requirements: card.requirements,
    createdAt: card.createdAt,
    updatedAt: card.updatedAt,
    pageUrl: card.pageUrl,
    files: [],
    sources: card.sources ?? ["nexus"],
    curseforgeModId: card.curseforgeModId ?? null,
    curseforgeUrl: card.curseforgeUrl ?? null,
    curseforgeDownloads: card.curseforgeDownloads ?? null,
    curseforgeUpdatedAt: card.curseforgeUpdatedAt ?? null,
    curseforgeSummary: card.curseforgeSummary ?? null,
  };
}

export function NexusModDetailPage({
  modId,
  initialCard,
  backLabel,
  installedMods,
  nexusDownloads,
  onBack,
  onDownloadFile,
  downloading,
  onOpenRequiredMod,
  onFilterSupportBadge,
  onEndorseMod,
}: NexusModDetailPageProps) {
  const [detail, setDetail] = useState<NexusModDetail | null>(() =>
    initialCard && initialCard.modId === modId
      ? cardToFallbackDetail(initialCard)
      : null
  );
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [section, setSection] = useState<"description" | "files">("description");
  usePresenceFocus("detail",section==="files"?"files":"nexus",modId<0?"curseforge":"nexus",detail?.modId===modId?detail.name:undefined);
  const [filePreviews, setFilePreviews] = useState<
    Record<number, NexusContentPreview | "loading">
  >({});
  const [legalDocs, setLegalDocs] = useState<ModLegalDoc[]>([]);
  const [shareFeedback, setShareFeedback] = useState<string | null>(null);
  const [legalModalOpen, setLegalModalOpen] = useState(false);
  const [nexusPagePerms, setNexusPagePerms] = useState<NexusPagePermissions | null>(null);
  const [reportModalOpen, setReportModalOpen] = useState(false);
  const [authorProfileTarget, setAuthorProfileTarget] = useState<AuthorProfileTarget | null>(null);
  const [reportCategory, setReportCategory] = useState<ReportCategoryId>("copyright");
  const [modChangelogs, setModChangelogs] = useState<ModChangelogVersion[]>([]);
  const [changelogOpen, setChangelogOpen] = useState(false);
  const [tagDrawerOpen, setTagDrawerOpen] = useState(false);
  const [recommendedTags, setRecommendedTags] = useState<string[]>([]);
  const [customTagInput, setCustomTagInput] = useState("");
  const [tagsCopied, setTagsCopied] = useState(false);
  const followedBoards = useFollowedBoards();

  const tagStorageKey = `mod_${modId}`;

  useEffect(() => {
    setRecommendedTags(loadRecommendedTags(tagStorageKey));
    setTagDrawerOpen(false);
    setCustomTagInput("");
    setTagsCopied(false);
  }, [tagStorageKey]);

  const smartTagSuggestions = useMemo(() => {
    if (!detail) return [];
    return suggestTagsForMod({
      name: detail.name,
      summary: detail.summary,
      description: detail.description,
      category: detail.category,
      existingTags: [...(detail.tags ?? []), ...recommendedTags],
      requirements: detail.requirements,
    });
  }, [detail, recommendedTags]);

  const toggleRecommended = (tag: string) => {
    const exists = recommendedTags.some(
      (t) => t.toLowerCase() === tag.toLowerCase()
    );
    const next = exists
      ? recommendedTags.filter((t) => t.toLowerCase() !== tag.toLowerCase())
      : [...recommendedTags, tag];
    setRecommendedTags(saveRecommendedTags(tagStorageKey, next));
  };

  const openReport = (cat: ReportCategoryId) => {
    setReportCategory(cat);
    setReportModalOpen(true);
  };

  const primaryDownloadFile = useMemo(() => {
    if (!detail || detail.files.length === 0) return null;
    return (
      detail.files.find((f) => f.primary) ??
      detail.files.find((f) => /main/i.test(f.categoryName)) ??
      detail.files[0]
    );
  }, [detail]);

  const boardInfo = useMemo(() => {
    if (!detail) return null;
    return buildModCommentsUrl({
      nexusModId: detail.modId > 0 ? detail.modId : null,
      curseforgeUrl: detail.curseforgeUrl || (detail.modId < 0 ? detail.pageUrl : null),
      pageUrl: detail.pageUrl,
    });
  }, [detail]);

  const isFollowingBoard = Boolean(
    boardInfo && followedBoards.some((b) => b.id === boardInfo.id)
  );

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    setDetail(
      initialCard && initialCard.modId === modId
        ? cardToFallbackDetail(initialCard)
        : null
    );
    setFilePreviews({});
    setSection("description");

    api
      .getNexusModDetail(modId)
      .then((res) => {
        if (!cancelled) setDetail(res);
      })
      .catch((err) => {
        if (!cancelled) setError(String(err));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    setModChangelogs([]);
    setNexusPagePerms(null);
    const nxId = modId > 0 ? modId : null;
    const cfId = initialCard?.curseforgeModId ?? (modId < 0 ? -modId : null);
    if (nxId) {
      api
        .getCachedNexusPermissions(nxId)
        .then((cached) => {
          if (!cancelled) setNexusPagePerms(cached);
        })
        .catch(() => {
          if (!cancelled) setNexusPagePerms(null);
        });
    }
    api
      .getModChangelogs(nxId, cfId)
      .then((list) => {
        if (!cancelled) setModChangelogs(list);
      })
      .catch(() => {
        if (!cancelled) setModChangelogs([]);
      });

    return () => {
      cancelled = true;
    };
  }, [modId, initialCard]);

  useTauriEvent<NexusPagePermissions>("nexus-permissions-captured", ({ payload }) => {
    if (payload && payload.modId === modId) {
      setNexusPagePerms(payload);
    }
  });

  const installedMod = installedMods.find((m) => m.nexusModId === modId) ?? null;

  const supportSignals = useMemo(() => {
    if (!detail) {
      return {
        syncCompatible: false,
        moddingCommunity: false,
        donationLinks: [],
        hasDonationMention: false,
      };
    }
    return resolveModSupportSignals(
      {
        modId: detail.modId,
        summary: detail.summary,
        curseforgeSummary: detail.curseforgeSummary,
        syncCompatible: initialCard?.syncCompatible,
        moddingCommunity: initialCard?.moddingCommunity,
        donationLinks: initialCard?.donationLinks,
        hasDonationMention: initialCard?.hasDonationMention,
      },
      detail.description
    );
  }, [detail, initialCard]);

  useEffect(() => {
    if (detail) {
      rememberModSupportSignals(detail.modId, supportSignals);
    }
  }, [detail, supportSignals]);

  useEffect(() => {
    let cancelled = false;
    const path = installedMod?.stagingPath;
    if (!path) {
      setLegalDocs([]);
      return;
    }
    api
      .readModLegalDocs(path)
      .then((docs) => {
        if (!cancelled) setLegalDocs(docs);
      })
      .catch(() => {
        if (!cancelled) setLegalDocs([]);
      });
    return () => {
      cancelled = true;
    };
  }, [installedMod?.stagingPath]);
  const lastDl =
    nexusDownloads.find((d) => d.nexusModId === modId)?.lastDownloadedAt ??
    installedMod?.installedAt ??
    null;

  function isRequirementDownloaded(req: NexusRequirement): { met: boolean; note?: string } {
    const lower = req.name.toLowerCase();
    // UE4SS (Nexus #935 Game Pass & #4 Steam) is provided automatically by Dragonwilds: Sync
    if (req.modId === 4 || req.modId === 935 || lower.includes("ue4ss")) {
      return {
        met: true,
        note: "Provided automatically by Dragonwilds: Sync (UE4SS · NX #935 / #4)",
      };
    }
    // RuneSchema is managed natively by Dragonwilds: Sync (linked to Nexus & GitHub)
    if (lower.includes("runeschema") || lower.includes("rune schema")) {
      return {
        met: true,
        note: "Provided & updated by Dragonwilds: Sync Core Frameworks (RuneSchema · Nexus / GitHub linked)",
      };
    }
    const hasSettingsMenu = installedMods.some(
      (m) =>
        m.nexusModId === 939 ||
        m.folderName.toLowerCase() === "settingsmenu" ||
        m.name.toLowerCase().includes("settings menu")
    );
    const hasModMenu = installedMods.some(
      (m) =>
        m.nexusModId === 548 ||
        m.folderName.toLowerCase() === "modmenu" ||
        m.name.toLowerCase().includes("mod menu")
    );
    // One-way rule: Settings Menu fulfills Mod Menu requirements, but Mod Menu does NOT fulfill Settings Menu!
    if (req.modId === 548 || lower.includes("mod menu")) {
      if (hasModMenu) return { met: true, note: "Mod Menu installed" };
      if (hasSettingsMenu) {
        return {
          met: true,
          note: "Fulfilled by Settings Menu (compatible with Mod Menu requirements)",
        };
      }
      return { met: false };
    }
    if (req.modId === 939 || lower.includes("settings menu")) {
      return hasSettingsMenu
        ? { met: true, note: "Settings Menu installed" }
        : { met: false, note: "Requires Settings Menu (Mod Menu does not fulfill Settings Menu)" };
    }
    if (req.modId !== null) {
      if (installedMods.some((m) => m.nexusModId === req.modId)) return { met: true };
      if (nexusDownloads.some((d) => d.nexusModId === req.modId)) return { met: true };
    }
    const found = installedMods.some(
      (m) =>
        m.name.toLowerCase().includes(lower) ||
        m.folderName.toLowerCase().includes(lower) ||
        (lower.includes("runeschema") && m.lane === "runeschema_core")
    );
    return { met: found };
  }

  async function handleShareDetail() {
    if (!detail) return;
    const payload = buildModSharePayload({
      name: detail.name,
      nexusModId: detail.modId > 0 ? detail.modId : null,
      nexusUrl: detail.modId > 0 ? detail.pageUrl : null,
      curseforgeUrl: detail.curseforgeUrl ?? (detail.modId < 0 ? detail.pageUrl : null),
      pageUrl: detail.pageUrl,
    });
    if (!payload) return;
    const ok = await copyTextToClipboard(payload.text);
    if (ok) {
      setShareFeedback(payload.label);
      window.setTimeout(() => setShareFeedback(null), 2200);
    }
  }

  async function handlePreviewFile(file: NexusModFile) {
    setFilePreviews((prev) => ({ ...prev, [file.fileId]: "loading" }));
    try {
      const prev = await api.previewNexusFileContents(
        modId,
        file.fileId,
        file.fileName
      );
      setFilePreviews((curr) => ({ ...curr, [file.fileId]: prev }));
    } catch (err) {
      setFilePreviews((curr) => ({
        ...curr,
        [file.fileId]: {
          modId,
          fileId: file.fileId,
          detectedRoute: "Unknown",
          hasFomod: false,
          entries: [],
          note: String(err),
        },
      }));
    }
  }

  if (detail && initialCard) {
    // Preserve merged dual-source metadata from the card if the backend detail came from a single site
    if (
      initialCard.curseforgeUrl &&
      !detail.curseforgeUrl &&
      detail.modId === initialCard.modId
    ) {
      detail.curseforgeModId = initialCard.curseforgeModId;
      detail.curseforgeUrl = initialCard.curseforgeUrl;
      detail.curseforgeDownloads = initialCard.curseforgeDownloads;
      detail.curseforgeUpdatedAt = initialCard.curseforgeUpdatedAt;
      detail.curseforgeSummary = initialCard.curseforgeSummary;
      detail.sources = initialCard.sources;
    }
  }

  return (
    <div className="space-y-5 max-w-5xl mx-auto">
      {/* Clean Aligned Top Bar */}
      <div className="flex flex-wrap items-center justify-between gap-2.5">
        <button
          type="button"
          onClick={onBack}
          className="h-8 px-3 rounded-lg bg-zinc-900 hover:bg-zinc-800 border border-zinc-800 text-xs font-medium text-zinc-200 inline-flex items-center justify-center gap-1.5 whitespace-nowrap transition-colors"
        >
          <ArrowLeft className="w-3.5 h-3.5" /> {backLabel}
        </button>

        {detail && (
          <div className="flex items-center gap-1.5 flex-wrap">
            {installedMod && installedMod.endorseStatus === "unendorsed" && (
              <button
                type="button"
                onClick={() => onEndorseMod(installedMod.id)}
                className="h-8 px-2.5 rounded-lg bg-amber-500/20 hover:bg-amber-500/30 text-amber-300 border border-amber-500/30 text-xs font-semibold inline-flex items-center justify-center gap-1.5 whitespace-nowrap transition-colors"
              >
                <Heart className="w-3.5 h-3.5" /> Endorse
              </button>
            )}
            {boardInfo && (
              <>
                <button
                  type="button"
                  onClick={() => {
                    const useForum = Boolean(nexusPagePerms?.hasForumTab || detail.modId === 1092);
                    const targetUrl =
                      boardInfo.provider === "nexus" && useForum
                        ? boardInfo.postsUrl.replace(/\?tab=posts\b/i, "?tab=forum")
                        : boardInfo.postsUrl;
                    void openLink(targetUrl);
                  }}
                  title="Open mod posts & discussion forums"
                  className="h-8 px-2.5 rounded-lg border border-sky-400/25 bg-sky-500/10 hover:bg-sky-500/20 text-sky-200 text-xs font-medium inline-flex items-center justify-center gap-1.5 whitespace-nowrap transition-colors"
                >
                  <MessageSquare className="w-3.5 h-3.5" />
                  <span>
                    {nexusPagePerms?.hasForumTab || detail.modId === 1092 ? "Forum" : "Posts"}
                    {nexusPagePerms?.postsCount != null ? ` (${nexusPagePerms.postsCount})` : ""}
                  </span>
                </button>
                {boardInfo.bugsUrl && (
                  <button
                    type="button"
                    onClick={() => void openLink(boardInfo.bugsUrl!)}
                    title="Open mod bug reports directly"
                    className="h-8 px-2.5 rounded-lg border border-rose-400/25 bg-rose-500/10 hover:bg-rose-500/20 text-rose-200 text-xs font-medium inline-flex items-center justify-center gap-1.5 whitespace-nowrap transition-colors"
                  >
                    <Bug className="w-3.5 h-3.5" />
                    <span>
                      Bugs{nexusPagePerms?.bugsCount != null ? ` (${nexusPagePerms.bugsCount})` : ""}
                    </span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={() =>
                    toggleFollowModBoard({
                      ...boardInfo,
                      name: detail.name,
                      author: detail.author || null,
                    })
                  }
                  title={isFollowingBoard ? "Following board (click to unfollow)" : "Follow mod board for new posts & updates"}
                  className={`h-8 px-2.5 rounded-lg border text-xs font-medium inline-flex items-center justify-center gap-1.5 whitespace-nowrap transition-colors ${
                    isFollowingBoard
                      ? "border-amber-400/40 bg-amber-400/15 text-amber-200 hover:bg-amber-400/25"
                      : "border-white/10 bg-white/[.04] hover:bg-white/[.09] text-zinc-200"
                  }`}
                >
                  {isFollowingBoard ? <BellRing className="w-3.5 h-3.5" /> : <Bell className="w-3.5 h-3.5" />}
                  {isFollowingBoard ? "Following" : "Follow"}
                </button>
              </>
            )}
            {detail.modId > 0 && detail.curseforgeModId && (
              <button
                type="button"
                onClick={() => onOpenRequiredMod(-detail.curseforgeModId!)}
                className="h-8 px-2.5 rounded-lg border border-orange-400/30 bg-orange-500/15 hover:bg-orange-500/25 text-xs font-medium text-orange-200 inline-flex items-center justify-center whitespace-nowrap transition-colors"
              >
                CF Files
              </button>
            )}
            {detail.curseforgeUrl && (
              <button
                type="button"
                onClick={() => api.browseCurseforge(detail.curseforgeUrl!)}
                className="h-8 px-2.5 rounded-lg bg-orange-500/15 hover:bg-orange-500/25 text-orange-200 border border-orange-500/30 text-xs font-medium inline-flex items-center justify-center gap-1.5 whitespace-nowrap transition-colors"
              >
                <ExternalLink className="w-3.5 h-3.5" /> CurseForge
              </button>
            )}
            {detail.modId > 0 && (
              <button
                type="button"
                onClick={() => openLink(detail.pageUrl)}
                className="h-8 px-3 rounded-lg bg-white/[.06] hover:bg-white/[.12] border border-white/10 text-zinc-100 text-xs font-medium inline-flex items-center justify-center gap-1.5 whitespace-nowrap transition-colors"
              >
                <ExternalLink className="w-3.5 h-3.5 text-amber-300" /> Nexus Page
              </button>
            )}
            <button
              type="button"
              onClick={() => void handleShareDetail()}
              title={
                detail.modId > 0 && detail.curseforgeUrl
                  ? "Copy Nexus & CurseForge links to clipboard"
                  : "Copy mod link to clipboard"
              }
              className={`h-8 px-2.5 rounded-lg border text-xs font-medium inline-flex items-center justify-center gap-1.5 whitespace-nowrap transition-colors ${
                shareFeedback
                  ? "border-emerald-400/45 bg-emerald-500/20 text-emerald-200"
                  : "border-white/10 bg-white/[.05] hover:bg-white/[.11] text-zinc-200"
              }`}
            >
              {shareFeedback ? <Check className="w-3.5 h-3.5" /> : <Share2 className="w-3.5 h-3.5 text-amber-300" />}
              {shareFeedback ? "Copied!" : "Share"}
            </button>
          </div>
        )}
      </div>

      {detail && (detail.modId === 935 || detail.modId === 4) && (
        <div className="rounded-xl border border-emerald-400/25 bg-emerald-500/10 px-4 py-2.5 text-xs text-emerald-100 flex flex-wrap items-center justify-between gap-2">
          <span>
            <strong className="text-emerald-200">Core Framework · UE4SS:</strong>{" "}
            Both Nexus #{detail.modId === 935 ? "935 (Game Pass)" : "4 (Steam)"} and Nexus #{detail.modId === 935 ? "4 (Steam)" : "935 (Game Pass)"} are UE4SS. Sync maintains clean, SHA-256 verified Steam, Game Pass &amp; Dedicated Server UE4SS builds directly on Sync&apos;s GitHub under <span className="font-semibold">Core Frameworks</span>.
          </span>
        </div>
      )}

      {loading && !detail && (
        <div className="rounded-2xl border border-zinc-800 bg-zinc-900/50 p-12 flex flex-col items-center justify-center gap-3 text-zinc-400 text-sm">
          <Loader2 className="w-6 h-6 animate-spin text-amber-400" />
          Loading mod details…
        </div>
      )}

      {error && !loading && !detail && (
        <div className="rounded-2xl border border-rose-500/30 bg-rose-500/10 p-6 space-y-3">
          <div className="text-sm font-semibold text-rose-200 flex items-center gap-2">
            <AlertCircle className="w-4 h-4 text-rose-400" />
            Could not load mod page in-app
          </div>
          <p className="text-xs text-rose-200/80">{error}</p>
          <button
            type="button"
            onClick={() => modId < 0
              ? api.browseCurseforge(initialCard?.curseforgeUrl ?? "https://www.curseforge.com/runescape-dragonwilds")
              : openLink(`https://www.nexusmods.com/runescapedragonwilds/mods/${modId}`)}

            className="px-3.5 py-1.5 rounded-lg bg-amber-500 text-zinc-950 text-xs font-semibold inline-flex items-center gap-1.5"
          >
            <ExternalLink className="w-3.5 h-3.5" /> {modId < 0 ? "Browse CurseForge in Sync" : "Browse Nexus Mods in Sync"}
          </button>
        </div>
      )}

      {detail && (
        <>
          {/* Refined Hero Header Card */}
          <div className="rounded-2xl border border-white/10 bg-zinc-900/70 overflow-hidden shadow-lg">
            {detail.pictureUrl && (
              <div className="relative h-52 w-full bg-zinc-950">
                <img
                  src={detail.pictureUrl}
                  alt={detail.name}
                  className="w-full h-full object-cover"
                />
                <div className="absolute inset-0 bg-gradient-to-t from-zinc-900 via-zinc-900/30 to-transparent" />
                <div className="absolute top-3 left-3 flex flex-wrap items-center gap-1.5">
                  {(detail.sources ?? ["nexus"]).includes("nexus") && (
                    <ProviderBadge provider="nexus" />
                  )}
                  {(detail.sources ?? []).includes("curseforge") && (
                    <ProviderBadge provider="curseforge" />
                  )}
                  {(isWithin48Hours(detail.createdAt) ||
                    isWithin48Hours(detail.updatedAt)) && (
                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-amber-500 text-zinc-950 text-[10px] font-bold">
                      <Sparkles className="w-2.5 h-2.5" />
                      {isWithin48Hours(detail.createdAt) ? "NEW" : "UPDATED"}
                    </span>
                  )}
                  {modChangelogs.length > 0 && (
                    <button
                      type="button"
                      onClick={() => setChangelogOpen(true)}
                      className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-zinc-950/90 hover:bg-amber-400 hover:text-zinc-950 border border-amber-400/50 text-amber-200 text-[10px] font-semibold transition-colors"
                      title="View provided update changelogs"
                    >
                      <History className="w-2.5 h-2.5" />
                      Changelog ({modChangelogs.length})
                    </button>
                  )}
                </div>
                {installedMod ? (
                  <span className="absolute top-3 right-3 inline-flex items-center gap-1 px-2.5 py-0.5 rounded-md bg-emerald-500/90 text-zinc-950 text-[11px] font-semibold shadow">
                    <CheckCircle2 className="w-3.5 h-3.5" /> Installed
                  </span>
                ) : (detail.modId === 935 || detail.modId === 4) ? (
                  <span className="absolute top-3 right-3 inline-flex items-center gap-1 px-2.5 py-0.5 rounded-md bg-emerald-500/90 text-zinc-950 text-[11px] font-semibold shadow">
                    <CheckCircle2 className="w-3.5 h-3.5" /> Built into Sync (UE4SS)
                  </span>
                ) : null}
              </div>
            )}

            <div className="p-5 space-y-3.5">
              <div className="flex flex-wrap items-start justify-between gap-4">
                <div className="space-y-1.5 min-w-0 flex-1">
                  <div className="flex items-center gap-2 flex-wrap">
                    <h1 className="text-xl font-bold text-zinc-50 tracking-tight">
                      {detail.name}
                    </h1>
                    <span className="text-[11px] font-mono px-2 py-0.5 rounded bg-white/[.07] border border-white/10 text-zinc-200">
                      v{detail.version}
                    </span>
                    {supportSignals.syncCompatible && (
                      <button
                        type="button"
                        onClick={() => onFilterSupportBadge?.("sync")}
                        title="Click to browse all mods with Dragonwilds: Sync support"
                        className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-amber-400/15 hover:bg-amber-400/25 border border-amber-400/40 hover:border-amber-300/60 text-amber-200 text-[10.5px] font-semibold transition-colors cursor-pointer"
                      >
                        <Sparkles className="w-3 h-3" />
                        Dragonwilds: Sync
                      </button>
                    )}
                    {supportSignals.moddingCommunity && (
                      <button
                        type="button"
                        onClick={() => onFilterSupportBadge?.("community")}
                        title="Click to browse all RSDW Modding Community mods"
                        className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-indigo-500/15 hover:bg-indigo-500/25 border border-indigo-400/40 hover:border-indigo-300/60 text-indigo-200 text-[10.5px] font-semibold transition-colors cursor-pointer"
                      >
                        <Users className="w-3 h-3" />
                        RSDW Community
                      </button>
                    )}
                    {supportSignals.donationLinks.map((link) => (
                      <button
                        key={`${link.provider}:${link.url}`}
                        type="button"
                        onClick={() => void openLink(link.url)}
                        title={`Support ${detail.author} on ${link.label} (${link.url})`}
                        className={`inline-flex items-center gap-1 px-2.5 py-0.5 rounded text-[11px] font-semibold border transition-colors ${
                          link.provider === "kofi"
                            ? "bg-rose-500/20 hover:bg-rose-500/30 border-rose-400/40 text-rose-200"
                            : link.provider === "patreon"
                              ? "bg-orange-500/20 hover:bg-orange-500/30 border-orange-400/40 text-orange-200"
                              : link.provider === "buymeacoffee"
                                ? "bg-amber-500/20 hover:bg-amber-500/30 border-amber-400/40 text-amber-200"
                                : link.provider === "paypal"
                                  ? "bg-sky-500/20 hover:bg-sky-500/30 border-sky-400/40 text-sky-200"
                                  : "bg-emerald-500/20 hover:bg-emerald-500/30 border-emerald-400/40 text-emerald-200"
                        }`}
                      >
                        {link.provider === "kofi" || link.provider === "buymeacoffee" ? (
                          <Coffee className="w-3 h-3" />
                        ) : (
                          <Heart className="w-3 h-3" />
                        )}
                        Support on {link.label}
                        <ExternalLink className="w-2.5 h-2.5 opacity-80" />
                      </button>
                    ))}
                    {modChangelogs.length > 0 && (
                      <button
                        type="button"
                        onClick={() => setChangelogOpen(true)}
                        className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-amber-400/15 hover:bg-amber-400 hover:text-zinc-950 border border-amber-400/35 text-amber-200 text-[11px] font-semibold transition-colors"
                      >
                        <History className="w-3 h-3" />
                        Changelog ({modChangelogs.length})
                      </button>
                    )}
                    <span className="text-[11px] px-2 py-0.5 rounded bg-white/[.05] text-zinc-300">
                      {detail.category}
                    </span>
                  </div>
                  <p className="text-xs leading-relaxed text-zinc-300 max-w-3xl">
                    {stripRichMarkup(detail.summary) || "No summary provided."}
                  </p>
                </div>

                {/* Primary 1-Click Install / Files CTA */}
                <div className="flex items-center gap-2 shrink-0">
                  {primaryDownloadFile && (detail.modId > 0 || Boolean(primaryDownloadFile.description)) ? (
                    <button
                      type="button"
                      disabled={downloading}
                      onClick={() => void onDownloadFile(detail.modId, primaryDownloadFile.fileId)}
                      className="h-9 px-4 rounded-xl bg-amber-400 hover:bg-amber-300 text-zinc-950 text-xs font-semibold inline-flex items-center justify-center gap-1.5 disabled:opacity-45 shadow-sm transition-colors whitespace-nowrap"
                    >
                      <Download className="w-3.5 h-3.5" />
                      {downloading ? "Downloading…" : installedMod ? "Download Update" : "Download Latest"}
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={() => setSection("files")}
                      className="h-9 px-4 rounded-xl bg-amber-400 hover:bg-amber-300 text-zinc-950 text-xs font-semibold inline-flex items-center justify-center gap-1.5 transition-colors whitespace-nowrap"
                    >
                      <FileArchive className="w-3.5 h-3.5" /> View Files ({detail.files.length})
                    </button>
                  )}
                </div>
              </div>

              {/* Author + Stats + Dates */}
              <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-xs text-zinc-400 pt-2 border-t border-white/[.07]">
                <button
                  type="button"
                  onClick={() => {
                    const hasNx =
                      detail.modId > 0 || (detail.sources ?? []).includes("nexus");
                    const hasCf =
                      detail.modId < 0 ||
                      Boolean(detail.curseforgeUrl) ||
                      (detail.sources ?? []).includes("curseforge");
                    const handle = (detail.uploaderName || detail.author || "").trim();
                    setAuthorProfileTarget({
                      author: detail.author,
                      uploaderName: detail.uploaderName || detail.author,
                      avatarUrl: detail.uploaderAvatar,
                      nexusUrl: hasNx
                        ? detail.authorUrl && /nexusmods\.com/i.test(detail.authorUrl)
                          ? detail.authorUrl
                          : detail.uploaderMemberId
                            ? `https://www.nexusmods.com/users/${detail.uploaderMemberId}`
                            : null
                        : null,
                      curseforgeUrl: hasCf
                        ? detail.authorUrl && /curseforge\.com/i.test(detail.authorUrl)
                          ? detail.authorUrl
                          : handle
                            ? `https://www.curseforge.com/members/${encodeURIComponent(handle)}/projects`
                            : null
                        : null,
                      githubUrl:
                        initialCard?.githubUrl ??
                        (initialCard?.githubRepo
                          ? `https://github.com/${initialCard.githubRepo.split("/")[0]}`
                          : null),
                      seedMods: initialCard ? [initialCard] : [],
                    });
                  }}
                  title={`View ${detail.author}'s consolidated author page & storefront profiles`}
                  className="inline-flex items-center gap-1.5 text-zinc-100 hover:text-amber-300 transition-colors"
                >
                  {detail.uploaderAvatar ? (
                    <img
                      src={detail.uploaderAvatar}
                      alt={detail.author}
                      className="w-5 h-5 rounded-full object-cover"
                    />
                  ) : (
                    <User className="w-4 h-4 text-zinc-500" />
                  )}
                  <span className="underline decoration-zinc-700 hover:decoration-amber-400 underline-offset-2 font-medium">
                    {detail.author}
                  </span>
                </button>

                <span className="inline-flex items-center gap-1 text-zinc-200 font-medium">
                  <ThumbsUp className="w-3.5 h-3.5 text-amber-400" />
                  {detail.endorsements.toLocaleString()}
                </span>

                {detail.uniqueDownloads != null && (
                  <span className="inline-flex items-center gap-1 text-emerald-300" title="Unique downloads">
                    <Users className="w-3.5 h-3.5" />
                    {detail.uniqueDownloads.toLocaleString()} unique
                  </span>
                )}

                <span className="inline-flex items-center gap-1 text-zinc-300" title="Total downloads">
                  <Download className="w-3.5 h-3.5 text-sky-400" />
                  {(detail.modId < 0
                    ? detail.curseforgeDownloads ?? detail.downloads
                    : detail.downloads + (detail.curseforgeDownloads ?? 0)
                  ).toLocaleString()}{" "}
                  downloads
                </span>

                {detail.createdAt && (
                  <span className="inline-flex items-center gap-1 text-zinc-400">
                    <Upload className="w-3 h-3 text-zinc-500" />
                    {formatShortDate(detail.createdAt)}
                  </span>
                )}

                {detail.updatedAt && (
                  <span className="inline-flex items-center gap-1 text-zinc-400">
                    <Calendar className="w-3 h-3 text-zinc-500" />
                    Updated {formatShortDate(detail.updatedAt)}
                  </span>
                )}

                {lastDl && (
                  <span className="inline-flex items-center gap-1 text-emerald-300 font-medium">
                    <Clock className="w-3 h-3" />
                    Downloaded {formatShortDate(lastDl)}
                  </span>
                )}
              </div>

              {/* Tags, Smart Tag Recommendations & Quick Report Strip */}
              <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-white/[.07]">
                <div className="flex flex-wrap items-center gap-1.5">
                  <Tag className="w-3.5 h-3.5 text-zinc-500 shrink-0" />
                  {(detail.tags ?? []).map((t) => (
                    <span
                      key={`official-${t}`}
                      className="px-2 py-0.5 rounded-md bg-white/[.05] border border-white/10 text-[11px] text-zinc-300"
                    >
                      {t}
                    </span>
                  ))}
                  {recommendedTags.map((t) => (
                    <button
                      key={`rec-${t}`}
                      type="button"
                      onClick={() => toggleRecommended(t)}
                      title="Your recommended tag (click to remove)"
                      className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-amber-400/15 border border-amber-400/35 text-[11px] font-medium text-amber-200 hover:bg-amber-400/25 transition-colors"
                    >
                      <span>+ {t}</span>
                      <X className="w-2.5 h-2.5" />
                    </button>
                  ))}
                  <button
                    type="button"
                    onClick={() => setTagDrawerOpen((v) => !v)}
                    className={`inline-flex h-6 items-center gap-1 px-2 rounded-md border text-[11px] font-medium transition-colors ${
                      tagDrawerOpen
                        ? "border-amber-400/45 bg-amber-400/20 text-amber-200"
                        : "border-white/10 bg-white/[.03] hover:bg-white/[.08] text-zinc-300"
                    }`}
                  >
                    <Plus className="w-3 h-3" />
                    Recommend Tags
                    {smartTagSuggestions.length > 0 && (
                      <span className="px-1 rounded bg-amber-400/20 text-amber-200 text-[9.5px]">
                        {smartTagSuggestions.length}
                      </span>
                    )}
                  </button>
                </div>

                {/* Quick 1-Click Report Buttons (Copyright, Inappropriate, More) */}
                <div className="flex flex-wrap items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => openReport("copyright")}
                    title="Report stolen assets, re-uploads, or copyright / DMCA infringement"
                    className="inline-flex h-7 items-center gap-1 px-2 rounded-lg border border-rose-500/25 bg-rose-500/[.08] hover:bg-rose-500/20 text-[11px] font-medium text-rose-200 transition-colors whitespace-nowrap"
                  >
                    <Scale className="w-3 h-3" /> Copyright
                  </button>
                  <button
                    type="button"
                    onClick={() => openReport("inappropriate")}
                    title="Report inappropriate, unmarked NSFW, or offensive content"
                    className="inline-flex h-7 items-center gap-1 px-2 rounded-lg border border-rose-500/25 bg-rose-500/[.08] hover:bg-rose-500/20 text-[11px] font-medium text-rose-200 transition-colors whitespace-nowrap"
                  >
                    <ShieldAlert className="w-3 h-3" /> Inappropriate
                  </button>
                  <button
                    type="button"
                    onClick={() => openReport("malware")}
                    title="Report malware, permissions violation, abuse, or spam"
                    className="inline-flex h-7 items-center gap-1 px-2 rounded-lg border border-white/10 bg-white/[.04] hover:bg-rose-500/15 hover:border-rose-400/35 text-[11px] font-medium text-zinc-300 hover:text-rose-200 transition-colors whitespace-nowrap"
                  >
                    <Flag className="w-3 h-3" /> Report…
                  </button>
                </div>
              </div>

              {/* Interactive Tag Recommendations Drawer */}
              {tagDrawerOpen && (
                <div className="rounded-xl border border-amber-400/30 bg-black/35 p-3.5 space-y-3 text-xs">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <div className="font-semibold text-amber-200 flex items-center gap-1.5">
                        <Sparkles className="w-3.5 h-3.5" />
                        Recommend Tags for {detail.name}
                      </div>
                      <p className="text-[11px] text-zinc-400 mt-0.5">
                        Click any suggested or Dragonwilds tag below to recommend it, then vote on Nexus Mods or copy the tag list for the author.
                      </p>
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5">
                      {recommendedTags.length > 0 && (
                        <>
                          <button
                            type="button"
                            onClick={async () => {
                              await navigator.clipboard
                                .writeText(formatTagSuggestionNote(detail.name, recommendedTags))
                                .catch(() => {});
                              setTagsCopied(true);
                              window.setTimeout(() => setTagsCopied(false), 2000);
                            }}
                            className="inline-flex h-7 items-center gap-1 px-2.5 rounded-lg border border-white/10 bg-white/[.05] hover:bg-white/[.11] text-[11px] text-zinc-200"
                          >
                            {tagsCopied ? <Check className="w-3 h-3 text-emerald-300" /> : <Copy className="w-3 h-3" />}
                            {tagsCopied ? "Copied!" : `Copy (${recommendedTags.length})`}
                          </button>
                          {detail.modId > 0 && (
                            <button
                              type="button"
                              onClick={async () => {
                                await navigator.clipboard
                                  .writeText(formatTagSuggestionNote(detail.name, recommendedTags))
                                  .catch(() => {});
                                void openLink(`${detail.pageUrl}?tab=description#mod_tags`);
                              }}
                              className="inline-flex h-7 items-center gap-1 px-2.5 rounded-lg bg-amber-400 hover:bg-amber-300 text-zinc-950 text-[11px] font-semibold"
                            >
                              <ExternalLink className="w-3 h-3" /> Vote Tags on Nexus
                            </button>
                          )}
                        </>
                      )}
                    </div>
                  </div>

                  {smartTagSuggestions.length > 0 && (
                    <div className="space-y-1.5">
                      <div className="text-[10.5px] uppercase tracking-wider text-zinc-400 font-medium">
                        Auto-Suggested from Description &amp; Requirements
                      </div>
                      <div className="flex flex-wrap gap-1.5">
                        {smartTagSuggestions.map((rec) => (
                          <button
                            key={rec.tag}
                            type="button"
                            title={rec.reason}
                            onClick={() => toggleRecommended(rec.tag)}
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-amber-400/35 bg-amber-400/10 hover:bg-amber-400/20 text-[11px] font-medium text-amber-100 transition-colors"
                          >
                            <Plus className="w-3 h-3 text-amber-300" />
                            <span>{rec.tag}</span>
                          </button>
                        ))}
                      </div>
                    </div>
                  )}

                  <div className="space-y-1.5">
                    <div className="text-[10.5px] uppercase tracking-wider text-zinc-400 font-medium">
                      Curated Dragonwilds Tags
                    </div>
                    <div className="flex flex-wrap gap-1">
                      {DRAGONWILDS_CURATED_TAGS.map((tag) => {
                        const alreadyOfficial = (detail.tags ?? []).some(
                          (t) => t.toLowerCase() === tag.toLowerCase()
                        );
                        const active = recommendedTags.some(
                          (t) => t.toLowerCase() === tag.toLowerCase()
                        );
                        return (
                          <button
                            key={tag}
                            type="button"
                            disabled={alreadyOfficial}
                            onClick={() => toggleRecommended(tag)}
                            className={`px-2 py-0.5 rounded-md border text-[10.5px] transition-colors ${
                              alreadyOfficial
                                ? "border-emerald-400/25 bg-emerald-500/10 text-emerald-300/80 cursor-default"
                                : active
                                  ? "border-amber-400/50 bg-amber-400/20 text-amber-100 font-medium"
                                  : "border-white/10 bg-white/[.03] hover:bg-white/[.08] text-zinc-300"
                            }`}
                          >
                            {alreadyOfficial ? "✓ " : active ? "★ " : "+ "}
                            {tag}
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  <form
                    className="flex items-center gap-2"
                    onSubmit={(e) => {
                      e.preventDefault();
                      const clean = customTagInput.trim();
                      if (!clean) return;
                      if (!recommendedTags.some((t) => t.toLowerCase() === clean.toLowerCase())) {
                        setRecommendedTags(
                          saveRecommendedTags(tagStorageKey, [...recommendedTags, clean])
                        );
                      }
                      setCustomTagInput("");
                    }}
                  >
                    <input
                      className="flex-1 h-7 rounded-lg bg-black/50 border border-white/10 px-2.5 text-[11px] text-zinc-100 placeholder:text-zinc-500 focus:outline-none focus:border-amber-400/50"
                      placeholder="Suggest a custom tag…"
                      value={customTagInput}
                      onChange={(e) => setCustomTagInput(e.target.value)}
                    />
                    <button
                      type="submit"
                      disabled={!customTagInput.trim()}
                      className="h-7 px-2.5 rounded-lg border border-white/10 bg-white/[.06] hover:bg-white/[.12] text-[11px] font-medium text-zinc-200 disabled:opacity-40"
                    >
                      Add Tag
                    </button>
                  </form>
                </div>
              )}
            </div>
          </div>

          {/* Permissions, License & Credits Placard */}
          {(() => {
            const permissionsText = extractPermissions(detail.description);
            const creditsText = extractCredits(detail.description);
            const usageText = extractUsageNotes(detail.description);
            const providerKind: "nexus" | "curseforge" =
              detail.modId < 0 ? "curseforge" : "nexus";
            const nexusPermsUrl =
              detail.modId > 0 ? buildNexusPermissionsUrl(detail.modId) : null;
            const cfPermsUrl =
              detail.curseforgeUrl ||
              (detail.modId < 0 ? detail.permissionsUrl || detail.pageUrl : null);
            const sourceLinks: SourcePermissionsLink[] = [];
            if (nexusPermsUrl) {
              sourceLinks.push({
                label: "Permissions on Nexus Mods",
                url: nexusPermsUrl,
                provider: "nexus",
                hint: "Opens this mod's Description & Permissions tab in Sync's browser and jumps to Permissions and credits",
              });
            }
            if (cfPermsUrl) {
              sourceLinks.push({
                label: "View on CurseForge",
                url: cfPermsUrl,
                provider: "curseforge",
                hint: `Opens ${cfPermsUrl} in Sync's browser`,
              });
            }
            const badges = resolveLicenseBadges({
              texts: [
                detail.license,
                permissionsText,
                usageText,
                ...legalDocs.map((d) => `${d.title}\n${d.content.slice(0, 600)}`),
              ],
              provider: providerKind,
              permissionsUrl: nexusPermsUrl || cfPermsUrl || undefined,
            });
            const explainerBadges = badges.filter(
              (b) =>
                b.id !== "nexus-perms" &&
                b.id !== "cf-perms" &&
                b.id !== "gh-license"
            );
            const badgeTone = (tone: LicenseBadge["tone"]) =>
              tone === "emerald"
                ? "border-emerald-400/35 bg-emerald-400/10 text-emerald-200 hover:bg-emerald-400/20"
                : tone === "sky"
                  ? "border-sky-400/35 bg-sky-400/10 text-sky-200 hover:bg-sky-400/20"
                  : tone === "amber"
                    ? "border-amber-300/35 bg-amber-300/10 text-amber-200 hover:bg-amber-300/20"
                    : "border-white/15 bg-white/[.04] text-zinc-200 hover:bg-white/[.09]";
            return (
              <>
                <section className="rounded-xl border border-white/10 bg-zinc-900/50 px-4 py-3 space-y-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="text-xs font-semibold text-zinc-200 flex items-center gap-1.5">
                      <ShieldCheck className="w-4 h-4 text-amber-400" />
                      Permissions, License &amp; Credits
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => setLegalModalOpen(true)}
                        className="inline-flex h-8 items-center justify-center gap-1.5 px-2.5 rounded-lg border border-amber-400/40 bg-amber-500/15 hover:bg-amber-500/25 text-xs font-semibold text-amber-200 whitespace-nowrap transition-colors"
                      >
                        <ScrollText className="w-3.5 h-3.5" />
                        <span>
                          Licenses &amp; Credits
                          {legalDocs.length > 0 ? ` (${legalDocs.length})` : ""}
                        </span>
                      </button>
                      {!nexusPagePerms && detail.modId > 0 && (
                        <button
                          type="button"
                          onClick={() => void openLink(buildNexusPermissionsUrl(detail.modId))}
                          title="Opens Nexus Mods inside Sync's browser to read & cache the full structured Permissions and Credits table automatically"
                          className="inline-flex h-8 items-center justify-center gap-1.5 px-2.5 rounded-lg border border-emerald-400/35 bg-emerald-500/15 hover:bg-emerald-500/25 text-xs font-medium text-emerald-200 whitespace-nowrap transition-colors"
                        >
                          <ShieldCheck className="w-3.5 h-3.5" />
                          <span>Read Live Permissions</span>
                        </button>
                      )}
                      {sourceLinks.map((src) => (
                        <button
                          key={src.url}
                          type="button"
                          title={src.hint}
                          onClick={() => void openLink(src.url)}
                          className="inline-flex h-8 items-center justify-center gap-1.5 px-2.5 rounded-lg border border-white/10 bg-white/[.04] hover:border-amber-400/50 text-xs font-medium text-zinc-200 whitespace-nowrap transition-colors"
                        >
                          <ExternalLink className="w-3.5 h-3.5 text-amber-300" />
                          <span>{src.label}</span>
                        </button>
                      ))}
                    </div>
                  </div>

                  {(explainerBadges.length > 0 || legalDocs.length > 0) && (
                    <div className="flex flex-wrap items-center gap-1.5">
                      {explainerBadges.map((b) => (
                        <button
                          key={b.id}
                          type="button"
                          title={b.title}
                          onClick={() => void openLink(b.url)}
                          className={
                            "inline-flex items-center gap-1 rounded-md border px-2 py-1 text-[11px] font-medium transition-colors " +
                            badgeTone(b.tone)
                          }
                        >
                          <span>{b.label}</span>
                          <ExternalLink className="w-2.5 h-2.5" />
                        </button>
                      ))}
                      {legalDocs.map((doc) => (
                        <button
                          key={doc.relativePath}
                          type="button"
                          onClick={() => setLegalModalOpen(true)}
                          title={`Read ${doc.relativePath}`}
                          className="inline-flex items-center gap-1 rounded-md border border-sky-400/30 bg-sky-500/10 hover:bg-sky-500/20 px-2 py-1 text-[11px] text-sky-200 transition-colors"
                        >
                          <FileText className="w-3 h-3" />
                          <span className="font-mono">{doc.filename}</span>
                        </button>
                      ))}
                    </div>
                  )}

                  {nexusPagePerms && nexusPagePerms.items.length > 0 && (
                    <div className="space-y-1.5 rounded-lg border border-emerald-400/20 bg-emerald-500/[.04] p-2.5">
                      <div className="flex flex-wrap items-center justify-between gap-2 text-[10.5px]">
                        <span className="font-semibold text-emerald-300">
                          Nexus Permissions ({nexusPagePerms.items.length} rules read from mod page)
                        </span>
                        {nexusPagePerms.donationPoints && (
                          <span className="text-amber-200/90">{nexusPagePerms.donationPoints}</span>
                        )}
                      </div>
                      <div className="flex flex-wrap gap-1.5">
                        {nexusPagePerms.items.map((item, idx) => {
                          const cls =
                            item.status === "allowed"
                              ? "border-emerald-400/35 bg-emerald-500/15 text-emerald-200"
                              : item.status === "ask"
                                ? "border-amber-400/35 bg-amber-500/15 text-amber-200"
                                : item.status === "denied"
                                  ? "border-rose-400/35 bg-rose-500/15 text-rose-200"
                                  : "border-white/15 bg-white/[.05] text-zinc-300";
                          const sym =
                            item.status === "allowed"
                              ? "✓"
                              : item.status === "ask"
                                ? "!"
                                : item.status === "denied"
                                  ? "✕"
                                  : "•";
                          return (
                            <button
                              key={`${item.title}-${idx}`}
                              type="button"
                              onClick={() => setLegalModalOpen(true)}
                              title={item.description || item.title}
                              className={`inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-[10.5px] font-medium ${cls}`}
                            >
                              <span>{sym}</span>
                              <span>{item.title.replace(/\s+permission$/i, "")}</span>
                            </button>
                          );
                        })}
                      </div>
                      {nexusPagePerms.fileCredits && (
                        <p className="text-[11px] text-zinc-300 line-clamp-2">
                          <strong className="text-zinc-200">Credits:</strong> {nexusPagePerms.fileCredits}
                        </p>
                      )}
                    </div>
                  )}

                  {nexusPagePerms && nexusPagePerms.stickyPosts && nexusPagePerms.stickyPosts.length > 0 && (
                    <div className="space-y-1 rounded-lg border border-sky-400/25 bg-sky-500/[.06] px-3 py-2 text-[11px]">
                      <div className="font-semibold text-sky-200 flex items-center gap-1.5">
                        <MessageSquare className="w-3 h-3" /> Pinned Author Post
                      </div>
                      {nexusPagePerms.stickyPosts.slice(0, 1).map((sp, i) => (
                        <p key={i} className="text-zinc-300 line-clamp-2">
                          <strong className="text-zinc-100">{sp.author}:</strong> {sp.snippet}
                        </p>
                      ))}
                    </div>
                  )}

                  {(() => {
                    const sectionLinks = buildModPageSectionLinks({
                      nexusModId: detail.modId > 0 ? detail.modId : null,
                      curseforgeUrl: detail.curseforgeUrl,
                      pageUrl: detail.pageUrl,
                      preferForum: Boolean(nexusPagePerms?.hasForumTab || detail.modId === 1092),
                    });
                    if (!sectionLinks.length) return null;
                    return (
                      <div className="flex flex-wrap items-center gap-1.5 pt-1 border-t border-white/[.06]">
                        <span className="text-[10.5px] font-medium text-zinc-500 mr-1">
                          Jump to page tab:
                        </span>
                        {sectionLinks.map((lnk) => {
                          const count =
                            lnk.provider === "nexus" && lnk.kind === "posts"
                              ? nexusPagePerms?.postsCount
                              : lnk.provider === "nexus" && lnk.kind === "bugs"
                                ? nexusPagePerms?.bugsCount
                                : lnk.provider === "nexus" && lnk.kind === "images"
                                  ? nexusPagePerms?.imagesCount
                                  : lnk.provider === "nexus" && lnk.kind === "videos"
                                    ? nexusPagePerms?.videosCount
                                    : null;
                          const IconComp =
                            lnk.kind === "posts"
                              ? MessageSquare
                              : lnk.kind === "bugs"
                                ? Bug
                                : lnk.kind === "images"
                                  ? ImageIcon
                                  : lnk.kind === "videos"
                                    ? Film
                                    : lnk.kind === "changelogs"
                                      ? History
                                      : lnk.kind === "relations"
                                        ? Puzzle
                                        : FileArchive;
                          const tone =
                            lnk.provider === "curseforge"
                              ? "border-orange-400/25 bg-orange-500/[.07] text-orange-200 hover:bg-orange-500/15"
                              : lnk.kind === "bugs"
                                ? "border-rose-400/25 bg-rose-500/[.07] text-rose-200 hover:bg-rose-500/15"
                                : lnk.kind === "posts"
                                  ? "border-sky-400/25 bg-sky-500/[.07] text-sky-200 hover:bg-sky-500/15"
                                  : "border-white/10 bg-white/[.03] text-zinc-300 hover:border-amber-300/35 hover:text-zinc-100";
                          return (
                            <button
                              key={lnk.id}
                              type="button"
                              onClick={() => void openLink(lnk.url)}
                              title={`Open ${lnk.label} directly in Sync's browser`}
                              className={`inline-flex items-center gap-1 rounded-md border px-2 py-1 text-[10.5px] font-medium transition-colors ${tone}`}
                            >
                              <IconComp className="w-3 h-3 shrink-0" />
                              <span>
                                {lnk.label}
                                {count != null ? ` (${count})` : ""}
                              </span>
                            </button>
                          );
                        })}
                      </div>
                    );
                  })()}

                  {(permissionsText || detail.license) && (
                    <p className="text-xs text-zinc-300 rounded-lg border border-white/[0.07] bg-black/25 px-3 py-2 line-clamp-2 whitespace-pre-wrap">
                      {permissionsText || detail.license}
                    </p>
                  )}
                </section>

                <PermissionsCreditsModal
                  open={legalModalOpen}
                  onClose={() => setLegalModalOpen(false)}
                  modName={detail.name}
                  author={detail.author}
                  badges={badges}
                  licenseSummary={detail.license}
                  permissionsText={permissionsText}
                  creditsText={creditsText}
                  usageText={usageText}
                  legalDocs={legalDocs}
                  sourceLinks={sourceLinks}
                  nexusPagePermissions={nexusPagePerms}
                />
              </>
            );
          })()}

          {/* Compact Requirements Section (Green if already downloaded, clickable to open in-app!) */}
          {detail.requirements.length > 0 && (
            <section className="rounded-xl border border-white/10 bg-zinc-900/50 px-4 py-3 space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <div className="text-xs font-semibold text-zinc-200 flex items-center gap-1.5">
                  <Puzzle className="w-4 h-4 text-amber-400" />
                  Requirements ({detail.requirements.length})
                </div>
                <span className="text-[11px] text-zinc-400">
                  {detail.requirements.filter((r) => isRequirementDownloaded(r).met).length}/{detail.requirements.length} ready
                </span>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                {detail.requirements.map((req, idx) => {
                  const reqCheck = isRequirementDownloaded(req);
                  const downloaded = reqCheck.met;
                  const canOpenInApp = req.modId !== null;
                  return (
                    <button
                      key={`${req.name}-${idx}`}
                      type="button"
                      title={reqCheck.note || req.notes || undefined}
                      onClick={() => {
                        if (canOpenInApp && req.modId !== null) {
                          onOpenRequiredMod(req.modId);
                        } else if (req.url) {
                          openLink(req.url);
                        }
                      }}
                      className={`p-3 rounded-xl border text-left transition-colors flex items-start justify-between gap-2.5 ${
                        downloaded
                          ? "border-emerald-500/40 bg-emerald-500/10 hover:bg-emerald-500/15"
                          : "border-amber-500/35 bg-amber-500/10 hover:bg-amber-500/15"
                      }`}
                    >
                      <div className="min-w-0">
                        <div
                          className={`text-sm font-semibold flex items-center gap-1.5 ${
                            downloaded ? "text-emerald-300" : "text-amber-200"
                          }`}
                        >
                          {downloaded && (
                            <CheckCircle2 className="w-4 h-4 shrink-0 text-emerald-400" />
                          )}
                          <span className="truncate">{req.name}</span>
                        </div>
                        {(reqCheck.note || req.notes) && (
                          <div className="text-[11px] text-zinc-400 mt-0.5 line-clamp-2">
                            {reqCheck.note || req.notes}
                          </div>
                        )}
                      </div>
                      <span
                        className={`shrink-0 text-[10px] font-semibold px-2 py-0.5 rounded-full ${
                          downloaded
                            ? "bg-emerald-500/20 text-emerald-300"
                            : "bg-zinc-950/70 text-amber-300"
                        }`}
                      >
                        {downloaded
                          ? req.modId === 4 || req.modId === 935 || req.name.toLowerCase().includes("ue4ss")
                            ? "Built into Sync"
                            : reqCheck.note?.includes("Settings Menu")
                              ? "Via Settings Menu"
                              : "Ready"
                          : canOpenInApp
                          ? "View Page"
                          : "Required"}
                      </span>
                    </button>
                  );
                })}
              </div>
            </section>
          )}

          {/* Description vs Files Switcher */}
          <div className="flex items-center gap-2 border-b border-zinc-800 pb-2">
            <button
              type="button"
              onClick={() => setSection("description")}
              className={`px-3.5 py-1.5 rounded-lg text-xs font-semibold inline-flex items-center gap-1.5 ${
                section === "description"
                  ? "bg-amber-500/15 text-amber-300 border border-amber-500/30"
                  : "text-zinc-400 hover:text-zinc-200"
              }`}
            >
              <BookOpen className="w-3.5 h-3.5" /> Description &amp; Instructions
            </button>
            <button
              type="button"
              onClick={() => setSection("files")}
              className={`px-3.5 py-1.5 rounded-lg text-xs font-semibold inline-flex items-center gap-1.5 ${
                section === "files"
                  ? "bg-amber-500/15 text-amber-300 border border-amber-500/30"
                  : "text-zinc-400 hover:text-zinc-200"
              }`}
            >
              <FileArchive className="w-3.5 h-3.5" /> Files &amp; Contents (
              {detail.files.length})
            </button>
          </div>

          {section === "description" ? (
            <div className="rounded-xl border border-zinc-800 bg-zinc-900/40 p-6 space-y-3">
              {loading && (
                <div className="text-xs text-amber-300/90 inline-flex items-center gap-1.5">
                  <Loader2 className="w-3.5 h-3.5 animate-spin" /> Loading full
                  description, instructions &amp; files...
                </div>
              )}
              <RichDescription
                text={detail.description}
                emptyFallback={
                  <p className="text-sm text-zinc-500">
                    No description provided. Open the mod page on{" "}
                    {detail.modId < 0 ? "CurseForge" : "Nexus Mods"} for full details.
                  </p>
                }
              />
            </div>
          ) : (
            <div className="space-y-3">
              {detail.files.length === 0 ? (
                <div className="rounded-xl border border-zinc-800 bg-zinc-900/40 p-8 text-center text-xs text-zinc-400">
                  Open the provider page in Sync to see available files.
                </div>
              ) : (
                detail.files.map((f) => {
                  const preview = filePreviews[f.fileId];
                  return (
                    <div
                      key={f.fileId}
                      className="rounded-xl border border-zinc-800 bg-zinc-900/60 p-4 space-y-2.5"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-3">
                        <div className="min-w-0">
                          <div className="text-sm font-semibold text-zinc-100">
                            {f.name}{" "}
                            <span className="text-xs font-mono text-zinc-400">
                              v{f.version}
                            </span>
                          </div>
                          <div className="text-[11px] font-mono text-zinc-500 truncate">
                            {f.fileName} • {f.categoryName} •{" "}
                            {formatBytes(f.sizeKb * 1024)}
                          </div>
                          {f.description && detail.modId > 0 && (
                            <div className="mt-1.5">
                              <RichDescription
                                compact
                                text={f.description}
                                className="text-zinc-400"
                              />
                            </div>
                          )}
                        </div>
                        <div className="flex items-center gap-2 shrink-0">
                          {detail.modId > 0 && <button
                            type="button"
                            onClick={() => handlePreviewFile(f)}
                            className="px-3 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-200 text-xs font-medium inline-flex items-center gap-1.5"
                          >
                            <FolderTree className="w-3.5 h-3.5 text-amber-400" />
                            Preview Contents
                          </button>}
                          {(detail.modId > 0 || Boolean(f.description)) && (
                            <button type="button" disabled={downloading} onClick={() => onDownloadFile(detail.modId, f.fileId)}
                              className="rounded-lg bg-amber-400 hover:bg-amber-300 px-3 py-1.5 text-xs font-semibold text-zinc-950 disabled:opacity-50 transition-colors">
                              {downloading ? "Downloading…" : "Download in launcher"}
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() =>
                              detail.modId < 0
                                ? api.browseCurseforge(`${detail.pageUrl.replace(/\/$/, "")}/download/${f.fileId}`)
                                : openLink(`${detail.pageUrl}?tab=files&file_id=${f.fileId}`)
                            }
                            className={
                              (detail.modId > 0 || Boolean(f.description))
                                ? "px-3 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 border border-white/10 text-zinc-200 text-xs font-medium inline-flex items-center gap-1.5 transition-colors"
                                : "px-3.5 py-1.5 rounded-lg bg-amber-500 hover:bg-amber-400 text-zinc-950 text-xs font-semibold inline-flex items-center gap-1.5 transition-colors"
                            }
                          >
                            <ExternalLink className="w-3.5 h-3.5" /> {detail.modId < 0 ? "Download page" : "Provider page"}
                          </button>
                        </div>
                      </div>

                      {preview === "loading" && (
                        <div className="text-xs text-zinc-400">
                          Loading archive file tree...
                        </div>
                      )}
                      {preview && preview !== "loading" && (
                        <div className="rounded-lg border border-zinc-800 bg-black/50 p-3 space-y-1.5">
                          <div className="flex items-center gap-2 text-xs">
                            <span className="text-zinc-400">Detected Route:</span>
                            <span className="px-2 py-0.5 rounded bg-amber-500/15 text-amber-300 font-semibold">
                              {preview.detectedRoute}
                            </span>
                            {preview.hasFomod && (
                              <span className="px-2 py-0.5 rounded bg-sky-500/15 text-sky-300 font-semibold">
                                FOMOD Installer
                              </span>
                            )}
                          </div>
                          {preview.note ? (
                            <div className="text-xs text-zinc-400">
                              {preview.note}
                            </div>
                          ) : (
                            <div className="max-h-44 overflow-y-auto font-mono text-[11px] text-zinc-300 space-y-0.5">
                              {preview.entries.map((entry, idx) => (
                                <div key={idx} className="truncate">
                                  {entry}
                                </div>
                              ))}
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  );
                })
              )}
            </div>
          )}
        </>
      )}
      {reportModalOpen && detail && (
        <ReportModModal
          initialCategory={reportCategory}
          mod={{
            modName: detail.name,
            author: detail.author,
            version: detail.version,
            nexusModId: detail.modId > 0 ? detail.modId : null,
            nexusUrl: detail.modId > 0 ? detail.pageUrl : null,
            curseforgeModId:
              detail.curseforgeModId ?? (detail.modId < 0 ? -detail.modId : null),
            curseforgeUrl: detail.curseforgeUrl ?? (detail.modId < 0 ? detail.pageUrl : null),
            pageUrl: detail.pageUrl,
          }}
          onClose={() => setReportModalOpen(false)}
        />
      )}
      {authorProfileTarget && (
        <AuthorProfileModal
          target={authorProfileTarget}
          onClose={() => setAuthorProfileTarget(null)}
          onOpenMod={(picked) => {
            onOpenRequiredMod(picked.modId);
          }}
        />
      )}
      {changelogOpen && detail && (
        <ModChangelogModal
          target={{
            name: detail.name,
            version: detail.version,
            nexusModId: detail.modId > 0 ? detail.modId : null,
            curseforgeModId:
              detail.curseforgeModId ?? (detail.modId < 0 ? -detail.modId : null),
            pageUrl: detail.pageUrl,
            initialChangelogs: modChangelogs,
          }}
          onClose={() => setChangelogOpen(false)}
        />
      )}
    </div>
  );
}
