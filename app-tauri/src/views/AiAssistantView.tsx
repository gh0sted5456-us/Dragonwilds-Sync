import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import { openUrl } from "@tauri-apps/plugin-opener";
import {
  AlertCircle,
  ArrowUpRight,
  BookmarkPlus,
  Bot,
  Bug,
  Check,
  CheckCircle2,
  Copy,
  Cpu,
  Download,
  ExternalLink,
  FilePlus2,
  FileText,
  FolderOpen,
  Image as ImageIcon,
  KeyRound,
  Layers,
  LayoutTemplate,
  Loader2,
  MessageSquare,
  Paperclip,
  Pencil,
  Plus,
  RefreshCw,
  RotateCw,
  Send,
  Sparkles,
  Trash2,
  Wand2,
  X,
} from "lucide-react";
import { api } from "../lib/tauri";
import { safeStorageGet, safeStorageSet } from "../lib/storage";
import {
  requestModPageAiPatch,
  useAuthorAiBridge,
} from "../lib/authorAiBridge";
import { AiImageStudio } from "../components/AiImageStudio";
import { AiMarkdown } from "../components/AiMarkdown";
import type { GamePlatform, ProfileRecord } from "../types";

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
  },
  deepseek: {
    label: "DeepSeek",
    short: "DeepSeek",
    local: false,
    defaultModel: "deepseek-chat",
    presets: [
      { id: "deepseek-chat", label: "DeepSeek Chat (V3)" },
      { id: "deepseek-reasoner", label: "DeepSeek Reasoner (R1)" },
    ],
    keyHint: "sk-… (DeepSeek API key)",
    keyUrl: "https://platform.deepseek.com/api_keys",
  },
  openrouter: {
    label: "OpenRouter (All models)",
    short: "OpenRouter",
    local: false,
    defaultModel: "google/gemini-2.5-flash",
    presets: [
      { id: "google/gemini-2.5-flash", label: "Google Gemini 2.5 Flash" },
      { id: "google/gemini-2.5-pro", label: "Google Gemini 2.5 Pro" },
      { id: "anthropic/claude-sonnet-4.5", label: "Anthropic Claude Sonnet 4.5" },
      { id: "openai/gpt-4.1-mini", label: "OpenAI GPT-4.1 Mini" },
      { id: "openai/gpt-5", label: "OpenAI GPT-5" },
      { id: "deepseek/deepseek-r1", label: "DeepSeek R1" },
    ],
    keyHint: "sk-or-… (OpenRouter API key)",
    keyUrl: "https://openrouter.ai/keys",
  },
  ollama: {
    label: "Ollama · Local PC",
    short: "Ollama",
    local: true,
    defaultModel: "",
    presets: [],
    keyHint: "",
    keyUrl: "https://ollama.com/download",
  },
  lmstudio: {
    label: "LM Studio · Local PC",
    short: "LM Studio",
    local: true,
    defaultModel: "",
    presets: [],
    keyHint: "",
    keyUrl: "https://lmstudio.ai/",
  },
} as const;

type Provider = keyof typeof PROVIDER_META;
type Turn = { role: "user" | "assistant"; text: string };
type Evidence = { name: string; text: string };

interface ProviderModelOption {
  id: string;
  label: string;
  ownedBy?: string;
}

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

function isProvider(v: string | null | undefined): v is Provider {
  return Boolean(v && v in PROVIDER_META);
}

function initialProvider(): Provider {
  const saved = safeStorageGet("sync.chat.provider");
  return isProvider(saved) ? saved : "gemini";
}

const FOCUS_MODES = [
  { id: "general", label: "Sync Assistant" },
  { id: "author", label: "Mod Author" },
  { id: "player", label: "Crash & Mod Debugger" },
  { id: "host", label: "Server Host" },
] as const;

type FocusMode = (typeof FOCUS_MODES)[number]["id"];

interface ChatReplyEx {
  reply: string;
  resolvedModel: string;
  autoSwitchedFrom?: string | null;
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
  if (!low) return true;
  if (BAD_MODEL_ALIASES.has(low)) return true;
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
    const fallback = PROVIDER_META[p].defaultModel;
    if (fallback) safeStorageSet("sync.chat.model." + p, fallback);
    return fallback;
  }
  return saved;
}

function extractPreferredCodeBlock(text: string, preferredLangs: string[]): string {
  const regex = /```([a-zA-Z0-9_-]*)\n([\s\S]*?)```/g;
  let match: RegExpExecArray | null;
  let firstBlock: string | null = null;
  while ((match = regex.exec(text)) !== null) {
    const lang = (match[1] || "").toLowerCase();
    const body = match[2].trim();
    if (!body) continue;
    if (!firstBlock) firstBlock = body;
    if (preferredLangs.includes(lang)) return body;
  }
  return firstBlock ?? text.trim();
}

function defaultNickname(firstPrompt: string): string {
  const cleaned = firstPrompt.replace(/\s+/g, " ").trim();
  if (!cleaned) return "New Sync AI Chat";
  return cleaned.length > 44 ? `${cleaned.slice(0, 44)}…` : cleaned;
}

function formatStorefront(store?: GamePlatform): { label: string; dotClass: string } {
  switch (store) {
    case "gamepass":
      return { label: "Game Pass", dotClass: "bg-emerald-400" };
    case "epic":
      return { label: "Epic Games", dotClass: "bg-violet-400" };
    default:
      return { label: "Steam", dotClass: "bg-sky-400" };
  }
}

function cleanModelDisplayLabel(label: string, id: string): string {
  // Turn "Gemini 3.5 Flash Lite (gemini-3.5-flash-lite)" into crisp "Gemini 3.5 Flash Lite"
  const suffix = ` (${id})`;
  if (label.endsWith(suffix) && label.length > suffix.length + 3) {
    return label.slice(0, -suffix.length);
  }
  return label;
}

interface AiAssistantViewProps {
  onOpenAuthorMod?: () => void;
  initialSubView?: "chat" | "images";
  activeStorefront?: GamePlatform;
  directMode?: boolean;
  activeProfile?: ProfileRecord | null;
}

