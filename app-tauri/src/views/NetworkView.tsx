import { useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useTauriEvent } from "../lib/useTauriEvent";
import { Check, Copy, Eye, EyeOff, Layers, Loader2, Monitor, Network, RefreshCw, Server, ShieldCheck, Wifi } from "lucide-react";
import { Connections, RoomBrowser, type Room, type Peer } from "../components/RoomBrowser";
import { useItemMenu } from "../components/ItemMenu";
import { BundledMod } from "../components/BundledMod";
import { ServerLoaders } from "../components/LoaderSetup";
import { api, formatBytes } from "../lib/tauri";
import { LANE_LABELS, type GamePlatform, type ModLane, type ProfileRecord, type ServerWorldRecord } from "../types";

type Incoming={id:string;ip:string;name:string;path:string;replacements:number;
  mods:{name:string;version:string;folder:string;enabled:boolean;lane:ModLane;files:number;bytes:number}[]};
type JoinRequest={id:string;ip:string;name:string;role:string};
type Status = {
  incoming?:Incoming;
  joinRequest?:JoinRequest;
  receiver:boolean; pushStatus:string; udpPort?:number; tcpPort?:number;
  enabled: boolean; profileId: string | null; server: boolean; group: string; revision: string;
  message: string; error: string; conflicts: string[]; excluded: number; peers: Peer[]; localIps?:string[]; creator?:boolean;
  lastSync: string | null; received: number; changes: number; busy: boolean;
  mods: { folder:string; serverReady:boolean; name: string; lane: ModLane; version: string; enabled: boolean; bytes: number; files: number }[];
};

export function useNetworkShare(visible: boolean) {
  const [status, setStatus] = useState<Status>();
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  const pendingRef = useRef(false);
  pendingRef.current = pending;
  const sequence = useRef(0);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; ++sequence.current; };
  }, []);

  const check = useCallback(async () => {
    if (pendingRef.current) return;
    const ticket = ++sequence.current;
    try {
      const s = await invoke<Status>("network_status");
      if (mounted.current && ticket === sequence.current) setStatus(s);
    } catch (e) {
      if (mounted.current && ticket === sequence.current) setError(String(e));
    }
  }, []);

  useTauriEvent("network-review-changed", () => {
    if (!pendingRef.current) void check();
  });

  useEffect(() => {
    if (pending) return;
    let cancelled = false;
    let timer: number | undefined;
    let inFlight = false;
    async function poll(force = false) {
      if (cancelled || inFlight || pendingRef.current) return;
      if (!force && document.hidden) {
        if (visible) timer = window.setTimeout(() => void poll(false), 1800);
        return;
      }
      inFlight = true;
      try {
        await check();
      } finally {
        inFlight = false;
        if (!cancelled && visible) {
          timer = window.setTimeout(() => void poll(false), 1800);
        }
      }
    }
    const onVisible = () => {
      if (!document.hidden && visible && !cancelled) {
        window.clearTimeout(timer);
        void poll(true);
      }
    };
    if (visible) document.addEventListener("visibilitychange", onVisible);
    void poll(true);
    return () => {
      cancelled = true;
      ++sequence.current;
      window.clearTimeout(timer);
      if (visible) document.removeEventListener("visibilitychange", onVisible);
    };
  }, [visible, pending, check]);

  async function control(action:string, options:Record<string,unknown>={}) {
    setPending(true);
    setError("");
    try {
      const next=await invoke<Status>("network_control",{ action, ...options });
      setStatus(next);
      return next;
    } catch (e) { setError(String(e)); }
    finally { setPending(false); }
  }
  return { status, pending, control, error, setError };
}

type Share=ReturnType<typeof useNetworkShare>;
const card="rounded-xl border border-white/10 bg-zinc-900/65 p-4 space-y-3";
const input="w-full min-w-0 rounded-lg border border-white/10 bg-black/30 px-3 py-2 text-sm text-zinc-100";
const button="inline-flex items-center justify-center gap-2 rounded-lg border border-white/10 bg-white/[.035] px-3 py-2 text-xs font-medium text-zinc-200 hover:bg-white/[.08] disabled:opacity-40";
const primary="inline-flex items-center justify-center gap-2 rounded-lg border border-amber-300/25 bg-amber-400/10 px-3 py-2 text-xs font-medium text-amber-200 hover:bg-amber-400/15 disabled:opacity-40";

