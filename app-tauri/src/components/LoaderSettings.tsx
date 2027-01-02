import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { SaveButton } from "./SaveButton";
import { FileCode2, RotateCcw, Search, Settings2, X } from "lucide-react";

type Kind="ue4ss"|"runeschema";
type Overrides=Record<Kind,string|null>;
type View={local:Overrides;defaults:Overrides;saved:Overrides;scope:string;version:string};
const files={ue4ss:"UE4SS-settings.ini",runeschema:"RuneSchema/settings/settings.ini"};
const names={ue4ss:"UE4SS",runeschema:"RuneSchema"};
const button="inline-flex items-center justify-center gap-1.5 text-xs rounded-lg border border-white/10 hover:bg-white/5 disabled:opacity-40 px-3 py-1.5 text-zinc-200";
type Field={index:number;section:string;name:string;value:string;prefix:string;suffix:string;help:string};
function parse(lines:string[]){
  const result:Field[]=[];
  let section="", help:string[]=[];
  lines.forEach((line,index)=>{
    const text=line.trim();
    if(text.startsWith("[")){section=text.slice(1,-1);help=[];return}
    if(/^[;#]/.test(text)){help.push(text.substring(1).trim());return}
    const parts=line.match(/^(\s*([^=;#]+?)\s*=\s*)(.*?)(\s+[;#].*|\s*)$/);
    if(parts)result.push({index,section,name:parts[2],prefix:parts[1],value:parts[3],suffix:parts[4],help:help.join(" ")});
    help=[];
  });
  return result;
}

export function LoaderSettings({profileId,name,server=false}:{profileId:string;name:string;server?:boolean}){
  const [open,setOpen]=useState(false);
  return <>
    <button type="button" className={button} onClick={()=>setOpen(true)} title="UE4SS and RuneSchema configuration">
      <Settings2 size={14}/>{server?"Loader settings":"Profile settings"}
    </button>
    {open&&<Editor key={profileId} name={name} profileId={profileId} close={()=>setOpen(false)}/>}
  </>
}

function Editor({profileId,name,close}:{profileId:string;name:string;close:()=>void}){
  const modal=useRef<HTMLDialogElement>(null);
  const [data,setData]=useState<View>();
  const [draft,setDraft]=useState<Overrides>({ue4ss:null,runeschema:null});
  const [key,select]=useState<Kind>("ue4ss");
  const [raw,setRaw]=useState(false);
  const [search,setSearch]=useState("");
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState("");
  const [saved,setSaved]=useState(false);
  useEffect(()=>{
    const el=modal.current!;
    el.showModal();
    let live=true;
    invoke<View>("profile_loader_settings",{profileId}).then(data=>{
      if(live){setData(data);setDraft(data.saved)}
    }).catch(e=>{if(live)setError(String(e))});
    return ()=>{live=false;el.close()};
  },[profileId]);
  const text=draft[key]??data?.defaults[key]??"";
  const lines=text.split(/\r?\n/);
  const rows=parse(lines).filter(f=>(f.name+" "+f.section+" "+f.help).toLowerCase().includes(search.trim().toLowerCase()));
  const changed=data&&JSON.stringify(draft)!==JSON.stringify(data.saved);
  function edit(value:string|null){
    setSaved(false);setError("");
    setDraft({...draft,[key]:value});
  }
  function update(f:Field,value:string){
    lines[f.index]=f.prefix+value+f.suffix;
    edit(lines.join(text.includes("\r\n")?"\r\n":"\n"));
  }
  async function save(){
    if(!data||busy)return;
    setError("");setBusy(true);
    try{
      const updated=await invoke<View>("profile_loader_settings",{profileId,expected:data.version,values:draft});
      setData(updated);setDraft(updated.saved);setSaved(true);
    }catch(e){setError(String(e))}finally{setBusy(false)}
  }
  return <dialog ref={modal} data-loader-settings aria-label="Profile settings" onCancel={e=>{e.preventDefault();if(!busy)close()}}
    className="m-auto w-[min(880px,94vw)] max-w-none h-[min(660px,88vh)] max-h-none rounded-xl bg-[#101015] border border-white/10 text-xs text-zinc-300 shadow-2xl backdrop:bg-black/60">
    <div className="flex flex-col h-full">
      <header className="flex justify-between items-center gap-3 py-4 px-5 border-b border-white/[.08]">
        <h3 className="text-sm font-semibold truncate">Profile settings <span className="font-normal text-zinc-400">· {name} {data&&" · "+data.scope}</span></h3>
        <button type="button" disabled={busy} aria-label="Close profile settings" onClick={close}><X size={16}/></button>
      </header>
      <div className="flex flex-1 min-h-0">
        <nav className="w-40 shrink-0 p-2 space-y-1 bg-black/15 border-r border-white/[.07]">
          {(["ue4ss","runeschema"] as const).map(k=><button type="button" key={k} aria-pressed={k===key} onClick={()=>{select(k);setSearch("");setRaw(false)}}
            className={"flex gap-2 items-center w-full text-left p-2.5 rounded-md "+(k===key?"bg-white/[.07] text-amber-100":"hover:bg-white/5 text-zinc-400")}>
            <FileCode2 size={14}/>{names[k]}{draft[k]!=null&&<span title="Profile override" className="ml-auto w-1.5 h-1.5 rounded-full bg-amber-200/70"/>}
          </button>)}
        </nav>
        {data?<fieldset disabled={busy} className="flex flex-col min-w-0 flex-1">
          <div className="px-4 py-3 space-y-2 border-b border-white/[.07]">
            <div className="flex items-center gap-2">
              <span className="flex-1 truncate text-zinc-200">{files[key]} <span className="text-zinc-500">· {draft[key]===null?"Default":"Profile override"}</span></span>
              <button type="button" disabled={draft[key]==null} className={button} onClick={()=>edit(null)}><RotateCcw size={12}/>Use default</button>
              <button type="button" className={button} onClick={()=>setRaw(!raw)}>{raw?"Fields":"Edit INI"}</button>
            </div>
            {data.local[key]!=null&&<div className="flex items-center justify-between gap-2 text-amber-100">
              <span>This file changed outside Sync. Review it, save and deploy to keep the changes.</span>
              <button className={button+" shrink-0"} type="button" onClick={()=>{edit(data.local[key]);setRaw(true)}}>Use local file</button>
            </div>}
            {!raw&&<label className="flex gap-2 items-center rounded-md border border-white/10 px-2.5 py-1.5 bg-black/20">
              <Search size={14} className="text-zinc-500"/><input placeholder="Find a setting or section" aria-label="Find setting" value={search} onKeyDown={e=>{if(e.key==="Enter")e.preventDefault()}} onChange={e=>setSearch(e.target.value)} className="min-w-0 flex-1 bg-transparent outline-none"/>
            </label>}
          </div>
          {raw?<textarea key={key} spellCheck={false} className="w-full flex-1 p-4 bg-zinc-950/60 font-mono text-xs leading-relaxed resize-none" aria-label={files[key]} value={text} onChange={e=>edit(e.target.value)}/>:
            <div key={key+search} className="flex-1 min-h-0 overflow-y-auto px-4 pb-3">
              {rows.map((f,i)=><div key={f.index}>
                {(!i||rows[i-1].section!==f.section)&&<p className="pt-4 pb-2 text-amber-100/90 font-medium">{f.section||"General"}</p>}
                <label className="grid grid-cols-[minmax(0,1fr)_minmax(110px,31%)] items-center gap-3 border-t border-white/[.06] py-2">
                  <span className="break-words">{f.name}{f.help&&<span className="block leading-relaxed text-[11px] mt-0.5 text-zinc-500">{f.help}</span>}</span>
                  {/^(true|false)$/.test(f.value)?<input type="checkbox" className="accent-amber-200 justify-self-end" checked={f.value==="true"} onChange={e=>update(f,String(e.target.checked))}/>:
                    <input aria-label={f.name} className="w-full rounded-md border border-white/10 bg-black/20 p-1.5 text-zinc-200 font-mono" value={f.value} onKeyDown={e=>{if(e.key==="Enter")e.preventDefault()}} onChange={e=>update(f,e.target.value)}/>}
                </label>
              </div>)}
              {!rows.length&&<p className="py-6 text-zinc-400">{text?"No settings match. Try Edit INI to see the entire file.":"No configuration found. Install the loader or use Edit INI to paste its settings."}</p>}
            </div>}
        </fieldset>:<p className="p-5">{error?"":"Reading loader settings…"}</p>}
      </div>
      <footer className="flex items-center gap-3 p-4 border-t border-white/[.08]">
        <p role="status" className={"flex-1 min-w-0 break-words "+(error?"text-rose-200":saved?"text-emerald-200":"text-zinc-400")}>{error||(changed?"Unsaved changes":saved?"Saved. Changes apply on the next deployment or start.":"Changes apply only to this profile and store on the next deployment or start.")}</p>
        <button type="button" className={button} disabled={busy} onClick={close}>{changed?"Cancel":"Done"}</button>
        <SaveButton saving={busy} disabled={!changed} onClick={save}>Save settings</SaveButton>
      </footer>
    </div>
  </dialog>
}
