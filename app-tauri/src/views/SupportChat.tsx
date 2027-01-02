import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";
import { openUrl } from "@tauri-apps/plugin-opener";
import {
  BookmarkPlus,
  Check,
  ExternalLink,
  FilePlus2,
  FileText,
  FolderOpen,
  MessageCircle,
  Pencil,
  Plus,
  RefreshCw,
  Send,
  Sparkles,
  Trash2,
  X,
} from "lucide-react";
import { safeStorageGet, safeStorageSet } from "../lib/storage";
import type { CrashReport } from "../types";

const PROVIDER_META = {
  gemini: {
    label: "Google Gemini / Antigravity",
    short: "Gemini",
    local: false,
    defaultModel: "gemini-3.5-flash-lite",
    presets: [
      { id: "gemini-3.5-flash-lite", label: "Gemini 3.5 Flash-Lite (Recommended)" },
      { id: "gemini-3.5-flash", label: "Gemini 3.5 Flash (Balanced)" },
      { id: "gemini-3.5-pro", label: "Gemini 3.5 Pro (Deep Reasoning)" },
      { id: "gemini-2.5-pro", label: "Gemini 2.5 Pro" },
      { id: "gemini-2.5-flash", label: "Gemini 2.5 Flash (Legacy)" },
    ],
    keyHint: "AIza… (Google AI Studio API key)",
    keyUrl: "https://aistudio.google.com/apikey",
    keyUrlLabel: "Get Gemini API key",
  },
  claude: {
    label: "Anthropic Claude",
    short: "Claude",
    local: false,
    defaultModel: "claude-sonnet-4-5",
    presets: [
      { id: "claude-sonnet-4-5", label: "Claude Sonnet 4.5 (Balanced)" },
      { id: "claude-opus-4-5", label: "Claude Opus 4.5 (Flagship)" },
      { id: "claude-opus-4-1", label: "Claude Opus 4.1" },
      { id: "claude-haiku-4-5", label: "Claude Haiku 4.5 (Fast)" },
      { id: "claude-3-5-haiku-latest", label: "Claude 3.5 Haiku" },
    ],
    keyHint: "sk-ant-… (Anthropic API key)",
    keyUrl: "https://console.anthropic.com/settings/keys",
    keyUrlLabel: "Get Claude API key",
  },
  openai: {
    label: "OpenAI",
    short: "OpenAI",
    local: false,
    defaultModel: "gpt-4.1-mini",
    presets: [
      { id: "gpt-4.1-mini", label: "GPT-4.1 Mini (Fast)" },
      { id: "gpt-4.1", label: "GPT-4.1 (Flagship)" },
      { id: "gpt-5", label: "GPT-5" },
      { id: "gpt-5-mini", label: "GPT-5 Mini" },
      { id: "o4-mini", label: "o4-mini (Reasoning)" },
      { id: "o3", label: "o3 (Deep Reasoning)" },
    ],
    keyHint: "sk-… (OpenAI API key)",
    keyUrl: "https://platform.openai.com/api-keys",
    keyUrlLabel: "Get OpenAI API key",
  },
  xai: {
    label: "xAI Grok",
    short: "Grok",
    local: false,
    defaultModel: "grok-3-mini",
    presets: [
      { id: "grok-3-mini", label: "Grok 3 Mini (Fast)" },
      { id: "grok-3", label: "Grok 3" },
      { id: "grok-4", label: "Grok 4 (Flagship)" },
    ],
    keyHint: "xai-… (xAI API key)",
    keyUrl: "https://console.x.ai/",
    keyUrlLabel: "Get xAI API key",
  },
  deepseek: {
    label: "DeepSeek",
    short: "DeepSeek",
    local: false,
    defaultModel: "deepseek-chat",
    presets: [
      { id: "deepseek-chat", label: "DeepSeek Chat (Recommended)" },
      { id: "deepseek-reasoner", label: "DeepSeek Reasoner (R1)" },
    ],
    keyHint: "sk-… (DeepSeek API key)",
    keyUrl: "https://platform.deepseek.com/api_keys",
    keyUrlLabel: "Get DeepSeek API key",
  },
  openrouter: {
    label: "OpenRouter (All models)",
    short: "OpenRouter",
    local: false,
    defaultModel: "google/gemini-2.5-flash",
    presets: [
      { id: "google/gemini-2.5-flash", label: "Google Gemini 2.5 Flash" },
      { id: "anthropic/claude-sonnet-4", label: "Anthropic Claude Sonnet 4" },
      { id: "openai/gpt-4.1-mini", label: "OpenAI GPT-4.1 Mini" },
      { id: "deepseek/deepseek-r1", label: "DeepSeek R1" },
    ],
    keyHint: "sk-or-… (OpenRouter API key)",
    keyUrl: "https://openrouter.ai/keys",
    keyUrlLabel: "Get OpenRouter API key",
  },
  ollama: {
    label: "Ollama · this PC",
    short: "Ollama",
    local: true,
    defaultModel: "",
    presets: [],
    keyHint: "",
    keyUrl: "https://ollama.com/download",
    keyUrlLabel: "Download Ollama",
  },
  lmstudio: {
    label: "LM Studio · this PC",
    short: "LM Studio",
    local: true,
    defaultModel: "",
    presets: [],
    keyHint: "",
    keyUrl: "https://lmstudio.ai/",
    keyUrlLabel: "Download LM Studio",
  },
} as const;

type Provider = keyof typeof PROVIDER_META;
type Evidence = { name: string; text: string };
type Turn = { role: "user" | "assistant"; text: string };

interface SharedContextFile {
  name: string;
  sizeBytes: number;
  modifiedAt: string;
  readable: boolean;
}

interface SharedFolderListing {
  folderPath: string;
  files: SharedContextFile[];
}

interface SavedChatSession {
  id: string;
  nickname: string;
  provider: string;
  model: string;
  focus: string;
  length: string;
  messages: Turn[];
  selectedSharedFiles: string[];
  updatedAt: string;
}

