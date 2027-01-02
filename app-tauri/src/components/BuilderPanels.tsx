import { useState } from "react";
import { open, save } from "@tauri-apps/plugin-dialog";
import { convertFileSrc, invoke } from "@tauri-apps/api/core";
import {
  Archive,
  ArrowDown,
  ArrowUp,
  Copy,
  FileSearch,
  Fingerprint,
  FolderOpen,
  ImageIcon,
  Plus,
  Search,
  ShieldCheck,
  Sparkles,
  Trash2,
  X,
} from "lucide-react";
import { confirm } from "./ConfirmationDialog";
import { api } from "../lib/tauri";
import { useVerifiedAuthor } from "../lib/verifiedAuthor";
import {
  addChoicesToGroup,
  choice,
  computeMappingDestination,
  duplicateChoice,
  duplicatePage,
  EXCLUDE_PRESETS,
  group,
  modes,
  move,
  preset,
  removeChoices,
  types,
  type Choice,
  type Detected,
  type Project,
  type Route,
} from "../lib/builderProject";

type Props={
  p:Project;
  edit:(fn:(p:Project)=>void)=>void;
  run:(name:string,job:()=>Promise<void>)=>Promise<void>;
  onStatus?:(msg:string)=>void;
};
export const leaf=(p:string)=>p.split(/[\\/]/).pop();

