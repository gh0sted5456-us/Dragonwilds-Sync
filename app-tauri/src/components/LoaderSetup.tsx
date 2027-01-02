import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";
import { Box, CheckCircle2, Download, FileArchive, Loader2, PanelsTopLeft, Puzzle, SlidersHorizontal } from "lucide-react";
import type { GamePlatform } from "../types";

export function ServerLoaders({worldId,disabled,refresh,children}:{
  children?:import("react").ReactNode;
  worldId:string;disabled?:boolean;refresh?:()=>void
}) {
  const [items,setItems]=useState<Status[]>([]);
  const [releases,setReleases]=useState<Partial<Record<Loader,Release>>>({});
  const [releaseErrors,setReleaseErrors]=useState<Partial<Record<Loader,string>>>({});
  const [busy,setBusy]=useState("");
  const [feedback,setFeedback]=useState("");
  const [error,setError]=useState("");
  const [retry,setRetry]=useState(0);
  useEffect(()=>{
    let live=true;
    setItems([]);setError("");
    invoke<Status[]>("server_loaders",{worldId}).then(next=>{if(live)setItems(next)})
      .catch(e=>{if(live)setError(message(e))});
    return ()=>{live=false};
  },[worldId,retry]);
  async function run(loader?:Loader) {
    setFeedback("");setError("");
    setBusy(loader?"Installing and verifying "+names[loader]+"…":"Checking GitHub updates…");
    try{
      if(!loader){
        const targets:Loader[]=["ue4ss","runeschema","settingsmenu"];
        const settled=await Promise.allSettled(
          targets.map(t=>invoke<Release>("setup_loader_release",{loader:t,platform:"steam",github:true,server:t==="ue4ss"}))
        );
        const nextRel:Partial<Record<Loader,Release>>={};
        const nextErr:Partial<Record<Loader,string>>={};
        settled.forEach((res,idx)=>{
          const key=targets[idx];
          if(res.status==="fulfilled")nextRel[key]=res.value;
          else nextErr[key]=message(res.reason);
        });
        setReleases(prev=>({...prev,...nextRel}));
        setReleaseErrors(nextErr);
        if(!Object.keys(nextRel).length){
          setError(nextErr.ue4ss||nextErr.runeschema||nextErr.settingsmenu||"Failed to check GitHub releases.");
        }
        return;
      }
      const installed=await invoke<Status>("install_server_loader",{
        worldId,loader,release:loader==="ue4ss"?(releases.ue4ss?.id||"bundled-4.0.0"):releases[loader]?.id
      });
      setItems(prev=>prev.map(i=>i.loader===loader?installed:i));
      setFeedback(names[loader]+" installed and verified.");
      refresh?.();
    }catch(e){setError(message(e))}
    finally{setBusy("")}
  }
  const ue=items.find(i=>i.loader==="ue4ss");
  const ready=ue?.installed&&!ue.issue;
  return <div className="space-y-2 rounded-lg border border-white/10 bg-black/15 px-3 py-2 text-xs">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <strong className="text-zinc-200">Server loaders</strong>
      <button type="button" className="text-zinc-300 hover:underline disabled:opacity-50" disabled={!!busy||!items.length}
        onClick={()=>void run()}>Check GitHub updates</button>
    </div>
    {!items.length&&!error&&<p className="text-zinc-400">Checking the Win64 folder…</p>}
    {items.map(i=>{
      const githubLoader=i.loader!=="ue4ss";
      const rel=releases[i.loader];
      const relErr=releaseErrors[i.loader];
      const version=i.loader==="ue4ss"?(rel?.version||"4.0.0"):rel?.version;
      const newer=version&&isOlder(version,i.version,i.loader);
      const current=i.installed&&i.version===version&&!i.issue;
      const hint=i.loader==="settingsmenu"
        ?"Optional · Get the official Settings Menu release from GitHub."
        :"Get the official Win64 release from GitHub.";
      return <div key={i.loader} className="flex flex-wrap items-center gap-2 border-t border-white/5 pt-2">
        <div className="min-w-36 flex-1">
          <span className="font-medium">{names[i.loader]}</span>
          <span className={i.installed&&!i.issue?" text-emerald-300":" text-zinc-400"}> · {i.issue?"Incomplete":i.installed?i.version?"v"+i.version:"Installed":"Missing"}</span>
          <p className="mt-1 text-zinc-400">{i.managed?"Linked files must be updated in their source profile.":i.issue||
            (githubLoader?(ready?rel?"GitHub · v"+rel.version:relErr||hint:"Install UE4SS first."):(rel?"Sync GitHub (Clean) · Win64 v"+rel.version+" with version.dll":"Included (Sync GitHub) · Win64 4.0.0 with version.dll"))}</p>
        </div>
        {version&&!i.managed&&<button type="button" className={button}
          disabled={disabled||!!busy||!!newer||(githubLoader&&!ready)} onClick={()=>void run(i.loader)}>
          {newer?"Newer installed":current?"Reinstall":i.issue?"Repair":i.installed?"Update":"Install"}{!newer&&" "+names[i.loader]}</button>}
      </div>
    })}
    {children}
    {(busy||feedback)&&<p role="status" className="text-amber-200">{busy||feedback}</p>}
    {error&&<p role="alert" className="break-words text-rose-200">{error} <button type="button" className="underline" onClick={()=>setRetry(n=>n+1)}>Rescan</button></p>}
  </div>
}

