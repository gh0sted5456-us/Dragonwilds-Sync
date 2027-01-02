import {useMemo,useState} from "react";
import {save} from "@tauri-apps/plugin-dialog";
import {invoke} from "@tauri-apps/api/core";
import {FileArchive} from "lucide-react";
import {accepts,classify,kinds,signals,type SignalFilter} from "../lib/logSignals";
import type {CrashReport} from "../types";

const field="bg-zinc-900 border border-white/10 text-zinc-200 px-2.5 py-1.5 rounded-lg min-w-0";
export function ExportLines({label,text,notify}:{label:string;text:string;notify:(s:string)=>void}){
  const [busy,setBusy]=useState(false);
  async function write(){
    if(!text.trim() || busy)return;
    setBusy(true);
    try{
      const destination=await save({title:"Export visible lines · Check for private data before sharing",defaultPath:"Dragonwilds-Log.zip",filters:[{name:"ZIP archive",extensions:["zip"]}]});
      if(!destination)return;
      await invoke("export_log_report",{destination,label,text});
      notify("Saved visible lines and analysis to "+destination);
    }catch(e){notify(String(e))}finally{setBusy(false)}
  }
  return <button type="button" title="Export only the visible text and its analysis. Check for private data before sharing." className={field+" flex items-center gap-2 hover:bg-white/10 disabled:opacity-50"} disabled={busy||!text.trim()} onClick={write}><FileArchive size={14}/>Export lines</button>;
}

export function ReportLogs({report,notify}:{report:CrashReport;notify:(s:string)=>void}){
  const [filter,setFilter]=useState<SignalFilter>("issues");
  const [file,setFile]=useState("");
  const [query,search]=useState("");
  const [context,toggle]=useState(true);
  const [page,go]=useState(0);
  const {sources,rows}=useMemo(()=>{
    const sources=[...(report.viewerLogs??[])];
    if(report.rawExcerpt && (!sources.length || report.exceptionCode || report.faultingModule) && !sources.some(([,text])=>text.includes(report.rawExcerpt.trim())))sources.unshift(["Analysis excerpt",report.rawExcerpt]);
    if(report.serialization?.message && !sources.some(([,text])=>text.includes(report.serialization!.message)))sources.unshift(["Unreal serialization",report.serialization.message]);
    const rows=sources.flatMap(([,s],index)=>s.split(/\r?\n/).map((text,i)=>({text,index,i,tags:classify(text)})));
    return {sources,rows};
  },[report]);
  const {visible,counts,selected}=useMemo(()=>{
    const needle=query.trim().toLowerCase();
    const base=rows.filter(r=>(!file||String(r.index)===file)&&(!needle||r.text.toLowerCase().includes(needle)));
    const counts={all:base.length,issues:0,stall:0,crash:0,compatibility:0,asset:0,ping:0,network:0};
    for(const r of base){if(r.tags.length)counts.issues++;for(const k of r.tags)counts[k]++}
    const selected=filter==="issues"&&!counts.issues?"all":filter;
    if(!context || (selected==="all"&&!needle))return {visible:base.filter(r=>accepts(r.tags,selected)),counts,selected};
    const keep=new Set<number>();
    for(const [i,r] of rows.entries()){
      if((file && String(r.index)!==file)||!accepts(r.tags,selected)||(needle&&!r.text.toLowerCase().includes(needle)))continue;
      for(let j=i-2;j<=i+2;j++)if(rows[j]?.index===r.index)keep.add(j);
    }
    return {visible:rows.filter((_,i)=>keep.has(i)),counts,selected};
  },[rows,query,file,filter,context]);
  if(!rows.length)return null;
  const step=120,start=Math.min(page*step,Math.max(0,Math.floor((visible.length-1)/step)*step));
  return <section aria-label="Log evidence" className="min-w-0 space-y-3 rounded-xl border border-white/10 bg-black/15 p-3 text-xs">
    <div className="flex gap-2 items-center flex-wrap"><h3 className="font-semibold text-sm mr-auto">Log evidence</h3>
      <select className={field+" max-w-56"} aria-label="Evidence file" value={file} onChange={e=>{go(0);setFile(e.target.value)}}><option value="">All sources</option>{sources.map(([label],i)=><option key={i} value={i}>{label}</option>)}</select>
      <input className={field+" flex-1 basis-36"} type="search" placeholder="Search evidence" aria-label="Search evidence" value={query} onChange={e=>{go(0);search(e.target.value)}}/>
    </div>
    <div className="flex flex-wrap gap-1.5">
      {(["issues","all",...kinds] as const).map(k=><button key={k} type="button" aria-pressed={selected===k} onClick={()=>{go(0);setFilter(k)}} disabled={!counts[k]&&selected!==k&&k!=="all"} className="rounded-md border border-white/10 px-2 py-1 text-zinc-300 hover:bg-white/10 aria-pressed:border-amber-200/30 aria-pressed:text-amber-200 aria-pressed:bg-amber-300/10 disabled:opacity-45">
        {k==="all"?"All lines":k==="issues"?"Highlights":signals[k].name} · {counts[k]}
      </button>)}
    </div>
    <p className="text-zinc-400">Highlights are clues. A match alone cannot establish a cause. High ping means over 150 ms. Large logs show the latest excerpt.</p>
    <div className="flex items-center gap-2 flex-wrap">
      <label className="flex items-center gap-2 mr-auto"><input className="accent-amber-200" type="checkbox" checked={context} onChange={e=>{toggle(e.target.checked);go(0)}}/>Show surrounding lines</label>
      {visible.length>step&&<><button className={field} disabled={!start} onClick={()=>go(start/step-1)}>Previous</button>{start+1}–{Math.min(visible.length,start+step)} of {visible.length}<button className={field} disabled={start+step>=visible.length} onClick={()=>go(start/step+1)}>Next</button></>}
    </div>
    <div key={[selected,file,query,context,start].join(":")} tabIndex={0} className="max-h-80 overflow-auto rounded-lg bg-black/35 font-mono leading-5 text-zinc-400 select-text">
      {visible.slice(start,start+step).map((r,i)=>{
        const prev=i?visible[start+i-1]:null;
        const tag=r.tags.find(t=>t===selected)??r.tags[0];
        return <div key={i}>
          {(!prev||prev.index!==r.index||prev.i+1!==r.i)&&<p className="border-t border-white/10 px-2 py-1 break-all text-zinc-300 font-sans">{sources[r.index][0]} · excerpt line {r.i+1}</p>}
          <div className={"break-all whitespace-pre-wrap px-2 "+(tag?signals[tag].style:"")}>{tag&&<strong className="font-sans mr-2">{r.tags.map(t=>signals[t].name).join(" · ")}</strong>}{r.text||" "}</div>
        </div>
      })}
      {!visible.length&&<div className="p-4">No matching lines in this excerpt.</div>}
    </div>
    {!report.sharedZip&&!report.bundleName&&visible.length>0&&<ExportLines notify={notify} label={sources[visible[start].index][0]} text={visible.slice(start,start+step).map(r=>r.text).join("\n")}/>}
  </section>;
}
