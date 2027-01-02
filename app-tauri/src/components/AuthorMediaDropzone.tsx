import { useEffect, useState } from "react";
import { convertFileSrc } from "@tauri-apps/api/core";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import { revealItemInDir } from "@tauri-apps/plugin-opener";
import {
  Check,
  Copy,
  ExternalLink,
  Film,
  FolderOpen,
  Github,
  ImagePlus,
  Link2,
  Loader2,
  Sparkles,
  Trash2,
  Upload,
} from "lucide-react";
import { api, formatBytes } from "../lib/tauri";
import { openLink } from "../lib/providerLinks";
import type { AuthorNexusGalleryImage, AuthorStagedMedia } from "../types";

interface AuthorMediaDropzoneProps {
  modKey: string;
  modName: string;
  media: AuthorStagedMedia[];
  nexusImagesUrl: string;
  cfImagesUrl?: string | null;
  githubRepo?: string | null;
  githubConfigured?: boolean;
  onMediaChange: (next: AuthorStagedMedia[]) => void;
  onInsertHosted: (img: AuthorNexusGalleryImage, target: "nexus" | "curseforge") => void;
  onInspectLocal: (item: AuthorStagedMedia) => void;
  onNotify: (msg: string) => void;
  onError: (msg: string) => void;
}

const BTN =
  "inline-flex h-8 items-center justify-center gap-1.5 rounded-lg px-2.5 text-xs font-medium border border-white/10 bg-white/[.04] hover:bg-white/[.09] text-zinc-200 disabled:opacity-40 transition-colors whitespace-nowrap";

function readFileAsBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ""));
    reader.onerror = () => reject(new Error(`Could not read ${file.name}`));
    reader.readAsDataURL(file);
  });
}

function loadImageElement(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("Could not decode image frame for GIF."));
    img.src = src;
  });
}

function uint8ToBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

