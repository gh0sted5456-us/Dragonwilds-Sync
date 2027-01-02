import { useState } from "react";
import { confirm } from "./ConfirmationDialog";
import { changesSince } from "../lib/selectionChanges";
import { Drawer } from "./Inspector";
import { ClipboardList } from "lucide-react";
import type { DeploymentManifest, ProfileModEntry, PakConflict } from "../types";

export function DeploymentReview({name,rows,manifest,conflicts,deploy,busy,restore,profileId}:{
  profileId:string;restore:(ids:string[],enabled:boolean)=>Promise<void>;
  name:string;rows:ProfileModEntry[];manifest:DeploymentManifest|null;conflicts:PakConflict[];deploy:()=>void;busy:boolean
}){
  const [open,show]=useState(false);
  const before=manifest?.selection;
  const current=rows.filter(e=>e.enabled);
  const changes=changesSince(rows,before);
  const [issue,setIssue]=useState("");
  const [working,setWorking]=useState(false);
  const prior=new Map(before?.map(r=>[r.modId,r]));
  const toggles=rows.filter(({modId,modRecord:m,enabled})=>{
    const old=prior.get(modId);
    return enabled!==!!old&&!m.isMaster&&!m.lane.endsWith("_core")&&
      (!old||(!old.isMaster&&old.folderName===m.folderName&&old.version===m.version&&old.lane===m.lane));
  });
  async function revert(){
    setWorking(true);setIssue("");
    let applied=0;
    try{
      const summary=toggles.map(e=>(e.enabled?"Disable ":"Enable ")+e.modRecord.name);
      if(!await confirm("Update the deployed profile and game folder? Files, versions and order are not restored.\n\n"+summary.slice(0,12).join("\n")+(summary.length>12?"\n… and "+(summary.length-12)+" more":""),
        {title:"Restore enabled states?",okLabel:"Restore states",cancelLabel:"Cancel"}))return;
      for(const enabled of [false,true]){
        const ids=toggles.filter(e=>e.enabled!==enabled).map(e=>e.modId);
        if(ids.length){await restore(ids,enabled);applied+=ids.length}
      }
      setIssue("Restored "+applied+" enabled states.");
    }catch(e){setIssue((applied?applied+" already restored. ":"")+String(e))}
    finally{setWorking(false)}
  }
  return <>
    <button type="button" onClick={()=>show(true)} className="inline-flex gap-2 items-center rounded-lg border border-white/10 hover:bg-white/5 text-xs px-3 py-2">
      <ClipboardList size={14}/>Review deployment{before&&changes.length>0&&<span className="text-amber-200">{changes.length}</span>}
    </button>
    {open&&<Drawer title={name} subtitle="Deployment review" close={()=>show(false)}>
      <p>{current.length} enabled · {rows.length-current.length} disabled</p>
      <p className="text-zinc-400 leading-relaxed">{before?"Compared with "+manifest!.profileName+" on "+new Date(manifest!.deployedAt).toLocaleString()+".":"Deploy once to start comparing selections."} This compares profile settings. Sync checks files and storefront compatibility during deployment.</p>
      {!!conflicts.length&&<section className="border border-amber-200/20 bg-amber-200/5 p-3 rounded-xl space-y-2"><h3 className="text-amber-200">PAK overrides</h3>
      {conflicts.map(c=><p key={c.filename} className="break-words">{c.filename} · {c.winner} wins over {c.modNames.filter(m=>m!==c.winner).join(", ")}</p>)}</section>}
      {manifest?.profileId===profileId&&before&&!!toggles.length&&<button type="button" disabled={busy||working}
        className="block text-zinc-300 underline disabled:opacity-50" onClick={()=>void revert()}>Restore enabled states ({toggles.length})</button>}
      {issue&&<p role="status">{issue}</p>}
      <button type="button" disabled={busy||working} className="w-full border border-amber-200/30 text-amber-200 p-2.5 rounded-lg bg-amber-200/5 disabled:opacity-50" onClick={()=>{show(false);deploy()}}>Deploy profile</button>
      {!changes.length&&<p>{before?"No selection changes.":"No enabled mods."}</p>}
      {changes.map((r,i)=><div key={i} className="border-t border-white/10 pt-3 flex gap-3 justify-between"><span className="min-w-0 break-words">{r.name}<span className="block mt-1 text-zinc-400">{r.info}</span></span><span className="text-amber-200 shrink-0">{r.action}</span></div>)}
    </Drawer>}
  </>
}
