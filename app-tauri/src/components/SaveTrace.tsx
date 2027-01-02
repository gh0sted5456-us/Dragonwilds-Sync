import {useEffect,useRef,useState} from "react";
import {createPortal} from "react-dom";
import {invoke} from "@tauri-apps/api/core";
import { safeStorageGet, safeStorageSet } from "../lib/storage";
import { useTauriEvent } from "../lib/useTauriEvent";
import {Fingerprint,ChevronLeft,Terminal} from "lucide-react";
import {Drawer} from "./Inspector";
import {notify} from "./Notifications";

const pref="sync.scan.save.ids";
export function scanDefault(){return safeStorageGet(pref)==="on"}
const warning="Scanning PAKs and mod files can slow down installation and updates, especially for large mods. Results stay on this computer.";
export function TraceOption({value,change,disabled}:{value?:boolean;change?:(on:boolean)=>void;disabled?:boolean}){
  const [on,toggle]=useState(scanDefault);
  const [error,warn]=useState("");
  return <label className="flex gap-3 items-start text-xs text-zinc-300 cursor-pointer">
    <input type="checkbox" aria-label="Fingerprint save references" checked={value??on} disabled={disabled}
      onChange={e=>{
        const active=e.target.checked;
        if(change)change(active);
        else if(safeStorageSet(pref,active?"on":"off")){toggle(active);warn("")}else warn("Could not store this preference.");
      }} className="mt-0.5 size-4 accent-amber-200 shrink-0"/>
    <span><strong className="flex gap-1.5 items-center font-medium text-zinc-100"><Fingerprint size={14}/>Fingerprint save references{change?" for this install":" by default"}</strong>
      <span className="block mt-1 text-zinc-400 leading-relaxed">{warning} {!change&&"Turning this off keeps existing fingerprints. Review them in Help Center."}</span>
      {error&&<span role="alert" className="text-rose-300">{error}</span>}
    </span>
  </label>
}

type Event={name:string;percent:number;line:string;failed:boolean};
export function TraceMonitor(){
  const [state,set]=useState<Event>();
  const [lines,log]=useState<string[]>([]);
  const [minimized,hide]=useState(false);
  const tail=useRef<HTMLPreElement>(null);
  const panel=useRef<HTMLDialogElement>(null);
  useTauriEvent<Event>("save-trace",({payload:p})=>{
    if(p.percent===0&&p.line.startsWith("Indexing"))hide(false);
    set(p);
    log(prev=>p.percent===0&&p.line.startsWith("Indexing")?[p.line]:[...prev.slice(-149),p.line]);
    if(p.percent===100){
      notify(p.name+" · "+p.line,"scan");
    }
  });
  const visible=!!state&&!minimized;
  useEffect(()=>{
    if(!visible)return;
    const el=panel.current!;el.showModal();
    return ()=>el.close();
  },[visible]);
  useEffect(()=>{if(tail.current)tail.current.scrollTop=tail.current.scrollHeight},[lines,visible]);
  if(!state)return null;
  const finished=state.percent===100;
  const status=finished?(state.failed?"Fingerprint incomplete":"Fingerprint saved"):"Scanning save references";
  if(minimized)return !finished?<button className="fixed bottom-4 left-1/2 -translate-x-1/2 rounded-lg bg-zinc-900 p-3 border border-white/15 z-[130] text-xs" onClick={()=>hide(false)}>Scan · {state.percent}%</button>:null;
  return createPortal(<dialog className="m-auto w-[min(610px,94vw)] max-h-[92vh] rounded-2xl bg-[#15161b] text-zinc-200 border border-white/10 backdrop:bg-black/70 text-xs p-5 space-y-4"
    aria-label="Save fingerprint scan" ref={panel} onCancel={()=>hide(true)}>
    <div className="flex items-center gap-3"><Terminal size={19} className="text-amber-200"/><div className="min-w-0 flex-1">
      <h2 className="font-semibold text-sm">{status}</h2><div className="truncate text-zinc-400">{state.name}</div></div>
      <span>{state.percent}%</span></div>
    <div className="h-1.5 rounded bg-white/10 overflow-hidden" role="progressbar" aria-label={status} aria-valuenow={state.percent} aria-valuemin={0} aria-valuemax={100}>
      <div style={{width:state.percent+"%"}} className="bg-amber-200 h-full"/>
    </div>
    <pre ref={tail} role="log" aria-live="off" tabIndex={0} className="rounded-lg border border-white/10 bg-black/50 p-3 h-[min(28vh,215px)] overflow-auto text-[11px] leading-5 font-mono text-zinc-300 whitespace-pre-wrap break-all select-text">{lines.join("\n")}</pre>
    <p className={state.failed?"text-rose-200":"text-zinc-400"}>{finished&&state.failed?state.line:"References are clues. Static scans cannot confirm writes or read every compressed or encrypted asset."}</p>
    <div className="flex items-center gap-3 justify-end">
      <button type="button" className="rounded-lg border border-white/10 px-3 py-2 hover:bg-white/5" onClick={()=>hide(true)}>{finished?"Done":"Minimize"}</button>
    </div>
  </dialog>,document.body);
}

