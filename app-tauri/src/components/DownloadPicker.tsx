import { useEffect, useRef, useState } from "react";
import { usePresenceFocus } from "../lib/presence";
import { Download, ExternalLink, FolderTree, ListPlus, X } from "lucide-react";
import type { NexusContentPreview, NexusModCard, NexusModFile } from "../types";
import { api, formatBytes } from "../lib/tauri";
import { openLink } from "../lib/providerLinks";
import { planDownloads, projects } from "../lib/browserDownloads";
import { enqueueSpecificFiles } from "../lib/downloadQueue";
import {
  loadUpdateChannelPolicy,
  resolvePreferredChannel,
} from "../lib/updateChannelPolicy";
import { ProviderBadge } from "./ProviderBadge";
import { RichDescription } from "./RichDescription";
import { UpdateChannelQuickSelect } from "./UpdateChannelSettings";

type Props={
  card:NexusModCard; quick:boolean; enabled:(id:number)=>boolean;
  download:(id:number,file:number,others?:number[])=>Promise<void>;
  onOpenQueue?:()=>void;
  close:()=>void; setup:(provider:"nexus"|"curseforge")=>void;
};
const button="inline-flex items-center gap-1.5 rounded-lg border border-white/10 px-3 py-2 text-xs hover:bg-white/5 disabled:opacity-50";
export function DownloadPicker({card,quick,enabled,download,onOpenQueue,close,setup}:Props){
  const dialog=useRef<HTMLDialogElement>(null);
  const ids=projects(card);
  const ready=ids.filter(enabled);
  const nexusId = ids.find((p) => p > 0) ?? null;
  const cfId = ids.find((p) => p < 0) ?? null;
  const initialChannel = resolvePreferredChannel({
    nexusProjectId: nexusId,
    curseforgeProjectId: cfId,
    nexusConfigured: nexusId !== null && enabled(nexusId),
    curseforgeConfigured: cfId !== null && enabled(cfId),
    policy: loadUpdateChannelPolicy(),
  });
  const [id,setId]=useState(initialChannel.project || ready[0] || ids[0]);
  const [channelBanner, setChannelBanner] = useState<string | null>(
    nexusId !== null && cfId !== null && initialChannel.switched ? initialChannel.reason : null
  );
  const manualSwitchRef = useRef(false);
  usePresenceFocus("files","files",id<0?"curseforge":"nexus",card.name);
  const [files,setFiles]=useState<NexusModFile[]>([]);
  const [pending,setPending]=useState(true);
  const [sending,setSending]=useState(false);
  const [error,setError]=useState("");
  const [picked,setPicked]=useState<number[]>([]);
  const [previews,setPreviews]=useState<Record<number,NexusContentPreview|"loading">>({});
  const url=id<0?(card.curseforgeUrl||card.pageUrl):card.pageUrl;
  const plan=planDownloads(id,files);
  const request=useRef(0);
  const allowQuick=useRef(quick);
  const selected=[...plan.mains,...plan.extras].filter(f=>picked.includes(f.fileId));
  const run=async(project:number, batch:NexusModFile[])=>{
    if(!batch.length||!enabled(project))return;
    setSending(true);
    try{ await download(project,batch[0].fileId,batch.slice(1).map(f=>f.fileId));close() }
    catch(err){setError(String(err));setSending(false)}
  };
  useEffect(()=>{
    const node=dialog.current!;
    node.showModal();
    return ()=>node.close();
  },[]);
  useEffect(()=>{
    const token=++request.current;
    setFiles([]);setPicked([]);setPreviews({});setPending(true);setError("");
    api.getNexusModFiles(id).then(list=>{
      if(token!==request.current)return;
      const result=planDownloads(id,list);
      // In "CurseForge for large mods" mode, automatically switch from Nexus -> CurseForge
      // when the primary file meets or exceeds the user's threshold and CurseForge is ready.
      if (
        !manualSwitchRef.current &&
        id > 0 &&
        cfId !== null &&
        enabled(cfId) &&
        result.primary &&
        result.primary.sizeKb > 0
      ) {
        const ch = resolvePreferredChannel({
          nexusProjectId: id,
          curseforgeProjectId: cfId,
          nexusConfigured: enabled(id),
          curseforgeConfigured: enabled(cfId),
          estimatedSizeBytes: result.primary.sizeKb * 1024,
          policy: loadUpdateChannelPolicy(),
        });
        if (ch.project === cfId) {
          setChannelBanner(ch.reason);
          setId(cfId);
          return;
        }
      }
      setFiles(list);
      if(result.primary&&result.direct(result.primary))setPicked([result.primary.fileId]);
      if(allowQuick.current && ready.length===1 && ready[0]===id && result.quick)void run(id,[result.quick]);
    }).catch(err=>{if(token===request.current)setError(String(err))})
      .finally(()=>{if(token===request.current)setPending(false)});
    return ()=>{++request.current};
  },[id]);
  async function preview(f:NexusModFile){
    const token=request.current;
    setPreviews(p=>({...p,[f.fileId]:"loading"}));
    try{
      const data=await api.previewNexusFileContents(id,f.fileId,f.fileName);
      if(token===request.current)setPreviews(p=>({...p,[f.fileId]:data}));
    }catch(e){if(token===request.current){setError(String(e));setPreviews(p=>{const copy={...p};delete copy[f.fileId];return copy})}}
  }
  function fileRow(f:NexusModFile,main:boolean){
    const tree=previews[f.fileId];
    const canDownload=enabled(id)&&plan.direct(f);
    const link=id<0?url.replace(/\/$/,"")+"/download/"+f.fileId:url.split("?")[0]+"?tab=files&file_id="+f.fileId;
    return <div key={f.fileId} className={"rounded-xl border p-3 "+(picked.includes(f.fileId)&&canDownload?"border-amber-300/40 bg-amber-300/5":"border-white/10 bg-black/20")}>
      <div className="flex items-start gap-3">
        <label className="flex min-w-0 flex-1 gap-3 items-start cursor-pointer">
          <input type="checkbox" className="mt-1 accent-amber-300" checked={picked.includes(f.fileId)&&canDownload}
            disabled={!canDownload||sending} onChange={e=>{
              const checked=e.target.checked;
              setPicked(prev=>checked?[...prev.filter(x=>!main||!plan.mains.some(item=>item.fileId===x)),f.fileId]:prev.filter(x=>x!==f.fileId));
            }}/>
          <span className="min-w-0 break-words"><span className="text-sm font-medium">{f.name}</span>
            {plan.primary===f&&<span className="ml-2 text-xs text-amber-200">Primary</span>}
            <span className="block text-xs text-zinc-400 mt-1">{f.fileName} · {f.version} · {formatBytes(f.sizeKb*1024)}</span>
            {!main&&id>0&&<span className="text-xs text-zinc-400">{f.categoryName.toLowerCase()}</span>}
            {id>0&&f.description&&<div className="mt-1.5 text-zinc-400"><RichDescription compact text={f.description} className="text-zinc-400" /></div>}
            {!plan.direct(f)&&<span className="block text-xs text-amber-200">Download on CurseForge</span>}
          </span>
        </label>
        {id>0&&<button className={button} disabled={sending||tree==="loading"} onClick={()=>preview(f)} title="Preview contents"><FolderTree size={14}/>Preview</button>}
        <button disabled={sending} className={button} onClick={()=>{close();void openLink(link)}} title="Open download page in Sync"><ExternalLink size={14}/>File page</button>
      </div>
      {tree==="loading"?<p className="mt-2">Checking archive…</p>:tree&&<div className="mt-2 text-xs text-zinc-300">{tree.detectedRoute} {tree.hasFomod&&" · FOMOD installer"}
        <pre className="mt-1 max-h-32 overflow-auto">{tree.note||tree.entries.join("\n")}</pre></div>}
    </div>
  }
  return <dialog ref={dialog} aria-labelledby="download-title" onCancel={e=>{e.preventDefault();if(!sending)close()}}
    className="m-auto w-[min(42rem,94vw)] rounded-2xl border border-white/10 bg-[#121318] text-zinc-100 shadow-2xl backdrop:bg-black/70">
    <div className="flex flex-col max-h-[88vh] text-xs">
      <header className="p-5 border-b border-white/10">
        <div className="flex items-center justify-between gap-3">
          <h2 id="download-title" className="text-base font-semibold break-words">{card.name}</h2>
          <button disabled={sending} aria-label="Close file picker" onClick={close}><X size={18}/></button>
        </div>
        <div className="flex flex-wrap items-center justify-between gap-2 mt-3">
          <div className="flex items-center gap-2">
            <span>Source</span>
            {ids.map(project=><button key={project} className={button+" "+(id===project?"bg-amber-300/10 text-amber-200":"")} aria-pressed={id===project}
              disabled={sending} onClick={()=>{if(project!==id){manualSwitchRef.current=true;allowQuick.current=false;setChannelBanner(null);++request.current;setPending(true);setPicked([]);setId(project)}}}>
              <ProviderBadge provider={project<0?"curseforge":"nexus"}/></button>)}
          </div>
          <UpdateChannelQuickSelect compact />
        </div>
        {channelBanner && (
          <p className="mt-2 rounded-lg border border-orange-400/30 bg-orange-500/10 px-2.5 py-1.5 text-[11px] text-orange-200">
            {channelBanner}
          </p>
        )}
      </header>
      <div className="overflow-auto p-5 space-y-2">
        {error&&<p role="alert" className="text-rose-200 break-words">{error}</p>}
        {pending?<p>Checking {id<0?"CurseForge":"Nexus Mods"} files…</p>:<>
          {!!plan.mains.length&&<h3 className="font-semibold text-zinc-300">{plan.mains.length>1?"Choose one main file":"Main file"}</h3>}
          {plan.mains.map(f=>fileRow(f,true))}
          {!!plan.extras.length&&<h3 className="font-semibold text-zinc-300 pt-2">{id<0?"Other releases and files":"Optional files, updates and extras"}</h3>}
          {plan.extras.map(f=>fileRow(f,false))}
          {!plan.mains.length&&!plan.extras.length&&!error&&<p>Use the website to view available downloads.</p>}
        </>}
      </div>
      <footer className="flex flex-wrap items-center gap-2 p-4 border-t border-white/10">
        <span className="flex-1 text-zinc-400">{enabled(id)?"Download now or add multiple files to your batch Download Queue.":"Sign in on the website to download manually, or add a key."}</span>
        <button className={button} disabled={sending} onClick={()=>{close();void openLink(url)}}>Open mod page</button>
        {selected.length > 0 && (
          <button
            type="button"
            className={button + " border-emerald-400/35 bg-emerald-500/15 hover:bg-emerald-500/25 text-emerald-100"}
            disabled={pending || sending}
            onClick={() => {
              enqueueSpecificFiles(card, id, selected);
              close();
              onOpenQueue?.();
            }}
          >
            <ListPlus size={14} /> Add to Queue ({selected.length})
          </button>
        )}
        {enabled(id)?<button className={button+" bg-amber-300/10 text-amber-200"} disabled={!selected.length||pending||sending} onClick={()=>run(id,selected)}>
          <Download size={14}/>{sending?"Downloading…":"Download selected ("+selected.length+")"}</button>:
          <button className={button} onClick={()=>{close();setup(id<0?"curseforge":"nexus")}}>Set up API keys</button>}
      </footer>
    </div>
  </dialog>
}
