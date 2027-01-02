import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Download, Pause, Image } from "lucide-react";
type Status={count:number;total:number;active:boolean;bytes:number};
export function RecordIcons({ready}:{ready:(value:boolean)=>void}){
  const [status,setStatus]=useState<Status>();
  const [notice,setNotice]=useState("");
  const readyRef=useRef(ready);
  readyRef.current=ready;
  const mountedRef=useRef(true);
  const seqRef=useRef(0);
  const busyRef=useRef(false);
  useEffect(()=>{
    mountedRef.current=true;
    return ()=>{mountedRef.current=false;++seqRef.current};
  },[]);
  useEffect(()=>{
    let live=true;
    let timer:ReturnType<typeof setTimeout>|undefined;
    async function read(){
      const seq=++seqRef.current;
      try{
        const data=await invoke<Status>("record_icon_status");
        if(!live || !mountedRef.current || seq!==seqRef.current)return;
        readyRef.current(data.count>0);setStatus(data);
        if(data.active)timer=setTimeout(read,950);
      }catch(e){if(live && mountedRef.current && seq===seqRef.current)setNotice(String(e))}
    }
    void read();
    return ()=>{live=false;if(timer!==undefined)clearTimeout(timer)};
  },[status?.active]);
  async function download(){
    if(!status || busyRef.current)return;
    busyRef.current=true;
    setNotice("");
    const seq=++seqRef.current;
    try{
      if(status.active){await invoke("pause_record_icons");return}
      const promise=invoke<Status>("download_record_icons");
      setStatus({...status,active:true});
      const data=await promise;
      if(!mountedRef.current || seq!==seqRef.current)return;
      readyRef.current(data.count>0);setStatus(data);
    }catch(e){
      if(mountedRef.current){setNotice(String(e));setStatus(prev=>prev&&{...prev,active:false})}
    }finally{
      busyRef.current=false;
    }
  }
  const complete=status&&status.count===status.total;
  return <div className="text-xs">
    {status&&<div className="flex gap-3 items-center">
      <Image size={15} className="shrink-0 text-zinc-400"/>
      <div className="flex-1"><span className="text-zinc-200">RSDW Archive icons</span>
        <p className="text-[11px] mt-0.5 text-zinc-400">{complete?status.total+" icons installed":status.active||status.count?status.count+" / "+status.total+" verified":"Optional · "+(status.bytes/1048576).toFixed(1)+" MB"}</p>
      </div>
      {!complete&&<button className="inline-flex items-center gap-1.5 text-zinc-200 px-2.5 py-1.5 border border-white/10 rounded-md hover:bg-white/5" onClick={download}>
        {status.active?<Pause size={12}/>:<Download size={12}/>}
        {status.active?"Pause":status.count?"Resume":"Download pack"}
      </button>}
    </div>}
    {status?.active&&<progress className="h-1 w-full accent-amber-200" value={status.count} max={status.total}/>}
    {notice&&<p className="text-amber-100 mt-1">{notice}</p>}
  </div>
}
export function RecordIcon({name}:{name?:string}){
  const [src,setSrc]=useState<string>();
  useEffect(()=>{
    let live=true;setSrc(undefined);
    if(name)invoke<string|null>("record_icon",{name}).then(value=>{if(live&&value)setSrc(value)}).catch(()=>{});
    return ()=>{live=false};
  },[name]);
  return <span className="w-8 h-8 shrink-0">{src&&<img src={src} className="object-contain h-8 w-8" alt=""/>}</span>
}
