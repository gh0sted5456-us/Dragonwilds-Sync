import { useEffect, useMemo, useRef, useState } from "react";
import { open, save } from "@tauri-apps/plugin-dialog";
import { invoke } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import {
  AlertTriangle,
  Archive,
  Check,
  CheckCircle2,
  ChevronDown,
  FileCheck2,
  FileJson2,
  FileSearch,
  FolderOpen,
  Layers,
  LoaderCircle,
  Plus,
  Save,
  Scale,
  Search,
  ShieldCheck,
  Sparkles,
  XCircle,
} from "lucide-react";
import { confirm, message } from "./ConfirmationDialog";
import { Setup, FilesPanel, PagePanel, leaf } from "./BuilderPanels";
import { RequirementSearch } from "./RequirementSearch";
import {
  addMods,
  analyzeProjectReadiness,
  applyTemplate,
  blank,
  FOMOD_TEMPLATES,
  newProject,
  page,
  routes,
  type Detected,
  type Preview,
  type Project,
  type TemplateId,
  type Workspace,
} from "../lib/builderProject";
import { BuilderPreview } from "./BuilderPreview";
import { BuilderMetadata } from "./BuilderMetadata";
import { SyncManifestEditor } from "./SyncManifestEditor";
import {
  createDefaultSyncManifest,
  inferSourceFromUrl,
  parseSyncManifestJson,
  sanitizeManifestModId,
  serializeSyncManifestJson,
  type SyncModManifest,
} from "../lib/syncManifest";
import { api } from "../lib/tauri";
import { useVerifiedAuthor } from "../lib/verifiedAuthor";
import { safeStorageGet, safeStorageJson, safeStorageRemove, safeStorageSet } from "../lib/storage";
import "./builder.css";

