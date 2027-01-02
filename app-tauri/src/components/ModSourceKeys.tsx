import { useState } from "react";
import { openUrl } from "@tauri-apps/plugin-opener";
import { CheckCircle2, ExternalLink, Eye, EyeOff, Loader2, Trash2 } from "lucide-react";
import type { AppSettings } from "../types";
import { api } from "../lib/tauri";
import { notifyAuthorIdentityChanged } from "../lib/verifiedAuthor";
import {
  CURSEFORGE_API_KEYS_URL,
  NEXUS_API_KEYS_URL,
} from "../lib/providerRoute";
import { ProviderBadge, type ModProvider } from "./ProviderBadge";

interface Props {
  settings: AppSettings;
  disabled?: boolean;
  accounts?: boolean;
  onKeySetup: (provider: ModProvider) => void;
}

const KEY_PORTALS: Record<ModProvider, { label: string; url: string; placeholder: string; hint: string }> = {
  nexus: {
    label: "Get Nexus API Key",
    url: NEXUS_API_KEYS_URL,
    placeholder: "Paste Nexus Personal API Key…",
    hint: "Enables Mod Manager Download links, direct downloads, endorsements & mod authoring.",
  },
  curseforge: {
    label: "Get CurseForge API Key",
    url: CURSEFORGE_API_KEYS_URL,
    placeholder: "Paste CurseForge Core API Key…",
    hint: "Enables live CurseForge catalog search, page pull & direct downloads.",
  },
};

export function ModSourceKeys({ settings, disabled }: Props) {
  const [inputs, setInputs] = useState<Record<ModProvider, string>>({
    nexus: "",
    curseforge: "",
  });
  const [showKey, setShowKey] = useState<Record<ModProvider, boolean>>({
    nexus: false,
    curseforge: false,
  });
  const [saving, setSaving] = useState<ModProvider | null>(null);
  const [feedback, setFeedback] = useState<{ kind: "ok" | "err"; text: string } | null>(null);

  async function saveKey(id: ModProvider, value: string) {
    setSaving(id);
    setFeedback(null);
    try {
      if (id === "nexus") {
        await api.saveNexusApiKey(value.trim());
        notifyAuthorIdentityChanged();
      } else {
        await api.saveCurseforgeApiKey(value.trim());
      }
      setInputs((prev) => ({ ...prev, [id]: "" }));
      window.dispatchEvent(new Event("sync-credentials-changed"));
      setFeedback({
        kind: "ok",
        text: value.trim()
          ? `${id === "nexus" ? "Nexus Mods" : "CurseForge"} API key verified and saved.`
          : `${id === "nexus" ? "Nexus Mods" : "CurseForge"} API key removed.`,
      });
    } catch (err) {
      setFeedback({ kind: "err", text: String(err) });
    } finally {
      setSaving(null);
    }
  }

  return (
    <div className="space-y-3">
      <div className="divide-y divide-white/10">
        {(["nexus", "curseforge"] as const).map((id) => {
          const saved =
            id === "nexus"
              ? settings.nexusApiKeyConfigured
              : settings.curseforgeApiKeyConfigured;
          const meta = KEY_PORTALS[id];
          const isBusy = Boolean(disabled) || saving === id;

          return (
            <div key={id} className="py-3.5 space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <ProviderBadge provider={id} />
                  <span
                    className={`px-2 py-0.5 rounded-full text-[10.5px] font-semibold ${
                      saved
                        ? "bg-emerald-500/15 text-emerald-300 border border-emerald-400/30"
                        : "bg-zinc-500/20 text-zinc-400"
                    }`}
                  >
                    {saved ? "Connected" : "Optional"}
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() =>
                    void openUrl(meta.url).catch((e) =>
                      setFeedback({ kind: "err", text: String(e) })
                    )
                  }
                  className="inline-flex items-center gap-1 text-[11px] font-medium text-amber-300 hover:text-amber-200 hover:underline"
                >
                  {meta.label} <ExternalLink size={11} />
                </button>
              </div>

              <div className="flex flex-wrap sm:flex-nowrap items-center gap-2">
                <div className="relative flex-1 min-w-[200px]">
                  <input
                    type={showKey[id] ? "text" : "password"}
                    autoComplete="off"
                    spellCheck={false}
                    disabled={isBusy}
                    value={inputs[id]}
                    onChange={(e) =>
                      setInputs((prev) => ({ ...prev, [id]: e.target.value }))
                    }
                    onKeyDown={(e) => {
                      if (e.key === "Enter" && inputs[id].trim()) {
                        e.preventDefault();
                        void saveKey(id, inputs[id]);
                      }
                    }}
                    placeholder={
                      saved ? "Key saved — paste a new key to replace…" : meta.placeholder
                    }
                    className="w-full h-8 rounded-lg border border-white/10 bg-black/40 pl-3 pr-8 text-xs text-zinc-100 placeholder:text-zinc-500 focus:border-amber-300/55 focus:outline-none"
                  />
                  <button
                    type="button"
                    aria-label={showKey[id] ? "Hide key" : "Show key"}
                    onClick={() =>
                      setShowKey((prev) => ({ ...prev, [id]: !prev[id] }))
                    }
                    className="absolute right-2 top-1/2 -translate-y-1/2 text-zinc-500 hover:text-zinc-200"
                  >
                    {showKey[id] ? <EyeOff size={13} /> : <Eye size={13} />}
                  </button>
                </div>

                <button
                  type="button"
                  disabled={isBusy || !inputs[id].trim()}
                  onClick={() => void saveKey(id, inputs[id])}
                  className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-amber-400 hover:bg-amber-300 px-3 text-xs font-semibold text-zinc-950 disabled:opacity-40 shrink-0"
                >
                  {saving === id && <Loader2 size={12} className="animate-spin" />}
                  {saving === id ? "Verifying…" : "Save"}
                </button>

                {saved && (
                  <button
                    type="button"
                    disabled={isBusy}
                    onClick={() => void saveKey(id, "")}
                    title={`Remove saved ${id === "nexus" ? "Nexus Mods" : "CurseForge"} key`}
                    className="inline-flex h-8 items-center gap-1 rounded-lg border border-rose-400/25 bg-rose-500/10 hover:bg-rose-500/20 px-2.5 text-xs text-rose-200 disabled:opacity-40 shrink-0"
                  >
                    <Trash2 size={12} /> Remove
                  </button>
                )}
              </div>

              <p className="text-[11px] text-zinc-500">{meta.hint}</p>
            </div>
          );
        })}
      </div>

      {feedback && (
        <p
          role={feedback.kind === "err" ? "alert" : "status"}
          className={`rounded-lg border px-3 py-2 text-xs flex items-center gap-2 ${
            feedback.kind === "ok"
              ? "border-emerald-400/25 bg-emerald-500/10 text-emerald-200"
              : "border-rose-400/25 bg-rose-500/10 text-rose-200"
          }`}
        >
          {feedback.kind === "ok" && <CheckCircle2 size={13} className="shrink-0" />}
          <span>{feedback.text}</span>
        </p>
      )}
    </div>
  );
}
