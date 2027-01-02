import { useEffect, useState } from "react";
import {openUrl} from "@tauri-apps/plugin-opener";
import { invoke } from "@tauri-apps/api/core";
import { ArrowRight, Globe, KeyRound, Loader2 } from "lucide-react";
import { api } from "../lib/tauri";
import { CURSEFORGE_HUB_URL, type ModProvider } from "./ProviderBadge";

const primary="inline-flex items-center gap-2 rounded-lg border border-amber-300/25 bg-amber-300/10 px-3 py-2 font-semibold text-amber-100 hover:bg-amber-300/15";
const secondary="inline-flex items-center gap-2 rounded-lg border border-white/10 px-3 py-2 text-zinc-200 hover:bg-white/5";
type Props = {
  provider: ModProvider;
  connected: boolean;
  configure: () => void;
  close: () => void;
  busy: boolean;
  setBusy: (busy: boolean) => void;
};

// Each site's browser profile is separate from the API credential. Do not
// infer a login from the presence of cookies or a page title.
export function ProviderAccount({provider,connected,configure,close,busy,setBusy}:Props){
  const [remembered,setRemembered]=useState<boolean>();
  const [remember,choose]=useState(false);
  const [error,fail]=useState("");
  const [status,report]=useState("");
  const nexus=provider==="nexus";
  useEffect(()=>{
    let live=true;
    invoke<Record<ModProvider,boolean>>("browser_privacy").then(p=>{
      if(live){setRemembered(p[provider]);choose(p[provider])}
    }).catch(()=>{if(live)fail("Could not read browser preferences. Check Browser privacy.")});
    return ()=>{live=false};
  },[provider]);
  async function open(){
    setBusy(true);fail("");
    try{
      if(remembered!==undefined && remember!==remembered){
        await invoke("set_provider_session",{provider,remember});
        setRemembered(remember);
      }
      if(nexus)await api.browseNexus("https://users.nexusmods.com/login?redirect_to="+encodeURIComponent("https://www.nexusmods.com/games/runescapedragonwilds/mods"));
      else await api.browseCurseforge(CURSEFORGE_HUB_URL);
      close();
    }catch(e){fail(String(e))}
    finally{setBusy(false)}
  }
  async function check(){
    setBusy(true);fail("");report("");
    try{report(await invoke<string>("check_provider_access",{provider}))}
    catch(e){fail(String(e))}
    finally{setBusy(false)}
  }
  return <fieldset disabled={busy} className="space-y-4 text-xs leading-relaxed text-zinc-300">
    <section className="space-y-3">
      <h3 className="flex items-center gap-2 font-semibold text-sm text-white"><Globe size={15}/>Website sign-in
        <span className="rounded border border-amber-200/20 px-1.5 text-[10px] font-normal text-amber-200">Experimental</span>
      </h3>
      <p>{nexus?"Sign in on Nexus Mods inside Sync to track or endorse mods and download files from the Files tab.":"Choose Log in on the Dragonwilds page inside Sync. Follow projects and download files using the controls on CurseForge."} Sync asks you to review each mod archive.</p>
      <label className="flex items-center gap-2"><input className="accent-amber-200" type="checkbox" disabled={remembered===undefined} checked={remember} onChange={e=>choose(e.target.checked)}/>Remember this website session on this PC</label>
      <p className="text-zinc-400">{remember?"Use only on a trusted device.":"New tabs will use private browsing."} Clear saved site data in Settings → Browser privacy.</p>
      <button type="button" className={primary} disabled={remembered===undefined} onClick={open}>{nexus?"Sign in to Nexus Mods":"Open CurseForge to sign in"}<ArrowRight size={14}/></button>
      {nexus&&<p className="text-zinc-400">If Nexus blocks this window, <button type="button" className="text-amber-200 hover:underline" onClick={()=>void openUrl("https://users.nexusmods.com/login").catch(e=>fail(String(e)))}>open in your default browser</button>. That session stays in your browser. Use a personal key below for launcher downloads.</p>}
    </section>
    <section className="space-y-3 border-t border-white/10 pt-4">
      <h3 className="flex items-center gap-2 text-sm font-semibold text-white"><KeyRound size={15}/>Launcher API
        <span className={"ml-auto text-xs font-normal "+(connected?"text-emerald-300":"text-zinc-400")}>{connected?"Key saved":"Optional"}</span>
      </h3>
      <p>Website sign-in does not link the API. {nexus?"Add a personal key for Mod Manager Download links, eligible direct downloads and endorsements.":"A personal key enables live catalog search and direct downloads where the author permits them."}</p>
      <div className="flex flex-wrap gap-2">
        <button type="button" className={secondary} onClick={configure}>{connected?"Manage API key":"Set up API key"}</button>
        {connected&&<button type="button" className={secondary} onClick={check}>Check API access</button>}
      </div>
      {status&&<p role="status" className="text-emerald-300">{status}</p>}
    </section>
    {busy&&<Loader2 size={15} className="animate-spin"/>}
    {error&&<p role="alert" className="break-words text-rose-200">{error}</p>}
  </fieldset>;
}
