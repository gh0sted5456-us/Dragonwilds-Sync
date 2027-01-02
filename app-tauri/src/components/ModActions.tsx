import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { fileActions } from "./ItemMenu";
import { createPortal } from "react-dom";
import { ArchiveRestore, PanelRight, Fingerprint, RefreshCw, Power, Trash2, X, Copy, Check, CheckCircle2, Package, Flag, Scale, MessageSquare, Bell, BellOff, ExternalLink, PenLine, Sparkles } from "lucide-react";
import { isModAutoUpdateEnabled, setModAutoUpdate, useAutoUpdatePolicy } from "../lib/autoUpdatePolicy";
import { isVerifiedSelfAuthor, useVerifiedAuthor } from "../lib/verifiedAuthor";
import type { EditOwnedModTarget } from "../types";
import { buildModCommentsUrl, toggleFollowModBoard, useFollowedBoards } from "../lib/modBoards";
import { openLink } from "../lib/providerLinks";
import type { PackageModTarget } from "./PackageModModal";
import type { ModAuditTarget } from "./ModAuditView";
import type { ReportModContext } from "../lib/reportMod";
import { invoke } from "@tauri-apps/api/core";
import { api } from "../lib/tauri";
import { sourceFor, saveOrigin, profileKey } from "../lib/modOrigins";
import { buildOriginForPageFile, findFamilyMasterOrigin, matchSingleModToMasterFiles, type LocalModRef } from "../lib/modFamilyMatcher";
import { snapshot } from "./SourceCard";
import { useAdvancedSettings } from "../lib/advancedSettings";
import { lookup as lookupGitHub } from "./GitHubUpdates";
import { LANE_LABELS, type ModRecord } from "../types";

export type RowTarget={inspect?:HTMLButtonElement|null;mod:ModRecord;x:number;y:number};
type Print={digest:string;files:number;identity?:string;mounts:string[];ids:number;modules:string[];paths:number};
type Props={update:(m:ModRecord)=>void;target:RowTarget;enabled:boolean;close:()=>void;
 toggle:(id:string,enabled:boolean)=>Promise<void>;remove:(id:string)=>Promise<void>;
 siblings?:LocalModRef[];
 profileScopeId?:string;
 onOpenArchives?:(m:ModRecord)=>void;
 onVersionMatched?:(modId:string,version:string)=>void;
 onPackage?:(target:PackageModTarget)=>void;
 onAudit?:(target:ModAuditTarget)=>void;
 onReport?:(target:ReportModContext)=>void;
 onEditOwnedMod?:(target:EditOwnedModTarget)=>void};
