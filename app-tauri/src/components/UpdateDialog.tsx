import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Archive, BellOff, BellRing, CheckCircle2, Clock, Download, ExternalLink, Globe, Search, X } from "lucide-react";
import { formatModTimestamp, formatUpdateTimeDelta, type ProjectFiles } from "../lib/modUpdates";
import { useIgnoredUpdates } from "../lib/ignoredUpdates";
import { openLink } from "../lib/providerLinks";
import { formatBytes } from "../lib/tauri";
import { GitHubFiles } from "./GitHubUpdates";
import { UpdateChannelQuickSelect } from "./UpdateChannelSettings";
import type { ArchiveInspection, NexusModFile } from "../types";

export type HostDestination = { worldId:string; name:string; expectedDir:string; path?:string; reason?:string };
export type UpdateChoice = {
  sourceKey?:string;
  identity?:ArchiveInspection["identity"];
  host?:HostDestination;
  id:string;
  name:string;
  page?:string|null;
  project?:number|null;
  installedVersion?:string|null;
  installedAt?:string|null;
  latestVersion?:string|null;
  latestUploadedAt?:string|null;
  ignoreKey?:string;
  ignoreLabel?:string;
  matchVersion?:string;
  onMatchVersion?:()=>Promise<void>;
};
const button="flex items-center justify-center gap-2 rounded-lg px-3 py-2.5 border border-white/10 text-sm hover:bg-white/5 disabled:opacity-50";

