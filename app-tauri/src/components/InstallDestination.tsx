import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Server } from "lucide-react";
import { matchCandidates, serverCandidates, type ServerMod } from "../lib/modUpdates";
import { api } from "../lib/tauri";
import type { ArchiveInspection, InstallModRequest } from "../types";

export type ServerTarget = { worldId:string; expectedDir?:string; includeClient:boolean; checking?:boolean; updatePath?:string };
export type InstallAction = (req:InstallModRequest, target?:ServerTarget, deploy?:boolean)=>Promise<void>;

export function LoaderVariant({inspection, variant, change, server}: {
  inspection: ArchiveInspection; variant: string; change: (value: string) => void; server: boolean;
}) {
  const known = inspection.detectedStoreVariant;
  const signatures = inspection.hasUe4ssSignatures;
  return <div className="rounded-lg border border-white/10 bg-black/20 p-3 text-xs">
    <label className="flex flex-wrap items-center justify-between gap-2">
      <span className="font-medium text-zinc-200">{signatures ? "UE4SS signatures" : "UE4SS build"}</span>
      <select value={server ? "win64" : variant} onChange={e => change(e.target.value)}
        disabled={server || !!known} required
        className="min-w-0 max-w-full rounded-md border border-white/10 bg-zinc-950 px-2 py-1.5 text-zinc-100">
        {signatures ? <option value="" disabled>Choose a build</option> : <option value="universal">Universal</option>}
        <option value="win64">{server ? "Dedicated server" : "Steam / Epic"} · Win64</option>
        <option value="wingdk">Game Pass · WinGDK</option>
      </select>
    </label>
    {signatures && <p className="mt-2 text-zinc-400">
      {known || server ? "Sync keeps these signatures in the matching installation." : "Check the mod page for the supported build. Signatures are specific to each build."}
    </p>}
  </div>;
}

export function InstallDestination({inspection,target,change,busy,profileId,direct}:{
  direct?:boolean;
  inspection:ArchiveInspection;target?:ServerTarget;change:(target?:ServerTarget)=>void;busy:boolean;profileId:string|null
}){
  const [servers,setServers]=useState<{id:string;name:string;reason:string}[]>([]);
  const [profile,setProfile]=useState<{name:string;isServerProfile:boolean;syncEndpoint:string|null}>();
  const client = !direct && profile && !profile.isServerProfile ? profile.name : "";
  const [error,setError]=useState("");
  useEffect(()=>{
    let alive=true;
    Promise.all([api.listServerWorlds(),api.getServerStatuses(),api.listProfiles()]).then(([worlds,statuses,profiles])=>{
      if(!alive)return;
      setProfile(profiles.find(p=>p.id===profileId));
      setServers(worlds.map(w=>{
        const status=statuses.find(s=>s.worldId===w.id);
        return {id:w.id,name:w.name,reason:!status?.hasBinary?"Install server first":status.running?"Stop server first":!w.modsEnabled?"Mods disabled":""};
      }));
    }).catch(e=>{if(alive)setError(String(e))});
    return ()=>{alive=false};
  },[profileId]);
  const [existing,list]=useState<ServerMod[]>([]);
  useEffect(()=>{
    list([]);
    if(!target?.worldId)return;
    let active=true;
    invoke<typeof existing>("server_inventory",{worldId:target.worldId}).then(rows=>{
      if(!active)return;
      const candidates=serverCandidates(rows,inspection.suggestedLane).filter(m=>!m.protected&&!m.linked);
      list(rows.filter(row=>candidates.some(m=>m.id===row.path)));
      const matches=matchCandidates(inspection,candidates).filter(m=>m.exact&&!m.blocked);
      change({worldId:target.worldId,includeClient:false,checking:false,updatePath:matches.length===1?matches[0].id:undefined});
    }).catch(()=>{if(active){list([]);change(undefined);setError("Unable to check this server. Refresh Host and try again.")}});
    return ()=>{active=false}
  },[target?.worldId,inspection.contentRoot]);
  const role=inspection.identity?.runtimeRole;
  if(error)return <p className="text-xs text-rose-300">Host profiles unavailable · {error}</p>;
  if(!servers.length)return null;
  const blocked=role==="client"||inspection.detectedStoreVariant==="wingdk";
  return <fieldset disabled={busy} className="rounded-lg border border-white/10 bg-black/20 p-3 space-y-2 text-xs">
    <label className="flex items-center gap-2 text-zinc-300" htmlFor="install-host"><Server size={14}/>Install destination</label>
    <select id="install-host" disabled={blocked} className="w-full rounded-lg border border-white/10 px-2.5 py-2 bg-zinc-950 disabled:opacity-60"
      value={target?.worldId??""} onChange={e=>change(e.target.value?{worldId:e.target.value,includeClient:false,checking:true}:undefined)}>
      <option value="">{direct ? "Game folder" : profile?.isServerProfile && !profile.syncEndpoint ? "Stage for server" : "Client staging"}{!direct&&profile ? " · "+profile.name : ""}</option>
      <optgroup label="Dedicated servers">{servers.map(w=><option value={w.id} disabled={!!w.reason} key={w.id}>
        {w.name}{w.reason?" · "+w.reason:""}
      </option>)}</optgroup>
    </select>
    {blocked&&<p className="text-amber-200">This download is marked for the client or Game Pass.</p>}
    {target?.checking && <p>Checking installed server mods…</p>}
    {target&&!target.checking&&<>
      {!!existing.length&&<label className="block space-y-1">
        <span className="text-zinc-300">Server action</span>
        <select aria-label="Server action" className="block w-full rounded-lg border border-white/10 px-2.5 py-2 bg-zinc-950" value={target.updatePath??""}
          onChange={e=>change({...target,includeClient:false,updatePath:e.target.value||undefined})}>
          <option value="">Install a new mod</option>
          {existing.map(m=><option key={m.path} value={m.path}>Update · {m.name} {m.version}</option>)}
        </select>
      </label>}
      {!target.updatePath&&client&&role!=="server"&&inspection.suggestedLane!=="ue4ss_core"&&<label className="flex gap-2 items-center">
        <input type="checkbox" className="accent-amber-400" checked={target.includeClient}
          onChange={e=>change({...target,includeClient:e.target.checked})}/>Also stage for {client}
      </label>}
      {target.updatePath?<p className="text-amber-200">Replaces matching files on this server and keeps the current enabled state. Check custom settings after updating.</p>:<p className="leading-relaxed text-zinc-400">Installs directly into this server folder. Existing files are kept. Check that the mod and its dependencies support dedicated servers.</p>}
    </>}
  </fieldset>
}
