import {useEffect,useRef,useState} from "react";
import {invoke} from "@tauri-apps/api/core";
import {Archive,Copy,FileCode,Pause,Play,RefreshCw,Save,Unlink,Terminal} from "lucide-react";
import {hostedWorld,type ModLogSourceRecord,type ProfileRecord} from "../types";
import {api} from "../lib/tauri";
import {useLogColors} from "./LogColors";
import {ExportLines} from "./ReportLogs";
import {kinds,signals,type SignalFilter} from "../lib/logSignals";
import {GameConsole} from "./GameConsole";

type Loader="ue4ss"|"runeschema";
type Config=Loader|"helpy";
export type Stream=Loader|"game"|"eos"|`mod:${string}`;
type Opened={token:string;helpy:boolean};
type Frame={path:string;text:string;truncated:boolean;version:string};
type Overrides=Record<Loader,string|null>;
type ProfileSettings={paths:Record<Loader,string>;defaults:Overrides;local:Overrides;saved:Overrides;version:string;scope:string};
type FileData={text:string;version:string;path:string;profile?:ProfileSettings};
const button="inline-flex items-center gap-1.5 rounded-lg px-3 py-2 border border-white/10 text-zinc-300 hover:bg-white/5 disabled:opacity-50 disabled:cursor-default";
const subtab="inline-flex items-center gap-1.5 px-3 py-2 rounded-md text-zinc-400 aria-pressed:bg-white/[.08] aria-pressed:text-amber-200 hover:text-white";
export type Drafts=Map<string,{data:FileData;text:string}>;
type Props={
  openIntegration:()=>void;
  drafts:Drafts;installation?:string;
  kind:Stream; server:string|null; profile:ProfileRecord|null; direct:boolean;
  source?:ModLogSourceRecord;
  unlink:(id:string)=>void; saved:(path:string)=>Promise<void>; notify:(message:string)=>void;
};

function SettingsFile({drafts,installation,kind,server,profile,direct,notify}:Pick<Props,"drafts"|"installation"|"server"|"profile"|"direct"|"notify">&{kind:Config}){
  const [data,setData]=useState<FileData>();
  const [text,edit]=useState("");
  const [error,fail]=useState("");
  const [busy,setBusy]=useState(false);
  const [reload,refresh]=useState(0);
  const managed=kind!=="helpy" && profile && (!direct||server) && hostedWorld(profile)===server ? profile.id : null;
  const dirty=data&&text!==data.text;
  const key=JSON.stringify([kind,server,managed,installation]);
  function change(value:string){
    edit(value);
    if(data&&value!==data.text)drafts.set(key,{data,text:value});
    else drafts.delete(key);
  }

  function asFile(view:ProfileSettings):FileData {
    const key=kind as Loader;
    return {profile:view,path:view.paths[key],
      version:view.version,text:view.saved[key]??view.local[key]??view.defaults[key]??""};
  }
  useEffect(()=>{
    let live=true;
    const draft=drafts.get(key);
    if(draft){setData(draft.data);edit(draft.text);return}
    fail("");setData(undefined);
    const request=managed?invoke<ProfileSettings>("profile_loader_settings",{profileId:managed}).then(asFile):
      invoke<FileData>("runtime_config",{kind,server});
    request.then(d=>{if(live){setData(d);edit(d.text)}}).catch(e=>{if(live)fail(String(e))});
    return ()=>{live=false};
  },[kind,server,managed,reload]);
  async function save(){
    if(!data||!dirty||busy)return;
    setBusy(true);fail("");
    try{
      const next=data.profile?asFile(await invoke<ProfileSettings>("profile_loader_settings",{
        profileId:managed,expected:data.version,values:{...data.profile.saved,[kind]:text}
      })):await invoke<FileData>("runtime_config",{kind,server,expected:data.version,value:text});
      drafts.delete(key);setData(next);edit(next.text);notify(managed?"Profile settings saved for the next deployment.":"Settings saved.");
    }catch(e){fail(String(e))}finally{setBusy(false)}
  }
  return <div className="space-y-3 p-4">
    <div className="flex flex-wrap gap-2 items-center">
      <div className="mr-auto min-w-0 flex-1 basis-52">
        <div className="text-zinc-100 font-medium truncate" title={data?.path}>{data?.path.split(/[\\/]/).at(-1)??"Settings"}</div>
        <p className="mt-1 text-zinc-400">{managed?profile?.name+" · Applies on next deployment.":kind==="helpy"?"Helpy settings · Close the game and Helpy before saving.":"Installed file · Stop the game or server before saving."}</p>
      </div>
      <button className={button} disabled={busy} onClick={()=>{drafts.delete(key);refresh(i=>i+1)}}><RefreshCw size={13}/>{dirty?"Discard & reload":"Reload"}</button>
      <button className={button+" text-amber-200"} disabled={!dirty||busy} onClick={save}><Save size={14}/>{busy?"Saving…":"Save changes"}</button>
    </div>
    {error&&<p role="alert" className="text-rose-200 break-words">{error}</p>}
    {data&&<textarea aria-label="Configuration file" value={text} readOnly={busy} spellCheck={false} wrap="off" onChange={e=>change(e.target.value)}
      className="block w-full min-h-56 h-[48vh] p-4 rounded-lg bg-black/40 border border-white/10 focus:border-amber-200/50 outline-none font-mono leading-5 text-zinc-200"/>}
  </div>
}

