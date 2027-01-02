import { invoke } from "@tauri-apps/api/core";
import { ArrowRight, MonitorPlay, PanelBottomClose } from "lucide-react";
import { useEffect, useState } from "react";
import { save as saveDialog } from "@tauri-apps/plugin-dialog";
import { SaveBar } from "./SaveButton";

type Behavior = { hud: boolean; minimize: boolean; restore: boolean; disableGamePassLog:boolean };

export function LaunchSettings({ openCaptures }: { openCaptures: () => void }) {
  const [saved, setSaved] = useState<Behavior>();
  const [draft, setDraft] = useState<Behavior>();
  const [shortcut,status]=useState("");
  async function loggingShortcut(){
    try{
      const destination=await saveDialog({title:"Save Game Pass logging shortcut",defaultPath:"Dragonwilds - Game Pass logs.lnk",filters:[{name:"Windows shortcut",extensions:["lnk"]}]});
      if(!destination)return;
      await invoke("create_logging_shortcut",{destination});
      status("Saved "+destination);
    }catch(e){status(String(e))}
  }
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    invoke<Behavior>("launch_behavior").then(value => {
      setSaved(value);
      setDraft(value);
    }).catch(e => setError(String(e)));
  }, []);
  if (!draft || !saved) return <p role="status">{error || "Loading launch settings…"}</p>;
  const dirty = draft.disableGamePassLog !== saved.disableGamePassLog || draft.hud !== saved.hud || draft.minimize !== saved.minimize || draft.restore !== saved.restore;
  const edit = (change: Partial<Behavior>) => {
    setDraft({ ...draft, ...change });
    setError("");
  };
  async function save() {
    setSaving(true);
    try {
      const value = await invoke<Behavior>("launch_behavior", { options: draft });
      setSaved(value);
      setDraft(value);
      setError("");
    } catch (e) { setError(String(e)); }
    finally { setSaving(false); }
  }
  return <div className="space-y-4">
    <SaveBar dirty={dirty} saving={saving} error={error} onClick={save}>Save launch settings</SaveBar>
    <fieldset disabled={saving} className="space-y-4 text-[13px] accent-amber-200">
      <section className="space-y-4 rounded-xl border border-zinc-800 bg-zinc-900/65 p-5">
        <h2 className="text-base font-semibold">When Dragonwilds starts</h2>
        <div className="grid gap-2 sm:grid-cols-2">
          {([["Keep Sync open", MonitorPlay], ["Minimize Sync", PanelBottomClose]] as const).map(([label, Icon], i) =>
            <label key={label} className={"flex cursor-pointer items-center gap-2 rounded-lg border p-3 " +
              (draft.minimize === !!i ? "border-amber-200/40 bg-amber-200/5 text-amber-200" : "border-zinc-700 bg-black/15")}>
              <input type="radio" name="launch-action" checked={draft.minimize === !!i} onChange={() => edit({ minimize: !!i })}/>
              <Icon size={16}/>{label}
            </label>)}
        </div>
        <label className={"flex items-center gap-2 " + (!draft.minimize ? "text-zinc-500" : "")}>
          <input type="checkbox" checked={draft.restore} disabled={!draft.minimize} onChange={e => edit({ restore: e.target.checked })}/>
          Restore Sync when the game closes
        </label>
        <p className="text-xs leading-5 text-zinc-400">Applies when the game window becomes active, even if you launch from a store. Dedicated servers are unaffected.</p>
      </section>
      <section className="space-y-2 rounded-xl border border-zinc-800 bg-zinc-900/65 p-5">
        <label className="flex items-center gap-2 font-medium">
          <input type="checkbox" checked={!draft.disableGamePassLog} onChange={e=>edit({disableGamePassLog:!e.target.checked})}/>
          Request Game Pass logs on launch
        </label>
        <p className="text-xs text-zinc-400 leading-5">Sync adds logging arguments to Game Pass launches and profile shortcuts. Check Help Center → Game log for RSDragonwilds.log. Some builds ignore logging or open a console. Your own log path or -nolog takes priority.</p>
        <button type="button" className="rounded-lg border border-white/10 bg-white/5 px-3 py-2 text-xs hover:bg-white/10" onClick={loggingShortcut}>Save Game Pass logging shortcut</button>
        <p className="break-all text-xs text-zinc-400" role="status">{shortcut||"The shortcut opens the Xbox helper with logging and the files currently installed. It does not deploy a profile."}</p>
      </section>
      <section className="space-y-4 rounded-xl border border-zinc-800 bg-zinc-900/65 p-5">
        <label className="flex items-center gap-2 text-base font-semibold">
          <input type="checkbox" checked={draft.hud} onChange={e => edit({ hud: e.target.checked })}/>
          Show in-game HUD
        </label>
        <div className="flex flex-wrap items-center gap-4">
          <div className="flex items-center gap-3 rounded-lg border border-white/10 bg-[#111217] p-3">
            <img src="/dragonwilds-sync.svg" alt="" width={32}/>
            <div><strong className="font-semibold text-amber-200">Dragonwilds: Sync · 00:00</strong>
              <p className="mt-1 text-xs text-zinc-300">Ctrl + Shift · F2 Menu · F3 Hide HUD</p></div>
          </div>
          <p className="min-w-[12rem] flex-1 text-xs leading-5 text-zinc-300">Play windowed or borderless for the session timer and shortcuts. Press Ctrl + Shift + F3 to hide or show the HUD during play.</p>
        </div>
        <div className="border-t border-white/10 pt-3 text-xs leading-5 text-zinc-400">
          Screenshots and video recording have a separate switch. Enabling the HUD alone never starts a recording.
          <button type="button" className="mt-2 flex items-center gap-1 text-amber-200 hover:underline" onClick={openCaptures}>Captures &amp; sharing <ArrowRight size={14}/></button>
        </div>
      </section>
    </fieldset>
  </div>;
}
