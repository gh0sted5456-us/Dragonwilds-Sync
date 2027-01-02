import { useEffect, useState } from "react";
import { open, save } from "@tauri-apps/plugin-dialog";
import { invoke } from "@tauri-apps/api/core";
import { useItemMenu } from "./ItemMenu";
import { Archive, FolderOpen, FileCheck2, Save, PackagePlus, X, ChevronUp, ChevronDown } from "lucide-react";

type Row={index:number;key:string;name:string;folder:string;preset:number;description:string;author:string;version:string;selected:boolean;files:number;source:string};
type Info={title:string;author:string;version:string;description:string;part:string;options:number};
type Result={files:string[];bytes:number;count:number;options:number;output?:string;owned:boolean};
const empty:Info={title:"",author:"",version:"1.0",description:"",part:"Main",options:0};
const btn="inline-flex gap-2 items-center rounded-lg bg-white/5 hover:bg-white/10 border border-white/10 px-3 py-2 text-xs disabled:opacity-40";
const field="rounded-md border border-white/10 bg-black/30 px-2.5 py-2 text-xs text-zinc-100 w-full mt-1";
const panel="bg-zinc-900/65 rounded-xl border border-white/10 p-4 space-y-3";
const formats=["RuneSchema","UE4SS","Game root"];
const rules={Always:"Always installed",SelectAny:"Optional choices",SelectAll:"All required",SelectExactlyOne:"Exactly one",SelectAtLeastOne:"At least one",SelectAtMostOne:"At most one"};
export function FomodBuilder({drop,consume,send,openProject}:{drop?:string[];consume:(paths:string[])=>void;send:(file:string)=>void;openProject:(file:string)=>void}){
 const itemMenu=useItemMenu();
 const [sources,setSources]=useState<string[]>([]);
 const [rows,setRows]=useState<Row[]>([]);
 const [projects,setProjects]=useState<Info[]>([]);
 const [download,setDownload]=useState(0);
 const [info,setInfo]=useState(empty);
 const [mode,setMode]=useState("Always");
 const [page,setPage]=useState("Choose your mods");
 const [strip,setStrip]=useState(true);
 const [route,setRoute]=useState(0);
 const [format,setFormat]=useState("zip");
 const [result,setResult]=useState<Result>();
 const [error,report]=useState("");
 const [busy,wait]=useState(false);
 const project=projects.length?sources[0]:undefined;
 const selected=rows.filter(r=>r.selected);
 function reset(){report("");setResult(undefined)}
 async function scan(paths:string[]){
   if(!paths.length||busy)return;
   reset();wait(true);
   try{
     const existing=paths.find(p=>/\.fomodproj$/i.test(p));
     if(existing&&paths.length!==1)throw Error("Open one saved project at a time.");
     const r=await invoke<{rows?:Row[];projects?:Info[]}>("fomod_builder",{request:{action:"scan",sources:paths,project:existing}});
     setDownload(0);setProjects(r.projects??[]);setRows(r.rows??[]);setSources(paths);
     const first=r.rows?.find(m=>m.selected)??r.rows?.[0];
     setInfo(r.projects?.[0]??{...empty,title:first?.name||"",author:first?.author||"",version:first?.version||"1.0"});
     setMode((r.rows?.length??0)>1?"SelectAny":"Always");
   }catch(e){report(String(e))}finally{wait(false)}
 }
 useEffect(()=>{if(drop){consume(drop);void scan(drop)}},[drop]);
 async function choose(kind:"folder"|"archives"|"project"){
   const p=await open(kind==="folder"?{directory:true}:{multiple:kind==="archives",filters:kind==="project"?[{name:"FOMOD Builder project",extensions:["fomodproj"]}]:[{name:"Mod archives",extensions:["zip","7z","rar"]}]});
   if(p)void scan([...new Set([...(kind==="project"||project?[]:sources),...Array.isArray(p)?p:[p]])]);
 }
 async function build(action:"validate"|"save"|"export"){
   reset();wait(true);
   try{
     const ext=action==="save"?"fomodproj":format;
     const name=info.title.replace(/[^\w .-]/g,"_").trim();
     const defaultPath=(action==="save"?name:name.replace(/(?:_FOMOD)+$/i,"")+"_FOMOD")+"."+ext;
     const output=action==="validate"?null:await save({title:"Choose a new file outside the source folder",defaultPath,filters:[{name:"FOMOD Builder",extensions:[ext]}]});
     if(action!=="validate"&&!output)return;
     setResult(await invoke<Result>("fomod_builder",{request:{...info,action,project,sources,rows,mode,page,strip,route,output,download}}));
   }catch(e){report(String(e))}finally{wait(false)}
 }
 function change(i:number,patch:Partial<Row>){reset();setRows(rows.map((r,j)=>i===j?{...r,...patch}:r))}
 function move(i:number,j:number){const a=rows.slice();[a[i],a[j]]=[a[j],a[i]];reset();setRows(a)}
 return <fieldset disabled={busy} className="space-y-4 min-w-0 text-xs text-zinc-300">
   <div className="flex gap-2 items-center flex-wrap">
     <p className="mr-auto">Create a simple installer or open a saved project.</p>
     {project&&<button className={btn} onClick={()=>openProject(project)} title="Open the saved file with all installer pages and choices">Open saved project in Builder</button>}
     <button className={btn} onClick={()=>choose("project")}><FolderOpen size={14}/>Open project</button>
     {!!sources.length&&<button className={btn} onClick={()=>{setSources([]);setRows([]);setProjects([]);reset()}}><X size={14}/>Clear</button>}
   </div>
   {!project&&<section className="rounded-xl border border-dashed border-amber-300/35 bg-amber-400/[.035] px-4 py-5 flex flex-wrap gap-2 items-center">
      <div className="flex-1 min-w-44"><strong className="text-zinc-100 text-sm">Drop folders or archives</strong><p className="mt-1 text-zinc-400">ZIP, 7z, RAR or a saved .fomodproj</p></div>
      <button className={btn} onClick={()=>choose("folder")}><FolderOpen size={14}/>Add folder</button>
      <button className={btn} onClick={()=>choose("archives")}><Archive size={14}/>Add archives</button>
   </section>}
   {!sources.length&&<section className={panel}><h3 className="text-sm text-white font-semibold">Create a guided installer</h3>
     <ol className="list-decimal pl-4 space-y-2 leading-relaxed text-zinc-400"><li>Add the mod folders you want to distribute.</li><li>Check each runtime folder and choose which options players can combine.</li><li>Review the destination files, save an editable project or export an archive.</li></ol></section>}
   {!!sources.length&&<>
    <section className={panel}>
     {project&&<label className="block">Project download<select className={field} value={download} onChange={e=>{reset();setDownload(+e.target.value);setInfo(projects[+e.target.value])}}>{projects.map((p,i)=><option key={i} value={i}>{p.part} · {p.options} options</option>)}</select><span className="block mt-2 text-zinc-400">Original choices and mappings are preserved. Switching downloads reloads saved details.</span></label>}
     <div className="grid sm:grid-cols-[1fr_1fr_90px] gap-2">{(["title","author","version"] as const).map((k,i)=><label key={k}>{["Installer name","Author","Version"][i]}<input className={field} value={info[k]??""} onChange={e=>{reset();setInfo({...info,[k]:e.target.value})}}/></label>)}</div>
     <label className="block">Description<input className={field} value={info.description??""} onChange={e=>{reset();setInfo({...info,description:e.target.value})}}/></label>
    </section>
    {!project&&<section className={panel}>
     <h3 className="text-sm font-semibold text-white">Files &amp; choices · {selected.length} selected</h3>
     <div className="grid sm:grid-cols-2 gap-3">
       <label>Selection rule<select className={field} value={mode} onChange={e=>{reset();setMode(e.target.value)}}>{Object.entries(rules).map(([k,v])=><option key={k} disabled={k==="Always"&&selected.length>1} value={k}>{v}</option>)}</select></label>
       {mode!=="Always"&&<label>Page name<input className={field} value={page} onChange={e=>{reset();setPage(e.target.value)}}/></label>}
     </div>
     {rows.map((r,i)=><div key={r.key} {...itemMenu(r.name||r.source, [
       {label:r.selected?"Exclude option":"Include option",icon:FileCheck2,disabled:busy,run:()=>change(i,{selected:!r.selected})},
       {label:"Move earlier",icon:ChevronUp,disabled:busy||!i,run:()=>move(i,i-1)},
       {label:"Move later",icon:ChevronDown,disabled:busy||i===rows.length-1,run:()=>move(i,i+1)},
     ])} className="border-t border-white/10 pt-3">
       <div className="flex gap-2 items-center"><input aria-label={"Include "+r.name} type="checkbox" checked={r.selected} onChange={e=>change(i,{selected:e.target.checked})} className="accent-amber-400"/>
         <span className="flex-1 truncate" title={r.source}>{r.source}</span><span>{r.files} files</span>
         <button title="Move earlier" disabled={!i} onClick={()=>move(i,i-1)}><ChevronUp size={14}/></button>
         <button title="Move later" disabled={i===rows.length-1} onClick={()=>move(i,i+1)}><ChevronDown size={14}/></button>
       </div>
       {r.selected&&<div className="grid sm:grid-cols-3 gap-2 mt-1">
         <label>Option name<input className={field} value={r.name??""} onChange={e=>change(i,{name:e.target.value})}/></label>
         <label>Install target<select className={field} value={r.preset} onChange={e=>change(i,{preset:+e.target.value})}>{formats.map((f,n)=><option key={n} value={n}>{f}</option>)}</select></label>
         <label>Runtime folder<input className={field} disabled={r.preset===2} value={r.folder??""} onChange={e=>change(i,{folder:e.target.value})}/></label>
       </div>}
     </div>)}
     <label className="flex gap-2"><input type="checkbox" className="accent-amber-400" checked={strip} onChange={e=>{reset();setStrip(e.target.checked)}}/>Exclude logs, backups and temporary files</label>
    </section>}
    <section className={panel}>
     <div className="flex flex-wrap gap-2 items-center">
      <select aria-label="Preview platform" value={route} onChange={e=>{reset();setRoute(+e.target.value)}} className={btn}>{["Steam · Windows","Steam · Proton","Game Pass","Server · Windows","Server · Wine"].map((s,i)=><option value={i} key={i}>{s}</option>)}</select>
      <button className={btn} onClick={()=>build("validate")}><FileCheck2 size={14}/>Validate</button>
      <button className={btn+" ml-auto"} onClick={()=>build("save")}><Save size={14}/>Save as</button>
      <select className="rounded-lg bg-zinc-900 px-2" aria-label="Archive format" value={format} onChange={e=>setFormat(e.target.value)}>
       {["zip","7z","rar"].map(f=><option value={f} key={f}>{f.toUpperCase()}</option>)}
      </select>
      <button className="flex gap-1 items-center rounded-lg bg-amber-400 text-black px-3 py-2 font-semibold" onClick={()=>build("export")}><PackagePlus size={14}/>Export {format.toUpperCase()}</button>
     </div>
     {result&&<div className="space-y-2"><p className="text-emerald-200">{result.count} destinations · {result.bytes.toLocaleString()} bytes · {result.options} options</p>
       {result.output&&<p className="break-all">{result.output}</p>}
       {result.output?.toLowerCase().endsWith(".fomodproj")&&<button className={btn} onClick={()=>openProject(result.output!)}>Edit in FOMOD Builder</button>}
       {result.output&&/\.(zip|7z|rar)$/i.test(result.output)&&<button className={btn} onClick={()=>send(result.output!)}>Review installer in Sync</button>}
       <details><summary className="cursor-pointer text-zinc-200">Preview all choices</summary><pre className="text-[11px] overflow-auto max-h-52">{result.files.join("\n")}</pre></details>
     </div>}
    </section>
   </>}
   {busy&&<p role="status" className="text-amber-200">Working…</p>}
   {error&&<p role="alert" className="text-rose-200 break-words">{error}</p>}
 </fieldset>
}
