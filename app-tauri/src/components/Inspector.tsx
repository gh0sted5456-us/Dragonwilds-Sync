import { useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { X, Star } from "lucide-react";
import {SourceCard} from "./SourceCard";
import type {DiskSource} from "../lib/modOrigins";
import type {LocalModRef} from "../lib/modFamilyMatcher";
import { fileActions } from "./ItemMenu";
import { safeStorageGet, safeStorageRemove, safeStorageSet } from "../lib/storage";
import { LANE_LABELS, type ModRecord, type ArchiveInspection } from "../types";

export function Drawer({title,subtitle,close,children}:{title:string;subtitle:string;close:()=>void;children:ReactNode}){
  const ref=useRef<HTMLDialogElement>(null);
  const closeRef=useRef(close);
  closeRef.current=close;
  useEffect(()=>{
    const el=ref.current!;
    if(!el.open) el.showModal();
    const onWeb=()=>closeRef.current();
    window.addEventListener("sync-open-web",onWeb);
    return ()=>{window.removeEventListener("sync-open-web",onWeb);if(el.open)el.close()};
  },[]);
  return createPortal(<dialog ref={ref} aria-label={title}
    onCancel={e=>{
      e.preventDefault();
      const openDialogs = Array.from(document.querySelectorAll("dialog[open]"));
      if(document.querySelector("dialog[data-top-modal][open]") || (openDialogs.length > 1 && openDialogs[openDialogs.length - 1] !== ref.current)) return;
      closeRef.current();
    }}
    onPointerDown={e=>{
      if(e.button !== 0) return;
      const openDialogs = Array.from(document.querySelectorAll("dialog[open]"));
      if(document.querySelector("dialog[data-top-modal][open]") || (openDialogs.length > 1 && openDialogs[openDialogs.length - 1] !== ref.current)) return;
      if(e.target===e.currentTarget&&e.clientX<e.currentTarget.getBoundingClientRect().left)closeRef.current();
    }}
    onContextMenu={e=>e.stopPropagation()} onKeyDown={e=>e.stopPropagation()}
    className="ml-auto mr-0 my-0 h-full max-h-full w-[min(410px,100vw)] max-w-full border-l border-white/10 bg-[#121318] text-zinc-200 shadow-2xl backdrop:bg-black/45 text-xs">
    <div className="sticky top-0 z-10 flex items-center justify-between gap-3 p-5 border-b border-white/10 bg-[#16171d]">
      <div className="min-w-0"><p className="uppercase text-[10px] tracking-widest text-amber-200">{subtitle}</p>
      <h2 className="mt-1 text-base font-semibold break-words">{title}</h2></div>
      <button type="button" aria-label="Close panel" onClick={close} className="p-2 rounded-lg hover:bg-white/10"><X size={17}/></button>
    </div>
    <div className="p-5 space-y-4">{children}</div>
  </dialog>,document.body);
}

type Detail={origin?:DiskSource;profile?:string;name:string;path:string;kind:string;fields:Record<string,string|number|null|undefined>};
type Installed=DiskSource & {name:string;path:string;version?:string|null;lane:string;enabled:boolean|null;managedId?:string;stagedOnly?:boolean;identity?:ArchiveInspection["identity"];page?:string;project?:number|null};
export function installedInfo(m:Installed,kind="Installed mod"):Detail{
  const id=m.identity;
  return {origin:m,name:m.name,path:m.path,kind,fields:{
    Status:m.enabled==null?"Unlisted":m.enabled?"Enabled":"Disabled",Loader:m.lane,Version:m.version||id?.version,
    Author:id?.author||m.receipt?.author,Role:id?.runtimeRole,
    Management:m.stagedOnly?"Staged only":m.managedId?"Profile":"On disk"
  }};
}
export function profileInfo(m:ModRecord,enabled:boolean):Detail{
  return {profile:m.id,origin:{managedId:m.id,version:m.version,page:m.nexusUrl,project:m.nexusModId,
    receipt:{archive:m.archiveName??undefined,file:m.nexusFileId,project:m.nexusModId,version:m.version}},
    name:m.name,path:m.stagingPath,kind:"Staged mod",fields:{
    Status:enabled?"Enabled":"Disabled",Loader:LANE_LABELS[m.lane],Version:m.version,Author:m.author,
    Tags:m.tags?.join(", "),Master:m.isMaster?"Yes":"No",
    Installed:m.installedAt,Installer:m.fomodChoicesJson?"FOMOD":null
  }};
}
export function InspectName({info,style="",loadOrder=[],siblings,onToggleMods,onUninstallMods}:{info:Detail;style?:string;loadOrder?:string[];siblings?:LocalModRef[];onToggleMods?:(mods:LocalModRef[],enabled:boolean)=>Promise<void>;onUninstallMods?:(mods:LocalModRef[])=>Promise<void>}){
  const [open,setOpen]=useState(false);
  const key="sync.item."+info.path.toLowerCase().replace(/\.pak\.disabled$/,".pak");
  const [star,setStar]=useState(()=>!!info.path&&safeStorageGet(key+".star")==="1");
  const [error,setError]=useState("");
  function store(suffix:string,v:string){
    const ok=v?safeStorageSet(key+suffix,v):safeStorageRemove(key+suffix);
    if(ok){setError("");return true}
    setError("Local storage unavailable. Change was not saved.");return false
  }
  return <>
    <button type="button" data-inspect="" title={"Inspect "+info.name} onClick={()=>setOpen(true)}
      className={"inline-flex max-w-full min-w-0 items-center gap-1 hover:text-amber-200 hover:underline text-left "+style}>
      {star&&<Star size={12} className="fill-amber-200 text-amber-200 shrink-0"/>}<span className="truncate">{info.name}</span>
    </button>
    {open&&<Drawer title={info.name} subtitle={info.kind} close={()=>setOpen(false)}>
      {info.origin&&<SourceCard item={info.origin} profile={info.profile} modName={info.name} localPath={info.path} loadOrder={loadOrder} siblings={siblings} onToggleMods={onToggleMods} onUninstallMods={onUninstallMods?async(mods)=>{await onUninstallMods(mods);setOpen(false)}:undefined}/>}
      <dl className="divide-y divide-white/[.07]">
        {Object.entries({...info.fields,Path:info.path}).map(([label,value])=>value!=null&&value!==""?
          <div key={label} className="grid grid-cols-[6rem_1fr] gap-3 py-2.5"><dt className="text-zinc-400">{label}</dt><dd className="select-text break-words min-w-0">{value}</dd></div>:null)}
      </dl>
      {info.path&&<>
        <div className="flex flex-wrap gap-2">{fileActions(info.path).map(({label,icon:Icon,run})=>
          <button key={label} type="button" className="inline-flex gap-2 items-center border border-white/10 rounded-lg p-2 hover:bg-white/5"
            onClick={async()=>{try{await run()}catch(e){setError(String(e))}}}><Icon size={14}/>{label}</button>)}</div>
        <button type="button" aria-pressed={star} className="flex gap-2 items-center text-amber-200 py-1"
          onClick={()=>{if(store(".star",star?"":"1"))setStar(!star)}}><Star size={14} fill={star?"currentColor":"none"}/>{star?"Remove favorite":"Mark as favorite"}</button>
        <label className="block">Personal notes
          <textarea rows={4} maxLength={3000} placeholder="Saved locally for this path" defaultValue={safeStorageGet(key+".notes")||""}
            onChange={e=>store(".notes",e.target.value)} className="block w-full mt-2 bg-black/20 border border-white/10 rounded-lg p-3"/>
        </label>
      </>}
      {error&&<p role="alert" className="text-rose-200">{error}</p>}
    </Drawer>}
  </>;
}
