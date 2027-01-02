import { Globe, User } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { api } from "../lib/tauri";
import type { DiscoveredSaveFile } from "../types";

export function ModeIcon({mode,size=20}:{mode?:string;size?:number}){
  if(!mode||!["Standard","Hard","Creative","Custom"].includes(mode))return null;
  const slug=mode==="Hard"?"hardcore":mode.toLowerCase();
  return <img alt="" width={size} height={size} className="shrink-0 object-contain" src={"/helpy/icons/world-mode-"+slug+".png"}/>;
}

export function SaveType({kind,mode}:{kind:string;mode?:string}){
  const world=kind==="world";
  const type=world?"World":"Character";
  const label=mode&&mode!=="Unknown"?mode+" "+type.toLowerCase():type;
  const Icon=world?Globe:User;
  return <span role="img" title={label} aria-label={label} className={"inline-flex shrink-0 items-center gap-1.5 "+(world?"text-emerald-300":"text-sky-300")}>
    <Icon size={14}/><ModeIcon mode={mode}/>
  </span>
}

// Inspect only visible rows, one at a time. A single compressed world can be large.
let queue=Promise.resolve();
const cache=new Map<string,string>();
export function LibraryType({save}:{save:DiscoveredSaveFile}){
  const ref=useRef<HTMLSpanElement>(null);
  const key=JSON.stringify([save.path,save.sizeBytes,save.modifiedAt]);
  const [mode,setMode]=useState(cache.get(key));
  useEffect(()=>{
    setMode(cache.get(key));
    if(cache.has(key))return;
    let visible=false,queued=false,disposed=false;
    const observer=new IntersectionObserver(([entry])=>{
      visible=entry.isIntersecting;
      if(!visible||queued||disposed)return;
      queued=true;
      queue=queue.then(async()=>{
        if(!visible||disposed){queued=false;return}
        observer.disconnect();
        const info=await api.inspectSavePlayType(save.path);
        if(cache.size>=500)cache.delete(cache.keys().next().value!);
        cache.set(key,info.detectedPlayType);
        if(!disposed)setMode(info.detectedPlayType);
      }).catch(()=>{ /* Keep the type icon when the mode cannot be verified. */ });
    });
    observer.observe(ref.current!);
    return ()=>{disposed=true;observer.disconnect()};
  },[key]);
  return <span ref={ref} className="inline-flex w-10 shrink-0"><SaveType kind={save.saveType} mode={mode}/></span>
}
