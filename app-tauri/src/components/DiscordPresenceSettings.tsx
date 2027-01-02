import { useEffect, useState } from "react";
import { api } from "../lib/tauri";

import type { usePresence } from "../lib/presence";

export function DiscordPresenceSettings({ connected, onSave,options,toggle }:ReturnType<typeof usePresence>) {
  const [application, setApplication] = useState("");
  const [saved, setSaved] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    let current = true;
    api.getDiscordPresence().then(id => {
      if (!current) return;
      setApplication(id);
      setSaved(id);
    }).catch(error => { if (current) setError(String(error)); });
    return () => { current = false; };
  }, []);

  async function save(id: string | null) {
    setSaving(true);
    setError("");
    try {
      const updated = await api.saveDiscordPresence(id);
      setApplication(updated);
      setSaved(updated);
      await onSave();
    } catch (error) {
      setError(String(error));
    } finally {
      setSaving(false);
    }
  }

  return (
    <section className="presence-settings" aria-labelledby="discord-presence-title">
      <img src="/helpy/icons/discord.png" alt="" width={24} height={24} />
      <div className="min-w-0 flex-1 space-y-3">
        <div>
          <h2 id="discord-presence-title">Discord Rich Presence</h2>
          <p>Show what you’re doing in the launcher on your Discord profile.</p>
        </div>
        {saved !== null && (
          <>
            <div className="flex flex-wrap items-center gap-3">
              <p role="status">{saved ? connected ? "Connected to Discord" : "Waiting for the Discord desktop app" : "Off"}</p>
              {saved ? (
                <button type="button" disabled={saving} onClick={() => void save("")}>Turn off</button>
              ) : (
                <button type="button" disabled={saving} onClick={() => void save(null)}>Turn on</button>
              )}
            </div>
            {saved&&<div className="space-y-2 rounded-lg border border-white/10 bg-black/15 p-3">
              {([["store","Active storefront"],["titles","Public mod titles in Details and Files"],["counts","Enabled mod count on Home and Profiles"],["worldDetails","World type and difficulty from Game Integration"],["worldNames","Server or multiplayer world name when available"]] as const).map(([field,label])=>
                <label key={field} className="flex cursor-pointer items-center gap-2 text-xs">
                  <input type="checkbox" className="accent-amber-300" disabled={field==="worldNames"&&!options.worldDetails} checked={options[field]} onChange={()=>toggle(field)}/>{label}
                </label>)}
              <p>Discord shows game activity while Dragonwilds is running and launcher activity otherwise. World details require the updated companion. Names are optional and visible to others on Discord. Private tabs share only the provider.</p>
            </div>}
            <details>
              <summary className="w-fit cursor-pointer rounded text-xs text-zinc-300">Use a custom Discord app</summary>
              <form onSubmit={event => { event.preventDefault(); void save(application); }}>
                <label htmlFor="discord-application">Application ID</label>
                <input id="discord-application" inputMode="numeric" value={application} maxLength={20}
                  onChange={event => setApplication(event.target.value)} />
                <button type="submit" disabled={saving || !application.trim() || application.trim() === saved}>Save</button>
                {saved && <button type="button" disabled={saving} onClick={() => void save(null)}>Use launcher default</button>}
              </form>
            </details>
          </>
        )}
        {error && <p role="alert">{error}</p>}
      </div>
    </section>
  );
}
