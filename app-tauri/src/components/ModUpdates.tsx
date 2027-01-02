import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { ArrowUpCircle, Download, ExternalLink, History, RefreshCw, X } from "lucide-react";
import { openLink } from "../lib/providerLinks";
import { formatBytes } from "../lib/tauri";
import { buildUpdateIgnoreKey, useIgnoredUpdates } from "../lib/ignoredUpdates";
import {sourceFor,sourceEvent,type DiskSource} from "../lib/modOrigins";
import { safeStorageJson, safeStorageSet } from "../lib/storage";
import { useGitHubUpdates } from "./GitHubUpdates";
import type { ArchiveInspection, ModRecord, ModSource, ProfileModEntry } from "../types";
import { findUpdate, formatModTimestamp, formatUpdateTimeDelta, type ModUpdate, type ProjectFiles } from "../lib/modUpdates";

type HistoryEntry = {name:string;project:number;file:number;before:string;after:string;at:string};
type Markers=Record<string,ArchiveInspection["identity"]>;
type Info = {github?:Markers;sources:Record<string,ModSource>;history:HistoryEntry[]};
const cache=new Map<number,{until:number; catalog:ProjectFiles}>();
const pending=new Map<number,Promise<ProjectFiles>>();
function lookup(project:number,force:boolean) {
  const cached=cache.get(project);
  if(!force && cached && cached.until>Date.now())return Promise.resolve(cached.catalog);
  const running=pending.get(project);
  if(running)return running;
  const request=invoke<ProjectFiles>("mod_update_files",{project}).then(catalog=>{
    if (!catalog.files.length) throw Error("No files returned");
    cache.set(project,{catalog,until:Date.now()+30*60_000});
    return catalog;
  }).finally(()=>pending.delete(project));
  pending.set(project,request);
  return request;
}

export function useModUpdates(id:string|undefined, entries:ProfileModEntry[], visible:boolean, cfKey:boolean) {
  const [results,setResults]=useState<ModUpdate[]>([]);
  const [history,setHistory]=useState<HistoryEntry[]>([]);
  const [loadedId,setLoadedId]=useState<string>();
  const [checking,setChecking]=useState(false);
  const [status,setStatus]=useState("");
  const [refresh,setRefresh]=useState(0);
  const [markers,setMarkers]=useState<Markers>({});
  const github=useGitHubUpdates(visible && loadedId===id ? entries.map(e=>({id:e.modId,name:e.modRecord.name,identity:markers[e.modId]})):[],"profiles",refresh);
  useEffect(()=>{const check=()=>setRefresh(n=>n+1);window.addEventListener(sourceEvent,check);return ()=>window.removeEventListener(sourceEvent,check)},[]);
  const last=useRef(0);
  const loadedIdRef=useRef<string|undefined>(undefined);
  const signature=JSON.stringify(entries.map(e=>[e.profileId,e.modId,e.modRecord.installedAt]).sort());
  useEffect(()=>{
    if(!visible || !id || entries.some(e=>e.profileId!==id)){
      setChecking(false);
      return;
    }
    let cancelled=false;
    const check=async()=>{
      const force=refresh!==last.current;
      last.current=refresh;
      setChecking(true);setStatus("");
      try{
        const info=await invoke<Info>("mod_update_info",{profileId:id});
        if(cancelled)return;
        info.github??={};
        for(const e of entries){
          const existing=info.sources[e.modId];
          const origin=sourceFor({managedId:e.modId,identity:info.github[e.modId],version:e.modRecord.version,receipt:existing});
          if(origin.saved?.project){
            info.sources[e.modId]={project:origin.saved.project,file:origin.saved.file??existing?.file??null};
          }
          if(origin.identity?.githubRepo)info.github[e.modId]=origin.identity;
        }
        setMarkers(info.github);setHistory(info.history);
        const groups=new Map<number,ProfileModEntry[]>();
        let missingKey=0;
        for(const row of entries){
          const origin=info.sources[row.modId];
          if(!origin)continue;
          if(origin.project<0 && !cfKey){missingKey++;continue}
          const group=groups.get(origin.project)??[];
          group.push(row);groups.set(origin.project,group);
        }
        const queue=[...groups.entries()];
        let failures=0,checked=0;
        const found:ModUpdate[]=[];
        async function worker(){
          while(!cancelled && queue.length){
            const [project,rows]=queue.shift()!;
            let catalog;
            try {catalog=await lookup(project,force);checked+=rows.length;}
            catch {failures+=rows.length;catalog=cache.get(project)?.catalog;}
            if(!catalog || cancelled)continue;
            const matches=rows.flatMap(row=>{
              const resolved=sourceFor({managedId:row.modId,identity:info.github?.[row.modId],version:row.modRecord.version,receipt:info.sources[row.modId]});
              const update=findUpdate(row.modRecord,{...info.sources[row.modId],fileName:resolved.fileName},catalog);
              return update?[update]:[];
            });
            if(matches.length){
              found.push(...matches);
              if(loadedIdRef.current===id){
                setResults(previous=>[...previous.filter(u=>u.project!==project),...matches]);
              }
            }
          }
        }
        await Promise.all([worker(),worker(),worker()]);
        if(cancelled)return;
        loadedIdRef.current=id;
        setResults(found);
        setLoadedId(id);
        const linked=Object.keys(info.github??{}).length;
        const unknown=entries.filter(e=>!info.sources[e.modId]&&!info.github?.[e.modId]).length;
        setStatus([linked?linked+" linked to GitHub":"",checked?checked+" checked":"",unknown?unknown+" without a project ID":"",
          missingKey?missingKey+" need a CurseForge key":"",failures?failures+" unavailable · showing cached results where possible":""].filter(Boolean).join(" · "));
      }catch{if(!cancelled)setStatus("Could not check mod sources. Try again.");}
      finally{if(!cancelled)setChecking(false);}
    };
    const timer=window.setTimeout(check,100);
    const periodic=window.setInterval(()=>{if(!document.hidden)setRefresh(n=>n+1)},30*60_000);
    return ()=>{cancelled=true;window.clearTimeout(timer);window.clearInterval(periodic);setChecking(false);};
  },[id,signature,visible,refresh,cfKey]);
  const [skipped,setSkipped]=useState<string[]>(()=>
    safeStorageJson<unknown[]>("sync.skipped.files",[],Array.isArray).filter((k):k is string=>typeof k==="string")
  );
  const key=(u:ModUpdate)=>JSON.stringify([id,u.installed.id,u.project,u.file.fileId]);
  const active=new Map(entries.filter(e=>e.profileId===id).map(e=>[e.modId,e.modRecord.installedAt]));
  const available=results.filter(u=>loadedId===id&&active.has(u.installed.id)&&active.get(u.installed.id)===u.installed.installedAt);
  const current=available.filter(u=>!skipped.includes(key(u)));
  const ignored=available.filter(u=>skipped.includes(key(u)));
  function skip(update?:ModUpdate){
    const next=update?[...skipped,key(update)].slice(-500):skipped.filter(k=>!ignored.some(u=>key(u)===k));
    if(safeStorageSet("sync.skipped.files",JSON.stringify(next)))setSkipped(next);
    else setStatus("Could not save the skipped file list.");
  }
  return {github:github.found,current,skip,ignored,history:loadedId===id?history:[],status,checking,check:()=>setRefresh(n=>n+1)};
}
export type UpdateState=ReturnType<typeof useModUpdates>;

