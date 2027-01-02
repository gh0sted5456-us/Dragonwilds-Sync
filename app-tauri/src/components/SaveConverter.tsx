import { useEffect, useState } from "react";
import { localDataDir, join } from "@tauri-apps/api/path";
import { open } from "@tauri-apps/plugin-dialog";
import { revealItemInDir } from "@tauri-apps/plugin-opener";
import { ModeIcon, SaveType } from "./SaveType";
import { ArrowRight, Check, FolderOpen, Server } from "lucide-react";
import { SaveButton } from "./SaveButton";
import { confirm } from "./ConfirmationDialog";
import { api, formatBytes } from "../lib/tauri";
import type { DiscoveredSaveFile, GameInstallation, SaveConversionResult, SavePlayTypeInfo, ServerWorldRecord } from "../types";

const modes = ["Standard", "Hard", "Creative", "Custom"] as const;
type Mode = typeof modes[number];
type Action = "type" | "store" | "server";
const field = "block w-full min-w-0 rounded-lg border border-white/10 bg-zinc-950/80 px-2.5 py-2 text-xs text-zinc-100";
const secondary = "inline-flex items-center justify-center gap-1.5 rounded-lg border border-white/10 bg-white/5 px-3 py-2 text-xs font-medium hover:bg-white/10";
const panel = "min-w-0 space-y-4 rounded-xl border border-white/[0.08] bg-zinc-950/60 p-4";
const hint = "text-[11.5px] leading-relaxed text-zinc-400";
function option(selected: boolean) {
  return "flex flex-1 items-center justify-center gap-1.5 whitespace-nowrap rounded-md px-2.5 py-1.5 text-xs font-medium " +
    (selected ? "bg-white/10 text-zinc-100" : "text-zinc-400 hover:text-zinc-200");
}
function store(save?: DiscoveredSaveFile) {
  return save?.format === "wgs" ? "Game Pass" : save?.scope === "server" ? "Dedicated server" : "Steam / Epic";
}
function description(s: DiscoveredSaveFile) {
  return s.name + " · " + (s.format === "wgs" ? s.sourceLabel : s.scope === "server" ? s.sourceLabel : store(s));
}
function slotKey(s: DiscoveredSaveFile) {
  return JSON.stringify([s.path, s.modifiedAt, s.sizeBytes]);
}

interface Props {
  saves: DiscoveredSaveFile[];
  initialPath: string;
  installation: GameInstallation | null;
  servers: ServerWorldRecord[];
  refresh: () => Promise<void>;
  notify: (msg: string) => void;
}

