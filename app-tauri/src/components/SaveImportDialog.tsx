import { useEffect, useRef, useState } from "react";
import { SaveType } from "./SaveType";
import { ArchiveRestore, X } from "lucide-react";
import { api, formatBytes } from "../lib/tauri";
import { invoke } from "../lib/activity";
import type { ArchiveInspection, DiscoveredSaveFile, ServerWorldRecord } from "../types";

export function SaveImportDialog({report,close,done}:{report:ArchiveInspection;close:()=>void;done:(count:number)=>void}){
  const dialog=useRef<HTMLDialogElement>(null);
  const entries=report.saves!;
  const [hashes,select]=useState(()=>entries.map(e=>e.hash));
  const [destination,choose]=useState("local");
  const [slots,setSlots]=useState<DiscoveredSaveFile[]>([]);
  const [servers,setServers]=useState<ServerWorldRecord[]>([]);
  const [path,setPath]=useState("");
  const [consent,confirm]=useState(false);
  const [error,setError]=useState("");
  const [busy,setBusy]=useState(false);
  useEffect(()=>{
    const d=dialog.current!;
    d.showModal();
    let current=true;
    api.listServerWorlds().then(v=>{if(current)setServers(v)}).catch(e=>setError(String(e)));
    api.discoverWorldsAndSaves().then(v=>{if(current)setSlots(v.filter(s=>s.format==="wgs"&&s.wgsSlot==="Current"))}).catch(e=>setError(String(e)));
    return ()=>{current=false;d.close()};
  },[]);
  const checked=entries.filter(e=>hashes.includes(e.hash));
  const xbox=destination==="xbox";
  const matches=slots.filter(s=>s.saveType===checked[0]?.kind);
  const target=matches.find(s=>s.path===path);
  const provider=report.downloadSource?.project ?? report.nexusModId;
  function reset(){setPath("");confirm(false);setError("")}
  async function submit(){
    setBusy(true);setError("");
    try{
      const count=await invoke<number>("import_save_pack",{sessionId:report.sessionId,hashes,serverId:destination==="local"||xbox?null:destination,target:xbox?target:null});
      done(count);
    }catch(e){setError(String(e));setBusy(false)}
  }
  const invalid=!checked.length || (xbox?checked.length!==1 || !target || !consent:destination!=="local"&&checked.some(e=>e.kind!=="world"));
  return <dialog ref={dialog} aria-labelledby="save-import-title" onCancel={e=>{e.preventDefault();if(!busy)close()}}
    className="m-auto w-[560px] max-w-[94vw] max-h-[90vh] rounded-2xl border border-white/10 bg-[#14141a] text-zinc-100 backdrop:bg-black/70">
    <div className="flex items-center gap-3 border-b border-white/10 p-5">
      <ArchiveRestore className="text-amber-200" size={19}/>
      <div className="min-w-0 flex-1"><h2 id="save-import-title" className="text-base font-semibold">Import saves</h2>
        <p className="truncate text-xs text-zinc-400">{report.saveSource?report.saveSource+" · ":provider?(provider<0?"CurseForge":"Nexus Mods")+" · ":""}{report.archiveName}</p></div>
      <button disabled={busy} aria-label="Close" onClick={close}><X size={17}/></button>
    </div>
    <fieldset disabled={busy} className="space-y-4 p-5 text-xs">
      <div className="flex justify-between text-zinc-400"><span>{checked.length} of {entries.length} saves selected</span>
        <button className="text-amber-200" onClick={()=>{select(checked.length===entries.length?[]:entries.map(e=>e.hash));reset()}}>{checked.length===entries.length?"Clear selection":"Select all"}</button></div>
      <div className="max-h-[34vh] overflow-y-auto rounded-lg border border-white/10 divide-y divide-white/5">
        {entries.map(e=><label key={e.hash} className="flex cursor-pointer items-center gap-3 p-3 hover:bg-white/5">
          <input type="checkbox" className="accent-amber-300" checked={hashes.includes(e.hash)} onChange={ev=>{select(ev.target.checked?[...hashes,e.hash]:hashes.filter(h=>h!==e.hash));reset()}}/>
          <SaveType kind={e.kind} mode={e.mode}/>
          <span className="flex-1 truncate" title={e.name}>{e.name}</span>
          <span className="text-zinc-400">{e.kind==="world"?"World":"Character"} · {formatBytes(e.size)}</span>
        </label>)}
      </div>
      <label className="block">Destination
        <select className="mt-2 block w-full rounded-lg border border-white/10 bg-zinc-900 p-2" value={destination} onChange={e=>{choose(e.target.value);reset()}}>
          <option value="local">Steam / Epic · New copies</option>
          <option value="xbox">Game Pass · Replace a local slot</option>
          {servers.map(s=><option key={s.id} value={s.id}>Server · {s.name}</option>)}
        </select></label>
      {xbox?checked.length!==1?<p>Select one character or world to replace a matching Game Pass slot.</p>:!matches.length?
        <p>No matching current slot. Create a save in Game Pass, close the game and try again.</p>:<>
          <select aria-label="Game Pass slot" className="w-full rounded-lg border border-white/10 bg-zinc-900 p-2" value={path} onChange={e=>{setPath(e.target.value);confirm(false)}}>
            <option value="">Choose a current slot…</option>
            {matches.map(s=><option key={s.path} value={s.path}>{s.name} · {s.modifiedAt} · {formatBytes(s.sizeBytes)} · {s.path.slice(-8)}</option>)}
          </select>
          {target&&<label className="flex items-start gap-2 text-amber-200"><input type="checkbox" className="accent-amber-300" checked={consent} onChange={e=>confirm(e.target.checked)}/>Back up and replace {target.name}. Xbox cloud sync may change the local copy.</label>}
        </>:<p className="leading-5 text-zinc-400">{destination==="local"?"Close the game first. Characters get new IDs and existing worlds are kept.":"Select worlds only and stop the server. Importing adds files and keeps the active world unchanged."}</p>}
      <p className="text-zinc-400">Only recognized saves are imported. Other files and duplicate copies are skipped.</p>
      {error&&<p role="alert" className="text-rose-300">{error}</p>}
      <div className="flex justify-end gap-3"><button onClick={close} className="px-3">Cancel</button>
        <button className="rounded-lg border border-amber-300/30 bg-amber-400/10 px-4 py-2 font-semibold text-amber-200 disabled:opacity-40" disabled={invalid} onClick={submit}>{busy?"Importing…":xbox?"Back up and replace":"Import selected"}</button>
      </div>
    </fieldset>
  </dialog>
}