export type InstalledUpdateRow = DiskSource & {
  path: string;
  name: string;
  lane: string;
  version: string | null;
  installedAt?: string | null;
  linked?: boolean;
  protected?: boolean;
};

export function useInstalledUpdates(rows: InstalledUpdateRow[], refresh = 0) {
  const [found, setFound] = useState<Map<string, ModUpdate>>(() => new Map());
  const ignored = useIgnoredUpdates();
  const sig = JSON.stringify(
    rows.map((r) => {
      const s = sourceFor(r);
      return [r.path, s.project ?? null, s.file ?? null, s.version ?? r.version ?? ""];
    })
  );
  useEffect(() => {
    let cancelled = false;
    const groups = new Map<
      number,
      { row: InstalledUpdateRow; source: ModSource & { fileName?: string }; ver: string }[]
    >();
    for (const row of rows) {
      if (row.protected) continue;
      const s = sourceFor(row);
      if (!s.project) continue;
      const ver = s.version || row.version || "";
      if (!ver && !s.file) continue;
      const list = groups.get(s.project) ?? [];
      list.push({
        row,
        source: { project: s.project, file: s.file ?? null, fileName: s.fileName },
        ver: ver || "0",
      });
      groups.set(s.project, list);
    }
    if (!groups.size) {
      setFound(new Map());
      return;
    }
    const queue = [...groups.entries()];
    const next = new Map<string, ModUpdate>();
    async function worker() {
      while (!cancelled && queue.length) {
        const [project, list] = queue.shift()!;
        let catalog: ProjectFiles | undefined;
        try {
          catalog = await lookup(project, refresh > 0);
        } catch {
          catalog = cache.get(project)?.catalog;
        }
        if (!catalog || cancelled) continue;
        for (const item of list) {
          const folder = item.row.path.split(/[\\/]/).pop() || item.row.name;
          const synthetic: ModRecord = {
            id: item.row.path,
            name: item.row.name,
            folderName: folder,
            version: item.ver,
            author: item.row.identity?.author || "",
            lane:
              item.row.lane === "UE4SS"
                ? "ue4ss_mod"
                : item.row.lane === "RuneSchema"
                  ? "runeschema_mod"
                  : "vanilla_pak",
            isMaster: false,
            stagingPath: item.row.path,
            archiveName: item.row.receipt?.archive ?? item.source.fileName ?? null,
            nexusModId: project > 0 ? project : null,
            nexusFileId: item.source.file ?? null,
            nexusUrl: null,
            endorseStatus: "unknown",
            launchedWithMod: false,
            fomodChoicesJson: null,
            tags: [],
            installedAt: item.row.installedAt || "",
          };
          const u = findUpdate(synthetic, item.source, catalog);
          if (u) next.set(item.row.path, u);
        }
      }
    }
    void Promise.all([worker(), worker()]).then(() => {
      if (!cancelled) setFound(new Map(next));
    });
    return () => {
      cancelled = true;
    };
  }, [sig, refresh]);
  const visible = new Map<string, ModUpdate>();
  const ignoredKeys: string[] = [];
  for (const [path, u] of found.entries()) {
    const k = buildUpdateIgnoreKey(path, u.project, u.file.fileId);
    if (ignored.isIgnored(k)) {
      ignoredKeys.push(k);
    } else {
      visible.set(path, u);
    }
  }
  return {
    updates: visible,
    all: found,
    ignoredCount: ignoredKeys.length,
    ignoreKeyFor: (path: string, u: ModUpdate) =>
      buildUpdateIgnoreKey(path, u.project, u.file.fileId),
    ignore: (path: string, u: ModUpdate) =>
      ignored.setIgnored(buildUpdateIgnoreKey(path, u.project, u.file.fileId), true),
    restoreAll: () => ignored.clear(ignoredKeys),
  };
}

