import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { usePresenceFocus } from "../lib/presence";
import { fileActions, useItemMenu, useItemMenuVisible } from "./ItemMenu";
import { invoke } from "@tauri-apps/api/core";
import { openUrl } from "@tauri-apps/plugin-opener";
import { useTauriEvent } from "../lib/useTauriEvent";
import { Check, Coffee, Download, ArrowLeft, ArrowRight, ExternalLink, Network, LockKeyholeOpen, ChevronLeft, Globe, LoaderCircle, LockKeyhole, Plus, RotateCw, Share2, ShieldCheck, ShieldOff, X } from "lucide-react";
import { CURSEFORGE_HUB_URL, type ModProvider } from "./ProviderBadge";
import { copyTextToClipboard, NEXUS_MODS, openLink } from "../lib/providerLinks";

type Tab = {
  id: string;
  provider: ModProvider | "kofi" | "panel";
  title?: string;
  host: string;
  url?: string;
  private: boolean;
  filter: boolean;
  webkitgtk?: boolean;
  loading?: boolean;
};
type Props = {
  visible: boolean;
  obscured: boolean;
  onReview: (path: string) => void;
  busy: boolean;
  panel: boolean;
  onShow: (panel: boolean) => void;
  onCatalog: () => void;
  onCount: (count: number) => void;
  onAccount: (provider: ModProvider) => void;
  notice: string | null;
  dismiss: () => void;
};
const sites = {
  nexus: { label: "Nexus Mods", page: NEXUS_MODS },
  curseforge: { label: "CurseForge", page: CURSEFORGE_HUB_URL },
};
function siteName(tab: Tab) {
  if (tab.provider === "panel") return "Settings Menu";
  if (tab.provider === "kofi") return "Ko-fi";
  return sites[tab.provider].label;
}
const iconButton = "grid h-8 w-8 shrink-0 place-items-center rounded-md text-zinc-300 hover:bg-white/10 hover:text-white disabled:opacity-40";
const hiddenBounds = { id: null, x: 0, y: 0, width: 0, height: 0 };

type WebDownload = { path: string; name: string; size: number; provider: string; modified: number };

function DownloadList({review, busy}: {review: (path: string) => void; busy: boolean}) {
  const itemMenu = useItemMenu();
  const [files, setFiles] = useState<WebDownload[]>();
  const [error, setError] = useState("");
  useEffect(() => {
    let live = true;
    invoke<WebDownload[]>("web_downloads")
      .then(result => { if (live) setFiles(result); })
      .catch(e => { if (live) setError(String(e)); });
    return () => { live = false; };
  }, []);
  return <div className="min-h-0 flex-1 overflow-auto rounded-xl border border-white/10 bg-zinc-950/60 p-5">
    <h1 className="text-xl font-semibold">Mod downloads</h1>
    <p className="mb-5 mt-1 text-xs text-zinc-400">Sync saves archives here automatically. Review a file to install it on a client or server.</p>
    {error ? <p role="alert" className="text-sm text-rose-300">{error}</p> :
      !files?.length ? <p className="py-12 text-center text-sm text-zinc-400">{files ? "No downloads yet." : "Reading downloads…"}</p> :
      files.map(file => <div key={file.path} {...itemMenu(file.name, [
        {label:"Review & install…",icon:Download,disabled:busy,run:()=>review(file.path)},
        ...fileActions(file.path),
      ])} className="flex items-center gap-4 border-t border-white/10 py-3">
        <div className="min-w-0 flex-1">
          <div title={file.name} className="truncate text-sm text-zinc-100">{file.name}</div>
          <p className="mt-1 text-xs text-zinc-400">{file.provider} · {new Date(file.modified).toLocaleString()} · {file.size < 1048576 ? Math.ceil(file.size / 1024) + " KB" : (file.size / 1048576).toFixed(1) + " MB"}</p>
        </div>
        <button disabled={busy} onClick={() => review(file.path)} className="rounded-lg border border-amber-300/30 bg-amber-400/10 px-3 py-1.5 text-xs font-semibold text-amber-200 hover:bg-amber-400/20 disabled:opacity-50">Review</button>
      </div>)}
  </div>;
}

