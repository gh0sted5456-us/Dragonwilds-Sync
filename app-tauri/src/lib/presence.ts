import { useEffect, useState, useSyncExternalStore } from "react";
import { api } from "./tauri";
import { safeStorageJson, safeStorageSet } from "./storage";
import { useTauriEvent } from "./useTauriEvent";
import type { GamePlatform, NavTab } from "../types";

type Focus={view:string;provider?:string;title?:string};
type Slot="catalog"|"web"|"detail"|"files"|"source"|"home"|"saves";
type Options={store:boolean;titles:boolean;counts:boolean;worldDetails:boolean;worldNames:boolean};
const key="sync.presence.options";
function preferences():Options{
  const o=safeStorageJson<Record<string,unknown>>(key,{},(v):v is Record<string,unknown>=>!!v&&typeof v==="object"&&!Array.isArray(v));
  return {store:o.store!==false,titles:o.titles===true,counts:o.counts===true,worldDetails:o.worldDetails===true,worldNames:o.worldNames===true};
}
const listeners=new Set<()=>void>();
const subscribe=(notify:()=>void)=>{listeners.add(notify);return ()=>{listeners.delete(notify)}};
let focus:Partial<Record<Slot,Focus>>={};
const read=()=>focus;
function update(slot:Slot,next?:Focus){
  focus={...focus,[slot]:next};
  listeners.forEach(notify=>notify());
}
// Only catalog data can supply a title. Browser activity supplies the provider alone.
export function usePresenceFocus(slot:Slot,view:string,provider?:string,title?:string){
  useEffect(()=>{
    if(!view)return;
    const value={view,provider,title};
    update(slot,value);
    return ()=>{if(focus[slot]===value)update(slot)};
  },[slot,view,provider,title]);
}
export function usePresence(page:NavTab,web:boolean,platform:GamePlatform|undefined,enabled:number|undefined){
  const f=useSyncExternalStore(subscribe,read);
  const [options,setOptions]=useState(preferences);
  const [connected,setConnected]=useState(false);
  const [revision,reload]=useState(0);
  const current=page==="nexus"?(web?(f.web??{view:"web"}):f.files??f.detail??f.catalog):
    page==="profiles"?f.source:page==="home"?f.home:page==="saves"?f.saves:undefined;
  const [launching,launch]=useState(false);
  useTauriEvent("game-presence-changed",()=>{launch(false);reload(n=>n+1)});
  useEffect(()=>{
    if(!launching)return;
    const timer=window.setTimeout(()=>launch(false),90000);
    return ()=>window.clearTimeout(timer);
  },[launching]);
  const view=launching?"launching":current?.view||page;
  const provider=current?.provider;
  const title=options.titles?current?.title:undefined;
  const count=options.counts&&["profiles","home"].includes(view)?enabled:undefined;
  useEffect(()=>{
    if(!platform)return;
    let live=true;
    async function refresh(){
      try{
        const ok=await api.refreshDiscordPresence(view,options.store,provider,title,count,options.worldDetails,options.worldNames);
        if(live)setConnected(ok);
      }catch{if(live)setConnected(false)}
    }
    // Coalesce rapid navigation. The periodic refresh also reconnects Discord.
    const timer=window.setTimeout(refresh,600);
    const interval=window.setInterval(refresh,30000);
    return ()=>{live=false;window.clearTimeout(timer);window.clearInterval(interval)};
  },[platform,view,provider,title,count,options.store,options.worldDetails,options.worldNames,revision]);
  return {connected,options,launched:()=>launch(true),onSave:async()=>reload(n=>n+1),toggle:(field:keyof Options)=>{
    const next={...options,[field]:!options[field]};
    if(!next.worldDetails)next.worldNames=false;
    safeStorageSet(key,JSON.stringify(next));
    setOptions(next);
  }};
}
