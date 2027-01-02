import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useTauriEvent } from "../lib/useTauriEvent";
import { confirm } from "./ConfirmationDialog";
import { ShieldCheck } from "lucide-react";
import { ProviderBadge, type ModProvider } from "./ProviderBadge";

type SiteOptions = { passwords: boolean; autofill: boolean; allowAds: boolean };
type Privacy = Record<ModProvider, boolean> & {
  webkitgtk?: boolean;
  blockAds: boolean;
  nexusOptions: SiteOptions;
  curseforgeOptions: SiteOptions;
};

export function BrowserPrivacy() {
  const [options, setOptions] = useState<Privacy>();
  const linux=options?.webkitgtk;
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");

  useTauriEvent<Privacy>("browser-privacy-changed",({payload})=>setOptions(payload));
  useEffect(() => {
    let active = true;
    invoke<Privacy>("browser_privacy")
      .then(v => { if (active) setOptions(v); })
      .catch(error => { if (active) setNotice(String(error)); });
    return () => { active = false; };
  }, []);

  async function save(next: Privacy) {
    setBusy(true);
    try {
      await invoke("save_browser_privacy", {options: next});
      setOptions(next);
      setNotice("Saved. Reload open pages to see filtering changes.");
    } catch (error) { setNotice(String(error)); }
    finally { setBusy(false); }
  }

  async function clear(provider: ModProvider) {
    const name = provider === "nexus" ? "Nexus Mods" : "CurseForge";
    if (!await confirm(`Sign out of ${name} in Sync and remove ${linux?"cookies and cache":"saved passwords, form entries, cookies and cache"} from its local browser profile? Your API key and downloaded mods will stay in place.`,
      {title: "Clear saved data", kind: "warning",okLabel:"Clear data"})) return;
    setBusy(true);
    try {
      await invoke("clear_browser_session", {provider});
      setNotice(linux?`Requested clearing of ${name} website data in WebKitGTK.`:`Cleared the ${name} browser data on this computer.`);
    } catch (error) { setNotice(String(error)); }
    finally { setBusy(false); }
  }

  return (
    <section className="space-y-4 rounded-xl border border-white/10 bg-zinc-900/65 p-5 text-sm text-zinc-300">
      <h2 className="flex items-center gap-2 text-base font-semibold text-white">
        <ShieldCheck className="text-amber-300" size={18}/> Sign-in and ad blocking
      </h2>
      <p className="text-xs leading-relaxed text-zinc-400">
        Persistent sign-in is enabled by default so your Nexus Mods and CurseForge logins stay signed in across restarts and Sync updates (stored in your local Sync app-data folder outside the install directory). Close a site&apos;s tabs before toggling private mode, or use Clear saved data anytime.
      </p>
      {options && (
        <fieldset disabled={busy} className="space-y-3">
          <div className="space-y-1.5 rounded-lg border border-white/10 bg-black/20 p-3">
            <label className="flex items-center gap-2 font-medium text-white">
              <input type="checkbox" checked={options.blockAds} className="accent-amber-400"
                onChange={event => void save({...options, blockAds:event.target.checked})} />
              {linux?"Hide ad spaces":"Block ads and trackers"}
            </label>
            <p className="text-xs leading-relaxed text-zinc-400">
              {options.blockAds
                ? linux?"Sync hides known ad spaces on mod pages. WebKitGTK can still load ads and trackers.":"A local list blocks known ad and tracking domains. Allow ads on a single site below if a page needs them."
                : "Filtering is off in both browsers. Your site exceptions are saved."}
            </p>
          </div>
          {(["nexus", "curseforge"] as const).map(provider => {
            const label = provider === "nexus" ? "Nexus Mods" : "CurseForge";
            const key = provider === "nexus" ? "nexusOptions" : "curseforgeOptions";
            const site = options[key];
            const remember = options[provider];
            const toggle = (option: keyof SiteOptions, checked: boolean) =>
              void save({...options, [key]:{...site, [option]:checked}});
            return (
              <div key={provider} className="space-y-3 rounded-lg border border-white/10 bg-black/20 p-3">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <ProviderBadge provider={provider}/>
                  <button type="button" onClick={() => void clear(provider)} aria-label={`Clear saved data for ${label}`}
                    className="rounded-md border border-white/10 px-3 py-1.5 text-xs hover:bg-white/10">Clear saved data</button>
                </div>
                <div className="grid gap-x-4 gap-y-3 text-xs sm:grid-cols-2">
                  <label className="flex items-center gap-2">
                    <input type="checkbox" checked={remember} className="accent-amber-400"
                      aria-label={`Remember ${label} sign-in`} onChange={event => {
                        const enabled = event.target.checked;
                        void save({...options, [provider]:enabled, [key]:enabled ? site : {...site, passwords:false, autofill:false}});
                      }}/>
                    Remember sign-in
                  </label>
                  <label className={`flex items-center gap-2 ${options.blockAds ? "" : "opacity-50"}`}>
                    <input type="checkbox" checked={site.allowAds} disabled={!options.blockAds} className="accent-amber-400"
                      aria-label={`Allow ads on ${label}`} onChange={event => toggle("allowAds", event.target.checked)} />
                    Allow ads on this site
                  </label>
                  {!linux&&([["passwords", "Save passwords"], ["autofill", "Autofill forms"]] as const).map(([option, text]) => (
                    <label key={option} className={`flex items-center gap-2 ${remember ? "" : "opacity-50"}`}>
                      <input type="checkbox" checked={remember && site[option]} disabled={!remember} className="accent-amber-400"
                        aria-label={`${text} for ${label}`} onChange={event => toggle(option, event.target.checked)} />
                      {text}
                    </label>
                  ))}
                </div>
              </div>
            );
          })}
          {!linux&&<p className="text-xs leading-relaxed text-zinc-400">
            WebView2 manages saved passwords and form entries. Anyone using this Windows account may have access. Turning off password saving stops new prompts. Previously saved passwords may still fill until you clear saved data.
          </p>}
        </fieldset>
      )}
      <p role="status" className="text-xs text-amber-200">{notice}</p>
      <div className="space-y-1 border-t border-white/10 pt-3 text-xs leading-relaxed text-zinc-400">
        <h3 className="font-medium text-zinc-200">What goes online</h3>
        <p>Sync has no built-in usage analytics or automatic crash uploads. Online feeds, downloads, sign-ins and sharing contact their services. Websites have their own data practices. {!linux&&"Windows controls WebView2 diagnostics."}</p>
      </div>
    </section>
  );
}