const PROVIDER_LIST = Object.keys(PROVIDER_META) as Provider[];
const button =
  "inline-flex items-center justify-center gap-1.5 rounded-lg border border-white/10 px-2.5 py-1.5 font-medium hover:bg-white/5 disabled:opacity-40 transition-colors";
const action =
  button + " text-amber-200 bg-amber-300/10 border-amber-300/20 hover:bg-amber-300/15";
const field =
  "block w-full min-w-0 rounded-lg border border-white/10 bg-zinc-950 px-2.5 py-1.5 text-zinc-100 focus:outline-none focus:border-amber-400/50";
const pref = "sync.chat.provider";

function isProvider(v: string | null | undefined): v is Provider {
  return Boolean(v && v in PROVIDER_META);
}

function initialProvider(): Provider {
  const saved = safeStorageGet(pref);
  return isProvider(saved) ? saved : "gemini";
}

const BAD_MODEL_ALIASES = new Set([
  "gemini",
  "antigravity",
  "google",
  "gemini-3.8-flash",
  "claude",
  "anthropic",
  "openai",
  "gpt",
  "chatgpt",
  "grok",
  "xai",
  "deepseek",
  "openrouter",
]);

function isProblematicStoredModel(p: Provider, id: string): boolean {
  const low = id.trim().toLowerCase();
  if (!low || BAD_MODEL_ALIASES.has(low)) return true;
  if (p === "gemini") {
    return (
      low === "gemini-2.5-flash" ||
      low === "gemini-2.0-flash" ||
      low.includes("omni") ||
      low.includes("robotics") ||
      low.includes("computer-use") ||
      low.includes("deep-research")
    );
  }
  return false;
}

function storedModel(p: Provider): string {
  const saved = safeStorageGet("sync.chat.model." + p)?.trim();
  if (!saved || isProblematicStoredModel(p, saved)) {
    return PROVIDER_META[p].defaultModel;
  }
  return saved;
}

function fmtSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  return `${(bytes / 1024).toFixed(1)} KB`;
}

