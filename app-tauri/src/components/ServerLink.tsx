import { invoke } from "@tauri-apps/api/core";
import { useEffect, useRef, useState } from "react";
import type { ProfileRecord } from "../types";
import { RefreshCw, Upload, Unplug } from "lucide-react";

type Status = { profileId: string | null; message: string; local: boolean };
type Candidate = { id: string; name: string; version: string };
const button="inline-flex items-center justify-center gap-1.5 rounded-lg px-3 py-2 border border-white/10 hover:bg-white/5 disabled:opacity-50";
const field="min-w-0 w-full border border-white/10 rounded-md bg-zinc-950 px-2.5 py-2";

export function ProfileAccess({worldId,enabled}:{worldId:string;enabled:boolean}){
  const [active,setActive]=useState(false);
  const [secret,setSecret]=useState("");
  const [error,setError]=useState("");
  const [busy,setBusy]=useState(false);
  const seqRef=useRef(0);
  const mountedRef=useRef(true);
  useEffect(()=>{
    mountedRef.current=true;
    return ()=>{mountedRef.current=false;++seqRef.current};
  },[]);
  async function change(action:"issue"|"status"|"revoke"){
    const seq=++seqRef.current;
    setBusy(true);
    setError("");
    try{
      const value=await invoke<string>("profile_token",{worldId,action});
      if(!mountedRef.current || seq!==seqRef.current)return;
      setActive(!!value);
      setSecret(action==="issue"?value:"");
    }catch(e){if(mountedRef.current && seq===seqRef.current)setError(String(e))}
    finally{if(mountedRef.current && seq===seqRef.current)setBusy(false)}
  }
  useEffect(()=>{
    setActive(false);
    setSecret("");
    setError("");
    void change("status");
  },[worldId]);
  return <details onToggle={e=>{if(!e.currentTarget.open)setSecret("")}}>
    <summary className="cursor-pointer">Profile admin token · {active?"Issued":"Off"}</summary>
    <div className="space-y-2 mt-2 text-zinc-400">
      <p>Only give this token to trusted mod administrators. It lets them add or update executable mods for this profile over HTTPS. Replacing or revoking it invalidates the old token.</p>
      {!enabled&&<p>Save the profile with mods and File Sync enabled to issue a token.</p>}
      <div className="flex gap-2">
        <button type="button" className={button} disabled={busy||!enabled} onClick={()=>void change("issue")}>{active?"Replace token":"Create token"}</button>
        {active&&<button type="button" className={button} disabled={busy} onClick={()=>void change("revoke")}>Revoke</button>}
      </div>
      {secret&&<><p className="text-amber-200">Copy now. Closing this section hides the token permanently.</p>
        <div className="flex gap-2"><input type="password" aria-label="New profile token" readOnly className={field} value={secret} onFocus={e=>e.target.select()}/>
        <button className={button} type="button" onClick={()=>navigator.clipboard.writeText(secret).then(()=>setSecret("")).catch(()=>setError("Select the token and press Ctrl+C."))}>Copy</button></div></>}
      {error&&<p role="alert">{error}</p>}
    </div>
  </details>
}

function Publisher({profiles,destination}:{profiles:ProfileRecord[];destination:string}){
  const sources=profiles.filter(p=>!p.isServerProfile);
  const [source,setSource]=useState("");
  const [mods,setMods]=useState<Candidate[]>([]);
  const [mod,setMod]=useState("");
  const [token,setToken]=useState("");
  const [busy,setBusy]=useState(false);
  const [note,setNote]=useState("");
  useEffect(()=>{
    setMods([]); setMod(""); setNote("");
    if(!source)return;
    let live=true;
    setBusy(true);
    invoke<Candidate[]>("publish_candidates",{profileId:source}).then(list=>{
      if(live){setMods(list); if(!list.length)setNote("No enabled server-compatible mods in this profile.")}
    }).catch(e=>{if(live)setNote(String(e))}).finally(()=>{if(live)setBusy(false)});
    return ()=>{live=false};
  },[source]);
  async function publish(){
    setBusy(true);setNote("Verifying and sending files…");
    try{
      await invoke("publish_mod",{destination,profileId:source,modId:mod,token});
      setNote("Staged on the server. Changes apply on the next deploy or launch.");
    }catch(e){setNote(String(e))}
    finally{setBusy(false);setToken("")}
  }
  return <details onToggle={e=>{if(!e.currentTarget.open)setToken("")}}>
    <summary className="cursor-pointer text-zinc-300">Publish a mod as profile admin</summary>
    <p className="my-2 text-zinc-400">Choose an enabled mod from a local profile. New mods and verified newer versions only. The token is used once.</p>
    <div className="grid sm:grid-cols-2 gap-2">
      <select aria-label="Source profile" className={field} disabled={busy} value={source} onChange={e=>setSource(e.target.value)}>
        <option value="">Choose local profile</option>
        {sources.map(p=><option key={p.id} value={p.id}>{p.name}</option>)}
      </select>
      <select aria-label="Mod to publish" className={field} disabled={busy||!mods.length} value={mod} onChange={e=>setMod(e.target.value)}>
        <option value="">Select a mod</option>
        {mods.map(m=><option key={m.id} value={m.id}>{m.name} · {m.version}</option>)}
      </select>
      <input type="password" autoComplete="off" aria-label="Profile admin token" placeholder="Profile admin token" className={field} value={token} onChange={e=>setToken(e.target.value)}/>
      <button type="button" disabled={busy||!mod||!token.trim()} className={button} onClick={()=>void publish()}><Upload size={13}/>Send to server</button>
    </div>
    {note&&<p role="status" className="mt-2 text-amber-200">{note}</p>}
  </details>
}

