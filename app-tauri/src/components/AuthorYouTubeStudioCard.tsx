import { useState } from "react";
import {
  Check,
  Copy,
  ExternalLink,
  Link2,
  Loader2,
  Play,
  Plus,
  RefreshCw,
  Unlink,
  Upload,
  Youtube,
} from "lucide-react";
import { openLink } from "../lib/providerLinks";
import { useItemMenu } from "./ItemMenu";
import type { AuthorYouTubeChannel, AuthorYouTubeVideo } from "../types";

interface AuthorYouTubeStudioCardProps {
  channel: AuthorYouTubeChannel | null;
  loading: boolean;
  modName: string;
  modVersion?: string;
  modSummary?: string;
  nexusPageUrl?: string | null;
  cfPageUrl?: string | null;
  tags?: string[];
  linkedVideoIds: Set<string>;
  onLinkChannel: (input: string) => Promise<void>;
  onRefreshChannel: () => Promise<void>;
  onUnlinkChannel: () => Promise<void>;
  onLinkVideoToMod: (vid: AuthorYouTubeVideo) => void;
  onInsertVideo: (vid: AuthorYouTubeVideo, target: "nexus" | "curseforge") => void;
}

export function buildYouTubeUploadPack(opts: {
  modName: string;
  modVersion?: string;
  modSummary?: string;
  nexusPageUrl?: string | null;
  cfPageUrl?: string | null;
  tags?: string[];
}): string {
  const title = `${opts.modName}${opts.modVersion ? ` v${opts.modVersion}` : ""} — RuneScape: Dragonwilds Mod Showcase`;
  const lines = [
    `TITLE:`,
    title,
    ``,
    `DESCRIPTION:`,
    opts.modSummary?.trim() ||
      `Showcase and walkthrough for ${opts.modName} in RuneScape: Dragonwilds.`,
    ``,
    ...(opts.nexusPageUrl ? [`Download on Nexus Mods: ${opts.nexusPageUrl}`] : []),
    ...(opts.cfPageUrl ? [`Download on CurseForge: ${opts.cfPageUrl}`] : []),
    `Install & manage easily with Dragonwilds: Sync.`,
    ``,
    `#RuneScapeDragonwilds #DragonwildsMods #RuneScape`,
  ];
  if (opts.tags && opts.tags.length > 0) {
    lines.push(``, `TAGS:`, `RuneScape Dragonwilds, Dragonwilds Mods, ${opts.tags.join(", ")}`);
  }
  return lines.join("\n");
}

