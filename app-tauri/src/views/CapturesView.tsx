import { useEffect, useRef, useState } from "react";
import { convertFileSrc, invoke } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";
import { safeStorageGet } from "../lib/storage";
import { useTauriEvent } from "../lib/useTauriEvent";
import { SaveButton } from "../components/SaveButton";
import { confirm } from "../components/ConfirmationDialog";
import { revealItemInDir } from "@tauri-apps/plugin-opener";
import { fileActions, useItemMenu } from "../components/ItemMenu";
import { Trash2, Camera, Film, Image, Pencil, RotateCw, Share2, Upload } from "lucide-react";
import { exportClip, exportGif, selectedRanges } from "../lib/clipExport";
import { formatBytes } from "../lib/tauri";
import type { CaptureConfig } from "../components/CaptureSettings";

interface Capture {
  name: string;
  path: string;
  bytes: number;
  modified: number;
  video: boolean;
}

interface Props {
  onBackground: (name: string) => Promise<void>;
}

function displayName(name: string) {
  return name.replace(/^[a-f0-9]{16}-/, "");
}

function stem(name: string) {
  return displayName(name).replace(/\.[^.]+$/, "");
}

function FileType({name}: {name: string}) {
  const extension = name.split(".").pop()?.toUpperCase() ?? "";
  const colors = extension === "GIF" ? "border-violet-300/25 bg-violet-400/10 text-violet-200"
    : ["MP4", "WEBM", "MOV", "M4V"].includes(extension)
      ? "border-sky-300/25 bg-sky-400/10 text-sky-200"
      : "border-emerald-300/25 bg-emerald-400/10 text-emerald-200";
  return (
    <span data-file-type={extension} className={`inline-flex shrink-0 items-center rounded-full border px-1.5 py-0.5 text-[10px] font-semibold leading-none tracking-wide ${colors}`}>
      {extension}
    </span>
  );
}

function editImage(image: HTMLImageElement, rotation: number, crop: boolean) {
  const canvas = document.createElement("canvas");
  const swapped = rotation % 180 !== 0;
  const width = swapped ? image.naturalHeight : image.naturalWidth;
  const height = swapped ? image.naturalWidth : image.naturalHeight;
  canvas.width = crop ? Math.min(width, height * 16 / 9) : width;
  canvas.height = crop ? Math.min(height, width * 9 / 16) : height;
  const context = canvas.getContext("2d");
  if (!context) throw Error("Image editing is unavailable.");
  context.translate(canvas.width / 2, canvas.height / 2);
  context.rotate(rotation * Math.PI / 180);
  context.drawImage(image, -image.naturalWidth / 2, -image.naturalHeight / 2);
  return canvas;
}