export type Loader = "ue4ss" | "runeschema" | "settingsmenu" | "modmenu";
const names: Record<Loader, string> = { ue4ss: "UE4SS", runeschema: "RuneSchema", settingsmenu: "Settings Menu", modmenu: "Mod Menu" };
interface Status {
  loader: Loader;
  installed: boolean;
  version: string | null;
  issue: string | null;
  managed: boolean;
  project: number;
}
interface Release {
  id: string;
  fileId: number | null;
  version: string;
}
interface Props {
  platform: GamePlatform;
  folder: string;
  hasKey: boolean;
  busy: boolean;
  review: Loader | null;
  select: (loader: Loader | null) => void;
  attempt: (action: () => Promise<void>) => Promise<void>;
  connect: () => void;
  openFiles: (page: string) => Promise<void>;
  installed: () => void;
}
const button = "inline-flex items-center justify-center gap-1.5 rounded-lg border border-white/10 bg-white/[.035] px-3 py-2 text-xs font-medium text-zinc-200 hover:bg-white/[.07] disabled:opacity-45";
const apply = button + " border-amber-300/25 bg-amber-300/[.06] text-amber-100";
const message = (e: unknown) => String(e).replace(/^(Configuration error|Nexus API error): /, "");

function isOlder(release: string, local: string | null, loader: Loader) {
  if (!local) return false;
  const parts = (v: string) => v.replace(/^v/i,"").split("-")[0].split(".").map(Number);
  const a = parts(release), b = parts(local);
  if (a.length < 3 || b.length < 3) return false;
  for (let i = 0; i < (loader === "ue4ss" ? 3 : 4); i++) {
    const diff = (a[i] ?? 0) - (b[i] ?? 0);
    if (diff) return diff < 0;
  }
  return false;
}