function localImgSrc(path:string):string|null{
  const trimmed=path.trim();
  if(!trimmed)return null;
  if(/^https?:\/\//i.test(trimmed)||trimmed.startsWith("data:"))return trimmed;
  try{return convertFileSrc(trimmed)}catch{return null}
}

function kindBadgeClass(kind:string):string{
  switch(kind){
    case "Recommended":return "border-emerald-400/35 bg-emerald-500/15 text-emerald-200";
    case "Required":return "border-amber-400/35 bg-amber-500/15 text-amber-200";
    case "NotUsable":return "border-rose-400/35 bg-rose-500/15 text-rose-200";
    case "CouldBeUsable":return "border-sky-400/35 bg-sky-500/15 text-sky-200";
    default:return "border-white/15 bg-white/[0.06] text-zinc-300";
  }
}

function Input({label,value,onChange,multi,placeholder}:{label:string;value:string;onChange:(v:string)=>void;multi?:boolean;placeholder?:string}){
  const attrs={value:value??"",placeholder,onChange:(e:{target:{value:string}})=>onChange(e.target.value)};
  return <label>{label}{multi?<textarea {...attrs} rows={3}/>:<input {...attrs}/>}</label>
}

function ImagePath({label,path,set,run}:{label:string;path:string;set:(path:string)=>void;run:Props["run"]}){
  const [broken,setBroken]=useState(false);
  const src=!broken?localImgSrc(path):null;
  return <div className="space-y-1.5">
    <div className="flex gap-2 items-end">
      {src ? (
        <img
          src={src}
          alt={label}
          onError={()=>setBroken(true)}
          className="w-16 h-10 rounded-lg object-cover border border-white/15 bg-black/40 shrink-0"
        />
      ) : path.trim() ? (
        <div className="w-16 h-10 rounded-lg border border-white/10 bg-white/[0.03] flex items-center justify-center text-zinc-500 shrink-0">
          <ImageIcon size={15}/>
        </div>
      ) : null}
      <div className="flex-1 min-w-0">
        <Input label={label} value={path} onChange={v=>{setBroken(false);set(v)}} placeholder="Optional PNG, JPG, or BMP image"/>
      </div>
      {path.trim()&&(
        <button type="button" title={"Clear "+label} onClick={()=>{setBroken(false);set("")}}><X size={14}/></button>
      )}
      <button type="button" title={"Browse for "+label} onClick={()=>run("Choosing artwork",async()=>{
        const file=await open({filters:[{name:"Artwork",extensions:["png","jpg","jpeg","bmp"]}]});
        if(file){setBroken(false);set(file)}
      })}><FolderOpen size={14}/></button>
    </div>
  </div>
}

export function Order({i,count,shift,remove,label,extra}:{i:number;count:number;shift?:(to:number)=>void;remove:()=>void;label:string;extra?:React.ReactNode}){
  return <div className="flex items-center gap-1">
    {extra}
    {shift&&count>1&&<>
      <button type="button" disabled={!i} title={"Move "+label+" up"} onClick={()=>shift(i-1)}><ArrowUp size={13}/></button>
      <button type="button" disabled={i===count-1} title={"Move "+label+" down"} onClick={()=>shift(i+1)}><ArrowDown size={13}/></button>
    </>}
    <button type="button" title={"Remove "+label} onClick={remove}><Trash2 size={13}/></button>
  </div>
}

export function Setup({p,edit,run,onStatus,metadata,openRequirements}:Props&{metadata:()=>void;openRequirements:()=>void}){
  const verifiedAuthor=useVerifiedAuthor();
  const [scanningDocs,setScanningDocs]=useState(false);

  async function scanLicenseDocs(){
    const dirs=new Set<string>();
    for(const c of p.Choices){
      for(const m of c.Maps){
        if(m.Source&&m.Inside==null)dirs.add(m.Source);
      }
    }
    if(!dirs.size){
      onStatus?.("Map a local mod folder first so Sync can scan for license & credit files.");
      return;
    }
    setScanningDocs(true);
    try{
      const foundPaths:string[]=[];
      for(const dir of dirs){
        const docs=await api.readModLegalDocs(dir).catch(()=>[]);
        for(const d of docs){
          const sep=dir.includes("\\")?"\\":"/";
          const full=dir.replace(/[\\/]+$/,"")+sep+d.relativePath.replaceAll("/",sep);
          foundPaths.push(full);
        }
      }
      if(!foundPaths.length){
        onStatus?.("No license, credits, or usage files found in the mapped folders.");
        return;
      }
      let addedCount=0;
      edit(d=>{
        const existing=new Set(d.Documents.map(x=>x.toLowerCase()));
        for(const fp of foundPaths){
          if(!existing.has(fp.toLowerCase())){
            d.Documents.push(fp);
            existing.add(fp.toLowerCase());
            addedCount++;
          }
        }
      });
      onStatus?.(addedCount?`Attached ${addedCount} license/credits file${addedCount===1?"":"s"} to Documents.`:"All discovered license/credits files are already attached.");
    }finally{
      setScanningDocs(false);
    }
  }

  return <>
    <section>
      <div className="line">
        <h3>Installer details</h3>
        <div className="flex items-center gap-2">
          {verifiedAuthor.verified&&verifiedAuthor.username&&p.Author.trim().toLowerCase()!==verifiedAuthor.username.toLowerCase()&&(
            <button
              type="button"
              className="!border-emerald-400/35 !bg-emerald-500/10 !text-emerald-200"
              title="Fill Authors with your API-verified Nexus Mods username"
              onClick={()=>edit(d=>d.Author=verifiedAuthor.username!)}
            >
              <Fingerprint size={13}/>Use {verifiedAuthor.username}
            </button>
          )}
          <button type="button" onClick={metadata}><Search size={13}/>Pull online info</button>
        </div>
      </div>
      <div className="grid2">
        <Input label="Mod name" value={p.Name} placeholder="e.g. Stained Glass Building Kit" onChange={v=>edit(d=>d.Name=v)}/>
        <Input label="Version" value={p.Version} placeholder="1.0.0" onChange={v=>edit(d=>d.Version=v)}/>
        <Input label="Authors" placeholder="Separate multiple authors with a semicolon" value={p.Author} onChange={v=>edit(d=>d.Author=v)}/>
        <Input label="Download name" value={p.Part} placeholder="Main" onChange={v=>edit(d=>d.Part=v)}/>
      </div>
      <Input label="Description" multi value={p.Description} placeholder="Short summary shown to players in the installer." onChange={v=>edit(d=>d.Description=v)}/>
      <div className="grid2">
        <label>Install target<select value={p.Preset} onChange={e=>edit(d=>preset(d,+e.target.value))}>{types.map((t,i)=><option key={t} value={i}>{t}</option>)}</select></label>
        {p.Preset!==2&&<Input label="Runtime folder" value={p.Mod} placeholder="e.g. StainedGlassKit" onChange={v=>edit(d=>d.Mod=v)}/>}
      </div>
      {p.Preset!==2&&<label className="flex gap-2 items-center"><input type="checkbox" checked={p.UsePakLoader} onChange={e=>edit(d=>d.UsePakLoader=e.target.checked)}/>Keep PAKs in the mod folder with Settings Menu (PakLoader)</label>}
    </section>

    {/* Requirements Summary Card with Direct Mod-Search Jump */}
    <section>
      <div className="line">
        <div className="flex items-center gap-2">
          <ShieldCheck size={15} className="text-amber-300 shrink-0"/>
          <h3>Requirements · {p.Requirements.length}</h3>
        </div>
        <button type="button" className="accent" onClick={openRequirements}>
          <Search size={13}/>Search &amp; add requirements
        </button>
      </div>
      {p.Requirements.length===0 ? (
        <p>No requirements configured yet. Click <strong>Search &amp; add requirements</strong> to find mods on Nexus, CurseForge, GitHub, or in your installed load order.</p>
      ) : (
        <div className="flex flex-wrap gap-1.5">
          {p.Requirements.map((r,i)=>(
            <span key={i} className="inline-flex items-center gap-1.5 rounded-lg border border-white/10 bg-black/25 px-2.5 py-1 text-zinc-200">
              <span>{r.Name||"Untitled"}</span>
              <button
                type="button"
                className="!p-0.5 !border-0 !bg-transparent text-zinc-400 hover:text-rose-300"
                title="Remove requirement"
                onClick={()=>edit(d=>d.Requirements.splice(i,1))}
              >
                <X size={11}/>
              </button>
            </span>
          ))}
        </div>
      )}
    </section>

    <details><summary>Website, artwork &amp; documents · {p.Documents.length} docs</summary>
      <Input label="Project website" value={p.Website} placeholder="https://www.nexusmods.com/runescapedragonwilds/mods/..." onChange={v=>edit(d=>{d.Website=v;d.CurseForgeId=0})}/>
      <Input label="CurseForge project ID" value={String(p.CurseForgeId||"")} onChange={v=>{if(/^\d*$/.test(v))edit(d=>d.CurseForgeId=Number(v))}}/>
      <ImagePath label="Banner" path={p.Banner} run={run} set={v=>edit(d=>d.Banner=v)}/>
      {p.Documents.map((f,i)=><div className="line" key={i}><span className="truncate" title={f}>{leaf(f)}</span><button type="button" title="Remove document" onClick={()=>edit(d=>d.Documents.splice(i,1))}><X size={14}/></button></div>)}
      <div className="flex flex-wrap gap-2">
        <button type="button" onClick={()=>run("Choosing documents",async()=>{const files=await open({multiple:true});if(files)edit(d=>d.Documents=[...new Set([...d.Documents,...files])])})}><Plus size={13}/>Add documents</button>
        <button type="button" disabled={scanningDocs} onClick={()=>void scanLicenseDocs()}><FileSearch size={13}/>{scanningDocs?"Scanning…":"Auto-attach license / credits"}</button>
      </div>
    </details>
    <details><summary>Installation paths &amp; platforms</summary>
      {p.Preset!==0&&<Input label="Relative install path" value={p.Root} onChange={v=>edit(d=>d.Root=v)}/>}
      {p.Preset===2?<>
        <ImagePath label="Launcher picture" path={p.LauncherPicture} set={v=>edit(d=>d.LauncherPicture=v)} run={run}/>
        {p.Launchers.map((l,i)=><section key={i}>
          {(["Name","Destination","Instructions"] as const).map(k=><Input key={k} label={k} value={l[k]} onChange={v=>edit(d=>d.Launchers[i][k]=v)}/>)}
          <button type="button" onClick={()=>edit(d=>d.Launchers.splice(i,1))}>Remove launcher</button>
        </section>)}
        <div className="flex gap-2 flex-wrap"><button type="button" onClick={()=>edit(d=>d.Launchers.push({Name:"",Destination:"",Instructions:""}))}>Add launcher</button>
        <button type="button" onClick={()=>run("Reading launcher profile",async()=>{
          const path=await open({filters:[{name:"Launcher profile",extensions:["xml"]}]});if(!path)return;
          const {routes}=await invoke<{routes:Route[]}>("fomod_builder",{request:{action:"studioRoutes",project:path}});
          edit(d=>d.Launchers=routes);
        })}>Import launcher profile</button>
        <button type="button" onClick={()=>run("Reading store preset",async()=>{
          if(p.Launchers.length&&!await confirm("Replace these launchers with the Steam, GOG and Epic preset?",{okLabel:"Use preset"}))return;
          const {routes}=await invoke<{routes:Route[]}>("fomod_builder",{request:{action:"studioPreset"}});
          edit(d=>d.Launchers=routes);
        })}>Use store preset</button>
        <button type="button" disabled={p.Launchers.length<2} onClick={()=>run("Saving launcher profile",async()=>{
          const output=await save({defaultPath:"Stores.launcher.xml",filters:[{name:"Launcher profile",extensions:["xml"]}]});
          if(output)await invoke("fomod_builder",{request:{action:"studioWriteRoutes",workspace:{Active:0,Downloads:[p]},output}});
        })}>Save launcher profile</button>
        </div>
      </>:<>
        {p.PlatformPictures.map((path,i)=><ImagePath key={i} label={"Platform picture "+(i+1)} path={path} set={v=>edit(d=>d.PlatformPictures[i]=v)} run={run}/>)}
        {Array.from({length:8},(_,i)=>{
          const key=p.Preset===0?"RuneText":"UE4SSText";
          return <Input key={i} label={"Platform instruction "+(i+1)} value={p[key]?.[i]??""} placeholder="Use default" onChange={v=>edit(d=>{(d[key]??=Array(8).fill(""))[i]=v})}/>
        })}
      </>}
    </details>
  </>
}

type PanelProps=Props&{select:(to:string)=>void;index:number};
function Condition({prior,value,set}:{prior:Choice[];value:string;set:(v:string)=>void}){
  if(!prior.length&&!value)return null;
  return <label>Show only after<select value={value||""} onChange={e=>set(e.target.value)}>
    <option value="">No condition</option>{value&&!prior.some(c=>c.Id===value)&&<option value={value}>Choose an earlier option</option>}
    {prior.map(c=><option key={c.Id} value={c.Id}>{c.Name}</option>)}
  </select></label>
}
function earlier(p:Project,index:number){
  const groups=new Set(p.Pages.slice(0,index).flatMap(s=>s.Groups.map(g=>g.Id)));
  return p.Choices.filter(c=>groups.has(c.Group));
}
const discard=(label:string)=>confirm("This also removes its choices and their file mappings. Your source files stay on disk.",{title:"Remove "+label+"?",okLabel:"Remove"});

export function PagePanel({p,edit,run,onStatus,index:i,select}:PanelProps){
  const page=p.Pages[i];

  function importIntoGroup(groupId:string,kind:"folder"|"archives"){
    void run("Importing choices into group",async()=>{
      const picked=await open(
        kind==="folder"
          ? {directory:true,multiple:true}
          : {multiple:true,filters:[{name:"Mod archives",extensions:["zip","7z","rar"]}]}
      );
      if(!picked)return;
      const paths=Array.isArray(picked)?picked:[picked];
      if(!paths.length)return;
      const {mods}=await invoke<{mods:Detected[]}>("fomod_builder",{request:{action:"studioAdd",sources:paths,strip:true}});
      if(!mods?.length)throw Error("No mod files were detected in the selected path(s).");
      edit(d=>addChoicesToGroup(d,groupId,mods));
      onStatus?.(`Added ${mods.length} choice${mods.length===1?"":"s"} to group.`);
    });
  }

  return <>
    <section>
      <div className="line">
        <h3>Installer page {i+1}</h3>
        <Order
          label="page"
          count={p.Pages.length}
          i={i}
          extra={
            <button
              type="button"
              title="Duplicate this page and its choices"
              onClick={()=>{
                let nextIdx=i+1;
                edit(d=>{nextIdx=duplicatePage(d,i)});
                select("page"+nextIdx);
                onStatus?.("Duplicated installer page.");
              }}
            >
              <Copy size={13}/>
            </button>
          }
          shift={j=>{edit(d=>move(d.Pages,i,j));select("page"+j)}}
          remove={async()=>{if(await discard("page")){edit(d=>{
            const groups=d.Pages.splice(i,1)[0].Groups;
            removeChoices(d,d.Choices.filter(c=>groups.some(g=>g.Id===c.Group)).map(c=>c.Id))
          });select("setup")}}}
        />
      </div>
      <Input label="Page name" value={page.Name} onChange={v=>edit(d=>d.Pages[i].Name=v)}/>
      <Condition prior={earlier(p,i)} value={page.Requires} set={v=>edit(d=>d.Pages[i].Requires=v)}/>
      <ImagePath label="Page picture" path={page.Picture} set={v=>edit(d=>d.Pages[i].Picture=v)} run={run}/>
    </section>
    {page.Groups.map((g,j)=>{
      const options=p.Choices.filter(c=>c.Group===g.Id);
      return <section key={g.Id}>
        <div className="line"><h3>Group {j+1} · {options.length} choice{options.length===1?"":"s"}</h3><Order label="group" i={j} count={page.Groups.length} shift={k=>edit(d=>move(d.Pages[i].Groups,j,k))}
          remove={async()=>{if(await discard("group"))edit(d=>{d.Pages[i].Groups.splice(j,1);removeChoices(d,options.map(c=>c.Id))})}}/></div>
        <div className="grid2">
          <Input label="Group name" value={g.Name} onChange={v=>edit(d=>d.Pages[i].Groups[j].Name=v)}/>
          <label>Players can select<select value={g.Mode} onChange={e=>edit(d=>d.Pages[i].Groups[j].Mode=e.target.value)}>
            {Object.entries(modes).map(([k,v])=><option key={k} value={k}>{v}</option>)}
          </select></label>
        </div>

        <div className="space-y-1.5">
          {options.map((c,k)=>{
            const picSrc=localImgSrc(c.Picture);
            const reqName=c.Requires?p.Choices.find(x=>x.Id===c.Requires)?.Name:null;
            return <div key={c.Id} className="flex items-center gap-2 rounded-lg border border-white/10 bg-black/20 p-2 hover:border-white/20 transition-colors">
              <button
                type="button"
                className="flex-1 min-w-0 !justify-start !bg-transparent !border-transparent !p-1 text-left"
                onClick={()=>select(c.Id)}
              >
                {picSrc&&(
                  <img src={picSrc} alt="" className="w-10 h-7 rounded object-cover border border-white/10 shrink-0"/>
                )}
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-1.5 flex-wrap">
                    <span className="font-medium text-zinc-100 truncate">{c.Name||"Untitled option"}</span>
                    <span className={"px-1.5 py-0.5 rounded border text-[10px] "+kindBadgeClass(c.Kind)}>
                      {c.Kind.replace(/([a-z])([A-Z])/g,"$1 $2")}
                    </span>
                    <span className={"text-[10px] "+(c.Maps.length?"text-zinc-400":"text-amber-300")}>
                      {c.Maps.length} source{c.Maps.length===1?"":"s"}
                    </span>
                    {c.TargetPreset>=0&&(
                      <span className="px-1.5 py-0.5 rounded border border-white/10 bg-white/[0.04] text-[10px] text-zinc-300">
                        {types[c.TargetPreset]}
                      </span>
                    )}
                    {reqName&&(
                      <span className="px-1.5 py-0.5 rounded border border-purple-400/30 bg-purple-500/10 text-[10px] text-purple-200">
                        If: {reqName}
                      </span>
                    )}
                  </div>
                  {c.Description&&(
                    <div className="text-[11px] text-zinc-400 truncate mt-0.5">{c.Description}</div>
                  )}
                </div>
              </button>
              <Order
                label="choice"
                count={options.length}
                i={k}
                extra={
                  <button
                    type="button"
                    title="Duplicate choice"
                    onClick={()=>{
                      let created:Choice|null=null;
                      edit(d=>{created=duplicateChoice(d,c.Id)});
                      if(created)onStatus?.(`Duplicated “${c.Name}”.`);
                    }}
                  >
                    <Copy size={12}/>
                  </button>
                }
                shift={to=>edit(d=>move(d.Choices,p.Choices.indexOf(c),p.Choices.indexOf(options[to])))}
                remove={async()=>{if(!c.Maps.length||await confirm("Remove this choice and its file mappings?",{title:"Remove choice?",okLabel:"Remove"}))edit(d=>removeChoices(d,[c.Id]))}}
              />
            </div>;
          })}
        </div>

        <div className="flex flex-wrap gap-2 pt-1">
          <button type="button" className="accent" onClick={()=>{const c=choice(g.Id,"Choice "+(options.length+1));edit(d=>d.Choices.push(c));select(c.Id)}}><Plus size={14}/>Add blank choice</button>
          <button type="button" onClick={()=>importIntoGroup(g.Id,"folder")}><FolderOpen size={13}/>Import folders as choices</button>
          <button type="button" onClick={()=>importIntoGroup(g.Id,"archives")}><Archive size={13}/>Import archives as choices</button>
        </div>
      </section>
    })}
    <button type="button" onClick={()=>edit(d=>d.Pages[i].Groups.push(group()))}><Plus size={14}/>Add group</button>
  </>
}

export function FilesPanel({p,edit,run,onStatus,index:i,select}:PanelProps){
  const c=p.Choices[i];
  const page=p.Pages.findIndex(s=>s.Groups.some(g=>g.Id===c.Group));
  const patch=(fn:(row:Choice)=>void)=>edit(d=>fn(d.Choices[i]));
  const [archive,setArchive]=useState<{path:string;folders:string[]}>();
  const add=(files:string[],inside:string|null=null)=>patch(row=>{
    for(const Source of files)if(!row.Maps.some(m=>m.Source===Source&&m.Inside===inside))
      row.Maps.push({Source,Inside:inside,Destination:"",Single:false,Excludes:[],Priority:0});
  });
  function browse(kind:"files"|"folder"|"archive"){
    void run("Reading source",async()=>{
      if(kind==="files"){const paths=await open({multiple:true});if(paths)add(paths);return}
      if(kind==="folder"){const folder=await open({directory:true});if(folder)add([folder]);return}
      const path=await open({filters:[{name:"Archives",extensions:["zip","7z","rar"]}]});if(!path)return;
      const {folders}=await invoke<{folders:string[]}>("fomod_builder",{request:{action:"studioArchive",project:path}});
      setArchive({path,folders});
    })
  }
  function addExcludePreset(mapIdx:number,patterns:string[]){
    patch(r=>{
      const current=r.Maps[mapIdx].Excludes.filter(Boolean);
      const next=Array.from(new Set([...current,...patterns]));
      r.Maps[mapIdx].Excludes=next;
    });
    onStatus?.("Added exclude patterns.");
  }

  return <>
    {i>0&&<section>
      <div className="line">
        <button type="button" onClick={()=>select("page"+page)}>← {p.Pages[page]?.Name}</button>
        <div className="flex items-center gap-2">
          <button
            type="button"
            title="Duplicate this choice"
            onClick={()=>{
              let created:Choice|null=null;
              edit(d=>{created=duplicateChoice(d,c.Id)});
              if(created){
                select((created as Choice).Id);
                onStatus?.("Duplicated choice.");
              }
            }}
          >
            <Copy size={13}/>Duplicate
          </button>
          <span className={"px-2 py-0.5 rounded border text-[11px] "+kindBadgeClass(c.Kind)}>
            {c.Kind.replace(/([a-z])([A-Z])/g,"$1 $2")}
          </span>
        </div>
      </div>
      <div className="grid2">
        <Input label="Choice name" value={c.Name} onChange={v=>patch(r=>r.Name=v)}/>
        <label>Default state<select value={c.Kind} onChange={e=>patch(r=>r.Kind=e.target.value)}>
          {["Optional","Recommended","Required","NotUsable","CouldBeUsable"].map(k=><option key={k} value={k}>{k.replace(/([a-z])([A-Z])/g,"$1 $2")}</option>)}
        </select></label>
        <label>Install target<select value={c.TargetPreset} onChange={e=>patch(r=>r.TargetPreset=+e.target.value)}>
          <option value={-1}>Same as installer</option>{types.map((t,j)=><option value={j} key={t}>{t}</option>)}
        </select></label>
        <Input label="Runtime folder" value={c.Folder} placeholder={p.Mod||"Uses installer runtime folder"} onChange={v=>patch(r=>r.Folder=v)}/>
      </div>
      <Input multi label="Description" value={c.Description} placeholder="Shown to players when hovering or selecting this choice." onChange={v=>patch(r=>r.Description=v)}/>
      <Condition prior={earlier(p,page)} value={c.Requires} set={v=>patch(r=>r.Requires=v)}/>
      <details><summary>Artwork, notes &amp; compatibility</summary>
        <ImagePath label="Choice picture" path={c.Picture} set={v=>patch(r=>r.Picture=v)} run={run}/>
        <Input label="Author note" value={c.Note} placeholder="Optional note displayed below the description" onChange={v=>patch(r=>r.Note=v)}/>
        <label>Move to group<select value={c.Group} onChange={e=>patch(r=>r.Group=e.target.value)}>
          {p.Pages.flatMap(s=>s.Groups.map(g=><option value={g.Id} key={g.Id}>{s.Name} / {g.Name}</option>))}
        </select></label>
        {c.Checks.map((check,j)=><div key={j} className="line">
          <input aria-label="Plugin filename" placeholder="Plugin filename" value={check.File} onChange={e=>patch(r=>r.Checks[j].File=e.target.value)}/>
          <select aria-label="Plugin state" value={check.State} onChange={e=>patch(r=>r.Checks[j].State=e.target.value)}>
            {["Active","Inactive","Missing"].map(t=><option key={t}>{t}</option>)}
          </select>
          <button type="button" title="Remove condition" onClick={()=>patch(r=>r.Checks.splice(j,1))}><X size={14}/></button>
        </div>)}
        <button type="button" onClick={()=>patch(r=>r.Checks.push({File:"",State:"Active"}))}>Add plugin check</button>
      </details>
    </section>}
    <section>
      <h3>{i?"Choice files":"Always installed"}</h3>
      <p>{i?"These files are included when the player selects this choice.":"Shared files are installed with every choice."}</p>
      <div className="flex flex-wrap gap-2">
        <button type="button" className="accent" onClick={()=>browse("folder")}><FolderOpen size={13}/>Add folder</button>
        <button type="button" onClick={()=>browse("files")}><Plus size={13}/>Add files</button>
        <button type="button" onClick={()=>browse("archive")}><Archive size={13}/>Add archive folder</button>
      </div>
      {archive&&<div className="line"><select aria-label="Archive folder" value="?" onChange={e=>{add([archive.path],e.target.value);setArchive(undefined)}}>
        <option disabled value="?">Choose a folder in {leaf(archive.path)}</option><option value="">Entire archive</option>
        {archive.folders.map(f=><option key={f}>{f}</option>)}</select>
        <button type="button" title="Cancel selection" onClick={()=>setArchive(undefined)}><X size={14}/></button></div>}
    </section>
    {c.Maps.map((m,j)=>{
      const destPreview=computeMappingDestination(p,c,m);
      return <section key={j}>
        <div className="line">
          <strong className="break-all">{leaf(m.Source)} {m.Inside&&" / "+m.Inside}</strong>
          <Order label="mapping" i={j} count={c.Maps.length} shift={k=>patch(r=>move(r.Maps,j,k))} remove={()=>patch(r=>r.Maps.splice(j,1))}/>
        </div>
        <div className="rounded-lg border border-white/[0.08] bg-black/30 px-2.5 py-1.5 font-mono text-[11px] text-amber-200/90 break-all">
          → {destPreview}
        </div>
        <Input label="Relative destination" placeholder="Base folder (leave blank for root)" value={m.Destination} onChange={v=>patch(r=>r.Maps[j].Destination=v)}/>
        <details><summary>Source, priority &amp; exclusions · {m.Excludes.filter(Boolean).length}</summary>
          <Input label="Source path" value={m.Source} onChange={v=>patch(r=>r.Maps[j].Source=v)}/>
          {m.Inside!=null&&<Input label="Inside archive" value={m.Inside} onChange={v=>patch(r=>r.Maps[j].Inside=v)}/>}
          <div className="space-y-1.5">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-[11px] text-zinc-400 inline-flex items-center gap-1"><Sparkles size={11} className="text-amber-300"/>Quick exclude presets:</span>
              {EXCLUDE_PRESETS.map(ep=>(
                <button key={ep.label} type="button" onClick={()=>addExcludePreset(j,ep.patterns)}>
                  + {ep.label}
                </button>
              ))}
            </div>
            <Input label="Excluded paths, one per line" multi value={m.Excludes.join("\n")} onChange={v=>patch(r=>r.Maps[j].Excludes=v.split("\n"))}/>
          </div>
          <label>Priority<input type="number" value={m.Priority} onChange={e=>patch(r=>r.Maps[j].Priority=+e.target.value)}/></label>
          {p.Choices.length>1&&<label>Move files to<select value={c.Id} onChange={e=>edit(d=>{
            const dest=d.Choices.find(row=>row.Id===e.target.value);
            if(dest)dest.Maps.push(...d.Choices[i].Maps.splice(j,1))
          })}>{p.Choices.map(row=><option key={row.Id} value={row.Id}>{row.Name}</option>)}</select></label>}
        </details>
      </section>;
    })}
  </>
}