export function ModWebTabs({onAccount, panel, visible, obscured, onReview, busy, onShow, onCatalog, onCount, notice, dismiss}: Props) {
  const [allTabs, setTabs] = useState<Tab[]>([]);
  const tabs = allTabs.filter(tab => (tab.provider === "panel") === panel);
  const modCount = allTabs.filter(tab => tab.provider !== "panel").length;
  const [selected, select] = useState<string | null>(null);
  const [sharedUrl, setSharedUrl] = useState<string | null>(null);

  async function shareUrl(url?: string) {
    if (!url) return;
    const ok = await copyTextToClipboard(url);
    if (ok) {
      setSharedUrl(url);
      window.setTimeout(() => {
        setSharedUrl((curr) => (curr === url ? null : curr));
      }, 2200);
    }
  }
  const [error, setError] = useState("");
  const [switching,setSwitching]=useState(false);
  const slot = useRef<HTMLDivElement>(null);
  const current = useRef<HTMLDivElement>(null);
  const show = useRef(onShow);
  show.current = onShow;
  const downloads = !panel && selected === "downloads";
  const active = panel ? tabs[0] : tabs.find(tab => tab.id === selected);
  const itemMenu = useItemMenu();
  const menuOpen = useItemMenuVisible();
  const displayed = visible && !obscured && !menuOpen ? active?.id : undefined;
  usePresenceFocus("web",displayed&&active?.provider!=="panel"?"web":"",active?.provider);

  useTauriEvent<Tab>("provider-tab-opened", ({payload}) => {
    setTabs(old => [...old.filter(item => item.id !== payload.id), payload]);
    if (payload.provider !== "panel") select(payload.id);
    setError("");
    show.current(payload.provider === "panel");
  });
  useTauriEvent<Pick<Tab,"id"> & Partial<Tab>>("provider-tab-info", ({payload}) => {
    setTabs(old => old.map(tab => tab.id === payload.id ? {...tab, ...payload} : tab));
  });
  useEffect(() => onCount(modCount), [modCount, onCount]);
  useLayoutEffect(() => {
    current.current?.scrollIntoView({block:"nearest", inline:"nearest"});
  }, [selected, visible]);

  // WebView2 children are above the React surface, including dialogs. Move
  // only the active child into the measured slot, hiding all others.
  useLayoutEffect(() => {
    const area = slot.current;
    if (!displayed || !area) {
      if (allTabs.length) void invoke("layout_provider_tab", hiddenBounds).catch(e => setError(String(e)));
      return;
    }
    let live = true;
    let frame = 0;
    const layout = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const {x, y, width, height} = area.getBoundingClientRect();
        const bounds = width && height ? {id: displayed, x, y, width, height} : hiddenBounds;
        void invoke("layout_provider_tab", bounds).catch(e => { if (live) setError(String(e)); });
      });
    };
    const observer = new ResizeObserver(layout);
    observer.observe(area);
    window.addEventListener("resize", layout);
    window.addEventListener("scroll", layout, true);
    layout();
    return () => {
      live = false;
      cancelAnimationFrame(frame);
      observer.disconnect();
      window.removeEventListener("resize", layout);
      window.removeEventListener("scroll", layout, true);
    };
  }, [displayed, allTabs.length]);

  async function action(id: string, command: "back"|"forward"|"reload"|"close") {
    try {
      setError("");
      await invoke("provider_tab_action", { id, action: command });
      if (command === "close") {
        if (panel && tabs.length === 1) onCatalog();
        const index = tabs.findIndex(tab => tab.id === id);
        select(previous => previous === id ? (tabs[index + 1] ?? tabs[index - 1])?.id ?? null : previous);
        setTabs(previous => previous.filter(tab => tab.id !== id));
      }
    } catch (e) { setError(String(e)); }
  }

  async function toggleFilter(tab:Tab){
    if(switching||tab.provider==="panel"||tab.provider==="kofi")return;
    setSwitching(true);setError("");
    try{
      await invoke("set_tab_filter",{id:tab.id,enabled:!tab.filter});
      setTabs(rows=>rows.map(row=>row.provider===tab.provider?{...row,filter:!tab.filter}:row));
    }catch(e){setError(String(e))}
    finally{setSwitching(false)}
  }
  const nexusLogin=active?.provider==="nexus" && active.host==="users.nexusmods.com";
  const blocked=nexusLogin && /attention required|you have been blocked|access denied/i.test(active?.title??"");
  if (!visible) return null;
  return (
    <section aria-label={panel ? "Server panel" : "Mod websites"} className="flex h-full min-h-0 flex-col gap-2">
      <div className="flex min-w-0 shrink-0 items-center gap-2 text-xs">
        <button onClick={() => panel && active ? void action(active.id,"close") : onCatalog()} className="inline-flex h-8 shrink-0 items-center gap-1 rounded-lg border border-white/10 px-2 text-zinc-300 hover:bg-white/10">
          <ChevronLeft size={15}/> {panel ? "Host" : "Catalog"}
        </button>
        <span className="inline-flex items-center gap-1.5 px-2 font-semibold text-amber-300">{panel ? <><Network size={15}/> Server panel</> : <><Globe size={15}/> WWW</>}</span>
        <div className="flex min-w-0 items-center gap-1 overflow-x-auto" role="tablist" aria-label="Open mod pages">
          {tabs.map(tab => {
            const label = tab.provider === "panel" ? "Settings Menu" : tab.title || siteName(tab);
            return <div key={tab.id} {...itemMenu(label, [
              !panel && tab.id!==active?.id && {label:"Switch to tab",icon:Globe,run:()=>select(tab.id)},
              tab.provider !== "panel" && !!tab.url && {label:"Share / Copy link",icon:Share2,run:()=>void shareUrl(tab.url)},
              {label:"Reload",icon:RotateCw,run:()=>action(tab.id,"reload")},
              {label:"Close tab",icon:X,run:()=>action(tab.id,"close")},
            ])} ref={active?.id === tab.id ? current : undefined}
              className={`flex h-8 min-w-28 max-w-52 items-center gap-1 rounded-lg border pl-2 pr-1 ${active?.id === tab.id ? "border-amber-400/40 bg-amber-400/10 text-white" : "border-white/10 bg-white/[0.04] text-zinc-400 hover:bg-white/10"}`}>
              <button role="tab" aria-selected={active?.id === tab.id} onClick={() => select(tab.id)} title={label}
                className="flex h-full min-w-0 flex-1 items-center gap-2 text-left">
                {tab.loading ? <LoaderCircle size={13} className="shrink-0 animate-spin"/> :
                  tab.provider === "panel" ? <Network size={14} className="shrink-0 text-amber-300"/> :
                  tab.provider === "kofi" ? <Coffee size={13} className="shrink-0 text-rose-400"/> :
                  <img className="h-3.5 w-3.5 object-contain" alt="" src={`/helpy/icons/${tab.provider}.png`}/>}
                <span className="truncate">{label}</span>
              </button>
              <button onClick={() => void action(tab.id,"close")} aria-label={`Close ${label}`} title="Close tab"
                className="rounded p-1 text-zinc-400 hover:bg-white/10 hover:text-white"><X size={13}/></button>
            </div>;
          })}
        </div>
        {!panel && tabs.length > 0 && <button className={iconButton} disabled={allTabs.length >= 8}
          title={allTabs.length >= 8 ? "Close a tab to open another" : "New tab"} aria-label="New tab" onClick={() => select(null)}><Plus size={17}/></button>}
        {!panel && <button type="button" className="ml-auto inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg border border-white/10 px-2.5 text-zinc-300 hover:bg-white/10"
          title="Website sign-in and API keys" onClick={()=>onAccount(active?.provider==="curseforge"?"curseforge":"nexus")}>Accounts</button>}
        {!panel && <button className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg border border-white/10 px-2.5 text-zinc-300 hover:bg-white/10 aria-pressed:text-amber-200"
          aria-pressed={downloads} onClick={() => select(downloads ? tabs.at(-1)?.id ?? null : "downloads")}>
          <Download size={14} /> Downloads
        </button>}
      </div>
      {active && <div className="flex shrink-0 items-center gap-1 rounded-lg border border-white/10 bg-black/25 px-1 py-0.5 text-xs text-zinc-400">
        <button className={iconButton} title="Back" aria-label="Back" onClick={() => void action(active.id,"back")}><ArrowLeft size={16}/></button>
        <button className={iconButton} title="Forward" aria-label="Forward" onClick={() => void action(active.id,"forward")}><ArrowRight size={16}/></button>
        <button className={iconButton} title="Reload" aria-label="Reload" onClick={() => void action(active.id,"reload")}><RotateCw size={14}/></button>
        <div className="ml-1 flex min-w-0 flex-1 items-center gap-2 border-l border-white/10 pl-3">
          {active.host.startsWith("http://") ? <LockKeyholeOpen className="text-amber-400 shrink-0" size={13}/> : <LockKeyhole className="shrink-0" size={12}/>}<span className="truncate text-zinc-300" title={active.url || active.host}>{(active.url || active.host).replace(/^https?:\/\//i, "")}</span>
        </div>
        {active.provider !== "panel" && active.url && /^https:\/\//i.test(active.url) && (
          <>
            <button
              type="button"
              title="Copy this Nexus / CurseForge link to clipboard for sharing"
              onClick={() => void shareUrl(active.url)}
              className={`inline-flex items-center gap-1 rounded border px-2 py-1 text-[11px] shrink-0 transition-colors ${
                sharedUrl === active.url
                  ? "border-emerald-400/45 bg-emerald-500/20 text-emerald-200"
                  : "border-white/10 bg-white/5 text-zinc-300 hover:border-amber-300/40 hover:text-white"
              }`}
            >
              {sharedUrl === active.url ? <Check size={12} /> : <Share2 size={12} />}
              {sharedUrl === active.url ? "Copied" : "Share"}
            </button>
            <button
              type="button"
              title="Open this exact page in your default browser"
              onClick={() => void openUrl(active.url!).catch(e => setError(String(e)))}
              className="inline-flex items-center gap-1 rounded border border-white/10 bg-white/5 px-2 py-1 text-[11px] text-zinc-300 hover:border-amber-300/40 hover:text-white shrink-0"
            >
              <ExternalLink size={12} /> Browser
            </button>
          </>
        )}
        <span className="px-2 text-[11px]">{active.private ? "Private" : "Persistent session"}</span>
        {active.provider === "panel" ? <span className="mr-2 rounded bg-white/5 px-2 py-1 text-[11px]">LAN</span> :
        active.provider === "kofi" ? <span className="mr-2 rounded bg-rose-500/15 border border-rose-400/25 px-2 py-1 text-[11px] text-rose-200">Ko-fi</span> :
        <button type="button" aria-pressed={active.filter} disabled={switching}
          title={(active.filter?"Turn off":"Turn on")+(active.webkitgtk?" ad hiding for ":" ad blocking for ")+siteName(active)+" and reload this page"}
          onClick={()=>void toggleFilter(active)}
          className="mr-1 inline-flex items-center gap-1.5 rounded border border-white/10 bg-white/5 px-2 py-1 text-[11px] hover:border-amber-300/40 hover:text-white focus-visible:outline-amber-200 disabled:opacity-50">
          {active.filter ? <ShieldCheck className="text-emerald-400" size={14}/> : <ShieldOff size={14}/>}
          {active.webkitgtk ? (active.filter?"Hide ads on":"Hide ads off") : active.filter ? "Ad blocker on" : "Ad blocker off"}
        </button>}
      </div>}
      {nexusLogin && <div role="status" className="flex items-center gap-3 rounded-lg border border-white/10 bg-white/[.03] px-3 py-2 text-xs text-zinc-300">
        <span className="flex-1">{blocked?"Nexus may have blocked this embedded sign-in. ":"Having trouble signing in? "}Your default browser uses a separate session. Sync can still use your personal API key.</span>
        <button type="button" className="text-amber-200 hover:underline" onClick={()=>void openUrl("https://users.nexusmods.com/login").catch(e=>setError(String(e)))}>Open in browser ↗</button>
      </div>}
      {(error || notice) && <div role="status" className="flex shrink-0 items-center gap-2 rounded-md border border-white/10 bg-zinc-900 px-3 py-1 text-xs text-zinc-300">
        <span className="flex-1 truncate" title={error || notice || ""}>{error || notice}</span>
        <button title="Dismiss" onClick={() => error ? setError("") : dismiss()} className="p-1"><X size={14}/></button>
      </div>}
      {downloads ? (!obscured && <DownloadList review={onReview} busy={busy} />) : active ? <div ref={slot} role="tabpanel" aria-label={siteName(active)} className="min-h-0 flex-1 bg-black/20"/> :
        <div className="grid min-h-0 flex-1 place-items-center overflow-y-auto rounded-xl border border-white/10 bg-zinc-950/50">
          <div className="w-full max-w-lg px-6 py-5 text-center">
            <Globe size={28} className="mx-auto mb-4 text-amber-300"/>
            <h1 className="text-xl font-semibold text-zinc-100">Open a website</h1>
            <p className="mt-2 text-sm text-zinc-400">Choose a site to browse mods or open Accounts to sign in.</p>
            <div className="my-6 flex justify-center gap-3">
              {(Object.keys(sites) as ModProvider[]).map(site =>
                <button key={site} onClick={() => void openLink(sites[site].page)}
                  className="inline-flex min-w-40 items-center justify-center gap-2 rounded-lg border border-white/10 bg-white/[0.06] px-4 py-3 text-sm font-medium text-white hover:border-amber-400/50 hover:bg-amber-400/10">
                  <img className="h-5 w-5 object-contain" alt="" src={`/helpy/icons/${site}.png`}/>{sites[site].label}
                </button>)}
            </div>
            <p className="mt-5 text-xs text-zinc-400">Archives go straight to Downloads. Sync asks you to review them before installing.</p>
          </div>
        </div>}
    </section>
  );
}
