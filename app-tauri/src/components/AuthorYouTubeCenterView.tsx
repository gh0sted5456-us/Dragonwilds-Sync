import { useCallback, useEffect, useMemo, useState } from "react";
import { convertFileSrc } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import { revealItemInDir } from "@tauri-apps/plugin-opener";
import {
  AlertCircle,
  ArrowRight,
  Check,
  CheckCircle2,
  Copy,
  ExternalLink,
  Eye,
  EyeOff,
  Film,
  FolderOpen,
  Globe,
  Image as ImageIcon,
  KeyRound,
  Link2,
  Loader2,
  Lock,
  LogIn,
  LogOut,
  Play,
  Plus,
  RefreshCw,
  Search,
  ShieldCheck,
  Sparkles,
  Tag,
  Unlink,
  Upload,
  UploadCloud,
  Video,
  X,
  Youtube,
} from "lucide-react";
import { api, formatBytes } from "../lib/tauri";
import { openLink } from "../lib/providerLinks";
import { updatePollChannel } from "../lib/unifiedPoller";
import { useItemMenu } from "./ItemMenu";
import {
  formatVideoSnippet,
  loadPageExtras,
  parseVideoUrl,
  savePageExtras,
} from "../lib/authorExtras";
import type { UnifiedModEntry, WorkspaceTab } from "./AuthorPublishView";
import type {
  AuthorYouTubeChannel,
  YouTubeMyVideoItem,
  YouTubeOAuthStatus,
  YouTubeUploadProgressEvent,
  YouTubeUploadResult,
} from "../types";

interface AuthorYouTubeCenterViewProps {
  mods: UnifiedModEntry[];
  onOpenMod: (modKey: string, tab?: WorkspaceTab) => void;
}

const VIDEO_STYLES = [
  { id: "showcase", label: "Mod Showcase", suffix: "Mod Showcase" },
  { id: "update", label: "Update Spotlight", suffix: "Update Showcase" },
  { id: "guide", label: "Install & Guide", suffix: "Install & Feature Guide" },
  { id: "tour", label: "Build Tour", suffix: "Build Tour" },
] as const;

type VideoStyle = (typeof VIDEO_STYLES)[number]["id"];
type SuiteTab = "upload" | "library" | "connect";

