import { useEffect, useRef, useState } from "react";
import { openUrl } from "@tauri-apps/plugin-opener";
import {
  CheckCircle2,
  ExternalLink,
  Eye,
  EyeOff,
  KeyRound,
  Loader2,
  Trash2,
  X,
} from "lucide-react";
import type { ModProvider } from "./ProviderBadge";
import {
  CURSEFORGE_API_KEYS_URL,
  NEXUS_API_KEYS_URL,
} from "../lib/providerRoute";

const NAMES: Record<ModProvider, string> = {
  nexus: "Nexus Mods",
  curseforge: "CurseForge",
};

const KEY_URLS: Record<ModProvider, string> = {
  nexus: NEXUS_API_KEYS_URL,
  curseforge: CURSEFORGE_API_KEYS_URL,
};

const PRIMARY =
  "inline-flex items-center justify-center gap-1.5 rounded-lg bg-amber-400 hover:bg-amber-300 px-3.5 py-2 text-xs font-semibold text-zinc-950 disabled:opacity-45 transition-colors";
const SECONDARY =
  "inline-flex items-center justify-center gap-1.5 rounded-lg border border-white/10 bg-white/[.04] hover:bg-white/[.09] px-3 py-2 text-xs font-medium text-zinc-200 disabled:opacity-45 transition-colors";

interface Props {
  initial: ModProvider;
  accounts?: boolean;
  connected: Record<ModProvider, boolean>;
  pending: boolean;
  save: (provider: ModProvider, key: string) => Promise<void>;
  close: (resume: boolean) => void;
}