export function CapturesView({onBackground}: Props) {
  const itemMenu = useItemMenu();
  const [removed, setRemoved] = useState("");
  const renamePath = useRef("");
  const [items, setItems] = useState<Capture[]>([]);
  const [selected, setSelected] = useState("");
  const [config, setConfig] = useState<CaptureConfig>();
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [rotation, setRotation] = useState(0);
  const [crop, setCrop] = useState(false);
  const [start, setStart] = useState(0);
  const [end, setEnd] = useState(0);
  const [mute, setMute] = useState(false);
  const [cut, setCut] = useState(false);
  const [target, setTarget] = useState(8);
  const [draft, setDraft] = useState<string | null>(null);
  const [exportName, setExportName] = useState("");
  const image = useRef<HTMLImageElement>(null);
  const video = useRef<HTMLVideoElement>(null);
  const preview = useRef<HTMLDivElement>(null);
  const current = items.find(item => item.name === selected) ?? items[0];

  const animated = current?.name.toLowerCase().endsWith(".gif");
  const playhead = () => Math.floor((video.current?.currentTime ?? 0) * 100) / 100;

  const refreshSeq = useRef(0);
  const mounted = useRef(true);
  const busyRef = useRef(false);
  const exportAbort = useRef<AbortController | null>(null);

  async function refresh() {
    const seq = ++refreshSeq.current;
    const files = await invoke<Capture[]>("list_captures");
    if (!mounted.current || seq !== refreshSeq.current) return;
    setItems(files);
    setSelected(name => files.find(item => item.name === name)?.name ?? files[0]?.name ?? "");
  }

  useEffect(() => {
    mounted.current = true;
    void refresh().catch(error => { if (mounted.current) setMessage(String(error)); });
    invoke<CaptureConfig>("capture_settings")
      .then(v => { if (mounted.current) setConfig(v); })
      .catch(error => { if (mounted.current) setMessage(String(error)); });
    return () => {
      mounted.current = false;
      ++refreshSeq.current;
      exportAbort.current?.abort();
    };
  }, []);

  useTauriEvent("captures-added", () => {
    void refresh().catch(error => { if (mounted.current) setMessage(String(error)); });
  });

  useEffect(() => {
    setDraft(current && renamePath.current === current.path ? stem(current.name) : null);
    renamePath.current = "";
    setExportName("");
  }, [current?.path]);

  async function renameCapture() {
    if (draft === null || !current) return;
    video.current?.pause();
    const next = await invoke<string>("rename_capture", { name: current.name, newName: draft });
    await refresh();
    setSelected(next);
    setDraft(null);
    if (safeStorageGet("dw_capture_background") === current.name) await onBackground(next);
    setMessage(`Renamed to ${displayName(next)}.`);
  }

  function redraw() {
    if (!preview.current || !image.current?.naturalWidth) return;
    const canvas = editImage(image.current, rotation, crop);
    canvas.className = "block max-h-[46vh] max-w-full object-contain";
    preview.current.replaceChildren(canvas);
  }

  useEffect(() => { redraw(); }, [rotation, crop]);

  async function perform(task: () => Promise<void>) {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setRemoved("");
    setMessage("");
    try { await task(); } catch (error) { if (mounted.current) setMessage(String(error)); }
    finally {
      busyRef.current = false;
      if (mounted.current) setBusy(false);
    }
  }

  async function importFiles() {
    const paths = await open({ multiple:true, filters:[{name:"Screenshots and clips", extensions:["png","jpg","jpeg","webp","gif","mp4","webm","mov","m4v"]}] });
    if (!paths) return;
    const count = await invoke<number>("import_captures", {paths});
    await refresh();
    setMessage(`Imported ${count} new capture(s).`);
  }

  async function saveEdit(gif = false) {
    let blob: Blob;
    if (current.video && video.current) {
      setMessage("Exporting in real time. Keep this clip open until it finishes.");
      const ranges = selectedRanges(video.current.duration, start, end, cut);
      const controller = new AbortController();
      exportAbort.current = controller;
      try {
        blob = gif
          ? await exportGif(video.current, ranges, target, msg => { if (mounted.current) setMessage(msg); }, controller.signal)
          : await exportClip(video.current, ranges, mute, controller.signal);
      } finally {
        if (exportAbort.current === controller) exportAbort.current = null;
      }
    } else if (image.current?.naturalWidth) {
      const canvas = editImage(image.current, rotation, crop);
      blob = await new Promise<Blob>((resolve, reject) => canvas.toBlob(
        file => file ? resolve(file) : reject(Error("Could not save image.")), "image/png"));
    } else return;
    const requested = exportName.trim().replace(/\.(webm|mp4|m4v|mov|gif)$/i, "");
    if (exportName.trim() && !requested.trim()) throw Error("Enter a name before the extension.");
    const headers = requested ? { "x-capture-name": new URLSearchParams({name: requested}).toString() } : undefined;
    const name = await invoke<string>("save_capture_edit", await blob.arrayBuffer(), headers ? {headers} : undefined);
    await refresh();
    setRotation(0);
    setCrop(false);
    setSelected(name);
    setMessage(`Saved a new copy · ${blob.type.split("/")[1].toUpperCase()} · ${formatBytes(blob.size)}`);
  }

  function selectCapture(item: Capture, rename = false) {
    video.current?.pause();
    if (current?.path === item.path) setDraft(rename ? stem(item.name) : null);
    else renamePath.current = rename ? item.path : "";
    setSelected(item.name); setCrop(false); setRotation(0); setMessage("");
  }

  async function removeCapture(item: Capture) {
    if (safeStorageGet("dw_capture_background") === item.name) {
      setMessage("Choose another launcher background before removing this image.");
      return;
    }
    if (!await confirm("Move “" + displayName(item.name) + "” to Recently Deleted in its capture folder? You can move it back in File Explorer.\n\n" + item.path,
      {title:"Remove capture?",kind:"warning",okLabel:"Move",cancelLabel:"Cancel"})) return;
    video.current?.pause();
    const moved = await invoke<string>("remove_capture", {capture:item});
    setRemoved(moved);
    await refresh();
    setMessage("Moved to Recently Deleted.");
  }

  async function share(target: "drive" | "discord", item = current) {
    const destination = target === "drive" ? config?.preferences.drive : "your linked Discord channel";
    if (!await confirm(`Send ${displayName(item.name)} to ${destination}?`, {title:"Share capture",okLabel:"Share"})) return;
    await invoke("share_capture", {name:item.name, target});
    setMessage(target === "drive" ? "Copied to the sharing folder." : "Sent to Discord.");
  }

  return (
    <div className="capture-view mx-auto max-w-6xl space-y-4">
      <header className="flex items-center justify-between">
        <h1 className="text-xl font-semibold">Captures</h1>
        <button type="button" disabled={busy} onClick={() => perform(importFiles)}><Upload size={15}/>Import files</button>
      </header>
      {config && <div className="flex flex-wrap items-center gap-x-5 gap-y-2 rounded-lg border border-white/10 bg-zinc-950/60 px-3 py-2.5 text-xs text-zinc-400">
        {config.preferences.gameCapture ? <>
          <span className="text-emerald-300">Game capture enabled</span>
          <span>Screenshot <kbd className="text-zinc-100">Ctrl + Shift + F10</kbd></span>
          <span>Record / stop <kbd className="text-zinc-100">Ctrl + Shift + F11</kbd></span>
        </> : <span>Enable in-game shortcuts in Settings → Captures &amp; sharing.</span>}
      </div>}
      {message && <p role="status" className="rounded-lg bg-white/5 p-3 text-sm text-amber-100">{message}
        {removed && <button type="button" className="ml-3" onClick={()=>revealItemInDir(removed).catch(e=>setMessage(String(e)))}>Show in folder</button>}
      </p>}
      {!current ? (
        <div className="space-y-2 rounded-xl border border-white/10 bg-zinc-900/60 px-5 py-14 text-center text-sm text-zinc-300">
          <Camera className="mx-auto mb-3 text-amber-300" />
          <h2 className="font-semibold text-white">Your screenshots and clips</h2>
          <p>Import files or choose automatic collection in Settings → Captures &amp; sharing.</p>
        </div>
      ) : (
        <div className="grid gap-4 md:grid-cols-[minmax(190px,26%)_minmax(0,1fr)]">
          <nav aria-label="Captured media" className="max-h-[68vh] space-y-1 overflow-y-auto rounded-xl border border-white/10 bg-zinc-950/60 p-2">
            {items.map(item => (
              <button key={item.name} type="button" disabled={busy}
                {...itemMenu(displayName(item.name), [
                  {label:"Open in editor", icon:item.video?Film:Image, disabled:busy, run:()=>selectCapture(item)},
                  {label:"Rename…", icon:Pencil, disabled:busy,run:()=>selectCapture(item,true)},
                  !item.video && {label:"Use as background",icon:Image,disabled:busy,run:()=>perform(async()=>{
                    await onBackground(item.name); setMessage("Launcher background updated.");
                  })},
                  !!config?.preferences.drive && {label:"Copy to cloud folder…",icon:Share2,disabled:busy,run:()=>perform(()=>share("drive",item))},
                  !!config?.discord && {label:"Send to Discord…",icon:Share2,disabled:busy,run:()=>perform(()=>share("discord",item))},
                  ...fileActions(item.path),
                  {label:"Move to Recently Deleted…",icon:Trash2,danger:true,disabled:busy,run:()=>perform(()=>removeCapture(item))},
                ])}
                aria-pressed={item.name === current.name} title={item.path}
                className="w-full text-left" onClick={() => selectCapture(item)}>
                {item.video ? <Film className="shrink-0" size={16}/> : <Image className="shrink-0" size={16}/>}
                <span className="min-w-0 flex-1">
                  <span className="flex items-center justify-between gap-2">
                    <span className="truncate">{stem(item.name)}</span>
                    <FileType name={item.name} />
                  </span>
                  <span className="text-[11px] text-zinc-400">{new Date(item.modified*1000).toLocaleDateString()} · {formatBytes(item.bytes)}</span>
                </span>
              </button>
            ))}
          </nav>
          <section className="min-w-0 space-y-3 rounded-xl border border-white/10 bg-zinc-900/75 p-4">
            <form className="flex min-w-0 items-center gap-2 text-xs" onSubmit={event => {
              event.preventDefault();
              if (draft !== null && draft.trim() && !busy) void perform(renameCapture);
            }}>
              {draft === null ? (
                <>
                  <h2 className="truncate text-sm font-semibold text-zinc-100" title={current.path}>{stem(current.name)}</h2>
                  <FileType name={current.name} />
                  <button type="button" disabled={busy} className="ml-auto" onClick={() => {
                    video.current?.pause();
                    setMessage("");
                    setDraft(stem(current.name));
                  }}><Pencil size={13}/>Rename</button>
                </>
              ) : (
                <>
                  <input autoFocus type="text" aria-label="Capture name" maxLength={120} value={draft}
                    className="min-w-0 flex-1 rounded-md border border-amber-400/40 bg-black/40 px-2 py-2"
                    onFocus={event => event.currentTarget.select()} onChange={event => setDraft(event.target.value)}
                    onKeyDown={event => { if (event.key === "Escape") setDraft(null); }} />
                  <FileType name={current.name} />
                  <SaveButton type="submit" disabled={busy || !draft.trim()}>Save name</SaveButton>
                  <button type="button" disabled={busy} onClick={() => setDraft(null)}>Cancel</button>
                </>
              )}
            </form>
            <div key={current.path} className="grid min-h-40 place-items-center overflow-hidden rounded-lg bg-black/75">
              {current.video ? (
                <video ref={video} controls={!busy} crossOrigin="anonymous" src={convertFileSrc(current.path)}
                  className="max-h-[36vh] w-full" onLoadedMetadata={event => {
                    setStart(0);
                    setCut(false);
                    setMute(false);
                    const duration = event.currentTarget.duration;
                    setEnd(Number.isFinite(duration) ? Math.round(duration * 100)/100 : 0);
                  }} onDurationChange={event => {
                    // MediaRecorder clips can initially report an infinite duration.
                    const duration = event.currentTarget.duration;
                    if (Number.isFinite(duration)) setEnd(value => value || Math.round(duration * 100)/100);
                  }} onError={() => setMessage("This clip could not be decoded by Windows.")} />
              ) : animated ? (
                <img alt={current.name} className="max-h-[46vh] max-w-full object-contain" src={convertFileSrc(current.path)} />
              ) : (
                <>
                  <img ref={image} alt="" className="hidden" crossOrigin="anonymous" src={convertFileSrc(current.path)} onLoad={redraw}
                    onError={() => setMessage("Could not load the selected screenshot.")} />
                  <div ref={preview} className="grid max-w-full place-items-center"/>
                </>
              )}
            </div>
            {current.video ? (
              <fieldset disabled={busy || draft !== null} className="space-y-3 text-xs">
                <div className="flex flex-wrap items-center gap-2">
                  <button type="button" aria-pressed={!cut} onClick={() => setCut(false)}>Keep selection</button>
                  <button type="button" aria-pressed={cut} onClick={() => setCut(true)}>Cut selection</button>
                  <span className="text-zinc-400">{cut ? "Remove this section and join the rest." : "Save only the selected section."}</span>
                </div>
                <div className="flex flex-wrap items-center gap-3">
                  <label>Start (s) <input type="number" min="0" step="0.01" value={start} onChange={event => setStart(Number(event.target.value))}/></label>
                  <button type="button" onClick={() => setStart(playhead())}>Start here</button>
                  <label>End (s) <input type="number" min="0" step="0.01" value={end} onChange={event => setEnd(Number(event.target.value))}/></label>
                  <button type="button" onClick={() => setEnd(playhead())}>End here</button>
                </div>
                <label className="flex items-center gap-2 border-t border-white/10 pt-3 text-zinc-300">
                  Export name
                  <input type="text" className="min-w-0 flex-1 rounded-md border border-white/15 bg-black/40 px-2 py-1.5"
                    placeholder="Automatic name with date and time" maxLength={120} value={exportName}
                    onChange={event => setExportName(event.target.value)} />
                </label>
                <div className="flex flex-wrap items-center gap-3">
                  <label className="flex items-center gap-2"><input type="checkbox" checked={mute} onChange={event => setMute(event.target.checked)}/>Mute audio</label>
                  <SaveButton disabled={busy || draft !== null} onClick={() => perform(() => saveEdit())} aria-label="Save WebM copy">Save clip <FileType name="WEBM" /></SaveButton>
                  <label>GIF limit (MiB) <input type="number" min="0.1" max="50" step="0.1" value={target} onChange={event => setTarget(Number(event.target.value))}/></label>
                  <SaveButton shortcut={false} onClick={() => perform(() => saveEdit(true))} aria-label="Export GIF">Save <FileType name="GIF" /></SaveButton>
                </div>
                <p className="text-zinc-400">GIFs loop silently. Sync adjusts resolution and frame rate to fit the limit. Select up to 2 minutes.</p>
              </fieldset>
            ) : !animated && (
              <fieldset disabled={busy} className="flex flex-wrap items-center gap-2 text-xs">
                <button type="button" onClick={() => setRotation((rotation+90)%360)}><RotateCw size={14}/> Rotate</button>
                <button type="button" aria-pressed={crop} onClick={() => setCrop(!crop)}>Crop to 16∶9</button>
                <SaveButton disabled={busy || draft !== null} onClick={() => perform(() => saveEdit())}>Save edited copy</SaveButton>
              </fieldset>
            )}
            <fieldset disabled={busy} className="flex flex-wrap items-center gap-2 border-t border-white/10 pt-3">
              {!current.video && <button type="button" onClick={() => perform(async () => {
                await onBackground(current.name); setMessage("Launcher background updated.");
              })}><Image size={15}/>Use as background</button>}
              {config?.preferences.drive && <button type="button" onClick={() => perform(() => share("drive"))}><Share2 size={14}/>Copy to cloud folder</button>}
              {config?.discord && <button type="button" onClick={() => perform(() => share("discord"))}><Share2 size={14}/>Send to Discord</button>}
              {!config?.preferences.drive && !config?.discord && <span className="text-xs text-zinc-400">Link a cloud folder or Discord channel in Settings → Captures &amp; sharing.</span>}
            </fieldset>
          </section>
        </div>
      )}
    </div>
  );
}
