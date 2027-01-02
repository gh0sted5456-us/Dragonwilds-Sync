import { useCallback, useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { open as openDialog, save as saveDialog } from "@tauri-apps/plugin-dialog";
import { revealItemInDir } from "@tauri-apps/plugin-opener";
import {
  AlertCircle,
  CheckCircle2,
  Download,
  FolderOpen,
  Image as ImageIcon,
  ImagePlus,
  Loader2,
  RefreshCw,
  Sparkles,
  Trash2,
  Wand2,
  X,
} from "lucide-react";
import { formatBytes } from "../lib/tauri";

type ImageProvider = "gemini" | "openai" | "xai";

interface AiImageModelOption {
  id: string;
  label: string;
  supportsEdit: boolean;
}

interface AiGeneratedImage {
  id: string;
  filePath: string;
  fileName: string;
  mimeType: string;
  format: string;
  width: number;
  height: number;
  sizeBytes: number;
  provider: string;
  model: string;
  prompt: string;
  note?: string | null;
  sourceName?: string | null;
  createdAt: string;
  previewDataUrl: string;
}

const IMAGE_PROVIDERS: Record<
  ImageProvider,
  {
    label: string;
    short: string;
    defaultModel: string;
    presets: AiImageModelOption[];
  }
> = {
  gemini: {
    label: "Google Gemini / Imagen",
    short: "Gemini",
    defaultModel: "gemini-2.5-flash-image",
    presets: [
      { id: "gemini-2.5-flash-image", label: "Gemini 2.5 Flash Image (Generate & Edit)", supportsEdit: true },
      { id: "gemini-2.0-flash-preview-image-generation", label: "Gemini 2.0 Flash Image (Generate & Edit)", supportsEdit: true },
      { id: "imagen-3.0-generate-002", label: "Imagen 3 (High-Detail Text-to-Image)", supportsEdit: false },
    ],
  },
  openai: {
    label: "OpenAI Images",
    short: "OpenAI",
    defaultModel: "gpt-image-1",
    presets: [
      { id: "gpt-image-1", label: "GPT Image 1 (Generate & Edit)", supportsEdit: true },
      { id: "gpt-image-1-mini", label: "GPT Image 1 Mini (Fast)", supportsEdit: true },
      { id: "dall-e-3", label: "DALL-E 3 (Text-to-Image)", supportsEdit: false },
    ],
  },
  xai: {
    label: "xAI Grok Image",
    short: "Grok",
    defaultModel: "grok-2-image-1212",
    presets: [
      { id: "grok-2-image-1212", label: "Grok 2 Image (Text-to-Image)", supportsEdit: false },
    ],
  },
};

const ASPECT_OPTIONS = [
  { id: "16:9", label: "16:9 · Nexus Cover / Banner" },
  { id: "1:1", label: "1:1 · Mod Icon / CF Logo" },
  { id: "4:3", label: "4:3 · Gallery Screenshot" },
  { id: "9:16", label: "9:16 · Vertical Showcase" },
] as const;

const PROMPT_PRESETS = [
  {
    label: "Nexus Mod Cover",
    aspect: "16:9",
    prompt:
      "Cinematic medieval fantasy showcase banner for a RuneScape: Dragonwilds building mod, warm torchlit timber and stone architecture surrounded by misty pine forest at golden hour, crisp Unreal Engine 5 realism, no text, no watermarks.",
  },
  {
    label: "CurseForge Square Icon",
    aspect: "1:1",
    prompt:
      "Clean, bold fantasy RPG mod emblem icon on dark slate background, carved gilded oak crest and glowing arcane rune, centered composition, sharp silhouette readable at small sizes, no text.",
  },
  {
    label: "Clean Up & Enhance Screenshot",
    aspect: "16:9",
    prompt:
      "Remove all game HUD/UI overlays cleanly, enhance dramatic lighting, foliage depth, and wood/stone material clarity while preserving the exact building layout and geometry from the screenshot.",
  },
  {
    label: "Painted Concept Art",
    aspect: "16:9",
    prompt:
      "Restyle this screenshot into rich hand-painted fantasy concept art with warm atmospheric sunbeams and crisp architectural details, no text.",
  },
];

async function convertDataUrlFormat(
  dataUrl: string,
  target: "original" | "image/png" | "image/jpeg" | "image/webp"
): Promise<{ dataUrl: string; ext: string }> {
  if (target === "original") {
    const ext = dataUrl.startsWith("data:image/jpeg")
      ? "jpg"
      : dataUrl.startsWith("data:image/webp")
        ? "webp"
        : "png";
    return { dataUrl, ext };
  }
  const img = new Image();
  img.src = dataUrl;
  await new Promise<void>((resolve, reject) => {
    img.onload = () => resolve();
    img.onerror = () => reject(new Error("Could not decode image for format conversion."));
  });
  const canvas = document.createElement("canvas");
  canvas.width = img.naturalWidth || img.width;
  canvas.height = img.naturalHeight || img.height;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Canvas 2D unavailable.");
  if (target === "image/jpeg") {
    ctx.fillStyle = "#111218";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
  }
  ctx.drawImage(img, 0, 0);
  const quality = target === "image/png" ? undefined : 0.94;
  const converted = canvas.toDataURL(target, quality);
  const ext = target === "image/jpeg" ? "jpg" : target === "image/webp" ? "webp" : "png";
  return { dataUrl: converted, ext };
}

export function AiImageStudio({ activeModName }: { activeModName?: string | null }) {
  const [provider, setProvider] = useState<ImageProvider>("gemini");
  const [model, setModel] = useState<string>(IMAGE_PROVIDERS.gemini.defaultModel);
  const [customModelMode, setCustomModelMode] = useState(false);
  const [liveModels, setLiveModels] = useState<AiImageModelOption[]>([]);
  const [loadingModels, setLoadingModels] = useState(false);

  const [aspectRatio, setAspectRatio] = useState("16:9");
  const [fileLabel, setFileLabel] = useState(activeModName || "");
  const [prompt, setPrompt] = useState("");
  const [sourcePath, setSourcePath] = useState<string | null>(null);
  const [sourcePreview, setSourcePreview] = useState<string | null>(null);

  const [history, setHistory] = useState<AiGeneratedImage[]>([]);
  const [selected, setSelected] = useState<AiGeneratedImage | null>(null);
  const [exportFormat, setExportFormat] = useState<"original" | "image/png" | "image/jpeg" | "image/webp">("original");
  const [busy, setBusy] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const meta = IMAGE_PROVIDERS[provider];

  const loadHistory = useCallback(async () => {
    try {
      const items = await invoke<AiGeneratedImage[]>("ai_image_list_history");
      setHistory(items);
      setSelected((prev) => prev ?? items[0] ?? null);
    } catch {
      setHistory([]);
    }
  }, []);

  const fetchModels = useCallback(async (p: ImageProvider, notifyUser = false) => {
    setLoadingModels(true);
    try {
      const list = await invoke<AiImageModelOption[]>("ai_image_models", { provider: p });
      setLiveModels(list);
      if (notifyUser) {
        setNotice(
          list.length > 0
            ? `Loaded ${list.length} image model${list.length === 1 ? "" : "s"} accessible with your ${IMAGE_PROVIDERS[p].short} key.`
            : `No dedicated image models listed for ${IMAGE_PROVIDERS[p].short}. Use a preset or custom model ID.`
        );
      }
    } catch (e) {
      setLiveModels([]);
      if (notifyUser) setError(String(e));
    } finally {
      setLoadingModels(false);
    }
  }, []);

  useEffect(() => {
    void loadHistory();
  }, [loadHistory]);

  useEffect(() => {
    void fetchModels(provider, false);
  }, [provider, fetchModels]);

  const switchProvider = (next: ImageProvider) => {
    setProvider(next);
    setModel(IMAGE_PROVIDERS[next].defaultModel);
    setCustomModelMode(false);
    setError(null);
  };

  const pickSourceScreenshot = async () => {
    const picked = await openDialog({
      multiple: false,
      title: "Select screenshot or artwork to edit",
      filters: [{ name: "Images", extensions: ["png", "jpg", "jpeg", "webp"] }],
    });
    if (typeof picked !== "string") return;
    setError(null);
    try {
      const preview = await invoke<string>("ai_image_read_preview", { path: picked });
      setSourcePath(picked);
      setSourcePreview(preview);
    } catch (e) {
      setError(String(e));
    }
  };

  const handleGenerate = async () => {
    if (!prompt.trim() || busy) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const created = await invoke<AiGeneratedImage>("ai_image_generate", {
        request: {
          provider,
          model: model.trim(),
          prompt: prompt.trim(),
          aspectRatio,
          sourceImagePath: sourcePath,
          fileLabel: fileLabel.trim() || activeModName || null,
        },
      });
      setSelected(created);
      setHistory((prev) => [created, ...prev.filter((x) => x.id !== created.id)]);
      setNotice(
        `Saved ${created.fileName} (${created.format}${created.width ? ` · ${created.width}×${created.height}` : ""} · ${formatBytes(created.sizeBytes)}) in Sync's AI Images folder.`
      );
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  };

  const handleSaveAs = async (item: AiGeneratedImage) => {
    setSaving(true);
    setError(null);
    try {
      const { dataUrl, ext } = await convertDataUrlFormat(item.previewDataUrl, exportFormat);
      const baseName = item.fileName.replace(/\.[^.]+$/, "");
      const dest = await saveDialog({
        title: "Save AI Image As",
        defaultPath: `${baseName}.${ext}`,
        filters: [
          { name: `${ext.toUpperCase()} Image`, extensions: [ext] },
          { name: "All Images", extensions: ["png", "jpg", "webp"] },
        ],
      });
      if (!dest) return;
      const savedPath = await invoke<string>("ai_image_save_file", {
        destination: dest,
        base64Data: dataUrl,
      });
      setNotice(`Saved verified ${ext.toUpperCase()} image to ${savedPath}`);
    } catch (e) {
      setError(String(e));
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async (item: AiGeneratedImage) => {
    try {
      await invoke("ai_image_delete", { fileName: item.fileName });
      const next = history.filter((x) => x.id !== item.id);
      setHistory(next);
      if (selected?.id === item.id) setSelected(next[0] ?? null);
    } catch (e) {
      setError(String(e));
    }
  };

  const allModelIds = new Set([
    ...liveModels.map((m) => m.id),
    ...meta.presets.map((m) => m.id),
  ]);

  return (
    <div className="flex-1 min-h-0 grid lg:grid-cols-[270px_minmax(0,1fr)] gap-3 overflow-hidden">
      {/* LEFT RAIL: Saved Gallery History */}
      <aside className="min-h-0 flex flex-col rounded-xl border border-white/10 bg-zinc-900/75 p-3 gap-2.5 overflow-hidden">
        <div className="flex items-center justify-between gap-2 shrink-0">
          <span className="text-[11px] font-semibold uppercase tracking-wider text-zinc-400 flex items-center gap-1.5">
            <ImageIcon size={12} className="text-amber-300" />
            Saved Art ({history.length})
          </span>
          <button
            type="button"
            title="Open Sync's AI Images folder"
            onClick={() => void invoke("ai_image_open_folder")}
            className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11px] border border-white/10 bg-white/[.04] hover:bg-white/[.1] text-zinc-300"
          >
            <FolderOpen size={11} /> Folder
          </button>
        </div>

        <div className="flex-1 min-h-0 overflow-y-auto space-y-2 pr-0.5">
          {history.length === 0 ? (
            <div className="rounded-lg border border-dashed border-white/10 p-4 text-center text-[11px] text-zinc-500">
              Generated mod covers, icons, and edited screenshots are auto-saved here with verified file headers.
            </div>
          ) : (
            history.map((item) => (
              <div
                key={item.id}
                className={`group rounded-lg border overflow-hidden transition-colors cursor-pointer ${
                  selected?.id === item.id
                    ? "border-amber-400/50 bg-amber-400/10"
                    : "border-white/10 bg-black/30 hover:border-white/25"
                }`}
                onClick={() => setSelected(item)}
              >
                <div className="relative h-24 bg-zinc-950">
                  <img
                    src={item.previewDataUrl}
                    alt={item.fileName}
                    className="w-full h-full object-cover"
                  />
                  <button
                    type="button"
                    title="Delete from history"
                    onClick={(e) => {
                      e.stopPropagation();
                      void handleDelete(item);
                    }}
                    className="opacity-0 group-hover:opacity-100 absolute top-1.5 right-1.5 p-1 rounded bg-black/75 text-zinc-300 hover:text-rose-300"
                  >
                    <Trash2 size={11} />
                  </button>
                  <span className="absolute bottom-1 left-1 px-1.5 py-0.2 rounded bg-black/75 text-[9.5px] font-mono text-zinc-200">
                    {item.format}
                    {item.width ? ` · ${item.width}×${item.height}` : ""}
                  </span>
                </div>
                <div className="p-2 space-y-0.5">
                  <div className="text-[11px] font-medium text-zinc-100 truncate">
                    {item.fileName}
                  </div>
                  <div className="text-[10px] text-zinc-400 truncate">
                    {item.prompt}
                  </div>
                </div>
              </div>
            ))
          )}
        </div>
      </aside>

      {/* RIGHT MAIN: Generator / Screenshot Editor + Verified Preview & Export */}
      <section className="min-h-0 flex flex-col gap-3 overflow-y-auto pr-0.5">
        {notice && (
          <div className="shrink-0 rounded-lg border border-emerald-400/30 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-200 flex items-center gap-1.5">
            <CheckCircle2 size={14} className="shrink-0" />
            <span className="break-all">{notice}</span>
          </div>
        )}
        {error && (
          <div className="shrink-0 rounded-lg border border-rose-400/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-200 flex items-center gap-1.5">
            <AlertCircle size={14} className="shrink-0" />
            <span>{error}</span>
          </div>
        )}

        {/* Controls Card */}
        <div className="rounded-xl border border-white/10 bg-zinc-900/75 p-4 space-y-3">
          <div className="flex flex-wrap items-center gap-2">
            <select
              value={provider}
              onChange={(e) => switchProvider(e.target.value as ImageProvider)}
              className="rounded-lg bg-black/40 border border-white/10 px-2.5 py-1.5 text-xs text-zinc-100"
            >
              {(Object.keys(IMAGE_PROVIDERS) as ImageProvider[]).map((p) => (
                <option key={p} value={p}>
                  {IMAGE_PROVIDERS[p].label}
                </option>
              ))}
            </select>

            {customModelMode ? (
              <div className="flex items-center gap-1">
                <input
                  autoFocus
                  spellCheck={false}
                  value={model}
                  onChange={(e) => setModel(e.target.value)}
                  placeholder="Exact image model ID…"
                  className="rounded-lg bg-black/40 border border-amber-400/50 px-2.5 py-1.5 text-xs font-mono text-zinc-100 w-56"
                />
                <button
                  type="button"
                  onClick={() => setCustomModelMode(false)}
                  className="rounded-lg px-2 py-1.5 text-[11px] border border-white/10 bg-white/[.05] text-zinc-300"
                >
                  List
                </button>
              </div>
            ) : (
              <select
                value={allModelIds.has(model) ? model : "__custom_current__"}
                onChange={(e) => {
                  if (e.target.value === "__custom_edit__") setCustomModelMode(true);
                  else if (e.target.value !== "__custom_current__") setModel(e.target.value);
                }}
                className="rounded-lg bg-black/40 border border-white/10 px-2.5 py-1.5 text-xs text-zinc-100 max-w-[280px]"
              >
                {liveModels.length > 0 && (
                  <optgroup label={`Your ${meta.short} Key (${liveModels.length} live)`}>
                    {liveModels.map((m) => (
                      <option key={`live-${m.id}`} value={m.id}>
                        {m.label}
                      </option>
                    ))}
                  </optgroup>
                )}
                <optgroup label="Recommended Image Models">
                  {meta.presets
                    .filter((p) => !liveModels.some((l) => l.id === p.id))
                    .map((p) => (
                      <option key={`pre-${p.id}`} value={p.id}>
                        {p.label}
                      </option>
                    ))}
                </optgroup>
                {!allModelIds.has(model) && model && (
                  <option value="__custom_current__">Custom: {model}</option>
                )}
                <option value="__custom_edit__">✎ Type custom image model ID…</option>
              </select>
            )}

            <button
              type="button"
              title="Refresh image models available on your API key"
              disabled={loadingModels}
              onClick={() => void fetchModels(provider, true)}
              className="rounded-lg p-1.5 border border-white/10 bg-black/40 hover:bg-white/10 text-zinc-300"
            >
              <RefreshCw size={13} className={loadingModels ? "animate-spin" : ""} />
            </button>

            <select
              value={aspectRatio}
              onChange={(e) => setAspectRatio(e.target.value)}
              className="rounded-lg bg-black/40 border border-white/10 px-2.5 py-1.5 text-xs text-zinc-100"
            >
              {ASPECT_OPTIONS.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.label}
                </option>
              ))}
            </select>

            <input
              value={fileLabel}
              onChange={(e) => setFileLabel(e.target.value)}
              placeholder="Filename label (e.g. greenhouse-cover)"
              className="flex-1 min-w-[160px] rounded-lg bg-black/40 border border-white/10 px-2.5 py-1.5 text-xs text-zinc-100 placeholder:text-zinc-500"
            />
          </div>

          {/* Optional Source Screenshot for Editing */}
          <div className="flex flex-wrap items-center gap-3 rounded-lg border border-white/10 bg-black/30 px-3 py-2">
            {sourcePreview ? (
              <>
                <img
                  src={sourcePreview}
                  alt="Source screenshot"
                  className="w-16 h-11 rounded object-cover border border-amber-400/40 shrink-0"
                />
                <div className="flex-1 min-w-0">
                  <div className="text-[11px] font-semibold text-amber-200">
                    Edit Mode · Using Source Screenshot
                  </div>
                  <div className="text-[10.5px] text-zinc-400 truncate">{sourcePath}</div>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setSourcePath(null);
                    setSourcePreview(null);
                  }}
                  className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11px] border border-white/10 bg-white/[.05] hover:bg-white/[.12] text-zinc-300"
                >
                  <X size={11} /> Clear
                </button>
              </>
            ) : (
              <>
                <div className="flex-1 text-[11px] text-zinc-400">
                  <strong className="text-zinc-200">Generate from scratch</strong> or attach an existing screenshot to edit, clean up HUD, or restyle.
                </div>
                <button
                  type="button"
                  onClick={() => void pickSourceScreenshot()}
                  className="inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium border border-white/10 bg-white/[.05] hover:bg-white/[.12] text-zinc-100"
                >
                  <ImagePlus size={13} /> Attach Screenshot to Edit…
                </button>
              </>
            )}
          </div>

          {/* Quick Prompt Presets */}
          <div className="flex flex-wrap items-center gap-1.5">
            {PROMPT_PRESETS.map((p) => (
              <button
                key={p.label}
                type="button"
                onClick={() => {
                  setPrompt(p.prompt);
                  setAspectRatio(p.aspect);
                }}
                className="inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[11px] border border-white/10 bg-white/[.04] hover:border-amber-400/40 hover:text-amber-200 text-zinc-300 transition-colors"
              >
                <Wand2 size={10} /> {p.label}
              </button>
            ))}
          </div>

          {/* Prompt + Generate Button */}
          <div className="flex items-end gap-2">
            <textarea
              rows={3}
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
              placeholder={
                sourcePath
                  ? "Describe how to edit or restyle this screenshot (e.g. remove HUD, enhance lighting, frame as Nexus banner)…"
                  : "Describe the mod cover, icon, banner, or art you want to generate…"
              }
              className="flex-1 rounded-xl bg-zinc-950/90 border border-white/10 px-3 py-2 text-xs text-zinc-100 placeholder:text-zinc-500 focus:outline-none focus:border-amber-400/50 resize-none"
            />
            <button
              type="button"
              disabled={busy || !prompt.trim()}
              onClick={() => void handleGenerate()}
              className="inline-flex items-center gap-1.5 rounded-xl px-4 py-2.5 text-xs font-semibold bg-amber-400 hover:bg-amber-300 text-zinc-950 disabled:opacity-40 shrink-0 transition-colors"
            >
              {busy ? <Loader2 size={14} className="animate-spin" /> : <Sparkles size={14} />}
              {busy ? "Generating…" : sourcePath ? "Edit Image" : "Generate Art"}
            </button>
          </div>
        </div>

        {/* Active Preview & Verified Save-As Bar */}
        {selected && (
          <div className="rounded-xl border border-white/10 bg-zinc-900/75 p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="min-w-0">
                <div className="text-xs font-semibold text-zinc-100 truncate">
                  {selected.fileName}
                </div>
                <div className="text-[11px] text-zinc-400">
                  {selected.format}
                  {selected.width ? ` · ${selected.width}×${selected.height}px` : ""} ·{" "}
                  {formatBytes(selected.sizeBytes)} · {selected.provider} / {selected.model}
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-1.5">
                <select
                  value={exportFormat}
                  onChange={(e) =>
                    setExportFormat(
                      e.target.value as "original" | "image/png" | "image/jpeg" | "image/webp"
                    )
                  }
                  className="rounded-lg bg-black/40 border border-white/10 px-2 py-1.5 text-[11px] text-zinc-200"
                  title="Choose output format for Save As"
                >
                  <option value="original">Keep Original ({selected.format})</option>
                  <option value="image/png">Convert → PNG (Lossless)</option>
                  <option value="image/jpeg">Convert → JPEG (94%)</option>
                  <option value="image/webp">Convert → WebP (Compact)</option>
                </select>
                <button
                  type="button"
                  disabled={saving}
                  onClick={() => void handleSaveAs(selected)}
                  className="inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold bg-amber-400 hover:bg-amber-300 text-zinc-950 disabled:opacity-40"
                >
                  <Download size={12} /> Save As…
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setSourcePath(selected.filePath);
                    setSourcePreview(selected.previewDataUrl);
                    setNotice("Loaded image as edit source — describe your next refinement above.");
                  }}
                  className="inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-xs border border-white/10 bg-white/[.05] hover:bg-white/[.12] text-zinc-200"
                >
                  <Wand2 size={12} /> Edit Further
                </button>
                <button
                  type="button"
                  onClick={() => void revealItemInDir(selected.filePath).catch(() => {})}
                  className="inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-xs border border-white/10 bg-white/[.05] hover:bg-white/[.12] text-zinc-200"
                >
                  <FolderOpen size={12} /> Show File
                </button>
              </div>
            </div>

            <div className="rounded-xl border border-white/10 bg-zinc-950/90 p-2 flex items-center justify-center max-h-[420px] overflow-hidden">
              <img
                src={selected.previewDataUrl}
                alt={selected.fileName}
                className="max-h-[400px] max-w-full object-contain rounded-lg"
              />
            </div>

            {selected.note && (
              <p className="text-[11px] text-zinc-400 italic">{selected.note}</p>
            )}
          </div>
        )}
      </section>
    </div>
  );
}
