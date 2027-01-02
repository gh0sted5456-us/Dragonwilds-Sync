import { useEffect, useRef, useState } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { X } from "lucide-react";
import "./intro.css";

export function Intro({background, finish}:{background:string; finish:()=>void}) {
  const ref=useRef<HTMLDialogElement>(null);
  const [leaving,setLeaving]=useState(false);
  const finishRef=useRef(finish);finishRef.current=finish;
  useEffect(()=>{
    const dialog=ref.current!;
    dialog.showModal();
    function key(e:KeyboardEvent){
      if (e.key==="Enter" || e.key==="Escape"){
        e.preventDefault();
        e.stopPropagation();
        if(!e.repeat)setLeaving(true);
      }
    }
    window.addEventListener("keydown",key,true);
    return ()=>{window.removeEventListener("keydown",key,true);dialog.close()};
  },[]);
  useEffect(()=>{
    if(!leaving)return;
    const id=setTimeout(()=>finishRef.current(),matchMedia("(prefers-reduced-motion: reduce)").matches?50:650);
    return ()=>clearTimeout(id);
  },[leaving]);
  return <dialog ref={ref} className={"sync-intro"+(leaving?" leaving":"")} aria-modal="true" aria-label="Welcome to Dragonwilds Sync" onCancel={e=>{e.preventDefault();setLeaving(true)}}>
    <img src={background} alt="" className="intro-scene"/>
    <button className="intro-enter" onClick={()=>setLeaving(true)} aria-label="Enter Dragonwilds Sync">
      <span className="intro-art">
        <svg viewBox="0 0 1254 1254" aria-hidden="true"><use href="/dragonwilds-sync.svg#dragon"/></svg>
        <img alt="RuneScape Dragonwilds" src="/rsdw/dragonwilds-wordmark.png"/>
      </span>
      <span className="intro-name">SYNC</span>
      <span className="intro-prompt">Press <kbd>Enter</kbd> to continue</span>
    </button>
    <div data-tauri-drag-region className="absolute inset-x-0 top-0 h-11"/>
    <button data-pad-ignore aria-label="Close launcher" onClick={()=>void getCurrentWindow().close()} className="absolute right-0 top-0 p-3 text-white/60 hover:bg-rose-600 hover:text-white"><X size={16}/></button>
  </dialog>
}
