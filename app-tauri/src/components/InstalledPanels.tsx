import { useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Globe, SlidersHorizontal } from "lucide-react";

type Settings={
  serverName:string;message:string;shareServerDetails:boolean;
  lan:string;lanPort:number;serverOpenBrowser:boolean;
};
type Panel={
  worldId:string;worldName:string;ready:boolean;lanReady:boolean;hasHtml:boolean;
  sharing:boolean;advertised:boolean;settings:Settings;
};
type Result={panels:Panel[];issues:string[];selected:string};
const field="mt-1 block w-full min-w-0 rounded-lg border border-white/10 bg-zinc-950 px-3 py-2 text-zinc-100";
const button="inline-flex items-center justify-center gap-1.5 rounded-lg border border-white/10 bg-white/5 px-3 py-2 text-zinc-200 hover:bg-white/10 disabled:opacity-40";
const accent=button+" border-amber-300/25 bg-amber-300/[.06] text-amber-100";
const message=(e:unknown)=>String(e).replace(/^Configuration error: /,"");

function LocalPage({panel:p,selected,recheck}:{panel:Panel;selected:string;recheck:()=>Promise<void>}){
  const [editing,edit]=useState<{previous:Settings;draft:Settings}>();
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState("");
  const [notice,setNotice]=useState("");
  const draft=editing?.draft;
  const worldId=p.worldId;
  const update=(patch:Partial<Settings>)=>edit(old=>old&&({...old,draft:{...old.draft,...patch}}));
  async function act(action:"open"|"save"|"broadcast"){
    setBusy(true);setError("");setNotice("");
    try{
      if(action==="open"){
        await invoke("open_installed_panel",{worldId});
      }else if(action==="save"&&editing){
        await invoke("save_panel_settings",{worldId,settings:editing.draft,previous:editing.previous});
        edit(undefined);
        setNotice("Saved to Settings Menu. Restart the server to apply browser or port changes.");
      }else if(action==="broadcast"){
        await invoke("broadcast_panel",{worldId:p.sharing?null:worldId});
      }
      await recheck();
    }catch(e){setError(message(e))}
    finally{setBusy(false)}
  }
  const ready=p.ready||p.lanReady;
  return <section className="space-y-3 rounded-lg border border-white/10 bg-black/15 p-3">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <div className="min-w-0">
        <strong className="break-words text-sm text-zinc-100">{p.worldName}</strong>
        <span className={ready?" ml-2 text-emerald-300":" ml-2 text-amber-200"}>{ready?"Online":"Waiting for server"}</span>
        <p className="mt-1 text-zinc-400">{p.hasHtml?"Open Server Settings.html detected":"Settings Menu detected"}{!ready&&" · Start the server to open the page."}</p>
      </div>
      <div className="flex flex-wrap gap-2">
        <button className={button} type="button" disabled={busy} aria-expanded={!!editing} onClick={()=>{
          edit(editing?undefined:{draft:p.settings,previous:p.settings});setError("");setNotice("");
        }}><SlidersHorizontal size={13}/>Presentation</button>
        <button className={accent} type="button" disabled={busy||!ready} onClick={()=>void act("open")}><Globe size={13}/>Open Settings Menu</button>
      </div>
    </div>
    {editing&&draft&&<form className="space-y-3 border-y border-white/10 py-3" onSubmit={e=>{e.preventDefault();void act("save")}}>
      <label className="block">Server name shown to players
        <input className={field} value={draft.serverName} maxLength={120} placeholder="Use the default name" onChange={e=>update({serverName:e.target.value})}/>
      </label>
      <label className="block">Welcome message · {draft.message.length}/300
        <input className={field} maxLength={300} value={draft.message} placeholder="Server rules or community link" onChange={e=>update({message:e.target.value})}/>
      </label>
      <label className="flex items-center gap-2"><input type="checkbox" className="accent-amber-400" checked={draft.shareServerDetails} onChange={e=>update({shareServerDetails:e.target.checked})}/>Show the server’s OS, memory, CPU and region on the World page</label>
      <div className="flex flex-wrap gap-3">
        <label className="min-w-40 flex-1">Phones &amp; browsers
          <select className={field} value={draft.lan} onChange={e=>update({lan:e.target.value})}>
            <option value="auto">Auto · Dedicated servers</option>
            <option value="1">On</option><option value="0">Off</option>
          </select>
        </label>
        <label>LAN port
          <input className={field} type="number" min={1} max={65535} required value={draft.lanPort||""} onChange={e=>update({lanPort:Number(e.target.value)})}/>
        </label>
      </div>
      <label className="flex items-center gap-2"><input type="checkbox" className="accent-amber-400" checked={draft.serverOpenBrowser} onChange={e=>update({serverOpenBrowser:e.target.checked})}/>Open the external browser when this server starts</label>
      <p className="text-zinc-400">These fields update Settings Menu’s settings.ini. Use Open Settings Menu for live mod controls and device pairing.</p>
      <div className="flex gap-2">
        <button className={accent} disabled={busy} type="submit">Save settings</button>
        <button className={button} disabled={busy} type="button" onClick={()=>edit(undefined)}>Cancel</button>
      </div>
    </form>}
    <label className="flex items-start gap-2 border-t border-white/10 pt-3">
      <input type="checkbox" checked={p.sharing} disabled={busy||(!p.sharing&&p.settings.lan==="0")} className="mt-0.5 accent-amber-400" onChange={()=>void act("broadcast")}/>
      <span>Advertise this panel on the LAN
        <span className="ml-2 text-emerald-300">{p.advertised&&p.lanReady?"Broadcasting":p.sharing?"Waiting for LAN page":""}</span>
        <span className="mt-1 block leading-relaxed text-zinc-400">{p.settings.lan==="0"?"Phones & browsers is off. Enable it under Presentation to share.":<>
          Sync announces only the paired browser port ({p.settings.lanPort}). Other devices sign in through Settings Menu.
          {selected&&!p.sharing&&" Enabling this replaces the currently advertised panel."}
          {p.sharing&&!p.lanReady&&" Check Phones & browsers and restart the server if you changed its port."}
        </>}</span>
      </span>
    </label>
    {notice&&<p role="status" className="text-emerald-300">{notice}</p>}
    {error&&<p role="alert" className="text-rose-300">{error}</p>}
  </section>;
}