const item="group flex items-center gap-2.5 px-2.5 py-2 w-full rounded-lg text-left text-zinc-200 hover:bg-white/[0.09] focus-visible:bg-white/[0.09] outline-none transition-colors";
const dangerItem="group flex items-center gap-2.5 px-2.5 py-2 w-full rounded-lg text-left text-rose-300 hover:bg-rose-500/15 focus-visible:bg-rose-500/15 outline-none transition-colors";
const iconCls="shrink-0 text-zinc-400 group-hover:text-amber-300";
export function ModActions({target,enabled,close,toggle,remove,update,siblings,profileScopeId,onOpenArchives,onVersionMatched,onPackage,onAudit,onReport,onEditOwnedMod}:Props){
 const {mod,x,y}=target;
 const verifiedAuthor = useVerifiedAuthor();
 const autoPolicy = useAutoUpdatePolicy();
 const autoKeepUpdated = isModAutoUpdateEnabled(autoPolicy, profileScopeId || "profile", mod.id);
 const [status,setStatus]=useState<"menu"|"busy"|"fingerprint"|"error">("menu");
 const [result,setResult]=useState<Print>();
 const [copied,setCopied]=useState(false);
 const [error,setError]=useState("");
 const menu=useRef<HTMLDivElement>(null);
 const dismiss=useRef(close);dismiss.current=close;
 const src = sourceFor({
   managedId: mod.id,
   project: mod.nexusModId,
   page: mod.nexusUrl,
   version: mod.version,
   receipt: { project: mod.nexusModId, file: mod.nexusFileId, version: mod.version },
 });
 const thisKey = profileKey(mod.id);
 const thisSibling = siblings?.find((s) => s.key === thisKey);
 const inheritedMaster = !src.project && !src.repo && !src.page && thisSibling && siblings?.length
   ? findFamilyMasterOrigin({ currentMod: thisSibling, localMods: siblings })
   : null;
 const effectiveProject = src.project ?? inheritedMaster?.project ?? null;
 const effectiveAuthor = mod.author || inheritedMaster?.masterMod.author || null;
 const isSelfAuthor = isVerifiedSelfAuthor(effectiveAuthor, verifiedAuthor.username, {
   nexusModId: effectiveProject && effectiveProject > 0 ? effectiveProject : (mod.nexusModId ?? null),
   identity: verifiedAuthor,
 });
 const advanced = useAdvancedSettings();
 const followedBoards = useFollowedBoards();
 const boardInfo = buildModCommentsUrl({
   nexusModId: effectiveProject && effectiveProject > 0 ? effectiveProject : null,
   githubRepo: src.repo || null,
   pageUrl: src.page || mod.nexusUrl || null,
 });
 const followingBoard = Boolean(boardInfo && followedBoards.some((b) => b.id === boardInfo.id));
 const canMatchVersion = advanced.allowVersionOverride && Boolean(src.project || src.repo);
 const directPage = effectiveProject && effectiveProject > 0
   ? `https://www.nexusmods.com/runescapedragonwilds/mods/${effectiveProject}`
   : src.repo
     ? `https://github.com/${src.repo}`
     : src.page || mod.nexusUrl || null;
 const hasToolsSection =
   advanced.showFingerprintTools ||
   Boolean(advanced.showModAuthorTools && mod.stagingPath && onPackage) ||
   Boolean(advanced.showModAuthorTools && mod.stagingPath && onAudit) ||
   Boolean(onReport);
 useLayoutEffect(()=>{
   if(status!=="menu"||!menu.current)return;
   const el=menu.current;
   const rect=el.getBoundingClientRect();
   el.style.left=Math.max(8,Math.min(x,window.innerWidth-rect.width-8))+"px";
   el.style.top=Math.max(8,Math.min(y,window.innerHeight-rect.height-8))+"px";
 },[status,x,y]);
 useEffect(()=>{
   const previous=document.activeElement;
   menu.current?.querySelector("button")?.focus({preventScroll:true});
   function key(event:KeyboardEvent){
     if(event.key==="Escape"){event.preventDefault();dismiss.current()}
     if(event.key==="ArrowDown"||event.key==="ArrowUp"){
       const items=Array.from(menu.current?.querySelectorAll("button")??[]);
       if(!items.length)return;
       event.preventDefault();
       const next=items.indexOf(document.activeElement as HTMLButtonElement)+(event.key==="ArrowDown"?1:-1);
       items[(next+items.length)%items.length]?.focus();
     }
   }
   window.addEventListener("keydown",key,true);
   return ()=>{window.removeEventListener("keydown",key,true);if(previous instanceof HTMLElement)previous.focus({preventScroll:true})};
 },[]);
 async function action(kind:"toggle"|"delete"|"print"|"match"|"smart_link"){
   try{
     if(kind==="smart_link" && inheritedMaster){
       setStatus("busy");
       const basePage = inheritedMaster.project > 0
         ? `https://www.nexusmods.com/runescapedragonwilds/mods/${inheritedMaster.project}`
         : "";
       const detail = await snapshot({ project: inheritedMaster.project, page: basePage }, false).catch(() => undefined);
       const cleanBase = detail?.page ? detail.page.split("?")[0].split("/files")[0] : basePage;
       const matched = thisSibling && detail?.files?.length
         ? matchSingleModToMasterFiles({
             mod: thisSibling,
             project: inheritedMaster.project,
             pageTitle: detail.title || inheritedMaster.masterMod.name,
             pageAuthor: detail.author || inheritedMaster.masterMod.author,
             files: detail.files,
             localMods: siblings,
           })
         : null;
       const next = matched
         ? buildOriginForPageFile({
             project: inheritedMaster.project,
             basePageUrl: cleanBase,
             file: matched.file,
             fallbackVersion: mod.version,
           })
         : {
             project: inheritedMaster.project,
             page: cleanBase,
             version: mod.version || detail?.fileVersion || undefined,
           };
       saveOrigin(thisKey, next);
       close();
     }else if(kind==="print"){
       setStatus("fingerprint");
       setResult(await invoke<Print>("fingerprint_mod",{modId:mod.id}));
     }else if(kind==="match"){
       setStatus("busy");
       let announcedVersion = "";
       let sourcePayload: { project: number; file?: number | null } | null = src.project
         ? { project: src.project, file: src.file ?? null }
         : null;
       if (src.project) {
         const detail = await api.getNexusModDetail(src.project);
         const primary = detail.files.find((f) => f.primary) ?? detail.files[0];
         announcedVersion = primary?.version || detail.version || "";
         if (primary && !sourcePayload?.file) {
           sourcePayload = { project: src.project, file: primary.fileId };
         }
       } else if (src.repo) {
         const res = await lookupGitHub(src.repo, false);
         announcedVersion = res.release?.tag_name || "";
       }
       if (!announcedVersion) {
         throw Error("Could not find an announced online version for this mod.");
       }
       const res = await api.matchModVersion(mod.id, announcedVersion, true, sourcePayload);
       if (src.saved) {
         saveOrigin(profileKey(mod.id), {
           ...src.saved,
           version: res.version,
           file: sourcePayload?.file ?? src.saved.file,
         });
       }
       onVersionMatched?.(mod.id, res.version);
       close();
     }else{
       setStatus("busy");
       if(kind==="toggle")await toggle(mod.id,!enabled);else await remove(mod.id);
       close();
     }
   }catch(e){setStatus("error");setError(String(e))}
 }
 return createPortal(<div className={"fixed inset-0 z-[110] text-xs text-zinc-200 "+(status==="menu"?"":"grid place-items-center bg-black/60")}
   onMouseDown={e=>{if(e.target===e.currentTarget)close()}} onContextMenu={e=>{e.preventDefault();close()}}>
   {status==="menu"?<div ref={menu} role="menu" aria-label={"Actions for "+mod.name}
     style={{left:Math.max(8,Math.min(window.innerWidth-264,x)),top:Math.max(8,Math.min(window.innerHeight-320,y))}}
     className="fixed max-h-[calc(100vh-16px)] overflow-y-auto w-64 max-w-[calc(100vw-16px)] rounded-xl p-1.5 border border-white/15 shadow-2xl bg-[#14161e]/95 backdrop-blur-md">
     <p className="mx-1 mb-1 truncate border-b border-white/[0.08] px-2 py-1.5 text-[11px] font-semibold tracking-tight text-zinc-400" title={mod.name}>{mod.name}</p>
     {target.inspect&&<button role="menuitem" className={item} onClick={()=>{close();target.inspect?.click()}}><PanelRight size={14} className={iconCls}/>Details</button>}
     <button role="menuitem" className={item} onClick={()=>action("toggle")}><Power size={14} className={iconCls}/>{enabled?"Disable":"Enable"}</button>
     {inheritedMaster && (
       <button role="menuitem" className={item} onClick={()=>action("smart_link")}>
         <Sparkles size={14} className="shrink-0 text-amber-300"/>Smart link to {inheritedMaster.masterMod.name}
       </button>
     )}
     {isSelfAuthor && onEditOwnedMod && (
       <button role="menuitem" className={item} onClick={()=>{
         close();
         onEditOwnedMod({
           name: mod.name,
           nexusModId: effectiveProject && effectiveProject > 0 ? effectiveProject : (mod.nexusModId ?? null),
           curseforgeModId: effectiveProject && effectiveProject < 0 ? -effectiveProject : null,
           localModId: mod.id,
           token: Date.now(),
         });
       }}>
         <PenLine size={14} className="shrink-0 text-amber-300"/>Edit Mod
       </button>
     )}
     <button role="menuitem" className={item} onClick={()=>{close();update(mod)}}><RefreshCw size={14} className={iconCls}/>Check / Update</button>
     <button role="menuitem" className={item} onClick={()=>{setModAutoUpdate(mod.id, !autoKeepUpdated);close()}}>
       <RefreshCw size={14} className={autoKeepUpdated ? "shrink-0 text-emerald-300" : iconCls}/>
       {autoKeepUpdated ? "✓ Always keep updated" : "Always keep updated"}
     </button>
     {mod.stagingPath && onOpenArchives && (
       <button role="menuitem" className={item} onClick={()=>{close();onOpenArchives(mod)}}>
         <ArchiveRestore size={14} className="shrink-0 text-orange-300"/>Version Archives / Revert…
       </button>
     )}
     {canMatchVersion && <button role="menuitem" className={item} onClick={()=>action("match")}><CheckCircle2 size={14} className={iconCls}/>Override local version</button>}
     {(directPage || boardInfo) && <hr className="my-1 border-white/[0.08]"/>}
     {directPage && (
       <button role="menuitem" className={item} onClick={()=>{close();void openLink(directPage)}}>
         <ExternalLink size={14} className={iconCls}/>Open mod page
       </button>
     )}
     {boardInfo && (
       <button role="menuitem" className={item} onClick={()=>{close();void openLink(boardInfo.postsUrl)}}>
         <MessageSquare size={14} className={iconCls}/>Comments / Posts
       </button>
     )}
     {boardInfo && (
       <button role="menuitem" className={item} onClick={()=>{
         toggleFollowModBoard({
           ...boardInfo,
           name: mod.name,
           author: mod.author || null,
         });
         close();
       }}>
         {followingBoard ? <BellOff size={14} className={iconCls}/> : <Bell size={14} className={iconCls}/>}
         {followingBoard ? "Unfollow mod board" : "Follow mod board"}
       </button>
     )}
     {hasToolsSection && <hr className="my-1 border-white/[0.08]"/>}
     {advanced.showFingerprintTools && <button role="menuitem" className={item} onClick={()=>action("print")}><Fingerprint size={14} className={iconCls}/>Fingerprint</button>}
     {advanced.showModAuthorTools && mod.stagingPath && onPackage && <button role="menuitem" className={item} onClick={()=>{
       close();
       onPackage({
         sourcePath: mod.stagingPath,
         modName: mod.name,
         lane: LANE_LABELS[mod.lane] || mod.lane,
         version: mod.version,
         author: mod.author,
       });
     }}><Package size={14} className={iconCls}/>Package mod…</button>}
     {advanced.showModAuthorTools && mod.stagingPath && onAudit && <button role="menuitem" className={item} onClick={()=>{
       close();
       onAudit({
         path: mod.stagingPath,
         label: mod.name,
         author: mod.author || null,
         version: mod.version || null,
         reportContext: {
           modName: mod.name,
           author: mod.author || null,
           version: mod.version || null,
           nexusModId: src.project && src.project > 0 ? src.project : null,
           nexusUrl: src.project && src.project > 0 ? `https://www.nexusmods.com/runescapedragonwilds/mods/${src.project}` : mod.nexusUrl,
           curseforgeModId: src.project && src.project < 0 ? -src.project : null,
           curseforgeUrl: src.project && src.project < 0 ? src.page || mod.nexusUrl : null,
           githubRepo: src.repo || null,
           githubUrl: src.repo ? `https://github.com/${src.repo}` : null,
           pageUrl: src.page || mod.nexusUrl || null,
         },
       });
     }}><Scale size={14} className={iconCls}/>Audit mod…</button>}
     {onReport && <button role="menuitem" className={item} onClick={()=>{
       close();
       onReport({
         modName: mod.name,
         author: mod.author || null,
         version: mod.version || null,
         nexusModId: src.project && src.project > 0 ? src.project : null,
         nexusUrl: src.project && src.project > 0 ? `https://www.nexusmods.com/runescapedragonwilds/mods/${src.project}` : mod.nexusUrl,
         curseforgeModId: src.project && src.project < 0 ? -src.project : null,
         curseforgeUrl: src.project && src.project < 0 ? src.page || mod.nexusUrl : null,
         githubRepo: src.repo || null,
         githubUrl: src.repo ? `https://github.com/${src.repo}` : null,
         pageUrl: src.page || mod.nexusUrl || null,
       });
     }}><Flag size={14} className={iconCls}/>Report mod…</button>}
     {mod.stagingPath && <hr className="my-1 border-white/[0.08]"/>}
     {mod.stagingPath && fileActions(mod.stagingPath).map(({label,icon:Icon,run})=>
       <button key={label} role="menuitem" className={item} onClick={async()=>{
         try {await run();close()} catch(e){setStatus("error");setError(String(e))}
       }}><Icon size={14} className={iconCls}/>{label}</button>)}
     <hr className="my-1 border-white/[0.08]"/>
     <button role="menuitem" className={dangerItem} onClick={()=>action("delete")}><Trash2 size={14} className="shrink-0 text-rose-400"/>Delete</button>
   </div>:<section role="dialog" aria-modal="true" aria-label="Mod fingerprint" className="max-w-lg w-[90vw] space-y-4 rounded-2xl p-5 bg-[#13141a] border border-white/10 shadow-xl">
     <header className="flex items-start gap-3"><Fingerprint size={22} className="text-amber-300"/><div className="flex-1 min-w-0">
       <h3 className="font-semibold text-base text-white break-words">{mod.name}</h3>
       <p className="text-zinc-400">{LANE_LABELS[mod.lane]} · {mod.version}</p></div><button aria-label="Close" onClick={close}><X size={17}/></button></header>
     {error?<p role="alert" className="text-rose-300">{error}</p>:!result?<p>{status==="busy"?"Waiting for confirmation…":"Reading staged files locally…"}</p>:<>
       <p className="text-emerald-300">Fingerprint saved locally for Help Center</p>
       <p>{result.files} files · {result.ids} declared IDs · {result.paths} asset paths</p>
       {[result.identity,...result.mounts,...result.modules].filter(Boolean).length>0&&<p className="text-zinc-300 break-words max-h-28 overflow-auto">{[result.identity,...result.mounts,...result.modules].filter(Boolean).join(" · ")}</p>}
       <button title="Copy SHA-256" className="flex gap-3 w-full rounded-xl p-3 bg-black/30 text-left font-mono break-all" onClick={async()=>{try{await navigator.clipboard.writeText(result.digest);setCopied(true)}catch(e){setStatus("error");setError(String(e))}}}>
        <span className="flex-1">{result.digest}</span>{copied?<Check size={15}/>:<Copy size={15}/>}</button>
       <p className="text-zinc-400">The report uses matching asset paths, IDs and module names as clues. Refresh the fingerprint after changing this mod.</p>
     </>}
   </section>}
 </div>,document.body);
}
