import { useEffect, useRef, useState } from "react";
import { invoke } from "../lib/activity";
import { revealItemInDir } from "@tauri-apps/plugin-opener";
import { Download, FolderOpen, RefreshCw } from "lucide-react";
import { safeStorageGet, safeStorageSet } from "../lib/storage";

type Source="sync"|"builder";
type Package={name:string;size:number;verified:boolean};
type Release={tag:string;version:string;title:string;critical:boolean;notes:string;files:Package[]};
type Feed={busy?:boolean;error?:string;releases?:Release[];index:number;time?:string};
const pref="sync_builder_check_on_open";
const sources:Source[]=["sync","builder"];
const names={sync:"Dragonwilds: Sync",builder:"Standalone Builder"};
function newer(candidate:string,current:string){
  const parts=current.split(".").map(Number);
  for(const [i,num] of candidate.split(".").map(Number).entries()){
    if(num!==parts[i])return num>parts[i];
  }
  return false;
}

// Treat remote notes as text. Only format common release headings, bullets and emphasis.
function ReleaseNotes({text}:{text:string}){
  if(!text)return <p>No release notes provided.</p>;
  return <div className="max-h-48 overflow-auto break-words space-y-1.5 pr-2" aria-label="Release notes" role="region" tabIndex={0}>
    {text.split(/\r?\n/).map((raw,i)=>{
      const line=raw.trim();
      if(!line)return null;
      const heading=/^#{1,6}\s+/.test(line);
      const content=line.replace(/^#{1,6}\s+/,"").replace(/^[-*]\s+/,"• ")
        .split(/(\*\*[^*\n]+\*\*|\x60[^\x60\n]+\x60)/g)
        .map((chunk,j)=>j%2===0?chunk:chunk.startsWith("**")
          ? <strong key={j}>{chunk.slice(2,-2)}</strong>
          : <code key={j}>{chunk.slice(1,-1)}</code>);
      return heading?<h4 key={i} className="font-semibold pt-1">{content}</h4>:<p key={i}>{content}</p>;
    })}
  </div>;
}

export function BuilderUpdates({active,visible,notify}:{active:boolean;visible:boolean;notify:(flag:boolean)=>void}){
  const [versions,setVersions]=useState<Record<Source,string>>();
  const [selected,select]=useState<Source>("builder");
  const [feeds,setFeeds]=useState<Record<Source,Feed>>({sync:{index:0},builder:{index:0}});
  const [auto,setAuto]=useState(()=>safeStorageGet(pref)==="1");
  const [fetching,setFetching]=useState("");
  const [issue,setIssue]=useState("");
  const [saved,setSaved]=useState<Record<string,string>>({});
  const started=useRef(false);
  const state=feeds[selected];
  const current=versions?.[selected];
  const release=state.releases?.[state.index];
  const older=!!(release&&current&&newer(current,release.version));
  const latestSync=feeds.sync.releases?.[0];
  const latestBuilder=feeds.builder.releases?.[0];
  const syncAvailable=!!(latestSync&&versions&&newer(latestSync.version,versions.sync));
  const builderAvailable=!!(latestBuilder&&versions&&newer(latestBuilder.version,versions.builder));
  const available=syncAvailable||builderAvailable;
  function patch(source:Source,changes:Partial<Feed>){
    setFeeds(prev=>({...prev,[source]:{...prev[source],...changes}}));
  }
  async function check(source:Source){
    patch(source,{busy:true,error:""});
    try{
      const releases=await invoke<Release[]>("builder_releases",{source});
      patch(source,{releases,time:new Date().toLocaleTimeString(),index:0});
    }catch(e){patch(source,{error:String(e)})}
    finally{patch(source,{busy:false})}
  }
  useEffect(()=>{
    if(!visible||started.current)return;
    started.current=true;
    void invoke<Record<Source,string>>("builder_versions").then(setVersions).catch(e=>setIssue(String(e)));
    if(auto)for(const source of sources)void check(source);
  },[visible]);
  useEffect(()=>{notify(available)},[available,notify]);
  async function download(file:Package,key:string){
    if(!release||fetching)return;
    setFetching(key);setIssue("");
    try{
      const path=await invoke<string>("builder_download",{source:selected,tag:release.tag,name:file.name});
      setSaved(prev=>({...prev,[key]:path}));
    }catch(e){setIssue(String(e))}
    finally{setFetching("")}
  }
  if(!active)return null;
  return <div className="space-y-3 text-xs text-zinc-300">
    <div className="space-y-2.5">
      <p className="text-zinc-400">
        Sync {versions?.sync ? `v${versions.sync}` : ""} bundles FOMOD Builder {versions?.builder ? `v${versions.builder}` : ""}. Download the standalone Builder ZIP or archived Sync builds with SHA-256 verification.
      </p>
      <div className="flex flex-wrap items-center gap-2">
        {sources.map(s=><button type="button" key={s} aria-pressed={selected===s}
          className={`px-2.5 py-1.5 rounded-lg border text-xs font-medium transition-colors ${
            selected===s
              ? "border-amber-300/35 bg-amber-400/15 text-amber-100"
              : "border-white/10 bg-white/[.04] text-zinc-300 hover:bg-white/[.08]"
          }`}
          onClick={()=>{select(s);setIssue("")}}>
          {names[s]}
          {s==="sync"&&syncAvailable?" · Update":""}
          {s==="builder"&&builderAvailable?" · Update":""}
        </button>)}
        <button type="button" disabled={state.busy||!!fetching} onClick={()=>check(selected)}
          className="ml-auto inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-white/10 bg-white/[.06] hover:bg-white/[.12] text-zinc-100 font-medium disabled:opacity-50">
          <RefreshCw size={13} className={state.busy?"animate-spin":""}/>{state.busy?"Checking…":"Check feed"}
        </button>
      </div>
      {selected==="builder"&&<p className="text-[11px] text-zinc-400">The standalone ZIP is optional. Downloading it leaves the editor built into Sync unchanged.</p>}
      <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-zinc-400">
        <label className="inline-flex items-center gap-2 cursor-pointer">
          <input type="checkbox" checked={auto} onChange={e=>{
            setAuto(e.target.checked);safeStorageSet(pref,e.target.checked?"1":"0");
          }}/>
          <span>Auto-check standalone & archive feeds on startup</span>
        </label>
        {state.time&&<span>Last checked · {state.time}</span>}
      </div>
      {state.error&&<p role="alert" className="text-rose-300">{state.error}</p>}
      {state.releases?.length===0&&<p className="text-zinc-400">No stable versioned releases were found.</p>}
      {state.releases?.length&&current?<p className="text-zinc-200">{newer(state.releases[0].version,current)?
        (selected==="sync"?"A newer Sync build is available.":"A newer standalone Builder version is available.") :
        newer(current,state.releases[0].version)?
          (selected==="sync"?"Your Sync build is newer than the latest published release.":"The bundled editor is newer than the standalone release.") :
          (selected==="sync"?"Sync is up to date.":"The bundled editor matches the latest standalone version.")}</p>:null}
    </div>
    {issue&&<p role="alert" className="break-all text-rose-300">{issue}</p>}
    {release&&<div className="rounded-lg border border-white/[.07] bg-black/25 p-3 space-y-2.5">
      <label className="flex items-center justify-between gap-3 text-[11px] text-zinc-400">
        <span>Release history</span>
        <select value={state.index} onChange={e=>patch(selected,{index:+e.target.value})}
          className="rounded-md border border-white/10 bg-zinc-900 px-2.5 py-1 text-xs text-zinc-100">
          {state.releases!.map((r,i)=><option key={r.tag} value={i}>{r.tag}{i===0?" · Latest published":""}{r.critical?" · Critical":""}</option>)}
        </select>
      </label>
      <div className="flex items-center gap-2">
        <h4 className="text-xs font-semibold text-zinc-100">{release.title}</h4>
        {release.critical&&<span className="rounded bg-amber-400/15 px-1.5 py-0.5 text-[10px] font-semibold text-amber-200">Critical</span>}
      </div>
      <ReleaseNotes text={release.notes}/>
      {release.files.length===0
        ? <p className="text-[11px] text-zinc-400">No supported Windows downloads were attached.</p>
        : <p className="text-[11px] text-zinc-400">Downloads are saved in staging after SHA-256 verification. Installers never run automatically.</p>}
      <div className="space-y-1.5">
        {release.files.map(file=>{
          const key=selected+"/"+release.tag+"/"+file.name;
          const path=saved[key];
          return <div key={key} className="flex flex-wrap items-center justify-between gap-2 border-t border-white/10 pt-2">
            <span className="break-all font-mono text-[11px] text-zinc-200">{file.name} · {(file.size/1048576).toFixed(1)} MiB</span>
            {path?<button type="button" title={path} onClick={()=>revealItemInDir(path).catch(e=>setIssue(String(e)))}
              className="inline-flex items-center gap-1.5 rounded-md border border-emerald-400/30 bg-emerald-500/10 px-2.5 py-1 text-[11px] font-medium text-emerald-200 hover:bg-emerald-500/20">
              <FolderOpen size={13}/>Show in folder
            </button>:
              <button type="button" disabled={!file.verified||!!fetching||state.busy} onClick={()=>download(file,key)}
                className="inline-flex items-center gap-1.5 rounded-md border border-white/10 bg-white/[.06] hover:bg-white/[.12] px-2.5 py-1 text-[11px] font-medium text-zinc-100 disabled:opacity-45">
                <Download size={13}/>{fetching===key?"Downloading…":file.verified?(older&&selected==="sync"?"Download older build":"Download"):"No checksum"}
              </button>}
            {path&&<span role="status" className="w-full text-[11px] text-emerald-200 break-all">Verified · {path}</span>}
          </div>
        })}
      </div>
    </div>}
  </div>
}
