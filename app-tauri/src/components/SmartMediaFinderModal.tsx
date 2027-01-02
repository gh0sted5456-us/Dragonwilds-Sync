import { useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { openUrl } from "@tauri-apps/plugin-opener";
import {
  AlignCenter,
  AlignLeft,
  AlignRight,
  ExternalLink,
  Globe,
  Image as ImageIcon,
  Link2,
  Loader2,
  Search,
  Sparkles,
  X,
} from "lucide-react";
import type { AuthorNexusGalleryImage } from "../types";

export interface ExternalImageResult {
  title: string;
  url: string;
  thumbnailUrl: string;
  width: number;
  height: number;
  mime: string;
  source: string;
  pageUrl: string;
}

export type MediaAlignment = "left" | "center" | "right";

interface SmartMediaFinderPanelProps {
  galleryImages?: AuthorNexusGalleryImage[];
  onInsertImage: (opts: {
    url: string;
    caption?: string;
    linkUrl?: string;
    align: MediaAlignment;
  }) => void;
  onClose: () => void;
}

const QUICK_SEARCH_CHIPS = [
  "RuneScape Dragonwilds",
  "Skillcape",
  "Dragon armour",
  "Saradomin",
  "Rune icon",
  "Medieval castle",
];

export function SmartMediaFinderPanel({
  galleryImages = [],
  onInsertImage,
  onClose,
}: SmartMediaFinderPanelProps) {
  const [tab, setTab] = useState<"web" | "gallery" | "url">(
    galleryImages.length > 0 ? "gallery" : "web"
  );
  const [align, setAlign] = useState<MediaAlignment>("center");

  // Web & Wiki Smart Image Finder
  const [query, setQuery] = useState("");
  const [source, setSource] = useState<"all" | "dragonwilds_wiki" | "rs_wiki" | "wikimedia">("all");
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState("");
  const [results, setResults] = useState<ExternalImageResult[]>([]);
  const [hasSearched, setHasSearched] = useState(false);

  // Gallery filter
  const [galleryFilter, setGalleryFilter] = useState("");

  // Direct external URL
  const [directUrl, setDirectUrl] = useState("");
  const [directCaption, setDirectCaption] = useState("");
  const [directLinkUrl, setDirectLinkUrl] = useState("");
  const [previewFailed, setPreviewFailed] = useState(false);

  const filteredGallery = galleryImages.filter((img) => {
    const q = galleryFilter.trim().toLowerCase();
    if (!q) return true;
    return (
      (img.title || "").toLowerCase().includes(q) ||
      (img.url || "").toLowerCase().includes(q)
    );
  });

  async function runSearch(explicitQuery?: string) {
    const q = (explicitQuery ?? query).trim();
    if (!q) return;
    if (explicitQuery !== undefined) setQuery(q);
    setSearching(true);
    setSearchError("");
    setHasSearched(true);
    try {
      const items = await invoke<ExternalImageResult[]>("search_external_images", {
        query: q,
        source,
      });
      setResults(items);
    } catch (e) {
      setSearchError(String(e));
      setResults([]);
    } finally {
      setSearching(false);
    }
  }

  const validDirectUrl = /^https?:\/\/.+/i.test(directUrl.trim());

  return (
    <div className="rounded-xl border border-amber-400/35 bg-zinc-950/95 p-3.5 space-y-3 text-xs shadow-xl">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <div className="w-6 h-6 rounded-lg bg-amber-400/15 border border-amber-400/30 flex items-center justify-center text-amber-300">
            <Sparkles size={13} />
          </div>
          <div>
            <div className="font-semibold text-zinc-100">Smart Image &amp; Media Finder</div>
            <div className="text-[10.5px] text-zinc-400">
              Insert from your mod gallery, search Dragonwilds/RuneScape Wikis &amp; Wikimedia, or link any external image/GIF URL.
            </div>
          </div>
        </div>

        <div className="flex items-center gap-2">
          {/* Alignment selector for inserted image */}
          <div className="inline-flex items-center rounded-lg border border-white/10 bg-black/50 p-0.5 text-[10.5px]">
            {(
              [
                { id: "left" as const, label: "Left", icon: AlignLeft },
                { id: "center" as const, label: "Center", icon: AlignCenter },
                { id: "right" as const, label: "Right", icon: AlignRight },
              ]
            ).map(({ id, label, icon: Icon }) => (
              <button
                key={id}
                type="button"
                onClick={() => setAlign(id)}
                className={`inline-flex items-center gap-1 rounded px-2 py-1 font-medium transition-colors ${
                  align === id
                    ? "bg-amber-400 text-zinc-950"
                    : "text-zinc-400 hover:text-zinc-100"
                }`}
              >
                <Icon size={11} /> {label}
              </button>
            ))}
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="Close image finder"
            className="p-1.5 rounded-lg text-zinc-400 hover:text-zinc-100 hover:bg-white/10"
          >
            <X size={14} />
          </button>
        </div>
      </div>

      {/* Tabs */}
      <div className="flex flex-wrap gap-1.5 border-b border-white/[0.08] pb-2">
        <button
          type="button"
          onClick={() => setTab("web")}
          className={`inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-[11px] font-semibold transition-colors ${
            tab === "web"
              ? "bg-amber-400/20 text-amber-200 border border-amber-400/40"
              : "bg-white/[0.04] text-zinc-300 hover:bg-white/[0.08] border border-transparent"
          }`}
        >
          <Globe size={12} /> Web &amp; Wiki Finder
        </button>
        <button
          type="button"
          onClick={() => setTab("gallery")}
          className={`inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-[11px] font-semibold transition-colors ${
            tab === "gallery"
              ? "bg-amber-400/20 text-amber-200 border border-amber-400/40"
              : "bg-white/[0.04] text-zinc-300 hover:bg-white/[0.08] border border-transparent"
          }`}
        >
          <ImageIcon size={12} /> Mod Gallery ({galleryImages.length})
        </button>
        <button
          type="button"
          onClick={() => setTab("url")}
          className={`inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-[11px] font-semibold transition-colors ${
            tab === "url"
              ? "bg-amber-400/20 text-amber-200 border border-amber-400/40"
              : "bg-white/[0.04] text-zinc-300 hover:bg-white/[0.08] border border-transparent"
          }`}
        >
          <Link2 size={12} /> Direct Image / GIF URL
        </button>
      </div>

      {/* Tab 1: Web & Wiki Smart Finder */}
      {tab === "web" && (
        <div className="space-y-2.5">
          <div className="flex flex-wrap gap-2">
            <div className="relative flex-1 min-w-[200px]">
              <Search size={13} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-zinc-500" />
              <input
                autoFocus
                className="w-full h-8 rounded-lg bg-black/50 border border-white/10 pl-8 pr-3 text-xs text-zinc-100 placeholder:text-zinc-500 focus:outline-none focus:border-amber-400/50"
                placeholder="Search Dragonwilds Wiki, RuneScape Wiki & Wikimedia Commons…"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    void runSearch();
                  }
                }}
              />
            </div>
            <select
              value={source}
              onChange={(e) => setSource(e.target.value as typeof source)}
              className="h-8 rounded-lg bg-black/50 border border-white/10 px-2.5 text-xs text-zinc-200"
            >
              <option className="bg-zinc-900" value="all">All Sources</option>
              <option className="bg-zinc-900" value="dragonwilds_wiki">Dragonwilds Wiki</option>
              <option className="bg-zinc-900" value="rs_wiki">RuneScape Wiki</option>
              <option className="bg-zinc-900" value="wikimedia">Wikimedia Commons</option>
            </select>
            <button
              type="button"
              disabled={searching || !query.trim()}
              onClick={() => void runSearch()}
              className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-amber-400 hover:bg-amber-300 text-zinc-950 font-semibold px-3 text-xs disabled:opacity-40"
            >
              {searching ? <Loader2 size={12} className="animate-spin" /> : <Search size={12} />}
              Find Images
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-[10.5px] text-zinc-500">Quick searches:</span>
            {QUICK_SEARCH_CHIPS.map((chip) => (
              <button
                key={chip}
                type="button"
                onClick={() => void runSearch(chip)}
                className="rounded-full border border-white/10 bg-white/[0.04] hover:border-amber-400/40 hover:text-amber-200 px-2.5 py-0.5 text-[10.5px] text-zinc-300 transition-colors"
              >
                {chip}
              </button>
            ))}
          </div>

          {searchError && (
            <div className="rounded-lg border border-rose-500/35 bg-rose-500/10 px-3 py-2 text-rose-200">
              {searchError}
            </div>
          )}

          {searching ? (
            <div className="py-8 flex items-center justify-center gap-2 text-zinc-400">
              <Loader2 size={15} className="animate-spin text-amber-300" /> Searching image sources…
            </div>
          ) : results.length > 0 ? (
            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-2 max-h-64 overflow-y-auto pr-1">
              {results.map((item) => (
                <div
                  key={item.url}
                  className="group rounded-lg border border-white/10 bg-black/50 overflow-hidden flex flex-col hover:border-amber-400/50 transition-colors"
                >
                  <button
                    type="button"
                    onClick={() =>
                      onInsertImage({
                        url: item.url,
                        align,
                      })
                    }
                    className="relative aspect-[16/10] bg-zinc-950 overflow-hidden flex items-center justify-center"
                    title={`Click to insert ${align}-aligned`}
                  >
                    <img
                      src={item.thumbnailUrl || item.url}
                      alt={item.title}
                      loading="lazy"
                      className="max-h-full max-w-full object-contain group-hover:scale-105 transition-transform"
                    />
                    <span className="absolute top-1 left-1 rounded bg-black/75 px-1.5 py-0.5 text-[9.5px] text-zinc-200">
                      {item.source}
                    </span>
                    {item.width > 0 && item.height > 0 && (
                      <span className="absolute bottom-1 right-1 rounded bg-black/75 px-1.5 py-0.5 text-[9.5px] font-mono text-zinc-300">
                        {item.width}×{item.height}
                      </span>
                    )}
                  </button>
                  <div className="p-1.5 flex items-center justify-between gap-1 bg-zinc-950/90">
                    <span className="truncate text-[10.5px] text-zinc-300" title={item.title}>
                      {item.title}
                    </span>
                    <div className="flex items-center gap-1 shrink-0">
                      <button
                        type="button"
                        onClick={() =>
                          onInsertImage({
                            url: item.url,
                            align,
                          })
                        }
                        className="rounded bg-amber-400/20 hover:bg-amber-400/35 text-amber-200 px-1.5 py-0.5 text-[10px] font-semibold"
                      >
                        Insert
                      </button>
                      <button
                        type="button"
                        title="Open source page"
                        onClick={() => void openUrl(item.pageUrl).catch(() => {})}
                        className="p-0.5 text-zinc-500 hover:text-zinc-200"
                      >
                        <ExternalLink size={10.5} />
                      </button>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          ) : hasSearched ? (
            <div className="py-5 text-center text-zinc-500">
              No matching images found for “{query}”. Try a broader keyword or paste a direct URL in the Direct Image tab.
            </div>
          ) : null}
        </div>
      )}

      {/* Tab 2: Mod Gallery */}
      {tab === "gallery" && (
        <div className="space-y-2.5">
          {galleryImages.length === 0 ? (
            <div className="rounded-lg border border-white/[0.07] bg-black/40 p-4 text-center text-zinc-400">
              No gallery images pulled for this mod yet. Pull your mod page or upload gallery images, or switch to <strong>Web &amp; Wiki Finder</strong> / <strong>Direct URL</strong>.
            </div>
          ) : (
            <>
              <input
                className="w-full h-8 rounded-lg bg-black/50 border border-white/10 px-3 text-xs text-zinc-100 placeholder:text-zinc-500"
                placeholder="Filter mod gallery images…"
                value={galleryFilter}
                onChange={(e) => setGalleryFilter(e.target.value)}
              />
              <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-2 max-h-60 overflow-y-auto pr-1">
                {filteredGallery.map((img, i) => (
                  <button
                    key={`${img.id}-${i}`}
                    type="button"
                    onClick={() =>
                      onInsertImage({
                        url: img.url,
                        caption: img.title?.trim() || undefined,
                        align,
                      })
                    }
                    className="group rounded-lg border border-white/10 bg-black/50 overflow-hidden text-left hover:border-amber-400/50 transition-colors"
                  >
                    <div className="aspect-[16/10] bg-zinc-950 overflow-hidden">
                      <img
                        src={img.largeThumbnailUrl || img.thumbnailUrl || img.url}
                        alt={img.title || `Image ${i + 1}`}
                        className="w-full h-full object-cover group-hover:scale-105 transition-transform"
                      />
                    </div>
                    <div className="px-2 py-1 text-[10.5px] text-zinc-300 group-hover:text-amber-200 truncate">
                      + {img.title || `Image ${i + 1}`}
                    </div>
                  </button>
                ))}
              </div>
            </>
          )}
        </div>
      )}

      {/* Tab 3: Direct Image / GIF URL */}
      {tab === "url" && (
        <div className="grid md:grid-cols-[1fr_200px] gap-3 items-start">
          <div className="space-y-2">
            <label className="block space-y-1 text-zinc-400">
              <span className="text-[11px]">External Image or GIF URL (https://)</span>
              <input
                autoFocus
                className="w-full h-8 rounded-lg bg-black/50 border border-white/10 px-2.5 text-xs text-zinc-100 placeholder:text-zinc-500"
                placeholder="https://i.imgur.com/example.png or .gif"
                value={directUrl}
                onChange={(e) => {
                  setDirectUrl(e.target.value);
                  setPreviewFailed(false);
                }}
              />
            </label>
            <div className="grid sm:grid-cols-2 gap-2">
              <label className="block space-y-1 text-zinc-400">
                <span className="text-[11px]">Caption (optional)</span>
                <input
                  className="w-full h-8 rounded-lg bg-black/50 border border-white/10 px-2.5 text-xs text-zinc-100 placeholder:text-zinc-500"
                  placeholder="Optional italic caption below image"
                  value={directCaption}
                  onChange={(e) => setDirectCaption(e.target.value)}
                />
              </label>
              <label className="block space-y-1 text-zinc-400">
                <span className="text-[11px]">Click-through Link URL (optional)</span>
                <input
                  className="w-full h-8 rounded-lg bg-black/50 border border-white/10 px-2.5 text-xs text-zinc-100 placeholder:text-zinc-500"
                  placeholder="https://... (makes image clickable)"
                  value={directLinkUrl}
                  onChange={(e) => setDirectLinkUrl(e.target.value)}
                />
              </label>
            </div>
            <button
              type="button"
              disabled={!validDirectUrl}
              onClick={() => {
                onInsertImage({
                  url: directUrl.trim(),
                  caption: directCaption.trim() || undefined,
                  linkUrl: directLinkUrl.trim() || undefined,
                  align,
                });
                setDirectUrl("");
                setDirectCaption("");
                setDirectLinkUrl("");
                onClose();
              }}
              className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-amber-400 hover:bg-amber-300 text-zinc-950 font-semibold px-3.5 text-xs disabled:opacity-40"
            >
              <ImageIcon size={12} /> Insert Image ({align})
            </button>
          </div>

          <div className="rounded-lg border border-white/10 bg-black/50 aspect-[16/10] flex items-center justify-center overflow-hidden p-1.5">
            {validDirectUrl && !previewFailed ? (
              <img
                src={directUrl.trim()}
                alt="Preview"
                onError={() => setPreviewFailed(true)}
                className="max-h-full max-w-full object-contain rounded"
              />
            ) : (
              <span className="text-[10.5px] text-zinc-500 text-center px-2">
                {previewFailed
                  ? "Could not load preview — check that the URL points directly to an image."
                  : "Live image preview appears here"}
              </span>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
