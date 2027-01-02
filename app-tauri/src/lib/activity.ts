import { invoke as native, type InvokeArgs, type InvokeOptions } from "@tauri-apps/api/core";
import type { DownloadProgressEvent, SyncProgressEvent } from "../types";

const operations:Record<string,string>={
  download_browser_file:"Download mod",download_and_inspect_nxm:"Nexus download",builder_download:"Download release",
  import_game_as_profile:"Import game folder",switch_and_deploy_profile:"Deploy profile",launch_installed:"Play as installed",
  inspect_mod_archive:"Inspect archive",commit_mod_install:"Stage mod",install_direct:"Install to game folder",install_server_mod:"Install server mod",
  remove_profile_mod:"Remove profile mod",manage_server_mod:"Change server mod",start_server_world:"Start server",stop_server_world:"Stop server",
  install_server_via_steamcmd:"SteamCMD install or update",create_quick_server:"Set up server",sync_world_to_earmarked_profile:"Sync profile",
  backup_save_file:"Back up save",create_save_backup:"Back up saves",restore_save_backup:"Restore save",create_vanilla_backup:"Back up game",restore_vanilla_backup:"Restore game",
  reorder_installed:"Save installed order",reorder_profile_mods:"Save load order",uninstall_installed:"Uninstall mod",delete_mod:"Delete staged mod",
  toggle_installed:"Change installed mod",set_profile_mod_enabled:"Change profile mod"
};
type Job={id:number;command:string;title:string;detail:string;state:"Running"|"Complete"|"Failed";time:number;percent?:number;path?:string;modId?:number;fileId?:number};
let jobs:Job[]=[],sequence=0;
let modNames=new Map<string,string>();
export function labelMods(mods:{id:string;name:string}[]){modNames=new Map(mods.map(m=>[m.id,m.name]))}
const listeners=new Set<()=>void>();
export const activity={
  subscribe(fn:()=>void){listeners.add(fn);return ()=>{listeners.delete(fn)}},
  read:()=>jobs,
  clear:()=>publish(jobs.filter(j=>j.state==="Running"))
};
function publish(next:Job[]){
  let ended=0;
  jobs=next.filter(j=>j.state==="Running"||++ended<=80);
  listeners.forEach(fn=>fn());
}
function patch(id:number,change:Partial<Job>){
  publish(jobs.map(j=>j.id===id?{...j,...change}:j));
}
export function reportProgress(p:DownloadProgressEvent|SyncProgressEvent){
  const job=jobs.find(j=>j.state==="Running"&&("worldName" in p?j.command==="sync_world_to_earmarked_profile":
    j.command==="download_and_inspect_nxm"||(j.command==="download_browser_file"&&j.fileId===p.fileId&&Math.abs(j.modId!)===Math.abs(p.modId))));
  if(!job)return;
  const percent=p.totalBytes?Math.min(100,Math.floor(100*p.downloadedBytes/p.totalBytes)):undefined;
  const detail="worldName" in p?p.worldName+" · "+p.stage:p.fileName;
  if(percent!==job.percent||detail!==job.detail)patch(job.id,{percent,detail});
}
// Session only. Never retain request objects, signed URLs, tokens or raw exceptions.
export async function invoke<T>(command:string,args?:InvokeArgs,options?:InvokeOptions):Promise<T>{
  if(!Object.hasOwn(operations,command))return native<T>(command,args,options);
  const data=(args||{}) as Record<string,unknown>;
  const id=++sequence,modId=Number(data.modId),fileId=Number(data.fileId);
  const title=command==="set_profile_mod_enabled"||command==="toggle_installed"?(data.enabled?"Enable mod":"Disable mod"):
    command==="switch_and_deploy_profile"&&data.launch?"Deploy and play":
    command==="backup_save_file"&&data.delete?(data.withoutBackup?"Delete save":"Back up and delete save"):
    command==="download_browser_file"?(modId<0?"CurseForge":"Nexus Mods")+" download":operations[command];
  const request=data.request as {name?:string}|undefined;
  const save=data.save as {name?:string}|undefined;
  const detail=command==="download_browser_file"?"Project "+Math.abs(modId)+" · File "+fileId:
    typeof data.modId==="string"?modNames.get(data.modId)||"":
    typeof data.path==="string"?data.path.split(/[\\/]/).pop()||"":
    request?.name||save?.name||"";
  publish([{id,command,title,detail,modId,fileId,state:"Running",time:Date.now()},...jobs]);
  try{
    const result=await native<T>(command,args,options);
    const record=result as {archiveName?:string;name?:string;profileName?:string}|null;
    const summary=record?.profileName||record?.name||record?.archiveName;
    patch(id,{state:"Complete",...(typeof summary==="string"?{detail:summary}:{}),
      path:command==="builder_download"&&typeof result==="string"?result:undefined});
    return result;
  }catch(e){
    patch(id,{state:"Failed",detail:"See the original task for details."});
    throw e;
  }
}