export function ServerPushReview({share}:{share:Share}){
  const request=share.status?.incoming;
  const joinReq=share.status?.joinRequest;
  const dialog=useRef<HTMLDialogElement>(null);
  const joinDialog=useRef<HTMLDialogElement>(null);
  useEffect(()=>{
    const node=dialog.current;
    if(!node||!request)return;
    node.showModal();
    return ()=>node.close();
  },[request?.id]);
  useEffect(()=>{
    const node=joinDialog.current;
    if(!node||!joinReq||request)return;
    node.showModal();
    return ()=>node.close();
  },[joinReq?.id,request]);
  if(request){
    const respond=(approved:boolean)=>void share.control(approved?"approve":"decline",{requestId:request.id});
    return <dialog aria-label="Review incoming mods" ref={dialog} onCancel={e=>{e.preventDefault();if(!share.pending)respond(false)}}
      className="m-auto w-[min(92vw,580px)] rounded-2xl border border-white/10 bg-zinc-950 p-5 text-sm text-zinc-100 backdrop:bg-black/75">
      <h2 className="text-lg font-semibold">Accept mods from {request.ip}?</h2>
      <p className="my-2 font-medium text-amber-200">{request.name} · {request.mods.length} mods · {formatBytes(request.mods.reduce((sum,m)=>sum+m.bytes,0))}</p>
      <p className="break-all text-xs text-zinc-400">{request.path}</p>
      <ol className="my-4 max-h-[35vh] divide-y divide-white/10 overflow-auto text-xs">
        {request.mods.map(m=><li className="flex items-center gap-2 py-2" key={m.lane+"/"+m.folder}>
          <div className="min-w-0 flex-1 break-words">{m.name} {m.version}<p className="text-zinc-400">{m.folder} · {LANE_LABELS[m.lane]} · {m.files} files</p></div>
          <span className="text-zinc-400">{m.enabled?"Enabled":"Disabled"} · {formatBytes(m.bytes)}</span>
        </li>)}
      </ol>
      <p className="mb-3 text-xs leading-relaxed text-zinc-300">Stage this list, including load order and enabled states. {request.replacements} matching entries can be replaced, including older versions. Other mods stay in place. Only accept trusted scripts and DLLs. Deploy separately when the server is stopped.</p>
      {share.error&&<p role="alert" className="text-rose-300">{share.error}</p>}
      <div className="flex items-center justify-end gap-2"><span className="mr-auto text-xs text-zinc-400">Expires after 2 minutes</span>
        <button disabled={share.pending} className={button} onClick={()=>respond(false)}>Decline</button>
        <button disabled={share.pending} className={primary} onClick={()=>respond(true)}>Accept &amp; stage</button>
      </div>
    </dialog>;
  }
  if(!joinReq)return null;
  const respondJoin=(approved:boolean)=>void share.control(approved?"approve_join":"decline_join",{requestId:joinReq.id});
  return <dialog aria-label="Allow LAN computer to connect" ref={joinDialog} onCancel={e=>{e.preventDefault();if(!share.pending)respondJoin(false)}}
    className="m-auto w-[min(92vw,480px)] rounded-2xl border border-amber-300/20 bg-zinc-950 p-5 text-sm text-zinc-100 backdrop:bg-black/75">
    <div className="flex items-center gap-2.5">
      <Wifi size={18} className="text-amber-300 shrink-0"/>
      <h2 className="text-lg font-semibold">Allow {joinReq.name} to connect?</h2>
    </div>
    <p className="mt-2 font-mono text-xs text-amber-200">
      {joinReq.ip} · {joinReq.role==="server"?"Dedicated Server":"Gaming PC"}
    </p>
    <p className="my-3 text-xs leading-relaxed text-zinc-300">
      This computer on your local network wants to connect to your LAN share (no pairing code required). Only allow computers you trust to exchange mods.
    </p>
    {share.error&&<p role="alert" className="mb-2 text-xs text-rose-300">{share.error}</p>}
    <div className="flex items-center justify-end gap-2">
      <span className="mr-auto text-xs text-zinc-400">Expires after 60 seconds</span>
      <button disabled={share.pending} className={button} onClick={()=>respondJoin(false)}>Decline</button>
      <button disabled={share.pending} className={primary} onClick={()=>respondJoin(true)}>Allow &amp; Connect</button>
    </div>
  </dialog>;
}

export function ShareSettings({share,open}:{share:Share; open:()=>void}) {
  const {status,pending,control,error}=share;
  return <div className="space-y-3 border-t border-white/10 pt-4 text-xs">
    <label className="flex items-center gap-4">
      <span className="flex-1">
        <strong className="mb-1 flex items-center gap-2 text-sm"><Network size={16}/> Local network share</strong>
        <span className="text-zinc-400">Show Local share in navigation. Only a paired mod profile can exchange files.
          Switching this off immediately stops sharing and keeps the pairing.</span>
      </span>
      <input type="checkbox" aria-label="Local network share" className="size-4 accent-amber-400"
        checked={!!status?.enabled} disabled={!status||pending}
        onChange={e=>void control(e.target.checked?"enable":"disable")}/>
    </label>
    {error && <p role="alert" className="text-rose-300">{error}</p>}
    {status?.enabled && <button type="button" className={primary} onClick={open}>
      {status.profileId ? "Manage network profile" : "Set up network profile"}
    </button>}
  </div>;
}

