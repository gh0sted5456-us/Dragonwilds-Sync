import { createContext, useContext, useRef, useState, type MouseEvent } from "react";
import { Check, ListChecks } from "lucide-react";
import { confirm } from "./ConfirmationDialog";

type Row={id:string;name:string;enabled:boolean|null};
const button="inline-flex items-center gap-1.5 rounded-lg text-xs px-3 py-2 border border-white/10 hover:bg-white/5 disabled:opacity-40";
type Mode={selected:Set<string>;selectedRows:Set<string>;toggle:(id:string,range:boolean)=>void;locked:boolean};
export const Selection=createContext<Mode|null>(null);
export function Pick({id,name}:{id:string;name:string}){
  const mode=useContext(Selection);
  if(!mode||!mode.selectedRows.has(id))return null;
  const active=mode.selected.has(id);
  return <button aria-label={"Select "+name} aria-pressed={active} type="button" disabled={mode.locked}
    className={"p-1 rounded-md border "+(active?"border-amber-200/50 text-amber-200 bg-amber-200/10":"border-white/20 text-transparent")}
    onClick={(e:MouseEvent)=>mode.toggle(id,e.shiftKey)}><Check size={13}/></button>
}
export function useBulk(rows:Row[],locked:boolean,apply:(ids:string[],enabled:boolean)=>Promise<void>,location:string){
  const [editing,setEditing]=useState(false);
  const [ids,setIds]=useState<string[]>([]);
  const [working,setWorking]=useState(false);
  const [message,notify]=useState("");
  const anchor=useRef("");
  const selectedRows=new Set(rows.map(r=>r.id));
  const selected=new Set(ids.filter(id=>selectedRows.has(id)));
  const disabled=working||locked;
  function toggle(id:string,range:boolean){
    const first=rows.findIndex(r=>r.id===anchor.current),last=rows.findIndex(r=>r.id===id);
    if(range&&first>=0)for(const r of rows.slice(Math.min(first,last),Math.max(first,last)+1))selected.add(r.id);
    else if(selected.has(id))selected.delete(id);
    else selected.add(id);
    anchor.current=id;setIds([...selected]);
  }
  function reset(){setIds([]);anchor.current="";setEditing(false)}
  function affected(on:boolean){return rows.filter(r=>selected.has(r.id)&&r.enabled!==on)}
  async function run(on:boolean){
    const items=affected(on);
    const verb=on?"Enable":"Disable";
    if(disabled||!items.length)return;
    setWorking(true);notify("");
    try{
      if(!await confirm(verb+" "+items.length+(items.length===1?" mod in ":" mods in ")+location+"?\n\n"+items.slice(0,8).map(r=>r.name).join("\n")+(items.length>8?"\n… and "+(items.length-8)+" more":""),
        {title:verb+" selected mods?",okLabel:verb,cancelLabel:"Cancel"}))return;
      await apply(items.map(r=>r.id),on);
      notify((on?"Enabled ":"Disabled ")+items.length+(items.length===1?" mod.":" mods."));reset();
    }catch(e){notify(String(e));reset()}finally{setWorking(false)}
  }
  return {mode:editing?{selected,selectedRows,toggle,locked:disabled}:null,
    toolbar:<div className="flex flex-wrap gap-2 text-xs items-center">
      {editing?<><span className="text-zinc-300">{selected.size} selected</span>
      <button className={button} disabled={disabled} onClick={()=>setIds([...selectedRows])}>Select visible</button>
      <button className={button} disabled={disabled||!affected(true).length} onClick={()=>run(true)}>Enable selected</button>
      <button className={button} disabled={disabled||!affected(false).length} onClick={()=>run(false)}>Disable selected</button>
      <button className={button} disabled={disabled} onClick={reset}>Done</button>
      <span className="text-zinc-400">Shift selects a range. Core and protected items are excluded.</span></>:
      <button className={button} disabled={disabled||!rows.length} onClick={()=>{setEditing(true);notify("")}}><ListChecks size={14}/>Select mods</button>}
      {message&&<span role="status" className="text-zinc-300">{message}</span>}
    </div>};
}
