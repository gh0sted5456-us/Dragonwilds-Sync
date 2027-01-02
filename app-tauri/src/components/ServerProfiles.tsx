import { FindMetadata, MatchButton } from "../components/FindMetadata";
import { useBulk, Pick, Selection } from "./Bulk";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import { confirm } from "./ConfirmationDialog";
import { invoke } from "../lib/activity";
import { diskKey, saveOrigin, sourceFor, sourceEvent, type DiskSource } from "../lib/modOrigins";
import {
  buildOriginForPageFile,
  findFamilyMasterOrigin,
  matchFilesToLoadOrder,
  matchSingleModToMasterFiles,
  type FamilyMasterResolution,
  type LocalModRef,
} from "../lib/modFamilyMatcher";
import {
  buildSmartModGroups,
  findBundleCompanions,
  type SmartModInput,
} from "../lib/smartModGroups";
import { SmartModGroupList } from "./SmartModGroupList";
import { analyzeAndSortLoadOrder } from "../lib/loadOrderSorter";
import { ModDependencyBadges } from "./ModDependencyBadges";
import { SortLoadOrderModal } from "./SortLoadOrderModal";
import {
  getRestoredArchiveInfo,
  isModAutoUpdateEnabled,
  setModAutoUpdate,
  useAutoUpdatePolicy,
} from "../lib/autoUpdatePolicy";
import { AutoUpdatePolicyBar, ModArchivesModal, type ArchiveTarget } from "./ModArchivesModal";
import { useAdvancedSettings } from "../lib/advancedSettings";
import { formatModTimestamp } from "../lib/modUpdates";
import {
  isVerifiedSelfAuthor,
  resolveApiAuthorOwner,
  useVerifiedAuthor,
} from "../lib/verifiedAuthor";
import { buildModCommentsUrl, toggleFollowModBoard, useFollowedBoards } from "../lib/modBoards";
import { openLink } from "../lib/providerLinks";
import { authorFor, cachedSnapshot, snapshot } from "./SourceCard";
import { ModBannerBackdrop, ModThumbnail, useModThumbnails } from "./ModThumbnail";
import { useGitHubUpdates } from "./GitHubUpdates";
import { ArchiveDrop } from "./ArchiveDrop";
import type { HostDestination, UpdateChoice } from "./UpdateDialog";
import type { ServerMod } from "../lib/modUpdates";
import { InspectName, installedInfo } from "./Inspector";
import { fileActions, MoreActions, useItemMenu } from "./ItemMenu";
import { ArchiveRestore, ArrowUpDown, Bell, BellOff, Check, Copy, Fingerprint, Maximize2, MessageSquare, Minimize2, Power, Sparkles, Trash2, Settings, ExternalLink, Unlink, DownloadCloud, FolderOpen, Layers, Play, Plus, RefreshCw, Server, Square, Terminal } from "lucide-react";
import { classifyConsoleLine, parseSteamcmdTelemetry, STEAMCMD_STEPS } from "../lib/steamcmdProgress";
import { BundledMod } from "./BundledMod";
import { ServerStorage } from "./ServerStorage";
import { useRemember } from "../lib/navigation";
import { Shield, Archive } from "lucide-react";
import { ServerLoaders } from "./LoaderSetup";
import { ServerWorlds } from "./ServerWorlds";
import { HostSettings } from "./HostSettings";
import { LoaderPane, LoaderPill, useModCategories, useModLayout, usePaneFilters } from "./ModCategories";
import { api } from "../lib/tauri";
import type { ServerWorldRecord, ServerRuntimeStatus } from "../types";

const btn="inline-flex justify-center items-center gap-1.5 border border-white/10 rounded-lg px-3 py-2 bg-white/5 hover:bg-white/10 disabled:opacity-40 font-medium whitespace-nowrap";
const gold="inline-flex items-center gap-1.5 rounded-lg border border-amber-300/20 bg-amber-400/[0.07] px-3 py-2 text-amber-200 font-medium hover:bg-amber-300/10 disabled:opacity-40";
type Mod=ServerMod & DiskSource & {serverLoader?:boolean;loaderOverride?:boolean};
export type HostModActions={
  active:{current:HostDestination|undefined};
  revision:number;
  browse:(server:HostDestination)=>void;
  update:(choice:UpdateChoice)=>void;
  page:(url:string,server:HostDestination)=>void;
};
type Props={modActions:HostModActions;selectedWorld:string|null;worlds:ServerWorldRecord[]; statuses:Record<string,ServerRuntimeStatus>;create:()=>void; refresh:()=>Promise<void>; notify:(msg:string)=>void;jump:(id:string)=>void;logs:Record<string,string[]>};
type Power = {files:boolean; supported:boolean; enabled:boolean; active:boolean; failed:boolean};
function ServerPower(){
 const [mode,setMode]=useState<Power>();
 const [error,setError]=useState("");
 async function read(enabled?:boolean,files?:boolean){
   try {setMode(await invoke<Power>("server_power",{enabled,files})); setError("")}
   catch(e){setError(String(e))}
 }
 useEffect(()=>{
   let cancelled=false;
   let timer:number|undefined;
   let inFlight=false;
   async function poll(force=false){
     if(cancelled||inFlight)return;
     if(!force&&document.hidden){
       timer=window.setTimeout(()=>void poll(false),5000);
       return;
     }
     inFlight=true;
     try{
       const res=await invoke<Power>("server_power",{});
       if(!cancelled){setMode(res);setError("")}
     }catch(e){
       if(!cancelled)setError(String(e));
     }finally{
       inFlight=false;
       if(!cancelled)timer=window.setTimeout(()=>void poll(false),5000);
     }
   }
   const onVisible=()=>{
     if(!document.hidden&&!cancelled){
       window.clearTimeout(timer);
       void poll(true);
     }
   };
   document.addEventListener("visibilitychange",onVisible);
   void poll(true);
   return ()=>{cancelled=true;window.clearTimeout(timer);document.removeEventListener("visibilitychange",onVisible)};
 },[]);
 if(!mode?.supported)return error?<p>{error}</p>:null;
 return <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-zinc-400">
   <label className="text-zinc-200"><input type="checkbox" className="accent-amber-300 mr-2" checked={mode.enabled} onChange={e=>void read(e.target.checked)}/>Keep PC awake while hosting</label>
   {mode.enabled&&<label><input type="checkbox" className="accent-amber-300 mr-2" checked={mode.files} onChange={e=>void read(undefined,e.target.checked)}/>Include File Sync while the game server is stopped</label>}
   <span role="status">{error || (mode.failed?"Windows declined the power request.":mode.active?"Active · Display can sleep.":mode.enabled?"Waiting for a server.":"Uses normal Windows sleep settings.")}</span>
 </div>
}

