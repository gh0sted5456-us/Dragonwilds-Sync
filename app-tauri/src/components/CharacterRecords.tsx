import { useEffect, useMemo, useRef, useState } from "react";
import { RecordIcon } from "./RecordIcons";
import { Check, ChevronLeft, ChevronRight, Plus, Search, X } from "lucide-react";

export type Row = {key:string; total:number; added:number; updated:number; available:number; catalog:number; owned?:string[]; started?:string[]};
export type Item = {id:string; count:number};
type Entry = {id:string; name:string; group:string; code:string; stack?:number; icon?:string};
export type Catalog = {version:string; groups:Record<string,Entry[]>};
export type Choices = Record<string,string[]>;
export const labels:Record<string,string> = {
  ItemsPickedUp:"Discovered items", RecipesUnlocked:"Recipes", BuildingsUnlocked:"Building pieces",
  SpellsUnlocked:"Spells", PrayersUnlocked:"Prayers", UnlockedEntries:"Journal & lore", Quests:"Quests", Inventory:"Inventory"
};
const kinds:Record<string,string> = {ItemsPickedUp:"Item",RecipesUnlocked:"Recipe",BuildingsUnlocked:"Building",SpellsUnlocked:"Spell",PrayersUnlocked:"Prayer",UnlockedEntries:"Journal",Quests:"Quest",Inventory:"Item"};
const control="rounded-md border border-white/10 bg-white/[.03] px-2.5 py-1.5 text-zinc-200 disabled:opacity-40";
const button=control+" inline-flex items-center justify-center gap-1.5 hover:bg-white/[.07]";
const pageSize=40;
const normalize=(s:string)=>s.toLowerCase().replace(/[_-]/g," ");
const hints:Record<string,string>={
  ItemsPickedUp:"Adds discoveries. Use Inventory to give your character an item.",
  RecipesUnlocked:"Unlocks crafting recipes. Journal pages are separate.",
  UnlockedEntries:"Adds pages to the journal. Filter by Lore to see notes and stories.",
  Quests:"Check a quest to mark it complete. Rewards and world events are separate. Existing objectives are kept.",
  Inventory:"Each stack uses a free inventory slot. Owned items stay in place."
};

