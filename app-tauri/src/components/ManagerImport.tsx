import { BundledMod } from "./BundledMod";
import { useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";
import { ArrowDownToLine, FolderOpen, X } from "lucide-react";
import type { Collection } from "./CollectionPlan";
import { TopModalDialog } from "./TopModalDialog";

type Unit={name:string;categories:string[];lane:string;enabled:boolean;paths:string[];source:string;version:string;reason:string;project:number|null;file:number|null};
type Preview={units:Unit[];store:string;stamp:string;path:string};
const modes={relic:"Relic",vortex:"Vortex staging",deployed:"Vortex in game",mo2:"Mod Organizer 2",collection:"Collections"};
const btn="inline-flex items-center gap-1.5 rounded-lg border border-white/10 bg-white/5 px-3 py-2 hover:bg-white/10 disabled:opacity-45";
export function ManagerImport({close,done,assign,plan}:{plan:(c:Collection)=>void;assign:(entries:Record<string,string>)=>void;close:()=>void;done:(id:string)=>Promise<void>}){
 const [kind,setKind]=useState<keyof typeof modes>("relic");
 const [preview,show]=useState<Preview>();
 const [name,rename]=useState("Relic mods");
 const [busy,wait]=useState(false);
 const [error,report]=useState("");
 const [chosen,select]=useState<number[]>([]);
 const [categoryFile,setFile]=useState<string|null>(null);
 const [modsDir,setDir]=useState<string|null>(null);
 const [filter,search]=useState("");
 const [collectionSlug,setCollectionSlug]=useState("");
 const eligible=preview?.units.flatMap((u,i)=>u.reason?[]:[i])??[];
 const visible=(name:string)=>name.toLowerCase().includes(filter.toLowerCase());
 async function loadNexusCollection(){
   const target=collectionSlug.trim();
   if(!target||busy)return;
   wait(true);report("");
   try{
     const col=await invoke<Collection>("fetch_nexus_collection",{slugOrUrl:target});
     plan(col);
     close();
   }catch(e){report(String(e))}finally{wait(false)}
 }
 async function scan(auto:boolean){
  wait(true);report("");
  try{
    const file=kind==="collection";
    const path=auto?"":await open(kind==="mo2"?{title:"Select profiles / your profile / modlist.txt",filters:[{name:"MO2 modlist.txt",extensions:["txt"]}]}:file?{title:"Open a Dragonwilds collection",filters:[{name:"Collection",extensions:["json","zip","7z"]}]}:{title:kind==="vortex"?"Vortex staging folder":"Dragonwilds game folder",directory:true});
    if(typeof path!=="string")return;
    show(undefined);search("");
    if(file){plan(await invoke<Collection>("manager_import",{kind,path}));close();return}
    const data=await invoke<Preview>("manager_import",{kind,path,categoryFile,modsDir});
    show(data);select(data.units.flatMap((u,i)=>u.reason?[]:[i]));
  }catch(e){report(String(e))}finally{wait(false)}
 }
 async function run(){
   if(!preview||busy)return;
   wait(true);report("");
   try{
     const {id,categories}=await invoke<{id:string;categories:Record<string,string>}>("manager_import",{kind,path:preview.path,selection:chosen,stamp:preview.stamp,name,categoryFile,modsDir});
     assign(categories);
     close();await done(id);
   }catch(e){report(String(e))}finally{wait(false)}
 }
 return <TopModalDialog ariaLabel="Import mods" onClose={close} busy={busy} dismissOnBackdrop={false} widthClass="w-[min(48rem,94vw)]">
   <section className="flex flex-col w-full max-h-[88vh] rounded-2xl border border-white/15 bg-[#111217] shadow-2xl overflow-hidden">
    <div className="p-5 space-y-4 shrink-0">
      <div className="flex items-center gap-3"><ArrowDownToLine className="text-amber-300" size={18}/><h2 className="text-base font-semibold flex-1">Import mods</h2><button disabled={busy} aria-label="Close import" onClick={close}><X size={18}/></button></div>
      <div className="flex flex-wrap gap-2">{(Object.keys(modes) as Array<keyof typeof modes>).map(k=><button key={k} disabled={busy} aria-pressed={kind===k} className={btn+" aria-pressed:text-amber-200 aria-pressed:border-amber-300/40"} onClick={()=>{setKind(k);setFile(null);setDir(null);show(undefined);report("");search("");rename(k==="relic"?"Relic mods":k==="mo2"?"MO2 profile":"Vortex mods")}}>{modes[k]}</button>)}</div>
      <div className="leading-relaxed text-zinc-300">{{
        relic:"Read Relic’s saved game path or choose the game folder. This includes manually installed mods found alongside Relic mods.",
        vortex:"Choose the Dragonwilds staging folder from Vortex. Staged copies start disabled because this folder can include several Vortex profiles.",
        deployed:"Choose the deployed Dragonwilds game folder. Sync reads loader lists and installed files, including mods from other sources.",
        mo2:"Select profiles / your profile / modlist.txt. Sync reads priorities, enabled states, categories.dat and separators. Set a custom mods folder first if needed.",
        collection:"Paste any Nexus Mods Collection URL or slug to load its live Vortex manifest directly, or open a local collection.json / ZIP / 7z archive."
      }[kind]}</div>
      {kind==="collection"&&<form className="flex flex-wrap items-center gap-2" onSubmit={e=>{e.preventDefault();void loadNexusCollection()}}>
       <input
         disabled={busy}
         aria-label="Nexus Collection URL or slug"
         className="flex-1 min-w-[220px] rounded-lg px-3 py-2 bg-black/30 border border-white/10 text-zinc-100 placeholder:text-zinc-500 outline-none focus:border-amber-400/50"
         placeholder="Nexus Collection URL or slug (e.g. dxdk3y)"
         value={collectionSlug}
         onChange={e=>setCollectionSlug(e.target.value)}
       />
       <button type="submit" disabled={busy||!collectionSlug.trim()} className="inline-flex items-center gap-1.5 rounded-lg bg-amber-400 px-3 py-2 font-semibold text-black hover:bg-amber-300 disabled:opacity-45">
         <ArrowDownToLine size={14}/>Load from Nexus
       </button>
      </form>}
      {kind!=="collection"&&<div className="flex items-center gap-2">
       <button className={btn} disabled={busy} onClick={async()=>{
          const p=await open(kind==="mo2"?{directory:true,title:"Choose the MO2 mods folder"}:{title:kind==="relic"?"Relic categories.json":"Vortex state or Dragonwilds collection JSON",filters:[{name:"JSON",extensions:["json"]}]});
          if(typeof p==="string"){show(undefined);if(kind==="mo2")setDir(p);else setFile(p)}
       }}>{kind==="mo2"?"Custom mods folder":kind==="relic"?"Relic categories.json":"Vortex category JSON"}</button>
       {(modsDir||categoryFile)?<><span className="truncate flex-1" title={modsDir||categoryFile||""}>{modsDir||categoryFile}</span><button onClick={()=>{show(undefined);setFile(null);setDir(null)}}>Clear</button></>:<span className="text-zinc-400">{kind==="mo2"?"Optional":kind==="relic"?"Optional override for automatic detection":"Optional local state export or collection.json"}</span>}
      </div>}
      <div className="flex items-center gap-2">
       {(kind==="vortex"||kind==="relic")&&<button className={btn} disabled={busy} onClick={()=>scan(true)}>Auto-detect</button>}
       <button className={btn} disabled={busy} onClick={()=>scan(false)}><FolderOpen size={14}/>{kind==="collection"?"Open local collection file":"Choose folder"}</button>
       {preview&&<input aria-label="Filter mods" className="ml-auto rounded-lg p-2 bg-black/30 border border-white/10" placeholder="Filter mods" value={filter} onChange={e=>search(e.target.value)}/>}
       {busy&&<span className="animate-pulse text-amber-100">Working…</span>}
      </div>
      {error&&<p role="alert" className="text-rose-300 break-words">{error}</p>}
      {preview&&<>
        <p className="font-mono text-[11px] truncate text-zinc-400" title={preview.path}>{preview.path}</p>
        <div className="flex gap-3"><span className="mr-auto">{preview.units.length} found · {preview.store} · {preview.units.filter(u=>u.categories.length).length} categorized</span>
          <button onClick={()=>select(eligible)}>Select all</button><button onClick={()=>select([])}>Clear</button>
        </div>
      </>}
    </div>
    <div className="overflow-y-auto px-5 divide-y divide-white/10 bg-black/20">
      {preview?.units.map((u,i)=>visible(u.name)&&<label key={i} className="flex gap-3 py-3 items-center cursor-pointer" title={u.paths.join("\n")}>
        <input className="accent-amber-400" type="checkbox" disabled={busy||!!u.reason} checked={chosen.includes(i)} onChange={e=>select(e.target.checked?[...chosen,i]:chosen.filter(v=>v!==i))}/>
        <div className="flex-1 min-w-0"><BundledMod lane={u.lane} folder={u.paths[0]??u.name}/> <strong>{u.name}</strong> <span className="text-zinc-400">{u.version==="Imported"?"":u.version}</span><p className="text-zinc-400 truncate">{u.source}</p>{!!u.categories.length&&<p className="text-amber-200 truncate">{u.categories.join(" · ")}</p>}</div>
        <span className="text-zinc-400">{({"ue4ss_core":"UE4SS core","runeschema_core":"RuneSchema core","runeschema_mod":"RuneSchema","ue4ss_mod":"UE4SS","vanilla_pak":"PAK"} as Record<string,string>)[u.lane]??u.lane}</span>
        <span className={u.reason?"text-amber-200":"text-zinc-300"}>{u.reason||(u.enabled?"Enabled":"Disabled")}</span>
      </label>)}
    </div>
    {kind!=="collection"&&<div className="p-5 space-y-3 border-t border-white/10">
      <p className="text-zinc-400">Copies mods into a new profile. Originals and saves stay in place. Check the loader versions and stop the previous manager before deploying.</p>
      {preview&&<div className="flex gap-3"><input disabled={busy} aria-label="New profile name" maxLength={70} className="rounded-lg p-2 bg-black/30 border border-white/10 flex-1" value={name} onChange={e=>rename(e.target.value)}/>
      <button className="rounded-lg bg-amber-400 text-black font-semibold py-2 px-4 disabled:opacity-50" disabled={!chosen.length||!name.trim()||busy} onClick={run}>Copy {chosen.length} to new profile</button></div>}
    </div>}
   </section>
 </TopModalDialog>
}