export function AuthorMediaDropzone({
  modKey,
  modName,
  media,
  nexusImagesUrl,
  cfImagesUrl,
  githubRepo,
  githubConfigured,
  onMediaChange,
  onInsertHosted,
  onInspectLocal,
  onNotify,
  onError,
}: AuthorMediaDropzoneProps) {
  const [dragging, setDragging] = useState(false);
  const [busy, setBusy] = useState(false);
  const [uploadingId, setUploadingId] = useState<string | null>(null);
  const [editingUrlId, setEditingUrlId] = useState<string | null>(null);
  const [urlDraft, setUrlDraft] = useState("");
  const [copiedId, setCopiedId] = useState<string | null>(null);

  // Built-in Animated GIF Maker state
  const [gifSelection, setGifSelection] = useState<string[]>([]);
  const [gifDelayMs, setGifDelayMs] = useState(650);
  const [gifWidth, setGifWidth] = useState(640);
  const [gifTitle, setGifTitle] = useState("");
  const [buildingGif, setBuildingGif] = useState(false);

  // Prune selection when media changes
  useEffect(() => {
    const valid = new Set(media.map((m) => m.id));
    setGifSelection((prev) => prev.filter((id) => valid.has(id)));
  }, [media]);

  const handlePickFiles = async () => {
    const picked = await openDialog({
      multiple: true,
      title: `Add images or animated GIFs for ${modName}`,
      filters: [
        {
          name: "Images & Animated GIFs",
          extensions: ["png", "jpg", "jpeg", "webp", "gif", "bmp"],
        },
      ],
    });
    const paths = Array.isArray(picked)
      ? picked.filter((p): p is string => typeof p === "string")
      : typeof picked === "string"
        ? [picked]
        : [];
    if (paths.length === 0) return;
    setBusy(true);
    try {
      const updated = await api.authorAddStagedMedia(modKey, paths);
      onMediaChange(updated);
      onNotify(`Added ${paths.length} image/GIF file${paths.length === 1 ? "" : "s"} to ${modName}'s media tray.`);
    } catch (e) {
      onError(String(e));
    } finally {
      setBusy(false);
    }
  };

  const handleHtmlDrop = async (e: React.DragEvent) => {
    e.preventDefault();
    setDragging(false);
    const files = Array.from(e.dataTransfer.files || []).filter((f) =>
      /\.(png|jpe?g|webp|gif|bmp)$/i.test(f.name) || f.type.startsWith("image/")
    );
    if (files.length === 0) return;
    setBusy(true);
    try {
      let latest = media;
      for (const f of files.slice(0, 20)) {
        const b64 = await readFileAsBase64(f);
        latest = await api.authorAddStagedMediaBytes(modKey, f.name || "image.png", b64, null);
      }
      onMediaChange(latest);
      onNotify(`Staged ${files.length} dropped image/GIF file${files.length === 1 ? "" : "s"}.`);
    } catch (err) {
      onError(String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleUploadGitHub = async (item: AuthorStagedMedia) => {
    if (!githubRepo) return;
    setUploadingId(item.id);
    try {
      const updatedItem = await api.authorUploadMediaToGitHub(modKey, item.id, githubRepo);
      onMediaChange(media.map((m) => (m.id === updatedItem.id ? updatedItem : m)));
      onNotify(`Uploaded "${item.title}" to GitHub — ready to embed directly in Nexus & CurseForge!`);
    } catch (e) {
      onError(String(e));
    } finally {
      setUploadingId(null);
    }
  };

  const handlePushToNexusFolder = async (item?: AuthorStagedMedia) => {
    try {
      const dir = await api.authorRevealStagedMediaFolder(modKey);
      await revealItemInDir(item ? item.localPath : dir).catch(() => {});
      openLink(nexusImagesUrl);
      onNotify(
        "Opened Nexus Images upload page & your staged media folder — drag your images/GIFs onto Nexus, then click Refresh Gallery."
      );
    } catch (e) {
      onError(String(e));
    }
  };

  const handleBuildAnimatedGif = async () => {
    const frames = gifSelection
      .map((id) => media.find((m) => m.id === id))
      .filter((m): m is AuthorStagedMedia => Boolean(m));
    if (frames.length < 2) return;
    setBuildingGif(true);
    try {
      const loaded = await Promise.all(
        frames.map((f) => loadImageElement(convertFileSrc(f.localPath)))
      );
      const targetW = gifWidth;
      const firstAspect = loaded[0].naturalHeight / Math.max(1, loaded[0].naturalWidth);
      const targetH = Math.max(64, Math.round(targetW * firstAspect));

      const canvas = document.createElement("canvas");
      canvas.width = targetW;
      canvas.height = targetH;
      const ctx = canvas.getContext("2d", { willReadFrequently: true });
      if (!ctx) throw new Error("Canvas 2D context unavailable.");

      const { GIFEncoder, quantize, applyPalette } = await import("gifenc");
      const gif = GIFEncoder();

      for (const img of loaded) {
        ctx.fillStyle = "#0b0b0f";
        ctx.fillRect(0, 0, targetW, targetH);
        const scale = Math.min(targetW / img.naturalWidth, targetH / img.naturalHeight);
        const drawW = Math.round(img.naturalWidth * scale);
        const drawH = Math.round(img.naturalHeight * scale);
        const dx = Math.round((targetW - drawW) / 2);
        const dy = Math.round((targetH - drawH) / 2);
        ctx.drawImage(img, dx, dy, drawW, drawH);
        const imageData = ctx.getImageData(0, 0, targetW, targetH);
        const palette = quantize(imageData.data, 256, { format: "rgb444" });
        const index = applyPalette(imageData.data, palette, "rgb444");
        gif.writeFrame(index, targetW, targetH, {
          palette,
          delay: gifDelayMs,
          repeat: 0,
        });
      }
      gif.finish();
      const outBytes = gif.bytes();
      const b64 = uint8ToBase64(outBytes);
      const title = gifTitle.trim() || `${modName} Showcase`;
      const fname = `${title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "showcase"}.gif`;
      const updated = await api.authorAddStagedMediaBytes(modKey, fname, b64, title);
      onMediaChange(updated);
      setGifSelection([]);
      setGifTitle("");
      onNotify(
        `Built animated GIF "${title}" (${frames.length} frames, ${formatBytes(outBytes.length)}) and added it to your media tray.`
      );
    } catch (e) {
      onError(`GIF builder failed: ${String(e)}`);
    } finally {
      setBuildingGif(false);
    }
  };

  return (
    <section
      onDragOver={(e) => {
        e.preventDefault();
        setDragging(true);
      }}
      onDragLeave={() => setDragging(false)}
      onDrop={(e) => void handleHtmlDrop(e)}
      className={`rounded-xl border p-4 space-y-3 transition-colors ${
        dragging
          ? "border-amber-400 bg-amber-400/10"
          : "border-white/10 bg-zinc-900/70"
      }`}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="text-xs font-semibold text-zinc-100 flex items-center gap-1.5">
            <ImagePlus size={14} className="text-amber-300" />
            Local Media &amp; Animated GIF Studio ({media.length})
          </h3>
          <p className="text-[11px] text-zinc-400">
            Drag &amp; drop PNG, JPG, WEBP, or animated GIFs anywhere here, build animated GIFs from screenshots, and push straight to Nexus, CurseForge, or GitHub.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <button type="button" className={BTN} disabled={busy} onClick={() => void handlePickFiles()}>
            {busy ? <Loader2 size={12} className="animate-spin" /> : <ImagePlus size={12} />}
            Add Images / GIFs
          </button>
          <button
            type="button"
            className={BTN}
            onClick={() => void handlePushToNexusFolder()}
            title="Opens Nexus Images upload step and reveals your staged folder for fast drag-drop"
          >
            <Upload size={12} /> Push to Nexus
          </button>
          {cfImagesUrl && (
            <button
              type="button"
              className={BTN}
              onClick={async () => {
                const dir = await api.authorRevealStagedMediaFolder(modKey).catch(() => "");
                if (dir) await revealItemInDir(dir).catch(() => {});
                openLink(cfImagesUrl);
              }}
            >
              <ExternalLink size={12} /> Push to CF
            </button>
          )}
          {media.length > 0 && (
            <button
              type="button"
              className={BTN}
              onClick={async () => {
                const dir = await api.authorRevealStagedMediaFolder(modKey).catch(() => "");
                if (dir) await revealItemInDir(dir).catch(() => {});
              }}
              title="Open local staged media folder in Explorer"
            >
              <FolderOpen size={12} /> Folder
            </button>
          )}
        </div>
      </div>

      {/* Built-in Animated GIF Maker Bar (appears whenever 2+ local images exist) */}
      {media.filter((m) => !m.isGif).length >= 2 && (
        <div className="rounded-lg border border-violet-400/25 bg-violet-500/[.06] px-3 py-2 flex flex-wrap items-center gap-2 text-[11px]">
          <span className="inline-flex items-center gap-1.5 font-semibold text-violet-200">
            <Film size={13} />
            GIF Builder
          </span>
          <span className="text-zinc-400">
            {gifSelection.length < 2
              ? `Check 2+ screenshots below to combine into an animated GIF (${gifSelection.length} selected)`
              : `${gifSelection.length} frames selected`}
          </span>
          {gifSelection.length >= 2 && (
            <>
              <input
                className="h-7 rounded-md bg-black/40 border border-white/10 px-2 text-xs text-zinc-100 placeholder:text-zinc-500 w-36"
                placeholder="GIF title…"
                value={gifTitle}
                onChange={(e) => setGifTitle(e.target.value)}
              />
              <select
                aria-label="GIF frame delay"
                value={gifDelayMs}
                onChange={(e) => setGifDelayMs(Number(e.target.value))}
                className="h-7 rounded-md bg-black/40 border border-white/10 px-2 text-[11px] text-zinc-200"
              >
                <option value={300}>Fast (0.3s)</option>
                <option value={650}>Normal (0.65s)</option>
                <option value={1000}>Slow (1.0s)</option>
                <option value={1600}>Showcase (1.6s)</option>
              </select>
              <select
                aria-label="GIF width"
                value={gifWidth}
                onChange={(e) => setGifWidth(Number(e.target.value))}
                className="h-7 rounded-md bg-black/40 border border-white/10 px-2 text-[11px] text-zinc-200"
              >
                <option value={480}>480px</option>
                <option value={640}>640px</option>
                <option value={800}>800px</option>
              </select>
              <button
                type="button"
                disabled={buildingGif}
                onClick={() => void handleBuildAnimatedGif()}
                className="inline-flex h-7 items-center gap-1.5 rounded-md bg-violet-400 hover:bg-violet-300 px-2.5 text-[11px] font-semibold text-zinc-950 disabled:opacity-50"
              >
                {buildingGif ? <Loader2 size={12} className="animate-spin" /> : <Sparkles size={12} />}
                {buildingGif ? "Building…" : "Build GIF"}
              </button>
            </>
          )}
        </div>
      )}

      {media.length === 0 ? (
        <button
          type="button"
          onClick={() => void handlePickFiles()}
          className="w-full rounded-xl border border-dashed border-white/15 hover:border-amber-400/50 bg-black/25 hover:bg-amber-400/[.04] py-6 px-4 text-center space-y-1.5 transition-colors"
        >
          <ImagePlus size={22} className="mx-auto text-amber-300/80" />
          <div className="text-xs font-medium text-zinc-200">
            Drop PNG, JPG, WEBP, or animated GIF files here — or click to browse
          </div>
          <div className="text-[11px] text-zinc-500">
            Saved locally per mod so you can organize galleries, build animated GIFs, host via GitHub, or push to Nexus/CurseForge.
          </div>
        </button>
      ) : (
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-3">
          {media.map((item) => {
            const previewSrc = convertFileSrc(item.localPath);
            const selectedForGif = gifSelection.includes(item.id);
            const gifOrder = gifSelection.indexOf(item.id);
            const hostedImg: AuthorNexusGalleryImage | null = item.hostedUrl
              ? {
                  id: item.id,
                  title: item.title,
                  url: item.hostedUrl,
                  thumbnailUrl: item.hostedUrl,
                  largeThumbnailUrl: item.hostedUrl,
                }
              : null;

            return (
              <div
                key={item.id}
                className={`rounded-lg overflow-hidden border bg-black/40 flex flex-col transition-colors ${
                  selectedForGif
                    ? "border-violet-400/70"
                    : "border-white/10 hover:border-amber-400/45"
                }`}
              >
                <div className="relative h-28 bg-zinc-950 overflow-hidden group">
                  <button
                    type="button"
                    onClick={() => onInspectLocal(item)}
                    className="block w-full h-full"
                    title="Click to inspect full-size"
                  >
                    <img
                      src={previewSrc}
                      alt={item.title}
                      className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-200"
                    />
                  </button>
                  <div className="absolute top-1.5 left-1.5 flex items-center gap-1">
                    {item.isGif && (
                      <span className="px-1.5 py-0.5 rounded bg-violet-500/90 text-[9.5px] font-bold text-white shadow">
                        GIF
                      </span>
                    )}
                    {item.hostedUrl && (
                      <span className="px-1.5 py-0.5 rounded bg-emerald-500/90 text-[9.5px] font-bold text-zinc-950 shadow">
                        Hosted
                      </span>
                    )}
                  </div>
                  {!item.isGif && (
                    <label
                      title="Include in Animated GIF Builder"
                      className="absolute top-1.5 right-1.5 inline-flex items-center gap-1 rounded bg-black/75 px-1.5 py-0.5 text-[10px] text-zinc-200 cursor-pointer"
                    >
                      <input
                        type="checkbox"
                        className="accent-violet-400"
                        checked={selectedForGif}
                        onChange={(e) => {
                          setGifSelection((prev) =>
                            e.target.checked
                              ? [...prev, item.id]
                              : prev.filter((id) => id !== item.id)
                          );
                        }}
                      />
                      {selectedForGif ? `#${gifOrder + 1}` : "GIF"}
                    </label>
                  )}
                  <span className="absolute bottom-1 right-1.5 rounded bg-black/75 px-1.5 py-0.5 text-[9.5px] font-mono text-zinc-300">
                    {formatBytes(item.sizeBytes)}
                  </span>
                </div>

                <div className="p-2 space-y-1.5 bg-zinc-950/90 flex-1 flex flex-col justify-between">
                  <div className="text-[11px] text-zinc-200 truncate font-medium" title={item.title}>
                    {item.title}
                  </div>

                  {editingUrlId === item.id && (
                    <form
                      className="flex gap-1"
                      onSubmit={async (e) => {
                        e.preventDefault();
                        try {
                          const updated = await api.authorUpdateStagedMedia(
                            modKey,
                            item.id,
                            null,
                            urlDraft.trim()
                          );
                          onMediaChange(updated);
                          setEditingUrlId(null);
                          onNotify("Saved hosted image URL.");
                        } catch (err) {
                          onError(String(err));
                        }
                      }}
                    >
                      <input
                        autoFocus
                        className="flex-1 min-w-0 h-6 rounded bg-black/60 border border-white/15 px-1.5 text-[10px] text-zinc-100"
                        placeholder="https://staticdelivery.nexusmods.com/..."
                        value={urlDraft}
                        onChange={(e) => setUrlDraft(e.target.value)}
                      />
                      <button
                        type="submit"
                        className="h-6 px-1.5 rounded bg-amber-400 text-[10px] font-semibold text-zinc-950"
                      >
                        Save
                      </button>
                    </form>
                  )}

                  <div className="flex flex-wrap items-center gap-1">
                    {hostedImg ? (
                      <>
                        <button
                          type="button"
                          className="flex-1 h-6 rounded text-[10px] font-semibold bg-amber-400/15 hover:bg-amber-400 hover:text-zinc-950 text-amber-200"
                          onClick={() => onInsertHosted(hostedImg, "nexus")}
                        >
                          + Nexus
                        </button>
                        <button
                          type="button"
                          className="flex-1 h-6 rounded text-[10px] font-semibold bg-orange-400/15 hover:bg-orange-400 hover:text-zinc-950 text-orange-200"
                          onClick={() => onInsertHosted(hostedImg, "curseforge")}
                        >
                          + CF
                        </button>
                        <button
                          type="button"
                          className="h-6 px-1.5 rounded bg-white/[.06] hover:bg-white/[.14] text-zinc-300"
                          title="Copy hosted HTTPS URL"
                          onClick={() => {
                            void navigator.clipboard.writeText(hostedImg.url);
                            setCopiedId(item.id);
                            setTimeout(() => setCopiedId((p) => (p === item.id ? null : p)), 1500);
                          }}
                        >
                          {copiedId === item.id ? <Check size={11} className="text-emerald-300" /> : <Copy size={11} />}
                        </button>
                      </>
                    ) : (
                      <>
                        {githubConfigured && githubRepo ? (
                          <button
                            type="button"
                            disabled={uploadingId === item.id}
                            onClick={() => void handleUploadGitHub(item)}
                            title={`Upload directly to GitHub (${githubRepo}) for instant embeddable URL`}
                            className="flex-1 h-6 inline-flex items-center justify-center gap-1 rounded text-[10px] font-semibold bg-sky-500/20 hover:bg-sky-400 hover:text-zinc-950 text-sky-200 disabled:opacity-45"
                          >
                            {uploadingId === item.id ? (
                              <Loader2 size={10} className="animate-spin" />
                            ) : (
                              <Github size={10} />
                            )}
                            Host URL
                          </button>
                        ) : (
                          <button
                            type="button"
                            onClick={() => void handlePushToNexusFolder(item)}
                            className="flex-1 h-6 inline-flex items-center justify-center gap-1 rounded text-[10px] font-semibold bg-amber-400/15 hover:bg-amber-400 hover:text-zinc-950 text-amber-200"
                            title="Reveal file & open Nexus Images upload page"
                          >
                            <Upload size={10} /> Upload
                          </button>
                        )}
                        <button
                          type="button"
                          className="h-6 px-1.5 rounded bg-white/[.06] hover:bg-white/[.14] text-zinc-300"
                          title="Bind hosted HTTPS URL"
                          onClick={() => {
                            setEditingUrlId((prev) => (prev === item.id ? null : item.id));
                            setUrlDraft(item.hostedUrl || "");
                          }}
                        >
                          <Link2 size={11} />
                        </button>
                      </>
                    )}
                    <button
                      type="button"
                      className="h-6 px-1.5 rounded bg-white/[.06] hover:bg-rose-500/20 text-zinc-400 hover:text-rose-300"
                      title="Remove from staged media"
                      onClick={async () => {
                        try {
                          const updated = await api.authorRemoveStagedMedia(modKey, item.id);
                          onMediaChange(updated);
                        } catch (e) {
                          onError(String(e));
                        }
                      }}
                    >
                      <Trash2 size={11} />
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