type Revision={at:string;version:string;files:number;seen:number;added:number;digest:string;limited:boolean};
type Finding={kind:string;file:string;value:string;first:string;last:string};
type Summary={name:string;target:string;folder:string;lane:string;id:string;count:number;latest:Revision};
type Book={history:Revision[];findings:Record<string,Finding>};
export function TraceLibrary(){
  const [open,show]=useState(false);
  const [rows,list]=useState<Summary[]>([]);
  const [selected,pick]=useState<Summary>();
  const [detail,load]=useState<Book>();
  const [error,fail]=useState("");
  const [query,search]=useState("");
  const [count,more]=useState(80);
  useEffect(()=>{
    if(!open)return;
    let live=true;
    search("");fail("");load(undefined);more(80);
    if(selected)invoke<Book>("save_fingerprints",{id:selected.id}).then(b=>{if(live)load(b)}).catch(e=>{if(live)fail(String(e))});
    else invoke<Summary[]>("save_fingerprints").then(r=>{if(live)list(r.filter(a=>a.latest).sort((a,b)=>b.latest.at.localeCompare(a.latest.at)))}).catch(e=>{if(live)fail(String(e))});
    return ()=>{live=false};
  },[open,selected]);
  const match=(...values:string[])=>values.join(" ").toLowerCase().includes(query.toLowerCase().trim());
  const findings=Object.values(detail?.findings??{}).filter(f=>match(f.value,f.kind,f.file,f.first,f.last));
  const version=detail?.history.at(-1);
  return <>
    <button type="button" className="flex gap-2 items-center px-3 py-1.5 rounded-lg text-xs border border-white/10 hover:bg-white/5" onClick={()=>{pick(undefined);show(true)}}><Fingerprint size={14}/>Save fingerprints</button>
    {open&&<Drawer title={selected?.name||"Save fingerprints"} subtitle="Local diagnostics" close={()=>show(false)}>
      {selected&&<button className="text-amber-200 inline-flex gap-1 items-center" onClick={()=>pick(undefined)}><ChevronLeft size={14}/>All fingerprints</button>}
      <p className="text-zinc-400 leading-relaxed">Recorded across installs and updates. A reference may be unused or historical. Never remove save data on this evidence alone.</p>
      {error&&<p role="alert" className="text-rose-200">{error}</p>}
      <input aria-label="Search fingerprints" className="w-full rounded-lg border border-white/10 p-2.5 bg-black/30" placeholder={selected?"Find ID, API, filename or version":"Find a mod or installation"} value={query} onChange={e=>{search(e.target.value);more(80)}}/>
      {!selected?<div>{!rows.length&&!error&&<p>No fingerprints yet. Enable scanning in Settings → Mod sources, or select it during installation.</p>}
        {rows.filter(m=>match(m.name,m.folder,m.target,m.lane)).map(m=><button key={m.id} className="block w-full text-left border-t border-white/10 py-3 hover:text-amber-200" onClick={()=>pick(m)}>
          <strong>{m.name}</strong> · {m.latest.version}<p className="text-zinc-400 mt-1">{m.target} · {m.lane} · {m.count} findings · +{m.latest.added} new</p>
        </button>)}</div>:detail&&<>
        <details><summary className="cursor-pointer text-amber-200">Scan history · {detail.history.length}</summary>
          {[...detail.history].reverse().map((r,i)=><div key={i} className="py-3 border-b border-white/10">
            <strong>{r.version}</strong> · {new Date(r.at).toLocaleString()} {r.limited&&"· Partial"}
            <p>{r.files} files · {r.seen} findings · {r.added} new</p><code className="select-text break-all text-[10px] text-zinc-400">{r.digest}</code></div>)}
        </details>
        <div className="flex items-center justify-between">{findings.length} results
          <button className="text-amber-200" onClick={()=>navigator.clipboard.writeText(JSON.stringify(detail,null,2)).catch(e=>fail(String(e)))}>Copy report</button></div>
        {findings.slice(0,count).map((f,i)=><div key={i} className="py-2 border-t border-white/10 space-y-1 select-text break-all">
          <p className="text-amber-200">{f.kind}</p><code>{f.value}</code><p className="text-zinc-400">{f.file}</p>
          <p>First · {f.first}　Last · {f.last}{version&&version.version!==f.last?" · Historical":""}</p>
        </div>)}
        {count<findings.length&&<button onClick={()=>more(count+80)}>Show more</button>}
      </>}
    </Drawer>}
  </>;
}