const button="inline-flex items-center gap-1.5 text-xs leading-normal rounded-lg border border-white/10 px-2.5 py-1.5 hover:bg-white/5 disabled:opacity-50";
const accent=button+" text-amber-200 !border-amber-300/25 bg-amber-300/[0.06]";
export function UpdateBadge({update,show}:{update?:ModUpdate;show:(update:ModUpdate)=>void}){
  if(!update)return null;
  const uploaded = formatModTimestamp(update.file.uploadedAt);
  const installed = formatModTimestamp(update.installed.installedAt);
  const tip = [
    update.file.name,
    update.project > 0 ? "Nexus Mods" : "CurseForge",
    uploaded ? `Updated ${uploaded}` : null,
    installed ? `Installed ${installed}` : null,
  ]
    .filter(Boolean)
    .join(" · ");
  return <button type="button" onClick={()=>show(update)} title={tip}
    aria-label={"Update "+update.installed.name+" to "+update.file.version} className={accent+" !py-0.5 !px-1.5 !text-[11px]"}>
    <ArrowUpCircle size={12}/> Update · {update.file.version}
  </button>;
}

export function UpdateToolbar({state,selected,show,onDownload,onPage,nexusKey,busy}:{
  state:UpdateState;selected?:ModUpdate|"history";show:(value?:ModUpdate|"history")=>void;
  onDownload:(mod:ModUpdate)=>Promise<void>;onPage:(mod:ModUpdate)=>void;nexusKey:boolean;busy:boolean;
}){
  const ref=useRef<HTMLDialogElement>(null);
  const [error,setError]=useState("");
  useEffect(()=>{
    setError("");
    const dialog=ref.current;
    if(!dialog)return;
    if(selected){
      if(!dialog.open)dialog.showModal();
    }else if(dialog.open){
      dialog.close();
    }
  },[selected]);
  const mod=selected==="history"?undefined:selected;
  const provider=mod && mod.project<0?"CurseForge":"Nexus Mods";
  const direct=mod && (mod.project>0 ? nexusKey : !!mod.file.description);
  return <div className="flex flex-wrap items-center gap-2 text-xs text-zinc-400">
    <button className={button} type="button" disabled={busy||state.checking} onClick={state.check}>
      <RefreshCw size={13}/>{state.checking?"Checking mods…":"Check updates"}
    </button>
    {state.current.length>0&&<button type="button" className={accent} onClick={()=>show(state.current[0])}>
      <ArrowUpCircle size={13}/>Review updates · {state.current.length}
    </button>}
    {!!state.ignored.length&&<button type="button" className={button} title="Restore skipped update notices for this profile" onClick={()=>state.skip()}>Show skipped · {state.ignored.length}</button>}
    {!!state.history.length && <button type="button" className={button} onClick={()=>show("history")}><History size={13}/> Update history</button>}
    <span className="text-[11px]" role="status">{state.status}</span>
    <dialog ref={ref} onCancel={e=>{e.preventDefault();if(!busy)show()}} aria-labelledby="update-title"
      className="fixed inset-0 m-auto w-[min(510px,94vw)] rounded-xl bg-[#131418] border border-white/15 p-5 text-zinc-200 backdrop:bg-black/70">
      <div className="flex items-start justify-between gap-3">
        <h2 id="update-title" className="text-base font-semibold break-words">{mod?mod.installed.name:"Update history"}</h2>
        <button type="button" aria-label="Close updates" disabled={busy} onClick={()=>show()}><X size={16}/></button>
      </div>
      {mod?<div className="mt-4 space-y-4">
        {state.current.length>1&&<label className="flex items-center gap-3">
          <span className="shrink-0">Available updates</span>
          <select className="bg-zinc-950 rounded-lg p-2 min-w-0 flex-1" value={mod.installed.id} disabled={busy}
            onChange={e=>show(state.current.find(m=>m.installed.id===e.target.value))}>
            {state.current.map(u=><option key={u.installed.id} value={u.installed.id}>{u.installed.name} · {u.file.version}{u.file.sizeKb > 0 ? ` · ${formatBytes(u.file.sizeKb * 1024)}` : ""}</option>)}
          </select>
        </label>}
        <div className="rounded-lg bg-black/20 p-3 border border-white/10 space-y-2.5">
          <div className="text-zinc-400">{provider} · File {mod.file.fileId}{mod.file.sizeKb > 0 ? ` · ${formatBytes(mod.file.sizeKb * 1024)}` : ""}</div>
          <strong className="block break-all text-sm">{mod.file.name}</strong>
          <div className="grid grid-cols-2 gap-2 rounded-lg border border-white/[.08] bg-black/25 p-2 text-xs">
            <div className="min-w-0 space-y-0.5">
              <div className="text-[10px] uppercase tracking-wider text-zinc-400">Installed</div>
              <div className="font-semibold text-zinc-100 truncate">v{mod.installed.version.replace(/^v/i, "")}</div>
              <div className="text-[11px] text-zinc-400 truncate">
                {formatModTimestamp(mod.installed.installedAt) || "Install date unknown"}
              </div>
            </div>
            <div className="min-w-0 space-y-0.5 border-l border-white/10 pl-2">
              <div className="text-[10px] uppercase tracking-wider text-amber-300/90 flex items-center justify-between gap-1">
                <span>Available Update</span>
                {formatUpdateTimeDelta(mod.installed.installedAt, mod.file.uploadedAt) && (
                  <span className="rounded bg-amber-400/15 px-1.5 py-0.2 text-[9.5px] font-semibold normal-case text-amber-200 shrink-0">
                    {formatUpdateTimeDelta(mod.installed.installedAt, mod.file.uploadedAt)}
                  </span>
                )}
              </div>
              <div className="font-semibold text-amber-200 truncate">v{mod.file.version.replace(/^v/i, "")}</div>
              <div className="text-[11px] text-zinc-300 truncate">
                {formatModTimestamp(mod.file.uploadedAt) || "Upload date unavailable"}
              </div>
            </div>
          </div>
        </div>
        <p className="leading-relaxed text-zinc-400">Review the archive before installing. Updating this staged mod keeps its position and enabled state in every profile using it.</p>
        {error&&<p role="alert" className="text-rose-200">{error}</p>}
        <div className="flex flex-wrap justify-end gap-2">
          <button type="button" className={button+" mr-auto"} disabled={busy} title="Hide this file for this profile. Future files will still appear." onClick={()=>{state.skip(mod);show()}}>Skip this file</button>
          <button type="button" className={direct?button:accent} disabled={busy} onClick={async()=>{
            try{onPage(mod);await openLink(mod.url);show()}catch(e){setError(String(e))}
          }}><ExternalLink size={13}/> Open update page</button>
          {direct&&<button type="button" disabled={busy} className={accent} onClick={async()=>{
            try{setError("");await onDownload(mod);show()}catch(e){setError(String(e))}
          }}><Download size={13}/>{busy?"Downloading…":"Download update"}</button>}
        </div>
      </div>:<div className="mt-3 max-h-[56vh] overflow-y-auto divide-y divide-white/10">
        {state.history.map((item,i)=><div key={i} className="py-3 space-y-1">
          <div className="flex gap-3 items-center justify-between"><strong className="break-words">{item.name}</strong><span className="text-amber-200">{item.before} → {item.after}</span></div>
          <p className="text-zinc-400">{new Date(item.at).toLocaleString()} · {item.file ? (item.project<0?"CurseForge":"Nexus Mods")+" · File "+item.file : "Local archive"}</p>
        </div>)}
      </div>}
    </dialog>
  </div>
}