export function InstalledPanels({refresh}:{refresh:number}){
  const [result,setResult]=useState<Result>();
  const [error,setError]=useState("");
  const ticket=useRef(0);
  const load=useCallback(async()=>{
    const n=++ticket.current;
    try{
      const next=await invoke<Result>("installed_panels");
      if(n===ticket.current){setResult(next);setError("")}
    }catch(e){if(n===ticket.current)setError(message(e))}
  },[]);
  useEffect(()=>{
    void load();
    const interval=window.setInterval(()=>{if(!document.hidden)void load()},5000);
    return ()=>{++ticket.current;window.clearInterval(interval)};
  },[refresh,load]);
  const lost=result?.selected&&!result.panels.some(p=>p.sharing);
  return <div className="space-y-2 px-4 pb-3">
    {result?.panels.map(panel=><LocalPage key={panel.worldId} panel={panel} selected={result.selected} recheck={load}/>)}
    {result&&!result.panels.length&&!result.issues.length&&<p className="text-zinc-400">No local Settings Menu found. Link the server in Host and check its ue4ss/Mods/SettingsMenu folder.</p>}
    {result?.issues.map((issue,i)=><p key={i} className="break-words text-amber-200">{issue}</p>)}
    {lost&&<button className={button} onClick={()=>void invoke("broadcast_panel",{worldId:null}).then(load).catch(e=>setError(message(e)))}>Stop advertising unavailable server</button>}
    {error&&<p role="alert" className="text-rose-300">{error}</p>}
  </div>;
}