function ReleaseRow({item, platform, github, hasKey, busy, connect, install, openFiles}: {
  item: Status; platform: GamePlatform; github: boolean; hasKey: boolean; busy: boolean;
  connect: () => void; install: (id: string) => void; openFiles: Props["openFiles"];
}) {
  const [release,setRelease] = useState<Release>();
  const [error,setError] = useState("");
  const loader = item.loader;
  useEffect(() => {
    let live = true;
    invoke<Release>("setup_loader_release", { loader, platform, github })
      .then(r => { if (live) setRelease(r); })
      .catch(e => { if (live) setError(message(e)); });
    return () => { live = false; };
  }, [loader, platform, github]);
  const older = release && isOlder(release.version,item.version,loader);
  const page = "https://www.nexusmods.com/runescapedragonwilds/mods/" + item.project + "?tab=files" +
    (release?.fileId ? "&file_id=" + release.fileId : "");
  const action = item.issue ? "Repair" : !item.installed ? "Install" : !item.version ? "Replace" : item.version === release?.version ? "Reinstall" : "Update";
  return <div className="flex items-center justify-between gap-2 py-3">
    <div className="min-w-0 flex-1">
      <p className="font-medium text-zinc-200">{github ? (loader === "ue4ss" ? "Sync GitHub (Clean)" : "GitHub") : `Nexus Mods${loader === "ue4ss" ? ` (#${item.project})` : ""}`} {release && <span className="ml-1 text-zinc-400">v{release.version}{item.version === release.version && !item.issue && " · Same version"}</span>}</p>
      {error ? <p className="mt-1 text-zinc-400">{error}</p> :
        !release ? <p className="mt-1 text-zinc-400">Checking release…</p> :
        older ? <p className="mt-1 text-amber-200">Older than your installed version</p> :
        !github ? <button className="mt-1 text-zinc-400 underline hover:text-zinc-100" disabled={busy} onClick={() => void openFiles(page)}>Finish setup and open Nexus files</button>
        : <p className="mt-1 text-zinc-400">Sync verifies the download before installing.</p>}
    </div>
    {!older && (release ?
      (!github && !hasKey ? <button type="button" className={button} disabled={busy} onClick={connect}>Set up key</button> :
      <button type="button" className={apply} disabled={busy} onClick={() => install(release.id)}>
        <Download size={13}/>{action}<span className="sr-only"> from {github ? "GitHub" : "Nexus Mods"}</span>
      </button>) :
      error && !github && <button type="button" disabled={busy} className={button} onClick={() => void openFiles(page)}>Finish &amp; open files</button>)}
  </div>;
}

export function LoaderSetup({platform,folder,hasKey,busy,review,select,attempt,connect,openFiles,installed}: Props) {
  const [items,setItems] = useState<Status[]>([]);
  const [problem,setProblem] = useState("");
  const [archive,setArchive] = useState("");
  const [done,setDone] = useState("");
  const [scan,setScan] = useState(0);
  useEffect(() => {
    let live = true;
    invoke<Status[]>("setup_loaders",{platform,folder})
      .then(result => { if (live) setItems(result); })
      .catch(e => { if (live) setProblem(message(e)); });
    return () => { live = false; };
  }, [platform,folder,scan]);
  useEffect(() => { setArchive(""); },[review]);

  if (problem) return <div className="text-xs text-amber-200">{problem}
    <button className={button+" ml-2"} onClick={() => {setProblem("");setScan(n => n + 1);}}>Rescan</button></div>;
  if (!items.length) return <p role="status" className="flex gap-2 text-xs text-zinc-400"><Loader2 size={14} className="animate-spin"/>Checking game files…</p>;
  const item = items.find(i => i.loader === review);
  const ue = items.find(i => i.loader === "ue4ss");
  function install(release: string | null) {
    if (!review) return;
    void attempt(async () => {
      const result = await invoke<Status>("install_setup_loader",{platform,folder,loader:review,release,archive:release ? null : archive});
      setItems(prev => prev.map(i => i.loader === review ? result : i));
      setDone(names[review] + " installed and verified.");
      installed();
      select(null);
    });
  }
  function browse() {
    void attempt(async () => {
      const path = await open({directory:false,multiple:false,filters:[{name:"Loader package",extensions:["zip","7z"]}]});
      if (typeof path === "string") setArchive(path);
    });
  }
  if (item) return <div className="space-y-2 text-xs">
    <p className="break-all rounded-lg bg-black/20 px-3 py-2 text-zinc-300">{folder}</p>
    <div className="divide-y divide-white/10">
      {item.loader==="ue4ss" && <div className="flex flex-wrap items-center gap-2 py-3">
        <div className="flex-1"><p className="font-medium text-zinc-200">Included with Sync · UE4SS 4.0.0</p>
          <p className="mt-1 text-zinc-400">{platform==="gamepass"?"Game Pass · WinGDK signatures":"Steam / Epic · Win64"} · Works offline</p>
        </div>
        {isOlder("4.0.0",item.version,item.loader) ? <span className="text-zinc-400">Newer version installed</span> :
          <button className={apply} type="button" disabled={busy} onClick={()=>install("bundled-4.0.0")}>
            <Box size={14}/>{item.installed?"Reinstall":"Install"} bundled copy</button>}
      </div>}
      {(item.loader === "modmenu" ? [false] : [true, false]).map(github =>
        <ReleaseRow key={item.loader+String(github)} {...{item, platform, github, hasKey, busy, connect, install, openFiles}}/>)}
      <div className="flex items-center gap-3 py-3">
        <button type="button" className={button} disabled={busy} onClick={browse}><FileArchive size={14}/>Choose archive</button>
        <span className="min-w-0 flex-1 truncate text-zinc-400" title={archive}>{archive ? archive.split(/[\\/]/).pop() : "ZIP or 7z"}</span>
        {archive && <button className={apply} disabled={busy} onClick={() => install(null)}>{item.issue ? "Repair" : item.installed ? "Update" : "Install"} from file</button>}
      </div>
    </div>
    <p className="leading-relaxed text-zinc-400">Close the game first. Applying a package changes this game folder immediately. Existing mods and settings stay in place.</p>
    {busy && <p role="status" className="flex gap-2 text-amber-200"><Loader2 className="animate-spin" size={14}/>Working…</p>}
  </div>;
  return <div className="text-xs">
    <div className="divide-y divide-white/10 rounded-xl border border-white/10 bg-black/15 px-4">
      {items.map(i => {
        const needsUE = i.loader !== "ue4ss" && (!ue?.installed || !!ue.issue);
        const Icon = i.loader === "runeschema"
          ? Puzzle
          : i.loader === "settingsmenu"
            ? SlidersHorizontal
            : i.loader === "modmenu"
              ? PanelsTopLeft
              : Box;
        const ready = i.installed && !i.issue;
        const description = needsUE
          ? "Install UE4SS first to use " + names[i.loader] + "."
          : i.loader === "runeschema"
            ? "Loads RuneSchema content, building & RSSaves mods (GitHub & Nexus #570)."
            : i.loader === "settingsmenu"
              ? "Optional · In-game & LAN mod settings hub (GitHub & Nexus #939 · fulfills Mod Menu)."
              : i.loader === "modmenu"
                ? "Optional · In-game mod settings menu by Maxxfilth (Nexus #548)."
                : "Loads Lua and native mods (Clean Sync GitHub builds · NX #935 / #4).";
        return <div key={i.loader} className="flex items-center gap-3 py-4">
          <Icon size={19} className="shrink-0 text-zinc-400"/>
          <div className="min-w-0 flex-1 space-y-1">
            <div className="flex items-center gap-2">
              <strong className="text-sm">{names[i.loader]}</strong>
              <span className={ready ? "text-emerald-300" : i.issue ? "text-amber-200" : "text-zinc-400"}>
                {i.issue ? "Incomplete" : i.installed ? "Installed" : "Not installed"}{i.version && " · v" + i.version}
              </span>
            </div>
            <p className="leading-relaxed text-zinc-400">{i.managed ? "Linked or profile-managed. Update the source in Profiles & Mods." :
              i.issue ?? description}</p>
          </div>
          {!i.managed && <button type="button" disabled={busy || needsUE} className={button}
            onClick={() => {setDone("");select(i.loader);}}>
            {i.issue ? "Repair" : i.installed ? "Check updates" : "Install"}<span className="sr-only"> {names[i.loader]}</span>
          </button>}
        </div>;
      })}
    </div>
    {done && <p role="status" className="mt-3 flex items-center gap-2 text-emerald-300"><CheckCircle2 size={14}/>{done}</p>}
  </div>;
}
