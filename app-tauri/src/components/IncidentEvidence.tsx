import {useState} from "react";
import {Activity, Layers} from "lucide-react";
import type {CrashReport} from "../types";

const field="rounded-lg px-2 py-1.5 border border-white/10 bg-zinc-900 text-zinc-200 min-w-0";
function level(state:string){
  if(state==="Loaded"||state==="Mounted")return "Active";
  if(state==="Starting"||state==="Observed")return "Unconfirmed";
  return "Inactive";
}
export function IncidentEvidence({report:r}:{report:CrashReport}){
  const [filter,select]=useState("All");
  const [term,search]=useState("");
  const a=r.activity;
  if(!a)return null;
  const count=(state:string)=>a.mods.filter(m=>level(m.state)===state).length;
  const markers=a.leads.filter(l=>l.basis!=="Fingerprint");
  const needle=term.toLowerCase().trim();
  const rows=a.mods.filter(m=>(filter==="All"||filter===m.loader||filter===level(m.state))&&
    [m.loader,m.name,m.folder,m.source,m.state].join(" ").toLowerCase().includes(needle));
  return <>
    {(a.stall||a.thread||a.instruction||a.samples.length>0||markers.length>0||!!a.similar?.length)&&
      <section aria-label="Incident analysis" className="rounded-xl border border-white/10 bg-black/15 p-4 space-y-3 text-xs">
        <h3 className="flex items-center gap-2 font-semibold text-sm"><Activity size={15} className="text-amber-200"/>Incident analysis</h3>
        {a.stall&&<p className="break-words text-orange-200">{a.stall}</p>}
        {(a.thread||a.instruction)&&<div className="space-y-1 rounded-lg bg-black/25 p-3 font-mono select-text break-all">
          {a.thread&&<p>Thread · {a.thread}</p>}
          {a.instruction&&<p>Instruction · {a.instruction}</p>}
          {r.faultingModule&&<p>Module · {r.faultingModule}</p>}
        </div>}
        {markers.map((m,i)=><div key={i} className="flex gap-x-2 flex-wrap items-baseline">
          <strong className="break-all">{m.name}</strong><span className="text-amber-200">{m.basis}</span>
          <span className="text-zinc-400 break-all">{m.reason}</span>
        </div>)}
        {markers.length>0&&<p className="text-zinc-400">The instruction identifies where execution stopped. Similarity compares spelling only. Check the evidence before attributing a fault.</p>}
        {a.samples.length>0&&<details><summary className="cursor-pointer text-zinc-200">Thread samples · {a.samples.length}</summary>
          <p className="my-2 text-zinc-400">Each instruction pointer is a single observation. Compare several dumps to investigate a persistent wait.</p>
          <pre className="max-h-48 overflow-auto whitespace-pre-wrap break-all select-text">{a.samples.join("\n")}</pre>
        </details>}
        {!!a.similar?.length&&<details><summary className="cursor-pointer text-zinc-200">Similar local incidents · {a.similar.length}</summary>
          {a.similar.map((m,i)=><p className="py-2 break-all text-zinc-400" key={i}><strong className="text-zinc-200">{m.name}</strong> · {m.basis}<br/>{m.reason}</p>)}
        </details>}
      </section>}
    {a.mods.length>0?<section aria-label="Runtime mod evidence" className="rounded-xl border border-white/10 bg-black/15 p-4 space-y-3 text-xs">
      <div className="flex flex-wrap gap-2 items-center">
        <Layers className="text-amber-200" size={15}/><h3 className="text-sm font-semibold mr-auto">Runtime mod evidence</h3>
        <span className="text-emerald-300">{count("Active")} loaded or mounted</span>
        <span className="text-zinc-400">{count("Unconfirmed")} unconfirmed · {count("Inactive")} inactive</span>
      </div>
      <div className="flex flex-wrap gap-2">
        <input type="search" aria-label="Find runtime mod" className={field+" flex-1 basis-36"} value={term} onChange={e=>search(e.target.value)} placeholder="Search mod, folder or loader"/>
        <select aria-label="Filter runtime mods" className={field} value={filter} onChange={e=>select(e.target.value)}>
          {["All","Active","Unconfirmed","Inactive","UE4SS","RuneSchema"].map(k=><option key={k}>{k}</option>)}
        </select>
      </div>
      <div className="max-h-64 overflow-y-auto divide-y divide-white/5">
        {rows.map((m,i)=><details key={[m.loader,m.folder,i].join(":")} className="py-2">
          <summary className="cursor-pointer">
            <span className="inline-flex gap-x-2 gap-y-1 flex-wrap items-baseline align-middle max-w-[94%]">
              <strong className="break-all">{m.name}</strong>{m.version&&<span className="text-zinc-400">{m.version}</span>}
              <span className="text-zinc-400">{m.loader}</span>
              <span className={level(m.state)==="Active"?"text-emerald-300":m.state==="Failed"?"text-rose-300":level(m.state)==="Inactive"?"text-zinc-400":"text-amber-200"}>{m.state}</span>
            </span>
          </summary>
          <div className="mt-2 text-zinc-400 break-all select-text">{m.folder} · {m.source}{m.line>0?" · line "+m.line:""}
            <p className="mt-1 font-mono text-zinc-300">{m.evidence}</p>
          </div>
        </details>)}
        {!rows.length&&<p className="p-2 text-zinc-400">No recorded mods match this filter.</p>}
      </div>
      <p className="text-zinc-400">A startup attempt or a diagnostic event alone cannot confirm a load. Some mods produce no log entries. Expand a mod to see its source.</p>
    </section>:(r.bundleName||r.sharedZip||r.exceptionCode)&&<p className="text-xs text-zinc-400">No runtime mod evidence was captured. The profile list only shows configuration.</p>}
  </>;
}