export function CharacterRecords({icons,initial,catalog,rows,choices,items,unlock,close,apply}:{
  icons:boolean; initial:string; catalog:Catalog; rows:Row[]; choices:Choices; items:Item[]; unlock:string[];
  close:()=>void; apply:(choices:Choices,items:Item[],unlock:string[])=>void;
}){
  const modal=useRef<HTMLDialogElement>(null);
  const scroll=useRef<HTMLDivElement>(null);
  const [key,setKey]=useState(initial);
  const [search,setSearch]=useState("");
  const [group,setGroup]=useState("");
  const [view,setView]=useState("");
  const [page,setPage]=useState(0);
  const [draft,setDraft]=useState(choices);
  const [bulk,setBulk]=useState(unlock);
  const [bag,setBag]=useState(items);
  const [quantity,setQuantity]=useState<Record<string,number>>({});
  const entries=catalog.groups[kinds[key]];
  const row=rows.find(r=>r.key===key)!;
  const inventory=key==="Inventory", quest=key==="Quests";
  const owned=new Set(row.owned), started=new Set(row.started);
  const marked=new Set(inventory?bag.map(i=>i.id):bulk.includes(key)?entries.map(e=>e.id):draft[key]);
  const groups=useMemo(()=>[...new Set(entries.map(e=>e.group))].sort(),[entries]);
  const terms=normalize(search.trim()).split(/\s+/);
  const matches=entries.filter(e=>{
    if(group&&e.group!==group)return false;
    if(view==="available"&&owned.has(e.id)||view==="owned"&&!owned.has(e.id)||view==="selected"&&(!marked.has(e.id)||owned.has(e.id)))return false;
    const haystack=normalize([e.name,e.code,e.id,e.group].join(" "));
    return terms.every(t=>haystack.includes(t));
  });
  const last=Math.max(0,Math.ceil(matches.length/pageSize)-1);
  const index=Math.min(page,last);
  const selected=entries.filter(e=>!owned.has(e.id)&&marked.has(e.id)).length;
  const available=matches.filter(e=>!owned.has(e.id));
  const all=available.length>0&&available.every(e=>marked.has(e.id));
  function toggle(ids:string[],remove:boolean){
    const values=new Set([...marked].filter(i=>!owned.has(i)));
    for(const id of ids)if(remove)values.delete(id);else values.add(id);
    setDraft({...draft,[key]:[...values]});
    setBulk(bulk.filter(k=>k!==key));
  }
  useEffect(()=>{const el=modal.current!;el.showModal();return ()=>el.close()},[]);
  useEffect(()=>{scroll.current?.scrollTo(0,0)},[index,key,search,group,view]);
  return <dialog data-record-picker ref={modal} aria-label="Character records" onCancel={e=>{e.preventDefault();close()}}
    className="m-auto w-[min(940px,94vw)] max-w-none h-[min(710px,90vh)] max-h-none rounded-xl border border-white/10 bg-[#101015] text-zinc-300 text-xs shadow-2xl backdrop:bg-black/60">
    <div className="h-full flex flex-col">
      <header className="flex items-center justify-between px-5 py-3.5 border-b border-white/[.08]">
        <h3 className="font-semibold text-sm text-zinc-100">Character records</h3>
        <div className="flex items-center gap-4"><span className="text-zinc-400">RSDW Archive · {catalog.version}</span><button aria-label="Close without applying" onClick={close}><X size={16}/></button></div>
      </header>
      <div className="flex min-h-0 flex-1">
        <nav aria-label="Record categories" className="bg-black/15 border-r border-white/[.075] p-2.5 w-44 shrink-0 overflow-y-auto space-y-0.5">
          {rows.map(r=>{
            const n=r.key==="Inventory"?bag.length:bulk.includes(r.key)?r.catalog-(r.owned?.length||0):draft[r.key]?.filter(id=>!r.owned?.includes(id)).length;
            return <button key={r.key} aria-pressed={r.key===key} data-category={r.key} onClick={()=>{setKey(r.key);setSearch("");setGroup("");setView("");setPage(0)}}
              className={"flex w-full items-center justify-between gap-1 px-2.5 py-2.5 rounded-md text-left "+(key===r.key?"text-amber-100 bg-white/[.07]":"text-zinc-400 hover:bg-white/5")}>
              {labels[r.key]}{!!n&&<span className="text-[10px] tabular-nums text-amber-200/90">+{n}</span>}
            </button>
          })}
        </nav>
        <section className="flex-1 min-w-0 flex flex-col">
          <div className="px-4 pt-3 pb-2 space-y-2 border-b border-white/[.07]">
            <div className="flex gap-2">
              <label className={control+" flex flex-1 items-center gap-2 min-w-0"}><Search className="text-zinc-500 shrink-0" size={14}/>
                <input autoFocus type="search" aria-label="Search records" placeholder="Search by name or ID" value={search}
                  className="bg-transparent outline-none min-w-0 flex-1" onChange={e=>{setSearch(e.target.value);setPage(0)}}/></label>
              {groups.length>1&&<select aria-label="Record group" value={group} onChange={e=>{setGroup(e.target.value);setPage(0)}} className={control+" max-w-[29%]"}>
                <option value="">All groups</option>{groups.map(g=><option key={g}>{g}</option>)}</select>}
              <select aria-label="Record status" className={control} value={view} onChange={e=>{setView(e.target.value);setPage(0)}}>
                <option value="">All records</option>{!inventory&&<><option value="available">Available</option><option value="owned">{quest?"Completed":"Already added"}</option></>}
                <option value="selected">Selected</option>
              </select>
            </div>
            <p className={"leading-relaxed "+(quest?"text-amber-100/80":"text-zinc-400")}>{hints[key]||"Choose individual entries or select all matches."}</p>
            <div className="flex justify-between gap-3 items-center min-h-5 text-zinc-400">
              <span>{matches.length.toLocaleString()} results · {inventory?bag.length+" stacks":selected+" selected"}</span>
              {!quest&&!inventory&&available.length>0&&<button className="text-zinc-200 hover:underline" onClick={()=>toggle(available.map(e=>e.id),all)}>{all?"Deselect matches":"Select matches"} ({available.length})</button>}
              {quest&&selected>0&&<button onClick={()=>toggle([...marked],true)}>Clear completions</button>}
            </div>
          </div>
          <div ref={scroll} className="min-h-0 flex-1 overflow-y-auto divide-y divide-white/[.055]">
            {matches.slice(index*pageSize,(index+1)*pageSize).map(e=>{
              const has=owned.has(e.id);
              const amount=quantity[e.id]??1, max=e.stack??1;
              const details=<>{icons&&<RecordIcon name={e.icon}/>}<span className="min-w-0 flex-1">
                <span className="block truncate text-zinc-200 font-medium" title={e.name}>{e.name}</span>
                <span className="block truncate mt-0.5 text-[11px] text-zinc-500">{e.group} · {e.code||e.id}</span>
              </span></>;
              const style="flex items-center gap-3 py-2 px-4 hover:bg-white/[.025]";
              if(inventory){
                const stacks=bag.filter(i=>i.id===e.id);
                return <div className={style} key={e.id} title={e.id}>{details}
                  {stacks.length>0&&<button title="Remove these stacks" onClick={()=>setBag(bag.filter(i=>i.id!==e.id))} className="flex gap-1 items-center text-zinc-400">×{stacks.reduce((n,i)=>n+i.count,0)} <X size={11}/></button>}
                  <input aria-label={"Quantity of "+e.name} className={control+" w-[76px]"} type="number" min={1} max={max} value={amount||""} title={"Stack limit "+max} onChange={ev=>setQuantity({...quantity,[e.id]:Number(ev.target.value)})}/>
                  <button className={button} disabled={amount<1||amount>max||!Number.isInteger(amount)||bag.length>=100} onClick={()=>setBag([...bag,{id:e.id,count:amount}])}><Plus size={12}/>Add</button>
                </div>
              }
              return <label key={e.id} title={e.id} className={style+(has?" opacity-60":" cursor-pointer")}>
                <input type="checkbox" aria-label={e.name} data-record={e.id} className="accent-amber-200" checked={has||marked.has(e.id)} disabled={has} onChange={()=>toggle([e.id],marked.has(e.id))}/>
                {details}
                <span className="text-[11px] text-zinc-400 shrink-0">{has?(quest?"Completed":"Already added"):marked.has(e.id)?<span className="text-amber-100">{quest?"Mark complete":"Selected"}</span>:started.has(e.id)?"In progress":""}</span>
              </label>
            })}
            {!matches.length&&<p className="text-zinc-500 text-center py-10">No matching records</p>}
          </div>
        </section>
      </div>
      <footer className="flex items-center justify-between px-4 py-3 border-t border-white/[.08]">
        <div className="flex items-center gap-3 tabular-nums"><button className={button} disabled={!index} aria-label="Previous page" onClick={()=>setPage(index-1)}><ChevronLeft size={14}/></button>
          {index+1} / {last+1}
          <button className={button} disabled={index>=last} aria-label="Next page" onClick={()=>setPage(index+1)}><ChevronRight size={14}/></button></div>
        <div className="flex gap-3 items-center">
          <button className="px-2 text-zinc-400 hover:text-zinc-200" onClick={close}>Cancel</button>
          <button className={button+" text-amber-100 border-amber-200/20"} onClick={()=>apply(draft,bag,bulk)}><Check size={14}/>Apply to preview</button>
        </div>
      </footer>
    </div>
  </dialog>
}
