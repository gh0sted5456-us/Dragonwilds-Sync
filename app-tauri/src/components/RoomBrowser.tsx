import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Crown, Monitor, Radio, RefreshCw } from "lucide-react";

export type Room={ip:string;index:number;group:string;role:"server"|"coop"|"shared"};
export type Peer={ip:string;pingMs:number;server:boolean;receiver:boolean;creator?:boolean;legacy:boolean};
const button="inline-flex items-center gap-1.5 rounded-lg border border-white/10 px-3 py-2 text-xs hover:bg-white/5 disabled:opacity-50";
const gold="text-amber-200";

export function Connections({status:s}:{status:{peers:Peer[];localIps?:string[];server:boolean;creator?:boolean}}){
  const dedicated=s.server||s.peers.some(p=>p.server);
  const localHost=s.server||(!dedicated&&s.creator===true);
  return <div className="space-y-2 text-xs select-text">
    <div className={"flex flex-wrap items-center gap-2 "+(localHost?gold:"text-zinc-400")}>
      {localHost?<Crown size={15}/>:<Monitor size={14}/>}
      <span>This PC{localHost?s.server?" · Server host":" · Co-op host":""}</span>
      <span className="font-mono">{s.localIps?.join(" · ")||"Waiting for LAN"}</span>
    </div>
    {s.peers.map(peer=>{
      const host=peer.server||(!dedicated&&peer.creator===true);
      const ping=peer.pingMs;
      const [quality,color]=ping<=50?["Good","text-emerald-300"]:ping<=150?["Poor","text-yellow-300"]:["Bad","text-red-400"];
      return <div key={peer.ip} className="flex flex-wrap items-center gap-2 border-t border-white/5 pt-2">
        <span className={"inline-flex items-center gap-2 font-mono font-semibold "+(host?gold:color)}>
          {host?<Crown size={15}/>:<Monitor size={14}/>}{peer.ip}
        </span>
        <span className="text-zinc-400">{peer.server?peer.receiver?"Server host · Receiver":"Server host · Two-way":host?"Co-op host":peer.legacy?"Older Sync":peer.creator==null?"Paired PC":"Client"}</span>
        <span className={"ml-auto tabular-nums "+color} title="Encrypted round trip · Good up to 50 ms, poor up to 150 ms, bad above 150 ms">{quality} · {ping} ms</span>
      </div>
    })}
  </div>
}

export function RoomBrowser({group,peers,choose,busy}:{group?:string;peers:Peer[];choose:(r:Room)=>void;busy:boolean}){
  const [rooms,list]=useState<Room[]>([]);
  const [error,warn]=useState("");
  const [scanning,scan]=useState(true);
  const [round,refresh]=useState(0);
  useEffect(()=>{
    let live=true,timer:number;
    async function browse(){
      scan(true);
      try{
        const result=await invoke<Room[]>("network_rooms");
        if(live){list(result.sort((a,b)=>Number(b.role==="server")-Number(a.role==="server")||a.ip.localeCompare(b.ip)));warn("")}
      }catch(e){if(live){list([]);warn(String(e))}}
      finally{
        if(live){scan(false);timer=window.setTimeout(browse,5000)}
      }
    }
    void browse();
    return ()=>{live=false;clearTimeout(timer)};
  },[round,group]);
  const available=rooms.filter(room=>!peers.some(peer=>peer.ip===room.ip&&room.group===group));
  return <section aria-label="LAN rooms" className="rounded-xl border border-white/10 bg-zinc-900/65 px-4 py-3 space-y-2 text-xs">
    <div className="flex items-center gap-2">
      <Radio size={16} className={gold}/><h2 className="font-semibold text-sm">Available on your LAN</h2>
      <span className="text-zinc-500">No code needed</span>
      <button className="ml-auto inline-flex gap-2 items-center py-1 text-zinc-300 hover:text-white" disabled={scanning} onClick={()=>refresh(n=>n+1)}>
        <RefreshCw size={12} className={scanning?"animate-spin":""}/>Refresh
      </button>
    </div>
    {error?<p className="text-amber-200">{error}</p>:available.length===0?
      <p className="text-zinc-400">{group?"Looking for other computers on your LAN…":"No LAN shares found yet. Start sharing on another PC or server and it will appear here automatically."}</p>:
      <div className="max-h-44 overflow-auto divide-y divide-white/5">
        {available.map(r=><div key={r.ip+":"+r.index} className="flex flex-wrap items-center gap-3 py-2">
          <span className={"inline-flex items-center gap-2 font-semibold font-mono select-text "+gold}>
            <Crown size={15}/>{r.ip}
          </span>
          <span className="rounded bg-white/[.06] px-2 py-0.5 text-zinc-200">{r.role==="server"?"Dedicated server":r.role==="coop"?"Co-op host":"Shared profile"}</span>
          <span className="text-zinc-500 font-mono">#{r.group.slice(0,6)}</span>
          <button className={button+" ml-auto border-amber-300/25 bg-amber-400/10 "+gold} disabled={busy} onClick={()=>choose(r)}>{group===r.group?"Reconnect":group?"Switch & connect":"Connect"}</button>
        </div>)}
      </div>}
  </section>
}