export function AuthorYouTubeCenterView({
  mods,
  onOpenMod,
}: AuthorYouTubeCenterViewProps) {
  const itemMenu = useItemMenu();
  const [suiteTab, setSuiteTab] = useState<SuiteTab>("upload");
  const [channel, setChannel] = useState<AuthorYouTubeChannel | null>(null);
  const [oauth, setOauth] = useState<YouTubeOAuthStatus | null>(null);
  const [oauthVideos, setOauthVideos] = useState<YouTubeMyVideoItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [oauthBusy, setOauthBusy] = useState(false);
  const [channelInput, setChannelInput] = useState("");
  const [clientIdInput, setClientIdInput] = useState("");
  const [clientSecretInput, setClientSecretInput] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Upload Suite state
  const [selectedModKey, setSelectedModKey] = useState<string>("");
  const [videoStyle, setVideoStyle] = useState<VideoStyle>("showcase");
  const [localVideoPath, setLocalVideoPath] = useState<string>("");
  const [thumbnailPath, setThumbnailPath] = useState<string>("");
  const [privacyStatus, setPrivacyStatus] = useState<"unlisted" | "private" | "public">("unlisted");
  const [madeForKids, setMadeForKids] = useState(false);
  const [ytTitle, setYtTitle] = useState("");
  const [ytDesc, setYtDesc] = useState("");
  const [ytTags, setYtTags] = useState("");
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  // Direct API Upload Progress & Result
  const [uploading, setUploading] = useState(false);
  const [uploadProgress, setUploadProgress] = useState<YouTubeUploadProgressEvent | null>(null);
  const [lastUpload, setLastUpload] = useState<YouTubeUploadResult | null>(null);

  // Library & Unlisted Linker
  const [videoSearch, setVideoSearch] = useState("");
  const [unlistedUrl, setUnlistedUrl] = useState("");
  const [unlistedTitle, setUnlistedTitle] = useState("");
  const [linkRev, setLinkRev] = useState(0);

  const selectedMod = useMemo(
    () => mods.find((m) => m.key === selectedModKey) ?? mods[0] ?? null,
    [mods, selectedModKey]
  );

  useEffect(() => {
    if (!selectedModKey && mods.length > 0) {
      setSelectedModKey(mods[0].key);
    }
  }, [mods, selectedModKey]);

  const loadAll = useCallback(async () => {
    const [savedCh, oa] = await Promise.all([
      api.authorGetYouTubeChannel().catch(() => null),
      api.authorYouTubeOAuthStatus().catch(() => null),
    ]);
    setChannel(savedCh);
    setOauth(oa);
    if (oa?.connected) {
      const vids = await api.authorYouTubeListMyVideos(24).catch(() => []);
      setOauthVideos(vids);
    } else {
      setOauthVideos([]);
    }
  }, []);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  // Listen for live chunked upload progress from Rust
  useEffect(() => {
    let unlisten: (() => void) | undefined;
    let disposed = false;
    listen<YouTubeUploadProgressEvent>("youtube-upload-progress", (ev) => {
      if (!disposed) setUploadProgress(ev.payload);
    })
      .then((fn) => {
        if (disposed) fn();
        else unlisten = fn;
      })
      .catch(() => {});
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, []);

  // Auto-generate friendly YouTube Title, Description & Tags whenever selected mod or style changes
  useEffect(() => {
    if (!selectedMod) return;
    const extras = loadPageExtras(selectedMod.key);
    const styleObj = VIDEO_STYLES.find((s) => s.id === videoStyle) ?? VIDEO_STYLES[0];
    const title = `${selectedMod.name} — RuneScape: Dragonwilds ${styleObj.suffix}`.slice(0, 100);

    const nexusUrl =
      selectedMod.nexusMod?.pageUrl ||
      (selectedMod.nexusModId
        ? `https://www.nexusmods.com/${selectedMod.nexusDomain}/mods/${selectedMod.nexusModId}`
        : null);
    const cfUrl = selectedMod.curseforgeSlug
      ? `https://www.curseforge.com/runescape-dragonwilds/mods/${selectedMod.curseforgeSlug}`
      : null;

    const descLines = [
      `Explore ${selectedMod.name} for RuneScape: Dragonwilds!`,
      ``,
      ...(nexusUrl ? [`Download on Nexus Mods: ${nexusUrl}`] : []),
      ...(cfUrl ? [`Download on CurseForge: ${cfUrl}`] : []),
      `Install & keep mods synced with Dragonwilds: Sync.`,
      ``,
      ...(extras.categoryName ? [`Category: ${extras.categoryName}`] : []),
      `#RuneScapeDragonwilds #DragonwildsMods #RuneScape`,
    ];

    const baseTags = [
      "RuneScape Dragonwilds",
      "Dragonwilds Mods",
      "RuneScape Dragonwilds Mods",
      selectedMod.name,
      ...(extras.categoryName ? [extras.categoryName] : []),
      ...extras.tags,
    ];
    const dedupTags = Array.from(new Set(baseTags.map((t) => t.trim()).filter(Boolean)))
      .join(", ")
      .slice(0, 500);

    setYtTitle(title);
    setYtDesc(descLines.join("\n"));
    setYtTags(dedupTags);
  }, [selectedMod, videoStyle, linkRev]);

  const flashCopy = (k: string) => {
    setCopiedKey(k);
    window.setTimeout(() => setCopiedKey((prev) => (prev === k ? null : prev)), 1800);
  };

  const handleConnectChannel = async (input: string) => {
    setLoading(true);
    setError(null);
    setNotice(null);
    try {
      const ch = await api.authorLinkYouTubeChannel(input);
      setChannel(ch);
      setChannelInput("");
      updatePollChannel("youtube", {
        status: "ok",
        lastCheckedAt: Date.now(),
        summary: `${ch.handle || ch.title} · ${ch.videos.length} uploads`,
      });
      setNotice(
        `Connected "${ch.title}" (${ch.videos.length} recent upload${ch.videos.length === 1 ? "" : "s"} synced).`
      );
    } catch (e) {
      setError(String(e));
    } finally {
      setLoading(false);
    }
  };

  const handleDisconnectChannel = async () => {
    try {
      await api.authorUnlinkYouTubeChannel();
      setChannel(null);
      setNotice("Disconnected public YouTube channel feed.");
    } catch (e) {
      setError(String(e));
    }
  };

  const handleSaveOAuthClient = async () => {
    setOauthBusy(true);
    setError(null);
    setNotice(null);
    try {
      const st = await api.authorYouTubeSaveOAuthClient(
        clientIdInput.trim(),
        clientSecretInput.trim() || null
      );
      setOauth(st);
      setClientIdInput("");
      setClientSecretInput("");
      setNotice(
        st.clientConfigured
          ? "Saved Google OAuth Desktop Client ID in your OS Keyring. Click Sign in with Google to authorize direct uploads."
          : "Removed Google OAuth credentials."
      );
    } catch (e) {
      setError(String(e));
    } finally {
      setOauthBusy(false);
    }
  };

  const handleOAuthSignIn = async () => {
    setOauthBusy(true);
    setError(null);
    setNotice("Waiting for Google sign-in in your browser…");
    try {
      const st = await api.authorYouTubeOAuthConnect();
      setOauth(st);
      const vids = await api.authorYouTubeListMyVideos(24).catch(() => []);
      setOauthVideos(vids);
      setNotice(
        `Signed in to YouTube as "${st.channelTitle || "Your Channel"}"! Direct in-app uploads & unlisted video sync are now enabled.`
      );
    } catch (e) {
      setError(String(e));
      setNotice(null);
    } finally {
      setOauthBusy(false);
    }
  };

  const handleOAuthDisconnect = async () => {
    setOauthBusy(true);
    try {
      const st = await api.authorYouTubeOAuthDisconnect();
      setOauth(st);
      setOauthVideos([]);
      setNotice("Signed out of Google OAuth.");
    } catch (e) {
      setError(String(e));
    } finally {
      setOauthBusy(false);
    }
  };

  const handleDirectUpload = async () => {
    if (!localVideoPath) {
      setError("Select a local video file first.");
      return;
    }
    if (!oauth?.connected) {
      setSuiteTab("connect");
      setError("Sign in with Google OAuth first to upload directly in-app (or use Studio Web upload).");
      return;
    }
    setUploading(true);
    setError(null);
    setNotice(null);
    setLastUpload(null);
    setUploadProgress({
      stage: "init",
      detail: "Starting resumable YouTube upload…",
      bytesUploaded: 0,
      totalBytes: 1,
      percent: 0,
    });
    try {
      const tagsList = ytTags
        .split(",")
        .map((t) => t.trim())
        .filter(Boolean);
      const res = await api.authorYouTubeUploadVideo({
        videoPath: localVideoPath,
        title: ytTitle.trim(),
        description: ytDesc,
        tags: tagsList,
        privacyStatus,
        categoryId: "20",
        madeForKids,
        thumbnailPath: thumbnailPath || null,
      });
      setLastUpload(res);
      setNotice(
        `Uploaded "${ytTitle.trim()}" to YouTube (${res.privacyStatus})!${
          res.thumbnailWarning ? ` Note: ${res.thumbnailWarning}` : ""
        }`
      );
      // Auto-refresh authenticated video list
      const vids = await api.authorYouTubeListMyVideos(24).catch(() => []);
      setOauthVideos(vids);
    } catch (e) {
      setError(String(e));
    } finally {
      setUploading(false);
    }
  };

  const handleLaunchStudioUpload = async () => {
    const combined = `TITLE:\n${ytTitle}\n\nDESCRIPTION:\n${ytDesc}\n\nTAGS:\n${ytTags}`;
    try {
      await navigator.clipboard.writeText(combined);
      flashCopy("pack");
    } catch {}
    if (localVideoPath) {
      await revealItemInDir(localVideoPath).catch(() => {});
    }
    await openLink(channel?.studioUploadUrl || "https://studio.youtube.com/");
    setNotice(
      localVideoPath
        ? "Opened YouTube Studio Upload, revealed your video file for drag-and-drop, and copied Title, Description & Tags."
        : "Opened YouTube Studio Upload and copied Title, Description & Tags to clipboard."
    );
  };

  const linkVideoToMod = (
    mod: UnifiedModEntry,
    vid: {
      id?: string;
      videoId: string;
      title: string;
      url: string;
      thumbnailUrl?: string;
      provider?: "youtube" | "streamable" | "vimeo" | "other";
    }
  ) => {
    const extras = loadPageExtras(mod.key);
    if (extras.videos.some((v) => v.url === vid.url || (vid.videoId && v.videoId === vid.videoId))) {
      setNotice(`"${vid.title}" is already linked to ${mod.name}.`);
      return;
    }
    const next = {
      ...extras,
      videos: [
        {
          id: vid.id || `yt-${vid.videoId || Date.now()}-${Date.now()}`,
          title: vid.title,
          url: vid.url,
          provider: vid.provider ?? "youtube",
          videoId: vid.videoId,
          thumbnailUrl: vid.thumbnailUrl,
        },
        ...extras.videos,
      ],
    };
    savePageExtras(mod.key, next);
    setLinkRev((r) => r + 1);
    setNotice(`Linked "${vid.title}" to "${mod.name}". Open Mod Management to insert it in 1 click!`);
  };

  const handleAddUnlistedToMod = () => {
    if (!selectedMod) return;
    const parsed = parseVideoUrl(unlistedUrl, unlistedTitle || `${selectedMod.name} Showcase`);
    if (!parsed) {
      setError("Enter a valid YouTube, Streamable, or Vimeo URL (or 11-char YouTube ID).");
      return;
    }
    setError(null);
    linkVideoToMod(selectedMod, parsed);
    setUnlistedUrl("");
    setUnlistedTitle("");
  };

  // Merge OAuth videos (includes unlisted/private!) + public RSS channel videos
  const combinedVideos = useMemo<YouTubeMyVideoItem[]>(() => {
    const byId = new Map<string, YouTubeMyVideoItem>();
    for (const v of oauthVideos) {
      byId.set(v.videoId, v);
    }
    for (const v of channel?.videos ?? []) {
      if (!byId.has(v.videoId)) {
        byId.set(v.videoId, {
          videoId: v.videoId,
          title: v.title,
          url: v.url,
          thumbnailUrl: v.thumbnailUrl,
          publishedAt: v.publishedAt,
          privacyStatus: "public",
        });
      }
    }
    return Array.from(byId.values());
  }, [oauthVideos, channel]);

  const filteredVideos = useMemo(() => {
    const q = videoSearch.trim().toLowerCase();
    if (!q) return combinedVideos;
    return combinedVideos.filter(
      (v) =>
        v.title.toLowerCase().includes(q) ||
        v.privacyStatus.toLowerCase().includes(q)
    );
  }, [combinedVideos, videoSearch]);

  const linkedVideoIdsForSelected = useMemo(() => {
    if (!selectedMod) return new Set<string>();
    const extras = loadPageExtras(selectedMod.key);
    return new Set(extras.videos.map((v) => v.videoId).filter(Boolean));
  }, [selectedMod, linkRev]);

  return (
    <div className="space-y-5 pb-8 text-xs text-zinc-200">
      {/* Header + Unified Suite Navigation */}
      <section className="rounded-2xl border border-red-400/20 bg-gradient-to-r from-red-500/[.09] via-zinc-900/90 to-zinc-900/90 p-5 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="flex items-start gap-3.5">
            <div className="w-11 h-11 rounded-xl bg-red-500/15 border border-red-400/35 flex items-center justify-center text-red-400 shrink-0">
              <Youtube size={22} />
            </div>
            <div>
              <h1 className="text-lg font-bold text-zinc-50 flex items-center gap-2 flex-wrap">
                YouTube Upload Suite
                {oauth?.connected && (
                  <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-medium bg-emerald-500/15 border border-emerald-400/35 text-emerald-200">
                    <ShieldCheck size={12} /> Direct Upload · {oauth.channelTitle || "Connected"}
                  </span>
                )}
                {channel && (
                  <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-medium bg-red-500/15 border border-red-400/30 text-red-200">
                    <Youtube size={11} /> {channel.handle || channel.title}
                  </span>
                )}
              </h1>
              <p className="text-xs text-zinc-400 mt-0.5 max-w-2xl">
                Upload mod showcase videos &amp; custom thumbnails straight to YouTube with resumable progress, sync unlisted &amp; public uploads, and attach them to Nexus &amp; CurseForge mod pages.
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() =>
                void openLink(channel?.studioVideosUrl || "https://studio.youtube.com/")
              }
              className="inline-flex items-center gap-1.5 rounded-lg px-3 py-2 text-xs font-medium border border-white/10 bg-white/[.05] hover:bg-white/[.12] text-zinc-100"
            >
              <ExternalLink size={13} /> Studio Web
            </button>
            <button
              type="button"
              disabled={loading}
              onClick={async () => {
                setLoading(true);
                try {
                  if (channel) {
                    const ch = await api.authorLinkYouTubeChannel(
                      channel.handle || channel.channelId
                    );
                    setChannel(ch);
                  }
                  if (oauth?.connected) {
                    const vids = await api.authorYouTubeListMyVideos(24);
                    setOauthVideos(vids);
                  }
                  setNotice("Synced YouTube uploads.");
                } catch (e) {
                  setError(String(e));
                } finally {
                  setLoading(false);
                }
              }}
              className="inline-flex items-center gap-1.5 rounded-lg px-3 py-2 text-xs font-medium border border-white/10 bg-white/[.05] hover:bg-white/[.12] text-zinc-200 disabled:opacity-40"
            >
              <RefreshCw size={13} className={loading ? "animate-spin" : ""} /> Sync Uploads
            </button>
          </div>
        </div>

        {/* Clean Icon-Led Suite Tabs */}
        <div className="flex flex-wrap items-center gap-1.5 pt-1 border-t border-white/[.08]">
          {(
            [
              { id: "upload", label: "Upload Video", icon: UploadCloud },
              { id: "library", label: `My Videos & Embeds (${combinedVideos.length})`, icon: Film },
              { id: "connect", label: oauth?.connected ? "Google API Connected" : "Connect YouTube & API", icon: KeyRound },
            ] as const
          ).map(({ id, label, icon: Icon }) => (
            <button
              key={id}
              type="button"
              onClick={() => setSuiteTab(id)}
              className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium border transition-colors ${
                suiteTab === id
                  ? "border-amber-400/40 bg-amber-400/15 text-amber-200"
                  : "border-transparent text-zinc-400 hover:text-zinc-100 hover:bg-white/[.05]"
              }`}
            >
              <Icon size={13} />
              {label}
            </button>
          ))}
        </div>
      </section>

      {notice && (
        <div className="rounded-xl border border-emerald-400/30 bg-emerald-500/10 px-3.5 py-2.5 text-xs text-emerald-200 flex items-center gap-2">
          <CheckCircle2 size={14} className="shrink-0" />
          <span className="flex-1">{notice}</span>
          <button type="button" onClick={() => setNotice(null)} className="text-emerald-300/70 hover:text-emerald-100">
            <X size={13} />
          </button>
        </div>
      )}
      {error && (
        <div className="rounded-xl border border-rose-400/30 bg-rose-500/10 px-3.5 py-2.5 text-xs text-rose-200 flex items-center gap-2">
          <AlertCircle size={14} className="shrink-0" />
          <span className="flex-1">{error}</span>
          <button type="button" onClick={() => setError(null)} className="text-rose-300/70 hover:text-rose-100">
            <X size={13} />
          </button>
        </div>
      )}

      {/* ==================== TAB 1: DIRECT UPLOAD SUITE ==================== */}
      {suiteTab === "upload" && (
        <section className="rounded-2xl border border-white/10 bg-zinc-900/75 p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-sm font-semibold text-zinc-100 flex items-center gap-2">
                <UploadCloud size={15} className="text-red-400" />
                Upload Mod Showcase Video
              </h2>
              <p className="text-[11px] text-zinc-400 mt-0.5">
                Pick a mod, video file &amp; thumbnail — upload straight via YouTube Data API v3 or launch Studio Web with metadata copied.
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={uploading}
                onClick={() => void handleLaunchStudioUpload()}
                className="inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-medium border border-white/15 bg-white/[.05] hover:bg-white/[.12] text-zinc-100 disabled:opacity-45"
              >
                {copiedKey === "pack" ? <Check size={14} className="text-emerald-300" /> : <ExternalLink size={13} />}
                {copiedKey === "pack" ? "Copied & Opened Studio!" : "Studio Web Upload"}
              </button>
              <button
                type="button"
                disabled={uploading || !localVideoPath || !ytTitle.trim()}
                onClick={() => void handleDirectUpload()}
                title={
                  oauth?.connected
                    ? "Upload directly to YouTube using resumable upload"
                    : "Connect Google OAuth in the Connect tab to enable direct in-app uploads"
                }
                className="inline-flex items-center gap-1.5 rounded-xl px-4 py-2 text-xs font-semibold bg-red-500 hover:bg-red-400 text-white shadow-sm disabled:opacity-40 transition-colors"
              >
                {uploading ? <Loader2 size={14} className="animate-spin" /> : <Upload size={14} />}
                {uploading
                  ? `Uploading (${uploadProgress?.percent ?? 0}%)…`
                  : oauth?.connected
                    ? "Upload Directly to YouTube"
                    : "Direct Upload (Sign in)"}
              </button>
            </div>
          </div>

          {/* Live Chunked Upload Progress Bar */}
          {uploading && uploadProgress && (
            <div className="rounded-xl border border-red-400/30 bg-red-500/[.07] p-3.5 space-y-2">
              <div className="flex items-center justify-between text-xs">
                <span className="font-medium text-red-100 flex items-center gap-2">
                  <Loader2 size={13} className="animate-spin text-red-400" />
                  {uploadProgress.detail}
                </span>
                <span className="font-mono text-red-200 font-semibold">
                  {uploadProgress.percent}%
                </span>
              </div>
              <div className="h-2 rounded-full bg-black/50 overflow-hidden">
                <div
                  className="h-full bg-gradient-to-r from-red-500 to-amber-400 transition-all duration-200"
                  style={{ width: `${Math.max(2, uploadProgress.percent)}%` }}
                />
              </div>
              {uploadProgress.totalBytes > 1 && (
                <div className="text-[10.5px] text-zinc-400">
                  {formatBytes(uploadProgress.bytesUploaded)} / {formatBytes(uploadProgress.totalBytes)}
                </div>
              )}
            </div>
          )}

          {/* Post-Upload Instant Link Banner */}
          {lastUpload && (
            <div className="rounded-xl border border-emerald-400/35 bg-emerald-500/10 p-3.5 flex flex-wrap items-center justify-between gap-3">
              <div className="space-y-0.5 min-w-0">
                <div className="font-semibold text-emerald-100 flex items-center gap-1.5">
                  <CheckCircle2 size={14} className="text-emerald-300" />
                  Uploaded! Video ID: <code className="font-mono text-emerald-200">{lastUpload.videoId}</code>
                  <span className="px-1.5 py-0.5 rounded bg-black/35 text-[10px] uppercase">
                    {lastUpload.privacyStatus}
                  </span>
                </div>
                <div className="text-[11px] text-emerald-200/80 truncate">{lastUpload.url}</div>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {selectedMod && (
                  <button
                    type="button"
                    onClick={() => {
                      linkVideoToMod(selectedMod, {
                        videoId: lastUpload.videoId,
                        title: ytTitle.trim() || `${selectedMod.name} Showcase`,
                        url: lastUpload.url,
                        thumbnailUrl: `https://i.ytimg.com/vi/${lastUpload.videoId}/hqdefault.jpg`,
                      });
                    }}
                    className="inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold bg-amber-400 hover:bg-amber-300 text-zinc-950"
                  >
                    <Plus size={13} /> Attach to {selectedMod.name}
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => void openLink(lastUpload.studioEditUrl)}
                  className="inline-flex items-center gap-1 rounded-lg px-3 py-1.5 text-xs border border-white/15 bg-white/[.06] hover:bg-white/[.12] text-zinc-100"
                >
                  <ExternalLink size={12} /> Open in Studio
                </button>
              </div>
            </div>
          )}

          <div className="grid lg:grid-cols-[310px_minmax(0,1fr)] gap-4">
            {/* Left Column: Mod, Style, Video, Thumbnail, Privacy */}
            <div className="space-y-3 rounded-xl border border-white/[.08] bg-black/25 p-3.5">
              <label className="block space-y-1 text-zinc-400">
                <span className="inline-flex items-center gap-1.5">
                  <Sparkles size={11} className="text-amber-300" /> Target Mod
                </span>
                <select
                  className="w-full rounded-lg bg-black/50 border border-white/10 px-2.5 py-2 text-xs text-zinc-100"
                  value={selectedMod?.key ?? ""}
                  onChange={(e) => setSelectedModKey(e.target.value)}
                >
                  {mods.length === 0 ? (
                    <option value="">No mods loaded yet</option>
                  ) : (
                    mods.map((m) => (
                      <option key={m.key} value={m.key}>
                        {m.name}
                      </option>
                    ))
                  )}
                </select>
              </label>

              <div className="space-y-1.5">
                <span className="text-zinc-400 block">Video Style</span>
                <div className="grid grid-cols-2 gap-1.5">
                  {VIDEO_STYLES.map((st) => (
                    <button
                      key={st.id}
                      type="button"
                      onClick={() => setVideoStyle(st.id)}
                      className={`rounded-lg px-2.5 py-1.5 text-[11px] font-medium border transition-colors ${
                        videoStyle === st.id
                          ? "border-amber-400/45 bg-amber-400/15 text-amber-200"
                          : "border-white/10 bg-white/[.03] text-zinc-400 hover:text-zinc-100"
                      }`}
                    >
                      {st.label}
                    </button>
                  ))}
                </div>
              </div>

              {/* Video File Picker */}
              <div className="space-y-1.5 pt-2 border-t border-white/[.07]">
                <span className="text-zinc-400 flex items-center gap-1.5">
                  <Film size={11} /> Video File (.mp4, .mkv, .webm, .mov)
                </span>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    disabled={uploading}
                    onClick={async () => {
                      const picked = await openDialog({
                        multiple: false,
                        title: "Select video file to upload",
                        filters: [{ name: "Videos", extensions: ["mp4", "mkv", "webm", "mov", "avi"] }],
                      });
                      if (typeof picked === "string") setLocalVideoPath(picked);
                    }}
                    className="flex-1 inline-flex items-center justify-center gap-1.5 rounded-lg px-2.5 py-1.5 text-[11px] border border-white/10 bg-white/[.05] hover:bg-white/[.1] text-zinc-200"
                  >
                    <Film size={12} /> {localVideoPath ? "Change Video…" : "Select Video…"}
                  </button>
                  {localVideoPath && (
                    <button
                      type="button"
                      onClick={() => void revealItemInDir(localVideoPath)}
                      title="Reveal in Explorer"
                      className="rounded-lg p-1.5 border border-white/10 bg-white/[.05] hover:bg-white/[.12] text-amber-200"
                    >
                      <FolderOpen size={13} />
                    </button>
                  )}
                </div>
                {localVideoPath && (
                  <div className="text-[10.5px] font-mono text-zinc-300 truncate" title={localVideoPath}>
                    {localVideoPath.split(/[\\/]/).pop()}
                  </div>
                )}
              </div>

              {/* Custom Thumbnail Picker */}
              <div className="space-y-1.5 pt-2 border-t border-white/[.07]">
                <span className="text-zinc-400 flex items-center gap-1.5">
                  <ImageIcon size={11} /> Custom Thumbnail (optional, max 2 MB)
                </span>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    disabled={uploading}
                    onClick={async () => {
                      const picked = await openDialog({
                        multiple: false,
                        title: "Select custom YouTube thumbnail",
                        filters: [{ name: "Images", extensions: ["jpg", "jpeg", "png", "webp"] }],
                      });
                      if (typeof picked === "string") setThumbnailPath(picked);
                    }}
                    className="flex-1 inline-flex items-center justify-center gap-1.5 rounded-lg px-2.5 py-1.5 text-[11px] border border-white/10 bg-white/[.05] hover:bg-white/[.1] text-zinc-200"
                  >
                    <ImageIcon size={12} /> {thumbnailPath ? "Change Thumbnail…" : "Pick Thumbnail…"}
                  </button>
                  {thumbnailPath && (
                    <button
                      type="button"
                      onClick={() => setThumbnailPath("")}
                      title="Clear thumbnail"
                      className="rounded-lg p-1.5 border border-white/10 bg-white/[.05] hover:bg-rose-500/20 text-zinc-400 hover:text-rose-200"
                    >
                      <X size={13} />
                    </button>
                  )}
                </div>
                {thumbnailPath && (
                  <img
                    src={convertFileSrc(thumbnailPath)}
                    alt="Thumbnail preview"
                    className="w-full h-24 object-cover rounded-lg border border-white/10 bg-black"
                  />
                )}
              </div>

              {/* Privacy & Audience */}
              <div className="space-y-2 pt-2 border-t border-white/[.07]">
                <span className="text-zinc-400 block">Visibility</span>
                <div className="grid grid-cols-3 gap-1">
                  {(
                    [
                      { id: "unlisted", label: "Unlisted", icon: EyeOff },
                      { id: "private", label: "Private", icon: Lock },
                      { id: "public", label: "Public", icon: Globe },
                    ] as const
                  ).map(({ id, label, icon: Icon }) => (
                    <button
                      key={id}
                      type="button"
                      onClick={() => setPrivacyStatus(id)}
                      className={`inline-flex items-center justify-center gap-1 rounded-lg px-2 py-1.5 text-[10.5px] font-medium border ${
                        privacyStatus === id
                          ? "border-amber-400/45 bg-amber-400/15 text-amber-200"
                          : "border-white/10 bg-white/[.03] text-zinc-400 hover:text-zinc-100"
                      }`}
                    >
                      <Icon size={11} /> {label}
                    </button>
                  ))}
                </div>
                <label className="flex items-center gap-2 text-[11px] text-zinc-400 cursor-pointer pt-1">
                  <input
                    type="checkbox"
                    className="accent-amber-400"
                    checked={madeForKids}
                    onChange={(e) => setMadeForKids(e.target.checked)}
                  />
                  Made for kids (COPPA)
                </label>
              </div>

              {selectedMod && (
                <button
                  type="button"
                  onClick={() => onOpenMod(selectedMod.key, "page")}
                  className="w-full inline-flex items-center justify-center gap-1.5 rounded-lg px-3 py-1.5 text-[11px] font-medium border border-amber-400/25 bg-amber-400/10 hover:bg-amber-400/20 text-amber-200"
                >
                  Open {selectedMod.name} Page <ArrowRight size={11} />
                </button>
              )}
            </div>

            {/* Right Column: Title, Description, Tags */}
            <div className="space-y-3">
              <div className="space-y-1">
                <div className="flex items-center justify-between text-[11px]">
                  <span className="text-zinc-400">
                    YouTube Title <span className="text-zinc-500">({ytTitle.length}/100)</span>
                  </span>
                  <button
                    type="button"
                    onClick={async () => {
                      await navigator.clipboard.writeText(ytTitle);
                      flashCopy("title");
                    }}
                    className="inline-flex items-center gap-1 text-zinc-400 hover:text-amber-200"
                  >
                    {copiedKey === "title" ? <Check size={11} className="text-emerald-300" /> : <Copy size={11} />}
                    Copy Title
                  </button>
                </div>
                <input
                  maxLength={100}
                  className="w-full rounded-lg bg-black/40 border border-white/10 px-3 py-2 text-xs text-zinc-100 focus:outline-none focus:border-amber-400/50"
                  value={ytTitle}
                  onChange={(e) => setYtTitle(e.target.value)}
                />
              </div>

              <div className="space-y-1">
                <div className="flex items-center justify-between text-[11px]">
                  <span className="text-zinc-400">YouTube Description</span>
                  <button
                    type="button"
                    onClick={async () => {
                      await navigator.clipboard.writeText(ytDesc);
                      flashCopy("desc");
                    }}
                    className="inline-flex items-center gap-1 text-zinc-400 hover:text-amber-200"
                  >
                    {copiedKey === "desc" ? <Check size={11} className="text-emerald-300" /> : <Copy size={11} />}
                    Copy Description
                  </button>
                </div>
                <textarea
                  rows={8}
                  className="w-full rounded-lg bg-black/40 border border-white/10 px-3 py-2 text-xs text-zinc-100 leading-relaxed focus:outline-none focus:border-amber-400/50 resize-y"
                  value={ytDesc}
                  onChange={(e) => setYtDesc(e.target.value)}
                />
              </div>

              <div className="space-y-1">
                <div className="flex items-center justify-between text-[11px]">
                  <span className="text-zinc-400 inline-flex items-center gap-1">
                    <Tag size={11} /> Tags <span className="text-zinc-500">({ytTags.length}/500)</span>
                  </span>
                  <button
                    type="button"
                    onClick={async () => {
                      await navigator.clipboard.writeText(ytTags);
                      flashCopy("tags");
                    }}
                    className="inline-flex items-center gap-1 text-zinc-400 hover:text-amber-200"
                  >
                    {copiedKey === "tags" ? <Check size={11} className="text-emerald-300" /> : <Copy size={11} />}
                    Copy Tags
                  </button>
                </div>
                <input
                  maxLength={500}
                  className="w-full rounded-lg bg-black/40 border border-white/10 px-3 py-2 text-xs text-zinc-100 focus:outline-none focus:border-amber-400/50"
                  value={ytTags}
                  onChange={(e) => setYtTags(e.target.value)}
                />
              </div>
            </div>
          </div>
        </section>
      )}

      {/* ==================== TAB 2: MY VIDEOS & EMBEDS ==================== */}
      {suiteTab === "library" && (
        <section className="rounded-2xl border border-white/10 bg-zinc-900/75 p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-sm font-semibold text-zinc-100 flex items-center gap-2">
                <Video size={15} className="text-red-400" />
                Channel Uploads ({filteredVideos.length})
              </h2>
              <p className="text-[11px] text-zinc-400 mt-0.5">
                {oauth?.connected
                  ? "Showing public, unlisted & private uploads from your signed-in channel."
                  : "Showing public channel feed uploads. Sign in with Google OAuth to include unlisted & private videos."}
              </p>
            </div>
            <div className="flex items-center gap-2">
              {selectedMod && (
                <select
                  aria-label="Target mod for video linking"
                  className="rounded-lg bg-black/45 border border-white/10 px-2.5 py-1.5 text-xs text-zinc-200 max-w-[200px]"
                  value={selectedMod.key}
                  onChange={(e) => setSelectedModKey(e.target.value)}
                >
                  {mods.map((m) => (
                    <option key={m.key} value={m.key}>
                      Target: {m.name}
                    </option>
                  ))}
                </select>
              )}
              <div className="relative">
                <Search size={12} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-zinc-500" />
                <input
                  className="rounded-lg bg-black/40 border border-white/10 pl-7 pr-3 py-1.5 text-xs text-zinc-100 placeholder:text-zinc-500 w-48"
                  placeholder="Filter uploads…"
                  value={videoSearch}
                  onChange={(e) => setVideoSearch(e.target.value)}
                />
              </div>
            </div>
          </div>

          {/* Quick Unlisted / External Video Linker */}
          <form
            className="rounded-xl border border-white/[.08] bg-black/25 p-3 flex flex-wrap items-end gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              handleAddUnlistedToMod();
            }}
          >
            <label className="flex-1 min-w-[220px] space-y-1 text-zinc-400">
              <span className="text-[11px]">Link any YouTube / Streamable / Vimeo URL to {selectedMod?.name ?? "Mod"}</span>
              <input
                className="w-full rounded-lg bg-black/45 border border-white/10 px-3 py-1.5 text-xs text-zinc-100 placeholder:text-zinc-500"
                placeholder="https://youtu.be/... or https://www.youtube.com/watch?v=..."
                value={unlistedUrl}
                onChange={(e) => setUnlistedUrl(e.target.value)}
              />
            </label>
            <label className="w-48 space-y-1 text-zinc-400">
              <span className="text-[11px]">Caption (optional)</span>
              <input
                className="w-full rounded-lg bg-black/45 border border-white/10 px-3 py-1.5 text-xs text-zinc-100 placeholder:text-zinc-500"
                placeholder="Showcase Trailer"
                value={unlistedTitle}
                onChange={(e) => setUnlistedTitle(e.target.value)}
              />
            </label>
            <button
              type="submit"
              disabled={!unlistedUrl.trim() || !selectedMod}
              className="inline-flex items-center gap-1 rounded-lg px-3.5 py-1.5 text-xs font-semibold bg-amber-400 hover:bg-amber-300 text-zinc-950 disabled:opacity-40"
            >
              <Plus size={12} /> Link to Mod
            </button>
          </form>

          {filteredVideos.length === 0 ? (
            <div className="rounded-xl border border-dashed border-white/10 p-8 text-center text-xs text-zinc-500 space-y-2">
              <p>No channel videos loaded yet. Connect your YouTube channel or Google OAuth in the Connect tab.</p>
              <button
                type="button"
                onClick={() => setSuiteTab("connect")}
                className="inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold bg-amber-400/15 text-amber-200 border border-amber-400/30 hover:bg-amber-400/25"
              >
                <KeyRound size={12} /> Connect YouTube
              </button>
            </div>
          ) : (
            <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-3">
              {filteredVideos.map((vid) => {
                const isLinked = linkedVideoIdsForSelected.has(vid.videoId);
                const asLink = {
                  id: vid.videoId,
                  title: vid.title,
                  url: vid.url,
                  provider: "youtube" as const,
                  videoId: vid.videoId,
                  thumbnailUrl: vid.thumbnailUrl,
                };
                return (
                  <div
                    key={vid.videoId}
                    {...itemMenu(vid.title, [
                      { label: "Watch on YouTube", icon: ExternalLink, run: () => openLink(vid.url) },
                      selectedMod && !isLinked && {
                        label: `Link to ${selectedMod.name}`,
                        icon: Plus,
                        run: () => linkVideoToMod(selectedMod, vid),
                      },
                      {
                        label: "Copy Nexus BBCode [youtube]",
                        icon: Copy,
                        run: () => navigator.clipboard.writeText(formatVideoSnippet(asLink, "bbcode")),
                      },
                      {
                        label: "Copy CurseForge HTML",
                        icon: Copy,
                        run: () => navigator.clipboard.writeText(formatVideoSnippet(asLink, "html")),
                      },
                      {
                        label: "Copy YouTube URL",
                        icon: Copy,
                        run: () => navigator.clipboard.writeText(vid.url),
                      },
                    ])}
                    className="rounded-xl overflow-hidden border border-white/10 hover:border-red-400/40 bg-black/35 flex flex-col transition-colors"
                  >
                    <button
                      type="button"
                      onClick={() => void openLink(vid.url)}
                      className="relative group block w-full h-36 bg-black overflow-hidden"
                    >
                      <img
                        src={vid.thumbnailUrl}
                        alt={vid.title}
                        className="w-full h-36 object-cover group-hover:scale-105 transition-transform"
                      />
                      <span className="absolute inset-0 flex items-center justify-center bg-black/30 group-hover:bg-black/15 transition-colors">
                        <span className="w-10 h-10 rounded-full bg-red-600/90 text-white flex items-center justify-center shadow-lg">
                          <Play size={16} fill="currentColor" />
                        </span>
                      </span>
                      <span className="absolute top-2 right-2 px-1.5 py-0.5 rounded bg-black/75 text-[10px] capitalize text-zinc-200 border border-white/10 inline-flex items-center gap-1">
                        {vid.privacyStatus === "unlisted" ? (
                          <EyeOff size={10} />
                        ) : vid.privacyStatus === "private" ? (
                          <Lock size={10} />
                        ) : (
                          <Eye size={10} />
                        )}
                        {vid.privacyStatus}
                      </span>
                      {isLinked && (
                        <span className="absolute top-2 left-2 px-2 py-0.5 rounded-md bg-emerald-500/90 text-[10px] font-semibold text-zinc-950">
                          Linked
                        </span>
                      )}
                    </button>
                    <div className="p-3 space-y-2 bg-zinc-950/90 flex-1 flex flex-col justify-between">
                      <div>
                        <div className="text-xs font-medium text-zinc-100 line-clamp-2" title={vid.title}>
                          {vid.title}
                        </div>
                        {vid.publishedAt && (
                          <div className="text-[10px] text-zinc-500 mt-0.5">
                            {vid.publishedAt.slice(0, 10)}
                          </div>
                        )}
                      </div>
                      <div className="flex items-center gap-1.5">
                        {selectedMod && (
                          <button
                            type="button"
                            onClick={() => {
                              if (isLinked) {
                                onOpenMod(selectedMod.key, "gallery");
                              } else {
                                linkVideoToMod(selectedMod, vid);
                              }
                            }}
                            className={`flex-1 inline-flex items-center justify-center gap-1 rounded-lg py-1.5 text-[11px] font-semibold transition-colors ${
                              isLinked
                                ? "bg-emerald-500/15 hover:bg-emerald-500/25 text-emerald-200 border border-emerald-400/30"
                                : "bg-amber-400/15 hover:bg-amber-400 hover:text-zinc-950 text-amber-200 border border-amber-400/30"
                            }`}
                          >
                            {isLinked ? (
                              <>
                                Open in Mod <ArrowRight size={11} />
                              </>
                            ) : (
                              <>
                                <Plus size={11} /> Link to Mod
                              </>
                            )}
                          </button>
                        )}
                        <button
                          type="button"
                          title="Copy Nexus BBCode [youtube]"
                          onClick={async () => {
                            await navigator.clipboard.writeText(formatVideoSnippet(asLink, "bbcode"));
                            flashCopy(`bb-${vid.videoId}`);
                          }}
                          className="inline-flex items-center gap-1 rounded-lg px-2 py-1.5 text-[10.5px] border border-white/10 bg-white/[.05] hover:bg-white/[.12] text-zinc-300"
                        >
                          {copiedKey === `bb-${vid.videoId}` ? (
                            <Check size={11} className="text-emerald-300" />
                          ) : (
                            <Copy size={11} />
                          )}
                          BBCode
                        </button>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </section>
      )}

      {/* ==================== TAB 3: CONNECT GOOGLE OAUTH & CHANNEL ==================== */}
      {suiteTab === "connect" && (
        <div className="grid lg:grid-cols-2 gap-4">
          {/* Card A: Direct Upload API (Google OAuth 2.0 PKCE) */}
          <section className="rounded-2xl border border-white/10 bg-zinc-900/75 p-5 space-y-4">
            <div className="flex items-start justify-between gap-2">
              <div>
                <h2 className="text-sm font-semibold text-zinc-100 flex items-center gap-2">
                  <KeyRound size={15} className="text-amber-300" />
                  Direct In-App Upload (Google OAuth 2.0)
                </h2>
                <p className="text-[11px] text-zinc-400 mt-0.5">
                  Upload videos &amp; thumbnails directly inside Sync and list unlisted/private uploads using your own Google Cloud Desktop OAuth Client ID (stored in Windows Credential Manager).
                </p>
              </div>
              {oauth?.connected && (
                <span className="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-emerald-500/15 text-emerald-200 border border-emerald-400/30 shrink-0">
                  Signed In
                </span>
              )}
            </div>

            {oauth?.connected ? (
              <div className="rounded-xl border border-emerald-400/25 bg-emerald-500/[.07] p-3.5 flex items-center justify-between gap-3">
                <div>
                  <div className="font-semibold text-emerald-100">
                    {oauth.channelTitle || "Authorized YouTube Channel"}
                  </div>
                  <div className="text-[10.5px] text-emerald-200/80">
                    Client: {oauth.clientIdHint}
                  </div>
                </div>
                <button
                  type="button"
                  disabled={oauthBusy}
                  onClick={() => void handleOAuthDisconnect()}
                  className="inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs border border-rose-400/30 bg-rose-500/10 hover:bg-rose-500/20 text-rose-200"
                >
                  <LogOut size={12} /> Sign Out
                </button>
              </div>
            ) : oauth?.clientConfigured ? (
              <div className="rounded-xl border border-amber-400/25 bg-amber-400/[.07] p-3.5 flex flex-wrap items-center justify-between gap-3">
                <div>
                  <div className="font-medium text-amber-100">Client ID saved ({oauth.clientIdHint})</div>
                  <div className="text-[10.5px] text-zinc-400">
                    Sign in with Google to authorize resumable uploads.
                  </div>
                </div>
                <button
                  type="button"
                  disabled={oauthBusy}
                  onClick={() => void handleOAuthSignIn()}
                  className="inline-flex items-center gap-1.5 rounded-lg px-3.5 py-2 text-xs font-semibold bg-amber-400 hover:bg-amber-300 text-zinc-950 disabled:opacity-45"
                >
                  {oauthBusy ? <Loader2 size={13} className="animate-spin" /> : <LogIn size={13} />}
                  Sign in with Google
                </button>
              </div>
            ) : null}

            <form
              className="space-y-2.5"
              onSubmit={(e) => {
                e.preventDefault();
                void handleSaveOAuthClient();
              }}
            >
              <label className="block space-y-1 text-zinc-400">
                <span>Google Desktop OAuth Client ID</span>
                <input
                  className="w-full rounded-lg bg-black/45 border border-white/10 px-3 py-2 text-xs text-zinc-100 font-mono placeholder:text-zinc-500"
                  placeholder="1234567890-xxxx.apps.googleusercontent.com"
                  value={clientIdInput}
                  onChange={(e) => setClientIdInput(e.target.value)}
                />
              </label>
              <label className="block space-y-1 text-zinc-400">
                <span>Client Secret (recommended for Google Desktop OAuth)</span>
                <input
                  type="password"
                  className="w-full rounded-lg bg-black/45 border border-white/10 px-3 py-2 text-xs text-zinc-100 font-mono placeholder:text-zinc-500"
                  placeholder="GOCSPX-…"
                  value={clientSecretInput}
                  onChange={(e) => setClientSecretInput(e.target.value)}
                />
              </label>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="submit"
                  disabled={oauthBusy || !clientIdInput.trim()}
                  className="inline-flex items-center gap-1.5 rounded-lg px-3.5 py-2 text-xs font-semibold bg-white/10 hover:bg-white/15 text-zinc-100 border border-white/10 disabled:opacity-40"
                >
                  <ShieldCheck size={13} /> Save OAuth Client
                </button>
                <button
                  type="button"
                  onClick={() =>
                    void openLink("https://console.cloud.google.com/apis/credentials")
                  }
                  className="inline-flex items-center gap-1 text-[11px] text-amber-300 hover:underline"
                >
                  Open Google Cloud Console <ExternalLink size={11} />
                </button>
              </div>
            </form>

            <details className="rounded-xl border border-white/[.08] bg-black/25 p-3 text-[11px] text-zinc-400 space-y-1.5">
              <summary className="cursor-pointer font-medium text-zinc-200">
                Quick 4-step Google Cloud setup (free personal quota)
              </summary>
              <ol className="list-decimal list-inside space-y-1 pt-1 leading-relaxed">
                <li>Create a project in Google Cloud Console and enable <strong>YouTube Data API v3</strong>.</li>
                <li>Configure the OAuth Consent Screen (External → Testing) and add your Google account as a Test User.</li>
                <li>Under Credentials, click <strong>Create Credentials → OAuth client ID → Desktop app</strong>.</li>
                <li>Copy the Client ID &amp; Client Secret above, save, and click <strong>Sign in with Google</strong>.</li>
              </ol>
            </details>
          </section>

          {/* Card B: Public Channel Feed (Zero-Config RSS) */}
          <section className="rounded-2xl border border-white/10 bg-zinc-900/75 p-5 space-y-4">
            <div className="flex items-start justify-between gap-2">
              <div>
                <h2 className="text-sm font-semibold text-zinc-100 flex items-center gap-2">
                  <Youtube size={15} className="text-red-400" />
                  Public Channel Feed (Zero-Config)
                </h2>
                <p className="text-[11px] text-zinc-400 mt-0.5">
                  Paste your YouTube @handle or channel URL to sync public uploads automatically in the Unified Poller and open Studio straight to your channel.
                </p>
              </div>
              {channel && (
                <button
                  type="button"
                  onClick={() => void handleDisconnectChannel()}
                  title="Disconnect channel feed"
                  className="inline-flex items-center gap-1 rounded-lg px-2.5 py-1 text-[11px] border border-white/10 bg-white/[.04] hover:bg-rose-500/20 text-zinc-400 hover:text-rose-200"
                >
                  <Unlink size={12} /> Unlink
                </button>
              )}
            </div>

            {channel && (
              <div className="rounded-xl border border-white/10 bg-black/30 p-3.5 space-y-1.5">
                <div className="font-semibold text-zinc-100">{channel.title}</div>
                <div className="text-[11px] text-zinc-400">
                  {channel.handle || channel.channelId} · {channel.videos.length} public uploads synced
                </div>
                <div className="flex items-center gap-2 pt-1">
                  <button
                    type="button"
                    onClick={() => void openLink(channel.channelUrl)}
                    className="inline-flex items-center gap-1 text-[11px] text-amber-300 hover:underline"
                  >
                    Channel Page <ExternalLink size={11} />
                  </button>
                  <button
                    type="button"
                    onClick={() => void openLink(channel.studioUploadUrl)}
                    className="inline-flex items-center gap-1 text-[11px] text-red-300 hover:underline"
                  >
                    Studio Upload <ExternalLink size={11} />
                  </button>
                </div>
              </div>
            )}

            <form
              className="space-y-2.5"
              onSubmit={(e) => {
                e.preventDefault();
                if (channelInput.trim() && !loading) {
                  void handleConnectChannel(channelInput.trim());
                }
              }}
            >
              <label className="block space-y-1 text-zinc-400">
                <span>YouTube @handle, Channel URL, or Studio URL</span>
                <input
                  className="w-full rounded-lg bg-black/45 border border-white/10 px-3 py-2 text-xs text-zinc-100 placeholder:text-zinc-500"
                  placeholder="@Jonesing4Space or https://www.youtube.com/@…"
                  value={channelInput}
                  onChange={(e) => setChannelInput(e.target.value)}
                />
              </label>
              <button
                type="submit"
                disabled={!channelInput.trim() || loading}
                className="inline-flex items-center gap-1.5 rounded-lg px-3.5 py-2 text-xs font-semibold bg-amber-400 hover:bg-amber-300 text-zinc-950 disabled:opacity-40"
              >
                {loading ? <Loader2 size={13} className="animate-spin" /> : <Link2 size={13} />}
                {channel ? "Update Channel Feed" : "Connect Channel Feed"}
              </button>
            </form>
          </section>
        </div>
      )}
    </div>
  );
}
