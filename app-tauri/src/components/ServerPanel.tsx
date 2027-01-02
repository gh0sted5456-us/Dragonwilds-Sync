import { useEffect, useRef, useState, type FormEvent } from "react";
import { invoke } from "@tauri-apps/api/core";
import { InstalledPanels } from "./InstalledPanels";
import { ArrowRight, RefreshCw, Network } from "lucide-react";
import { safeStorageGet, safeStorageRemove, safeStorageSet } from "../lib/storage";

const bookmark = "dw_settings_menu_lan";

export function ServerPanel({lanActive}: {lanActive:boolean}) {
  const [panels,setPanels] = useState<string[]>([]);
  const [sharing,setSharing] = useState("");
  const [refresh,setRefresh]=useState(0);
  const [searching,setSearching] = useState(true);
  const [saved, setSaved] = useState(() => safeStorageGet(bookmark) ?? "");
  const [address, setAddress] = useState(saved);
  const [remember, setRemember] = useState(Boolean(saved));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const searchSeq = useRef(0);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; ++searchSeq.current; };
  }, []);

  async function search() {
    const seq = ++searchSeq.current;
    setSearching(true);setRefresh(n=>n+1);setError("");
    try {
      const result = await invoke<{panels:string[],shared:string}>("discover_server_panels");
      if (!mounted.current || seq !== searchSeq.current) return;
      setPanels(result.panels);
      setSharing(result.shared);
    } catch (e) { if (mounted.current && seq === searchSeq.current) setError(String(e)); }
    finally { if (mounted.current && seq === searchSeq.current) setSearching(false); }
  }
  useEffect(() => { void search(); }, [lanActive]);

  async function advertise() {
    setError("");
    try {
      await invoke("advertise_server_panel", {address:sharing ? "" : address.trim()});
      await search();
    } catch(e) { setError(String(e)); }
  }

  async function openPanel(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || !address.trim()) return;
    setBusy(true);
    setError("");
    try {
      const clean = await invoke<string>("browse_server_panel", {page:address});
      if (remember) {
        safeStorageSet(bookmark, clean);
        setSaved(clean);
      }
      setAddress(clean);
    } catch (e) { setError(String(e)); }
    finally { setBusy(false); }
  }

  return (
    <section aria-label="Server panel" className="group rounded-xl border border-white/10 bg-zinc-900/55 text-left text-xs text-zinc-300">
      <div className="flex items-center gap-2.5 px-4 py-3">
        <Network className="text-amber-300" size={16}/>
        <span className="font-semibold text-zinc-100">Server panel</span>
        <span className="min-w-0 flex-1 truncate text-zinc-400">{searching ? "Scanning LAN…" : panels.length ? "LAN panels found" : "Local and LAN access"}</span>
        <button type="button" disabled={searching} onClick={() => void search()} className="inline-flex items-center gap-2 rounded-md bg-white/5 px-3 py-1.5 hover:bg-white/10">
          <RefreshCw size={13} className={searching ? "animate-spin" : ""}/> Scan LAN
        </button>
      </div>
      <InstalledPanels refresh={refresh}/>
      {panels.length > 0 && <div className="flex flex-wrap gap-2 px-4 pb-3">
        {panels.map(page => <button key={page} type="button" disabled={busy} onClick={() => {
          setBusy(true);setError("");setAddress(page);setRemember(false);
          void invoke("browse_server_panel",{page}).catch(e=>setError(String(e))).finally(()=>setBusy(false));
        }}
          className="rounded border border-white/10 bg-white/5 px-2 py-1.5 text-amber-200 hover:border-amber-400/50">Open {page}</button>)}
      </div>}
      <form onSubmit={openPanel} className="space-y-3 px-4 pb-4">
        <p className="leading-relaxed text-zinc-400">Or enter a LAN address. Use the server PC’s private IP and Settings Menu’s Phones &amp; browsers port.</p>
        <div className="flex gap-2">
          <input value={address} required spellCheck={false} autoComplete="off" maxLength={4096}
            aria-label="Settings Menu address" placeholder="192.168.1.50:27080"
            className="min-w-0 flex-1 rounded-lg border border-white/10 bg-black/30 px-3 py-2 text-zinc-100 placeholder:text-zinc-500 focus:border-amber-400/50"
            onChange={e => { setAddress(e.target.value); setError(""); }}/>
          <button type="submit" disabled={busy || !address.trim()}
            className="inline-flex shrink-0 items-center gap-1.5 rounded-lg bg-amber-500 px-3 py-2 font-semibold text-black hover:bg-amber-400 disabled:opacity-50">
            {busy ? "Opening…" : "Open tab"}<ArrowRight size={14}/>
          </button>
        </div>
        <label className="flex items-center gap-2 text-zinc-400">
          <input type="checkbox" checked={remember} className="accent-amber-400" onChange={e => {
            setRemember(e.target.checked);
            if (!e.target.checked) {
              safeStorageRemove(bookmark);
              setSaved("");
            }
          }}/>
          {saved && remember ? "Address saved on this PC" : "Remember address on this PC"} (excludes query and fragment)
        </label>
        <details className="text-zinc-400">
          <summary className="cursor-pointer">{sharing ? "Manual address saved" : "Advanced · Advertise a manual address with File Sync"}</summary>
          <p className="my-2">Sync advertises the port and path to nearby clients while File Sync and LAN discovery are on. Enter this PC’s LAN IPv4 address without passwords or private links. Settings Menu must already accept LAN connections.</p>
          {sharing && <p className="mb-2">Shared route · {sharing} {lanActive ? "" : "(discovery paused)"}</p>}
          <button type="button" disabled={searching || (!sharing && !address.trim())} onClick={() => void advertise()}
            className="rounded-md bg-white/10 px-3 py-2 text-white disabled:opacity-40">{sharing ? "Stop sharing address" : "Advertise address"}</button>
        </details>
        {error && <div role="alert" className="text-rose-300">{error}</div>}
      </form>
    </section>
  );
}
