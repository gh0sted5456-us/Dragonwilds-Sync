import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";

const regions = [
  ["Other regions", "", "For account privacy questions, contact the service you use or your local privacy authority."],
  ["Australia", "AU", "Office of the Australian Information Commissioner · oaic.gov.au"],
  ["Canada", "CA", "Office of the Privacy Commissioner of Canada · priv.gc.ca"],
  ["European Economic Area", "AT BE BG HR CY CZ DK EE FI FR DE GR HU IS IE IT LV LI LT LU MT NL NO PL PT RO SK SI ES SE", "Find your national data protection authority through the European Data Protection Board · edpb.europa.eu"],
  ["New Zealand", "NZ", "Office of the Privacy Commissioner · privacy.org.nz"],
  ["United Kingdom", "GB", "Information Commissioner’s Office · ico.org.uk"],
  ["United States", "US", "For state-specific privacy information, contact your state attorney general’s office."],
] as const;

export function PrivacyNotice() {
  const [choice, setChoice] = useState<number>();
  useEffect(() => {
    invoke<string | null>("privacy_region").then(code => {
      const index = regions.findIndex(([, codes]) => codes.split(" ").includes(code ?? ""));
      setChoice(current => current ?? Math.max(0, index));
    }).catch(() => setChoice(current => current ?? 0));
  }, []);
  return <details className="space-y-3 rounded-xl border border-white/10 bg-zinc-900/50 p-4 text-xs leading-5 text-zinc-300">
    <summary className="cursor-pointer text-sm font-semibold text-zinc-100">Privacy &amp; zero-telemetry guarantee</summary>
    <p><strong className="text-emerald-300">Zero telemetry:</strong> Dragonwilds: Sync sends <strong>zero</strong> telemetry, usage analytics, tracking beacons, or background phone-home requests anywhere. Game files, profiles, mod manifests, playtime, saves, and crash logs stay strictly on this PC. Online features only contact the providers you explicitly open or configure (Nexus Mods, CurseForge, GitHub, Ko-fi, or your chosen AI provider).</p>
    <ul className="list-disc space-y-1 pl-4">
      <li><strong>Mod sources.</strong> Searches, updates and downloads can contact Nexus Mods, CurseForge or GitHub. Manage sign-in, cookies and saved browser data in Settings → Browser privacy.</li>
      <li><strong>Multiplayer.</strong> Discovery can announce available hosts on the network. Paired computers can exchange shared files. Review Settings → Multiplayer before sharing profiles.</li>
      <li><strong>Reports and media.</strong> Review logs for names, paths and addresses before exporting or submitting them. AI chat sends your conversation and approved excerpts to the selected provider on each turn. Local chat uses Ollama on this PC. Direct ZIP review sends the reviewed files to OpenAI only after confirmation. Capture folders inside cloud storage can sync automatically.</li>
      <li><strong>Discord.</strong> Rich Presence can display your current launcher activity. Manage it under Settings → Discord.</li>
    </ul>
    <label className="flex flex-wrap items-center gap-3 text-zinc-100">Privacy guidance by region
      <select className="rounded-md border border-white/15 bg-zinc-900 p-2" value={choice ?? 0} onChange={e=>setChoice(Number(e.target.value))}>
        {regions.map(([name],i)=><option key={name} value={i}>{name}</option>)}
      </select>
    </label>
    <p role="status">{regions[choice ?? 0][2]}</p>
    <p className="text-zinc-400">Sync reads your Windows region locally to suggest guidance. Changing this list only changes the text shown here.</p>
  </details>;
}
