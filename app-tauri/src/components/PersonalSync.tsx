import {useEffect,useRef,useState} from "react";
import {invoke} from "@tauri-apps/api/core";
import {open,save} from "@tauri-apps/plugin-dialog";
import {FolderOpen,ShieldCheck} from "lucide-react";
import {api} from "../lib/tauri";
import type {ArchiveInspection,DiscoveredSaveFile,ProfileRecord} from "../types";

type Link={file:string;profiles:string[];saves:string[];auto:boolean};
type Report={revision:string;nexus:boolean;curseforge:boolean;items:{name:string;mods:string[];saves:number;updated:string;excluded:number;platform:string}[]};
type Props={incoming?:{syncFile?:string};review:(inspection:ArchiveInspection)=>void;refresh:()=>Promise<void>;discord:()=>void};
const btn="inline-flex items-center justify-center gap-2 rounded-lg border border-white/10 bg-white/5 px-3 py-2 hover:bg-white/10 disabled:opacity-40";
const input="min-w-0 flex-1 bg-black/25 border border-white/10 p-2 rounded-lg";
const run=<T,>(action:string,request:object={})=>invoke<T>("personal_sync",{action,request});
const empty:Link={file:"",profiles:[],saves:[],auto:false};
export function PersonalSync({incoming,review,refresh,discord}:Props){
 const panel=useRef<HTMLDetailsElement>(null);
 useEffect(()=>{
   if(incoming?.syncFile===undefined||!panel.current)return;
   panel.current.open=true;
   reset();type("");write(!incoming.syncFile);path(incoming.syncFile);
   const frame=requestAnimationFrame(()=>panel.current?.scrollIntoView({block:"nearest"}));
   return()=>cancelAnimationFrame(frame)
 },[incoming]);
 const [link,set]=useState<Link>(empty),[outgoing,write]=useState(true),[busy,wait]=useState(false),[msg,notify]=useState("");
 const [profiles,list]=useState<ProfileRecord[]>([]),[saves,files]=useState<DiscoveredSaveFile[]>([]);
 const [keys,include]=useState(false),[code,type]=useState(""),[sent,reveal]=useState(""),[source,path]=useState(""),[report,show]=useState<Report>();
 const [trusted,trust]=useState(false),[automatic,active]=useState(false);
 const file=outgoing?link.file:source;
 useEffect(()=>{run<{link:Link|null}>("status").then(({link})=>{if(link){set(link);active(link.auto)}}).catch(e=>notify(String(e)));
   api.listProfiles().then(v=>list(v.filter(p=>!p.isServerProfile&&!p.syncEndpoint))).catch(e=>notify(String(e)));
 },[]);
 useEffect(()=>{if(!sent)return;const id=setTimeout(()=>reveal(""),60000);return()=>clearTimeout(id)},[sent]);
 function reset(){show(undefined);notify("");trust(false);reveal("")}
 function change(s:string){reset();if(outgoing)set({...link,file:s});else path(s)}
 async function browse(){
   const options={filters:[{name:"Encrypted Sync file",extensions:["sync"]}]};
   try{const p=outgoing?await save({...options,defaultPath:"Dragonwilds.sync"}):await open({...options,multiple:false});if(p)change(p)}catch(e){notify(String(e))}
 }
 function toggle(key:"saves"|"profiles",id:string){
   const a=link[key];set({...link,[key]:a.includes(id)?a.filter(v=>v!==id):[...a,id]});
 }
 async function act(action:string,index?:number){
   wait(true);notify("");
   try{
    if(action==="publish"||action==="reveal"){
     const value=await run<{code:string}>(action,{...link,keys});
     reveal(value.code);
     if(action==="publish"){active(link.auto&&!keys);notify("Encrypted file saved. Give your other PC the code separately.")}
    }else if(action==="pause"){
     await run("pause");active(false);set({...link,auto:false});notify("Automatic updates paused.");
    }else if(action==="preview"){
     show(await run<Report>(action,{file,code}));trust(false);
    }else if(trusted&&report){
     const result=await run<{added?:number;review?:ArchiveInspection;profile?:string}>(action,{file,code,revision:report.revision,index});
     if(result.review){review(result.review);return}
     await refresh();notify(result.profile?"Added "+result.profile+". Review it in Profiles & Mods.":result.added+" new keys saved. Existing keys kept.");
    }
   }catch(e){notify(String(e))}finally{wait(false)}
 }
 return <details ref={panel} className="border-t border-white/10 pt-4 text-xs" onToggle={e=>{if(!e.currentTarget.open){reset();type("")}}}>
  <summary className="cursor-pointer font-semibold text-sm">Sync Profile · LAN {automatic&&" · Auto-update on"}</summary>
  <fieldset className="mt-3 space-y-3" disabled={busy}>
   <p className="text-zinc-400">One encrypted .sync file on a private Windows network share. Write from one PC and open on another. Use a network path, even on the host PC. Keep the code before switching output files.</p>
   <div className="flex flex-wrap gap-2">{["Create / update","Open .sync"].map((s,i)=><button key={s} className={btn+" aria-pressed:text-amber-200 aria-pressed:bg-amber-200/10"} aria-pressed={outgoing===(i===0)} onClick={()=>{reset();write(!i);type("")}}>{s}</button>)}<button className="ml-auto text-zinc-300" onClick={discord}>Discord status</button></div>
   <div className="flex gap-2"><input className={input} aria-label="LAN file" placeholder="\\192.168.1.20\Games\Dragonwilds.sync" value={file} onChange={e=>change(e.target.value)}/><button className={btn} onClick={browse}><FolderOpen size={14}/>Browse</button></div>
   {outgoing?<><div className="grid gap-3 md:grid-cols-2">
    <section><b>Local profiles</b><div className="max-h-40 overflow-auto mt-2">{profiles.map(p=><label key={p.id} className="block py-1"><input className="accent-amber-300 mr-2" type="checkbox" checked={link.profiles.includes(p.id)} onChange={()=>toggle("profiles",p.id)}/>{p.name} · {p.storePlatform}</label>)}</div></section>
    <section><button onClick={()=>api.discoverWorldsAndSaves().then(files).catch(e=>notify(String(e)))} className="text-amber-200">Find worlds &amp; characters ({link.saves.length} selected)</button>
     <div className="max-h-40 overflow-auto mt-2">{saves.map(s=><label key={s.path} className="block py-1" title={s.path}><input type="checkbox" className="accent-amber-300 mr-2" checked={link.saves.includes(s.path)} onChange={()=>toggle("saves",s.path)}/>{s.name} · {s.saveType} · {s.wgsSlot||s.sourceLabel}</label>)}</div>
     {!!link.saves.length&&<button onClick={()=>set({...link,saves:[]})}>Clear selected saves</button>}</section>
   </div>
   <p className="text-zinc-400">Includes compatible staged mods and their order. Loaders, master mods, browser sessions and game files stay local. Use only with your own devices.</p>
   <label className="block"><input type="checkbox" className="accent-amber-300 mr-2" checked={keys} onChange={e=>{include(e.target.checked);set({...link,auto:false})}}/>Include Nexus and CurseForge API keys</label>
   {keys?<p className="text-amber-200">Anyone with this file and code can use your keys. After transfer, update the file without keys. Automatic updates are disabled for this export.</p>:
    <label className="block"><input type="checkbox" className="accent-amber-300 mr-2" checked={link.auto} onChange={e=>set({...link,auto:e.target.checked})}/>Refresh changed files every five minutes while Sync is open</label>}
   <div className="flex flex-wrap gap-2"><button className={btn+" text-amber-200"} disabled={!file||(!keys&&!link.profiles.length&&!link.saves.length)} onClick={()=>act("publish")}><ShieldCheck size={14}/>Save .sync</button>
   {automatic&&<button className={btn} onClick={()=>act("pause")}>Pause updates</button>}
   <button className={btn} onClick={()=>sent?reveal(""):act("reveal")}>{sent?"Hide code":"Show last code"}</button></div>
   {sent&&<input aria-label="Private pairing code" className={input+" w-full font-mono"} readOnly value={sent} onFocus={e=>e.target.select()}/>}</>:<>
    <div className="flex gap-2"><input className={input} aria-label="Pairing code" type="password" autoComplete="off" value={code} onChange={e=>{reset();type(e.target.value)}} placeholder="Private DWP1- code"/><button className={btn} onClick={()=>act("preview")} disabled={!code||!file}>Review file</button></div>
    {report&&<>
      <label className="block"><input type="checkbox" className="accent-amber-300 mr-2" checked={trusted} onChange={e=>trust(e.target.checked)}/>I trust this PC and its mods, including scripts and DLLs. Import separate copies.</label>
      {report.items.map((it,i)=><div key={i} className="border-t border-white/10 pt-3 flex gap-2 items-start"><div className="flex-1">
        <b>{it.name}</b><p className="text-zinc-400">{new Date(it.updated).toLocaleString()} · {it.saves?it.saves+" saves":it.platform+" · "+it.mods.length+" mods · "+it.excluded+" excluded"}</p>
        {!!it.mods.length&&<details><summary className="cursor-pointer mt-1">Review mods</summary><p className="break-words">{it.mods.join(", ")}</p></details>}</div>
        <button className={btn} disabled={!trusted} onClick={()=>act("receive",i)}>{it.saves?"Review saves":"Import profile"}</button></div>)}
      {(report.nexus||report.curseforge)&&<button disabled={!trusted} className={btn} onClick={()=>act("getKeys")}>Import missing {[report.nexus&&"Nexus",report.curseforge&&"CurseForge"].filter(Boolean).join(" & ")} keys</button>}
    </>}
   </>}
  </fieldset>
  <p role="status" className="text-amber-200 mt-2 break-all">{busy?"Checking files…":msg}</p>
 </details>
}