export function ApiKeyGuide({ initial, connected, pending, save, close }: Props) {
  const modal = useRef<HTMLDialogElement>(null);
  const field = useRef<HTMLInputElement>(null);
  const [provider, setProvider] = useState<ModProvider>(initial);
  const [keyInput, setKeyInput] = useState("");
  const [showKey, setShowKey] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [savedNotice, setSavedNotice] = useState("");

  const name = NAMES[provider];
  const isConnected = connected[provider];

  useEffect(() => {
    const dialog = modal.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);

  useEffect(() => {
    setKeyInput("");
    setError("");
    setSavedNotice("");
    setShowKey(false);
    field.current?.focus();
  }, [provider]);

  async function openPortal(url: string) {
    try {
      await openUrl(url);
      setError("");
    } catch {
      setError("Could not open your default browser. Open: " + url);
    }
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    const clean = keyInput.trim();
    if (saving || !clean) return;
    setSaving(true);
    setError("");
    setSavedNotice("");
    try {
      await save(provider, clean);
      setKeyInput("");
      if (pending) {
        close(true);
        return;
      }
      setSavedNotice(`${name} API key verified and saved to Windows Credential Manager.`);
    } catch (err) {
      setError(String(err));
    } finally {
      setSaving(false);
    }
  }

  async function handleRemove() {
    if (saving) return;
    setSaving(true);
    setError("");
    setSavedNotice("");
    try {
      await save(provider, "");
      setSavedNotice(`${name} API key removed from this PC.`);
    } catch (err) {
      setError(String(err));
    } finally {
      setSaving(false);
    }
  }

  return (
    <dialog
      ref={modal}
      data-key-setup
      aria-modal="true"
      aria-labelledby="api-guide-title"
      onCancel={(e) => {
        e.preventDefault();
        if (!saving) close(false);
      }}
      className="m-auto w-[min(520px,94vw)] max-h-[90vh] overflow-y-auto rounded-2xl border border-white/10 bg-[#141419] p-0 text-sm text-zinc-100 shadow-2xl backdrop:bg-black/70"
    >
      <header className="flex items-center gap-3 border-b border-white/10 px-5 py-4">
        <KeyRound size={18} className="text-amber-200" />
        <h2 id="api-guide-title" className="mr-auto font-semibold">
          {pending ? `Connect ${name} to continue` : "Connect API Keys"}
        </h2>
        <button
          type="button"
          disabled={saving}
          aria-label="Close setup"
          onClick={() => close(false)}
          className="rounded p-1 text-zinc-400 hover:text-white"
        >
          <X size={16} />
        </button>
      </header>

      <div className="space-y-4 p-5">
        {!pending && (
          <div role="group" aria-label="Choose a provider" className="flex gap-1 rounded-lg bg-black/30 p-1">
            {(["nexus", "curseforge"] as const).map((id) => (
              <button
                key={id}
                type="button"
                aria-pressed={id === provider}
                disabled={saving}
                onClick={() => setProvider(id)}
                className={`flex flex-1 items-center justify-center gap-2 rounded-md py-2 text-xs font-medium transition-colors ${
                  provider === id
                    ? "bg-white/10 text-white"
                    : "text-zinc-400 hover:text-white"
                }`}
              >
                <img alt="" className="h-4 w-4 object-contain" src={`/helpy/icons/${id}.png`} />
                {NAMES[id]}
                {connected[id] && (
                  <CheckCircle2 size={13} className="text-emerald-300" aria-label="Saved" />
                )}
              </button>
            ))}
          </div>
        )}

        <div className="rounded-xl border border-white/[.08] bg-black/25 p-3.5 space-y-2.5 text-xs">
          <div className="flex items-center justify-between gap-2">
            <span className="font-semibold text-zinc-100">
              {name} Personal API Key
            </span>
            <span
              className={`px-2 py-0.5 rounded-full text-[10.5px] font-semibold ${
                isConnected
                  ? "bg-emerald-500/15 text-emerald-300 border border-emerald-400/30"
                  : "bg-zinc-500/20 text-zinc-400"
              }`}
            >
              {isConnected ? "Connected" : "Not connected"}
            </span>
          </div>
          <p className="text-zinc-400 leading-relaxed">
            {provider === "nexus"
              ? "Opens Nexus Mods Settings → API Keys in your default browser. Scroll to Personal API Key, copy it, and paste it below."
              : "Opens the CurseForge Console API Keys page in your default browser. Copy your Core API key and paste it below for live search & downloads."}
          </p>
          <button
            type="button"
            className={SECONDARY + " border-amber-300/30 text-amber-200"}
            onClick={() => void openPortal(KEY_URLS[provider])}
          >
            <ExternalLink size={13} /> Get {name} API Key
          </button>
        </div>

        <form className="space-y-3" onSubmit={handleSubmit}>
          <label className="block text-xs font-medium text-zinc-200" htmlFor="personal-api-key">
            Paste {name} API Key
          </label>
          <div className="flex items-center gap-2">
            <div className="relative flex-1">
              <input
                id="personal-api-key"
                ref={field}
                type={showKey ? "text" : "password"}
                autoComplete="off"
                spellCheck={false}
                readOnly={saving}
                value={keyInput}
                onChange={(e) => {
                  setKeyInput(e.target.value);
                  setError("");
                }}
                placeholder={
                  isConnected
                    ? `Paste a new ${name} key to replace the saved one…`
                    : `Paste your ${name} API key here…`
                }
                className="w-full rounded-lg border border-white/10 bg-black/35 pl-3 pr-9 py-2.5 text-xs text-zinc-100 placeholder:text-zinc-500 focus:border-amber-300/60 focus:outline-none"
              />
              <button
                type="button"
                onClick={() => setShowKey((v) => !v)}
                aria-label={showKey ? "Hide key" : "Show key"}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-zinc-500 hover:text-zinc-200"
              >
                {showKey ? <EyeOff size={14} /> : <Eye size={14} />}
              </button>
            </div>
            <button type="submit" disabled={saving || !keyInput.trim()} className={PRIMARY}>
              {saving && <Loader2 className="animate-spin" size={13} />}
              {saving ? "Verifying…" : "Verify & Save"}
            </button>
          </div>
          <p className="text-[11px] text-zinc-500">
            Verified directly with {name} and stored locally in Windows Credential Manager.
          </p>
        </form>

        {savedNotice && (
          <p
            role="status"
            className="rounded-lg border border-emerald-400/25 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-200 flex items-center gap-2"
          >
            <CheckCircle2 size={14} className="shrink-0" />
            {savedNotice}
          </p>
        )}

        {error && (
          <p
            role="alert"
            className="break-words rounded-lg border border-rose-300/25 bg-rose-500/10 p-3 text-xs text-rose-200"
          >
            {error}
          </p>
        )}

        <footer className="flex items-center justify-between gap-2 border-t border-white/10 pt-3">
          {isConnected ? (
            <button
              type="button"
              disabled={saving}
              onClick={() => void handleRemove()}
              className="inline-flex items-center gap-1.5 rounded-lg border border-rose-400/25 bg-rose-500/10 hover:bg-rose-500/20 px-3 py-1.5 text-xs text-rose-200 disabled:opacity-45"
            >
              <Trash2 size={12.5} /> Remove Key
            </button>
          ) : (
            <span />
          )}
          <button
            type="button"
            disabled={saving}
            onClick={() => close(false)}
            className={SECONDARY}
          >
            Done
          </button>
        </footer>
      </div>
    </dialog>
  );
}
