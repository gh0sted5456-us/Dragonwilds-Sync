import { useEffect, useState } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import { revealItemInDir } from "@tauri-apps/plugin-opener";
import { Archive, FolderOpen, RotateCcw } from "lucide-react";
import { invoke } from "../lib/activity";
import { confirm } from "./ConfirmationDialog";

type Storage={archiveDir:string;latest:string;beforeUpdate:boolean;build:string;engineLink:boolean;sharedFiles:number};
const btn="inline-flex items-center justify-center gap-2 rounded-lg border border-white/10 bg-white/5 px-3 py-2 hover:border-white/20 disabled:opacity-40";
export function ServerStorage({worldId,disabled,installed,pending}:{worldId:string;disabled:boolean;installed:boolean;pending:(s:string)=>void}){
 const [info,set]=useState<Storage>();
 const [feedback,notify]=useState("");
 const read=()=>invoke<Storage>("server_storage",{worldId,action:"status"});
 useEffect(()=>{let active=true;read().then(s=>{if(active)set(s)}).catch(e=>{if(active)notify(String(e))});return ()=>{active=false}},[worldId]);
 async function act(action:"folder"|"auto"|"snapshot"|"restore"){
   if(!info||disabled)return;
   pending("Preparing server storage…");notify("");
   try{
     const choose=(title:string)=>open({directory:true,multiple:false,title});
     if(action==="restore"){
       const archive=await choose("Choose the snapshot folder containing files.json");
       if(!archive)return;
       const path=await choose("Choose a parent folder for a new server copy");
       if(!path)return;
       if(!await confirm("Restore a separate copy of this snapshot? Only use your own trusted snapshots. Review ports and passwords before starting the restored server.",{title:"Restore server copy",okLabel:"Restore copy"}))return;
       pending("Verifying snapshot and restoring files…");
       const {restored}=await invoke<{restored:string}>("server_storage",{worldId,action,path,archive});
       notify("Restored to "+restored+". Use Link folder in Host to add this copy.");
       return;
     }
     const path=action==="folder"?await choose("Choose a private server archive folder"):null;
     if(action==="folder"&&!path)return;
     if(action==="snapshot")pending("Copying server files and verifying checksums…");
     const updated=await invoke<Storage>("server_storage",{worldId,action:action==="snapshot"?action:"configure",path,automatic:action==="auto"?!info.beforeUpdate:null});
     set(updated);
     notify(action==="snapshot"?"Snapshot verified.":"Storage preferences saved.");
   }catch(e){notify(String(e))}finally{pending("")}
 }
 return <section className="space-y-4 text-xs">
   <div className="space-y-2 rounded-xl border border-white/10 bg-black/20 p-4">
     <h3 className="font-semibold">Server files</h3>
     <p className="text-zinc-300">{info?.build?"Steam build "+info.build+" · "+(info.engineLink?"Shared Engine":"Private Engine")+" · "+info.sharedFiles+" shared package files":"No build verified by Sync yet."}</p>
     <p className="text-zinc-400">SteamCMD validates a separate download. Profiles in the same folder can share the Engine and base packages. Each keeps its own settings, mods and worlds.</p>
   </div>
   <div className="space-y-3 rounded-xl border border-white/10 bg-black/20 p-4">
     <h3 className="font-semibold">Server snapshots</h3>
     <p className="leading-5 text-zinc-400">Keep a self-contained copy of the installed server, including its executable, PAKs, deployed mods, settings and saves. Store it privately. It may include passwords. Allow space for a full copy.</p>
     <fieldset disabled={disabled||!info} className="space-y-3 disabled:opacity-60">
       <div className="flex flex-wrap items-center gap-3"><button className={btn} onClick={()=>act("folder")}><FolderOpen size={14}/>Choose folder</button><span className="break-all text-zinc-400">{info?.archiveDir||"No archive folder selected"}</span></div>
       <label className="flex items-center gap-2"><input type="checkbox" className="accent-amber-300" disabled={!info?.archiveDir} checked={!!info?.beforeUpdate} onChange={()=>act("auto")}/>Create and verify a snapshot before each update</label>
       <div className="flex flex-wrap gap-2">
         <button className={btn} disabled={!installed||!info?.archiveDir} onClick={()=>act("snapshot")}><Archive size={14}/>Snapshot now</button>
         <button className={btn} onClick={()=>act("restore")}><RotateCcw size={14}/>Restore as new copy</button>
         {info?.latest&&<button className={btn} title={info.latest} onClick={()=>revealItemInDir(info.latest).catch(e=>notify(String(e)))}>Show latest snapshot</button>}
       </div>
     </fieldset>
     {disabled&&<p className="text-zinc-400">Storage changes require a stopped, idle server.</p>}
   </div>
   {feedback&&<p role="status" className="break-all text-amber-100">{feedback}</p>}
 </section>
}
