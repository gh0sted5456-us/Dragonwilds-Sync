import {useEffect,useState} from "react";
import {invoke} from "@tauri-apps/api/core";
import {open} from "@tauri-apps/plugin-dialog";
import {Check,Globe,Import,RefreshCw} from "lucide-react";
import type {ServerWorldRecord,WorldCard} from "../types";
type Shelf={active:string;worlds:{name:string;mode:string|null;rules:string[]}[];card:WorldCard};
const btn="inline-flex items-center gap-2 border border-white/10 bg-white/5 hover:bg-white/10 rounded-lg px-3 py-2 disabled:opacity-40";
const field="w-full rounded-lg p-2 bg-black/30 border border-white/10";
export function ServerWorlds({world,locked,pending}:{world:ServerWorldRecord;locked:boolean;pending:(s:string)=>void}){
 const [s,set]=useState<Shelf>(), [draft,edit]=useState<WorldCard>(),[msg,notify]=useState("");
 const request=(action:string,selected?:string,file?:string)=>invoke<Shelf>("world_shelf",{worldId:world.id,action,selected,import:file,card:draft});
 useEffect(()=>{let live=true;request("list").then(v=>{if(live){set(v);edit(v.card)}}).catch(e=>{if(live)notify(String(e))});return()=>{live=false}},[world.id]);
 async function act(action:string,selected?:string){
   pending("Checking world files…");notify("");
   try{
     const file=action==="import"?await open({multiple:false,filters:[{name:"World save",extensions:["sav"]}]}):undefined;
     if(file===null)return;
     const next=await request(action,selected,file);set(next);
     if(action==="card"){edit(next.card);notify("World card saved.")}
     else if(action!=="list")notify("Next start · "+next.active+". Previous world kept.");
   }catch(e){notify(String(e))}finally{pending("")}
 }
 return <div className="space-y-3 text-xs">
   <div className="flex flex-wrap items-center gap-2"><div className="flex-1"><h3 className="font-semibold text-sm">World for next start</h3>
   <p className="text-zinc-400 mt-1">{locked?"Stop the server before switching worlds.":"Select a save or import a copy. Your other worlds stay in place."}</p></div>
   <button className={btn} disabled={locked} onClick={()=>act("list")}><RefreshCw size={13}/>Refresh</button>
   <button className={btn+" text-amber-200"} disabled={locked} onClick={()=>act("import")}><Import size={14}/>Import & select</button></div>
   {msg&&<p role="status" className="text-amber-200">{msg}</p>}
   {s&&<div className="grid gap-2 xl:grid-cols-2">
     {!s.worlds.length&&<p>No saved worlds yet. Start the server once or import a .sav file.</p>}
     {s.worlds.map(w=><div key={w.name} className={"flex gap-3 items-center p-3 rounded-xl border "+(s.active===w.name?"bg-amber-300/5 border-amber-200/30":"bg-black/20 border-white/10")}>
       <Globe size={17} className="text-emerald-300 shrink-0"/><div className="flex-1 break-all"><b>{w.name}</b><p className="mt-1 text-zinc-400">{w.mode||"Unknown format"} {w.rules.slice(0,3).join(" · ")}</p></div>
       {s.active===w.name?<span className="flex items-center gap-1 text-amber-200"><Check size={14}/>Selected</span>:<button disabled={locked||!w.mode} className={btn} onClick={()=>act("select",w.name)}>Use next</button>}
     </div>)}
   </div>}
   {draft&&<fieldset disabled={locked} className="space-y-3 border-t border-white/10 pt-4">
    <h3 className="font-semibold">Public server card &amp; community notes</h3>
    <p className="text-zinc-400">Visible to anyone who can reach File Sync and automatically surfaced in players&apos; Home → Community notes. Keep private details out.</p>
    <input aria-label="Server description" className={field} placeholder="Short tagline or welcome message" maxLength={400} value={draft.about} onChange={e=>edit({...draft,about:e.target.value})}/>
    <textarea
      aria-label="Server community notes"
      rows={4}
      maxLength={2000}
      className={field + " resize-y leading-relaxed"}
      placeholder="Server community notes, announcements, mod updates, maintenance times, or house rules (shown in players' Community tab)…"
      value={draft.communityNotes ?? ""}
      onChange={e=>edit({...draft,communityNotes:e.target.value})}
    />
    <input aria-label="Community link" className={field} placeholder="https://discord.gg/… or community website" value={draft.community} onChange={e=>edit({...draft,community:e.target.value})}/>
    <div className="flex flex-wrap gap-3 items-center justify-between"><label><input type="checkbox" className="accent-amber-300 mr-2" checked={draft.showWorld} onChange={e=>edit({...draft,showWorld:e.target.checked})}/>Show active world name, game mode and rules</label>
    <button className={btn} onClick={()=>act("card")}>Save card &amp; notes</button></div>
   </fieldset>}
 </div>
}
