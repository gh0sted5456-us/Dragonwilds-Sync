import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";
import { SaveBar } from "./SaveButton";
import { FolderOpen } from "lucide-react";

type Folder = "pictures" | "videos" | "source" | "drive";
export interface CaptureConfig {
  directory: string;
  discord: boolean;
  preferences: Record<Folder, string | null> & { since: number | null; hud: boolean; gameCapture: boolean };
}

const folders: [Folder, string][] = [
  ["pictures", "Screenshots"],
  ["videos", "Video clips"],
  ["source", "Extra recording folder to watch"],
  ["drive", "Google Drive or other synced sharing folder"],
];

export function CaptureSettings() {
  const [config, setConfig] = useState<CaptureConfig>();
  const [original, setOriginal] = useState<CaptureConfig>();
  const [hook, setHook] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");

  useEffect(() => {
    invoke<CaptureConfig>("capture_settings").then(value => { setConfig(value); setOriginal(value); }).catch(error => setMessage(String(error)));
  }, []);

  if (!config) return <p role="status">{message || "Reading capture settings…"}</p>;
  const prefs = config.preferences;
  const dirty = JSON.stringify(prefs) !== JSON.stringify(original?.preferences) || hook !== null;
  function changeHook(value: string) {
    setHook(value || (config?.discord ? "" : null));
    setMessage("");
  }
  function change(patch: Partial<CaptureConfig["preferences"]>) {
    setConfig(value => value && ({...value, preferences: {...value.preferences, ...patch}}));
    setMessage("");
  }
  async function save() {
    setBusy(true);
    try {
      const saved = await invoke<CaptureConfig>("configure_captures", {
        ...prefs, autoImport: prefs.since !== null, webhook: hook?.trim() ?? null,
      });
      setConfig(saved);
      setOriginal(saved);
      setHook(null);
      setMessage("");
    } catch (error) {
      setMessage(String(error));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-3">
    <SaveBar saving={busy} dirty={dirty} error={message} onClick={save}>Save capture settings</SaveBar>
    <fieldset disabled={busy} className="min-w-0 space-y-4 rounded-xl border border-white/10 bg-zinc-900/65 p-5 text-sm text-zinc-300">
      <h2 className="text-base font-semibold text-white">In-game capture</h2>
      <label className="flex items-center gap-2">
        <input type="checkbox" className="accent-amber-400" checked={!!prefs.gameCapture}
          onChange={event => change({gameCapture:event.target.checked})}/>
        Enable Dragonwilds capture shortcuts
      </label>
      <div className="grid gap-2 sm:grid-cols-2 text-xs">
        {[["Screenshot · PNG","F10"],["Start or stop video · MP4","F11"]].map(([text,key]) =>
          <div key={key} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-white/10 bg-black/20 px-3 py-2">
            <span>{text}</span><kbd className="text-amber-200">Ctrl + Shift + {key}</kbd>
          </div>)}
      </div>
      <p className="text-xs leading-relaxed text-zinc-400">Keep Sync running and Dragonwilds in focus. Only the game window is recorded. Video is silent and stops when you switch away. The recording timer stays visible in windowed or borderless mode.</p>
      <label className="flex items-center gap-2">
        <input type="checkbox" className="accent-amber-400" checked={prefs.hud} onChange={event => change({hud:event.target.checked})}/>
        Show a HUD notification after captures and imports
      </label>
      <h2 className="border-t border-white/10 pt-4 text-base font-semibold text-white">Automatic capture collection</h2>
      <label className="flex items-center gap-2">
        <input type="checkbox" className="accent-amber-400" checked={prefs.since !== null}
          onChange={event => change({since: event.target.checked ? 0 : null})} />
        Collect new Dragonwilds captures while Sync is running
      </label>
      <p className="text-xs leading-relaxed text-zinc-400">Sync copies new game and Steam screenshots, Windows captures named Dragonwilds, and media in the extra recording folder. Choose dedicated folders or paste Windows paths. Cloud apps sync files saved there.</p>
      {folders.map(([field, label]) => (
        <div key={field} className="space-y-1.5">
          <label className="text-xs font-medium" htmlFor={field}>{label}</label>
          <div className="flex gap-2">
            <input className="min-w-0 flex-1 rounded-lg border border-white/10 bg-zinc-950 p-2 text-xs"
              id={field} value={prefs[field] ?? ""} onChange={event => change({[field]: event.target.value || null})}
              placeholder={field === "source" || field === "drive" ? "Optional folder" : config.directory} />
            <button type="button" className="rounded-lg bg-zinc-800 px-3 hover:bg-zinc-700" aria-label={`Choose ${label}`}
              onClick={async () => {
                const path = await open({directory:true, multiple:false});
                if (typeof path === "string") change({[field]:path});
              }}><FolderOpen size={16} /></button>
          </div>
        </div>
      ))}
      <div className="space-y-1.5">
        <label className="text-xs font-medium" htmlFor="capture-hook">Discord channel webhook</label>
        <div className="flex gap-2">
          <input id="capture-hook" type="password" autoComplete="off" className="min-w-0 flex-1 rounded-lg border border-white/10 bg-zinc-950 p-2 text-xs"
            placeholder={config.discord && hook !== "" ? "Channel linked" : "Optional Discord webhook URL"} value={hook ?? ""}
            onChange={event => changeHook(event.target.value)} />
          {config.discord && <button type="button" onClick={() => changeHook("")} className="text-xs text-rose-200">Disconnect</button>}
        </div>
        <p className="text-xs text-zinc-400">Share individual files from Captures. Discord sends each file to the channel linked here.</p>
      </div>
    </fieldset>
    </div>
  );
}
