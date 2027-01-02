import {useEffect,useRef,useState} from "react";
import {invoke} from "@tauri-apps/api/core";
import {AppWindow, Send, Terminal} from "lucide-react";

function explain(error:unknown){
  return String(error).replace(/^Configuration error:\s*/i,"");
}
const btn="inline-flex gap-2 items-center rounded-lg border border-white/10 px-3 py-2 hover:bg-white/5 disabled:opacity-50";
export function GameConsole({installation,settings,follow}:{
  installation?:string;settings:()=>void;follow:()=>void;
}){
  const [offline,status]=useState("Checking companion…");
  const [line,edit]=useState("");
  const [pending,busy]=useState(false);
  const [feedback,report]=useState<{text:string;error:boolean}>();
  const history=useRef<string[]>([]);
  const pos=useRef(0);
  const draft=useRef("");
  const input=useRef<HTMLInputElement>(null);
  useEffect(()=>{
    if(!installation){status("Select a game installation to use the console.");return}
    let stopped=false,timer=0;
    async function refresh(){
      if(!document.hidden){
        try{
          await invoke("local_console_status",{installation});
          if(!stopped)status("");
        }catch(e){if(!stopped)status(explain(e))}
      }
      if(!stopped)timer=window.setTimeout(refresh,3000);
    }
    void refresh();
    return ()=>{stopped=true;clearTimeout(timer)};
  },[installation]);
  async function open(){
    report(undefined);
    try{await invoke("show_ue4ss_console",{installation})}
    catch(e){report({error:true,text:explain(e)})}
  }
  async function send(){
    const command=line.trim();
    if(!command||offline||pending||!installation)return;
    busy(true);report(undefined);
    try{
      await invoke("local_console_send",{installation,line:command});
      const items=history.current;
      if(items.at(-1)!==command)items.push(command);
      if(items.length>30)items.shift();
      pos.current=items.length;draft.current="";edit("");follow();
      report({error:false,text:"Sent to Unreal · "+command+" · Check the game or log for results."});
    }catch(e){report({error:true,text:explain(e)})}
    finally{busy(false);input.current?.focus()}
  }
  function recall(delta:number){
    const items=history.current;
    if(!items.length)return;
    if(pos.current===items.length)draft.current=line;
    pos.current=Math.max(0,Math.min(items.length,pos.current+delta));
    edit(items[pos.current]??draft.current);
  }
  return <div className="space-y-2">
    <form className="flex items-center gap-2 flex-wrap" onSubmit={e=>{e.preventDefault();void send()}}>
      <label className="min-w-0 flex-1 basis-52 flex items-center gap-2 px-3 rounded-lg border border-white/10 bg-black/40 focus-within:border-amber-200/50">
        <Terminal size={14} className="text-amber-200 shrink-0"/>
        <input ref={input} className="bg-transparent outline-none py-2 min-w-0 w-full font-mono disabled:opacity-60"
          autoComplete="off" spellCheck={false} aria-label="Console command" placeholder={offline?"Console offline":"Enter a command, e.g. stat fps"}
          value={line} disabled={!!offline} readOnly={pending} onChange={e=>{edit(e.target.value);pos.current=history.current.length}}
          onKeyDown={e=>{
            if(!pending&&(e.key==="ArrowUp"||e.key==="ArrowDown")){
              e.preventDefault();recall(e.key==="ArrowUp"?-1:1);
            }
          }}/>
      </label>
      <button type="submit" disabled={!!offline||pending||!line.trim()} className={btn+" text-amber-200"}><Send size={13}/>{pending?"Sending…":"Send"}</button>
      <button type="button" className={btn} onClick={open} disabled={!installation||pending} title="Bring the game's native UE4SS window to the front"><AppWindow size={13}/>Native console</button>
    </form>
    <div className="flex flex-wrap gap-2 text-zinc-400">
      {offline?<><span>{offline}</span><button onClick={settings} className="text-amber-200 hover:underline">Game Integration</button></>:
        <><span className="text-emerald-300">Connected</span><span>Local game · Enter to send · ↑ ↓ history</span></>}
    </div>
    {feedback&&<p role="status" className={"break-all "+(feedback.error?"text-rose-200":"text-zinc-200")}>{feedback.text}</p>}
  </div>
}
