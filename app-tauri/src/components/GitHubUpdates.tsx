import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";
import { Github, RefreshCw } from "lucide-react";
import { notify, useAlerts } from "./Notifications";
import { updatePollChannel } from "../lib/unifiedPoller";
import { openLink } from "../lib/providerLinks";
import { compare } from "../lib/modUpdates";
import type { ArchiveInspection } from "../types";

type Marker = NonNullable<ArchiveInspection["identity"]>;
type Release = {name?:string;tag_name:string;license?:string;license_name?:string;license_url?:string; assets:{id:number;name:string;size:number;digest?:string|null}[]};
type Result = {release?:Release;error?:string};
const cache=new Map<string,{until:number;value:Promise<Result>}>();
const interval=60*60_000;
export function lookup(repo:string,force=false):Promise<Result>{
  const key=repo.toLowerCase();
  const hit=cache.get(key);
  if(hit && (!force || hit.until===Infinity) && hit.until>Date.now())return hit.value;
  const entry={until:Infinity,value:invoke<Release>("github_mod_release",{repo})
    .then(release=>({release}),error=>({error:String(error)}))};
  cache.set(key,entry);
  void entry.value.then(result=>{entry.until=Date.now()+("error" in result?5*60_000:interval)});
  return entry.value;
}
const page=(repo:string)=>"https://github.com/"+repo+"/releases";
type Target={id:string;name:string;identity?:Marker|null};
type Location="profiles"|"servers"|"tool";

// A shared lookup covers different modules and profiles in the same repository.
export function useGitHubUpdates(rows:Target[], location:Location, refresh=0){
  const [results,setResults]=useState<Record<string,Result>>({});
  const {github:enabled,updates:alerts}=useAlerts();
  const lastRefresh=useRef(refresh);
  const repos=JSON.stringify([...new Set(rows.flatMap(m=>m.identity?.githubRepo?[m.identity.githubRepo]:[]))].sort());
  useEffect(()=>{
    if(!enabled || repos==="[]"){setResults({});return}
    let live=true;
    const force=lastRefresh.current!==refresh;
    lastRefresh.current=refresh;
    async function poll(forceCheck=false){
      const remaining:string[]=JSON.parse(repos);
      async function worker(){
        while(live && remaining.length){
          const repo=remaining.shift()!;
          const result=await lookup(repo,forceCheck);
          if(live)setResults(old=>({...old,[repo]:result}));
        }
      }
      await Promise.all([worker(),worker()]);
      if(live){
        updatePollChannel("github",{
          status:"ok",
          lastCheckedAt:Date.now(),
          summary:`Checked ${JSON.parse(repos).length} linked GitHub repo${JSON.parse(repos).length===1?"":"s"}`,
        });
      }
    }
    void poll(force);
    const timer=setInterval(()=>{if(!document.hidden)void poll()},interval);
    return ()=>{live=false;clearInterval(timer)};
  },[repos,enabled,refresh]);
  const found=new Map<string,string>();
  for(const row of rows){
    const marker=row.identity;
    const tag=marker?.githubRepo && results[marker.githubRepo]?.release?.tag_name;
    if(enabled && tag && marker?.version && (compare(tag,marker.version)??0)>0)found.set(row.id,tag);
  }
  useEffect(()=>{
    if(!alerts)return;
    for(const row of rows){
      const tag=found.get(row.id);
      const marker=row.identity;
      if(tag && marker?.githubRepo)notify(row.name+" · "+marker.version+" → "+tag+" · GitHub",
        "updates",JSON.stringify([location,marker.githubRepo,marker.modId,tag]),undefined,
        location==="tool"?page(marker.githubRepo):location);
    }
  },[results,rows,alerts,enabled,location]);
  return {found,results:enabled?results:{}};
}

export function GitHubBadge({tag,choose,disabled}:{tag?:string;choose:()=>void;disabled?:boolean}){
  if(!tag)return null;
  return <button type="button" className="inline-flex items-center gap-1 rounded-lg border border-amber-300/25 text-amber-200 px-2 py-1 text-xs disabled:opacity-50"
    disabled={disabled} onClick={e=>{e.stopPropagation();choose()}}><Github size={13}/>Update {tag}</button>
}