export function ServerProfiles({modActions,selectedWorld,worlds,statuses,create,refresh,notify,jump,logs}:Props){
 const itemMenu = useItemMenu();
 const [id,setId]=useState(selectedWorld??"");
 const [tab,setTab]=useState<"mods"|"console"|"settings"|"storage"|"worlds">("mods");
 const [matching,setMatching]=useState(false);
 const [sortModalOpen,setSortModalOpen]=useState(false);
 const [archiveTarget,setArchiveTarget]=useState<ArchiveTarget|null>(null);
 const autoUpdatePolicy=useAutoUpdatePolicy();
 const [pending,setPending]=useState("");
 const [message,setMessage]=useState("");
 const [found,setFound]=useState<{id:string;name:string;path:string}[]>([]);
 const [warnings,setWarnings]=useState<string[]>([]);
 const [mods,setMods]=useState<Mod[]>();
 const [revision,setRevision]=useState(0);
 useEffect(()=>{const refresh=()=>setMods(rows=>rows?.slice());window.addEventListener(sourceEvent,refresh);return ()=>window.removeEventListener(sourceEvent,refresh)},[]);
 const github=useGitHubUpdates((mods??[]).filter(m=>!m.protected&&!m.stagedOnly).map(m=>({id:m.path,name:m.name,identity:sourceFor(m).identity})),"servers");
 const [lines,setLines]=useState<string[]>([]);
 const [consoleExpanded,setConsoleExpanded]=useState(false);
 const [copiedLog,setCopiedLog]=useState(false);
 const current=worlds.find(w=>w.id===id)??worlds.find(w=>statuses[w.id]?.hasBinary)??worlds[0];
 const sid=current?.id,st=statuses[sid];
 const update=logs[sid];
 const consoleRef=useRef<HTMLDivElement>(null);

 const installing=Object.values(statuses).find(s=>s.installing);
 const busy=!!pending || !!installing;
 const reason=busy?"Wait for the server operation to finish.":st?.running?"Stop this server to change mods.":!st?.hasBinary?"Check the server installation in Host.":undefined;
 const destination:HostDestination|undefined=current ? {worldId:sid,name:current.name,expectedDir:current.installDir,reason} : undefined;
 const active=modActions.active;
 useLayoutEffect(()=>{
   active.current=destination;
   return ()=>{active.current=undefined};
 },[active,sid,current?.name,current?.installDir,reason]);
 function chooseUpdate(m:Mod){
   if(!destination||reason||m.protected)return;
   const {identity,id:sourceKey,project,page}=sourceFor(m);
   modActions.update({
     sourceKey,
     identity,
     id:m.path,
     name:m.name,
     host:{...destination,path:m.path},
     page,
     project,
     installedVersion: m.version || identity?.version || null,
     installedAt: m.installedAt || null,
     latestVersion: github.found.get(m.path) || null,
   });
 }
 function openPage(m:Mod){
   if(destination && m.page)modActions.page(m.page,{...destination,path:m.path});
 }
 const liveLines = update && update.length > lines.length ? update : lines;
 const steamcmd = parseSteamcmdTelemetry(liveLines);
 const lastLine = liveLines.at(-1) ?? "";
 const percent = steamcmd.percent;
 const showingInstall = Boolean(st?.installing || pending === "Running SteamCMD…");
 async function copyConsoleLog() {
   const text = liveLines.join("\n");
   if (!text) return;
   try {
     await navigator.clipboard.writeText(text);
     setCopiedLog(true);
     window.setTimeout(() => setCopiedLog(false), 1800);
   } catch {
     notify("Could not copy log to clipboard.");
   }
 }
 const categories=useModCategories(true);
 const layout=useModLayout("server");
 const thumbnails=useModThumbnails();
 const ue=usePaneFilters("server","UE4SS",categories.shared);
 const rs=usePaneFilters("server","RuneSchema",categories.shared);
 const verifiedAuthor=useVerifiedAuthor();
 const followedBoards=useFollowedBoards();
 const isAdvanced=useAdvancedSettings().uiMode==="advanced";
 const key=(m:Mod)=>m.path.toLowerCase().replace(/\.pak\.disabled$/,".pak");
 const [filter,search]=useRemember<string>("host.search","");
 const term=filter.trim().toLowerCase();
 const regularMods=(mods??[]).filter(m=>!m.serverLoader);
 const loadOrder=Array.from(new Set((mods??[]).flatMap(m=>[
   m.name,
   m.path.split(/[\\/]/).pop()||"",
   m.identity?.modId||"",
   m.lane,
 ]).filter(Boolean)));
 const siblings: LocalModRef[] = (mods??[]).flatMap((m) => {
   const k = diskKey(m);
   if (!k) return [];
   const s = sourceFor(m);
   return [{
     key: k,
     name: m.name,
     folderName: m.path.split(/[\\/]/).pop() || m.name,
     path: m.path,
     managedId: m.managedId,
     managedProfile: m.managedProfile,
     enabled: m.enabled,
     receiptArchive: m.receipt?.archive,
     author: authorFor(m) || undefined,
     version: m.version,
     linkedProject: s.project ?? null,
     linkedFileId: s.file ?? null,
   }];
 });
 function toServerSmartInput(m: Mod): SmartModInput<Mod> {
   const s = sourceFor(m);
   const snap = s.project
     ? cachedSnapshot({ project: s.project, file: s.file ?? undefined, page: "" })
     : undefined;
   return {
     id: m.path,
     key: diskKey(m) || m.path,
     name: m.name,
     folderName: m.path.split(/[\\/]/).pop() || m.name,
     lane: m.lane,
     path: m.path,
     enabled: m.enabled,
     protected: m.protected,
     linked: m.linked && !m.managedId,
     master: m.master,
     author: authorFor(m) || null,
     version: m.version ?? null,
     project: s.project ?? null,
     fileId: s.file ?? null,
     archiveName: m.receipt?.archive || null,
     bundleId: m.bundleId ?? null,
     bundleName: m.bundleName ?? null,
     bundlePeerPaths: m.bundlePeers?.map((p) => p.path),
     hasUpdate: Boolean(github.found.has(m.path)),
     masterTitle: snap?.title ?? null,
     raw: m,
   };
 }
 const smartLinkableServerFamilies = (mods ?? [])
   .map((m) => {
     const s = sourceFor(m);
     if (s.project || s.repo || s.page) return null;
     const k = diskKey(m);
     const ref = k ? siblings.find((x) => x.key === k) : undefined;
     if (!ref) return null;
     const master = findFamilyMasterOrigin({ currentMod: ref, localMods: siblings });
     return master ? { mod: m, ref, master } : null;
   })
   .filter((entry): entry is { mod: Mod; ref: LocalModRef; master: FamilyMasterResolution } => Boolean(entry));
 async function smartLinkServerMod(m: Mod, master: FamilyMasterResolution) {
   const k = diskKey(m);
   if (!k) return;
   setPending(`Smart-linking ${m.name}…`);
   setMessage("");
   try {
     const basePage = master.project > 0 ? `https://www.nexusmods.com/runescapedragonwilds/mods/${master.project}` : "";
     const detail = await snapshot({ project: master.project, page: basePage }, false).catch(() => undefined);
     const cleanBase = detail?.page ? detail.page.split("?")[0].split("/files")[0] : basePage;
     const ref = siblings.find((s) => s.key === k);
     const matched =
       ref && detail?.files?.length
         ? matchSingleModToMasterFiles({
             mod: ref,
             project: master.project,
             pageTitle: detail.title || master.masterMod.name,
             pageAuthor: detail.author || master.masterMod.author,
             files: detail.files,
             localMods: siblings,
           })
         : null;
     const next = matched
       ? buildOriginForPageFile({
           project: master.project,
           basePageUrl: cleanBase,
           file: matched.file,
           fallbackVersion: m.version,
         })
       : {
           project: master.project,
           page: cleanBase,
           version: m.version || detail?.fileVersion || undefined,
         };
     saveOrigin(k, next);
     setMessage(
       matched
         ? `Smart-linked “${m.name}” → ${matched.file.name} (#${matched.file.fileId}).`
         : `Linked “${m.name}” to master mod ${detail?.title || master.masterMod.name}.`
     );
     setRevision((n) => n + 1);
   } catch (e) {
     setMessage(String(e));
   } finally {
     setPending("");
   }
 }
 async function smartLinkAllServerFamilies() {
   if (!smartLinkableServerFamilies.length) return;
   setPending("Smart-linking mod families…");
   setMessage("");
   try {
     const byProject = new Map<number, typeof smartLinkableServerFamilies>();
     for (const entry of smartLinkableServerFamilies) {
       const list = byProject.get(entry.master.project) ?? [];
       list.push(entry);
       byProject.set(entry.master.project, list);
     }
     let count = 0;
     for (const [project, entries] of byProject.entries()) {
       const basePage = project > 0 ? `https://www.nexusmods.com/runescapedragonwilds/mods/${project}` : "";
       const detail = await snapshot({ project, page: basePage }, false).catch(() => undefined);
       const cleanBase = detail?.page ? detail.page.split("?")[0].split("/files")[0] : basePage;
       const analysis = detail?.files?.length
         ? matchFilesToLoadOrder({
             project,
             pageTitle: detail.title || entries[0].master.masterMod.name,
             pageAuthor: detail.author || entries[0].master.masterMod.author,
             files: detail.files,
             localMods: siblings,
           })
         : null;
       for (const { mod, ref } of entries) {
         const fileMatch =
           analysis?.matches.find((x) => x.localMod?.key === ref.key)?.file ??
           (detail?.files?.length
             ? matchSingleModToMasterFiles({
                 mod: ref,
                 project,
                 pageTitle: detail.title || entries[0].master.masterMod.name,
                 pageAuthor: detail.author || entries[0].master.masterMod.author,
                 files: detail.files,
                 localMods: siblings,
               })?.file
             : undefined);
         saveOrigin(
           ref.key,
           fileMatch
             ? buildOriginForPageFile({
                 project,
                 basePageUrl: cleanBase,
                 file: fileMatch,
                 fallbackVersion: mod.version,
               })
             : {
                 project,
                 page: cleanBase,
                 version: mod.version || detail?.fileVersion || undefined,
               }
         );
         count++;
       }
     }
     setMessage(`Smart-linked ${count} server family mod${count === 1 ? "" : "s"} to their exact downloads.`);
     setRevision((n) => n + 1);
   } catch (e) {
     setMessage(String(e));
   } finally {
     setPending("");
   }
 }
 const serverFields=(m:Mod)=>[m.name,m.lane,authorFor(m)||"",categories.category(key(m))].join(" ");
 const serverInfo=(m:Mod)=>({...m,id:key(m)});
 const serverOther=regularMods.filter(m=>!["UE4SS","RuneSchema"].includes(m.lane));
 const serverLanes=[{lane:"UE4SS",filter:ue},{lane:"RuneSchema",filter:rs}].map(({lane,filter:paneFilter})=>({
   lane,filter:paneFilter,rows:paneFilter.organize(regularMods.filter(m=>m.lane===lane&&paneFilter.matches(serverFields(m))),serverInfo)
 }));
 const visible=layout.split
   ?[...serverLanes.flatMap(p=>p.rows),...serverOther]
   :categories.organize(regularMods.filter(m=>serverFields(m).toLowerCase().includes(term)),serverInfo);
 const serverSmartGroups = layout.smart ? buildSmartModGroups(visible.map(toServerSmartInput)) : [];
 const serverLoadOrderAnalysis = analyzeAndSortLoadOrder(
   regularMods.map((m) => {
     const s = sourceFor(m);
     const snap = s.project
       ? cachedSnapshot({ project: s.project, file: s.file ?? undefined, page: "" })
       : undefined;
     return {
       id: m.path,
       name: m.name,
       folderName: m.path.split(/[\\/]/).pop() || m.name,
       lane: m.lane,
       modId: m.identity?.modId ?? null,
       enabled: m.enabled,
       isMaster: Boolean(m.master),
       protected: Boolean(m.protected),
       movable: !m.linked && !m.protected && (m.lane === "UE4SS" || m.lane === "RuneSchema"),
       project: s.project ?? null,
       localRequires: m.identity?.requires ?? [],
       onlineRequires: snap?.requirements ?? [],
     };
   })
 );
 const bulk = useBulk(
   visible
     .filter((m) => !m.protected && !m.master)
     .map((m) => ({ id: m.path, name: m.name, enabled: m.enabled })),
   busy || Boolean(reason),
   async (paths, enabled) => {
     if (!sid || reason) throw Error(reason || "Server is busy.");
     setPending(`${enabled ? "Enabling" : "Disabling"} ${paths.length} server mods…`);
     try {
       for (const p of paths) {
         const row = regularMods.find((x) => x.path === p);
         if (!row || row.enabled === enabled) continue;
         if (row.managedId && row.managedProfile) {
           await api.setProfileModEnabled(row.managedProfile, row.managedId, enabled);
         } else {
           await invoke("manage_server_mod", { worldId: sid, path: row.path, action: enabled ? "enable" : "disable", archive: null });
         }
       }
     } finally {
       setPending("");
       setRevision((n) => n + 1);
     }
   },
   current?.name || "this server"
 );
 async function toggleServerModList(items: Mod[], enabled: boolean) {
   if (!sid || reason) return;
   setMessage("");
   setPending(`${enabled ? "Enabling" : "Disabling"} ${items.length} parts…`);
   try {
     for (const m of items) {
       if (m.enabled === enabled) continue;
       if (m.managedId && m.managedProfile) {
         await api.setProfileModEnabled(m.managedProfile, m.managedId, enabled);
       } else {
         await invoke("manage_server_mod", { worldId: sid, path: m.path, action: enabled ? "enable" : "disable", archive: null });
       }
     }
     setMessage(`${enabled ? "Enabled" : "Disabled"} ${items.length} server mod part${items.length === 1 ? "" : "s"}.`);
   } catch (e) {
     setMessage(String(e));
   } finally {
     setPending("");
     setRevision((n) => n + 1);
   }
 }
 async function uninstallServerBundle(items: Mod[], title: string) {
   if (!sid || reason || !current) return;
   const summary = items.map((t) => `• [${t.lane}] ${t.name}\n  ${t.path}`).join("\n");
   if (
     !(await confirm(
       `Cleanly remove all ${items.length} linked parts of “${title}” from ${current.name} (no stranded files or companion PAKs left behind)?\n\n${summary}`,
       { title: `Uninstall ${items.length} linked server parts`, kind: "warning", okLabel: `Uninstall all (${items.length})` }
     ))
   ) {
     return;
   }
   setMessage("");
   setPending(`Uninstalling ${items.length} parts…`);
   try {
     for (const m of items) {
       if (m.managedId && m.managedProfile) {
         await invoke("remove_profile_mod", { profileId: m.managedProfile, modId: m.managedId });
       } else {
         await invoke("manage_server_mod", { worldId: sid, path: m.path, action: "uninstall", archive: null });
       }
     }
     setMessage(`Cleanly uninstalled all ${items.length} parts of “${title}”.`);
   } catch (e) {
     setMessage(String(e));
   } finally {
     setPending("");
     setRevision((n) => n + 1);
   }
 }
 async function toggleServerRefs(targets: LocalModRef[], enabled: boolean) {
   const foundMods = targets
     .map((t) => (mods ?? []).find((m) => m.path === t.path || (t.managedId && m.managedId === t.managedId)))
     .filter((x): x is Mod => Boolean(x));
   if (foundMods.length) await toggleServerModList(foundMods, enabled);
 }
 async function uninstallServerRefs(targets: LocalModRef[]) {
   const foundMods = targets
     .map((t) => (mods ?? []).find((m) => m.path === t.path || (t.managedId && m.managedId === t.managedId)))
     .filter((x): x is Mod => Boolean(x));
   if (foundMods.length) await uninstallServerBundle(foundMods, foundMods[0].bundleName || foundMods[0].name);
 }
 async function role(m:Mod,enabled:boolean|null){
   if(reason||!sid)return;
   setPending("Saving server priority…");setMessage("");
   try{
     await invoke("set_server_loader_role",{worldId:sid,path:m.path,enabled});
     setMessage("Server loader priority saved for the next modded start.");
   }catch(e){setMessage(String(e))}finally{setPending("");setRevision(n=>n+1)}
 }
 function roleActions(m:Mod){
   return [
    typeof m.serverLoader==="boolean"&&{label:m.serverLoader?"Demote to regular mod":"Elevate to server loader",icon:Shield,disabled:!!reason,run:()=>role(m,!m.serverLoader)},
    !!m.loaderOverride&&{label:"Use author default",icon:RefreshCw,disabled:!!reason,run:()=>role(m,null)}
   ];
 }
 async function manage(m:Mod,action:"enable"|"disable"|"uninstall"){
   if(busy||st?.running||!current)return;
   if (action === "uninstall") {
     const allInputs = (mods ?? []).map(toServerSmartInput);
     const selfInput = allInputs.find((x) => x.id === m.path);
     const companions = selfInput
       ? findBundleCompanions(selfInput, allInputs).map((c) => c.raw)
       : [];
     if (companions.length > 0) {
       await uninstallServerBundle([m, ...companions], m.bundleName || m.name);
       return;
     }
   }
   setMessage("");setPending("Preparing "+m.name+"…");
   try{
     if(action==="uninstall"&&!await confirm(m.managedId?"Remove "+m.name+" from "+current.name+"? Its staging folder is removed if no other profile uses it.":"Permanently remove "+m.name+" and its files, including local settings, from "+current.name+"?\n\n"+m.path,{title:"Uninstall server mod",kind:"warning",okLabel:"Uninstall"}))return;
     setPending("Applying changes…");
     if(m.managedId){
       if(action==="uninstall")await invoke("remove_profile_mod",{profileId:m.managedProfile,modId:m.managedId});
       else await api.setProfileModEnabled(m.managedProfile!,m.managedId,action==="enable");
     }else await invoke("manage_server_mod",{worldId:sid,path:m.path,action,archive:null});
     setMessage(m.name+" "+({enable:"enabled",disable:"disabled",uninstall:"uninstalled"})[action]+".");
   }catch(e){setMessage(String(e))}finally{setRevision(n=>n+1);setPending("")}
 }
 useEffect(()=>{
   if(!sid)return;
   let active=true;setMods(undefined);
   invoke<Mod[]>("server_inventory",{worldId:sid}).then(m=>{if(active)setMods(m)}).catch(e=>{if(active){setMods([]);setMessage(String(e))}});
   return ()=>{active=false}
 },[sid,revision,modActions.revision]);
 useEffect(()=>{setLines([])},[sid,current?.updatedAt]);
 const logTimer=useRef<number|undefined>(undefined);
 const logSeq=useRef(0);
 const logDirty=useRef(false);
 const logInFlight=useRef(false);
 useEffect(()=>{
   logSeq.current++;
   window.clearTimeout(logTimer.current);
   logTimer.current=undefined;
   logDirty.current=false;
   return ()=>{
     logSeq.current++;
     window.clearTimeout(logTimer.current);
     logTimer.current=undefined;
     logDirty.current=false;
   };
 },[sid,tab]);
 useEffect(()=>{
   if(!sid||tab!=="console")return;
   const activeSid=sid;
   function schedule(){
     if(logTimer.current!==undefined)return;
     logTimer.current=window.setTimeout(()=>{
       logTimer.current=undefined;
       if(logInFlight.current){logDirty.current=true;return}
       const seq=logSeq.current;
       logInFlight.current=true;
       logDirty.current=false;
       void api.getServerLogs(activeSid)
         .then(r=>{if(seq===logSeq.current)setLines(r)})
         .catch(e=>{if(seq===logSeq.current)setMessage(String(e))})
         .finally(()=>{
           logInFlight.current=false;
           if(logDirty.current && seq===logSeq.current){
             logDirty.current=false;
             schedule();
           }
         });
     },40);
   }
   schedule();
 },[sid,tab,update,revision,st?.logCount]);
 useEffect(()=>{const el=consoleRef.current;if(el)el.scrollTop=el.scrollHeight},[liveLines.length,tab]);
 async function migrate(){
   if(!current||!current.inherited||busy||st?.running)return;
   const target={worldId:current.id,expectedDir:current.installDir};
   setPending("Checking installed folders and file hashes…");setMessage("");
   try{
     const plan=await invoke<{approval:string;stage:string;mods:string[];count:number;ue4ss:boolean;schema:boolean;settings:boolean}>("migrate_server_profile",{...target,approval:null});
     const details=[
       current.name+" · "+current.installDir,
       "Keep UE4SS, RuneSchema, Settings Menu, worlds and loose PAKs in place. No server update or restart.",
       "UE4SS "+(plan.ue4ss?"installed":"missing")+" · RuneSchema "+(plan.schema?"installed":"missing")+" · Settings Menu "+(plan.settings?"installed":"optional"),
       plan.count+" mod folders → "+plan.stage,
       plan.mods.slice(0,8).join(", ")+(plan.count>8?" and "+(plan.count-8)+" more":""),
       "Sync verifies each copy and replaces enabled folders with junctions. Disabled mods stay in staging. This profile will deploy on server start."
     ].filter(Boolean).join("\n\n");
     if(!await confirm(details,{title:"Migrate server profile?",okLabel:"Migrate profile"}))return;
     setPending("Verifying files and linking enabled mods…");
     const result=await invoke<{count:number;retained:string[]}>("migrate_server_profile",{...target,approval:plan.approval});
     setMessage("Migrated "+result.count+" folders. "+(result.retained.length?"Retained originals to review · "+result.retained.join(", "):"Server core and saves stayed in place."));
     await refresh();setRevision(n=>n+1)
   }catch(e){setMessage(String(e))}finally{setPending("")}
 }
 async function find(path:string|null,auto=false){
   setPending("Checking Steam, SteamCMD and linked profiles…");setMessage("");
   try{
     const r=await invoke<{linked:number;warnings:string[];matches?:typeof found}>("find_server_profiles",{path});
     setWarnings(r.warnings);
     const results=r.matches??[];
     setFound(results.length>1?results:[]);
     if(results.length===1){setId(results[0].id);setTab("mods")}
     if(!auto||r.linked)setMessage(results.length>1?"Choose the server installation to manage.":results.length?"Detected "+results[0].path:r.linked?"Linked "+r.linked+" existing profile(s).":"No additional profiles found. Use Link folder to check a custom installation.");
     if(!auto||r.linked)await refresh();
     setRevision(n=>n+1);
   }catch(e){setMessage(String(e))}finally{setPending("")}
 }
 // The app scans for original Sync profiles at startup. Run subsequent scans on demand.
 async function quickSetup(){
   if(busy)return;
   setPending("Preparing a private server folder…");setMessage("");setWarnings([]);
   let created:ServerWorldRecord|undefined;
   try{
     created=await invoke<ServerWorldRecord>("create_quick_server");
     setId(created.id);setTab("console");setLines([]);
     setPending("Running SteamCMD…");
     void refresh().catch(e=>notify(String(e)));
     const result=await api.installServerViaSteamcmd(created.id);
     setMessage(result);
   }catch(e){
     const msg=created?String(e)+" Retry installation from "+created.name+".":String(e);
     setMessage(msg);
   }finally{
     setRevision(n=>n+1);
     await refresh().catch(e=>notify(String(e)));
     setPending("");
   }
 }
 function showProfile(world:ServerWorldRecord, view:typeof tab){
   setMatching(false);
   setMessage(""); setId(world.id); setTab(view); setRevision(n=>n+1);
 }
 async function act(action:"start"|"stop"|"update"|"unlink", world=current){
   if(busy||!world)return;
   const status=statuses[world.id];
   if(status?.running && action!=="stop")return;
   if(action==="unlink"&&!await confirm("Remove "+world.name+" from Host? Its installation, mods and saved files will stay in place.",{title:"Unlink profile?",kind:"warning",okLabel:"Unlink profile"}))return;
   if(action==="update"&&status?.hasBinary&&!await confirm("SteamCMD will validate an isolated download before replacing base files in "+world.installDir+". Configure optional snapshots under Storage.",{title:"Run SteamCMD?",okLabel:"Run SteamCMD"}))return;
   setPending(({start:"Starting server…",stop:"Stopping server…",update:"Running SteamCMD…",unlink:"Unlinking profile…"})[action]);
   setMessage("");
   try{
     if(action==="unlink"){await api.deleteServerWorld(world.id);if(world.id===sid){setId("");setTab("mods")}}
     else{
       setId(world.id); setTab("console");
       if(action==="start")await api.startServerWorld(world.id);
       if(action==="stop")await api.stopServerWorld(world.id);
       if(action==="update")setMessage(await api.installServerViaSteamcmd(world.id));
     }
   }catch(e){setMessage(String(e))}
   finally{setRevision(n=>n+1);await refresh().catch(e=>notify(String(e)));setPending("")}
 }
 return <section className="space-y-3 text-xs">
   <div className="flex items-center justify-between flex-wrap gap-3"><h2 className="text-sm font-semibold">Server profiles <span className="ml-1 text-zinc-500">{worlds.length}</span></h2>
     <div className="flex flex-wrap gap-2">
       <button className={btn} disabled={busy} onClick={()=>find(null)}><RefreshCw size={14}/>Find profiles</button>
       <button className={btn} disabled={busy} onClick={async()=>{const p=await open({directory:true,multiple:false,title:"Choose Steam, a Steam library, SteamCMD, Sync profiles or a server folder"});if(typeof p==="string")void find(p)}}><FolderOpen size={14}/>Link folder</button>
       <button className={btn} disabled={busy} onClick={create}><Plus size={15}/>Custom setup</button>
       <button type="button" className={gold} disabled={busy} onClick={quickSetup} title="Create a new profile and download the server with SteamCMD"><DownloadCloud size={15}/>Install server</button>
     </div>
   </div>
   <ServerPower />
   {!busy && !message && <p className="text-zinc-400 leading-relaxed">Already installed? Link your Steam folder to find servers across its libraries. Install server downloads a separate copy with SteamCMD.</p>}
   {showingInstall && <div role="status" className="rounded-xl border border-amber-300/25 bg-amber-400/[0.06] p-3.5 space-y-2.5">
     <div className="flex flex-wrap items-center justify-between gap-2">
       <div className="flex items-center gap-2 min-w-0">
         <span className="h-2 w-2 rounded-full bg-amber-400 animate-pulse shrink-0" />
         <span className="text-amber-200 font-semibold truncate">
           SteamCMD · {steamcmd.phaseLabel} · {current?.name}
         </span>
       </div>
       <div className="flex items-center gap-2 text-[11px] shrink-0">
         {steamcmd.bytesLabel && <span className="text-sky-200 font-mono">{steamcmd.bytesLabel}</span>}
         <span className="font-mono font-semibold text-amber-200">
           {percent !== undefined ? `${percent.toFixed(1)}%` : `Step ${steamcmd.step}/5`}
         </span>
         {tab !== "console" && (
           <button
             type="button"
             onClick={() => setTab("console")}
             className="rounded-md border border-amber-300/30 bg-amber-400/10 hover:bg-amber-400/20 px-2 py-0.5 text-[11px] text-amber-100"
           >
             Open live console
           </button>
         )}
       </div>
     </div>

     {/* 5-step phase indicator */}
     <div className="grid grid-cols-5 gap-1.5">
       {STEAMCMD_STEPS.map(({ step, shortLabel }) => {
         const done = steamcmd.step > step || steamcmd.isComplete;
         const active = steamcmd.step === step && !steamcmd.isComplete;
         return (
           <div
             key={step}
             className={`rounded-md border px-2 py-1 text-[10px] font-medium flex items-center gap-1.5 truncate ${
               done
                 ? "border-emerald-400/30 bg-emerald-500/15 text-emerald-200"
                 : active
                   ? "border-amber-400/45 bg-amber-400/15 text-amber-100"
                   : "border-white/[0.07] bg-black/25 text-zinc-500"
             }`}
           >
             <span className="font-mono text-[9px] opacity-80">{step}.</span>
             <span className="truncate">{shortLabel}</span>
           </div>
         );
       })}
     </div>

     <progress aria-label="Server installation" className="h-1.5 w-full block accent-amber-400" max={100} value={percent}/>

     <p className="text-zinc-200 leading-snug">{steamcmd.detail || lastLine || "Starting SteamCMD…"}</p>

     {liveLines.length > 0 && tab !== "console" && (
       <div className="rounded-lg border border-white/[0.08] bg-black/50 px-2.5 py-2 font-mono text-[10.5px] space-y-0.5 max-h-20 overflow-hidden">
         {liveLines.slice(-3).map((ln, idx) => {
           const tone = classifyConsoleLine(ln);
           const cls =
             tone === "error"
               ? "text-rose-300"
               : tone === "success"
                 ? "text-emerald-300"
                 : tone === "sync"
                   ? "text-amber-200"
                   : tone === "progress"
                     ? "text-sky-200"
                     : "text-zinc-400";
           return <div key={idx} className={`truncate ${cls}`}>{ln}</div>;
         })}
       </div>
     )}
   </div>}
   {!showingInstall&&(message||pending)&&<p role="status" className="text-amber-200 break-all">{pending||message}</p>}
   {found.length>1&&<div className="grid gap-1">{found.map(x=><button key={x.id} className={btn+" text-left break-all"} onClick={()=>{setId(x.id);setTab("mods");setFound([]);setMessage("")}}>{x.name} · {x.path}</button>)}</div>}
   {warnings.length>0&&<details className="text-zinc-400"><summary className="cursor-pointer">{warnings.length} skipped during discovery</summary>{warnings.map((warning,i)=><p className="mt-2" key={i}>{warning}</p>)}</details>}
   {current?<div className="rounded-xl border border-white/10 bg-zinc-900/70 grid lg:grid-cols-[210px_1fr] overflow-clip">
     <div className="bg-black/20 p-2 space-y-1 lg:border-r border-white/10 max-h-96 overflow-y-auto">
       {worlds.map(w=><button key={w.id} disabled={busy} {...itemMenu(w.name, [
         {label:"Installed mods",icon:Layers,disabled:busy,run:()=>showProfile(w,"mods")},
         {label:"Worlds",icon:Layers,disabled:busy,run:()=>showProfile(w,"worlds")},
         {label:"Console",icon:Terminal,disabled:busy,run:()=>showProfile(w,"console")},
         {label:"Server settings",icon:Settings,disabled:busy,run:()=>showProfile(w,"settings")},
         !w.inherited && {label:"Edit staged mods",icon:Layers,disabled:busy,run:()=>jump(w.profileId)},
         statuses[w.id]?.running ? {label:"Stop server",icon:Square,disabled:busy,run:()=>act("stop",w)}
           : {label:"Start server",icon:Play,disabled:busy||!statuses[w.id]?.hasBinary,run:()=>act("start",w)},
         {label:(statuses[w.id]?.hasBinary?"Update":"Install")+" via SteamCMD", icon:DownloadCloud,
            disabled:busy||statuses[w.id]?.running, run:()=>act("update",w)},
         ...fileActions(w.installDir),
         !w.inherited && {label:"Unlink profile…", icon:Unlink, danger:true,disabled:busy||statuses[w.id]?.running,run:()=>act("unlink",w)},
       ])} className={"flex gap-2 p-3 items-center rounded-lg w-full text-left "+(w.id===sid?"bg-white/10":"text-zinc-400 hover:bg-white/5")} onClick={()=>showProfile(w,"mods")}>
         <Server size={15} className={statuses[w.id]?.running?"text-emerald-300":"text-zinc-400"}/>
         <div className="min-w-0"><p className="truncate font-semibold">{w.name}</p>
           <p className="mt-1 text-[11px] text-zinc-400">{statuses[w.id]?.installing?"Installing":statuses[w.id]?.running?"Running":statuses[w.id]?.hasBinary?"Stopped":"Install needed"} · {w.gamePort}</p></div>
       </button>)}
     </div>
     <div className="p-4 min-w-0 space-y-4">
       <div className="flex flex-wrap justify-between items-center gap-2">
         <div><h3 className="font-semibold text-base break-all">{current.name}</h3>
           <p className="mt-1 text-zinc-400">{current.inherited?"Linked server":"Local profile"} · {current.maxPlayers} players {st?.pid?" · PID "+st.pid:""}</p></div>
         <div className="flex flex-wrap gap-2">
           <button className={btn} disabled={busy||st?.running} onClick={()=>act("update")}><DownloadCloud size={14}/>{st?.hasBinary?"Update":"Install"} via SteamCMD</button>
           {st?.running?<button className={btn+" text-rose-300"} disabled={busy} onClick={()=>act("stop")}><Square size={13}/>Stop</button>:
           <button disabled={busy||!st?.hasBinary} className={gold} onClick={()=>act("start")}><Play size={14}/>Start</button>}
         </div>
       </div>
       <p className="text-[11px] font-mono break-all text-zinc-400">{current.installDir}</p>
       <div className="flex flex-wrap gap-4 border-b border-white/10">
         {(["mods","worlds","console","settings","storage"] as const).map((v,i)=><button key={v} className={"inline-flex items-center gap-2 border-b-2 pb-2 font-medium "+(tab===v?"text-amber-200 border-amber-400":"text-zinc-400 border-transparent")} onClick={()=>{setMatching(false);setTab(v);setMessage("");setRevision(n=>n+1)}}>{i===0?<Layers size={13}/>:i===1?<Layers size={13}/>:i===2?<Terminal size={13}/>:i===3?<Settings size={13}/>:<Archive size={13}/>}{["Installed mods","Worlds","Console","Settings","Storage"][i]}</button>)}
       </div>
       {tab==="mods"&&<>
         <div className="flex gap-2 items-center justify-between"><span className="text-zinc-400">{current.inherited?"Existing installation · Migrate before pushing matching mods from a gaming PC.":"Staged mods deploy when this profile starts."}</span>
         {current.inherited&&<button className={gold} disabled={!!reason} onClick={()=>void migrate()}>Migrate profile</button>}
         {!current.inherited&&<button className={btn} onClick={()=>jump(current.profileId)}>Edit staged mods</button>}</div>
         {!matching&&<>
         {st?.hasBinary&&<ServerLoaders key={sid} worldId={sid} disabled={busy||st.running} refresh={()=>setRevision(n=>n+1)}>
           {mods&&!mods.some(m=>m.path.replaceAll("\\\\","/").toLowerCase().endsWith("/settingsmenu"))&&<p className="text-zinc-400">Settings Menu is optional and recommended for server control.</p>}
           {mods?.filter(m=>m.serverLoader).map(m=><div key={m.path} className="flex flex-wrap items-center gap-2 border-t border-white/5 pt-2" {...itemMenu(m.name,[
              ...roleActions(m),
              {label:m.enabled?"Disable":"Enable",icon:Power,disabled:!!reason,run:()=>manage(m,m.enabled?"disable":"enable")},
              {label:"Update",icon:RefreshCw,disabled:!!reason,run:()=>chooseUpdate(m)},
              !!m.page&&{label:"Mod page",icon:ExternalLink,run:()=>openPage(m)},...fileActions(m.path)
           ])}>
             <Shield size={14} className="text-amber-200"/><div className="min-w-36 flex-1">
               <InspectName info={installedInfo(m,"Server loader")} style="font-medium"/>{m.version&&<span className="text-emerald-300"> · {m.version}</span>}
               <div className="text-[11px] text-zinc-400">{m.lane} · {m.enabled?"Enabled":"Disabled"} · {m.loaderOverride?"Profile override":"Default loader"}</div>
             </div>
             <button className={btn} disabled={!!reason} onClick={()=>manage(m,m.enabled?"disable":"enable")}>{m.enabled?"Disable":"Enable"}</button>
             <button className={btn} disabled={!!reason} onClick={()=>chooseUpdate(m)}>Update</button><MoreActions name={m.name}/>
           </div>)}
         </ServerLoaders>}
         {destination&&<ArchiveDrop server={destination.name} disabled={!!reason} browse={()=>modActions.browse(destination)}/>}
         <div className="flex flex-wrap gap-2 items-center">
           {layout.control}
           {isAdvanced && thumbnails.control}
           {isAdvanced && <AutoUpdatePolicyBar scopeId={sid ? `server:${sid}` : "server"} />}
           {!layout.split && (
             <input
               type="search"
               className="flex-1 min-w-44 rounded-lg border border-white/10 bg-black/25 px-3 py-1.5"
               aria-label="Filter server mods"
               placeholder="Filter by mod, loader or category"
               value={filter}
               onChange={(e) => search(e.target.value)}
             />
           )}
         </div>
         {isAdvanced && (
           <div className="flex flex-wrap gap-2 items-center">
             {bulk.toolbar}
             {!layout.split && categories.toolbar}
           </div>
         )}
         </>}
         <div className="flex flex-wrap items-center gap-2 text-[11px] text-zinc-400">
          {!matching&&<><span>{st?.running?"Stop this server to change mods.":!current.modsEnabled?"Launch with mods is off. Changes apply when you turn it on.":"Right-click a mod to update it from a file or online."}</span></>}
          <div className="ml-auto flex flex-wrap items-center gap-2">
            {isAdvanced && !matching && smartLinkableServerFamilies.length > 0 && (
              <button
                type="button"
                disabled={busy}
                onClick={() => void smartLinkAllServerFamilies()}
                className="inline-flex items-center gap-1.5 rounded-lg border border-amber-300/45 bg-amber-400/15 hover:bg-amber-400/25 px-2.5 py-1 text-xs font-semibold text-amber-100 disabled:opacity-50 transition-colors"
              >
                <Sparkles size={12} />
                Smart Link Families ({smartLinkableServerFamilies.length})
              </button>
            )}
            {!matching && regularMods.length > 1 && (isAdvanced || serverLoadOrderAnalysis.totalMoves > 0 || serverLoadOrderAnalysis.outOfOrderDeps.length > 0 || serverLoadOrderAnalysis.missingDeps.length > 0 || serverLoadOrderAnalysis.disabledDeps.length > 0) && (
              <button
                type="button"
                disabled={busy || Boolean(reason)}
                onClick={() => setSortModalOpen(true)}
                className={
                  serverLoadOrderAnalysis.totalMoves > 0 || serverLoadOrderAnalysis.outOfOrderDeps.length > 0
                    ? "inline-flex items-center gap-1.5 rounded-lg border border-amber-300/45 bg-amber-400/15 hover:bg-amber-400/25 px-2.5 py-1 text-xs font-semibold text-amber-100 disabled:opacity-50 transition-colors"
                    : "inline-flex items-center gap-1.5 rounded-lg border border-white/10 bg-white/[.04] hover:bg-white/[.08] px-2.5 py-1 text-xs text-zinc-200 disabled:opacity-50 transition-colors"
                }
                title="Analyze dependencies and sort primary / main server files ahead of dependent mods (LOOT-style)"
              >
                <ArrowUpDown size={12} />
                Sort Load Order
                {serverLoadOrderAnalysis.totalMoves > 0 && (
                  <span className="rounded-full bg-amber-300/25 px-1.5 py-0.2 text-[10px] font-bold">
                    {serverLoadOrderAnalysis.totalMoves}
                  </span>
                )}
              </button>
            )}
            {isAdvanced && <MatchButton active={matching} toggle={()=>setMatching(!matching)}/>}
            <button className="inline-flex gap-1 items-center hover:text-white" disabled={busy} onClick={()=>setRevision(n=>n+1)}><RefreshCw size={12}/>Refresh mods</button>
          </div>
         </div>
         {matching ? mods?<FindMetadata key={sid} rows={mods} close={()=>setMatching(false)}/>:<p>Reading profile…</p> : (() => {
           const renderServerRow = (m: Mod, compact = false) => {
             const locked = !!reason;
             const src = sourceFor(m);
             const k = diskKey(m);
             const thisSib = k ? siblings.find((s) => s.key === k) : undefined;
             const inheritedMaster = !src.project && !src.repo && !src.page && thisSib
               ? findFamilyMasterOrigin({ currentMod: thisSib, localMods: siblings })
               : null;
             const effProject = src.project ?? inheritedMaster?.project ?? null;
             const author = authorFor(m) || inheritedMaster?.masterMod.author || "";
             const isSelfAuthor = isVerifiedSelfAuthor(author, verifiedAuthor.username, {
               nexusModId: effProject && effProject > 0 ? effProject : null,
               identity: verifiedAuthor,
             });
             const apiOwner = resolveApiAuthorOwner(author, {
               nexusModId: effProject && effProject > 0 ? effProject : null,
             });
             const ownerNote = apiOwner && author && apiOwner.owner.toLowerCase() !== author.toLowerCase()
               ? ` (API owner: ${apiOwner.owner})`
               : "";
             const cachedImg = cachedSnapshot(
               src.repo
                 ? { repo: src.repo, page: "", tag: src.saved?.tag }
                 : effProject
                   ? { project: effProject, file: src.file ?? undefined, page: "" }
                   : src.saved
             )?.image ?? null;
             const directPage = effProject && effProject > 0
               ? `https://www.nexusmods.com/runescapedragonwilds/mods/${effProject}`
               : src.repo
                 ? `https://github.com/${src.repo}`
                 : src.page || m.page;
             const boardInfo = buildModCommentsUrl({
               nexusModId: effProject && effProject > 0 ? effProject : null,
               githubRepo: src.repo || null,
               pageUrl: directPage || null,
             });
             const followingBoard = Boolean(boardInfo && followedBoards.some((b) => b.id === boardInfo.id));
             const hasUpdate = github.found.has(m.path);
             const serverScopeId = sid ? `server:${sid}` : "server";
             const restoredArchive = getRestoredArchiveInfo(autoUpdatePolicy, m.path, m.archivedVersion);
             const autoKeepUpdated = isModAutoUpdateEnabled(autoUpdatePolicy, serverScopeId, m.path, m.archivedVersion);
             return (
               <div
                 key={m.path}
                 {...itemMenu(m.name, [
                   ...roleActions(m),
                   { label: m.enabled ? "Disable" : "Enable", icon: Power, disabled: locked, run: () => manage(m, m.enabled ? "disable" : "enable") },
                   inheritedMaster && {
                     label: `Smart link to ${inheritedMaster.masterMod.name}`,
                     icon: Sparkles,
                     disabled: busy,
                     run: () => void smartLinkServerMod(m, inheritedMaster),
                   },
                   { label: "Update", icon: RefreshCw, disabled: locked || !!m.protected || !!m.stagedOnly, run: () => chooseUpdate(m) },
                   !m.protected && {
                     label: autoKeepUpdated ? "✓ Always keep updated" : "Always keep updated",
                     icon: RefreshCw,
                     run: () => setModAutoUpdate(m.path, !autoKeepUpdated),
                   },
                   !m.protected && {
                     label: restoredArchive
                       ? `Version Archives (Restored v${restoredArchive.version})…`
                       : "Version Archives / Revert…",
                     icon: ArchiveRestore,
                     disabled: locked,
                     run: () =>
                       setArchiveTarget({
                         modKey: m.path,
                         modName: m.name,
                         lane: m.lane,
                         path: m.path,
                         version: m.version ?? null,
                         manifestArchived: m.archivedVersion,
                       }),
                   },
                   !!directPage && {
                     label: "Open mod page",
                     icon: ExternalLink,
                     dividerBefore: true,
                     run: () => (m.page && destination ? openPage(m) : void openLink(directPage)),
                   },
                   !!boardInfo && {
                     label: "Comments / Posts",
                     icon: MessageSquare,
                     dividerBefore: !directPage,
                     run: () => void openLink(boardInfo.postsUrl),
                   },
                   !!boardInfo && {
                     label: followingBoard ? "Unfollow mod board" : "Follow mod board",
                     icon: followingBoard ? BellOff : Bell,
                     run: () =>
                       toggleFollowModBoard({
                         ...boardInfo,
                         name: m.name,
                         author: author || null,
                         isOwnMod: isSelfAuthor,
                       }),
                   },
                   ...fileActions(m.path).map((a, idx) => (idx === 0 ? { ...a, dividerBefore: true } : a)),
                   { label: "Uninstall…", icon: Trash2, danger: true, dividerBefore: true, disabled: locked || !!m.protected || !!m.master, run: () => manage(m, "uninstall") },
                 ])}
                 className={
                   "group relative isolate overflow-hidden flex flex-wrap items-center gap-2 px-2.5 py-2.5 transition-colors [&>*:not([data-banner-bg])]:relative [&>*:not([data-banner-bg])]:z-[1] " +
                   (restoredArchive
                     ? "bg-orange-500/[.10] ring-1 ring-inset ring-orange-400/55 hover:bg-orange-500/[.14]"
                     : hasUpdate
                       ? "bg-amber-400/[.06] ring-1 ring-inset ring-amber-400/35"
                       : "hover:bg-white/[.03]")
                 }
                 title={m.path}
               >
                 <ModBannerBackdrop modPath={m.path} project={effProject} imageUrl={cachedImg} variant="row" warm={hasUpdate} />
                 <Pick id={m.path} name={m.name} />
                 {thumbnails.enabled && <ModThumbnail modPath={m.path} project={effProject} imageUrl={cachedImg} alt={m.name} />}
                 <BundledMod lane={m.lane} folder={m.path} />
                 <div className="flex-1 min-w-36 flex flex-wrap items-center gap-x-2 gap-y-1">
                   <InspectName
                     info={installedInfo(m, "Server mod")}
                     style={restoredArchive ? "text-orange-200 font-medium" : "text-zinc-100 font-medium"}
                     loadOrder={loadOrder}
                     siblings={siblings}
                     onToggleMods={toggleServerRefs}
                     onUninstallMods={uninstallServerRefs}
                   />
                   {restoredArchive && (
                     <button
                       type="button"
                       onClick={(e) => {
                         e.stopPropagation();
                         setArchiveTarget({
                           modKey: m.path,
                           modName: m.name,
                           lane: m.lane,
                           path: m.path,
                           version: m.version ?? null,
                           manifestArchived: m.archivedVersion,
                         });
                       }}
                       title={`Restored archived version v${restoredArchive.version}${restoredArchive.restoredAt ? ` on ${formatModTimestamp(restoredArchive.restoredAt)}` : ""}`}
                       className="inline-flex items-center gap-1 rounded-md border border-orange-400/50 bg-orange-500/20 hover:bg-orange-500/30 px-1.5 py-0.5 text-[10px] font-semibold text-orange-200 shrink-0"
                     >
                       <ArchiveRestore size={10} />
                       Archived · v{restoredArchive.version.replace(/^v/i, "")}
                     </button>
                   )}
                   {isAdvanced && autoKeepUpdated && !restoredArchive && (
                     <span className="inline-flex items-center gap-0.5 rounded-md border border-emerald-400/30 bg-emerald-500/10 px-1.5 py-0.5 text-[9.5px] font-medium text-emerald-300 shrink-0">
                       Auto
                     </span>
                   )}
                   {isAdvanced && (
                     <ModDependencyBadges
                       modName={m.name}
                       info={serverLoadOrderAnalysis.byId.get(m.path)}
                       onOpenSort={() => setSortModalOpen(true)}
                     />
                   )}
                   {author && (
                     <span
                       className={"inline-flex items-center gap-1 text-[10px] max-w-[175px] " + (isSelfAuthor ? "text-emerald-300/90 font-medium" : "text-zinc-400/90")}
                       title={`By: ${author}${ownerNote}${isSelfAuthor ? " · Verified mod author (your Nexus Mods API account)" : directPage ? " · Linked source" : ""}`}
                     >
                       <span className="truncate">By: {author}</span>
                       <Fingerprint size={11} className={"shrink-0 " + (isSelfAuthor ? "text-emerald-400/90" : directPage ? "text-amber-300/80" : "text-zinc-500/80")} />
                     </span>
                   )}
                   {m.version && <span className="text-zinc-500 truncate">{m.version}</span>}
                   {m.managedId && <span className="text-[11px] text-zinc-400">{m.stagedOnly ? "Staged only" : "Profile"}</span>}
                   {categories.picker(key(m), m.name)}
                 </div>
                 {!compact && <LoaderPill lane={m.lane} />}
                 {boardInfo && (
                   <button
                     type="button"
                     onClick={(e) => {
                       e.stopPropagation();
                       void openLink(boardInfo.postsUrl);
                     }}
                     title={followingBoard ? `Open ${m.name} comments / posts (Following board)` : `Open ${m.name} comments / posts`}
                     aria-label={`Comments for ${m.name}`}
                     className={`relative p-1.5 rounded-md transition-colors shrink-0 ${followingBoard ? "text-amber-300 hover:bg-amber-400/15" : "text-zinc-500 hover:text-zinc-200 hover:bg-white/[.07]"}`}
                   >
                     <MessageSquare size={14} />
                     {followingBoard && <span className="absolute top-1 right-1 w-1.5 h-1.5 rounded-full bg-amber-400" />}
                   </button>
                 )}
                 <span title={m.enabled == null ? "Unlisted" : m.enabled ? "Enabled" : "Disabled"} className="inline-flex gap-1.5 items-center text-zinc-400">
                   <span className={"h-1.5 w-1.5 rounded-full " + (m.enabled ? "bg-emerald-300/80" : "bg-zinc-500")} />
                   <span className={compact ? "sr-only" : ""}>{m.enabled == null ? "Unlisted" : m.enabled ? "Enabled" : "Disabled"}</span>
                 </span>
                 <fieldset disabled={busy || st?.running} className="flex items-center gap-1.5 disabled:opacity-50">
                   <button className={btn} onClick={() => manage(m, m.enabled ? "disable" : "enable")}>{m.enabled ? "Disable" : "Enable"}</button>
                   {!compact && (
                     <button className={btn} disabled={locked || !!m.protected || !!m.stagedOnly} title={m.protected ? "Use the UE4SS installer for bundled mods" : undefined} onClick={() => chooseUpdate(m)}>
                       {hasUpdate ? "GitHub · Update " + github.found.get(m.path) : "Update"}
                     </button>
                   )}
                 </fieldset>
                 <MoreActions name={m.name} />
               </div>
             );
           };

           if (!mods) return <p>Reading profile…</p>;
           if (!visible.length && !layout.split) {
             return <p className="text-zinc-500 py-3">{mods.length ? "No other mods match these filters." : "No UE4SS, RuneSchema or PAK mods found in this profile."}</p>;
           }
           if (layout.split) {
             return (
               <Selection.Provider value={bulk.mode}>
                 <div className="grid gap-4 grid-cols-[repeat(auto-fit,minmax(min(100%,300px),1fr))]">
                   {serverLanes.map(({ lane, rows, filter: paneFilter }) => (
                     <LoaderPane key={lane} lane={lane} count={rows.length} tools={paneFilter.tools}>
                       <div className="rounded-xl border border-white/10 divide-y divide-white/5 bg-zinc-950/40 overflow-hidden">
                         {rows.map((m) => renderServerRow(m, true))}
                       </div>
                     </LoaderPane>
                   ))}
                 </div>
                 {serverOther.length > 0 && (
                   <div className="rounded-xl border border-white/10 divide-y divide-white/5 bg-zinc-950/40 overflow-hidden">
                     {serverOther.map((m) => renderServerRow(m, false))}
                   </div>
                 )}
               </Selection.Provider>
             );
           }
           if (layout.smart) {
             return (
               <Selection.Provider value={bulk.mode}>
                 <div className="max-h-[28rem] overflow-auto pr-0.5">
                   <SmartModGroupList
                     groups={serverSmartGroups}
                     showThumbnails={thumbnails.enabled}
                     busy={busy}
                     disabledReason={reason}
                     verifiedAuthor={verifiedAuthor}
                     autoExpand={Boolean(term)}
                     renderRow={(m) => renderServerRow(m, false)}
                     onToggleGroup={toggleServerModList}
                     onUninstallGroup={uninstallServerBundle}
                     onSmartLinkGroup={() => void smartLinkAllServerFamilies()}
                   />
                 </div>
               </Selection.Provider>
             );
           }
           return (
             <Selection.Provider value={bulk.mode}>
               <div className="max-h-96 overflow-auto rounded-xl border border-white/10 divide-y divide-white/5 bg-zinc-950/40">
                 {visible.map((m) => renderServerRow(m, false))}
               </div>
             </Selection.Provider>
           );
         })()}
       </>}
       {tab==="console"&&(
         <div className="space-y-2">
           <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-white/10 bg-black/35 px-3 py-2">
             <div className="flex items-center gap-2 min-w-0">
               <span
                 className={`h-2 w-2 rounded-full shrink-0 ${
                   showingInstall
                     ? "bg-amber-400 animate-pulse"
                     : st?.running
                       ? "bg-emerald-400"
                       : "bg-zinc-500"
                 }`}
               />
               <span className="font-medium text-zinc-200 truncate">
                 {showingInstall
                   ? `SteamCMD Active · ${steamcmd.phaseLabel}${percent !== undefined ? ` (${percent.toFixed(1)}%)` : ""}`
                   : st?.running
                     ? "Dedicated Server Console · Running"
                     : "SteamCMD & Server Console"}
               </span>
               <span className="text-[11px] text-zinc-500 shrink-0">
                 {liveLines.length} line{liveLines.length === 1 ? "" : "s"}
               </span>
             </div>
             <div className="flex items-center gap-1.5">
               <button
                 type="button"
                 disabled={liveLines.length === 0}
                 onClick={() => void copyConsoleLog()}
                 className="inline-flex items-center gap-1 rounded-md border border-white/10 bg-white/5 hover:bg-white/10 px-2 py-1 text-[11px] text-zinc-200 disabled:opacity-40"
               >
                 {copiedLog ? <Check size={12} className="text-emerald-300" /> : <Copy size={12} />}
                 {copiedLog ? "Copied" : "Copy log"}
               </button>
               <button
                 type="button"
                 onClick={() => setConsoleExpanded((v) => !v)}
                 className="inline-flex items-center gap-1 rounded-md border border-white/10 bg-white/5 hover:bg-white/10 px-2 py-1 text-[11px] text-zinc-200"
                 title={consoleExpanded ? "Compact console height" : "Expand console height"}
               >
                 {consoleExpanded ? <Minimize2 size={12} /> : <Maximize2 size={12} />}
                 {consoleExpanded ? "Compact" : "Expand"}
               </button>
             </div>
           </div>

           <div
             ref={consoleRef}
             className={`${consoleExpanded ? "h-[28rem]" : "h-72"} overflow-auto whitespace-pre-wrap break-words p-3 rounded-lg border border-white/10 bg-black/70 font-mono text-[11px] leading-relaxed space-y-0.5`}
           >
             {liveLines.length === 0 ? (
               <div className="text-zinc-500 space-y-1">
                 <p>Live SteamCMD installation progress and dedicated server console output appear here.</p>
                 <p className="text-[10.5px] text-zinc-500/80">
                   Click <strong className="text-zinc-300">Install / Update via SteamCMD</strong> to see step-by-step SteamCMD status, download progress (MB/GB), integrity validation, and any Steam warnings in real time.
                 </p>
               </div>
             ) : (
               liveLines.map((ln, idx) => {
                 const tone = classifyConsoleLine(ln);
                 const cls =
                   tone === "error"
                     ? "text-rose-300 font-medium"
                     : tone === "success"
                       ? "text-emerald-300 font-medium"
                       : tone === "sync"
                         ? "text-amber-300 font-medium"
                         : tone === "progress"
                           ? "text-sky-200"
                           : tone === "muted"
                             ? "text-zinc-500"
                             : "text-zinc-300";
                 return (
                   <div key={idx} className={cls}>
                     {ln}
                   </div>
                 );
               })
             )}
           </div>
         </div>
       )}
       {tab==="worlds"&&(st?.hasBinary?<ServerWorlds key={sid} world={current} locked={busy||!!st.running} pending={setPending}/>:<p>Install this server first.</p>)}
       {tab==="storage"&&<ServerStorage worldId={sid} key={sid} installed={!!st?.hasBinary} disabled={busy||!!st?.running} pending={setPending}/>}
       {tab==="settings"&&<HostSettings key={sid+String(!!st?.hasBinary)} world={current} installed={!!st?.hasBinary}
          locked={busy||!!st?.running} unlink={()=>act("unlink")} saved={refresh}/>}
     </div>
   </div>:<div className="rounded-xl border border-white/10 p-5 flex gap-3 items-center bg-white/[0.02]"><Server size={20} className="text-amber-300"/><div><p className="font-medium text-zinc-200">Already hosting?</p><p className="text-zinc-400 mt-1">Link the folder containing your server executable to keep your current saves and mods.</p></div></div>}
   <ModArchivesModal
     target={archiveTarget}
     onClose={() => setArchiveTarget(null)}
     onRestored={(res) => {
       setMessage(`Restored archived version v${res.version} of “${res.modName}” (${res.filesRestored} files). Marked orange in server load order.`);
       setRevision((n) => n + 1);
     }}
   />
   <SortLoadOrderModal
     open={sortModalOpen}
     title={current ? `Sort Server Load Order · ${current.name}` : "Sort Server Load Order"}
     analysis={serverLoadOrderAnalysis}
     busy={busy || Boolean(reason)}
     onClose={() => setSortModalOpen(false)}
     onApply={async (plans) => {
       if (!sid || reason) return;
       setPending("Sorting server load order…");
       setMessage("");
       try {
         for (const plan of plans) {
           await invoke("reorder_server_mods", {
             worldId: sid,
             lane: plan.lane,
             before: plan.beforeIds,
             after: plan.afterIds,
           });
         }
         setMessage(
           `Sorted server load order across ${plans.length} loader${plans.length === 1 ? "" : "s"} (${plans.reduce((s, p) => s + p.moves.length, 0)} position updates).`
         );
       } finally {
         setPending("");
         setRevision((n) => n + 1);
       }
     }}
     onEnableDependency={async (depPath) => {
       const targetMod = regularMods.find((m) => m.path === depPath);
       if (targetMod && !targetMod.enabled) {
         await manage(targetMod, "enable");
       }
     }}
   />
 </section>
}