export function NetworkView({share,profiles,platform,refresh,openProfile,personal,serverOnly=false,openHost,external,gameDir}:{
  gameDir?:string;
  serverOnly?:boolean;openHost?:()=>void;external?:()=>void;
  personal?:()=>void;
  share:Share;profiles:ProfileRecord[];platform:GamePlatform;refresh:()=>Promise<void>;openProfile:(id:string)=>void;
}) {
  const itemMenu = useItemMenu();
  const {status:s,control,error,setError,pending}=share;
  const [servers,setServers]=useState<ServerWorldRecord[]>([]);
  const [joining,setJoining]=useState(false);
  const [server,setServer]=useState(serverOnly);
  const [id,setId]=useState("");
  const [name,setName]=useState("Network mods");
  const [code,setCode]=useState("");
  const [invite,setInvite]=useState("");
  const [copied,setCopied]=useState(false);
  const [trusted,setTrusted]=useState(false);
  const [creating,setCreating]=useState(false);
  const [leaving,setLeaving]=useState(false);
  const [address,setAddress]=useState("");
  const [room,setRoom]=useState<Room>();
  const [editing,setEditing]=useState(false);
  const [destination,chooseServer]=useState("");
  const [receiveId,setReceiveId]=useState("");
  const [acceptFiles,setAcceptFiles]=useState(false);
  const [deploying,setDeploying]=useState(false);
  const [deployment,setDeployment]=useState<{revision:string;count:number}>();
  const [preview,setPreview]=useState(false);
  const [useCode,setUseCode]=useState(false);
  const [waitingHost,setWaitingHost]=useState(false);
  useEffect(()=>{setDeployment(undefined);setPreview(false)},[s?.profileId]);
  useEffect(()=>{
    if (server||s?.server||serverOnly||profiles.some(p=>p.isServerProfile&&!p.syncEndpoint))
      void api.listServerWorlds().then(setServers).catch(e=>setError(String(e)));
  },[server,s?.server,serverOnly,profiles,setError]);
  useEffect(()=>{
    if (!invite) return;
    const timer=window.setTimeout(()=>setInvite(""),60000);
    return ()=>window.clearTimeout(timer);
  },[invite]);
  if (!s?.enabled) {
    return <div className="mx-auto max-w-3xl space-y-4 py-6">
      <section className={card+" p-6 space-y-4"}>
        <div className="flex items-center gap-3">
          <div className="grid size-10 place-items-center rounded-xl bg-amber-400/10 border border-amber-300/25 text-amber-200"><Wifi size={20}/></div>
          <div>
            <h1 className="text-lg font-semibold">Local LAN Share</h1>
            <p className="text-xs text-zinc-400">Connect gaming PCs and dedicated servers on your home network — no pairing code required.</p>
          </div>
        </div>
        <div className="grid gap-3 sm:grid-cols-2 text-xs text-zinc-300">
          <div className="rounded-lg border border-white/10 bg-black/20 p-3 space-y-1">
            <strong className="flex items-center gap-1.5 text-zinc-100"><Monitor size={14} className="text-amber-200"/>Co-op PCs</strong>
            <p className="text-zinc-400">Start sharing on one PC, click Connect on the other, and tap Allow. Mods stay synced automatically.</p>
          </div>
          <div className="rounded-lg border border-white/10 bg-black/20 p-3 space-y-1">
            <strong className="flex items-center gap-1.5 text-zinc-100"><Server size={14} className="text-amber-200"/>Gaming PC ↔ Dedicated Server</strong>
            <p className="text-zinc-400">Start sharing on the server, connect from your gaming PC with 1 click, and push server-compatible mods straight over LAN.</p>
          </div>
        </div>
        {error && <p role="alert" className="text-xs text-rose-300">{error}</p>}
        <div className="flex flex-wrap items-center gap-3 pt-1">
          <button type="button" className={primary} disabled={!s||pending} onClick={()=>void control("enable")}>
            <Wifi size={14}/>{pending?"Starting…":"Turn on Local LAN Share"}
          </button>
          {external && <button type="button" className={button} onClick={external}>Outside this LAN? Join &amp; Sync</button>}
        </div>
      </section>
    </div>;
  }
  const profile=profiles.find(p=>p.id===s.profileId);
  const setup=!s.profileId||editing;
  const receivers=servers.filter(w=>w.modsEnabled);
  const available=server
    ? receivers.map(w=>({id:w.profileId,name:w.name}))
    : profiles.filter(p=>!p.syncEndpoint&&!p.isServerProfile);
  const selectedServer=servers.find(w=>w.profileId===(setup?id:s.profileId));
  const eligible=s.mods.filter(m=>m.serverReady);
  const targets=s.peers.filter(p=>p.server);
  const target=targets.length===1?targets[0].ip:targets.find(p=>p.ip===destination)?.ip;
  const pairedError=error||(!setup?s.error:"");
  const sharedMenu=(mod:Status["mods"][number])=>itemMenu(mod.name, [
    !!profile && {label:"Open profile",icon:Layers,run:()=>openProfile(profile.id)},
    {label:"Copy mod name & version",icon:Copy,run:()=>navigator.clipboard.writeText((mod.name+" "+mod.version).trim()).catch(e=>setError(String(e)))},
    {label:"Copy folder name",icon:Copy,run:()=>navigator.clipboard.writeText(mod.folder).catch(e=>setError(String(e)))},
  ]);
  function pickDefaultProfile(forServer: boolean){
    if(forServer){
      const list=servers.filter(w=>w.modsEnabled);
      return list.length===1?list[0].profileId:"";
    }
    const local=profiles.filter(p=>!p.syncEndpoint&&!p.isServerProfile);
    const active=local.find(p=>p.isActive)??local[0];
    return active?.id??"";
  }
  async function deploy(){
    if(!selectedServer||!s?.receiver)return;
    setDeploying(true);setError("");setDeployment(undefined);
    try{
      const count=await invoke<number>("deploy_network_server",{worldId:selectedServer.id,revision:s.revision});
      setDeployment({revision:s.revision,count});
    }catch(e){setError(String(e))}
    finally{setDeploying(false)}
  }
  async function reveal(){
    setCopied(false);
    try { setInvite(await invoke<string>("network_invite")); }
    catch (e){ setError(String(e)); }
  }
  function setupLobby(join:boolean,target?:Room){
    const nextServer=serverOnly?true:server;
    setEditing(true);setJoining(join);setRoom(target);setAddress(target?.ip??"");
    setCode("");setUseCode(join&&!target);setTrusted(false);setError("");setInvite("");
    setId(pickDefaultProfile(nextServer));setLeaving(false);setAcceptFiles(false);setReceiveId("");
    if(serverOnly)setServer(true);
  }
  async function receive(){
    if(!s?.profileId||!acceptFiles||!receiveId||s.busy||pending)return;
    const next=await control("receive",{profileId:receiveId,replaceGroup:s.group});
    if(next?.receiver){setAcceptFiles(false);setReceiveId("");setInvite("");await refresh()}
  }
  async function reconnect(target?:Room){
    setCreating(true);setError("");
    try{
      const endpoint=await invoke("verify_room",{address:target?.ip??address.trim(),room:target??null,code:null});
      await control("sync",{endpoint});
      setAddress("");
    }catch(e){setError(String(e))}finally{setCreating(false)}
  }
  async function connect(){
    if (!s || !trusted || pending || creating || (server && !id)) return;
    setCreating(true);
    setError("");
    try {
      const zeroCodeLan = joining && !!room && !useCode;
      if (joining && !zeroCodeLan && !/^DW1-[A-Za-z0-9_-]{43}$/.test(code.trim())) {
        setError("Paste the complete pairing code from the other computer, or select a discovered LAN room above to connect without a code.");
        return;
      }
      let profileId=id;
      if(!server&&id==="@game"&&gameDir){
        const imported=await api.importGameAsProfile({gameDir,platform,profileName:"LAN · "+new Date().toISOString().slice(0,19).replaceAll(":","-"),
          importMods:true,keepLoaders:true,importSaves:false,importEngineIni:false,convertToManagedJunctions:false});
        profileId=imported.profile.id;
        setId(profileId);
        await refresh();
      }else if (!server && !profileId) {
        const created=await api.createProfile(name.trim(),"Local network profile",false,null,platform);
        profileId=created.id;
        setId(profileId);
        await refresh();
      }
      if (zeroCodeLan && room) {
        setWaitingHost(true);
        try {
          const next = await invoke<Status>("join_lan_room", {
            room,
            profileId,
            server,
            receiver: server,
            ...(s.profileId ? { replaceGroup: s.group } : {}),
          });
          if (next?.profileId) {
            setEditing(false);setCode("");setUseCode(false);setTrusted(false);setAddress("");setRoom(undefined);
            await control("sync");
          }
        } finally {
          setWaitingHost(false);
        }
        return;
      }
      const endpoint=joining&&address.trim()
        ?await invoke("verify_room",{address:address.trim(),room:room??null,code:code.trim()})
        :undefined;
      const next=await control(joining?"join":"create",{profileId,server,receiver:server,...(s.profileId?{replaceGroup:s.group}:{}),code:joining?code.trim():null,...(endpoint?{endpoint}:{})});
      if (next?.profileId) {
        setEditing(false);setCode("");setUseCode(false);setTrusted(false);setAddress("");setRoom(undefined);
      }
    } catch(e){ setError(String(e)); }
    finally { setCreating(false); }
  }
  return <div className="mx-auto max-w-5xl space-y-4 pb-5">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div><h1 className="text-xl font-semibold">Local LAN Share</h1>
        <p className="mt-1 text-xs text-zinc-400">Sync mods directly between PCs and dedicated servers on your LAN — no pairing codes needed.</p>
      </div>
      <div className="flex flex-wrap gap-2">
        <button type="button" disabled={pending||creating||s.busy} aria-pressed={setup&&!joining}
          className={(setup&&!joining)||!setup?primary:button} onClick={()=>setupLobby(false)}>Start sharing</button>
        <button type="button" disabled={pending||creating||s.busy} aria-pressed={setup&&joining}
          className={setup&&joining?primary:button} onClick={()=>setupLobby(true)}>Join with code</button>
      </div>
    </div>
    <div className="flex flex-wrap items-center gap-3 text-xs text-zinc-400">
      {external&&<button className="text-amber-200 hover:underline" onClick={external}>Outside this LAN? Join &amp; Sync →</button>}
      {personal&&<button className="ml-auto hover:text-white" onClick={personal}>Sync Profile · .sync</button>}
      {!setup && <button className={button} disabled={s.busy||pending} onClick={()=>void control("sync")}>
        <RefreshCw size={14} className={s.busy?"animate-spin":""}/>{s.busy?"Checking…":"Sync now"}</button>}
    </div>
    {pairedError && <p role="alert" className="break-words rounded-lg border border-rose-400/20 bg-rose-400/5 p-3 text-xs text-rose-200">{pairedError}</p>}
    <RoomBrowser group={s.profileId?s.group:undefined} peers={s.peers} busy={pending||creating}
      choose={r=>{if(s.profileId&&r.group===s.group)void reconnect(r);else setupLobby(true,r)}}/>
    {setup ? <div className="grid items-start gap-4 md:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)]">
      <section className={card}>
        <div className="flex items-center justify-between">
          <h2 className="flex items-center gap-2 font-semibold"><Layers size={17} className="text-amber-200"/>
            {joining?(room&&!useCode?"Connect on LAN (no code)":"Join with pairing code"):"Start sharing on this LAN"}</h2>
          {s.profileId&&<button className={button} disabled={pending||creating} onClick={()=>{setEditing(false);setCode("");setUseCode(false);setAddress("");setRoom(undefined);setError("")}}>Cancel</button>}
        </div>
        {joining && room && !useCode && <div className="rounded-lg border border-amber-300/25 bg-amber-400/[.06] p-3 text-xs space-y-1">
          <p className="font-medium text-amber-100">
            Selected LAN host · <span className="font-mono">{room.ip}</span> ({room.role==="server"?"Dedicated server":"Co-op host"})
          </p>
          <p className="text-zinc-300">No code needed — click <strong>Connect on LAN</strong> below, then click <strong>Allow</strong> on the host PC.</p>
          <button type="button" className="text-zinc-400 underline hover:text-zinc-200" onClick={()=>setUseCode(true)}>Use a pairing code instead</button>
        </div>}
        {joining && (!room || useCode) && <>
          <label className="block text-xs text-zinc-300">{room?"Selected host · #"+room.group.slice(0,6):"Host IP (optional)"}
            <input aria-label="Host IP" className={input+" mt-1"} placeholder="Local IPv4 address" value={address} disabled={creating||pending}
              onChange={e=>{setAddress(e.target.value);setRoom(undefined);setTrusted(false)}}/>
          </label>
          <label className="block text-xs text-zinc-300">Pairing code
            <input type="password" disabled={creating||pending} autoComplete="off" className={input+" mt-1"} value={code} onChange={e=>{setCode(e.target.value);setTrusted(false)}} placeholder="Paste the DW1- code from another computer"/>
          </label>
          {room && <button type="button" className="text-xs text-amber-200 hover:underline" onClick={()=>setUseCode(false)}>← Connect to {room.ip} without a code instead</button>}
        </>}
        <fieldset className="space-y-2" disabled={pending||creating}>
          <legend className="text-xs text-zinc-400">This computer’s role</legend>
          <div className="grid grid-cols-2 gap-2 text-xs">
            {(["Co-op","Dedicated Server"] as const).map(mode=>{
              const dedicated=mode==="Dedicated Server";
              const active=server===dedicated;
              return <button key={mode} type="button" aria-pressed={active}
                onClick={()=>{
                  if (server===dedicated) return;
                  setServer(dedicated);
                  setId(pickDefaultProfile(dedicated)); setTrusted(false); setError("");
                }}
                className={"flex items-center gap-2 rounded-lg border px-3 py-2.5 text-left font-medium transition-colors " +
                  (active ? "border-amber-300/40 bg-amber-400/10 text-amber-100" : "border-white/10 bg-black/20 text-zinc-300 hover:bg-white/5")}>
                {dedicated ? <Server size={15}/> : <Monitor size={15}/>}
                <span>{dedicated ? "Dedicated Server" : "Gaming PC (Co-op)"}</span>
              </button>;
            })}
          </div>
          {!server && <p className="text-xs text-zinc-400">
            Uses your regular game profile. No dedicated server download needed.
          </p>}
        </fieldset>
        <label className="block text-xs text-zinc-300">{server?"Server on this PC":"Local profile"}
          <select className={input+" mt-1"} value={id} onChange={e=>{setId(e.target.value);setTrusted(false)}}>
            <option value="">{server?"Select a server":"Create a separate profile"}</option>
            {!server&&gameDir&&<option value="@game">As installed · Copy current mods to a new LAN profile</option>}
            {available.map(p=><option key={p.id} value={p.id}>{p.name}{servers.some(w=>w.profileId===p.id&&w.inherited)?" · Linked server":""}</option>)}
          </select>
        </label>
        {server ? <>
          <p className="text-xs leading-relaxed text-zinc-400">{!available.length?"In Host, find or install a server and enable Launch with mods.":
            "This server will appear on your LAN so your gaming PC can connect with 1 click and push compatible mods for approval."}</p>
          {openHost&&<button className={button} onClick={openHost}>Find or link server</button>}
          {selectedServer&&<p className="break-all text-xs text-zinc-400">{selectedServer.installDir}</p>}
        </> :
          !id && <input aria-label="New profile name" placeholder="Profile name" value={name} onChange={e=>setName(e.target.value)} className={input}/>}
        {!server&&id==="@game"&&<p className="text-xs text-zinc-400 break-all">Copy mods from {gameDir}. Saves and engine settings stay local. The game folder stays as installed.</p>}
        {!server&&!id&&<p className="text-xs text-amber-200">This creates an empty profile. To share your mods, select an existing profile{gameDir?" or As installed":""} above.</p>}
        <label className="flex items-start gap-2 border-t border-white/10 pt-3 text-xs leading-relaxed text-zinc-300">
          <input type="checkbox" checked={trusted} className="mt-0.5 shrink-0 accent-amber-400" onChange={e=>setTrusted(e.target.checked)}/>
          <span>I trust the computers I connect on this LAN to share mods including scripts and DLLs.{!server&&" Paired gaming PCs can update this profile’s mods and load order."}
          {s.profileId&&<strong className="mt-1 block text-amber-200">Switch from share #{s.group.slice(0,6)} on this PC. Your old profile stays on disk.</strong>}</span>
        </label>
        {waitingHost && <p role="status" className="flex items-center gap-2 text-xs text-amber-200">
          <Loader2 size={14} className="animate-spin"/>Waiting for {room?.ip} to click <strong>Allow &amp; Connect</strong>…
        </p>}
        <button className={primary} disabled={pending||creating||!trusted||(joining&&(!room||useCode)&&!code.trim())||(!id&&(server||!name.trim()))}
          onClick={()=>void connect()}>
          {waitingHost?"Waiting for host approval…":creating?"Connecting…":joining?(room&&!useCode?"Connect on LAN":"Join with code"):"Start LAN Share"}
        </button>
      </section>
      <section className={card+" text-sm leading-relaxed text-zinc-300"}>
        <h2 className="flex items-center gap-2 font-semibold text-zinc-100"><ShieldCheck size={17} className="text-amber-200"/>How LAN Share works</h2>
        <p><strong>No codes on LAN</strong> · Click <strong>Start LAN Share</strong> on one computer (or dedicated server). On your other computer, it appears under <strong>Available on your LAN</strong> — just click <strong>Connect</strong> and tap <strong>Allow</strong> on the host.</p>
        <p><strong>Gaming PC → Dedicated Server</strong> · Start sharing on the server, connect from your gaming PC, and click <strong>Push to server</strong>. The server asks you to confirm before staging.</p>
        <p><strong>Safe &amp; local</strong> · Game installs, saves, core loaders, master mods, and personal settings always stay local on each machine.</p>
      </section>
    </div> : <>
      {s.receiver && selectedServer && <section className={card}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="flex items-center gap-2 font-semibold"><Server size={16} className="text-amber-200"/>{selectedServer.name}</h2>
          <button type="button" className={primary} disabled={deploying||s.busy||pending||!s.revision||!!s.conflicts.length||(!s.mods.length&&!s.changes)}
            onClick={()=>void deploy()}>{deploying?"Deploying…":"Deploy now"}</button>
        </div>
        <p className="break-all text-xs text-zinc-400">{selectedServer.installDir}</p>
        <p className="text-xs leading-relaxed text-zinc-300">Stop the server before deploying. Sync keeps unrelated files and reports matching folders that need attention.</p>
        {deployment?.revision===s.revision&&<p role="status" className="text-xs text-emerald-300">Deployment verified · {deployment.count} new links or copies. Start the server from Host.</p>}
        <ServerLoaders key={selectedServer.id} worldId={selectedServer.id} disabled={deploying}/>
      </section>}
      {!s.server&&targets.length>0&&<section className={card}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="flex items-center gap-2 font-semibold"><Server size={16} className="text-amber-200"/>Push mods to server</h2>
          {targets.length>1&&<select className={input+" max-w-60"} aria-label="Push destination" value={target??""} onChange={e=>chooseServer(e.target.value)}>
            <option value="">Choose server IP</option>{targets.map(p=><option key={p.ip}>{p.ip}</option>)}
          </select>}
          <button type="button" className={primary} disabled={pending||s.busy||!s.revision||!target||!eligible.length} onClick={()=>void control("push",{address:target})}>Push to server</button>
        </div>
        <p className="text-xs leading-relaxed text-zinc-400">Send all compatible mods from {profile?.name??"this profile"} to {target??"the selected server"}. The server must approve before files transfer.</p>
        {preview&&<p className="text-xs text-zinc-400">Based on storefront tags and ID.txt. Mods with no declared role are included. Check that they support dedicated servers.</p>}
        <button type="button" className="text-xs text-amber-100 hover:underline" aria-expanded={preview} onClick={()=>setPreview(!preview)}>
          {preview?"Hide":"Preview"} · {eligible.length} compatible ({formatBytes(eligible.reduce((sum,m)=>sum+m.bytes,0))}) · {s.mods.length-eligible.length} skipped
        </button>
        {preview&&<ul className="max-h-48 divide-y divide-white/5 overflow-auto text-xs">
          {s.mods.map((m,i)=><li key={i} tabIndex={0} {...sharedMenu(m)} className="flex justify-between gap-2 py-2"><span><BundledMod lane={m.lane} folder={m.folder}/> {m.name} · {m.version}</span>
            <span className={m.serverReady?"text-zinc-300":"text-zinc-500"}>{m.serverReady?(m.enabled?"Enabled":"Staged disabled"):"Skip · Local only"}</span></li>)}
        </ul>}
        {s.pushStatus&&<p role="status" className="text-xs text-amber-100">{s.pushStatus}</p>}
      </section>}
      <div className="grid gap-4 md:grid-cols-2">
        <section className={card}>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="font-semibold">Active share · {profile?.name??selectedServer?.name??"Profile unavailable"}</h2>
            {profile && <button className={button} onClick={()=>openProfile(profile.id)}>Open profile</button>}
          </div>
          <p className="text-sm text-zinc-300">{s.peers.length ? s.message : "Ready on your LAN — open Local share on another PC and click Connect."}</p>
          <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-zinc-400">
            <span>{s.peers.length} connected</span>{!!s.udpPort&&<span>UDP {s.udpPort} · TCP {s.tcpPort}{s.udpPort!==27052?" · Alternate ports":""}</span>}
            {s.lastSync && <span>Last check {new Date(s.lastSync).toLocaleTimeString()}</span>}
            {!!s.received && <span>{formatBytes(s.received)} received</span>}
          </div>
          <Connections status={s}/>
          <p className="text-xs leading-relaxed text-zinc-400">
            {s.server?"Incoming pushes require your confirmation. Changes apply on deployment or the next server start.":"Deploy or launch this profile to use the synced files."}
            {s.changes>0 && " Last sync changed "+s.changes+" mod entries."}
          </p>
          <details className="text-xs text-zinc-400">
            <summary className="cursor-pointer py-1 text-zinc-300">Can’t find a computer?</summary>
            <p className="my-2">Make sure Sync is open on both PCs on the same private network. Sync uses UDP 27052 and TCP 4319 first (up to UDP 27055 / TCP 4322 if busy).</p>
            <div className="flex gap-2"><input className={input} value={address} onChange={e=>setAddress(e.target.value)} placeholder="Local IPv4 address"/>
              <button className={button} disabled={pending||creating||s.busy||!address.trim()} onClick={()=>void reconnect()}>Connect</button></div>
          </details>
        </section>
        <section className={card}>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="flex items-center gap-2 font-semibold"><Wifi size={16} className="text-emerald-300"/>Easy LAN connect <span className="font-mono text-xs text-zinc-400">#{s.group.slice(0,6)}</span></h2>
            {!leaving && <button className="text-xs text-zinc-400 hover:text-rose-200" onClick={()=>setLeaving(true)}>Leave share</button>}
          </div>
          <p className="text-xs leading-relaxed text-zinc-300">Other computers on your local network can see this share automatically and click <strong>Connect</strong> — you’ll get a one-click Allow prompt right here.</p>
          <details className="text-xs text-zinc-400 pt-1">
            <summary className="cursor-pointer py-1 text-zinc-300">Manual pairing code (optional / advanced)</summary>
            <p className="my-2">Only needed if a PC can’t auto-discover on LAN or runs an older version of Sync.</p>
            {invite && <code className="mb-2 block select-text break-all rounded-lg bg-black/30 p-3 text-xs text-amber-100">{invite}</code>}
            <div className="flex flex-wrap items-center gap-2">
              <button className={button} onClick={()=>invite?setInvite(""):void reveal()}>
                {invite?<EyeOff size={14}/>:<Eye size={14}/>}{invite?"Hide code":"Show code"}</button>
              {invite && <button className={button} onClick={()=>void navigator.clipboard.writeText(invite).then(()=>setCopied(true)).catch(()=>setError("Select the pairing code and copy it manually."))}>
                {copied?<Check size={14}/>:<Copy size={14}/>}{copied?"Copied":"Copy"}</button>}
            </div>
          </details>
          {leaving && <div className="space-y-2 border-t border-white/10 pt-3 text-xs text-zinc-300">
            <p>Stop sharing and forget this pairing on this computer? Your staged mods and profile stay intact.</p>
            <button className={button} onClick={()=>setLeaving(false)}>Cancel</button>{" "}
            <button className={button+" text-rose-200"} onClick={()=>{setInvite("");setLeaving(false);setRoom(undefined);setEditing(false);setAddress("");setCode("");setUseCode(false);setTrusted(false);setId("");setJoining(false);void control("leave");}}>Leave and forget</button>
          </div>}
        </section>
      </div>
      {!s.server&&servers.length>0&&<section className={card}>
        <h2 className="flex items-center gap-2 font-semibold"><Server size={16} className="text-amber-200"/>Dedicated server on this PC</h2>
        <p className="text-xs text-zinc-400">{receivers.length?"Keep this share and receive compatible mods into a server profile. The current PC profile stays on disk.":"Enable Launch with mods in Host to receive files."}</p>
        {!!receivers.length&&<>
          <select className={input} aria-label="Receiving server" value={receiveId} disabled={pending} onChange={e=>{setReceiveId(e.target.value);setAcceptFiles(false)}}>
            <option value="">Choose a server</option>
            {receivers.map(w=><option key={w.id} value={w.profileId}>{w.name} · {w.installDir}</option>)}
          </select>
          {receiveId&&<label className="flex gap-2 items-center text-xs"><input type="checkbox" className="accent-amber-300" checked={acceptFiles} onChange={e=>setAcceptFiles(e.target.checked)}/>I trust this share to send scripts and DLLs to the selected server.</label>}
          <button className={primary} disabled={pending||s.busy||!receiveId||!acceptFiles} onClick={()=>void receive().catch(e=>setError(String(e)))}>Receive on server</button>
        </>}
        {openHost&&<button className={button+" ml-2"} onClick={openHost}>Open Host</button>}
      </section>}
      {s.server&&s.pushStatus&&<p role="status" className="text-sm text-amber-100">{s.pushStatus}</p>}
      {!!s.conflicts.length && <div className="rounded-xl border border-amber-400/25 bg-amber-400/5 p-3 text-xs leading-relaxed text-amber-100">
        <strong>Different copies kept separate</strong> · {s.conflicts.join(", ")}
        <p>Sync could not identify a newer compatible file. Install the same release on each PC or update to a newer release.</p>
      </div>}
      <section className={card}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="font-semibold">{s.receiver?"Staged on server":"Shared manifest"} · {s.mods.length} mods</h2>
          <span className="text-xs text-zinc-400">{s.excluded} local only · Revision <code className="select-text">{s.revision.slice(0,12)||"pending"}</code></span>
        </div>
        {s.mods.length===0 && <p className="text-sm text-zinc-400">{s.receiver?"Waiting for compatible mods from a connected gaming PC.":"This share is empty. Open profile and add mods, or start sharing with an existing mod profile."}</p>}
        {s.mods.map((mod,i)=><div key={i} tabIndex={0} {...sharedMenu(mod)} className="flex flex-wrap items-center gap-3 border-t border-white/10 pt-3 text-xs text-zinc-400">
          <BundledMod lane={mod.lane} folder={mod.folder}/>
          <strong className="mr-auto text-sm text-zinc-200">{mod.name} <span className="font-normal text-zinc-400">{mod.version}</span></strong>
          {!mod.enabled && <span>Disabled</span>}<span>{LANE_LABELS[mod.lane]}</span>
          <span>{mod.files} files · {formatBytes(mod.bytes)}</span>
        </div>)}
      </section>
    </>}
  </div>;
}