export function SaveConverter({ saves, initialPath, installation, servers, refresh, notify }: Props) {
  function preferred(type: string) {
    const group = saves.filter(s => s.saveType === type);
    return group.find(s => installation?.platform === "gamepass" ? s.wgsSlot === "Current" : s.scope === "singleplayer")
      ?? group.find(s => s.format !== "wgs" || s.wgsSlot === "Current") ?? group[0];
  }
  const first = saves.find(s => s.path === initialPath) ?? preferred("player") ?? preferred("world");
  const [kind, setKind] = useState(first?.saveType ?? "player");
  const [path, setPath] = useState(first?.path ?? "");
  const [external, setExternal] = useState("");
  const [action, setAction] = useState<Action>("type");
  const [info, setInfo] = useState<SavePlayTypeInfo>();
  const [error, setError] = useState("");
  const [mode, setMode] = useState<Mode>();
  const [copy, setCopy] = useState(true);
  const [name, setName] = useState("");
  const [folder, setFolder] = useState("");
  const [slot, setSlot] = useState("");
  const [serverId, setServerId] = useState("");
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<SaveConversionResult>();
  const selected = saves.find(s => s.path === path);
  const source = selected ?? (path === external && external ? undefined : null);
  const player = kind === "player";
  const noun = player ? "character" : "world";
  const xbox = source?.format === "wgs";
  const sourceStore = store(source ?? undefined);
  const label = source?.name ?? path.split(/[\\/]/).pop()?.replace(/\.(sav|json)$/i, "") ?? "";
  const extension = player ? ".json" : ".sav";
  const canReplace = !!source && (!xbox || source.wgsSlot === "Current");
  const canSend = !player && !xbox;
  const choices = saves.filter(s => s.saveType === kind);
  const slots = choices.filter(s => s.format === "wgs" && s.wgsSlot === "Current");
  const target = slots.find(s => slotKey(s) === slot);
  const server = servers.find(s => s.id === serverId && s.id !== source?.serverWorldId);
  const typeName = player ? "Character type" : "World type";
  const ready = path && source !== null && info?.path === path && info.saveType === kind;
  const changingType = action === "type";
  const exporting = action === "store" && xbox;
  const replacing = action === "store" && !xbox;
  const previewName = name.trim() || (changingType ? label + (mode ? "_" + mode : "") : label);
  const usesName = (changingType && copy) || exporting || action === "server";
  const output = changingType ? (mode ?? "Choose a type") : action === "server" ? (server?.name ?? "Choose a server") : xbox ? "Steam / Epic" : "Game Pass";
  const valid = ready && (!usesName || !!previewName) && (changingType ?
    info?.canConvertPlayType && mode && mode !== info.detectedPlayType && (copy ? !xbox : canReplace)
    : exporting ? folder.trim() : replacing ? target : canSend && server);

  useEffect(() => {
    let cancelled = false;
    setInfo(undefined);
    setError("");
    setSlot("");
    setMode(undefined);
    setName("");
    setServerId("");
    setCopy(!xbox);
    const localFolder = installation?.isValid && installation.platform !== "gamepass" ?
      (player ? installation.characterSavesDir : installation.savesDir) : "";
    setFolder(localFolder ?? "");
    if (!localFolder && xbox) {
      localDataDir().then(dir => dir ? join(dir, "RSDragonwilds", "Saved", player ? "SaveCharacters" : "SaveGames") : "")
        .then(dir => { if (dir && !cancelled) setFolder(prev => prev || dir); })
        .catch(() => { /* Browse remains available without a known local folder. */ });
    }
    if (path && source !== null) {
      api.inspectSavePlayType(path).then(value => {
        if (!cancelled) {
          setInfo(value);
          if (source === undefined && value.saveType !== kind) setKind(value.saveType);
        }
      }).catch(e => { if (!cancelled) setError(String(e)); });
    }
    return () => { cancelled = true; };
  }, [path, kind, xbox, source?.modifiedAt, source === null, installation?.rootPath]);

  function choose(next: string, type: string, file = false) {
    setExternal(file ? next : "");
    setPath(next);
    setKind(type);
    if (action === "server" && (type !== "world" || saves.find(s => s.path === next)?.format === "wgs")) setAction("type");
    setResult(undefined);
  }
  async function browse() {
    const file = await open({ multiple: false, filters: [{ name: "Dragonwilds saves", extensions: ["json", "sav"] }] });
    if (typeof file !== "string") return;
    const known = saves.find(s => s.path === file);
    choose(file, known?.saveType ?? (/\.json$/i.test(file) ? "player" : "world"), !known);
  }
  async function convert() {
    if (!valid || busy) return;
    setBusy(true);
    setResult(undefined);
    try {
      const replace = (changingType && !copy) || replacing;
      if (replace || server && action === "server") {
        const question = replace
          ? "Sync will back up and replace “" + (target && replacing ? target.name : label) + "”.\n\n" +
            (replacing ? "Copy “" + label + "” into this local Game Pass slot. Xbox may sync the change.\n" + target?.sourceLabel
              : info?.detectedPlayType + " → " + mode + (xbox ? "\nXbox may sync this change." : "")) +
            "\n\n" + (replacing ? target?.path : path)
          : "Copy “" + previewName + "” to " + server?.name + " and make it the server’s default world?";
        if (!await confirm(question, { title: replace ? "Replace " + noun + "?" : "Set default world?",
          kind: "warning", okLabel: replace ? "Back up and replace" : "Copy and set default", cancelLabel: "Cancel" })) return;
      }
      let done: SaveConversionResult;
      if (changingType && mode) done = await api.convertSavePlayType(path, mode, copy ? previewName : null, source ?? null);
      else if (exporting) done = await api.convertWgsToSav(path, folder.trim(), previewName);
      else if (replacing && target) done = await api.convertSavToWgs(path, target);
      else if (action === "server" && server) done = await api.copySavWorld(path, previewName, server.installDir);
      else return;
      setResult(done);
      setSlot("");
      setMode(undefined);
      await refresh();
    } catch (e) { notify(String(e)); }
    finally { setBusy(false); }
  }
  const submit = changingType ? copy ? "Save new " + noun : "Save " + noun + " type"
    : exporting ? "Save " + extension + " copy" : replacing ? "Replace Game Pass " + noun : "Copy to server";

  return <fieldset disabled={busy} className="min-w-0 space-y-3 text-xs text-zinc-200">
    <div className="grid items-start gap-3 min-[830px]:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
      <section className={panel}>
        <h2 className="text-sm font-semibold">1. Choose a save</h2>
        <div className="flex gap-1 rounded-lg border border-white/[0.07] bg-black/25 p-1">
          {(["player", "world"] as const).map(type => <button key={type} type="button" aria-pressed={kind === type}
            className={option(kind === type)} onClick={() => choose(preferred(type)?.path ?? "", type)}>
            <SaveType kind={type}/>{type === "player" ? "Characters" : "Worlds"}
          </button>)}
        </div>
        <div className="flex gap-2">
          <select className={field} aria-label="Source save" value={source === null ? "" : path}
            onChange={e => choose(e.target.value, kind)}>
            <option value="">Choose a {noun}…</option>
            {external && !source && <option value={external}>{label} · Local file</option>}
            {choices.map(s => <option key={s.path} value={s.path}>{description(s)}</option>)}
          </select>
          <button type="button" className={secondary} aria-label="Browse save files" title="Browse save files" onClick={browse}><FolderOpen size={15}/></button>
        </div>
        {path && source !== null ? <>
          <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-2.5 border-t border-white/[0.07] pt-3 text-right [&_dt]:text-left [&_dt]:text-zinc-400">
            <dt>Store format</dt><dd>{sourceStore}</dd>
            <dt>{typeName}</dt><dd className="inline-flex items-center gap-2"><ModeIcon mode={info?.detectedPlayType}/>{info?.detectedPlayType ?? (error ? "Unavailable" : "Checking…")}</dd>
            {xbox && <><dt>Local slot</dt><dd>{source?.wgsSlot ?? "Unknown"}</dd></>}
            {source && <><dt>Last saved</dt><dd>{new Date(source.modifiedAt).toLocaleString()}</dd>
              <dt>Size</dt><dd>{formatBytes(source.sizeBytes)}</dd></>}
          </dl>
          <details className={hint}><summary className="cursor-pointer">File location</summary><p className="mt-1 break-all">{path}</p></details>
        </> : <p className={hint}>Select a {noun} or browse for a local {extension} file.</p>}
      </section>

      <section className={panel}>
        <h2 className="text-sm font-semibold">2. What do you want to change?</h2>
        <div className="flex flex-wrap gap-1 rounded-lg border border-white/[0.07] bg-black/25 p-1">
          {(["type", "store", "server"] as const).map(a => a === "server" && !canSend ? null :
            <button type="button" key={a} aria-pressed={action === a} className={option(action === a)}
              onClick={() => { setAction(a); setName(""); setSlot(""); setResult(undefined); }}>
              {a === "type" ? typeName : a === "store" ? "Store format" : <><Server size={13}/>Server</>}
            </button>)}
        </div>
        {!ready ? <p className={hint}>{error || (source === null || !path ? "Choose a save to continue." : info ? "The contents don’t match this save type." : "Checking save…")}</p> : <>
          <div className="flex items-center gap-3 rounded-lg bg-white/[0.035] px-3 py-2.5">
            <span>{changingType ? info.detectedPlayType : sourceStore}</span>
            <ArrowRight size={14} className="text-zinc-500"/><strong className="text-amber-200">{output}</strong>
          </div>
          {changingType ? !info.canConvertPlayType ? <p className={hint}>{info.note}</p> : xbox && !canReplace ?
            <p className={hint}>This is a {source?.wgsSlot?.toLowerCase() ?? "secondary"} copy. Use Store format to export it, then change the exported file’s type.</p> : <>
            <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-4">
              {modes.map(m => <button type="button" key={m} disabled={m === info.detectedPlayType} aria-pressed={m === mode}
                onClick={() => { setMode(m); setResult(undefined); }}
                className={"flex flex-col items-center gap-1.5 rounded-lg border py-2.5 disabled:opacity-45 " +
                  (m === mode ? "border-amber-300/50 bg-amber-300/10 text-amber-200" : "border-white/10 enabled:hover:bg-white/5")}>
                <ModeIcon mode={m} size={24}/>{m}
              </button>)}
            </div>
            <p className={hint}>Choose the same type for your character and world. This changes only the selected {noun}{player ? " and keeps its world binding" : ""}.</p>
            {!xbox && source && <label className="flex items-center gap-2"><input type="checkbox" className="accent-amber-300" checked={copy}
              onChange={e => setCopy(e.target.checked)}/>Save as a new copy</label>}
            {!copy && <p className={hint}>Close the game or stop the server first. Sync backs up the original before replacing it.</p>}
          </> : exporting ? <>
            <p className={hint}>Export a separate {extension} file. Your Game Pass save and {noun} type stay the same.</p>
            <label className="block space-y-1.5"><span>Destination folder</span>
              <div className="flex gap-2"><input className={field} placeholder={player ? "Choose SaveCharacters" : "Choose SaveGames"}
                value={folder} onChange={e => setFolder(e.target.value)}/>
                <button type="button" className={secondary} onClick={async () => {
                  const dir = await open({ directory: true, multiple: false });
                  if (typeof dir === "string") setFolder(dir);
                }}>Browse</button></div>
            </label>
          </> : replacing ? <>
            <p className={hint}>Create a temporary {noun} in Game Pass, then exit the game. Choose that slot below. Sync backs it up before replacing it{player ? " and keeps its character ID" : ""}.</p>
            {slots.length ? <select className={field} aria-label="Game Pass destination" value={target ? slot : ""}
              onChange={e => { setSlot(e.target.value); setResult(undefined); }}>
              <option value="">Choose a Game Pass {noun} to replace…</option>
              {slots.map(s => <option key={s.id} value={slotKey(s)}>{description(s)}</option>)}
            </select> : <p className={hint}>No current {noun} slots found. Rescan Saves after creating one.</p>}
          </> : <>
            <p className={hint}>Copy the world to a stopped server and set it as the default world. Existing files stay in place.</p>
            <select className={field} aria-label="Destination server" value={serverId} onChange={e => setServerId(e.target.value)}>
              <option value="">Choose a server…</option>
              {servers.filter(s => s.id !== source?.serverWorldId).map(s => <option key={s.id} value={s.id}>{s.name}</option>)}
            </select>
          </>}
          {usesName && (!changingType || info.canConvertPlayType) && <label className="block space-y-1.5">
            <span>{player && changingType ? "New character name" : "New file name"}</span>
            <input className={field} maxLength={player && changingType ? 48 : undefined} value={name} placeholder={previewName} onChange={e => setName(e.target.value)}/>
          </label>}
          <div className="sticky bottom-0 z-10 flex justify-end rounded-lg bg-[#121318]/95 p-2 backdrop-blur">
            <SaveButton disabled={!valid} saving={busy} onClick={convert} shortcut={!!(copy && changingType || exporting)}>
              {submit}
            </SaveButton>
          </div>
        </>}
      </section>
    </div>
    {result && <div role="status" className="flex flex-wrap items-center gap-2 rounded-lg border border-white/10 bg-zinc-950/60 p-3">
      <Check size={14} className="text-emerald-400"/><span className="mr-auto">{result.summary}</span>
      {[result.outputPath, result.backupPath].map((item, i) => item && <button type="button" key={item} className={secondary}
        onClick={() => revealItemInDir(item).catch(e => notify(String(e)))}>{i ? "Show backup" : "Show file"}</button>)}
    </div>}
  </fieldset>;
}
