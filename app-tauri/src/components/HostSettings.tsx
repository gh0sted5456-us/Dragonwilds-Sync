import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";
import { ProfileAccess } from "./ServerLink";
import { LoaderSettings } from "./LoaderSettings";
import { ServerSecurityPanel } from "./ServerSecurityPanel";
import { SaveBar } from "./SaveButton";
import { FolderOpen, Unlink } from "lucide-react";
import { api } from "../lib/tauri";
import type { ServerWorldRecord } from "../types";

type World = {name:string; mode:string|null; rules:string[]};
type Rules = {serverName:string;defaultWorld:string;ownerId:string;policy:string;serverGuid:string;hasPassword:boolean;worlds:World[];fields:Record<string,string>};
const input="block text-zinc-100 w-full min-w-0 mt-1.5 rounded-md bg-black/30 px-2.5 py-2 border border-white/10 focus:border-amber-300/50";
const button="inline-flex gap-2 items-center text-xs font-medium px-3 py-2 rounded-lg border border-white/10 hover:bg-white/5 disabled:opacity-50";
const heading="font-semibold text-[13px] text-zinc-200";
type Props={world:ServerWorldRecord; installed:boolean; locked:boolean; unlink:()=>void; saved:()=>Promise<void>};
export function HostSettings({world,installed,locked,unlink,saved}:Props) {
  const [draft,setDraft]=useState(world);
  const [original,setOriginal]=useState<Rules>();
  const [problem,setProblem]=useState("");
  const [rules,setRules]=useState<Rules>();
  const [password,setPassword]=useState<string|null>(null);
  const [external,setExternal]=useState<{path:string;world:World}>();
  const [mode,setMode]=useState("");
  const [saving,setSaving]=useState(false);
  const [notice,setNotice]=useState("");
  const [revision,reload]=useState(0);
  useEffect(()=>{
    let live=true;
    invoke<Rules>("host_settings",{worldId:world.id}).then(data=>{if(live){setRules(data);setOriginal(data)}}).catch(e=>{if(live)setNotice(String(e))});
    return ()=>{live=false};
  },[world.id,revision]);
  const choice=external?.world??rules?.worlds.find(w=>w.name===rules.defaultWorld);
  async function importWorld(){
    const path=await open({title:"Copy an existing Dragonwilds world",filters:[{name:"World save",extensions:["sav"]}]});
    if(typeof path!=="string")return;
    try {
      const source=await invoke<World>("inspect_host_world",{path});
      if(!source.mode)throw Error("Unrecognized world layout. Choose a Dragonwilds world save.");
      setExternal({path,world:source});setMode("");setNotice("");
    }catch(e){setProblem(String(e))}
  }
  async function save(){
    if(!rules||saving||locked)return;
    setProblem("");
    setSaving(true);setNotice("");
    try {
      const updated=installed ? await invoke<ServerWorldRecord>("save_host_settings",{world:draft,changes:{
        serverName:rules.serverName,defaultWorld:rules.defaultWorld,policy:rules.policy,ownerId:rules.ownerId,serverGuid:rules.serverGuid,
        password,fields:rules.fields,mode:mode||null,import:external?.path??null,
      }}) : await api.updateServerWorld(draft);
      setDraft(updated); setMode(""); setExternal(undefined);setPassword(null);reload(n=>n+1);
      setNotice(mode||external?"Created and selected a new world copy. The original is unchanged.":"Profile saved. Changes apply on the next start.");
      await saved();
    } catch(e){setProblem(String(e))} finally {setSaving(false)}
  }
  if(!rules)return <p role="status">{notice||"Reading this server’s settings…"}</p>;
  const dirty = !!mode || !!external || password !== null || JSON.stringify(original)!==JSON.stringify(rules) ||
    (["maxPlayers","modsEnabled","syncEnabled","gamePort","queryPort","restApiPort"] as const).some(k=>draft[k]!==world[k]);
  return <form onChange={()=>{setProblem("");setNotice("")}} onSubmit={e=>{e.preventDefault();if(dirty)void save()}}>
    <SaveBar dirty={dirty} saving={saving} error={problem} disabled={locked} type="submit" status={notice}>
      {mode||external?"Save profile & copy world":"Save profile"}
    </SaveBar>

    {locked && <p className="mb-4 text-zinc-400">Stop this server and wait for any updates to finish before making changes.</p>}
    <fieldset disabled={locked||saving} className="mt-3 text-zinc-400 space-y-4 disabled:opacity-65">
      <div className="grid grid-cols-2 gap-3">
        <label>In-game server name<input className={input} required disabled={!installed} maxLength={120} value={rules.serverName} onChange={e=>setRules({...rules,serverName:e.target.value})}/></label>
        <label>Player limit<input required className={input} type="number" min={1} max={128} value={draft.maxPlayers||""} onChange={e=>setDraft({...draft,maxPlayers:Number(e.target.value)})}/></label>
      </div>
      {installed ? <>
        <LoaderSettings key={world.profileId} profileId={world.profileId} name={world.name} server/>
        <h4 className={heading}>World</h4>
        <div className="grid grid-cols-2 gap-3">
          <label>Active world
            <select className={input} value={external?"external":rules.defaultWorld} onChange={e=>{setMode("");setExternal(undefined);setRules({...rules,defaultWorld:e.target.value})}}>
              {external&&<option value="external">Copy · {external.world.name}</option>}
              <option value="">Server default</option>
              {rules.defaultWorld && !rules.worlds.some(w=>w.name===rules.defaultWorld)&&<option>{rules.defaultWorld}</option>}
              {rules.worlds.map(w=><option key={w.name} value={w.name}>{w.name}</option>)}
            </select>
          </label>
          <label>World type
            <select className={input} disabled={!choice?.mode} value={mode} onChange={e=>setMode(e.target.value)}>
              <option value="">{choice?.mode??"Choose a saved world"}</option>
              {["Standard","Hard","Creative","Custom"].filter(n=>n!==choice?.mode).map(n=><option key={n} value={n}>{n} · new copy</option>)}
            </select>
          </label>
        </div>
        {!choice && <label className="block">Default world name<input className={input} placeholder="Server default" maxLength={100} value={rules.defaultWorld} onChange={e=>setRules({...rules,defaultWorld:e.target.value})}/></label>}
        <div className="flex items-center gap-3"><button type="button" className={button+" shrink-0"} onClick={importWorld}><FolderOpen size={13}/>Import world</button>
          <p>{external||mode?"Saving creates a separate copy and selects it for the next start.":!choice?"Import a world or start and stop the server once to create its first save.":"Changing type keeps the original save. Custom uses this world’s existing rules."}</p>
        </div>
        {!!choice?.rules.length&&<p>Rules found in save · {choice.rules.join(", ")}</p>}
        <h4 className={heading}>Access &amp; rules</h4>
        <div className="grid grid-cols-2 gap-3">
          <label>Who can join<select value={rules.policy} className={input} onChange={e=>setRules({...rules,policy:e.target.value})}>
            <option value="Crossplay">Crossplay</option><option value="SteamOnly">Steam only</option><option value="XboxOnly">Xbox only</option>
          </select></label>
          <label>Owner ID<input className={input} value={rules.ownerId} onChange={e=>setRules({...rules,ownerId:e.target.value})}/></label>
          <label>World password<input className={input} type="password" autoComplete="new-password" value={password??""} placeholder={rules.hasPassword?"Saved · leave blank to keep":"Optional"} onChange={e=>setPassword(e.target.value||null)}/></label>
          {rules.hasPassword&&<label className="self-center"><input type="checkbox" className="accent-amber-300 mr-2" checked={password===""} onChange={e=>setPassword(e.target.checked?"":null)}/>Remove password</label>}
          {Object.entries(rules.fields).map(([key,value])=><label key={key}>{key.replace(/([a-z])([A-Z])/g,"$1 $2")}
            {/^(true|false)$/i.test(value)?<select className={input} value={value.toLowerCase()} onChange={e=>setRules({...rules,fields:{...rules.fields,[key]:e.target.value==="true"?"True":"False"}})}><option value="true">On</option><option value="false">Off</option></select>:
            <input className={input} required type="number" step="any" value={value} onChange={e=>setRules({...rules,fields:{...rules.fields,[key]:e.target.value}})}/>}
          </label>)}
        </div>
      </>:<p>Install the server to configure its world and access rules.</p>}
      <div className="flex flex-wrap gap-4">
        <label><input type="checkbox" className="accent-amber-300 mr-2" checked={draft.modsEnabled} onChange={e=>setDraft({...draft,modsEnabled:e.target.checked})}/>Launch with mods</label>
        {!world.inherited&&<label><input type="checkbox" className="accent-amber-300 mr-2" checked={draft.syncEnabled} onChange={e=>setDraft({...draft,syncEnabled:e.target.checked})}/>Publish with file sync</label>}
      </div>
      {!world.inherited&&<ProfileAccess key={world.id} worldId={world.id} enabled={world.modsEnabled&&world.syncEnabled}/>}
      <ServerSecurityPanel />
      <details><summary className="cursor-pointer">Network ports &amp; identity</summary>
        {installed&&<label className="block mt-3">Server GUID<input className={input} placeholder="Generated by the server" value={rules.serverGuid} onChange={e=>setRules({...rules,serverGuid:e.target.value})}/></label>}
        <div className="grid grid-cols-3 gap-3 mt-3">{(["gamePort","queryPort","restApiPort"] as const).map((k,i)=><label key={k}>{["Game","Query","REST"][i]}
          <input className={input} required type="number" min={1} max={65535} value={draft[k]||""} onChange={e=>setDraft({...draft,[k]:Number(e.target.value)})}/></label>)}</div>
      </details>
      <div className="flex flex-wrap gap-3 items-center border-t border-white/10 pt-3"><button type="button" className={button} onClick={unlink}><Unlink size={13}/>Unlink</button>
      </div>
    </fieldset>
  </form>
}