type Props={nav:React.ReactNode;visible:boolean;drop?:string[];consume:(paths:string[])=>void;send:(file:string)=>void};
type Opened={workspace:Workspace;stamp?:string};
const engine=<T,>(action:string,fields:object)=>invoke<T>("fomod_builder",{request:{action,...fields}});
const archives=["zip","7z","rar"];
const projectFilter={name:"Builder project",extensions:["fomodproj"]};
const archiveFilter={name:"Mod archives",extensions:archives};
const issue=(e:unknown)=>String(e).replace(/^Configuration error: /,"");
const basename=(s:string)=>s.replace(/[\\/:*?"<>|]/g,"_").trim().replace(/(?:_FOMOD)+$/i,"")||"Installer";

function projectToSyncManifest(proj:Project):SyncModManifest{
  const parsed=parseSyncManifestJson(proj.SyncManifestJson);
  const lane=proj.Preset===0?"runeschema":proj.Preset===1?"ue4ss":"game";
  const inferredSource=inferSourceFromUrl(proj.Website,proj.CurseForgeId);
  const reqs=proj.Requirements.filter(r=>r.Name?.trim()).map(r=>({
    name:r.Name.trim(),
    ...(r.Url?.trim()?{url:r.Url.trim()}:{}),
    ...(r.Note?.trim()?{notes:r.Note.trim()}:{}),
  }));
  if(parsed){
    return {
      ...parsed,
      mod:{
        ...parsed.mod,
        id:sanitizeManifestModId(proj.Mod||proj.Name||parsed.mod.id||"CustomMod"),
        name:proj.Name.trim()||parsed.mod.name,
        version:proj.Version.trim()||parsed.mod.version,
        author:proj.Author.trim()||parsed.mod.author,
        summary:proj.Description.trim()||parsed.mod.summary,
        lane,
      },
      source:inferredSource
        ? {...parsed.source,...inferredSource}
        : parsed.source,
      requires:reqs.length?reqs:parsed.requires,
    };
  }
  const hasJ4s=(proj.Author||"").toLowerCase().includes("jonesing4space");
  return createDefaultSyncManifest({
    id:proj.Mod||proj.Name||"CustomMod",
    name:proj.Name,
    version:proj.Version,
    author:proj.Author,
    summary:proj.Description,
    lane,
    projectUrl:proj.Website,
    curseforgeId:proj.CurseForgeId,
    requires:reqs,
    presetId:hasJ4s?"jonesing4space":"all-rights-reserved",
  });
}

export function BuilderStudio({nav:tabs,visible,drop,consume,send}:Props){
  const verifiedAuthor=useVerifiedAuthor();
  const [work,setWork]=useState(blank);
  const [dirty,setDirty]=useState(false);
  const undo=useRef<Workspace[]>([]),redo=useRef<Workspace[]>([]);
  const draftKey="sync.builder.recovery.1";
  const [recovery,offer]=useState(()=>!!safeStorageGet(draftKey));
  const draftTimer=useRef<number|undefined>(undefined);
  function clearDraft(){
    window.clearTimeout(draftTimer.current);
    if(!recovery)safeStorageRemove(draftKey);
  }
  useEffect(()=>{
    if(!dirty||recovery)return;
    draftTimer.current=window.setTimeout(()=>{
      if(!safeStorageSet(draftKey,JSON.stringify(work))){
        setError("Draft could not be cached. Save the project to keep your edits.");
      }
    },800);
    return ()=>window.clearTimeout(draftTimer.current);
  },[dirty,work,recovery]);
  function step(back:boolean){
    if(lock.current)return;
    const next=(back?undo:redo).current.pop();
    if(!next)return;
    (back?redo:undo).current.push(work);
    setWork(next);setDirty(true);setRoute(0);reset();
    const project=next.Downloads[next.Active];
    if(!["setup","requirements","permissions","metadata","review"].includes(view)&&!project.Choices.some(c=>c.Id===view)&&
      !project.Pages.some((_,i)=>view==="page"+i))select("setup");
    setStatus(back?"Undid edit":"Redid edit");
  }
  async function recover(){
    if(!await discard())return;
    try{
      const saved=JSON.parse(safeStorageGet(draftKey)||"null") as Workspace;
      if(!saved?.Downloads?.[saved.Active]||!saved.Downloads.every(d=>d.Choices?.[0]?.Id&&Array.isArray(d.Pages)))throw Error();
      replace(saved,"","",true);offer(false);setStatus("Draft recovered. Save as a new project.");
    }catch{setError("This draft could not be read.")}
  }
  const [path,setPath]=useState("");
  const [stamp,setStamp]=useState("");
  const [view,setView]=useState("setup");
  const [strip,setStrip]=useState(true);
  const [status,setStatus]=useState("");
  const [error,setError]=useState("");
  const [busy,setBusy]=useState("");
  const [recents,setRecents]=useState<string[]>(()=>
    safeStorageJson<unknown[]>("sync_builder_recent",[],Array.isArray)
      .filter((f):f is string=>typeof f==="string"&&/\.fomodproj$/i.test(f))
      .slice(0,5)
  );
  function remember(file:string){
    const list=file?[file,...recents.filter(f=>f!==file)].slice(0,5):[];
    setRecents(list);
    safeStorageSet("sync_builder_recent",JSON.stringify(list));
  }
  const [result,setResult]=useState<Preview>();
  const [outputs,setOutputs]=useState<string[]>([]);
  const [format,setFormat]=useState("zip");
  const [route,setRoute]=useState(0);
  const lock=useRef(false);
  const menu=useRef<HTMLDetailsElement>(null);
  const shell=useRef<HTMLDivElement>(null);
  const lastDrop=useRef<string[]|undefined>(undefined);
  const p=work.Downloads[work.Active];
  const ci=p.Choices.findIndex(c=>c.Id===view);
  const pi=/^page\d+$/.test(view)?Number(view.slice(4)):-1;
  const select=(id:string)=>{setView(id);shell.current?.scrollTo(0,0)};
  const reset=()=>{setStatus("");setError("");setResult(undefined);setOutputs([])};
  const readiness=useMemo(()=>analyzeProjectReadiness(p),[p]);
  const isFreshProject=!p.Name.trim()&&p.Choices.length===1&&p.Choices[0].Maps.length===0&&p.Pages.length===0&&p.Requirements.length===0;
  const manifestEnabled=Boolean(p.SyncManifestJson&&p.SyncManifestJson.trim().length>0);
  const currentManifest=useMemo(()=>projectToSyncManifest(p),[p]);
  const [embeddingDocs,setEmbeddingDocs]=useState(false);

  function updateProjectManifest(next:SyncModManifest){
    edit(d=>{
      d.SyncManifestJson=serializeSyncManifestJson(next);
    });
  }

  async function embedMappedLegalDocs(){
    const dirs=new Set<string>();
    for(const c of p.Choices){
      for(const m of c.Maps){
        if(m.Source&&m.Inside==null)dirs.add(m.Source);
      }
    }
    if(!dirs.size){
      setStatus("Map a local mod folder first so Sync can scan for license & credit files.");
      return;
    }
    setEmbeddingDocs(true);
    try{
      const existingDocs=[...(currentManifest.legal?.documents??[])];
      const seen=new Set(existingDocs.map(d=>(d.filename||d.title).toLowerCase()));
      let added=0;
      for(const dir of dirs){
        const docs=await api.readModLegalDocs(dir).catch(()=>[]);
        for(const doc of docs){
          const key=(doc.filename||doc.title).toLowerCase();
          if(seen.has(key))continue;
          seen.add(key);
          existingDocs.push({
            kind:doc.kind,
            title:doc.title,
            filename:doc.filename,
            content:doc.content,
          });
          added++;
        }
      }
      if(!added){
        setStatus("No new license or credit files found in mapped folders.");
        return;
      }
      updateProjectManifest({
        ...currentManifest,
        legal:{
          ...(currentManifest.legal??{}),
          documents:existingDocs,
        },
      });
      setStatus(`Embedded ${added} license/credits file${added===1?"":"s"} into dragonwilds-sync.json.`);
    }finally{
      setEmbeddingDocs(false);
    }
  }

  function change(fn:(w:Workspace)=>void){
    const next=structuredClone(work);
    fn(next);
    undo.current=[...undo.current.slice(-39),work];redo.current=[];
    setWork(next);setDirty(true);reset();
  }
  function edit(fn:(d:Project)=>void){change(w=>fn(w.Downloads[w.Active]))}
  function switchDownload(i:number){
    setWork({...work,Active:i});select("setup");setRoute(0);reset();
  }
  function replace(next:Workspace,file="",hash="",modified=false){
    clearDraft();undo.current=[];redo.current=[];
    reset();setPath(file);setStamp(hash);setWork(next);setDirty(modified);select("setup");setRoute(0);
  }
  async function run(label:string,job:()=>Promise<void>){
    if(lock.current)return;
    lock.current=true;setBusy(label);setError("");setStatus("");
    try{await job()}catch(e){setError(issue(e))}
    finally{lock.current=false;setBusy("")}
  }
  const discard=()=>!dirty||confirm("Unsaved changes to this installer will be lost.",{title:"Discard changes?",okLabel:"Discard"});
  async function read(file:string,importing=false){
    if(!await discard())return;
    const loaded=await engine<Opened>(importing?"studioImport":"studioOpen",{project:file});
    replace(loaded.workspace,importing?"":file,loaded.stamp,importing);
    if(!importing)remember(file);
  }
  function add(paths:string[]){
    return run("Reading sources",async()=>{
      const file=paths.find(v=>/\.(fomodproj|xml)$/i.test(v));
      if(file){
        if(paths.length!==1)throw Error("Open a single project or installer at a time.");
        return read(file,/\.xml$/i.test(file));
      }
      const {mods,installer}=await engine<{mods:Detected[];installer?:boolean}>("studioAdd",{sources:paths,strip});
      if(installer)return read(paths[0],true);
      const existing=new Set(p.Choices.flatMap(c=>c.Maps.map(m=>JSON.stringify([m.Source,m.Inside]))));
      const fresh=mods.filter(m=>!m.maps.every(f=>existing.has(JSON.stringify([f.Source,f.Inside]))));
      if(!fresh.length)throw Error("These sources are already included. Use a choice to map them again.");
      edit(d=>addMods(d,fresh));
      select(p.Pages.length||p.Choices[0].Maps.length||fresh.length>1?"page"+p.Pages.length:"setup");
      setStatus(fresh.length===1?"Source added":fresh.length+" sources added as choices");
    });
  }
  useEffect(()=>{
    if(!drop||busy||lock.current||lastDrop.current===drop)return;
    lastDrop.current=drop;consume(drop);void add(drop);
  },[drop,busy]);
  async function browse(kind:"folder"|"archives"|"project"|"import"){
    try{
      const file=await open(kind==="folder"?{directory:true}:{
        multiple:kind==="archives",filters:[kind==="project"?projectFilter:kind==="import"?{name:"FOMOD installer",extensions:[...archives,"xml"]}:archiveFilter]
      });
      if(!file)return;
      if(kind==="import"&&typeof file==="string")await run("Importing installer",()=>read(file,true));
      else await add(typeof file==="string"?[file]:file);
    }catch(e){setError(issue(e))}
  }
  function store(as=false){
    return run("Saving project",async()=>{
      const output=(!as&&path)||await save({defaultPath:basename(p.Name)+".fomodproj",filters:[projectFilter]});
      if(!output)return;
      const result=await engine<{stamp:string}>("studioSave",{workspace:work,output,stamp:output===path?stamp:null});
      clearDraft();remember(output);setPath(output);setStamp(result.stamp);setDirty(false);setStatus("Project saved");
    })
  }
  function validate(n=route){
    select("review");setRoute(n);setResult(undefined);
    return run("Checking files",async()=>{
      setResult(await engine<Preview>("studioCheck",{workspace:work,route:n}));
      setStatus("Checks passed");
    });
  }
  function build(all=false){
    return run("Building "+format.toUpperCase(),async()=>{
      const output=all?await save({title:"New folder for all installers",defaultPath:basename(p.Name)+" downloads"}):
        await save({title:"Export to a new archive",defaultPath:basename(p.Name)+"_FOMOD."+format,filters:[{name:format.toUpperCase(),extensions:[format]}]});
      if(!output)return;
      setOutputs([]);
      // Refresh any enabled SyncManifestJson with latest project metadata/requirements right before exporting
      const exportWork:Workspace={
        ...work,
        Downloads:work.Downloads.map(d=>
          d.SyncManifestJson&&d.SyncManifestJson.trim()
            ? {...d,SyncManifestJson:serializeSyncManifestJson(projectToSyncManifest(d))}
            : d
        ),
      };
      const built=await engine<{outputs:string[]}>(all?"studioAll":"studioExport",{workspace:exportWork,extension:"."+format,output});
      setOutputs(built.outputs);select("review");setStatus("Export complete");
    })
  }
  function example(){
    return run("Creating sample project",async()=>{
      if(!await discard())return;
      const demo=await engine<Opened>("studioExample",{});
      replace(demo.workspace,"","",true);
      setStatus("Sample project loaded. Sample files are in your staging folder.");
    });
  }
  async function useTemplate(tpl:TemplateId){
    if(!isFreshProject&&!await confirm("Replace this download's pages and structure with the selected template? Mapped source files stay untouched on disk.",{title:"Apply template?",okLabel:"Apply template"}))return;
    edit(d=>applyTemplate(d,tpl,verifiedAuthor.verified?verifiedAuthor.username??undefined:undefined));
    const meta=FOMOD_TEMPLATES.find(t=>t.id===tpl);
    setStatus(`Applied “${meta?.name??tpl}” template.`);
  }
  function shortcut(){
    return run("Creating shortcut",async()=>{
      const result=await engine<{output:string}>("studioShortcut",{project:path});
      setStatus("Shortcut saved · "+result.output);
    });
  }
  const current=useRef({dirty,busy,visible,store,step,clearDraft});
  current.current={dirty,busy,visible,store,step,clearDraft};
  useEffect(()=>{
    let asking=false;
    const close=getCurrentWindow().onCloseRequested(async event=>{
      if(asking){event.preventDefault();return}
      if(current.current.busy){
        event.preventDefault();
        asking=true;await message("Wait for the current Builder task to finish before closing Sync.");asking=false;
      }else if(current.current.dirty){
        asking=true;
        if(!await confirm("The FOMOD project has unsaved changes.",{title:"Close Sync?",okLabel:"Discard changes",cancelLabel:"Keep editing"}))event.preventDefault();else current.current.clearDraft();
        asking=false;
      }
    });
    function key(e:KeyboardEvent){
      if(!current.current.visible||e.defaultPrevented)return;
      if(e.ctrlKey&&!e.altKey&&["z","y"].includes(e.key.toLowerCase())&&
        !(e.target instanceof HTMLElement&&e.target.closest("input,textarea,[contenteditable=true]"))&&
        !document.querySelector("dialog[open],[aria-modal=true]")){
        e.preventDefault();current.current.step(e.key.toLowerCase()==="z"&&!e.shiftKey);
      }
      if(e.key==="Escape"&&menu.current)menu.current.open=false;
      if(e.ctrlKey&&!e.altKey&&e.key.toLowerCase()==="s"&&!document.querySelector("dialog[open],[aria-modal=true]")){
        e.preventDefault();if(!e.repeat)void current.current.store(e.shiftKey);
      }
    }
    function outside(e:Event){if(menu.current&&!menu.current.contains(e.target as Node))menu.current.open=false}
    document.addEventListener("pointerdown",outside);
    window.addEventListener("keydown",key);
    return ()=>{void close.then(stop=>stop());window.removeEventListener("keydown",key);document.removeEventListener("pointerdown",outside)};
  },[]);
  const shared={p,edit,run,onStatus:setStatus};
  const nav=(id:string,label:string,icon?:React.ReactNode,badge?:string|number)=>(
    <button key={id} type="button" aria-current={view===id?"page":undefined} onClick={()=>select(id)}>
      {icon}
      <span className="truncate flex-1 text-left">{label||"Untitled"}</span>
      {badge!==undefined&&badge!==0&&badge!==""&&(
        <span className="px-1.5 py-0.2 rounded-full bg-white/10 text-[10px] text-zinc-300 shrink-0">{badge}</span>
      )}
    </button>
  );
  const name=leaf(path)||"New project";
  return <div className="builder">
    <div className="builder-head">
      <nav aria-label="Mod Author" className="author-tabs">{tabs}</nav>
      <fieldset disabled={!!busy} className="builder-tools">
      <details ref={menu} className="project-menu">
        <summary>Project <ChevronDown size={13}/></summary>
        <div onClick={()=>{if(menu.current)menu.current.open=false}}>
          <button type="button" onClick={async()=>{if(await discard())replace(blank())}}>New project</button>
          <button type="button" onClick={()=>browse("project")}>Open project…</button>
          <button type="button" onClick={()=>browse("import")}>Import installer…</button>
          <button type="button" onClick={()=>store(true)}>Save as…</button>
          <button type="button" disabled={!undo.current.length} onClick={()=>step(true)}>Undo edit · Ctrl+Z</button>
          <button type="button" disabled={!redo.current.length} onClick={()=>step(false)}>Redo edit · Ctrl+Y</button>
          <button type="button" disabled={!path||dirty} onClick={shortcut} title="Save first to create a shortcut beside the project">Create shortcut</button>
          <button type="button" onClick={example}>Try an example</button>
          {recents.length>0&&<><small>Recent projects</small>
            {recents.map(f=><button type="button" key={f} title={f} onClick={()=>add([f])}><span className="truncate">{leaf(f)}</span></button>)}
            <button type="button" onClick={()=>remember("")}>Clear recent list</button></>}
        </div>
      </details>
      <span title={name} className="truncate flex-1 min-w-16">{dirty&&<span className="text-amber-200">Unsaved · </span>}{name}</span>
      <button type="button" className="accent" onClick={()=>store()} title="Save project (Ctrl+S)"><Save size={14}/>Save</button>
      <button type="button" onClick={()=>validate()}><FileCheck2 size={14}/>Validate</button>
      <button type="button" onClick={()=>build()}><Archive size={14}/>Export {format.toUpperCase()}</button>
      </fieldset>
    </div>
    {recovery&&<div className="builder-status">An unsaved draft is available.
      <button type="button" disabled={!!busy} onClick={()=>void recover()}>Recover draft</button>
      <button type="button" disabled={!!busy} onClick={async()=>{if(await confirm("Remove the cached draft?",{title:"Discard draft?",okLabel:"Discard"})){safeStorageRemove(draftKey);offer(false)}}}>Discard draft</button>
    </div>}
    {(busy||error||status)&&<div className="builder-status" role={error?"alert":"status"}>
      {busy?<><LoaderCircle className="animate-spin" size={14}/>{busy}…</>:error||status}
      {busy&&/^(Reading|Checking|Previewing|Importing)/.test(busy)&&<button type="button" onClick={()=>void invoke("cancel_builder_read").catch(e=>setError(issue(e)))}>Cancel</button>}
    </div>}
    <fieldset className="builder-body" disabled={!!busy} data-builder-slot aria-busy={!!busy}>
      <nav aria-label="Installer outline">
        <div className="line">
          <select aria-label="Active download" value={work.Active} onChange={e=>switchDownload(+e.target.value)}>
            {work.Downloads.map((d,i)=><option value={i} key={i}>{d.Part||"Untitled download"}</option>)}
          </select>
          <button type="button" title="Add download" onClick={()=>{
            let i=work.Downloads.length+1;while(work.Downloads.some(d=>d.Part==="Download "+i))i++;
            change(w=>{const d=newProject("Download "+i);d.Author=p.Author;d.Version=p.Version;w.Active=w.Downloads.push(d)-1});
            select("setup");setRoute(0);
          }}><Plus size={15}/></button>
        </div>
        {nav("setup","Setup",<Layers size={14}/>)}
        {nav("requirements","Requirements",<ShieldCheck size={14}/>,p.Requirements.length)}
        {nav("permissions","Permissions & License",<Scale size={14}/>,manifestEnabled?"On":undefined)}
        {nav("metadata","Online metadata",<Search size={14}/>)}
        {nav(p.Choices[0].Id,"Always installed",<FolderOpen size={14}/>,p.Choices[0].Maps.length)}
        <div className="outline-label">Installer pages</div>
        {p.Pages.map((s,i)=><div key={i}>
          {nav("page"+i,(i+1)+". "+s.Name)}
          {s.Groups.map(g=><div className="outline-group" key={g.Id}>
            <small>{g.Name}</small>
            {p.Choices.filter(c=>c.Group===g.Id).map(c=>nav(c.Id,c.Name,undefined,c.Maps.length))}
          </div>)}
        </div>)}
        <button type="button" onClick={()=>{edit(d=>d.Pages.push(page()));select("page"+p.Pages.length)}}><Plus size={14}/>Add page</button>
        <div className="outline-label">Package</div>
        {nav("review","Review & export",<Check size={14}/>,readiness.errors>0?`${readiness.errors}!`:undefined)}

        {/* Live Preflight Summary Pill */}
        <button
          type="button"
          onClick={()=>select("review")}
          className={`mt-3 w-full !justify-start rounded-lg border p-2 text-left text-[11px] ${
            readiness.errors>0
              ? "!border-rose-400/30 !bg-rose-500/10 !text-rose-200"
              : readiness.warnings>0
              ? "!border-amber-400/30 !bg-amber-500/10 !text-amber-200"
              : "!border-emerald-400/30 !bg-emerald-500/10 !text-emerald-200"
          }`}
          title="Open preflight readiness checklist"
        >
          {readiness.errors>0 ? <XCircle size={13} className="shrink-0"/> : readiness.warnings>0 ? <AlertTriangle size={13} className="shrink-0"/> : <CheckCircle2 size={13} className="shrink-0"/>}
          <span className="truncate">
            {readiness.errors>0
              ? `${readiness.errors} item${readiness.errors===1?"":"s"} needed`
              : readiness.warnings>0
              ? `Ready · ${readiness.warnings} tip${readiness.warnings===1?"":"s"}`
              : "Ready to export"}
          </span>
        </button>
      </nav>
      <div ref={shell} className="builder-scroll"><div>
        {view==="requirements"&&<RequirementSearch p={p} edit={edit} onStatus={setStatus}/>}
        {view==="permissions"&&(
          <div className="space-y-4">
            <section>
              <div className="line">
                <div className="flex items-center gap-2">
                  <FileJson2 size={15} className="text-amber-300 shrink-0"/>
                  <h3>Permissions, License &amp; Sharing Exceptions</h3>
                </div>
                <button
                  type="button"
                  disabled={embeddingDocs}
                  onClick={()=>void embedMappedLegalDocs()}
                >
                  <FileSearch size={13}/>{embeddingDocs?"Scanning…":"Embed mapped license / credits files"}
                </button>
              </div>
              <label className="flex items-start gap-2.5 cursor-pointer">
                <input
                  type="checkbox"
                  className="mt-0.5 accent-amber-400"
                  checked={manifestEnabled}
                  onChange={e=>{
                    if(e.target.checked){
                      updateProjectManifest(currentManifest);
                      setStatus("Unified dragonwilds-sync.json enabled for this installer.");
                    }else{
                      edit(d=>{d.SyncManifestJson=""});
                      setStatus("Unified dragonwilds-sync.json disabled for this installer.");
                    }
                  }}
                />
                <span className="text-xs text-zinc-200 leading-relaxed">
                  <strong>Bundle unified <code className="font-mono text-amber-200">dragonwilds-sync.json</code> inside exported FOMOD</strong>
                  <span className="block text-[11px] text-zinc-400">
                    Writes a plain UTF-8 JSON file (Nexus-safe, no nested ZIPs) with your chosen license, permissions matrix, sharing exceptions, attributions, and metadata so Sync reads them automatically when players install your mod.
                  </span>
                </span>
              </label>
              {(currentManifest.legal?.documents?.length??0)>0&&(
                <div className="flex flex-wrap gap-1.5 pt-1">
                  {currentManifest.legal!.documents!.map((doc,idx)=>(
                    <span key={`${doc.filename||doc.title}-${idx}`} className="inline-flex items-center gap-1.5 rounded-md border border-sky-400/30 bg-sky-500/10 px-2 py-0.5 text-[11px] text-sky-200">
                      <span className="font-mono">{doc.filename||doc.title}</span>
                      <button
                        type="button"
                        className="!p-0 !border-0 !bg-transparent text-sky-300 hover:text-rose-300"
                        title="Remove embedded document"
                        onClick={()=>{
                          const docs=(currentManifest.legal?.documents??[]).filter((_,i)=>i!==idx);
                          updateProjectManifest({
                            ...currentManifest,
                            legal:{...(currentManifest.legal??{}),documents:docs},
                          });
                        }}
                      >
                        ×
                      </button>
                    </span>
                  ))}
                </div>
              )}
            </section>
            <SyncManifestEditor
              value={currentManifest}
              onChange={updateProjectManifest}
            />
          </div>
        )}
        {view==="metadata"&&<BuilderMetadata {...shared} finish={s=>{select("setup");setStatus(s)}}/>}
        {view==="setup"&&<>
          <section className="builder-drop">
            <div><h3>Drop mod folders or archives</h3><p>Sync detects RuneSchema, UE4SS and game files automatically. Multiple mods become choices.</p></div>
            <div className="flex flex-wrap gap-2"><button type="button" className="accent" onClick={()=>browse("folder")}><FolderOpen size={14}/>Add mod folder</button>
              <button type="button" onClick={()=>browse("archives")}><Archive size={14}/>Add archives</button>
              {!path&&<button type="button" onClick={()=>browse("project")}>Open project</button>}</div>
            <label className="flex gap-2 items-center"><input type="checkbox" checked={strip} onChange={e=>setStrip(e.target.checked)}/>Exclude logs, backups and temporary files on import</label>
          </section>

          {isFreshProject&&(
            <section>
              <div className="line">
                <div className="flex items-center gap-2">
                  <Sparkles size={14} className="text-amber-300 shrink-0"/>
                  <h3>Start from a Dragonwilds template</h3>
                </div>
                <span className="text-[11px] text-zinc-400">Optional quick scaffold</span>
              </div>
              <div className="builder-templates">
                {FOMOD_TEMPLATES.map(tpl=>(
                  <button
                    key={tpl.id}
                    type="button"
                    onClick={()=>void useTemplate(tpl.id)}
                    className="!flex-col !items-start !justify-start !whitespace-normal text-left !p-3 hover:!border-amber-400/40"
                  >
                    <strong className="text-zinc-100 text-xs">{tpl.name}</strong>
                    <span className="text-[11px] text-zinc-400 leading-snug mt-0.5">{tpl.summary}</span>
                  </button>
                ))}
              </div>
            </section>
          )}

          <Setup {...shared} metadata={()=>select("metadata")} openRequirements={()=>select("requirements")}/>
          {work.Downloads.length>1&&<button type="button" onClick={async()=>{
            if(await confirm("Remove this download and its choices from the project?",{okLabel:"Remove download"})){
              change(w=>{w.Downloads.splice(w.Active,1);w.Active=0});setRoute(0)
            }
          }}>Remove download</button>}
        </>}
        {ci>=0&&<FilesPanel key={view} {...shared} index={ci} select={select}/>}
        {pi>=0&&p.Pages[pi]&&<PagePanel {...shared} index={pi} select={select}/>}
        {view==="review"&&<>
          {/* Live Preflight Readiness Checklist */}
          <section>
            <div className="line">
              <h3>Preflight checklist</h3>
              <span className={`px-2 py-0.5 rounded-full text-[11px] font-medium border ${
                readiness.errors>0
                  ? "border-rose-400/35 bg-rose-500/15 text-rose-200"
                  : readiness.warnings>0
                  ? "border-amber-400/35 bg-amber-500/15 text-amber-200"
                  : "border-emerald-400/35 bg-emerald-500/15 text-emerald-200"
              }`}>
                {readiness.errors>0
                  ? `${readiness.errors} required fix${readiness.errors===1?"":"es"}`
                  : readiness.warnings>0
                  ? `Ready (${readiness.warnings} optional tip${readiness.warnings===1?"":"s"})`
                  : "All checks passed"}
              </span>
            </div>
            <div className="space-y-1.5">
              {readiness.items.map((item,idx)=>(
                <button
                  key={idx}
                  type="button"
                  onClick={()=>select(item.target)}
                  className="w-full !justify-start !whitespace-normal text-left !px-3 !py-2"
                >
                  {item.level==="error" ? (
                    <XCircle size={14} className="text-rose-400 shrink-0"/>
                  ) : item.level==="warn" ? (
                    <AlertTriangle size={14} className="text-amber-300 shrink-0"/>
                  ) : (
                    <CheckCircle2 size={14} className="text-emerald-400 shrink-0"/>
                  )}
                  <span className="min-w-0 flex-1">
                    <span className="block text-zinc-100">{item.label}</span>
                    {item.detail&&<span className="block text-[11px] text-zinc-400 mt-0.5">{item.detail}</span>}
                  </span>
                </button>
              ))}
            </div>
          </section>

          <section>
            <h3>{p.Name||"Untitled installer"} · {p.Part}</h3>
            <div className="grid2">
              <label>Preview target<select value={route} onChange={e=>validate(+e.target.value)}>
                {(p.Preset!==2?routes:p.Launchers.length?p.Launchers.map(l=>l.Name):["Game root"]).map((s,i)=><option value={i} key={i}>{s}</option>)}
              </select></label>
              <label>Archive format<select value={format} onChange={e=>setFormat(e.target.value)}>{archives.map(a=><option key={a} value={a}>{a.toUpperCase()}</option>)}</select></label>
            </div>
            <p>Export creates a new _FOMOD archive. Use Validate to check paths before exporting.</p>
            <div className="flex flex-wrap gap-2">
              <button type="button" onClick={()=>validate()}><FileCheck2 size={14}/>Validate paths</button>
              <button type="button" className="accent" onClick={()=>build()}><Archive size={14}/>Export {format.toUpperCase()}</button>
              {work.Downloads.length>1&&<button type="button" onClick={()=>build(true)}>Export all {work.Downloads.length} downloads</button>}
            </div>
          </section>
          <BuilderPreview key={work.Active} workspace={work} run={run}/>
          {outputs.map(f=><section key={f}><p className="break-all">{f}</p><button type="button" className="accent" onClick={()=>send(f)}>Review installer in Sync</button></section>)}
          {result&&<section><h3>Install paths · {(result.bytes/1048576).toFixed(2)} MiB</h3>
            {result.groups.map(g=><details key={g.id}><summary>{p.Choices.find(c=>c.Id===g.id)?.Name} · {g.count} files</summary>
              <pre className="overflow-auto max-h-56">{g.files.join("\n")}</pre>{g.count>g.files.length&&<p>Preview limited to 1,500 paths across choices.</p>}
            </details>)}</section>}
        </>}
      </div></div>
    </fieldset>
  </div>
}
