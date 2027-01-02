import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { save } from "@tauri-apps/plugin-dialog";
import { ArrowLeft, Copy, Download, ExternalLink, FileArchive, Send, Sparkles, X } from "lucide-react";
import type { CrashReport } from "../types";
import { openLink } from "../lib/providerLinks";

type ReviewFile = { name: string; text: string };
const button = "inline-flex items-center justify-center gap-1.5 rounded-lg border border-white/10 bg-white/5 hover:bg-white/10 px-3 py-2 font-medium disabled:opacity-50 disabled:cursor-not-allowed";
const primary = button + " !border-amber-400/25 !bg-amber-400/10 hover:!bg-amber-400/20 text-amber-200";
const field = "w-full rounded-lg bg-black/25 border border-white/15 p-2.5 text-zinc-100 focus:border-amber-300/50";

export function CrashAssistant({ report }: { report: CrashReport }) {
  const [open,setOpen] = useState(false);
  return <>
    <button type="button" className={primary+" text-xs"} onClick={()=>setOpen(true)}>
      <Sparkles size={14}/> Review ZIP
    </button>
    {open && <ReviewDialog report={report} close={()=>setOpen(false)} />}
  </>;
}

function ReviewDialog({ report, close }: { report: CrashReport; close: ()=>void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [direct,setDirect] = useState(false);
  const [notes,setNotes] = useState("");
  const [logs,setLogs] = useState(true);
  const [files,setFiles] = useState<ReviewFile[]>([]);
  const [index,setIndex] = useState(1);
  const [confirmed,setConfirmed] = useState(false);
  const [configured,setConfigured] = useState(false);
  const [key,setKey] = useState("");
  const [busy,setBusy] = useState("");
  const [message,setMessage] = useState("");
  const [answer,setAnswer] = useState("");

  useEffect(()=>{
    const el=dialog.current!;
    el.showModal();
    return ()=>el.close();
  },[]);
  async function run(label:string,task:()=>Promise<void>) {
    setMessage("");
    setBusy(label);
    try { await task(); }
    catch (err) { setMessage(String(err)); }
    finally { setBusy(""); }
  }
  function credential(action:"status"|"save"|"remove") {
    void run("Checking credential store…",async()=>{
      setConfigured(await invoke<boolean>("review_key",{action,key:action==="save"?key.trim():null}));
      if(action==="save") setMessage("Key saved locally. It will be checked when you send a report.");
      if(action==="remove") setMessage("Key removed from this device.");
    });
    setKey("");
    setConfirmed(false);
  }
  function preview(){
    void run("Preparing files…",async()=>{
      const packet=await invoke<ReviewFile[]>("prepare_review",{report,notes,includeLogs:logs});
      setIndex(1);
      setFiles(packet);
    });
  }
  function exportZip(){
    void run("Saving ZIP…",async()=>{
      const destination=await save({defaultPath:"SyncReview.zip",filters:[{name:"Review ZIP",extensions:["zip"]}]});
      if(!destination)return;
      await invoke("export_review",{files,destination});
      setMessage("ZIP saved. Attach it in a chat that accepts ZIPs and use Copy prompt.");
    });
  }
  function send(){
    void run("Waiting for OpenAI Code Interpreter…",async()=>{
      setConfirmed(false);
      const reply=await invoke<string>("send_review",{files,confirmed});
      setAnswer(reply);
      dialog.current?.scrollTo(0,0);
    });
  }
  function copy(text:string){
    void run("Copying…",async()=>{await navigator.clipboard.writeText(text);setMessage("Copied to clipboard.");});
  }
  const reviewing=files.length>0;
  return <dialog ref={dialog} aria-labelledby="review-heading" onCancel={e=>{e.preventDefault();if(!busy)close();}}
    className="fixed inset-0 m-auto w-[min(690px,94vw)] max-h-[92vh] overflow-y-auto rounded-2xl border border-white/15 bg-[#121216] text-xs text-zinc-200 shadow-2xl backdrop:bg-black/75">
    <header className="flex items-center justify-between gap-4 border-b border-white/10 p-5">
      <div>
        <h2 id="review-heading" className="flex items-center gap-2 text-base font-semibold text-zinc-50"><Sparkles size={17} className="text-amber-200"/> {answer?"OpenAI review":"Optional AI review"}</h2>
        <p className="mt-1 text-zinc-400">{answer?"Check these suggestions against Sync’s local findings before making changes.":"Your local analysis is complete. Choose how to get a second opinion."}</p>
      </div>
      <button type="button" aria-label="Close review" disabled={!!busy} onClick={close} className="p-2"><X size={17}/></button>
    </header>
    <fieldset disabled={!!busy} className="min-w-0 space-y-4 p-5 leading-relaxed">
      {answer?<div className="space-y-4">
        <div className="whitespace-pre-wrap break-words select-text text-sm leading-relaxed">{answer}</div>
        <div className="flex justify-end gap-2"><button className={button} onClick={()=>copy(answer)}><Copy size={14}/> Copy answer</button><button className={primary} onClick={close}>Done</button></div>
      </div>:<>
        <div role="group" aria-label="Review method" className="grid grid-cols-2 gap-1 rounded-xl bg-black/30 p-1">
          {["Save ZIP","OpenAI ZIP review"].map((label,i)=><button type="button" key={label} aria-pressed={direct===(i===1)}
            onClick={()=>{if(direct===(i===1))return;setDirect(i===1);setConfirmed(false);setMessage("");setKey("");if(i===1)credential("status");}}
            className={"flex items-center justify-center gap-2 rounded-lg py-2 font-medium "+(direct===(i===1)?"bg-amber-400/10 text-amber-200":"text-zinc-400 hover:text-white")}>
            {i?<Send size={14}/>:<FileArchive size={15}/>}{label}
          </button>)}
        </div>
        {direct?<section className="space-y-2 rounded-xl border border-white/10 p-3">
          <div className="flex items-center justify-between gap-3">
            <strong>OpenAI · GPT-4.1 mini</strong>
            {configured?<button onClick={()=>credential("remove")} className="text-zinc-300 underline">Remove saved key</button>:
              <button onClick={()=>openLink("https://platform.openai.com/api-keys")} className="inline-flex items-center gap-1 text-amber-200">Create API key <ExternalLink size={12}/></button>}
          </div>
          {!configured && <>
            <p className="text-zinc-400">Create a personal key with API billing enabled. Paste it here to save it in this device’s credential store.</p>
            <div className="flex gap-2"><input type="password" aria-label="Personal OpenAI key" autoComplete="off" spellCheck={false} className={field+" min-w-0 flex-1"} placeholder="Personal API key" value={key} onChange={e=>setKey(e.target.value)}/>
              <button disabled={!key.trim()} className={button} onClick={()=>credential("save")}>Save key</button></div>
          </>}
          <p className="text-zinc-400">OpenAI processes the reviewed ZIP in Code Interpreter. API and tool charges apply. Sync requests container deletion afterward. Provider retention rules may still apply.</p>
        </section>:<p className="text-zinc-300">Review the files, save a ZIP, then attach it to your preferred AI agent with the supplied prompt. Sync won’t upload anything in this mode.</p>}
        {!reviewing?<>
          <label className="block space-y-1.5"><span className="font-semibold">What happened? <span className="font-normal text-zinc-400">Optional</span></span>
            <textarea maxLength={3000} rows={3} className={field+" block resize-y"} value={notes} onChange={e=>setNotes(e.target.value)} placeholder="What were you doing just before the crash? What changed recently?"/>
          </label>
          <label className="flex items-start gap-2"><input type="checkbox" className="mt-1 accent-amber-300" checked={logs} onChange={e=>setLogs(e.target.checked)}/>
            <span>Include available log excerpts and timeline<span className="block text-zinc-400">Local crash bundles can include the end of the UE4SS and RuneSchema logs. Shared ZIPs use the locally extracted findings.</span></span>
          </label>
          <p className="text-zinc-400">The ZIP contains text only. Sync filters common personal details, but some may remain. Review every file before sharing.</p>
          <div className="flex justify-end gap-2"><button className={button} onClick={close}>Keep local</button><button className={primary} onClick={preview}>Review files</button></div>
        </>:<>
          <section className="space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-1">
              <strong>ZIP preview · {files.length} files</strong>
              <button className="inline-flex items-center gap-1 text-zinc-300" onClick={()=>{setFiles([]);setConfirmed(false);setMessage("");}}><ArrowLeft size={13}/> Edit notes &amp; logs</button>
            </div>
            <div className="flex flex-wrap gap-1">{files.map((file,i)=><button className={(i===index?primary:button)+" !py-1 !px-2"} key={file.name} aria-pressed={i===index} onClick={()=>setIndex(i)}>{file.name}</button>)}</div>
            <pre tabIndex={0} className="max-h-48 select-text whitespace-pre-wrap break-words overflow-auto rounded-lg border border-white/10 bg-black/30 p-3 text-[11px] leading-relaxed">{files[index]?.text}</pre>
          </section>
          {direct && <label className="flex items-center gap-2"><input type="checkbox" className="accent-amber-300" checked={confirmed} disabled={!configured} onChange={e=>setConfirmed(e.target.checked)}/>I reviewed these files and agree to send this ZIP to OpenAI using my API key.</label>}
          <div className="flex flex-wrap justify-end gap-2">
            <button className={button} onClick={()=>copy(files[0].text)}><Copy size={13}/> Copy prompt</button>
            {direct?<button className={primary} disabled={!confirmed||!configured} onClick={send}><Send size={13}/> Send to OpenAI</button>:<button className={primary} onClick={exportZip}><Download size={14}/> Save review ZIP</button>}
          </div>
        </>}
      </>}
      {(message||busy) && <p role="status" className="rounded-lg border border-amber-200/15 bg-amber-200/5 p-2.5 text-amber-100">{busy||message}</p>}
    </fieldset>
  </dialog>;
}
