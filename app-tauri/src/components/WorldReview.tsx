import {useEffect,useRef,useState} from "react";
import {invoke} from "@tauri-apps/api/core";
import {Globe,Link2,DownloadCloud,X,CheckCircle2,Circle,Loader2} from "lucide-react";
import {api,formatBytes} from "../lib/tauri";
import type {DiscoveredSaveFile,ProfileRecord,WorldCard,SyncProgressEvent} from "../types";
import {openUrl} from "@tauri-apps/plugin-opener";
import { safeStorageJson, safeStorageSet } from "../lib/storage";

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}
function isWorldCard(value: unknown): value is WorldCard {
  if (!isPlainRecord(value)) return false;
  return typeof value.activeWorld === "string" || typeof value.about === "string" || typeof value.community === "string" || typeof value.gameMode === "string";
}
function isWorldLinks(value: unknown): value is {save?:string;profile?:string} {
  if (!isPlainRecord(value)) return false;
  if (value.save !== undefined && typeof value.save !== "string") return false;
  if (value.profile !== undefined && typeof value.profile !== "string") return false;
  return true;
}

const btn="inline-flex items-center justify-center gap-2 text-xs rounded-lg px-3 py-2 bg-white/5 border border-white/10 hover:bg-white/10 disabled:opacity-40";
const field="block w-full rounded-lg border border-white/10 bg-zinc-950 p-2 mt-1";
export function CardDetail({card}:{card?:WorldCard}){
 if(!card)return null;
 let url:URL|undefined;
 try{const u=new URL(card.community);if(u.protocol==="https:"&&!u.username&&!u.password&&!u.search&&!u.hash)url=u}catch{}
 const tags=[card.players?card.players+" players max":"",card.gameMode,card.policy,...(Array.isArray(card.rules)?card.rules.slice(0,12):[])].filter(Boolean);
 return <div className="space-y-2 mt-2 text-xs break-words">
   {card.activeWorld&&<div className="flex gap-2 items-center text-emerald-300"><Globe size={14}/>{card.activeWorld}</div>}
   {!!tags.length&&<div className="flex gap-1 flex-wrap">{tags.map((x,i)=><span key={i} className="bg-white/5 text-zinc-300 rounded px-2 py-1">{x}</span>)}</div>}
   {card.about&&<p className="text-zinc-300">{card.about}</p>}
   {url&&<button title={url.href} className="text-amber-200 inline-flex gap-1 items-center" onClick={()=>void openUrl(url!.href).catch(()=>navigator.clipboard.writeText(url!.href).catch(()=>{}))}><Link2 size={13}/>{url.hostname}</button>}
 </div>
}
export function WorldAssociation({profile,profiles,jump}:{profile:ProfileRecord;profiles:ProfileRecord[];jump:(id:string)=>void}){
 const cache="sync.worldLinks."+profile.id;
 const [card]=useState<WorldCard|undefined>(()=>safeStorageJson<WorldCard|undefined>("sync.card."+profile.id,undefined,isWorldCard));
 const [links,set]=useState<{save?:string;profile?:string}>(()=>safeStorageJson<{save?:string;profile?:string}>(cache,{},isWorldLinks));
 const [saves,list]=useState<DiscoveredSaveFile[]>([]),[msg,notify]=useState("");
 function change(next:typeof links){if(safeStorageSet(cache,JSON.stringify(next))){set(next);notify("Association saved on this PC.")}else{notify("Could not save association.")}}
 return <div className="w-full min-w-0"><CardDetail card={card}/>
  <details className="mt-2 text-xs text-zinc-400" onToggle={e=>{if(e.currentTarget.open)api.discoverWorldsAndSaves().then(list).catch(e=>notify(String(e)))}}>
   <summary className="cursor-pointer">Linked profile &amp; save{links.save?" · Save linked":""}</summary>
   <p className="my-2">The server manifest manages {profile.name}. Link a local profile or a save for reference. Files stay in place.</p>
   <div className="grid sm:grid-cols-2 gap-2">
   <label>Related profile<select className={field} value={links.profile||""} onChange={e=>change({...links,profile:e.target.value})}><option value="">None</option>
    {profiles.filter(p=>!p.isServerProfile).map(p=><option key={p.id} value={p.id}>{p.name}</option>)}</select></label>
   <label>World or character<select className={field} value={links.save||""} onChange={e=>change({...links,save:e.target.value})}><option value="">None</option>
    {links.save&&!saves.some(s=>s.path===links.save)&&<option value={links.save}>Unavailable on this PC</option>}
    {saves.map(s=><option key={s.id} value={s.path}>{s.name} · {s.saveType} · {s.sourceLabel}</option>)}</select></label>
   </div>
   <div className="mt-2 flex gap-3 items-center"><button className={btn} onClick={()=>jump(profile.id)}>Server mods</button>
   {profiles.some(p=>p.id===links.profile)&&<button className={btn} onClick={()=>jump(links.profile!)}>Related mods</button>}{msg}</div>
  </details></div>
}
type Review={approval:string;revision:string;name:string;platform:string;units:{name:string;lane:string;version:string;bytes:number;files:number;native:boolean}[]};
export type Destination={endpoint:string;worldId:string;locked:boolean;card?:WorldCard};
export function WorldReview({target,profiles,close,refresh,busy,progress,openProfile}:{progress?:SyncProgressEvent|null;openProfile?:(id:string)=>void;target:Destination;profiles:ProfileRecord[];close:()=>void;refresh:()=>Promise<void>;busy:(id:string|null)=>void}){
 const dialog=useRef<HTMLDialogElement>(null);
 const [password,type]=useState(""),[report,set]=useState<Review>(),[error,warn]=useState(""),[working,wait]=useState(false),[trusted,trust]=useState(false);
 const {endpoint,worldId}=target;
 const [done,finish]=useState("");
 const [downloading,transfer]=useState(false);
 const active=downloading&&report&&progress?.approval===report.approval?progress:null;
 let files=0;
 async function check(){
   wait(true);warn("");trust(false);
   try{set(await invoke<Review>("preview_world_sync",{endpoint,worldId,password}))}catch(e){warn(String(e))}finally{wait(false)}
 }
 useEffect(()=>{const d=dialog.current!;d.showModal();if(!target.locked)void check();return()=>d.close()},[]);
 async function sync(){
   if(!trusted||working||!report)return;
   wait(true);transfer(true);busy(worldId);warn("");
   try{
     const result=await api.syncWorldToEarmarkedProfile(endpoint,worldId,password,report.approval);
     if(target.card)safeStorageSet("sync.card."+result.profile.id,JSON.stringify(target.card));
     finish(result.profile.id);
     await refresh();
   }catch(e){warn(String(e));trust(false)}finally{busy(null);transfer(false);wait(false)}
 }
 const update=profiles.find(p=>p.syncEndpoint===endpoint&&p.serverWorldId===worldId&&p.storePlatform===report?.platform);
 return <dialog ref={dialog} aria-label="Review server mods" onCancel={e=>{e.preventDefault();if(!working)close()}} className="m-auto w-[min(92vw,580px)] rounded-2xl border border-white/10 bg-zinc-950 text-zinc-100 p-5 backdrop:bg-black/70">
  <div className="flex items-start gap-3"><div className="flex-1 min-w-0 break-all"><h2 className="font-semibold">{report?.name||"Review server mods"}</h2><p className="text-xs text-zinc-400">{endpoint}</p></div><button disabled={working} aria-label="Close" onClick={close}><X size={17}/></button></div>
  <CardDetail card={target.card}/>
  {error&&<p role="alert" className="my-3 text-xs text-rose-300 break-all">{error}</p>}
  {!report?<form className="space-y-3 text-xs mt-3" onSubmit={e=>{e.preventDefault();void check()}}>
   {endpoint.startsWith("http:")&&<p>LAN HTTP is unencrypted. Only enter a password on a trusted network.</p>}
   <label className="block">Sync password<input type="password" autoComplete="off" className={field} value={password} onChange={e=>type(e.target.value)} disabled={working}/></label>
   <button disabled={working} className={btn}>{working?"Reading manifest…":"Review mods"}</button>
  </form>:<div className="mt-4 space-y-3 text-xs">
   <p className="text-amber-200">{report.units.length} mods · {formatBytes(report.units.reduce((sum,u)=>sum+u.bytes,0))} total · {report.platform} · {update?.syncRevision===report.revision?"Same revision":update?"Update profile":"New server profile"}</p>
   <p role="status" className={done?"text-emerald-300":"text-zinc-300"}>
    {done?"Verified against the server manifest. Files are staged in your server profile. Deploy to use them in game.":
     active?.stage==="verify"?"Checking files and confirming the latest server manifest…":
     downloading?"Downloading and checking files…":"Review the list. Sync downloads missing files and checks each mod before saving the profile."}
   </p>
   {active&&active.totalFiles>0&&<progress className="w-full accent-sky-400" aria-label="Files staged" value={active.completedFiles} max={active.totalFiles}/>}
   <ol className="divide-y divide-white/5 max-h-[35vh] overflow-auto">{report.units.map((u,i)=>{
     files+=u.files;
     const staged=active&&files<=active.completedFiles;
     const current=active&&!staged&&files-u.files<=active.completedFiles;
     return <li key={i} className="flex gap-3 py-2 items-center">
       <span className="text-zinc-500">{i+1}</span>
       <div className="flex-1 min-w-0 break-words">{u.name} {u.version}<p className="text-zinc-400">{u.lane} · {u.files} files {u.native?"· DLL":""} · {formatBytes(u.bytes)}</p></div>
       {done?<span className="inline-flex items-center gap-1 text-emerald-300"><CheckCircle2 size={15}/>Verified</span>:
        staged?<span className="inline-flex items-center gap-1 text-sky-400"><CheckCircle2 size={15}/>Downloaded</span>:
        current?<span className="inline-flex items-center gap-1 text-zinc-300"><Loader2 className="animate-spin" size={14}/>Checking</span>:
        <span className="inline-flex items-center gap-1 text-zinc-400"><Circle size={14}/>{error?"Unverified":"Pending"}</span>}
     </li>
   })}</ol>
   {done?<div className="flex justify-end gap-2">
     <button disabled={working} className={btn} onClick={close}>Done</button>
     {openProfile&&<button disabled={working} className={btn+" text-amber-200"} onClick={()=>{close();openProfile(done)}}>Open server profile</button>}
   </div>:error?<div className="flex justify-end gap-2"><button className={btn} onClick={close}>Cancel</button><button disabled={working} className={btn} onClick={check}>Review again</button></div>:<>
   {!report.units.length&&<p>This host publishes no compatible mods. Sync will clear non-master mods from its synced profile.</p>}
   <label className="flex gap-2 items-start leading-relaxed"><input type="checkbox" className="accent-amber-300 mt-1" disabled={working} checked={trusted} onChange={e=>trust(e.target.checked)}/>I trust this host to supply scripts, DLLs and future changes. Sync will follow this server while open and store any password in the system credential store. Deploy separately.</label>
   <div className="flex justify-end gap-2"><button disabled={working} className={btn} onClick={close}>Cancel</button><button className={btn+" text-amber-200"} disabled={working||!trusted} onClick={sync}><DownloadCloud size={14}/>{working?"Syncing…":"Download & follow"}</button></div>
   </>}
  </div>}
 </dialog>
}
