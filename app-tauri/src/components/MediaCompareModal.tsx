import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { convertFileSrc } from "@tauri-apps/api/core";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import {
  ArrowLeft,
  ArrowRight,
  Check,
  Columns2,
  Copy,
  Download,
  FolderOpen,
  Layers,
  SlidersHorizontal,
  X,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import type { AuthorNexusGalleryImage } from "../types";

export interface CompareImageItem {
  id: string;
  title: string;
  url: string;
  source: "Nexus" | "CurseForge" | "Local";
}

interface MediaCompareModalProps {
  open: boolean;
  initialMode: "lightbox" | "compare";
  images: CompareImageItem[];
  initialIndex?: number;
  onClose: () => void;
  onInsertNexus?: (img: AuthorNexusGalleryImage) => void;
  onInsertCf?: (img: AuthorNexusGalleryImage) => void;
}

export function MediaCompareModal({
  open,
  initialMode,
  images,
  initialIndex = 0,
  onClose,
  onInsertNexus,
  onInsertCf,
}: MediaCompareModalProps) {
  const [mode, setMode] = useState<"lightbox" | "compare">(initialMode);
  const [index, setIndex] = useState(initialIndex);
  const [zoomed, setZoomed] = useState(false);
  const [dims, setDims] = useState<{ w: number; h: number } | null>(null);
  const [copied, setCopied] = useState(false);

  // Compare state
  const [localImages, setLocalImages] = useState<CompareImageItem[]>([]);
  const allItems = [...images, ...localImages];
  const [beforeId, setBeforeId] = useState<string>("");
  const [afterId, setAfterId] = useState<string>("");
  const [compareStyle, setCompareStyle] = useState<"slider" | "side" | "onion">("slider");
  const [sliderPct, setSliderPct] = useState(50);
  const [onionPct, setOnionPct] = useState(50);
  const [beforeLabel, setBeforeLabel] = useState("Before");
  const [afterLabel, setAfterLabel] = useState("After");
  const [exportStatus, setExportStatus] = useState<string | null>(null);
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const stageRef = useRef<HTMLDivElement | null>(null);
  const draggingRef = useRef(false);

  useLayoutEffect(() => {
    const el = dialogRef.current;
    if (!open || !el) return;
    if (!el.open) el.showModal();
    return () => {
      if (el.open) el.close();
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    setMode(initialMode);
    setIndex(Math.min(Math.max(0, initialIndex), Math.max(0, images.length - 1)));
    setZoomed(false);
    setExportStatus(null);
    if (images.length > 0) {
      setBeforeId((prev) => prev || images[Math.min(initialIndex, images.length - 1)]?.id || images[0].id);
      setAfterId((prev) => prev || images[Math.min(initialIndex + 1, images.length - 1)]?.id || images[0].id);
    }
  }, [open, initialMode, initialIndex, images]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
      if (mode === "lightbox" && allItems.length > 1) {
        if (e.key === "ArrowLeft") setIndex((i) => (i - 1 + allItems.length) % allItems.length);
        if (e.key === "ArrowRight") setIndex((i) => (i + 1) % allItems.length);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, mode, allItems.length, onClose]);

  const updateSliderFromClientX = useCallback((clientX: number) => {
    if (!stageRef.current) return;
    const rect = stageRef.current.getBoundingClientRect();
    if (rect.width <= 0) return;
    const pct = Math.max(0, Math.min(100, ((clientX - rect.left) / rect.width) * 100));
    setSliderPct(pct);
  }, []);

  if (!open) return null;

  const activeImg = allItems[index] ?? allItems[0] ?? null;
  const beforeImg = allItems.find((x) => x.id === beforeId) ?? allItems[0] ?? null;
  const afterImg = allItems.find((x) => x.id === afterId) ?? allItems[1] ?? allItems[0] ?? null;

  const pickLocalCompareImage = async (slot: "before" | "after") => {
    const picked = await openDialog({
      multiple: false,
      title: `Choose local ${slot === "before" ? "Before" : "After"} image`,
      filters: [{ name: "Images", extensions: ["png", "jpg", "jpeg", "webp"] }],
    });
    if (typeof picked !== "string" || !picked) return;
    const name = picked.split(/[\\/]/).pop() || "Local Image";
    const item: CompareImageItem = {
      id: `local-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      title: name,
      url: convertFileSrc(picked),
      source: "Local",
    };
    setLocalImages((prev) => [...prev, item]);
    if (slot === "before") setBeforeId(item.id);
    else setAfterId(item.id);
  };

  const handleExportCompositePng = async () => {
    if (!beforeImg || !afterImg) return;
    setExportStatus("Rendering PNG…");
    try {
      const loadImg = (src: string) =>
        new Promise<HTMLImageElement>((resolve, reject) => {
          const im = new Image();
          im.crossOrigin = "anonymous";
          im.onload = () => resolve(im);
          im.onerror = () => reject(new Error("Image could not be loaded for canvas export (CORS or offline)."));
          im.src = src;
        });

      const [imA, imB] = await Promise.all([loadImg(beforeImg.url), loadImg(afterImg.url)]);
      const targetH = Math.min(1080, Math.max(imA.naturalHeight, imB.naturalHeight, 540));
      const wA = Math.round((imA.naturalWidth / Math.max(1, imA.naturalHeight)) * targetH);
      const wB = Math.round((imB.naturalWidth / Math.max(1, imB.naturalHeight)) * targetH);
      const gap = 8;

      const canvas = document.createElement("canvas");
      canvas.width = wA + wB + gap;
      canvas.height = targetH;
      const ctx = canvas.getContext("2d");
      if (!ctx) throw new Error("Canvas 2D unavailable.");

      ctx.fillStyle = "#0b0c10";
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(imA, 0, 0, wA, targetH);
      ctx.drawImage(imB, wA + gap, 0, wB, targetH);

      const drawPill = (text: string, x: number, y: number, bg: string) => {
        ctx.font = "bold 24px system-ui, -apple-system, sans-serif";
        const padX = 16;
        const m = ctx.measureText(text);
        const bw = m.width + padX * 2;
        const bh = 40;
        ctx.fillStyle = bg;
        ctx.beginPath();
        ctx.roundRect(x, y, bw, bh, 10);
        ctx.fill();
        ctx.fillStyle = "#ffffff";
        ctx.fillText(text, x + padX, y + 28);
      };
      drawPill(beforeLabel || "Before", 20, 20, "rgba(15, 17, 23, 0.82)");
      drawPill(afterLabel || "After", wA + gap + 20, 20, "rgba(217, 119, 6, 0.9)");

      const dataUrl = canvas.toDataURL("image/png");
      const a = document.createElement("a");
      a.href = dataUrl;
      a.download = `comparison-${(beforeLabel || "before").toLowerCase().replace(/\W+/g, "-")}-vs-${(afterLabel || "after").toLowerCase().replace(/\W+/g, "-")}.png`;
      a.click();
      setExportStatus("Exported comparison PNG!");
      window.setTimeout(() => setExportStatus(null), 2600);
    } catch (e) {
      setExportStatus(String(e));
    }
  };

  return createPortal(
    <dialog
      ref={dialogRef}
      data-top-modal=""
      aria-label={mode === "compare" ? "Compare mod images" : "Inspect mod image"}
      onCancel={(e) => {
        e.preventDefault();
        e.stopPropagation();
        onCloseRef.current();
      }}
      onMouseDown={(e) => e.stopPropagation()}
      onClick={(e) => e.stopPropagation()}
      onKeyDown={(e) => e.stopPropagation()}
      className="m-0 w-screen h-screen max-w-none max-h-none p-0 bg-transparent border-0 overflow-hidden backdrop:bg-black/85"
    >
    <div
      className="w-full h-full bg-black/85 backdrop-blur-md flex flex-col p-4"
      onMouseUp={() => {
        draggingRef.current = false;
      }}
      onMouseMove={(e) => {
        if (draggingRef.current) updateSliderFromClientX(e.clientX);
      }}
    >
      {/* Top Bar */}
      <div className="shrink-0 flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-white/10">
        <div className="flex items-center gap-2">
          <div className="inline-flex rounded-lg border border-white/10 bg-zinc-900 p-0.5 text-xs">
            <button
              type="button"
              onClick={() => setMode("lightbox")}
              className={`px-3 py-1.5 rounded-md font-medium transition-colors ${
                mode === "lightbox"
                  ? "bg-amber-400/20 text-amber-200"
                  : "text-zinc-400 hover:text-zinc-100"
              }`}
            >
              Gallery Lightbox
            </button>
            <button
              type="button"
              onClick={() => setMode("compare")}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md font-medium transition-colors ${
                mode === "compare"
                  ? "bg-amber-400/20 text-amber-200"
                  : "text-zinc-400 hover:text-zinc-100"
              }`}
            >
              <SlidersHorizontal size={12} /> Before / After Compare
            </button>
          </div>

          {mode === "lightbox" && activeImg && (
            <div className="text-xs text-zinc-300 flex items-center gap-2">
              <span className="font-medium text-zinc-100">{activeImg.title}</span>
              <span className="px-1.5 py-0.5 rounded bg-white/10 text-[10px] text-zinc-300">
                {activeImg.source}
              </span>
              {dims && (
                <span className="text-[11px] font-mono text-zinc-400">
                  {dims.w} × {dims.h}
                </span>
              )}
              <span className="text-[11px] text-zinc-500">
                {index + 1} / {allItems.length}
              </span>
            </div>
          )}
        </div>

        <div className="flex items-center gap-1.5">
          {mode === "lightbox" && activeImg && (
            <>
              <button
                type="button"
                onClick={() => setZoomed((z) => !z)}
                className="inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-xs border border-white/10 bg-white/[.05] hover:bg-white/[.12] text-zinc-200"
              >
                {zoomed ? <ZoomOut size={13} /> : <ZoomIn size={13} />}
                {zoomed ? "Fit" : "Zoom"}
              </button>
              {activeImg.source !== "Local" && (
                <>
                  <button
                    type="button"
                    onClick={async () => {
                      await navigator.clipboard.writeText(activeImg.url);
                      setCopied(true);
                      setTimeout(() => setCopied(false), 1600);
                    }}
                    className="inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-xs border border-white/10 bg-white/[.05] hover:bg-white/[.12] text-zinc-200"
                  >
                    {copied ? <Check size={13} className="text-emerald-300" /> : <Copy size={13} />}
                    Copy URL
                  </button>
                  {onInsertNexus && (
                    <button
                      type="button"
                      onClick={() => {
                        onInsertNexus({
                          id: activeImg.id,
                          title: activeImg.title,
                          url: activeImg.url,
                          thumbnailUrl: activeImg.url,
                          largeThumbnailUrl: activeImg.url,
                        });
                        onClose();
                      }}
                      className="rounded-lg px-2.5 py-1.5 text-xs font-semibold bg-amber-400/20 hover:bg-amber-400 hover:text-zinc-950 text-amber-200 border border-amber-400/35"
                    >
                      + Nexus
                    </button>
                  )}
                  {onInsertCf && (
                    <button
                      type="button"
                      onClick={() => {
                        onInsertCf({
                          id: activeImg.id,
                          title: activeImg.title,
                          url: activeImg.url,
                          thumbnailUrl: activeImg.url,
                          largeThumbnailUrl: activeImg.url,
                        });
                        onClose();
                      }}
                      className="rounded-lg px-2.5 py-1.5 text-xs font-semibold bg-orange-500/20 hover:bg-orange-400 hover:text-zinc-950 text-orange-200 border border-orange-400/35"
                    >
                      + CF
                    </button>
                  )}
                </>
              )}
              <button
                type="button"
                onClick={() => {
                  setBeforeId(activeImg.id);
                  setMode("compare");
                }}
                className="inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-xs border border-white/10 bg-white/[.05] hover:bg-white/[.12] text-zinc-200"
              >
                <SlidersHorizontal size={12} /> Compare
              </button>
            </>
          )}

          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1.5 border border-white/10 bg-white/[.05] hover:bg-white/[.15] text-zinc-300"
            title="Close (Esc)"
          >
            <X size={15} />
          </button>
        </div>
      </div>

      {/* BODY: LIGHTBOX */}
      {mode === "lightbox" && (
        <div className="flex-1 min-h-0 flex flex-col gap-3 pt-3">
          <div className="relative flex-1 min-h-0 flex items-center justify-center overflow-auto rounded-xl bg-zinc-950/90 border border-white/10">
            {activeImg ? (
              <img
                src={activeImg.url}
                alt={activeImg.title}
                onLoad={(e) => {
                  const t = e.currentTarget;
                  setDims({ w: t.naturalWidth, h: t.naturalHeight });
                }}
                onClick={() => setZoomed((z) => !z)}
                className={
                  zoomed
                    ? "max-w-none cursor-zoom-out"
                    : "max-h-full max-w-full object-contain cursor-zoom-in"
                }
              />
            ) : (
              <p className="text-xs text-zinc-500">No images available.</p>
            )}

            {allItems.length > 1 && (
              <>
                <button
                  type="button"
                  onClick={() => setIndex((i) => (i - 1 + allItems.length) % allItems.length)}
                  className="absolute left-3 top-1/2 -translate-y-1/2 rounded-full p-2.5 bg-black/70 hover:bg-black border border-white/15 text-zinc-100"
                  title="Previous (←)"
                >
                  <ArrowLeft size={16} />
                </button>
                <button
                  type="button"
                  onClick={() => setIndex((i) => (i + 1) % allItems.length)}
                  className="absolute right-3 top-1/2 -translate-y-1/2 rounded-full p-2.5 bg-black/70 hover:bg-black border border-white/15 text-zinc-100"
                  title="Next (→)"
                >
                  <ArrowRight size={16} />
                </button>
              </>
            )}
          </div>

          {allItems.length > 1 && (
            <div className="shrink-0 flex gap-2 overflow-x-auto pb-1 justify-center">
              {allItems.map((it, i) => (
                <button
                  key={it.id}
                  type="button"
                  onClick={() => {
                    setIndex(i);
                    setZoomed(false);
                  }}
                  className={`shrink-0 w-20 h-12 rounded-lg overflow-hidden border transition-all ${
                    i === index
                      ? "border-amber-400 ring-1 ring-amber-400/60"
                      : "border-white/10 opacity-60 hover:opacity-100"
                  }`}
                >
                  <img src={it.url} alt={it.title} className="w-full h-full object-cover" />
                </button>
              ))}
            </div>
          )}
        </div>
      )}

      {/* BODY: INTERACTIVE BEFORE / AFTER COMPARE STUDIO */}
      {mode === "compare" && (
        <div className="flex-1 min-h-0 flex flex-col gap-3 pt-3">
          {/* Controls Strip */}
          <div className="shrink-0 rounded-xl border border-white/10 bg-zinc-900/90 p-3 flex flex-wrap items-center justify-between gap-3 text-xs">
            <div className="flex flex-wrap items-center gap-2">
              <div className="flex items-center gap-1">
                <input
                  className="w-20 rounded bg-black/40 border border-white/10 px-2 py-1 text-[11px] text-zinc-100"
                  value={beforeLabel}
                  onChange={(e) => setBeforeLabel(e.target.value)}
                  title="Before label"
                />
                <select
                  className="rounded-lg bg-black/40 border border-white/10 px-2 py-1 text-[11px] text-zinc-100 max-w-[180px]"
                  value={beforeImg?.id ?? ""}
                  onChange={(e) => setBeforeId(e.target.value)}
                >
                  {allItems.map((it) => (
                    <option key={`b-${it.id}`} value={it.id}>
                      [{it.source}] {it.title}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  onClick={() => void pickLocalCompareImage("before")}
                  title="Load local Before image from PC"
                  className="rounded-lg p-1.5 border border-white/10 bg-white/[.05] hover:bg-white/[.12] text-zinc-300"
                >
                  <FolderOpen size={12} />
                </button>
              </div>

              <span className="text-zinc-500 font-semibold">vs</span>

              <div className="flex items-center gap-1">
                <input
                  className="w-20 rounded bg-black/40 border border-amber-400/30 px-2 py-1 text-[11px] text-amber-200"
                  value={afterLabel}
                  onChange={(e) => setAfterLabel(e.target.value)}
                  title="After label"
                />
                <select
                  className="rounded-lg bg-black/40 border border-white/10 px-2 py-1 text-[11px] text-zinc-100 max-w-[180px]"
                  value={afterImg?.id ?? ""}
                  onChange={(e) => setAfterId(e.target.value)}
                >
                  {allItems.map((it) => (
                    <option key={`a-${it.id}`} value={it.id}>
                      [{it.source}] {it.title}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  onClick={() => void pickLocalCompareImage("after")}
                  title="Load local After image from PC"
                  className="rounded-lg p-1.5 border border-white/10 bg-white/[.05] hover:bg-white/[.12] text-zinc-300"
                >
                  <FolderOpen size={12} />
                </button>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <div className="inline-flex rounded-lg border border-white/10 bg-black/40 p-0.5 text-[11px]">
                <button
                  type="button"
                  onClick={() => setCompareStyle("slider")}
                  className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-md ${
                    compareStyle === "slider"
                      ? "bg-amber-400/20 text-amber-200 font-medium"
                      : "text-zinc-400 hover:text-zinc-100"
                  }`}
                >
                  <SlidersHorizontal size={11} /> Wipe Slider
                </button>
                <button
                  type="button"
                  onClick={() => setCompareStyle("side")}
                  className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-md ${
                    compareStyle === "side"
                      ? "bg-amber-400/20 text-amber-200 font-medium"
                      : "text-zinc-400 hover:text-zinc-100"
                  }`}
                >
                  <Columns2 size={11} /> Side-by-Side
                </button>
                <button
                  type="button"
                  onClick={() => setCompareStyle("onion")}
                  className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-md ${
                    compareStyle === "onion"
                      ? "bg-amber-400/20 text-amber-200 font-medium"
                      : "text-zinc-400 hover:text-zinc-100"
                  }`}
                >
                  <Layers size={11} /> Onion Skin
                </button>
              </div>

              <button
                type="button"
                disabled={!beforeImg || !afterImg}
                onClick={() => void handleExportCompositePng()}
                className="inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-[11px] font-semibold bg-amber-400 hover:bg-amber-300 text-zinc-950 disabled:opacity-40"
              >
                <Download size={12} /> Export Side-by-Side PNG
              </button>
            </div>
          </div>

          {exportStatus && (
            <div className="shrink-0 text-center text-[11px] text-amber-200">
              {exportStatus}
            </div>
          )}

          {/* Compare Stage */}
          <div className="flex-1 min-h-0 flex flex-col items-center justify-center rounded-xl border border-white/10 bg-zinc-950/90 p-3 overflow-hidden">
            {!beforeImg || !afterImg ? (
              <div className="text-center space-y-2 text-xs text-zinc-400">
                <p>Select or browse two images above to compare them.</p>
                <div className="flex justify-center gap-2">
                  <button
                    type="button"
                    onClick={() => void pickLocalCompareImage("before")}
                    className="rounded-lg px-3 py-1.5 border border-white/10 bg-white/[.05] hover:bg-white/[.12]"
                  >
                    Browse Local Before Image
                  </button>
                  <button
                    type="button"
                    onClick={() => void pickLocalCompareImage("after")}
                    className="rounded-lg px-3 py-1.5 border border-white/10 bg-white/[.05] hover:bg-white/[.12]"
                  >
                    Browse Local After Image
                  </button>
                </div>
              </div>
            ) : compareStyle === "side" ? (
              <div className="grid md:grid-cols-2 gap-3 w-full h-full items-center">
                <div className="relative h-full flex items-center justify-center bg-black/50 rounded-lg overflow-hidden border border-white/10">
                  <span className="absolute top-2.5 left-2.5 z-10 px-2.5 py-1 rounded-md bg-black/75 border border-white/15 text-[11px] font-semibold text-zinc-100">
                    {beforeLabel || "Before"}
                  </span>
                  <img src={beforeImg.url} alt={beforeLabel} className="max-h-full max-w-full object-contain" />
                </div>
                <div className="relative h-full flex items-center justify-center bg-black/50 rounded-lg overflow-hidden border border-amber-400/25">
                  <span className="absolute top-2.5 left-2.5 z-10 px-2.5 py-1 rounded-md bg-amber-500/85 text-[11px] font-semibold text-zinc-950">
                    {afterLabel || "After"}
                  </span>
                  <img src={afterImg.url} alt={afterLabel} className="max-h-full max-w-full object-contain" />
                </div>
              </div>
            ) : compareStyle === "onion" ? (
              <div className="w-full h-full flex flex-col items-center gap-2 min-h-0">
                <div className="relative flex-1 min-h-0 w-full flex items-center justify-center overflow-hidden">
                  <img
                    src={beforeImg.url}
                    alt={beforeLabel}
                    className="max-h-full max-w-full object-contain select-none"
                  />
                  <img
                    src={afterImg.url}
                    alt={afterLabel}
                    style={{ opacity: onionPct / 100 }}
                    className="absolute inset-0 m-auto max-h-full max-w-full object-contain select-none pointer-events-none"
                  />
                </div>
                <label className="shrink-0 flex items-center gap-3 text-xs text-zinc-300">
                  <span>{beforeLabel}</span>
                  <input
                    type="range"
                    min={0}
                    max={100}
                    value={onionPct}
                    onChange={(e) => setOnionPct(Number(e.target.value))}
                    className="w-64 accent-amber-400"
                  />
                  <span className="text-amber-300">{afterLabel} ({onionPct}%)</span>
                </label>
              </div>
            ) : (
              /* Interactive Wipe Slider */
              <div
                ref={stageRef}
                onMouseDown={(e) => {
                  draggingRef.current = true;
                  updateSliderFromClientX(e.clientX);
                }}
                className="relative max-w-full max-h-full aspect-video w-full flex items-center justify-center overflow-hidden rounded-lg select-none cursor-ew-resize bg-black"
              >
                <img
                  src={afterImg.url}
                  alt={afterLabel}
                  draggable={false}
                  className="absolute inset-0 w-full h-full object-contain pointer-events-none"
                />
                <div
                  className="absolute inset-0 overflow-hidden pointer-events-none"
                  style={{ clipPath: `inset(0 ${100 - sliderPct}% 0 0)` }}
                >
                  <img
                    src={beforeImg.url}
                    alt={beforeLabel}
                    draggable={false}
                    className="w-full h-full object-contain"
                  />
                </div>
                {/* Labels */}
                <span className="absolute top-3 left-3 px-2.5 py-1 rounded-md bg-black/75 border border-white/15 text-[11px] font-semibold text-zinc-100 pointer-events-none">
                  {beforeLabel || "Before"}
                </span>
                <span className="absolute top-3 right-3 px-2.5 py-1 rounded-md bg-amber-400/90 text-[11px] font-semibold text-zinc-950 pointer-events-none">
                  {afterLabel || "After"}
                </span>
                {/* Divider Line & Handle */}
                <div
                  className="absolute top-0 bottom-0 w-0.5 bg-amber-400 shadow-[0_0_12px_rgba(251,191,36,0.8)] pointer-events-none"
                  style={{ left: `${sliderPct}%` }}
                >
                  <div className="absolute top-1/2 -translate-x-1/2 -translate-y-1/2 w-8 h-8 rounded-full bg-amber-400 text-zinc-950 flex items-center justify-center shadow-lg font-bold text-xs">
                    ⇄
                  </div>
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
    </dialog>,
    document.body
  );
}