export function UpdateDialog({item,close,browse,search,download,onPage,github}:{
  github?:(repo:string,tag:string,assetId:number)=>Promise<void>;
  onPage?:(url:string)=>void;
  item:UpdateChoice; close:()=>void; browse:()=>void; search:()=>void;
  download:(project:number,file:NexusModFile)=>Promise<void>;
}) {
  const ref=useRef<HTMLDialogElement>(null);
  const [files,setFiles]=useState<NexusModFile[]>();
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState("");
  const [page,setPage]=useState(item.page || (item.project && item.project>0 ? "https://www.nexusmods.com/runescapedragonwilds/mods/"+item.project+"?tab=files":""));
  const ignoredStore = useIgnoredUpdates();
  const isIgnored = Boolean(item.ignoreKey && ignoredStore.isIgnored(item.ignoreKey));
  useEffect(()=>{const d=ref.current!; d.showModal();return ()=>d.close()},[]);
  async function online(){
    setBusy(true);setError("");
    try{
      const result=await invoke<ProjectFiles>("mod_update_files",{project:item.project});
      if(result.url && !page)setPage(result.url);
      const available=result.files.filter(f=>!/^archived|^deleted/i.test(f.categoryName));
      setFiles(available);
      if(!available.length)setError("No current files listed. Try the mod page or choose an archive.");
    }catch(e){setError(String(e))}
    finally{setBusy(false)}
  }
  const newestFetched = files
    ?.slice()
    .sort((a, b) => {
      const ta = a.uploadedAt ? Date.parse(a.uploadedAt) : 0;
      const tb = b.uploadedAt ? Date.parse(b.uploadedAt) : 0;
      return tb - ta || b.fileId - a.fileId;
    })[0];
  const installedVerLabel = item.installedVersion || item.identity?.version || "Unknown";
  const installedDateLabel = formatModTimestamp(item.installedAt);
  const latestVerLabel = item.latestVersion || newestFetched?.version || null;
  const latestDateRaw = item.latestUploadedAt || newestFetched?.uploadedAt || null;
  const latestDateLabel = formatModTimestamp(latestDateRaw);
  const timeDelta = formatUpdateTimeDelta(item.installedAt, latestDateRaw);
  const showComparison = Boolean(
    installedDateLabel || latestDateLabel || item.installedVersion || latestVerLabel
  );

  return <dialog ref={ref} onCancel={e=>{e.preventDefault();if(!busy)close()}} aria-labelledby="update-title"
    className="m-auto p-5 w-[500px] max-w-[92vw] max-h-[85vh] rounded-2xl border border-white/10 text-zinc-100 bg-[#15151b] backdrop:bg-black/75">
    <header className="flex items-center gap-2.5">
      <h2 id="update-title" className="font-semibold flex-1 break-words">Update {item.name}</h2>
      <UpdateChannelQuickSelect compact />
      <button disabled={busy} aria-label="Close" onClick={close}><X size={18}/></button>
    </header>
    {item.host && <p className="mt-2 text-xs text-amber-200">Server · {item.host.name}</p>}
    <p className="mt-2 mb-3 text-xs text-zinc-400">Choose an archive or find a release online. Review the match before any files change.</p>
    {showComparison && (
      <div className="mb-3 grid grid-cols-2 gap-2 rounded-xl border border-white/10 bg-black/25 p-2.5 text-xs">
        <div className="space-y-0.5 min-w-0">
          <div className="text-[10px] uppercase tracking-wider text-zinc-400 flex items-center gap-1">
            <Clock size={10.5} className="text-zinc-500" />
            Installed
          </div>
          <div className="font-semibold text-zinc-100 truncate" title={installedVerLabel}>
            v{installedVerLabel.replace(/^v/i, "")}
          </div>
          <div className="text-[11px] text-zinc-400 truncate" title={item.installedAt || undefined}>
            {installedDateLabel || "Install date unknown"}
          </div>
        </div>
        <div className="space-y-0.5 min-w-0 border-l border-white/10 pl-2.5">
          <div className="text-[10px] uppercase tracking-wider text-amber-300/90 flex items-center justify-between gap-1">
            <span>Latest Available</span>
            {timeDelta && (
              <span className="rounded bg-amber-400/15 px-1.5 py-0.2 text-[9.5px] font-semibold normal-case text-amber-200 shrink-0">
                {timeDelta}
              </span>
            )}
          </div>
          <div className="font-semibold text-amber-200 truncate" title={latestVerLabel || undefined}>
            {latestVerLabel ? `v${latestVerLabel.replace(/^v/i, "")}` : "Click Check online files"}
          </div>
          <div className="text-[11px] text-zinc-300 truncate" title={latestDateRaw || undefined}>
            {latestDateLabel || (files ? "No upload timestamp" : "Pending online check")}
          </div>
        </div>
      </div>
    )}
    <fieldset disabled={busy} className="grid gap-2">
      {item.identity?.githubRepo && github && <GitHubFiles marker={item.identity} download={async(tag,id)=>{
        setBusy(true);setError("");
        try{await github(item.identity!.githubRepo!,tag,id);close()}
        catch(e){setError(String(e));setBusy(false)}
      }}/>}
      <button className={button+" text-amber-200"} onClick={browse}><Archive size={15}/>Choose local archive</button>
      {!!item.project && <button className={button} onClick={online}><Download size={15}/>Check online files</button>}
      {!!page && <button className={button} onClick={()=>{close();if(onPage)onPage(page);else void openLink(page)}}><Globe size={15}/>Open mod page</button>}
      <button className={button} onClick={search}><Search size={15}/>Search Mod Browser</button>
      {item.onMatchVersion && (
        <button
          type="button"
          className={button + " border-emerald-400/35 bg-emerald-500/10 text-emerald-200 hover:bg-emerald-500/20"}
          onClick={async () => {
            setBusy(true);
            setError("");
            try {
              await item.onMatchVersion!();
              close();
            } catch (e) {
              setError(String(e));
              setBusy(false);
            }
          }}
        >
          <CheckCircle2 size={15} />
          Override local version number to match online{item.matchVersion ? ` (→ ${item.matchVersion})` : ""}
        </button>
      )}
      {item.ignoreKey && (
        <button
          type="button"
          className={
            button +
            (isIgnored
              ? " border-amber-400/40 bg-amber-500/15 text-amber-200"
              : " text-zinc-300")
          }
          onClick={() => {
            ignoredStore.setIgnored(item.ignoreKey!, !isIgnored);
            if (!isIgnored) close();
          }}
        >
          {isIgnored ? <BellRing size={15} /> : <BellOff size={15} />}
          {isIgnored
            ? `Stop ignoring update${item.ignoreLabel ? ` (${item.ignoreLabel})` : ""}`
            : `Ignore this update${item.ignoreLabel ? ` (${item.ignoreLabel})` : ""}`}
        </button>
      )}
      {files?.map(file=>{
        const isNexus = (item.project ?? 0) > 0;
        const canDirect = isNexus || Boolean(file.description);
        const filePageUrl = !isNexus && page
          ? `${page.replace(/\/$/, "")}/download/${file.fileId}`
          : "";
        return <button key={file.fileId} className={button+" text-left"} onClick={async()=>{
          if (!canDirect && filePageUrl) {
            close();
            if (onPage) onPage(filePageUrl);
            else void openLink(filePageUrl);
            return;
          }
          setBusy(true);setError("");
          try{await download(item.project!,file);close()}
          catch(e){setError(String(e));setBusy(false)}
        }}><span className="flex-1 break-all">{file.name} · {file.version}<small className="block text-zinc-400">{[file.uploadedAt ? formatModTimestamp(file.uploadedAt) : null, file.sizeKb > 0 ? formatBytes(file.sizeKb * 1024) : null, file.fileName, !canDirect ? "Website download only" : null].filter(Boolean).join(" · ")}</small></span>{canDirect ? <Download size={15}/> : <ExternalLink size={15}/>}</button>;
      })}
    </fieldset>
    {busy && <p role="status" className="text-xs mt-3">Contacting mod source…</p>}
    {error && <p role="alert" className="text-xs mt-3 text-amber-200 break-words">{error} You can also choose a local archive.</p>}
  </dialog>
}
