import { useLayoutEffect, useRef, useState } from "react";
import type { NavTab } from "../types";

// Persist only display preferences. Catalog results, navigation and live sessions stay in memory.
export function usePreference<T extends string=string>(key:string,initial:T,allowed?:readonly string[]){
  const storage="sync.view.v1."+key;
  const [value,set]=useState<T>(()=>{
    try{
      const saved=localStorage.getItem(storage);
      if(saved!==null&&(!allowed||allowed.includes(saved)))return saved as T;
    }catch{}
    return initial;
  });
  useLayoutEffect(()=>{try{localStorage.setItem(storage,value)}catch{}},[storage,value]);
  return [value,set] as const;
}

// Keep transient navigation state out of settings and off disk.
const memory=new Map<string,unknown>();
export function useRemember<T>(key:string,initial:T){
  const state=useState<T>(()=>memory.has(key)?memory.get(key) as T:initial);
  useLayoutEffect(()=>{memory.set(key,state[0])},[key,state[0]]);
  return state;
}

export function useNavigation(page:NavTab,scrollKey:string,go:(page:NavTab)=>void,blocked:boolean,sharing:boolean){
  const stack=useRef({items:[page],at:0});
  const positions=useRef(new Map<string,number>());
  const [navState,setNavState]=useState({canBack:false,canForward:false});

  const syncFlags=()=>{
    const h=stack.current;
    const canBack=h.at>0;
    const canForward=h.at<h.items.length-1;
    setNavState(prev=>(prev.canBack===canBack&&prev.canForward===canForward?prev:{canBack,canForward}));
  };

  const step=(delta:-1|1)=>{
    const h=stack.current;
    let at=h.at+delta;
    while(!sharing&&h.items[at]==="network")at+=delta;
    if(!h.items[at])return;
    h.at=at;
    syncFlags();
    go(h.items[at]);
  };

  useLayoutEffect(()=>{
    const h=stack.current;
    if(h.items[h.at]!==page){
      h.items=[...h.items.slice(0,h.at+1),page].slice(-60);
      h.at=h.items.length-1;
    }
    syncFlags();
  },[page]);
  useLayoutEffect(()=>{
    const main=document.querySelector("main");
    if(!main)return;
    const dest=positions.current.get(scrollKey)??0;
    let frame=0,attempt=0,stopped=false;
    function restore(){
      if(stopped||!main)return;
      main.scrollTop=dest;
      if(main.scrollTop+1<dest&&attempt++<90)frame=requestAnimationFrame(restore);
    }
    const stop=()=>{stopped=true};
    const save=()=>positions.current.set(scrollKey,main.scrollTop);
    restore();
    main.addEventListener("scroll",save);
    for(const type of ["wheel","pointerdown","keydown"])main.addEventListener(type,stop);
    return ()=>{
      cancelAnimationFrame(frame);
      main.removeEventListener("scroll",save);
      for(const type of ["wheel","pointerdown","keydown"])main.removeEventListener(type,stop);
    };
  },[scrollKey]);
  useLayoutEffect(()=>{
    if(blocked)return;
    function navigate(e:KeyboardEvent|MouseEvent){
      const delta="key" in e ? (e.altKey&&!e.repeat?(e.key==="ArrowLeft"?-1:e.key==="ArrowRight"?1:0):0)
        : e.button===3?-1:e.button===4?1:0;
      if(!delta||e.defaultPrevented||document.querySelector('dialog[open],[aria-modal=true],[role=menu]')||
        (e.target instanceof HTMLElement&&e.target.closest('input,textarea,select,[contenteditable=true]')))return;
      e.preventDefault();
      step(delta as -1|1);
    }
    window.addEventListener("keydown",navigate);
    window.addEventListener("mouseup",navigate);
    return ()=>{window.removeEventListener("keydown",navigate);window.removeEventListener("mouseup",navigate)};
  },[go,blocked,sharing]);

  return {
    canBack: navState.canBack,
    canForward: navState.canForward,
    back: ()=>step(-1),
    forward: ()=>step(1),
  };
}