function ProviderSetup({
  provider,
  model,
  change,
  select,
  ready,
}: {
  provider: Provider;
  model: string;
  change: (p: Provider) => void;
  select: (m: string) => void;
  ready: (b: boolean) => void;
}) {
  const meta = PROVIDER_META[provider];
  const [key, setKey] = useState("");
  const [configured, setConfigured] = useState(false);
  const [models, setModels] = useState<string[]>([]);
  const [liveCloudModels, setLiveCloudModels] = useState<Array<{ id: string; label: string }>>([]);
  const [loadingCloudModels, setLoadingCloudModels] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const local = meta.local;
  const presetIds = meta.presets.map((p) => p.id as string);
  const knownCloudIds = new Set([...liveCloudModels.map((m) => m.id), ...presetIds]);
  const [customMode, setCustomMode] = useState(
    () => !local && !!model && !presetIds.includes(model)
  );
  useEffect(() => {
    if (!local && !customMode && (!model || !knownCloudIds.has(model))) {
      select(meta.defaultModel);
    }
  }, [local, customMode, model, meta.defaultModel, liveCloudModels]);

  const fetchCloudModels = useCallback(
    async (p: Provider, currentModel: string) => {
      setLoadingCloudModels(true);
      try {
        const list = await invoke<Array<{ id: string; label: string }>>("provider_chat_models", {
          provider: p,
        });
        setLiveCloudModels(list);
        if (list.length > 0) {
          const available = list.some((m) => m.id === currentModel);
          if (!currentModel || !available || isProblematicStoredModel(p, currentModel)) {
            select(list[0].id);
          }
        }
      } catch {
        setLiveCloudModels([]);
      } finally {
        setLoadingCloudModels(false);
      }
    },
    [select]
  );

  useEffect(() => {
    let live = true;
    setMessage("");
    setLiveCloudModels([]);
    if (!local) {
      invoke<boolean>("review_key", { provider, action: "status", key: null })
        .then((v) => {
          if (!live) return;
          setConfigured(v);
          if (v) void fetchCloudModels(provider, model);
        })
        .catch((err) => {
          if (live) setMessage(String(err));
        });
    } else {
      setConfigured(false);
      invoke<string[]>("local_chat_models", { provider })
        .then((names) => {
          if (!live) return;
          setModels(names);
          if (names.length > 0 && !names.includes(model)) {
            select(names[0]);
          }
        })
        .catch(() => {
          if (live) setModels([]);
        });
    }
    return () => {
      live = false;
    };
  }, [provider, local]);

  useEffect(
    () => ready(local ? models.includes(model) : configured && !!model.trim()),
    [models, model, configured, local, ready]
  );

  async function update(method: "save" | "remove" | "models") {
    setMessage("");
    setBusy(true);
    try {
      if (method === "models") {
        const names = await invoke<string[]>("local_chat_models", { provider });
        setModels(names);
        select(names.includes(model) ? model : names[0] ?? "");
        if (!names.length) {
          setMessage(
            provider === "lmstudio"
              ? "No loaded models found in LM Studio (port 1234)."
              : "No local models found. Install a chat model in Ollama first."
          );
        }
      } else {
        const saved = await invoke<boolean>("review_key", {
          provider,
          action: method,
          key: method === "save" ? key.trim() : null,
        });
        setConfigured(saved);
        if (saved) void fetchCloudModels(provider, model);
        else setLiveCloudModels([]);
      }
    } catch (e) {
      setMessage(String(e));
    } finally {
      setKey("");
      setBusy(false);
    }
  }

  return (
    <fieldset disabled={busy} className="space-y-2.5 min-w-0">
      <div className="grid sm:grid-cols-2 gap-2.5">
        <label className="space-y-1">
          <span className="text-zinc-400">AI provider</span>
          <select
            value={provider}
            className={field}
            onChange={(e) => change(e.target.value as Provider)}
          >
            {PROVIDER_LIST.map((p) => (
              <option key={p} value={p}>
                {PROVIDER_META[p].label}
              </option>
            ))}
          </select>
        </label>
        {local ? (
          <div className="space-y-1 min-w-0">
            <label htmlFor={`local-chat-model-${provider}`} className="text-zinc-400">
              Local model
            </label>
            <div className="flex gap-1.5">
              {models.length > 0 && (
                <select
                  id={`local-chat-model-${provider}`}
                  value={model}
                  className={field}
                  onChange={(e) => select(e.target.value)}
                >
                  {models.map((m) => (
                    <option key={m}>{m}</option>
                  ))}
                </select>
              )}
              <button
                type="button"
                aria-label="Refresh local models"
                className={button + " shrink-0"}
                onClick={() => void update("models")}
              >
                <RefreshCw size={13} className={busy ? "animate-spin" : ""} />
                {!models.length && "Scan local"}
              </button>
            </div>
          </div>
        ) : (
          <div className="space-y-1 min-w-0">
            <label htmlFor={`cloud-model-${provider}`} className="text-zinc-400">
              Model {liveCloudModels.length > 0 ? `(${liveCloudModels.length} available on key)` : ""}
            </label>
            <div className="flex gap-1.5">
              <select
                id={`cloud-model-${provider}`}
                value={customMode ? "__custom__" : knownCloudIds.has(model) ? model : meta.defaultModel}
                className={field}
                onChange={(e) => {
                  if (e.target.value === "__custom__") {
                    setCustomMode(true);
                  } else {
                    setCustomMode(false);
                    select(e.target.value);
                  }
                }}
              >
                {liveCloudModels.length > 0 && (
                  <optgroup label={`Your ${meta.short} API Key (${liveCloudModels.length} live)`}>
                    {liveCloudModels.map((m) => (
                      <option key={`live-${m.id}`} value={m.id}>
                        {m.label}
                      </option>
                    ))}
                  </optgroup>
                )}
                <optgroup label="Recommended Tiers">
                  {meta.presets
                    .filter((preset) => !liveCloudModels.some((m) => m.id === preset.id))
                    .map((preset) => (
                      <option key={preset.id} value={preset.id}>
                        {preset.label}
                      </option>
                    ))}
                </optgroup>
                <option value="__custom__">Custom model ID…</option>
              </select>
              {configured && (
                <button
                  type="button"
                  title="Refresh models available to your API key"
                  aria-label="Refresh models"
                  className={button + " shrink-0"}
                  disabled={loadingCloudModels}
                  onClick={() => void fetchCloudModels(provider, model)}
                >
                  <RefreshCw size={13} className={loadingCloudModels ? "animate-spin" : ""} />
                </button>
              )}
            </div>
            {customMode && (
              <input
                autoComplete="off"
                spellCheck={false}
                className={field + " mt-1.5"}
                value={model}
                maxLength={128}
                onChange={(e) => select(e.target.value)}
                placeholder={`Exact API model ID (e.g. ${meta.defaultModel})`}
              />
            )}
          </div>
        )}
      </div>

      {local ? (
        <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-zinc-400">
          <span>
            {provider === "lmstudio"
              ? "Connects to LM Studio's local server on 127.0.0.1:1234. No API key required."
              : "Uses a downloaded Ollama model on this PC (127.0.0.1:11434). No API key required."}
          </span>
          <button
            type="button"
            onClick={() => void openUrl(meta.keyUrl).catch((e) => setMessage(String(e)))}
            className="inline-flex items-center gap-1 text-amber-300 hover:text-amber-200 font-medium shrink-0"
          >
            {meta.keyUrlLabel} <ExternalLink size={11} />
          </button>
        </div>
      ) : (
        <>
          <div className="flex flex-wrap items-center gap-2">
            {configured ? (
              <>
                <span className="text-emerald-300 flex-1 inline-flex items-center gap-1.5">
                  <Check size={13} /> {meta.short} key saved in OS credential store
                </span>
                <button
                  type="button"
                  onClick={() => void openUrl(meta.keyUrl).catch((e) => setMessage(String(e)))}
                  className={button}
                  title={meta.keyUrl}
                >
                  {meta.keyUrlLabel} <ExternalLink size={12} />
                </button>
                <button
                  type="button"
                  className={button}
                  onClick={() => void update("remove")}
                >
                  Remove key
                </button>
              </>
            ) : (
              <>
                <input
                  className={field + " flex-1"}
                  type="password"
                  autoComplete="off"
                  maxLength={512}
                  value={key}
                  onChange={(e) => setKey(e.target.value)}
                  aria-label={`${meta.label} API key`}
                  placeholder={meta.keyHint || "Personal API key"}
                />
                <button
                  type="button"
                  className={action}
                  disabled={!key.trim()}
                  onClick={() => void update("save")}
                >
                  Save key
                </button>
                <button
                  type="button"
                  onClick={() => void openUrl(meta.keyUrl).catch((e) => setMessage(String(e)))}
                  className={button}
                  title={meta.keyUrl}
                >
                  {meta.keyUrlLabel} <ExternalLink size={12} />
                </button>
              </>
            )}
          </div>
          <p className="text-[11px] text-zinc-400">
            Keys stay in Windows Credential Manager. The selected provider receives only your
            messages plus any crash report or shared folder files you approve.
          </p>
        </>
      )}
      {message && (
        <p role="alert" className="text-amber-200">
          {message}
        </p>
      )}
    </fieldset>
  );
}

function useProvider(initial?: { provider?: Provider; model?: string }) {
  const [provider, setProvider] = useState<Provider>(
    () => initial?.provider ?? initialProvider()
  );
  const [model, setModel] = useState<string>(
    () => initial?.model ?? storedModel(initial?.provider ?? initialProvider())
  );
  const [ready, setReady] = useState(false);

  const change = useCallback((p: Provider) => {
    setReady(false);
    setProvider(p);
    setModel(storedModel(p));
    safeStorageSet(pref, p);
  }, []);

  const select = useCallback(
    (m: string) => {
      setModel(m);
      if (/^[A-Za-z0-9_.:/-]{1,128}$/.test(m)) {
        safeStorageSet("sync.chat.model." + provider, m);
      }
    },
    [provider]
  );

  const applySessionProvider = useCallback((p: string, m: string) => {
    const nextP: Provider = isProvider(p) ? p : initialProvider();
    setReady(false);
    setProvider(nextP);
    setModel(m || storedModel(nextP));
    safeStorageSet(pref, nextP);
  }, []);

  return {
    provider,
    model,
    ready,
    change,
    select,
    applySessionProvider,
    setup: (
      <ProviderSetup
        key={provider}
        provider={provider}
        model={model}
        ready={setReady}
        change={change}
        select={select}
      />
    ),
  };
}