export function LiveLog({openIntegration,drafts,installation,kind,server,profile,direct,source,unlink,saved,notify}:Props){
  const [opened,connect]=useState<Opened>();
  const [frame,show]=useState<Frame>();
  const [paused,pause]=useState(false);
  const [follow,track]=useState(true);
  const [filter,search]=useState("");
  const [signal,chooseSignal]=useState<SignalFilter>("all");
  const [error,fail]=useState("");
  const [page,select]=useState<"log"|Config>("log");
  const [reload,refresh]=useState(0);
  const [saving,setSaving]=useState(false);
  const previous=useRef<string|null>(null);
  const output=useRef<HTMLPreElement>(null);
  useEffect(()=>{
    let live=true;
    previous.current=null;connect(undefined);show(undefined);fail("");
    invoke<Opened>("open_runtime_log",{kind,server}).then(d=>{if(live)connect(d)}).catch(e=>{if(live)fail(String(e))});
    return ()=>{live=false};
  },[kind,server,reload]);
  useEffect(()=>{
    if(!opened||paused||page!=="log")return;
    let stopped=false,timer=0;
    async function poll(){
      if(!document.hidden){
        try{
          const next=await invoke<Frame|null>("read_runtime_log",{token:opened!.token,previous:previous.current});
          if(stopped)return;
          fail("");
          if(next){previous.current=next.version;show(next)}
        }catch(e){if(!stopped)fail(String(e))}
      }
      if(!stopped)timer=window.setTimeout(poll,1000);
    }
    void poll();
    return ()=>{stopped=true;clearTimeout(timer)};
  },[opened,paused,page]);
  const {controls,panel,shown,painted,selected,clear}=useLogColors(frame?.text??"",filter,notify,signal);
  useEffect(()=>{
    const el=output.current;
    if(el&&follow)el.scrollTop=el.scrollHeight;
  },[frame,follow,filter,page,selected,signal]);
  async function snapshot(){
    if(!frame?.path||saving)return;
    setSaving(true);
    try{
      const path=await api.archiveCrashToProfile(frame.path,profile?.id??null);
      await saved(path);
    }catch(e){notify(String(e))}finally{setSaving(false)}
  }
  const ready=!!frame?.path;
  const consoleAvailable=kind==="ue4ss"&&!server;
  return <section aria-label="Runtime monitor" className="rounded-xl border border-white/10 bg-zinc-950/70 text-xs overflow-hidden">
    <header className="px-3 py-2 border-b border-white/[.07] flex flex-wrap items-center gap-2">
      <button aria-pressed={page==="log"} className={subtab} onClick={()=>select("log")}><Terminal size={14}/>{consoleAvailable?"Live console":"Live log"}</button>
      {(kind==="ue4ss"||kind==="runeschema")&&<button className={subtab} aria-pressed={page===kind} onClick={()=>select(kind)}><FileCode size={13}/>{kind==="ue4ss"?"UE4SS":"RuneSchema"} settings</button>}
      {kind==="runeschema"&&opened?.helpy&&<button className={subtab} aria-pressed={page==="helpy"} onClick={()=>select("helpy")}><FileCode size={13}/>Helpy settings</button>}
      {source&&<button title="Remove this tab without deleting the file" className={button+" ml-auto"} disabled={saving} onClick={()=>unlink(source.id)}><Unlink size={13}/>{source.id.startsWith("auto-")?"Hide tab":"Unlink"}</button>}
    </header>
    {page==="log"?<div className="space-y-3 p-4">
      <div className="flex items-center gap-2">
        <span className={"rounded-full size-2 shrink-0 "+(error?"bg-rose-300":paused||!ready?"bg-zinc-500":"bg-emerald-300")}/>
        <strong className="font-medium text-zinc-200">{error?"Unavailable":paused?"Paused":ready?"Following":"Waiting"}</strong>
        <span className="min-w-0 truncate text-zinc-400" title={frame?.path||source?.path}>{frame?.path||source?.path}</span>
        <button aria-label="Reconnect log" title="Reconnect log" className="ml-auto p-1" onClick={()=>{pause(false);refresh(n=>n+1)}}><RefreshCw size={14}/></button>
      </div>
      <div className="flex flex-wrap gap-2 items-center">
        <input className="flex-1 basis-36 min-w-0 bg-black/25 rounded-lg border border-white/10 px-3 py-2" type="search" aria-label="Filter log lines" placeholder="Filter log lines" value={filter} onChange={e=>search(e.target.value)}/>
        <select className="rounded-lg bg-zinc-900 border border-white/10 px-2 py-2" aria-label="Filter live issues" value={signal} onChange={e=>chooseSignal(e.target.value as SignalFilter)}>
          <option value="all">All lines</option><option value="issues">Highlights</option>
          {kinds.map(k=><option value={k} key={k}>{signals[k].name}</option>)}
        </select>
        {controls}
        <button className={button} onClick={()=>pause(!paused)}>{paused?<><Play size={13}/>Resume</>:<><Pause size={13}/>Pause</>}</button>
        <button className={button} disabled={!shown} onClick={()=>navigator.clipboard.writeText(shown||"").then(()=>notify("Visible log text copied.")).catch(e=>notify(String(e)))}><Copy size={13}/>Copy</button>
        <ExportLines label={kind==="eos"?"Eos.log":frame?.path||"Runtime.log"} text={shown} notify={notify}/>
        <button title="Save a copy of the whole file as it is now" className={button+" text-amber-200"} disabled={!ready||saving||!!error} onClick={snapshot}><Archive size={13}/>{saving?"Saving…":"Save snapshot"}</button>
      </div>
      {error&&<div role="alert" className="text-rose-200 break-words">{error}</div>}
      {kind==="game"&&<p className="text-zinc-400">{ready?"Game log · Check the timestamps to confirm the session.":server?"Waiting for RSDragonwilds.log in this server’s Saved/Logs folder.":"Waiting for RSDragonwilds.log in AppData. For Game Pass, check Settings → Launch & HUD and start through Sync."}</p>}
      {kind==="eos"&&<p className="text-zinc-400">{/RSDragonwilds(Server)?\.log$/i.test(frame?.path??"")?"Showing EOS entries from the game log. Export lines shares the visible entries. Save snapshot keeps the full game log locally.":"Epic Online Services · Follows Eos.log or EOS entries in the game log for this installation."}</p>}
      {panel}
      <pre ref={output} aria-label="Live log output" tabIndex={0} onScroll={e=>{const t=e.currentTarget;track(t.scrollHeight-t.clientHeight-t.scrollTop<12)}}
        className={(consoleAvailable?"h-[32vh]":"h-[44vh]")+" min-h-44 overflow-auto rounded-lg border border-white/[.07] bg-black/40 p-3 text-[12px] font-mono text-zinc-300 leading-5 whitespace-pre-wrap break-all"}>{shown?painted:(error?"":!ready?"Waiting for a log file. New entries will appear here automatically.":filter.trim()||selected.length||signal!=="all"?"No matching lines.":"Waiting for the first entry.")}</pre>
      <div className="flex justify-between text-zinc-400 gap-3"><span>{frame?.truncated?"Latest 128 KB · ":""}{source&&(source.id.startsWith("auto-")?"Auto-detected · ":"Linked log · ")}Refreshes every second</span>
        <label className="flex gap-2"><input type="checkbox" checked={follow} onChange={e=>track(e.target.checked)} className="accent-amber-200"/>Follow latest</label>
      </div>
      {consoleAvailable&&<GameConsole installation={installation} settings={openIntegration} follow={()=>{track(true);pause(false);search("");clear()}}/>}
    </div>:<SettingsFile drafts={drafts} installation={installation} key={page} kind={page} server={server} profile={profile} direct={direct} notify={notify}/>}
  </section>
}
