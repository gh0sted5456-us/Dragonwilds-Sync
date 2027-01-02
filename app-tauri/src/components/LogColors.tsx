import {useMemo,useState} from "react";
import {accepts,classify,signals,type SignalFilter} from "../lib/logSignals";
import {Palette, RotateCcw} from "lucide-react";

const storage="sync.live-log.colors.v1";
const button="inline-flex items-center gap-1.5 rounded-lg px-3 py-2 border border-white/10 text-zinc-300 hover:bg-white/5 aria-pressed:text-amber-200 aria-pressed:bg-amber-300/10";
const system=/^(?:lua|c\+\+|ue4ss|info|log|debug|trace|error|warn(?:ing)?|fatal|verbose|display|runeschema|script)$/i;
function tag(line:string){
  // Only look at prefixes. Brackets in message bodies often contain item names or arrays.
  let rest=line.slice(0,350).replace(/^\s*(?:\d{4}[-./]\d\d[-./]\d\d[ T])?(?:\d\d:\d\d:\d\d(?:[.,:]\d+)?)?\s*/,"");
  let fallback="";
  for(let i=0;i<7;i++){
    const part=/^\[([^\]\r\n]{1,85})\]\s*:?\s*/.exec(rest);
    if(!part)break;
    rest=rest.slice(part[0].length);
    const value=part[1].trim();
    if(!/[\p{L}]/u.test(value)||/^\d{4}[-/.]\d\d/.test(value))continue;
    if(!system.test(value))return value;
    if(!fallback)fallback=value;
  }
  return fallback;
}
function load(){
  try{
    const rows:unknown=JSON.parse(localStorage.getItem(storage)||"[]");
    if(Array.isArray(rows))return new Map<string,string>(rows.filter(r=>Array.isArray(r)&&typeof r[0]==="string"&&/^#[a-f0-9]{6}$/i.test(r[1])));
  }catch{}
  return new Map<string,string>();
}

export function useLogColors(text:string,filter:string,notify:(msg:string)=>void,signal:SignalFilter="all"){
  const [open,toggle]=useState(false);
  const [search,find]=useState("");
  const [colors,set]=useState(load);
  const [selected,select]=useState<string[]>([]);
  const {lines,tags}=useMemo(()=>{
    const tags=new Map<string,{name:string;count:number}>();
    const lines=text?text.split("\n").map((line,i,all)=>{
      const name=tag(line),key=name.toLowerCase();
      if(line||i<all.length-1){
        const entry=tags.get(key)??{name:name||"Untagged",count:0};
        entry.count++;tags.set(key,entry);
      }
      return {line,key,tags:classify(line)};
    }):[];
    return {lines,tags};
  },[text]);
  const query=filter.trim().toLowerCase();
  const {shown,painted}=useMemo(()=>{
    const selectedSet=new Set(selected);
    const rows=lines.filter(r=>accepts(r.tags,signal)&&(!selected.length||selectedSet.has(r.key))&&(!query||r.line.toLowerCase().includes(query)));
    const shown=rows.map(r=>r.line).join("\n");
    if(!colors.size&&!rows.some(r=>r.tags.length))return {shown,painted:shown};
    const groups:{color?:string;style?:string;text:string}[]=[];
    for(const {line,key,tags} of rows){
      const style=tags.length?signals[tags[0]].style:undefined;
      const color=colors.get(key);
      const last=groups.at(-1);
      if(last&&last.color===color&&last.style===style)last.text+="\n"+line;
      else groups.push({color,style,text:(last?"\n":"")+line});
    }
    return {shown,painted:groups.map((g,i)=><span key={i} className={g.style} style={{color:g.color}}>{g.text}</span>)};
  },[lines,selected,query,colors,signal]);
  function paint(key:string,color?:string){
    const next=new Map(colors);
    if(color)next.set(key,color);else next.delete(key);
    set(next);
    try{localStorage.setItem(storage,JSON.stringify([...next]))}catch{notify("Color applies to this tab only. Local storage is unavailable.")}
  }
  const clear=()=>select([]);
  const controls=<>
    <button className={button} aria-expanded={open} aria-pressed={open||!!selected.length} onClick={()=>toggle(!open)}>
      <Palette size={14}/>Mods &amp; colors{selected.length?" ("+selected.length+")":""}
    </button>
    {!!selected.length&&<button className={button} onClick={clear}>Show all</button>}
  </>;
  const entries=open?[...tags].filter(([,v])=>v.name.toLowerCase().includes(search.trim().toLowerCase())).sort(([a],[b])=>a.localeCompare(b)):[];
  const panel=open&&<section aria-label="Mod log colors" className="rounded-lg border border-white/10 bg-black/20 p-3 space-y-2">
    <div className="flex flex-wrap items-center gap-3">
      <input type="search" value={search} onChange={e=>find(e.target.value)} className="bg-black/25 rounded-lg border border-white/10 px-3 py-2" placeholder="Find a mod tag" aria-label="Find a mod tag"/>
      <span className="text-zinc-400">Select tags to filter. Pick a color for each mod across live logs.</span>
    </div>
    <div className="grid gap-1.5 max-h-44 overflow-auto grid-cols-[repeat(auto-fit,minmax(min(100%,255px),1fr))]">
      {entries.map(([key,{name,count}])=>{
        const color=colors.get(key);
        return <div key={key} className="min-w-0 flex gap-2 items-center rounded-md bg-white/[.035] px-2 py-1.5">
          <label className="flex flex-1 gap-2 min-w-0 items-center cursor-pointer">
            <input type="checkbox" className="accent-amber-300" aria-label={"Filter "+name} checked={selected.includes(key)}
              onChange={e=>select(e.target.checked?[...selected,key]:selected.filter(k=>k!==key))}/>
            <span className="truncate font-medium" title={name} style={{color}}>{name}</span>
            <span className="ml-auto text-zinc-400 tabular-nums">{count}</span>
          </label>
          <input type="color" className="size-6 cursor-pointer bg-transparent" title={"Color for "+name} aria-label={"Color for "+name} value={color||"#d4d4d8"} onChange={e=>paint(key,e.target.value)}/>
          <button title="Reset color" aria-label={"Reset "+name+" color"} className="p-1 disabled:opacity-20" disabled={!color} onClick={()=>paint(key)}><RotateCcw size={12}/></button>
        </div>
      })}
    </div>
    {!entries.length&&<p className="text-zinc-400">{search?"No matching tags.":"Waiting for tagged log entries…"}</p>}
  </section>;
  return {controls,panel,shown,painted,selected,clear};
}