export function AiAssistantView({
  onOpenAuthorMod,
  initialSubView = "chat",
  activeStorefront = "steam",
  directMode = false,
  activeProfile = null,
}: AiAssistantViewProps) {
  const aiBridge = useAuthorAiBridge();
  const activeDraft = aiBridge.activeDraft;
  const storeInfo = formatStorefront(activeStorefront);
  const activeEnvLabel = directMode
    ? `${storeInfo.label} · As installed`
    : activeProfile
      ? `${storeInfo.label} · ${activeProfile.name}`
      : storeInfo.label;

  const [subView, setSubView] = useState<"chat" | "images">(initialSubView);
  const [provider, setProvider] = useState<Provider>(initialProvider);
  const [model, setModel] = useState<string>(() => storedModel(initialProvider()));
  const [keyConfigured, setKeyConfigured] = useState(false);
  const [localModels, setLocalModels] = useState<string[]>([]);
  const [liveModels, setLiveModels] = useState<ProviderModelOption[]>([]);
  const [loadingModels, setLoadingModels] = useState(false);
  const [customModelMode, setCustomModelMode] = useState(false);
  const [keyDrawerOpen, setKeyDrawerOpen] = useState(false);
  const [apiKeyInput, setApiKeyInput] = useState("");
  const [savingKey, setSavingKey] = useState(false);

  // Saved chats & active thread
  const [sessions, setSessions] = useState<SavedChatSession[]>([]);
  const [sessionId, setSessionId] = useState<string>(() => `ai-${Date.now()}`);
  const [nickname, setNickname] = useState("");
  const [editingNick, setEditingNick] = useState(false);
  const [focusMode, setFocusMode] = useState<FocusMode>("general");
  const [messages, setMessages] = useState<Turn[]>([]);
  const [draft, setDraft] = useState("");
  const [attachedFiles, setAttachedFiles] = useState<Evidence[]>([]);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  // Internal Sync Context toggles
  const [includeActiveDraft, setIncludeActiveDraft] = useState(true);
  const [includeLoadOrder, setIncludeLoadOrder] = useState(true);
  const [includeAuthorLinks, setIncludeAuthorLinks] = useState(true);
  const [includeLatestCrash, setIncludeLatestCrash] = useState(false);
  const [sharedListing, setSharedListing] = useState<SharedFolderListing | null>(null);
  const [selectedShared, setSelectedShared] = useState<string[]>([]);

  const transcriptEndRef = useRef<HTMLDivElement | null>(null);

  const meta = PROVIDER_META[provider];
  const providerReady = meta.local
    ? Boolean(model.trim() && localModels.includes(model))
    : Boolean(keyConfigured && model.trim());

  const flashCopied = (id: string) => {
    setCopiedId(id);
    window.setTimeout(() => setCopiedId((prev) => (prev === id ? null : prev)), 2000);
  };

  const fetchLiveModels = useCallback(
    async (p: Provider, currentModel: string, showNotice = false) => {
      setLoadingModels(true);
      try {
        const fetched = await invoke<ProviderModelOption[]>("provider_chat_models", {
          provider: p,
        });
        setLiveModels(fetched);
        let autoPicked: ProviderModelOption | null = null;
        if (PROVIDER_META[p].local) {
          const names = fetched.map((m) => m.id);
          setLocalModels(names);
          if (names.length > 0 && !names.includes(currentModel)) {
            autoPicked = fetched[0];
            setModel(names[0]);
            safeStorageSet("sync.chat.model." + p, names[0]);
          }
        } else if (fetched.length > 0) {
          // Pre-select the top ranked model available on the user's own API key
          // whenever the stored selection is missing, unavailable on this key, or deprecated/zero-quota.
          const currentAvailable = fetched.some((m) => m.id === currentModel);
          if (!currentModel || !currentAvailable || isProblematicStoredModel(p, currentModel)) {
            autoPicked = fetched[0];
            setModel(fetched[0].id);
            safeStorageSet("sync.chat.model." + p, fetched[0].id);
          }
        }
        if (showNotice) {
          setNotice(
            fetched.length > 0
              ? autoPicked
                ? `Loaded ${fetched.length} models from your ${PROVIDER_META[p].short} key and pre-selected ${autoPicked.label}.`
                : `Loaded ${fetched.length} model${fetched.length === 1 ? "" : "s"} accessible with your ${PROVIDER_META[p].short} key.`
              : `No chat models returned for ${PROVIDER_META[p].short}. You can still pick a preset or custom model ID.`
          );
        }
      } catch (e) {
        setLiveModels([]);
        if (showNotice) setError(String(e));
      } finally {
        setLoadingModels(false);
      }
    },
    []
  );

  // Load provider auth & live accessible models
  const refreshProviderState = useCallback(
    async (p: Provider, currentModel: string) => {
      const m = PROVIDER_META[p];
      setLiveModels([]);
      if (m.local) {
        setKeyConfigured(true);
        await fetchLiveModels(p, currentModel, false);
      } else {
        setLocalModels([]);
        try {
          const ok = await invoke<boolean>("review_key", {
            provider: p,
            action: "status",
            key: null,
          });
          setKeyConfigured(ok);
          if (ok) {
            void fetchLiveModels(p, currentModel, false);
          }
        } catch {
          setKeyConfigured(false);
        }
      }
    },
    [fetchLiveModels]
  );

  useEffect(() => {
    void refreshProviderState(provider, model);
  }, [provider, refreshProviderState]);

  const refreshSessions = useCallback(async () => {
    try {
      const list = await invoke<SavedChatSession[]>("list_ai_chat_sessions");
      setSessions(list);
    } catch {
      setSessions([]);
    }
  }, []);

  const refreshShared = useCallback(async () => {
    try {
      const listing = await invoke<SharedFolderListing>("list_ai_shared_files");
      setSharedListing(listing);
    } catch {
      setSharedListing(null);
    }
  }, []);

  useEffect(() => {
    void refreshSessions();
    void refreshShared();
  }, [refreshSessions, refreshShared]);

  useEffect(() => {
    transcriptEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages, sending]);

  const switchProvider = (next: Provider) => {
    setProvider(next);
    safeStorageSet("sync.chat.provider", next);
    const nextModel = storedModel(next);
    setModel(nextModel);
    setError(null);
  };

  const selectModel = (nextModel: string) => {
    setModel(nextModel);
    safeStorageSet("sync.chat.model." + provider, nextModel);
  };

  const handleSaveApiKey = async (action: "save" | "remove") => {
    setSavingKey(true);
    setError(null);
    try {
      const ok = await invoke<boolean>("review_key", {
        provider,
        action,
        key: action === "save" ? apiKeyInput.trim() : null,
      });
      setKeyConfigured(ok);
      setApiKeyInput("");
      if (ok) {
        setKeyDrawerOpen(false);
        setNotice(`Saved ${meta.short} API key securely in Windows Credential Manager. Fetching available models…`);
        void fetchLiveModels(provider, model, true);
      } else {
        setLiveModels([]);
        setNotice(`Removed ${meta.short} API key.`);
      }
    } catch (e) {
      setError(String(e));
    } finally {
      setSavingKey(false);
    }
  };

  const persistSession = async (nextTurns: Turn[], nextNick: string, activeModel = model) => {
    try {
      const saved = await invoke<SavedChatSession>("save_ai_chat_session", {
        session: {
          id: sessionId,
          nickname: nextNick.trim() || defaultNickname(nextTurns[0]?.text ?? ""),
          provider,
          model: activeModel,
          focus: focusMode,
          length: "detailed",
          messages: nextTurns,
          selectedSharedFiles: selectedShared,
          updatedAt: "",
        },
      });
      setSessionId(saved.id);
      await refreshSessions();
    } catch {
      // Non-fatal
    }
  };

  const loadSession = (s: SavedChatSession) => {
    setSessionId(s.id);
    setNickname(s.nickname);
    if (isProvider(s.provider)) {
      setProvider(s.provider);
      const restoredModel =
        s.model && !isProblematicStoredModel(s.provider, s.model)
          ? s.model
          : storedModel(s.provider);
      setModel(restoredModel);
    }
    const validFocus = FOCUS_MODES.find((f) => f.id === s.focus)?.id ?? "general";
    setFocusMode(validFocus);
    setMessages(s.messages || []);
    setSelectedShared(s.selectedSharedFiles || []);
    setAttachedFiles([]);
    setError(null);
    setNotice(null);
    setSubView("chat");
  };

  const startNewChat = () => {
    setSessionId(`ai-${Date.now()}`);
    setNickname("");
    setMessages([]);
    setDraft("");
    setAttachedFiles([]);
    setError(null);
    setNotice(null);
    setSubView("chat");
  };

  const deleteSession = async (id: string) => {
    try {
      await invoke("delete_ai_chat_session", { id });
      await refreshSessions();
      if (id === sessionId) startNewChat();
    } catch (e) {
      setError(String(e));
    }
  };

  const gatherInternalFiles = async (): Promise<Evidence[]> => {
    const files: Evidence[] = [];
    if (includeLoadOrder || includeAuthorLinks || includeLatestCrash) {
      try {
        const snapshot = await api.syncAiGatherContext(
          includeLoadOrder,
          includeAuthorLinks,
          includeLatestCrash,
          activeStorefront,
          directMode,
          directMode ? null : (activeProfile?.id ?? null)
        );
        if (snapshot.trim()) {
          files.push({ name: "sync-internal-context.md", text: snapshot });
        }
      } catch {
        // ignore if DB unavailable
      }
    }
    if (includeActiveDraft && activeDraft) {
      const draftDoc = [
        `# Active Mod Author Draft in Dragonwilds: Sync`,
        `- Mod Name: ${activeDraft.modName}`,
        `- Status: ${activeDraft.status}`,
        `- Version: ${activeDraft.version || "unspecified"}`,
        `- Nexus Mod ID: ${activeDraft.nexusModId ?? "none"}`,
        `- CurseForge Project ID: ${activeDraft.curseforgeProjectId ?? "none"}`,
        `- Gallery Images: ${activeDraft.nexusGalleryCount} Nexus, ${activeDraft.cfGalleryCount} CurseForge`,
        `- Platform Parity Score: ${activeDraft.parityScorePct}%`,
        ``,
        `## Current Nexus Summary`,
        activeDraft.nexusSummary || "(empty)",
        ``,
        `## Current Nexus BBCode Description`,
        activeDraft.nexusBbcode.slice(0, 12000) || "(empty)",
        ``,
        `## Current CurseForge HTML Description`,
        activeDraft.cfHtml.slice(0, 12000) || "(empty)",
      ].join("\n");
      files.push({ name: "active-mod-author-draft.md", text: draftDoc });
    }
    for (const att of attachedFiles) {
      files.push(att);
    }
    return files;
  };

  const handleAttachFile = async () => {
    setError(null);
    try {
      const picked = await openDialog({
        multiple: false,
        title: "Attach text, log, JSON, or script file to Sync AI",
      });
      if (typeof picked !== "string") return;
      const evidence = await invoke<Evidence>("read_ai_attachment_file", { path: picked });
      setAttachedFiles((prev) => [
        ...prev.filter((f) => f.name !== evidence.name),
        evidence,
      ]);
    } catch (e) {
      setError(String(e));
    }
  };

  const runChatTurns = async (
    nextTurns: Turn[],
    rollbackTurns: Turn[],
    rollbackDraft?: string
  ) => {
    const effectiveNick = nickname.trim() || defaultNickname(nextTurns[0]?.text ?? "");
    setMessages(nextTurns);
    setSending(true);
    setError(null);
    setNotice(null);

    try {
      const contextNotes = await gatherInternalFiles();
      const res = await invoke<ChatReplyEx>("support_chat_ex", {
        request: {
          provider,
          model: model.trim(),
          focus: focusMode,
          length: "detailed",
          files: [],
          contextNotes,
          sharedFiles: selectedShared,
          messages: nextTurns,
          confirmed: true,
        },
      });
      const resolvedModel = res.resolvedModel || model.trim();
      if (res.autoSwitchedFrom && resolvedModel && resolvedModel !== model.trim()) {
        setModel(resolvedModel);
        safeStorageSet("sync.chat.model." + provider, resolvedModel);
        setNotice(
          `Auto-switched from ${res.autoSwitchedFrom} → ${resolvedModel} (accessible on your ${meta.short} API key).`
        );
      }
      const fullTurns: Turn[] = [...nextTurns, { role: "assistant", text: res.reply }];
      setMessages(fullTurns);
      setNickname(effectiveNick);
      setAttachedFiles([]);
      await persistSession(fullTurns, effectiveNick, resolvedModel);
    } catch (e) {
      // Roll back the failed user turn so retrying never breaks turn alternation
      setMessages(rollbackTurns);
      if (rollbackDraft !== undefined) setDraft(rollbackDraft);
      setError(String(e));
    } finally {
      setSending(false);
    }
  };

  const sendMessage = async (promptOverride?: string) => {
    const textToSend = (promptOverride ?? draft).trim();
    if (!textToSend || sending) return;
    if (!providerReady) {
      setKeyDrawerOpen(true);
      setError(
        meta.local
          ? `Select a running local ${meta.short} model first.`
          : `Add your ${meta.short} API key to start chatting.`
      );
      return;
    }
    const previousMessages = messages;
    const nextTurns: Turn[] = [...previousMessages, { role: "user", text: textToSend }];
    if (!promptOverride) setDraft("");
    await runChatTurns(nextTurns, previousMessages, promptOverride ? undefined : textToSend);
  };

  const regenerateLast = async () => {
    if (sending || messages.length < 2) return;
    const last = messages[messages.length - 1];
    if (last.role !== "assistant") return;
    const withoutLast = messages.slice(0, -1);
    await runChatTurns(withoutLast, messages);
  };

  const exportChatToShared = async () => {
    if (messages.length === 0) return;
    const slug = (nickname || "sync-ai-chat")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "")
      .slice(0, 36);
    const md = [
      `# ${nickname || "Sync AI Chat"}`,
      `- Provider: ${meta.label}`,
      `- Model: ${model}`,
      `- Mode: ${FOCUS_MODES.find((f) => f.id === focusMode)?.label ?? focusMode}`,
      ``,
      ...messages.map(
        (m) => `## ${m.role === "user" ? "User" : "Sync AI"}\n\n${m.text}\n`
      ),
    ].join("\n");
    try {
      const saved = await invoke<string>("save_ai_shared_note", {
        name: `${slug || "chat"}-export.md`,
        content: md,
      });
      await refreshShared();
      setNotice(`Exported full chat transcript to "${saved}" in Sync's Shared Folder.`);
    } catch (e) {
      setError(String(e));
    }
  };

  const applyReplyToMod = (
    target: "nexus_bbcode" | "cf_html" | "nexus_summary",
    replyText: string
  ) => {
    if (!activeDraft) return;
    const payload =
      target === "nexus_bbcode"
        ? extractPreferredCodeBlock(replyText, ["bbcode", "bb", "txt", ""])
        : target === "cf_html"
          ? extractPreferredCodeBlock(replyText, ["html", "xml", ""])
          : replyText
              .replace(/^["'`#\s-]+|["'`\s]+$/g, "")
              .split(/\r?\n/)[0]
              .slice(0, 250);
    requestModPageAiPatch(target, payload, activeDraft.modKey);
    const label =
      target === "nexus_bbcode"
        ? "Nexus BBCode"
        : target === "cf_html"
          ? "CurseForge HTML"
          : "Nexus Summary";
    setNotice(
      `Applied to "${activeDraft.modName}" (${label}) with an automatic Undo point.`
    );
  };

  const saveReplyToShared = async (replyText: string, idx: number) => {
    const slug = (nickname || "sync-ai")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "")
      .slice(0, 32);
    try {
      const saved = await invoke<string>("save_ai_shared_note", {
        name: `${slug || "chat"}-${idx + 1}.md`,
        content: `# ${nickname || "Sync AI"} (${meta.short})\n\n${replyText}\n`,
      });
      await refreshShared();
      setNotice(`Saved "${saved}" to Sync's shared AI folder.`);
    } catch (e) {
      setError(String(e));
    }
  };

  const quickPrompts = useMemo(() => {
    const list: Array<{ title: string; subtitle: string; prompt: string }> = [];
    if (activeDraft) {
      list.push({
        title: `Polish "${activeDraft.modName}" for Nexus`,
        subtitle: "Rewrite clean Nexus BBCode with headings, features & install steps",
        prompt: `Review my active Mod Author draft "${activeDraft.modName}" and rewrite a clean, well-structured Nexus Mods BBCode description (avoiding <br /> artifacts, using [heading], [b], [color], [list], and placeholders where needed). Return the ready-to-apply BBCode in a \`\`\`bbcode code block.`,
      });
      list.push({
        title: `Port "${activeDraft.modName}" → CurseForge HTML`,
        subtitle: "Generate clean CurseForge HTML ready to apply in 1 click",
        prompt: `Convert and optimize my active Mod Author draft "${activeDraft.modName}" into clean CurseForge HTML using semantic <h2>, <h3>, <ul>, <strong>, and clean spacing. Return the HTML inside a \`\`\`html code block.`,
      });
      list.push({
        title: "Write release summary & changelog",
        subtitle: "Punchy 1-line Nexus summary + bulleted changelog",
        prompt: `Draft a crisp one-line Nexus Mods summary (under 200 characters) and a clean release changelog for "${activeDraft.modName}".`,
      });
    }
    list.push({
      title: "Audit my active load order",
      subtitle: "Check enabled mods, load order & potential conflicts",
      prompt:
        "Review my active Dragonwilds: Sync load order and profile summary from context. Flag any likely dependency gaps, duplicate mod types, or load-order improvements.",
    });
    list.push({
      title: "Plan Nexus → CurseForge porting",
      subtitle: "See which of my authored mods still need CurseForge pages",
      prompt:
        "Look at my Mod Author workspace links from context and summarize which mods are already on both Nexus and CurseForge vs. which still need to be ported, and recommend the best order to port them.",
    });
    return list;
  }, [activeDraft]);

  return (
    <div className="flex-1 h-full min-h-0 flex flex-col gap-3 px-5 py-3.5 text-xs text-zinc-200 overflow-hidden">
      {/* Sleek Single-Row Studio Toolbar */}
      <header className="shrink-0 rounded-xl border border-white/[.08] bg-zinc-900/75 backdrop-blur-md px-3.5 py-2 flex flex-wrap items-center justify-between gap-2.5">
        <div className="flex items-center gap-3 min-w-0">
          <div className="flex items-center gap-2 shrink-0">
            <div className="w-7 h-7 rounded-lg bg-amber-400/15 border border-amber-400/30 flex items-center justify-center text-amber-300">
              <Sparkles size={14} />
            </div>
            <span className="text-[13px] font-semibold tracking-tight text-zinc-100">
              Sync AI
            </span>
          </div>

          <div className="h-4 w-px bg-white/10 hidden sm:block" />

          {/* Clean Segmented Mode Switcher */}
          <div className="inline-flex rounded-lg border border-white/[.08] bg-black/35 p-0.5">
            <button
              type="button"
              onClick={() => setSubView("chat")}
              className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-[11.5px] font-medium transition-colors ${
                subView === "chat"
                  ? "bg-white/[.1] text-zinc-50 shadow-sm"
                  : "text-zinc-400 hover:text-zinc-200"
              }`}
            >
              <MessageSquare size={12} className={subView === "chat" ? "text-amber-300" : ""} />
              Chat
            </button>
            <button
              type="button"
              onClick={() => setSubView("images")}
              className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-[11.5px] font-medium transition-colors ${
                subView === "images"
                  ? "bg-white/[.1] text-zinc-50 shadow-sm"
                  : "text-zinc-400 hover:text-zinc-200"
              }`}
            >
              <ImageIcon size={12} className={subView === "images" ? "text-sky-300" : ""} />
              Images
            </button>
          </div>
        </div>

        {/* Right: Streamlined Provider, Model & Key Controls */}
        {subView === "chat" && (
          <div className="flex flex-wrap items-center gap-1.5">
            <select
              value={provider}
              onChange={(e) => switchProvider(e.target.value as Provider)}
              className="rounded-lg bg-black/40 border border-white/[.09] hover:border-white/20 px-2.5 py-1.5 text-[11.5px] font-medium text-zinc-100 focus:outline-none focus:border-amber-400/50 transition-colors"
              title="AI Provider"
            >
              {PROVIDER_LIST.map((p) => (
                <option key={p} value={p}>
                  {PROVIDER_META[p].short}
                </option>
              ))}
            </select>

            {meta.local ? (
              <div className="flex items-center gap-1">
                <select
                  value={model}
                  onChange={(e) => selectModel(e.target.value)}
                  className="rounded-lg bg-black/40 border border-white/[.09] hover:border-white/20 px-2.5 py-1.5 text-[11.5px] text-zinc-100 max-w-[260px] focus:outline-none focus:border-amber-400/50"
                >
                  {localModels.length === 0 ? (
                    <option value="">No local models found</option>
                  ) : (
                    localModels.map((m) => (
                      <option key={m} value={m}>
                        {m}
                      </option>
                    ))
                  )}
                </select>
                <button
                  type="button"
                  title="Refresh local models"
                  disabled={loadingModels}
                  onClick={() => void fetchLiveModels(provider, model, true)}
                  className="rounded-lg p-1.5 border border-white/[.09] bg-black/40 hover:bg-white/[.08] text-zinc-400 hover:text-zinc-100 disabled:opacity-40 transition-colors"
                >
                  <RefreshCw size={12} className={loadingModels ? "animate-spin" : ""} />
                </button>
              </div>
            ) : (
              <div className="flex items-center gap-1">
                {customModelMode ? (
                  <div className="flex items-center gap-1">
                    <input
                      autoFocus
                      spellCheck={false}
                      className="rounded-lg bg-black/40 border border-amber-400/50 px-2.5 py-1.5 text-[11.5px] font-mono text-zinc-100 w-52 focus:outline-none"
                      placeholder={`e.g. ${meta.defaultModel}`}
                      value={model}
                      onChange={(e) => selectModel(e.target.value)}
                    />
                    <button
                      type="button"
                      onClick={() => setCustomModelMode(false)}
                      className="rounded-lg px-2 py-1.5 text-[11px] border border-white/10 bg-white/[.05] hover:bg-white/[.1] text-zinc-300"
                      title="Back to model list"
                    >
                      List
                    </button>
                  </div>
                ) : (
                  <select
                    value={
                      liveModels.some((m) => m.id === model) ||
                      meta.presets.some((p) => p.id === model)
                        ? model
                        : "__custom_current__"
                    }
                    onChange={(e) => {
                      if (e.target.value === "__custom_edit__") {
                        setCustomModelMode(true);
                      } else if (e.target.value !== "__custom_current__") {
                        selectModel(e.target.value);
                      }
                    }}
                    className="rounded-lg bg-black/40 border border-white/[.09] hover:border-white/20 px-2.5 py-1.5 text-[11.5px] text-zinc-100 max-w-[280px] focus:outline-none focus:border-amber-400/50 transition-colors"
                    title={model ? `Active model ID: ${model}` : "Choose any model accessible by your API key"}
                  >
                    {liveModels.length > 0 && (
                      <optgroup label={`Your ${meta.short} Key (${liveModels.length})`}>
                        {liveModels.map((m) => (
                          <option key={`live-${m.id}`} value={m.id}>
                            {cleanModelDisplayLabel(m.label, m.id)}
                          </option>
                        ))}
                      </optgroup>
                    )}
                    <optgroup label="Recommended">
                      {meta.presets
                        .filter((p) => !liveModels.some((lm) => lm.id === p.id))
                        .map((p) => (
                          <option key={`pre-${p.id}`} value={p.id}>
                            {p.label}
                          </option>
                        ))}
                    </optgroup>
                    {!liveModels.some((m) => m.id === model) &&
                      !meta.presets.some((p) => p.id === model) &&
                      model && (
                        <option value="__custom_current__">{model}</option>
                      )}
                    <option value="__custom_edit__">✎ Custom model ID…</option>
                  </select>
                )}
                <button
                  type="button"
                  title={
                    keyConfigured
                      ? `Refresh models for your ${meta.short} API key`
                      : "Save an API key first to fetch accessible models"
                  }
                  disabled={!keyConfigured || loadingModels}
                  onClick={() => void fetchLiveModels(provider, model, true)}
                  className="rounded-lg p-1.5 border border-white/[.09] bg-black/40 hover:bg-white/[.08] text-zinc-400 hover:text-zinc-100 disabled:opacity-40 transition-colors"
                >
                  <RefreshCw size={12} className={loadingModels ? "animate-spin" : ""} />
                </button>
              </div>
            )}

            <button
              type="button"
              onClick={() => setKeyDrawerOpen((v) => !v)}
              className={`inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-[11.5px] font-medium border transition-colors ${
                providerReady
                  ? "border-white/[.09] bg-white/[.04] text-zinc-200 hover:bg-white/[.08]"
                  : "border-amber-400/40 bg-amber-400/15 text-amber-200 hover:bg-amber-400/25"
              }`}
              title={
                providerReady
                  ? `Manage ${meta.short} API key`
                  : `Add your ${meta.short} API key`
              }
            >
              <span
                className={`w-1.5 h-1.5 rounded-full ${
                  providerReady ? "bg-emerald-400" : "bg-amber-400"
                }`}
              />
              <KeyRound size={11} className="opacity-80" />
              {meta.local
                ? localModels.length > 0
                  ? "Local"
                  : "Setup"
                : keyConfigured
                  ? "Key"
                  : "Add Key"}
            </button>
          </div>
        )}
      </header>

      {/* Collapsible Provider API Key / Custom Model Drawer */}
      {keyDrawerOpen && subView === "chat" && (
        <section className="shrink-0 rounded-xl border border-amber-400/30 bg-zinc-900/95 p-3.5 flex flex-wrap items-end gap-3">
          {meta.local ? (
            <div className="flex flex-wrap items-center justify-between gap-3 w-full">
              <div className="text-xs text-zinc-300">
                Running locally via <strong>{meta.label}</strong>. No API key needed — start the local server and refresh models.
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => void refreshProviderState(provider, model)}
                  className="inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 border border-white/10 bg-white/[.06] hover:bg-white/[.12]"
                >
                  <RefreshCw size={12} /> Refresh Local Models
                </button>
                <button
                  type="button"
                  onClick={() => void openUrl(meta.keyUrl)}
                  className="inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 border border-white/10 bg-white/[.06] hover:bg-white/[.12]"
                >
                  <ExternalLink size={12} /> Get {meta.short}
                </button>
              </div>
            </div>
          ) : (
            <>
              <label className="flex-1 min-w-[220px] space-y-1">
                <span className="text-[11px] text-zinc-400">
                  {meta.label} API Key (saved in OS Credential Manager)
                </span>
                <input
                  type="password"
                  className="w-full rounded-lg bg-black/40 border border-white/10 px-3 py-1.5 text-xs text-zinc-100"
                  placeholder={meta.keyHint}
                  value={apiKeyInput}
                  onChange={(e) => setApiKeyInput(e.target.value)}
                />
              </label>
              <label className="w-52 space-y-1">
                <span className="text-[11px] text-zinc-400">Custom Model ID</span>
                <input
                  className="w-full rounded-lg bg-black/40 border border-white/10 px-3 py-1.5 text-xs font-mono text-zinc-100"
                  value={model}
                  onChange={(e) => selectModel(e.target.value)}
                />
              </label>
              <div className="flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  disabled={!apiKeyInput.trim() || savingKey}
                  onClick={() => void handleSaveApiKey("save")}
                  className="rounded-lg px-3 py-1.5 text-xs font-semibold bg-amber-400 hover:bg-amber-300 text-zinc-950 disabled:opacity-40"
                >
                  {savingKey ? "Saving…" : "Save Key"}
                </button>
                {keyConfigured && (
                  <button
                    type="button"
                    disabled={savingKey}
                    onClick={() => void handleSaveApiKey("remove")}
                    className="rounded-lg px-2.5 py-1.5 text-xs border border-rose-400/30 bg-rose-500/10 text-rose-200"
                  >
                    Remove
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => void openUrl(meta.keyUrl)}
                  className="inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-xs border border-white/10 bg-white/[.05] hover:bg-white/[.1]"
                >
                  <ExternalLink size={12} /> Get Key
                </button>
              </div>
            </>
          )}
        </section>
      )}

      {/* Alerts */}
      {notice && (
        <div className="shrink-0 rounded-lg border border-emerald-400/30 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-200 flex items-center justify-between gap-2">
          <span className="flex items-center gap-1.5">
            <CheckCircle2 size={14} /> {notice}
          </span>
          {activeDraft && onOpenAuthorMod && notice.includes("Applied to") && (
            <button
              type="button"
              onClick={onOpenAuthorMod}
              className="inline-flex items-center gap-1 underline font-semibold text-amber-200"
            >
              View in Mod Author <ArrowUpRight size={12} />
            </button>
          )}
        </div>
      )}
      {error && (
        <div className="shrink-0 rounded-lg border border-rose-400/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-200 flex items-center gap-1.5">
          <AlertCircle size={14} /> {error}
        </div>
      )}

      {/* ==================== MAIN SUB-VIEW A: FULL-PAGE CHAT STUDIO ==================== */}
      {subView === "chat" && (
        <div className="flex-1 min-h-0 grid lg:grid-cols-[248px_minmax(0,1fr)] gap-3 overflow-hidden">
          {/* LEFT RAIL: Threads + Live Environment Context + Shared Folder */}
          <aside className="min-h-0 flex flex-col gap-2.5 overflow-y-auto pr-0.5">
            {/* Chat Threads */}
            <section className="rounded-xl border border-white/[.08] bg-zinc-900/65 p-3 space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-[10.5px] font-semibold uppercase tracking-wider text-zinc-500">
                  Chats{sessions.length > 0 ? ` · ${sessions.length}` : ""}
                </span>
                <button
                  type="button"
                  onClick={startNewChat}
                  className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11px] font-medium bg-amber-400/12 hover:bg-amber-400/22 text-amber-200 border border-amber-400/25 transition-colors"
                >
                  <Plus size={11} /> New
                </button>
              </div>
              <div className="space-y-0.5 max-h-48 overflow-y-auto">
                {sessions.length === 0 ? (
                  <p className="text-[11px] text-zinc-500 py-1.5">
                    Conversations save here automatically.
                  </p>
                ) : (
                  sessions.map((s) => (
                    <div
                      key={s.id}
                      className={`group flex items-center gap-1 rounded-lg px-2.5 py-1.5 transition-colors ${
                        s.id === sessionId
                          ? "bg-white/[.08] text-zinc-50"
                          : "hover:bg-white/[.04] text-zinc-400 hover:text-zinc-200"
                      }`}
                    >
                      <button
                        type="button"
                        onClick={() => loadSession(s)}
                        className="flex-1 min-w-0 text-left"
                      >
                        <div className="text-[11.5px] font-medium truncate">{s.nickname}</div>
                        <div className="text-[10px] text-zinc-500 truncate">
                          {s.messages.length} msgs · {s.provider}
                        </div>
                      </button>
                      <button
                        type="button"
                        title="Delete chat"
                        onClick={() => void deleteSession(s.id)}
                        className="opacity-0 group-hover:opacity-100 p-1 rounded text-zinc-500 hover:text-rose-300 transition-opacity"
                      >
                        <Trash2 size={11} />
                      </button>
                    </div>
                  ))
                )}
              </div>
            </section>

            {/* Live Context */}
            <section className="rounded-xl border border-white/[.08] bg-zinc-900/65 p-3 space-y-2.5">
              <div className="flex items-center justify-between">
                <span className="text-[10.5px] font-semibold uppercase tracking-wider text-zinc-500 flex items-center gap-1.5">
                  <Cpu size={11} className="text-amber-300/80" /> Context
                </span>
              </div>

              {/* Active Storefront & Mode Pill */}
              <div className="rounded-lg border border-white/[.07] bg-black/30 px-2.5 py-2 flex items-center gap-2">
                <span className={`w-2 h-2 rounded-full shrink-0 ${storeInfo.dotClass}`} />
                <div className="min-w-0 flex-1">
                  <div className="text-[11px] font-medium text-zinc-100 truncate">
                    {storeInfo.label}
                  </div>
                  <div className="text-[10px] text-zinc-400 truncate">
                    {directMode ? "As installed (Game folder)" : activeProfile?.name ?? "No profile"}
                  </div>
                </div>
              </div>

              {/* Active Mod Author Draft — compact unless a draft is open */}
              {activeDraft ? (
                <div className="rounded-lg border border-amber-400/30 bg-amber-400/[.06] p-2.5 space-y-1">
                  <label className="flex items-center justify-between gap-2 cursor-pointer">
                    <span className="inline-flex items-center gap-1.5 text-[11px] font-medium text-amber-100 truncate">
                      <input
                        type="checkbox"
                        className="accent-amber-400"
                        checked={includeActiveDraft}
                        onChange={(e) => setIncludeActiveDraft(e.target.checked)}
                      />
                      <span className="truncate">{activeDraft.modName}</span>
                    </span>
                    <span className="text-[10px] text-amber-300 shrink-0">
                      {activeDraft.parityScorePct}%
                    </span>
                  </label>
                  {onOpenAuthorMod && (
                    <button
                      type="button"
                      onClick={onOpenAuthorMod}
                      className="pl-5 text-[10px] text-amber-300/90 hover:underline inline-flex items-center gap-1"
                    >
                      Open in Mod Author →
                    </button>
                  )}
                </div>
              ) : (
                <div className="text-[10.5px] text-zinc-500 px-0.5">
                  No Mod Author draft open
                </div>
              )}

              <div className="space-y-1.5 pt-0.5">
                <label className="flex items-center gap-2 text-[11px] text-zinc-300 hover:text-zinc-100 cursor-pointer">
                  <input
                    type="checkbox"
                    className="accent-amber-400"
                    checked={includeLoadOrder}
                    onChange={(e) => setIncludeLoadOrder(e.target.checked)}
                  />
                  <Layers size={11} className="text-sky-300/80" />
                  Active Load Order
                </label>

                <label className="flex items-center gap-2 text-[11px] text-zinc-300 hover:text-zinc-100 cursor-pointer">
                  <input
                    type="checkbox"
                    className="accent-amber-400"
                    checked={includeAuthorLinks}
                    onChange={(e) => setIncludeAuthorLinks(e.target.checked)}
                  />
                  <LayoutTemplate size={11} className="text-orange-300/80" />
                  Mod Author Links
                </label>

                <label className="flex items-center gap-2 text-[11px] text-zinc-300 hover:text-zinc-100 cursor-pointer">
                  <input
                    type="checkbox"
                    className="accent-amber-400"
                    checked={includeLatestCrash}
                    onChange={(e) => setIncludeLatestCrash(e.target.checked)}
                  />
                  <Bug size={11} className="text-rose-300/80" />
                  Latest Crash Summary
                </label>
              </div>
            </section>

            {/* Shared Context Folder */}
            <section className="rounded-xl border border-white/[.08] bg-zinc-900/65 p-3 space-y-2">
              <div className="flex items-center justify-between gap-1">
                <span className="text-[10.5px] font-semibold uppercase tracking-wider text-zinc-500">
                  Shared Folder{sharedListing?.files.length ? ` · ${sharedListing.files.length}` : ""}
                </span>
                <div className="flex items-center gap-0.5">
                  <button
                    type="button"
                    title="Add file to shared context folder"
                    onClick={async () => {
                      const picked = await openDialog({ multiple: false });
                      if (typeof picked === "string") {
                        await invoke("import_ai_shared_files", { paths: [picked] });
                        await refreshShared();
                      }
                    }}
                    className="p-1 rounded hover:bg-white/10 text-zinc-500 hover:text-zinc-100 transition-colors"
                  >
                    <FilePlus2 size={12} />
                  </button>
                  <button
                    type="button"
                    title="Open shared folder in Explorer"
                    onClick={() => void invoke("open_ai_shared_folder")}
                    className="p-1 rounded hover:bg-white/10 text-zinc-500 hover:text-zinc-100 transition-colors"
                  >
                    <FolderOpen size={12} />
                  </button>
                </div>
              </div>
              {sharedListing && sharedListing.files.length > 0 ? (
                <div className="space-y-1 max-h-32 overflow-y-auto">
                  {sharedListing.files.map((f) => (
                    <label
                      key={f.name}
                      className="flex items-center gap-1.5 text-[11px] text-zinc-300 cursor-pointer hover:text-zinc-100"
                    >
                      <input
                        type="checkbox"
                        className="accent-amber-400"
                        disabled={!f.readable}
                        checked={selectedShared.includes(f.name)}
                        onChange={() =>
                          setSelectedShared((prev) =>
                            prev.includes(f.name)
                              ? prev.filter((x) => x !== f.name)
                              : [...prev, f.name]
                          )
                        }
                      />
                      <FileText size={11} className="text-zinc-500 shrink-0" />
                      <span className="truncate">{f.name}</span>
                    </label>
                  ))}
                </div>
              ) : (
                <p className="text-[10.5px] text-zinc-500">
                  Add lore sheets or notes here to reuse across chats.
                </p>
              )}
            </section>
          </aside>

          {/* MAIN CHAT CANVAS */}
          <section className="h-full min-h-0 flex flex-col rounded-xl border border-white/[.08] bg-zinc-900/60 overflow-hidden">
            {/* Minimal Thread Header */}
            <div className="shrink-0 px-4 py-2 border-b border-white/[.07] bg-black/20 flex flex-wrap items-center justify-between gap-2">
              {editingNick ? (
                <form
                  className="flex items-center gap-1.5 flex-1 max-w-sm"
                  onSubmit={(e) => {
                    e.preventDefault();
                    setEditingNick(false);
                    if (messages.length > 0) void persistSession(messages, nickname);
                  }}
                >
                  <input
                    autoFocus
                    className="flex-1 rounded-md bg-black/40 border border-amber-400/40 px-2.5 py-1 text-xs text-zinc-100 focus:outline-none"
                    value={nickname}
                    onChange={(e) => setNickname(e.target.value)}
                    placeholder="Nickname this chat…"
                  />
                  <button
                    type="submit"
                    className="p-1 rounded-md bg-amber-400 text-zinc-950"
                  >
                    <Check size={12} />
                  </button>
                </form>
              ) : (
                <div className="flex items-center gap-1.5 min-w-0">
                  <span className="text-[12.5px] font-medium text-zinc-100 truncate">
                    {nickname.trim() || "New chat"}
                  </span>
                  <button
                    type="button"
                    title="Rename chat"
                    onClick={() => setEditingNick(true)}
                    className="p-1 rounded text-zinc-500 hover:text-zinc-200 hover:bg-white/[.06] transition-colors"
                  >
                    <Pencil size={11} />
                  </button>
                </div>
              )}

              <div className="flex items-center gap-1.5">
                <select
                  value={focusMode}
                  onChange={(e) => setFocusMode(e.target.value as FocusMode)}
                  title="Assistant role / expertise focus"
                  className="rounded-lg bg-black/35 border border-white/[.08] hover:border-white/20 px-2.5 py-1 text-[11px] text-zinc-300 focus:outline-none focus:border-amber-400/40 transition-colors"
                >
                  {FOCUS_MODES.map((fm) => (
                    <option key={fm.id} value={fm.id}>
                      {fm.label}
                    </option>
                  ))}
                </select>
                {messages.length > 0 && (
                  <button
                    type="button"
                    title="Export full transcript to Sync's Shared Folder (.md)"
                    onClick={() => void exportChatToShared()}
                    className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[11px] border border-white/[.08] bg-white/[.03] hover:bg-white/[.08] text-zinc-400 hover:text-zinc-100 transition-colors"
                  >
                    <Download size={11} /> Export
                  </button>
                )}
              </div>
            </div>

            {/* Messages Area — centered editorial column */}
            <div className="flex-1 min-h-0 overflow-y-auto px-5 py-5">
              {messages.length === 0 ? (
                <div className="max-w-2xl mx-auto py-10 space-y-6">
                  <div className="text-center space-y-2.5">
                    <div className="w-11 h-11 mx-auto rounded-2xl bg-gradient-to-br from-amber-400/20 to-amber-500/5 border border-amber-400/25 flex items-center justify-center text-amber-300 shadow-inner">
                      <Sparkles size={20} />
                    </div>
                    <h2 className="text-base font-semibold tracking-tight text-zinc-50">
                      How can Sync AI help today?
                    </h2>
                    <div className="inline-flex items-center gap-1.5 rounded-full border border-white/[.08] bg-black/30 px-3 py-1 text-[11px] text-zinc-300">
                      <span className={`w-1.5 h-1.5 rounded-full ${storeInfo.dotClass}`} />
                      <span>{activeEnvLabel}</span>
                    </div>
                  </div>

                  <div className="grid sm:grid-cols-2 gap-2.5">
                    {quickPrompts.map((qp) => (
                      <button
                        key={qp.title}
                        type="button"
                        onClick={() => void sendMessage(qp.prompt)}
                        className="group text-left rounded-xl border border-white/[.08] bg-white/[.02] hover:border-amber-400/35 hover:bg-amber-400/[.05] p-3.5 space-y-1 transition-all"
                      >
                        <div className="text-[12px] font-medium text-zinc-100 group-hover:text-amber-100 flex items-center gap-1.5">
                          <Wand2 size={12} className="text-amber-300/80 shrink-0" />
                          <span className="truncate">{qp.title}</span>
                        </div>
                        <p className="text-[11px] text-zinc-400 line-clamp-2 leading-relaxed">
                          {qp.subtitle}
                        </p>
                      </button>
                    ))}
                  </div>
                </div>
              ) : (
                <div className="max-w-3xl mx-auto w-full space-y-5">
                  {messages.map((turn, idx) => (
                    <div
                      key={idx}
                      className={`flex flex-col gap-1.5 ${
                        turn.role === "user" ? "items-end" : "items-start"
                      }`}
                    >
                      {turn.role === "user" ? (
                        <div className="max-w-[82%] rounded-2xl rounded-br-md px-4 py-2.5 text-[12.5px] leading-relaxed bg-amber-400/[.13] border border-amber-400/25 text-zinc-50 whitespace-pre-wrap break-words">
                          {turn.text}
                        </div>
                      ) : (
                        <div className="w-full flex items-start gap-3">
                          <div className="w-6 h-6 mt-0.5 rounded-lg bg-amber-400/12 border border-amber-400/25 flex items-center justify-center text-amber-300 shrink-0">
                            <Bot size={13} />
                          </div>
                          <div className="flex-1 min-w-0 space-y-2">
                            <div className="rounded-2xl rounded-tl-md px-4 py-3 text-[12.5px] leading-[1.65] bg-white/[.025] border border-white/[.07] text-zinc-200 break-words">
                              <AiMarkdown
                                text={turn.text}
                                hasActiveModDraft={Boolean(activeDraft)}
                                onApplyCodeBlock={(target, code) =>
                                  applyReplyToMod(target, code)
                                }
                              />
                            </div>

                            <div className="flex flex-wrap items-center gap-1 pl-0.5">
                              {activeDraft && (
                                <>
                                  <button
                                    type="button"
                                    onClick={() => applyReplyToMod("nexus_bbcode", turn.text)}
                                    className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-[10.5px] font-medium bg-amber-400/15 hover:bg-amber-400 hover:text-zinc-950 text-amber-200 border border-amber-400/30 transition-colors"
                                  >
                                    <Wand2 size={10} /> Apply → Nexus
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => applyReplyToMod("cf_html", turn.text)}
                                    className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-[10.5px] font-medium bg-orange-500/15 hover:bg-orange-400 hover:text-zinc-950 text-orange-200 border border-orange-400/30 transition-colors"
                                  >
                                    <Wand2 size={10} /> Apply → CurseForge
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => applyReplyToMod("nexus_summary", turn.text)}
                                    className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-[10.5px] bg-white/[.04] hover:bg-white/[.1] text-zinc-300 border border-white/[.08]"
                                  >
                                    Summary
                                  </button>
                                </>
                              )}
                              <button
                                type="button"
                                onClick={async () => {
                                  await navigator.clipboard.writeText(turn.text);
                                  flashCopied(`copy-${idx}`);
                                }}
                                className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-[10.5px] text-zinc-500 hover:text-zinc-200 hover:bg-white/[.06] transition-colors"
                              >
                                {copiedId === `copy-${idx}` ? (
                                  <Check size={11} className="text-emerald-300" />
                                ) : (
                                  <Copy size={11} />
                                )}
                                Copy
                              </button>
                              <button
                                type="button"
                                onClick={() => void saveReplyToShared(turn.text, idx)}
                                className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-[10.5px] text-zinc-500 hover:text-zinc-200 hover:bg-white/[.06] transition-colors"
                              >
                                <BookmarkPlus size={11} /> Save Note
                              </button>
                              {idx === messages.length - 1 && (
                                <button
                                  type="button"
                                  disabled={sending}
                                  onClick={() => void regenerateLast()}
                                  className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-[10.5px] text-zinc-500 hover:text-amber-200 hover:bg-white/[.06] disabled:opacity-40 transition-colors"
                                >
                                  <RotateCw size={11} /> Regenerate
                                </button>
                              )}
                            </div>
                          </div>
                        </div>
                      )}
                    </div>
                  ))}

                  {sending && (
                    <div className="flex items-center gap-2.5 text-xs text-zinc-400 pl-9">
                      <Loader2 size={13} className="animate-spin text-amber-300" />
                      Thinking with {meta.short}…
                    </div>
                  )}
                </div>
              )}
              <div ref={transcriptEndRef} />
            </div>

            {/* Elevated Floating Composer Dock */}
            <form
              className="shrink-0 px-4 pb-3.5 pt-2 bg-gradient-to-t from-black/35 via-black/15 to-transparent"
              onSubmit={(e) => {
                e.preventDefault();
                void sendMessage();
              }}
            >
              <div className="max-w-3xl mx-auto rounded-2xl border border-white/[.11] bg-zinc-950/90 focus-within:border-amber-400/45 shadow-[0_8px_28px_rgba(0,0,0,0.35)] transition-colors overflow-hidden">
                {attachedFiles.length > 0 && (
                  <div className="flex flex-wrap items-center gap-1.5 px-3 pt-2.5">
                    {attachedFiles.map((f) => (
                      <span
                        key={f.name}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-amber-400/25 bg-amber-400/10 px-2 py-0.5 text-[11px] text-amber-200"
                      >
                        <Paperclip size={10} />
                        <span className="max-w-[180px] truncate">{f.name}</span>
                        <button
                          type="button"
                          aria-label={`Remove ${f.name}`}
                          onClick={() =>
                            setAttachedFiles((prev) =>
                              prev.filter((x) => x.name !== f.name)
                            )
                          }
                          className="text-amber-300/70 hover:text-rose-300"
                        >
                          <X size={10} />
                        </button>
                      </span>
                    ))}
                  </div>
                )}

                <textarea
                  rows={2}
                  className="w-full bg-transparent px-3.5 pt-2.5 pb-1.5 text-[12.5px] text-zinc-100 placeholder:text-zinc-500 focus:outline-none resize-none leading-relaxed"
                  placeholder={
                    activeDraft
                      ? `Ask about "${activeDraft.modName}", your ${storeInfo.label} load order, or Dragonwilds modding…`
                      : `Ask Sync AI about your ${storeInfo.label} setup, mods, or crashes…`
                  }
                  value={draft}
                  onChange={(e) => setDraft(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && !e.shiftKey) {
                      e.preventDefault();
                      void sendMessage();
                    }
                  }}
                />

                <div className="flex items-center justify-between gap-2 px-2.5 pb-2 pt-1">
                  <div className="flex items-center gap-2 min-w-0">
                    <button
                      type="button"
                      title="Attach a local log, JSON, mod.json, Lua, or text file (scrubbed before sending)"
                      disabled={sending}
                      onClick={() => void handleAttachFile()}
                      className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[11px] text-zinc-400 hover:text-amber-200 hover:bg-white/[.06] disabled:opacity-40 transition-colors"
                    >
                      <Paperclip size={13} />
                      <span className="hidden sm:inline">Attach</span>
                    </button>
                    <span className="text-[10.5px] text-zinc-500 truncate hidden md:inline">
                      {activeEnvLabel}
                    </span>
                  </div>

                  <button
                    type="submit"
                    disabled={sending || !draft.trim()}
                    className="inline-flex items-center justify-center gap-1.5 rounded-xl px-3.5 py-1.5 text-[11.5px] font-semibold bg-amber-400 hover:bg-amber-300 text-zinc-950 disabled:opacity-35 transition-colors shrink-0"
                  >
                    {sending ? <Loader2 size={13} className="animate-spin" /> : <Send size={12} />}
                    Send
                  </button>
                </div>
              </div>
            </form>
          </section>
        </div>
      )}

      {/* ==================== MAIN SUB-VIEW B: AI IMAGE STUDIO ==================== */}
      {subView === "images" && (
        <AiImageStudio activeModName={activeDraft?.modName ?? null} />
      )}
    </div>
  );
}