export function ServerLink({profiles,refreshing}:{profiles:ProfileRecord[];refreshing:boolean}){
  const [status,setStatus]=useState<Status>();
  const [message,setMessage]=useState("");
  const [pending,setPending]=useState(false);
  const id=status?.profileId;
  const profile=profiles.find(p=>p.id===id);
  useEffect(()=>{
    let cancelled=false;
    let timer:number|undefined;
    let inFlight=false;
    async function poll(force=false){
      if(cancelled||inFlight)return;
      if(!force && document.hidden){
        timer=window.setTimeout(()=>void poll(false),4000);
        return;
      }
      inFlight=true;
      try{
        const v=await invoke<Status>("follow_status");
        if(!cancelled)setStatus(v);
      }catch(e){
        if(!cancelled)setMessage(String(e));
      }finally{
        inFlight=false;
        if(!cancelled)timer=window.setTimeout(()=>void poll(false),4000);
      }
    }
    const onVisible=()=>{
      if(!document.hidden && !cancelled){
        window.clearTimeout(timer);
        void poll(true);
      }
    };
    document.addEventListener("visibilitychange",onVisible);
    void poll(true);
    return ()=>{
      cancelled=true;
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange",onVisible);
    };
  },[refreshing]);
  useEffect(()=>setMessage(""),[id]);
  async function action(cmd:"push"|"check"|"disconnect"){
    setPending(true);setMessage("");
    try{
      if(cmd==="push"){
        await invoke("push_followed_lan",{destination:id});
        setMessage("Push queued. Confirm on the server and check Local share for delivery status.");
      }else{
        await invoke("follow_control",{disconnect:cmd==="disconnect"});
        setStatus(await invoke<Status>("follow_status"));
      }
    }catch(e){setMessage(String(e))}
    finally{setPending(false)}
  }
  if(!id)return message?<p className="text-xs text-amber-200">{message}</p>:null;
  return <section className="rounded-xl border border-white/10 bg-zinc-900/50 p-4 space-y-3 text-xs">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div className="min-w-0">
        <h2 className="font-semibold text-sm text-zinc-100 break-all">{profile?.name||"Followed server"}</h2>
        <p className="text-zinc-400 break-all mt-1">{profile?.syncEndpoint}</p>
        <p className="mt-1 text-zinc-300 break-words" role="status">{status?.message}</p>
      </div>
      <div className="flex flex-wrap gap-2">
        <button className={button} disabled={pending||refreshing} onClick={()=>void action("check")}><RefreshCw size={13}/>Check now</button>
        <button className={button} disabled={pending||refreshing} onClick={()=>void action("disconnect")}><Unplug size={13}/>Disconnect</button>
      </div>
    </div>
    <p className="text-zinc-400">Updates stay in this profile until you deploy or launch. Disconnect keeps your last verified copy.</p>
    {status?.local&&<div className="flex flex-wrap items-center gap-3 border-t border-white/10 pt-3">
      <button className={button} disabled={pending} onClick={()=>void action("push")}><Upload size={13}/>Push local share</button>
      <p className="flex-1 min-w-52 text-zinc-400">Pair your gaming profile with this receiving server in Local share. The server reviews your mod list before transfer.</p>
    </div>}
    {message&&<p role="status" className="text-amber-200">{message}</p>}
    {profile?.syncEndpoint?.startsWith("https://")&&<Publisher key={id} profiles={profiles} destination={id}/>}
  </section>
}