function SharedFolderPanel({
  listing,
  loading,
  selected,
  onToggleFile,
  onSelectAll,
  onRefresh,
  compact = false,
}: {
  listing: SharedFolderListing | null;
  loading: boolean;
  selected?: string[];
  onToggleFile?: (name: string) => void;
  onSelectAll?: (names: string[]) => void;
  onRefresh: () => Promise<void>;
  compact?: boolean;
}) {
  const [busy, setBusy] = useState(false);
  const [noteOpen, setNoteOpen] = useState(false);
  const [noteName, setNoteName] = useState("");
  const [noteBody, setNoteBody] = useState("");
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");

  async function handleOpenFolder() {
    setError("");
    try {
      await invoke<string>("open_ai_shared_folder");
    } catch (e) {
      setError(String(e));
    }
  }

  async function handleAddFiles() {
    setError("");
    setNotice("");
    try {
      const picked = await open({
        multiple: true,
        title: "Add files to Sync's shared AI folder",
        filters: [
          {
            name: "Text, Markdown, Logs & Configs",
            extensions: [
              "txt",
              "md",
              "json",
              "ini",
              "cfg",
              "toml",
              "yaml",
              "yml",
              "log",
              "csv",
              "xml",
              "lua",
              "rs",
              "ts",
              "js",
              "py",
            ],
          },
        ],
      });
      if (!picked) return;
      const paths = Array.isArray(picked) ? picked : [picked];
      if (!paths.length) return;
      setBusy(true);
      const added = await invoke<string[]>("import_ai_shared_files", { paths });
      await onRefresh();
      if (added.length) {
        setNotice(`Added ${added.length} file${added.length === 1 ? "" : "s"} to shared folder.`);
      }
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }

  async function handleSaveNote(e: React.FormEvent) {
    e.preventDefault();
    if (!noteName.trim() || !noteBody.trim()) return;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const savedName = await invoke<string>("save_ai_shared_note", {
        name: noteName.trim(),
        content: noteBody,
      });
      setNoteName("");
      setNoteBody("");
      setNoteOpen(false);
      await onRefresh();
      setNotice(`Saved ${savedName} to shared folder.`);
    } catch (err) {
      setError(String(err));
    } finally {
      setBusy(false);
    }
  }

  async function handleDelete(name: string) {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await invoke("delete_ai_shared_file", { name });
      await onRefresh();
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }

  const readableFiles = (listing?.files ?? []).filter((f) => f.readable);

  return (
    <div className="rounded-xl border border-white/10 bg-black/25 p-3 space-y-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0">
          <div className="font-semibold text-zinc-100 flex items-center gap-1.5">
            <FolderOpen size={14} className="text-amber-300 shrink-0" />
            <span>Shared AI context folder</span>
            {selected && (
              <span className="rounded bg-amber-400/15 px-1.5 py-0.5 text-[10px] font-medium text-amber-200">
                {selected.length} attached
              </span>
            )}
          </div>
          {!compact && listing?.folderPath && (
            <p className="text-[11px] font-mono text-zinc-500 truncate mt-0.5" title={listing.folderPath}>
              {listing.folderPath}
            </p>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          {selected && onSelectAll && readableFiles.length > 0 && (
            <button
              type="button"
              className={button + " !py-1 !px-2 text-[11px]"}
              onClick={() =>
                onSelectAll(
                  selected.length === readableFiles.length
                    ? []
                    : readableFiles.map((f) => f.name)
                )
              }
            >
              {selected.length === readableFiles.length ? "Clear all" : "Select all"}
            </button>
          )}
          <button
            type="button"
            disabled={busy}
            className={button + " !py-1 !px-2 text-[11px]"}
            onClick={() => setNoteOpen((v) => !v)}
          >
            <FilePlus2 size={12} /> New note
          </button>
          <button
            type="button"
            disabled={busy}
            className={button + " !py-1 !px-2 text-[11px]"}
            onClick={() => void handleAddFiles()}
          >
            <Plus size={12} /> Add files
          </button>
          <button
            type="button"
            disabled={busy}
            className={button + " !py-1 !px-2 text-[11px]"}
            onClick={() => void handleOpenFolder()}
          >
            <FolderOpen size={12} /> Open folder
          </button>
          <button
            type="button"
            disabled={busy || loading}
            aria-label="Refresh shared folder"
            className={button + " !py-1 !px-2 text-[11px]"}
            onClick={() => void onRefresh()}
          >
            <RefreshCw size={12} className={loading ? "animate-spin" : ""} />
          </button>
        </div>
      </div>

      {!compact && (
        <p className="text-[11px] text-zinc-400">
          Drop notes, mod docs, load orders, or logs here. Every nicknamed chat can draw from the
          files you check. Secrets, local usernames, and IPs are redacted automatically before send.
        </p>
      )}

      {noteOpen && (
        <form onSubmit={handleSaveNote} className="space-y-2 rounded-lg border border-white/10 bg-zinc-950/70 p-2.5">
          <input
            className={field}
            value={noteName}
            onChange={(e) => setNoteName(e.target.value)}
            placeholder="Note filename (e.g. mod-load-order.md)"
          />
          <textarea
            className={field + " resize-y"}
            rows={3}
            value={noteBody}
            onChange={(e) => setNoteBody(e.target.value)}
            placeholder="Write reusable context, mod rules, server notes, or instructions any AI chat can draw from…"
          />
          <div className="flex justify-end gap-2">
            <button type="button" className={button} onClick={() => setNoteOpen(false)}>
              Cancel
            </button>
            <button
              type="submit"
              disabled={busy || !noteName.trim() || !noteBody.trim()}
              className={action}
            >
              Save to shared folder
            </button>
          </div>
        </form>
      )}

      {error && (
        <p role="alert" className="text-[11px] text-rose-300">
          {error}
        </p>
      )}
      {notice && (
        <p className="text-[11px] text-emerald-300">
          {notice}
        </p>
      )}

      {listing && listing.files.length > 0 ? (
        <div className={`space-y-1 overflow-y-auto pr-1 ${compact ? "max-h-28" : "max-h-48"}`}>
          {listing.files.map((f) => {
            const checked = selected?.includes(f.name) ?? false;
            return (
              <div
                key={f.name}
                className="flex items-center justify-between gap-2 rounded-lg border border-white/[0.06] bg-white/[0.02] px-2.5 py-1.5"
              >
                <label className="flex items-center gap-2 min-w-0 flex-1 cursor-pointer">
                  {selected && onToggleFile && (
                    <input
                      type="checkbox"
                      className="accent-amber-400 shrink-0"
                      disabled={!f.readable}
                      checked={checked}
                      onChange={() => onToggleFile(f.name)}
                    />
                  )}
                  <FileText size={13} className="text-zinc-400 shrink-0" />
                  <span
                    className={`truncate ${f.readable ? "text-zinc-200" : "text-zinc-500"}`}
                    title={f.name}
                  >
                    {f.name}
                  </span>
                  <span className="text-[10px] text-zinc-500 shrink-0">
                    {fmtSize(f.sizeBytes)}
                    {!f.readable ? " · binary" : ""}
                  </span>
                </label>
                {f.name !== "README.txt" && (
                  <button
                    type="button"
                    disabled={busy}
                    title={`Remove ${f.name}`}
                    aria-label={`Remove ${f.name}`}
                    onClick={() => void handleDelete(f.name)}
                    className="p-1 rounded text-zinc-500 hover:text-rose-300 hover:bg-rose-500/10 shrink-0"
                  >
                    <Trash2 size={12} />
                  </button>
                )}
              </div>
            );
          })}
        </div>
      ) : (
        <p className="text-[11px] text-zinc-500">
          {loading ? "Loading shared folder…" : "No files yet. Add a text/Markdown file or create a note."}
        </p>
      )}
    </div>
  );
}

export function ChatSettings({ onOpenAi }: { onOpenAi?: () => void } = {}) {
  const { setup } = useProvider();
  const [listing, setListing] = useState<SharedFolderListing | null>(null);
  const [loading, setLoading] = useState(false);

  const refreshShared = useCallback(async () => {
    setLoading(true);
    try {
      setListing(await invoke<SharedFolderListing>("list_ai_shared_files"));
    } catch {
      // optional
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refreshShared();
  }, [refreshShared]);

  return (
    <section className="rounded-xl border border-white/10 bg-zinc-900/65 p-5 space-y-4 text-xs leading-relaxed">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-base font-semibold">AI chat</h2>
          <p className="text-zinc-300 mt-0.5">
            Optional. Use Gemini/Antigravity, Claude, OpenAI, Grok, DeepSeek, OpenRouter, Ollama, or
            LM Studio with nicknamed chats and Sync&apos;s shared context folder.
          </p>
        </div>
        {onOpenAi ? (
          <button
            type="button"
            onClick={onOpenAi}
            className="inline-flex items-center gap-1.5 rounded-xl border border-amber-300/30 bg-amber-300/[0.14] hover:bg-amber-300/[0.22] px-3.5 py-2 text-xs font-medium text-amber-100"
          >
            <Sparkles size={14} /> Open Sync AI
          </button>
        ) : (
          <SupportChat report={null} label="Open AI chat" />
        )}
      </div>
      {setup}
      <SharedFolderPanel
        listing={listing}
        loading={loading}
        onRefresh={refreshShared}
      />
      <p className="text-[11px] text-zinc-400">
        Provider preferences save automatically, and nicknamed chats persist locally inside Sync.
        Keys for mod downloads are managed separately under Mod sources.
      </p>
    </section>
  );
}

export function SupportChat({
  report,
  label = "AI chat",
}: {
  report: CrashReport | null;
  label?: string;
}) {
  const [chat, setChat] = useState<{ report: CrashReport | null }>();
  return (
    <>
      <button
        type="button"
        className={action + " text-xs"}
        onClick={() => setChat({ report })}
      >
        <MessageCircle size={14} />
        {label}
      </button>
      {chat && <Chat report={chat.report} close={() => setChat(undefined)} />}
    </>
  );
}

function defaultNickname(firstPrompt: string, report: CrashReport | null): string {
  const base = (firstPrompt || report?.headline || "New chat").trim().replace(/\s+/g, " ");
  return base.length > 42 ? base.slice(0, 42).trim() + "…" : base;
}

function Chat({ report, close }: { report: CrashReport | null; close: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const { provider, model, ready, setup, applySessionProvider } = useProvider();
  const [sessions, setSessions] = useState<SavedChatSession[]>([]);
  const [activeId, setActiveId] = useState<string>(() => crypto.randomUUID());
  const [nickname, setNickname] = useState<string>("");
  const [editingNick, setEditingNick] = useState(false);
  const [messages, setMessages] = useState<Turn[]>([]);
  const [draft, setDraft] = useState("");
  const [focus, setFocus] = useState("player");
  const [length, setLength] = useState("short");
  const [files, setFiles] = useState<Evidence[]>([]);
  const [sharedListing, setSharedListing] = useState<SharedFolderListing | null>(null);
  const [sharedLoading, setSharedLoading] = useState(false);
  const [selectedShared, setSelectedShared] = useState<string[]>([]);
  const [approved, approve] = useState(false);
  const [error, setError] = useState("");
  const [savedNotice, setSavedNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const bottom = useRef<HTMLDivElement>(null);
  const started = messages.length > 0;

  const refreshShared = useCallback(async () => {
    setSharedLoading(true);
    try {
      const data = await invoke<SharedFolderListing>("list_ai_shared_files");
      setSharedListing(data);
    } catch {
      // non-fatal
    } finally {
      setSharedLoading(false);
    }
  }, []);

  useEffect(() => {
    const el = dialog.current!;
    el.showModal();
    void refreshShared();
    invoke<SavedChatSession[]>("list_ai_chat_sessions")
      .then(setSessions)
      .catch(() => {});
    return () => el.close();
  }, [refreshShared]);

  useLayoutEffect(() => {
    approve(false);
    setError("");
  }, [provider, model, files, selectedShared.length]);

  useEffect(() => {
    if (started) bottom.current?.scrollIntoView({ block: "nearest" });
  }, [messages, started]);

  async function persistSession(next: {
    id?: string;
    nickname?: string;
    messages?: Turn[];
    selectedSharedFiles?: string[];
  }) {
    const id = next.id ?? activeId;
    const msgs = next.messages ?? messages;
    const nick = (next.nickname ?? nickname).trim() || defaultNickname(msgs[0]?.text ?? "", report);
    if (!msgs.length && !next.nickname?.trim()) return;
    try {
      const updated = await invoke<SavedChatSession[]>("save_ai_chat_session", {
        session: {
          id,
          nickname: nick,
          provider,
          model: model.trim(),
          focus,
          length,
          messages: msgs,
          selectedSharedFiles: next.selectedSharedFiles ?? selectedShared,
          updatedAt: new Date().toISOString(),
        },
      });
      setSessions(updated);
      if (!nickname.trim()) setNickname(nick);
    } catch {
      // non-fatal persistence failure
    }
  }

  function startNewChat() {
    setActiveId(crypto.randomUUID());
    setNickname("");
    setEditingNick(false);
    setMessages([]);
    setFiles([]);
    setDraft("");
    setError("");
    setSavedNotice("");
    approve(false);
  }

  function openSession(s: SavedChatSession) {
    setActiveId(s.id);
    setNickname(s.nickname);
    setEditingNick(false);
    applySessionProvider(s.provider, s.model);
    setFocus(s.focus || "player");
    setLength(s.length || "short");
    setMessages(s.messages);
    setSelectedShared(s.selectedSharedFiles ?? []);
    setFiles([]);
    setDraft("");
    setError("");
    setSavedNotice("");
    approve(false);
  }

  async function removeSession(id: string) {
    try {
      const updated = await invoke<SavedChatSession[]>("delete_ai_chat_session", { id });
      setSessions(updated);
      if (id === activeId) startNewChat();
    } catch (e) {
      setError(String(e));
    }
  }

  async function prepare(logs: boolean) {
    setError("");
    setBusy(true);
    try {
      setFiles(
        await invoke<Evidence[]>("prepare_review", {
          report,
          notes: "",
          includeLogs: logs,
        })
      );
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }

  async function saveReplyToShared(replyText: string, turnIndex: number) {
    setError("");
    setSavedNotice("");
    const slug = (nickname || "chat-note")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "")
      .slice(0, 32);
    const filename = `${slug || "chat"}-reply-${turnIndex + 1}.md`;
    try {
      const savedName = await invoke<string>("save_ai_shared_note", {
        name: filename,
        content: `# ${nickname || "AI Chat"} (${PROVIDER_META[provider].short})\n\n${replyText}\n`,
      });
      await refreshShared();
      setSavedNotice(`Saved "${savedName}" to Sync's shared AI folder.`);
    } catch (e) {
      setError(String(e));
    }
  }

  async function send() {
    if (!ready || !approved || busy || !draft.trim() || messages.length >= 40) return;
    const turns: Turn[] = [...messages, { role: "user", text: draft.trim() }];
    const effectiveNick = nickname.trim() || defaultNickname(turns[0].text, report);
    setError("");
    setSavedNotice("");
    setBusy(true);
    try {
      const res = await invoke<{
        reply: string;
        resolvedModel: string;
        autoSwitchedFrom?: string | null;
      }>("support_chat_ex", {
        request: {
          provider,
          model: model.trim(),
          focus,
          length,
          files,
          sharedFiles: selectedShared,
          messages: turns,
          confirmed: approved,
        },
      });
      if (res.autoSwitchedFrom && res.resolvedModel && res.resolvedModel !== model.trim()) {
        applySessionProvider(provider, res.resolvedModel);
        setSavedNotice(
          `Auto-switched from ${res.autoSwitchedFrom} → ${res.resolvedModel} so your key works automatically.`
        );
      }
      const fullTurns: Turn[] = [...turns, { role: "assistant", text: res.reply }];
      setMessages(fullTurns);
      setNickname(effectiveNick);
      setDraft("");
      await persistSession({ nickname: effectiveNick, messages: fullTurns });
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }

  function toggleSharedFile(name: string) {
    setSelectedShared((prev) =>
      prev.includes(name) ? prev.filter((x) => x !== name) : [...prev, name]
    );
  }

  return (
    <dialog
      ref={dialog}
      aria-label="AI Chat Workspace"
      onCancel={(e) => {
        e.preventDefault();
        close();
      }}
      className="m-auto w-[min(980px,96vw)] h-[min(86vh,760px)] rounded-2xl border border-white/15 bg-[#101117] text-zinc-200 text-xs backdrop:bg-black/75 overflow-hidden p-0"
    >
      <div className="flex flex-col h-full">
        {/* Header */}
        <header className="flex items-center gap-2.5 px-4 py-3 border-b border-white/10 bg-white/[0.02] shrink-0">
          <Sparkles size={16} className="text-amber-300 shrink-0" />
          {editingNick ? (
            <form
              className="flex items-center gap-1.5 flex-1 min-w-0 max-w-sm"
              onSubmit={(e) => {
                e.preventDefault();
                setEditingNick(false);
                void persistSession({ nickname });
              }}
            >
              <input
                autoFocus
                className={field + " !py-1"}
                value={nickname}
                maxLength={80}
                onChange={(e) => setNickname(e.target.value)}
                placeholder="Nickname this chat…"
              />
              <button type="submit" className={action + " !py-1 !px-2"}>
                <Check size={13} />
              </button>
            </form>
          ) : (
            <div className="flex items-center gap-1.5 min-w-0">
              <h2 className="font-semibold text-sm text-zinc-100 truncate">
                {nickname.trim() || "New AI chat"}
              </h2>
              <button
                type="button"
                title="Nickname this chat"
                aria-label="Nickname this chat"
                onClick={() => setEditingNick(true)}
                className="p-1 rounded text-zinc-400 hover:text-amber-200 hover:bg-white/[0.06]"
              >
                <Pencil size={12} />
              </button>
            </div>
          )}

          <span className="ml-auto text-[11px] text-zinc-400 hidden sm:inline">
            {PROVIDER_META[provider].short}
            {model ? ` · ${model}` : ""}
            {selectedShared.length > 0
              ? ` · ${selectedShared.length} shared file${selectedShared.length === 1 ? "" : "s"}`
              : ""}
          </span>
          <button
            type="button"
            className={button + " !py-1 !px-2 text-[11px]"}
            onClick={startNewChat}
          >
            <Plus size={12} /> New chat
          </button>
          <button
            type="button"
            aria-label="Close chat"
            className="p-1.5 rounded-lg text-zinc-400 hover:text-white hover:bg-white/[0.07]"
            onClick={close}
          >
            <X size={16} />
          </button>
        </header>

        {/* Body: Sidebar + Main Chat */}
        <div className="flex flex-1 min-h-0">
          {/* Nicknamed Chats Rail */}
          <aside className="w-52 shrink-0 border-r border-white/10 bg-black/25 flex flex-col min-h-0 max-md:hidden">
            <div className="px-3 py-2 border-b border-white/[0.06] flex items-center justify-between text-[11px] font-semibold uppercase tracking-wide text-zinc-400">
              <span>Saved chats ({sessions.length})</span>
            </div>
            <div className="flex-1 overflow-y-auto p-2 space-y-1">
              {sessions.length === 0 ? (
                <p className="text-[11px] text-zinc-500 px-2 py-3">
                  Nicknamed chats appear here once you send a message.
                </p>
              ) : (
                sessions.map((s) => {
                  const active = s.id === activeId;
                  const provLabel = isProvider(s.provider)
                    ? PROVIDER_META[s.provider].short
                    : s.provider;
                  return (
                    <div
                      key={s.id}
                      className={`group flex items-center gap-1 rounded-lg border px-2 py-1.5 transition-colors ${
                        active
                          ? "border-amber-400/35 bg-amber-400/10 text-amber-100"
                          : "border-transparent hover:bg-white/[0.05] text-zinc-300"
                      }`}
                    >
                      <button
                        type="button"
                        onClick={() => openSession(s)}
                        className="flex-1 min-w-0 text-left"
                      >
                        <div className="font-medium truncate">{s.nickname}</div>
                        <div className="text-[10px] text-zinc-500 truncate">
                          {provLabel} · {Math.ceil(s.messages.length / 2)} turns
                          {s.selectedSharedFiles?.length
                            ? ` · ${s.selectedSharedFiles.length} doc`
                            : ""}
                        </div>
                      </button>
                      <button
                        type="button"
                        title="Delete chat"
                        aria-label={`Delete ${s.nickname}`}
                        onClick={() => void removeSession(s.id)}
                        className="opacity-0 group-hover:opacity-100 p-1 rounded text-zinc-500 hover:text-rose-300 transition-opacity"
                      >
                        <Trash2 size={12} />
                      </button>
                    </div>
                  );
                })
              )}
            </div>
          </aside>

          {/* Main Conversation Pane */}
          <fieldset
            disabled={busy}
            className="flex-1 min-w-0 flex flex-col min-h-0 px-4 py-3 space-y-2.5 leading-relaxed"
          >
            {/* Setup & Shared Context */}
            <details open={!started} className="rounded-xl border border-white/[0.08] bg-white/[0.02] p-2.5 shrink-0">
              <summary className="cursor-pointer select-none font-medium text-zinc-200 flex items-center justify-between gap-2">
                <span>
                  Model, nickname &amp; shared context
                  {selectedShared.length > 0 && (
                    <span className="ml-2 text-amber-300 text-[11px]">
                      · {selectedShared.length} shared file{selectedShared.length === 1 ? "" : "s"}
                    </span>
                  )}
                </span>
                <span className="text-[11px] text-zinc-500">
                  {started ? "Click to adjust" : ""}
                </span>
              </summary>
              <div className="pt-2.5 mt-2 border-t border-white/[0.06] space-y-2.5 max-h-[36vh] overflow-y-auto pr-1">
                {setup}
                <div className="grid sm:grid-cols-3 gap-2">
                  <label className="space-y-1">
                    <span className="text-zinc-400">Chat nickname</span>
                    <input
                      className={field}
                      value={nickname}
                      maxLength={80}
                      onChange={(e) => setNickname(e.target.value)}
                      onBlur={() => {
                        if (started) void persistSession({ nickname });
                      }}
                      placeholder="e.g. WinGDK Crash Debug"
                    />
                  </label>
                  <label className="space-y-1">
                    <span className="text-zinc-400">Help for</span>
                    <select
                      className={field}
                      value={focus}
                      onChange={(e) => setFocus(e.target.value)}
                    >
                      <option value="player">Player</option>
                      <option value="author">Mod author</option>
                      <option value="host">Server admin</option>
                    </select>
                  </label>
                  <label className="space-y-1">
                    <span className="text-zinc-400">Reply style</span>
                    <select
                      className={field}
                      value={length}
                      onChange={(e) => setLength(e.target.value)}
                    >
                      <option value="short">Quick answer</option>
                      <option value="detailed">Detailed checklist</option>
                    </select>
                  </label>
                </div>

                <SharedFolderPanel
                  compact
                  listing={sharedListing}
                  loading={sharedLoading}
                  selected={selectedShared}
                  onToggleFile={toggleSharedFile}
                  onSelectAll={setSelectedShared}
                  onRefresh={refreshShared}
                />

                {report && (
                  <section className="space-y-2 rounded-xl border border-white/[0.07] bg-black/25 p-2.5">
                    <p className="truncate text-zinc-400" title={report.headline}>
                      Optional crash report · {report.headline}
                    </p>
                    <div className="flex flex-wrap gap-2">
                      {!files.length ? (
                        <>
                          <button
                            type="button"
                            className={button}
                            onClick={() => void prepare(false)}
                          >
                            Attach findings
                          </button>
                          <button
                            type="button"
                            className={button}
                            onClick={() => void prepare(true)}
                          >
                            Attach findings + logs
                          </button>
                        </>
                      ) : (
                        <>
                          <span className="mr-auto text-amber-200">
                            Check attached text for private details
                          </span>
                          <button
                            type="button"
                            className="underline"
                            onClick={() => setFiles([])}
                          >
                            Remove report
                          </button>
                        </>
                      )}
                    </div>
                    {files
                      .filter((f) => f.name !== "Prompt.txt")
                      .map((f) => (
                        <details key={f.name}>
                          <summary className="cursor-pointer text-amber-100">{f.name}</summary>
                          <pre className="max-h-36 overflow-auto whitespace-pre-wrap break-all select-text p-2">
                            {f.text}
                          </pre>
                        </details>
                      ))}
                  </section>
                )}
              </div>
            </details>

            {/* Messages */}
            <div role="log" className="flex-1 min-h-0 overflow-y-auto space-y-3 pr-1">
              {!started ? (
                <div className="h-full grid place-items-center text-center text-zinc-500 px-6">
                  <div className="space-y-1.5 max-w-md">
                    <MessageCircle size={24} className="mx-auto text-amber-300/60" />
                    <p className="text-zinc-300 font-medium">
                      Ready to chat with {PROVIDER_META[provider].label}
                    </p>
                    <p className="text-[11px] text-zinc-400">
                      Give this chat a nickname, check any files from Sync&apos;s shared folder you
                      want it to draw from, and confirm below to send.
                    </p>
                  </div>
                </div>
              ) : (
                <>
                  {messages.map((turn, i) => (
                    <div
                      key={i}
                      className={
                        "rounded-xl border p-3 select-text " +
                        (turn.role === "user"
                          ? "ml-10 border-amber-200/15 bg-amber-300/5"
                          : "mr-4 border-white/10 bg-white/[.03]")
                      }
                    >
                      <div className="flex items-center justify-between gap-2 mb-1">
                        <strong className="text-amber-200">
                          {turn.role === "user" ? "You" : PROVIDER_META[provider].label}
                        </strong>
                        {turn.role === "assistant" && (
                          <button
                            type="button"
                            onClick={() => void saveReplyToShared(turn.text, i)}
                            title="Save this reply into Sync's shared AI folder so other chats can draw from it"
                            className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] text-zinc-400 hover:text-amber-200 hover:bg-white/[0.06]"
                          >
                            <BookmarkPlus size={11} /> Save to shared folder
                          </button>
                        )}
                      </div>
                      <div className="whitespace-pre-wrap break-words text-[13px]">
                        {turn.text}
                      </div>
                    </div>
                  ))}
                  <div ref={bottom} />
                </>
              )}
            </div>

            {/* Consent + Input */}
            <div className="space-y-2 shrink-0 pt-1 border-t border-white/[0.07]">
              {!approved && (
                <label className="flex items-start gap-2 text-[11px] text-zinc-300 cursor-pointer">
                  <input
                    type="checkbox"
                    className="mt-0.5 accent-amber-300"
                    checked={approved}
                    onChange={(e) => approve(e.target.checked)}
                  />
                  <span>
                    Send this chat
                    {files.length ? ", reviewed crash report" : ""}
                    {selectedShared.length
                      ? `, and ${selectedShared.length} shared folder file${selectedShared.length === 1 ? "" : "s"}`
                      : ""}{" "}
                    to <strong>{PROVIDER_META[provider].label}</strong>.
                  </span>
                </label>
              )}

              {messages.length < 40 ? (
                <>
                  <textarea
                    spellCheck={false}
                    className={field + " resize-none"}
                    aria-label="Question"
                    rows={2}
                    maxLength={3500}
                    value={draft}
                    onChange={(e) => setDraft(e.target.value)}
                    placeholder={
                      started
                        ? "Ask a follow-up… (Ctrl+Enter to send)"
                        : "What would you like help with? (Ctrl+Enter to send)"
                    }
                    onKeyDown={(e) => {
                      if (e.ctrlKey && e.key === "Enter") {
                        e.preventDefault();
                        void send();
                      }
                    }}
                  />
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[11px] text-zinc-400">
                      {started
                        ? `${Math.ceil(messages.length / 2)}/20 turns · Saved locally`
                        : "Verify suggestions before changing files."}
                    </span>
                    <button
                      type="button"
                      title="Ctrl+Enter"
                      className={action}
                      disabled={!ready || !approved || !draft.trim()}
                      onClick={() => void send()}
                    >
                      <Send size={13} />
                      {busy ? "Working…" : "Send"}
                    </button>
                  </div>
                </>
              ) : (
                <div className="flex items-center justify-between gap-2">
                  <p className="text-zinc-400">
                    Reached 20 turns in this chat. Start a new chat to continue.
                  </p>
                  <button type="button" className={action} onClick={startNewChat}>
                    <Plus size={13} /> New chat
                  </button>
                </div>
              )}

              {savedNotice && <p className="text-[11px] text-emerald-300">{savedNotice}</p>}
              {error && (
                <p role="alert" className="text-[11px] text-rose-300">
                  {error}
                </p>
              )}
            </div>
          </fieldset>
        </div>
      </div>
    </dialog>
  );
}