export function GitHubFiles({marker,download}:{marker:Marker;download:(tag:string,assetId:number)=>void}){
  const repo=marker.githubRepo!;
  const [result,setResult]=useState<Result>();
  const [refresh,setRefresh]=useState(0);
  useEffect(()=>{
    let live=true;
    setResult(undefined);
    void lookup(repo,refresh>0).then(value=>{if(live)setResult(value)});
    return ()=>{live=false};
  },[repo,refresh]);
  const release=result?.release;
  const delta=release&&marker.version?compare(release.tag_name,marker.version):undefined;
  const preferred=marker.githubAsset?.replaceAll("{tag}",release?.tag_name??"");
  const matches=release?.assets.filter(a=>!preferred || a.name===preferred);
  return <section className="rounded-xl border border-white/10 bg-black/20 p-3 space-y-2 text-xs">
    <div className="flex items-center gap-2">
      <button className="flex items-center gap-2 text-amber-200 break-all hover:underline" onClick={()=>void openLink(page(repo))}>
        <Github size={15}/>GitHub · {repo} ↗</button>
      <button className="ml-auto" disabled={!result} aria-label="Refresh GitHub release" onClick={()=>setRefresh(n=>n+1)}><RefreshCw size={14}/></button>
    </div>
    {!result && <p>Checking the latest stable release…</p>}
    {result?.error&&<p className="text-zinc-400">{result.error}</p>}
    {release&&<>
      <p className="break-all">Installed {marker.version||"version unknown"} · Latest {release.tag_name}</p>
      <p className="text-zinc-400">{delta===undefined?"Check the version before installing.":delta>0?"Update available. Review the file before installing.":delta===0?"Up to date.":"Your copy is newer."}</p>
      {!matches?.length && <p>{preferred?"No matching "+preferred+" asset.":"No supported mod archives."} Open the release page for other downloads.</p>}
      {matches?.map(a=><button key={a.id} className="w-full text-left break-all rounded-lg px-3 py-2 border border-white/10 hover:bg-white/5" onClick={()=>download(release.tag_name,a.id)}>
        {a.name}<span className="block text-amber-200 mt-1">Download & review · {(a.size/1048576).toFixed(2)} MB{a.digest?" · SHA-256":" · No published checksum"}</span>
      </button>)}
    </>}
  </section>
}

const storage="sync.github.tools";
const event="sync-tools-changed";
function readPaths():string[]{
  try{
    const paths=JSON.parse(localStorage.getItem(storage)||"[]");
    return Array.isArray(paths)?paths.filter(p=>typeof p==="string").slice(0,50):[];
  }catch{return []}
}
const identity=(path:string)=>invoke<Marker>("github_tool_identity",{path});
export function useTools(ready:boolean){
  const [tools,setTools]=useState<Target[]>([]);
  useEffect(()=>{
    if(!ready)return;
    let generation=0;
    async function scan(){
      const current=++generation;
      const found=await Promise.all(readPaths().map(async id=>{
        const marker=await identity(id).catch(()=>null);
        return {id,identity:marker,name:marker?.name||marker?.modId||id};
      }));
      if(current===generation)setTools(found);
    }
    void scan();
    const timer=setInterval(()=>{if(!document.hidden)void scan()},interval);
    window.addEventListener(event,scan);
    return ()=>{generation++;clearInterval(timer);window.removeEventListener(event,scan)};
  },[ready]);
  const updates=useGitHubUpdates(tools,"tool");
  return {tools,...updates};
}

export function ToolSettings(){
  const {tools,found,results}=useTools(true);
  const [error,setError]=useState("");
  function save(paths:string[]){
    try{
      localStorage.setItem(storage,JSON.stringify(paths));window.dispatchEvent(new Event(event));
      setError("");
    }catch{setError("Could not save your tool list.")}
  }
  async function add(){
    try{
      const path=await open({title:"Choose a tool’s ID.txt",filters:[{name:"ID.txt",extensions:["txt"]}]});
      if(!path || typeof path!=="string")return;
      await identity(path);
      const paths=readPaths().filter(p=>p.toLowerCase()!==path.toLowerCase());
      if(paths.length>=50)throw Error("Remove a tool before adding another.");
      save([...paths,path]);
    }catch(e){setError(String(e))}
  }
  return <div className="rounded-xl border border-white/10 p-3 space-y-2 text-xs">
    <div className="flex gap-2 items-center"><Github size={15}/><strong>GitHub releases</strong>
      <button className="ml-auto text-amber-200" onClick={()=>void add()}>+ Track tool ID.txt</button></div>
    <p className="text-zinc-400">Mods are detected automatically. For standalone tools, choose an ID.txt with a GitHub link and Version. Open the release page to update a tool manually.</p>
    {tools.map(tool=>{
      const repo=tool.identity?.githubRepo;
      return <div key={tool.id} className="flex gap-3 items-center border-t border-white/10 pt-2">
        <div className="flex-1 min-w-0 break-all" title={tool.id}>{tool.name} {tool.identity?.version}
          {repo?<button className="block text-amber-200" onClick={()=>void openLink(page(repo))}>{repo} ↗ {found.get(tool.id)&&"· Update "+found.get(tool.id)}</button>:<p>ID.txt unavailable</p>}
          {repo&&results[repo]?.error&&<p>{results[repo].error}</p>}</div>
        <button onClick={()=>save(readPaths().filter(p=>p!==tool.id))}>Stop tracking</button>
      </div>
    })}
    {!!tools.length&&<button onClick={()=>window.dispatchEvent(new Event(event))}>Reread tool versions</button>}
    {error&&<p role="alert" className="text-amber-200">{error}</p>}
  </div>
}