export function AuthorYouTubeStudioCard({
  channel,
  loading,
  modName,
  modVersion,
  modSummary,
  nexusPageUrl,
  cfPageUrl,
  tags,
  linkedVideoIds,
  onLinkChannel,
  onRefreshChannel,
  onUnlinkChannel,
  onLinkVideoToMod,
  onInsertVideo,
}: AuthorYouTubeStudioCardProps) {
  const itemMenu = useItemMenu();
  const [channelInput, setChannelInput] = useState("");
  const [copiedPack, setCopiedPack] = useState(false);

  const handleUploadWithPack = async () => {
    const pack = buildYouTubeUploadPack({
      modName,
      modVersion,
      modSummary,
      nexusPageUrl,
      cfPageUrl,
      tags,
    });
    try {
      await navigator.clipboard.writeText(pack);
      setCopiedPack(true);
      setTimeout(() => setCopiedPack(false), 2600);
    } catch {}
    void openLink(channel?.studioUploadUrl || "https://studio.youtube.com/");
  };

  return (
    <section className="rounded-xl border border-white/10 bg-zinc-900/70 p-4 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <div className="w-7 h-7 rounded-lg bg-red-500/15 border border-red-400/30 flex items-center justify-center text-red-400 shrink-0">
            <Youtube size={15} />
          </div>
          <div className="min-w-0">
            <h3 className="text-xs font-semibold text-zinc-100 flex items-center gap-2">
              YouTube Channel &amp; Studio
              {channel && (
                <span className="px-2 py-0.5 rounded-full text-[10px] font-medium bg-red-500/15 text-red-200 border border-red-400/30">
                  {channel.handle || channel.title}
                </span>
              )}
            </h3>
            <p className="text-[11px] text-zinc-400">
              {channel
                ? `Connected · ${channel.videos.length} recent upload${channel.videos.length === 1 ? "" : "s"} synced from your channel.`
                : "Link your YouTube @handle or Studio URL to upload showcases and pull your videos straight into any mod page."}
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={() => void handleUploadWithPack()}
            className="inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold bg-red-500/20 hover:bg-red-500/30 border border-red-400/40 text-red-200 transition-colors"
            title="Copies a ready-to-paste YouTube title, description & links for this mod and opens YouTube Studio Upload"
          >
            {copiedPack ? <Check size={12} className="text-emerald-300" /> : <Upload size={12} />}
            {copiedPack ? "Copied Pack & Opened Studio" : "Upload in YouTube Studio"}
          </button>

          {channel && (
            <>
              <button
                type="button"
                onClick={() => void openLink(channel.studioVideosUrl)}
                className="inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-xs border border-white/10 bg-white/[.04] hover:bg-white/[.1] text-zinc-200"
              >
                <ExternalLink size={11} /> Studio
              </button>
              <button
                type="button"
                disabled={loading}
                onClick={() => void onRefreshChannel()}
                title="Refresh latest uploads from your YouTube channel"
                className="inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-xs border border-white/10 bg-white/[.04] hover:bg-white/[.1] text-zinc-200 disabled:opacity-40"
              >
                <RefreshCw size={11} className={loading ? "animate-spin" : ""} />
                Refresh
              </button>
              <button
                type="button"
                onClick={() => void onUnlinkChannel()}
                title="Disconnect YouTube channel"
                className="rounded-lg p-1.5 border border-white/10 bg-white/[.04] hover:bg-rose-500/20 text-zinc-400 hover:text-rose-300"
              >
                <Unlink size={12} />
              </button>
            </>
          )}
        </div>
      </div>

      {!channel ? (
        <form
          className="flex flex-wrap items-center gap-2"
          onSubmit={async (e) => {
            e.preventDefault();
            if (!channelInput.trim() || loading) return;
            await onLinkChannel(channelInput.trim());
            setChannelInput("");
          }}
        >
          <input
            className="flex-1 min-w-[220px] rounded-lg bg-black/40 border border-white/10 px-3 py-1.5 text-xs text-zinc-100 placeholder:text-zinc-500 focus:outline-none focus:border-red-400/50"
            placeholder="@YourHandle, youtube.com/@YourHandle, or studio.youtube.com/channel/UC…"
            value={channelInput}
            onChange={(e) => setChannelInput(e.target.value)}
          />
          <button
            type="submit"
            disabled={!channelInput.trim() || loading}
            className="inline-flex items-center gap-1.5 rounded-lg px-3.5 py-1.5 text-xs font-semibold bg-amber-400 hover:bg-amber-300 text-zinc-950 disabled:opacity-40"
          >
            {loading ? <Loader2 size={12} className="animate-spin" /> : <Link2 size={12} />}
            Link Channel
          </button>
        </form>
      ) : channel.videos.length === 0 ? (
        <p className="text-xs text-zinc-500 py-2">
          No public uploads found in your channel feed yet. After uploading in YouTube Studio, click <strong>Refresh</strong> (or paste an Unlisted video URL below).
        </p>
      ) : (
        <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-2.5 max-h-72 overflow-y-auto pr-0.5">
          {channel.videos.map((vid) => {
            const isLinked = linkedVideoIds.has(vid.videoId);
            return (
              <div
                key={vid.videoId}
                {...itemMenu(vid.title, [
                  { label: "Watch on YouTube", icon: ExternalLink, run: () => openLink(vid.url) },
                  !isLinked && {
                    label: "Link to this mod",
                    icon: Plus,
                    run: () => onLinkVideoToMod(vid),
                  },
                  {
                    label: "Insert into Nexus BBCode",
                    icon: Youtube,
                    run: () => onInsertVideo(vid, "nexus"),
                  },
                  {
                    label: "Insert into CurseForge HTML",
                    icon: Youtube,
                    run: () => onInsertVideo(vid, "curseforge"),
                  },
                  {
                    label: "Copy YouTube URL",
                    icon: Copy,
                    run: () => navigator.clipboard.writeText(vid.url),
                  },
                ])}
                className="rounded-lg overflow-hidden border border-white/10 hover:border-red-400/40 bg-black/40 flex flex-col transition-colors"
              >
                <button
                  type="button"
                  onClick={() => void openLink(vid.url)}
                  className="relative group block w-full h-24 bg-black overflow-hidden"
                >
                  <img
                    src={vid.thumbnailUrl}
                    alt={vid.title}
                    className="w-full h-24 object-cover group-hover:scale-105 transition-transform"
                  />
                  <span className="absolute inset-0 flex items-center justify-center bg-black/30 group-hover:bg-black/15 transition-colors">
                    <span className="w-8 h-8 rounded-full bg-red-600/90 text-white flex items-center justify-center shadow">
                      <Play size={13} fill="currentColor" />
                    </span>
                  </span>
                  {isLinked && (
                    <span className="absolute top-1.5 left-1.5 px-1.5 py-0.5 rounded bg-emerald-500/85 text-[9.5px] font-semibold text-zinc-950">
                      Linked
                    </span>
                  )}
                </button>
                <div className="p-2 space-y-1.5 bg-zinc-950/90 flex-1 flex flex-col justify-between">
                  <div className="text-[11px] font-medium text-zinc-100 line-clamp-1" title={vid.title}>
                    {vid.title}
                  </div>
                  <div className="flex items-center gap-1">
                    {!isLinked && (
                      <button
                        type="button"
                        onClick={() => onLinkVideoToMod(vid)}
                        className="rounded px-2 py-1 text-[10px] font-medium bg-white/[.06] hover:bg-white/[.14] text-zinc-200"
                      >
                        + Link
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => onInsertVideo(vid, "nexus")}
                      className="flex-1 rounded py-1 text-[10px] font-semibold bg-amber-400/15 hover:bg-amber-400 hover:text-zinc-950 text-amber-200"
                    >
                      + Nexus
                    </button>
                    <button
                      type="button"
                      onClick={() => onInsertVideo(vid, "curseforge")}
                      className="flex-1 rounded py-1 text-[10px] font-semibold bg-orange-400/15 hover:bg-orange-400 hover:text-zinc-950 text-orange-200"
                    >
                      + CF
                    </button>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}
