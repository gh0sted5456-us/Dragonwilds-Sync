import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import {
  AlertCircle,
  Check,
  CheckCircle2,
  Copy,
  Maximize2,
  Minimize2,
  RotateCcw,
  Send,
  Settings2,
  Sparkles,
  Trash2,
  Wand2,
  X,
} from "lucide-react";
import { AiMarkdown } from "./AiMarkdown";
import { safeStorageGet, safeStorageSet } from "../lib/storage";
import {
  extractAiPageEdits,
  hasAnyAiPageEdits,
  type ExtractedAiPageEdits,
} from "../lib/aiPageEdits";
import type { AuthorNexusGalleryImage } from "../types";

type Provider =
  | "gemini"
  | "claude"
  | "openai"
  | "xai"
  | "deepseek"
  | "openrouter"
  | "ollama"
  | "lmstudio";

const PROVIDER_LABELS: Record<Provider, { label: string; local: boolean; defaultModel: string }> = {
  gemini: { label: "Gemini", local: false, defaultModel: "gemini-3.5-flash-lite" },
  claude: { label: "Claude", local: false, defaultModel: "claude-sonnet-4-5" },
  openai: { label: "OpenAI", local: false, defaultModel: "gpt-4.1-mini" },
  xai: { label: "Grok", local: false, defaultModel: "grok-3-mini" },
  deepseek: { label: "DeepSeek", local: false, defaultModel: "deepseek-chat" },
  openrouter: { label: "OpenRouter", local: false, defaultModel: "google/gemini-2.5-flash" },
  ollama: { label: "Ollama", local: true, defaultModel: "" },
  lmstudio: { label: "LM Studio", local: true, defaultModel: "" },
};

function getStoredProvider(): Provider {
  const saved = safeStorageGet("sync.chat.provider");
  if (saved && saved in PROVIDER_LABELS) return saved as Provider;
  return "gemini";
}

function getStoredModel(provider: Provider): string {
  const saved = safeStorageGet("sync.chat.model." + provider)?.trim();
  if (saved) return saved;
  return PROVIDER_LABELS[provider].defaultModel;
}

interface Turn {
  role: "user" | "assistant";
  text: string;
}

interface ChatReplyEx {
  reply: string;
  resolvedModel: string;
  autoSwitchedFrom?: string | null;
}

export interface AuthorAiDrawerContext {
  modKey: string;
  modName: string;
  version: string;
  status: string;
  categoryName: string;
  activePlatform: "nexus" | "curseforge" | "parity";
  nexusSummary: string;
  nexusBbcode: string;
  cfHtml: string;
  galleryImages: AuthorNexusGalleryImage[];
}

interface AuthorAiChatDrawerProps {
  open: boolean;
  context: AuthorAiDrawerContext;
  onClose: () => void;
  onApplyEdits: (
    edits: ExtractedAiPageEdits,
    mode: "all" | "nexus" | "curseforge" | "summary"
  ) => void;
  onUndo?: () => void;
  canUndo?: boolean;
  onOpenFullAi?: () => void;
}

const QUICK_PROMPTS = [
  {
    label: "Polish layout",
    prompt:
      "Polish and modernize this mod page layout. Keep all accurate facts and existing image URLs, improve section hierarchy, readability, and formatting, and return the updated full page in a ```bbcode``` block (plus a crisp ```nexus-summary``` under 350 chars).",
  },
  {
    label: "Write summary",
    prompt:
      "Write a punchy, accurate one-sentence summary under 300 characters for this mod page based on its description. Return it in a ```nexus-summary``` block.",
  },
  {
    label: "Create CurseForge HTML",
    prompt:
      "Create a clean, native CurseForge HTML version of this mod page matching its Nexus styling and structure. Return the full HTML in an ```html``` block.",
  },
  {
    label: "Add Install & FAQ",
    prompt:
      "Add a clean Installation (Dragonwilds: Sync + UE4SS / RuneSchema) and short FAQ section to this mod page without losing any existing content. Return the complete updated ```bbcode``` block.",
  },
] as const;

function buildLiveModContextDoc(ctx: AuthorAiDrawerContext): string {
  const lines: string[] = [
    "# Active Dragonwilds: Sync Mod Page Context (Direct Editing Mode)",
    "",
    "You are embedded directly inside the Mod Author editor for this mod.",
    "When the author asks you to edit, rewrite, expand, or format the page:",
    "- Put updated Nexus BBCode inside a fenced ```bbcode ... ``` block (complete ready-to-apply page unless the user explicitly asks for a snippet).",
    "- Put updated CurseForge HTML inside a fenced ```html ... ``` block.",
    "- Put an updated short summary (max 350 characters, plain text) inside a fenced ```nexus-summary ... ``` block.",
    "- Sync gives the author 1-click Apply buttons for each block, so keep code blocks clean and ready to drop straight into the editor!",
    "- Preserve existing image URLs unless asked to change them.",
    "",
    "## Mod Identity",
    `- Name: ${ctx.modName}`,
    `- Version: ${ctx.version || "1.0.0"}`,
    `- Status: ${ctx.status}`,
    ctx.categoryName ? `- Category: ${ctx.categoryName}` : "",
    `- Currently editing: ${ctx.activePlatform === "curseforge" ? "CurseForge Mode (HTML)" : ctx.activePlatform === "parity" ? "Parity View" : "Nexus Mode (BBCode)"}`,
    "",
    "## Current Short Summary",
    ctx.nexusSummary.trim() || "(empty)",
    "",
    "## Current Nexus BBCode",
    "```bbcode",
    (ctx.nexusBbcode || "(empty)").slice(0, 14000),
    "```",
    "",
    "## Current CurseForge HTML",
    "```html",
    (ctx.cfHtml || "(empty)").slice(0, 14000),
    "```",
  ];

  if (ctx.galleryImages.length > 0) {
    lines.push("", "## Uploaded Gallery Images (available to embed)");
    for (const img of ctx.galleryImages.slice(0, 12)) {
      lines.push(`- ${img.title || "Screenshot"}: ${img.url}`);
    }
  }

  return lines.filter((l) => l !== undefined).join("\n");
}

export function AuthorAiChatDrawer({
  open,
  context,
  onClose,
  onApplyEdits,
  onUndo,
  canUndo = false,
  onOpenFullAi,
}: AuthorAiChatDrawerProps) {
  const [provider] = useState<Provider>(getStoredProvider);
  const [model, setModel] = useState<string>(() => getStoredModel(getStoredProvider()));
  const [ready, setReady] = useState<boolean | null>(null);
  const [minimized, setMinimized] = useState(false);
  const [autoApply, setAutoApply] = useState(false);

  // Per-mod conversation memory within session
  const [turnsByMod, setTurnsByMod] = useState<Record<string, Turn[]>>({});
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [appliedTag, setAppliedTag] = useState<string | null>(null);
  const [copiedIdx, setCopiedIdx] = useState<number | null>(null);

  const endRef = useRef<HTMLDivElement | null>(null);
  const meta = PROVIDER_LABELS[provider];
  const turns = turnsByMod[context.modKey] ?? [];

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    (async () => {
      try {
        if (meta.local) {
          const models = await invoke<string[]>("local_chat_models", { provider });
          if (cancelled) return;
          if (!model && models[0]) {
            setModel(models[0]);
            safeStorageSet("sync.chat.model." + provider, models[0]);
          }
          setReady(models.length > 0);
        } else {
          const hasKey = await invoke<boolean>("review_key", {
            provider,
            action: "status",
            key: null,
          });
          if (!cancelled) setReady(Boolean(hasKey));
        }
      } catch {
        if (!cancelled) setReady(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [open, provider, meta.local, model]);

  useEffect(() => {
    if (open && !minimized && turns.length > 0) {
      endRef.current?.scrollIntoView({ behavior: "smooth", block: "nearest" });
    }
  }, [open, minimized, turns.length, busy]);

  const contextDoc = useMemo(() => buildLiveModContextDoc(context), [context]);

  const triggerApply = useCallback(
    (
      turnIdx: number,
      edits: ExtractedAiPageEdits,
      mode: "all" | "nexus" | "curseforge" | "summary"
    ) => {
      onApplyEdits(edits, mode);
      const tag = `${turnIdx}:${mode}`;
      setAppliedTag(tag);
      setNotice(
        mode === "all"
          ? "Applied AI edits directly to your mod page (Ctrl+Z to undo)."
          : mode === "nexus"
            ? "Applied BBCode directly to Nexus Mode."
            : mode === "curseforge"
              ? "Applied HTML directly to CurseForge Mode."
              : "Updated your short mod summary."
      );
      window.setTimeout(() => {
        setAppliedTag((cur) => (cur === tag ? null : cur));
      }, 2200);
    },
    [onApplyEdits]
  );

  const sendPrompt = useCallback(
    async (promptText: string) => {
      const clean = promptText.trim();
      if (!clean || busy) return;
      if (ready === false) {
        setError(
          meta.local
            ? `No running ${meta.label} model detected. Start it or switch providers in Sync AI.`
            : `Add your ${meta.label} API key in Sync AI to chat and edit directly.`
        );
        return;
      }

      const modKey = context.modKey;
      const prevTurns = turnsByMod[modKey] ?? [];
      const nextTurns: Turn[] = [...prevTurns, { role: "user", text: clean }];
      setTurnsByMod((prev) => ({ ...prev, [modKey]: nextTurns }));
      setDraft("");
      setBusy(true);
      setError(null);
      setNotice(null);

      try {
        const res = await invoke<ChatReplyEx>("support_chat_ex", {
          request: {
            provider,
            model: model.trim() || meta.defaultModel,
            focus: "author",
            length: "detailed",
            files: [],
            contextNotes: [{ name: "active-mod-page.md", text: contextDoc }],
            sharedFiles: [],
            messages: nextTurns,
            confirmed: true,
          },
        });
        const resolvedModel = res.resolvedModel || model.trim();
        if (res.autoSwitchedFrom && resolvedModel && resolvedModel !== model.trim()) {
          setModel(resolvedModel);
          safeStorageSet("sync.chat.model." + provider, resolvedModel);
          setNotice(`Auto-switched to ${resolvedModel} for your ${meta.label} key.`);
        }
        const finalTurns: Turn[] = [...nextTurns, { role: "assistant", text: res.reply }];
        setTurnsByMod((prev) => ({ ...prev, [modKey]: finalTurns }));

        if (autoApply) {
          const edits = extractAiPageEdits(res.reply);
          if (hasAnyAiPageEdits(edits)) {
            onApplyEdits(edits, "all");
            setNotice("Auto-applied AI edits directly to your mod page (Undo available).");
          }
        }
      } catch (e) {
        setTurnsByMod((prev) => ({ ...prev, [modKey]: prevTurns }));
        setDraft(clean);
        setError(String(e));
      } finally {
        setBusy(false);
      }
    },
    [
      busy,
      ready,
      meta.local,
      meta.label,
      meta.defaultModel,
      context.modKey,
      turnsByMod,
      provider,
      model,
      contextDoc,
      autoApply,
      onApplyEdits,
    ]
  );

  if (!open) return null;

  // Minimized bottom-right floating taskbar pill!
  if (minimized) {
    return (
      <div className="fixed right-5 bottom-5 z-40 flex items-center gap-1.5 rounded-2xl border border-amber-300/35 bg-[#151720]/95 backdrop-blur-md px-3 py-2 shadow-2xl">
        <button
          type="button"
          onClick={() => setMinimized(false)}
          className="inline-flex items-center gap-2 text-xs font-semibold text-amber-100 hover:text-amber-200"
        >
          <Sparkles size={13.5} className="text-amber-300" />
          <span>AI Editor · {context.modName.slice(0, 22)}</span>
          {busy && <span className="w-2 h-2 rounded-full bg-amber-300 animate-pulse" />}
          {turns.length > 0 && (
            <span className="px-1.5 py-0.2 rounded-full text-[10px] bg-white/10 text-zinc-300">
              {turns.length}
            </span>
          )}
          <Maximize2 size={12} className="text-zinc-400" />
        </button>
        <button
          type="button"
          onClick={onClose}
          title="Close AI Assistant"
          className="p-1 rounded-lg text-zinc-400 hover:text-zinc-100 hover:bg-white/10"
        >
          <X size={13} />
        </button>
      </div>
    );
  }

  return (
    <aside
      aria-label="In-Mod AI Page Assistant"
      className="fixed right-4 bottom-4 top-16 z-40 w-[min(430px,92vw)] rounded-2xl border border-white/[.13] bg-[#13151d]/96 backdrop-blur-xl shadow-2xl flex flex-col overflow-hidden"
    >
      {/* Header */}
      <div className="px-3.5 py-3 border-b border-white/[.08] bg-zinc-900/70 flex items-center justify-between gap-2">
        <div className="min-w-0">
          <div className="flex items-center gap-1.5 text-xs font-semibold text-zinc-100">
            <Sparkles size={13.5} className="text-amber-300 shrink-0" />
            <span className="truncate">AI Page Editor</span>
            <span className="px-1.5 py-0.2 rounded-md text-[10px] font-medium bg-amber-300/15 text-amber-200 border border-amber-300/25 truncate max-w-[130px]">
              {meta.label} · {(model || meta.defaultModel || "auto").split("/").pop()}
            </span>
          </div>
          <div className="text-[10.5px] text-zinc-400 truncate mt-0.5">
            Live access to <strong className="text-zinc-200">{context.modName}</strong> (BBCode · HTML · Summary)
          </div>
        </div>
        <div className="flex items-center gap-1 shrink-0">
          {canUndo && onUndo && (
            <button
              type="button"
              onClick={onUndo}
              title="Undo last page edit (Ctrl+Z)"
              className="p-1.5 rounded-lg text-amber-200 hover:bg-white/[.08] transition-colors"
            >
              <RotateCcw size={13.5} />
            </button>
          )}
          {turns.length > 0 && (
            <button
              type="button"
              onClick={() => {
                setTurnsByMod((prev) => ({ ...prev, [context.modKey]: [] }));
                setError(null);
                setNotice(null);
              }}
              title="Clear chat for this mod"
              className="p-1.5 rounded-lg text-zinc-400 hover:text-zinc-100 hover:bg-white/[.08] transition-colors"
            >
              <Trash2 size={13.5} />
            </button>
          )}
          {onOpenFullAi && (
            <button
              type="button"
              onClick={onOpenFullAi}
              title="Configure AI provider, API key, or model in Sync AI"
              className="p-1.5 rounded-lg text-zinc-400 hover:text-zinc-100 hover:bg-white/[.08] transition-colors"
            >
              <Settings2 size={13.5} />
            </button>
          )}
          <button
            type="button"
            onClick={() => setMinimized(true)}
            title="Minimize to floating taskbar"
            className="p-1.5 rounded-lg text-zinc-400 hover:text-zinc-100 hover:bg-white/[.08] transition-colors"
          >
            <Minimize2 size={13.5} />
          </button>
          <button
            type="button"
            onClick={onClose}
            title="Close AI Assistant"
            className="p-1.5 rounded-lg text-zinc-400 hover:text-zinc-100 hover:bg-white/[.08] transition-colors"
          >
            <X size={14} />
          </button>
        </div>
      </div>

      {/* Live Context & Auto-Apply Strip */}
      <div className="px-3.5 py-2 border-b border-white/[.06] bg-zinc-950/60 flex items-center justify-between gap-2 text-[10.5px]">
        <span className="text-zinc-400 truncate">
          Mode:{" "}
          <strong className="text-zinc-200">
            {context.activePlatform === "curseforge"
              ? "CurseForge HTML"
              : context.activePlatform === "parity"
                ? "Nexus + CF Parity"
                : "Nexus BBCode"}
          </strong>
        </span>
        <button
          type="button"
          onClick={() => setAutoApply((v) => !v)}
          title="When ON, AI page edits apply automatically to the live editor (Ctrl+Z always undoes)"
          className={`inline-flex items-center gap-1 rounded-lg px-2 py-0.5 border font-medium transition-colors ${
            autoApply
              ? "border-emerald-400/35 bg-emerald-500/15 text-emerald-200"
              : "border-white/[.08] bg-white/[.03] text-zinc-400 hover:text-zinc-200"
          }`}
        >
          <Wand2 size={10} />
          Auto-apply {autoApply ? "ON" : "OFF"}
        </button>
      </div>

      {/* Messages Area */}
      <div className="flex-1 overflow-y-auto p-3.5 space-y-3 text-xs">
        {ready === false && (
          <div className="rounded-xl border border-amber-300/30 bg-amber-300/[.08] p-3 space-y-2 text-[11.5px] text-amber-100">
            <div className="font-semibold flex items-center gap-1.5">
              <AlertCircle size={13} className="text-amber-300" />
              Connect your AI key to edit inline
            </div>
            <p className="text-zinc-300 leading-relaxed">
              Add your personal {meta.label} API key (or pick another provider) in Sync AI once — then come right back here to edit any mod page inline.
            </p>
            {onOpenFullAi && (
              <button
                type="button"
                onClick={onOpenFullAi}
                className="inline-flex h-7 items-center gap-1.5 rounded-lg bg-amber-300 hover:bg-amber-200 text-zinc-950 px-2.5 text-[11px] font-semibold"
              >
                <Settings2 size={11.5} /> Open AI Setup
              </button>
            )}
          </div>
        )}

        {turns.length === 0 ? (
          <div className="space-y-3 pt-2">
            <p className="text-[11.5px] text-zinc-400 leading-relaxed">
              Ask me to rewrite sections, clean up BBCode/HTML, craft a punchy summary, embed your gallery images, or match your Nexus &amp; CurseForge styling. Every suggestion has a <strong className="text-zinc-200">1-click Apply</strong> button right to your live editor.
            </p>
            <div className="grid grid-cols-2 gap-1.5">
              {QUICK_PROMPTS.map((qp) => (
                <button
                  key={qp.label}
                  type="button"
                  disabled={busy || ready === false}
                  onClick={() => void sendPrompt(qp.prompt)}
                  className="text-left rounded-xl border border-white/[.08] bg-white/[.03] hover:border-amber-300/35 hover:bg-amber-300/[.08] px-2.5 py-2 text-[11px] font-medium text-zinc-200 disabled:opacity-40 transition-colors"
                >
                  <Wand2 size={11} className="inline mr-1 text-amber-300" />
                  {qp.label}
                </button>
              ))}
            </div>
          </div>
        ) : (
          turns.map((turn, idx) => {
            const edits = turn.role === "assistant" ? extractAiPageEdits(turn.text) : null;
            const hasEdits = edits ? hasAnyAiPageEdits(edits) : false;
            return (
              <div
                key={idx}
                className={`rounded-xl border p-3 space-y-2 ${
                  turn.role === "user"
                    ? "border-amber-300/25 bg-amber-300/[.07] ml-6"
                    : "border-white/[.08] bg-zinc-900/75 mr-2"
                }`}
              >
                <div className="flex items-center justify-between gap-2 text-[10px] font-semibold uppercase tracking-wider text-zinc-400">
                  <span>{turn.role === "user" ? "You" : `AI · ${meta.label}`}</span>
                  {turn.role === "assistant" && (
                    <button
                      type="button"
                      onClick={() => {
                        void navigator.clipboard.writeText(turn.text);
                        setCopiedIdx(idx);
                        window.setTimeout(() => setCopiedIdx((c) => (c === idx ? null : c)), 1500);
                      }}
                      className="inline-flex items-center gap-1 text-zinc-400 hover:text-zinc-100 normal-case font-medium"
                    >
                      {copiedIdx === idx ? <Check size={10.5} className="text-emerald-300" /> : <Copy size={10.5} />}
                      Copy
                    </button>
                  )}
                </div>

                {turn.role === "user" ? (
                  <p className="text-zinc-100 whitespace-pre-wrap leading-relaxed">{turn.text}</p>
                ) : (
                  <div className="text-zinc-200 leading-relaxed">
                    <AiMarkdown text={turn.text} />
                  </div>
                )}

                {hasEdits && edits && (
                  <div className="pt-2 border-t border-white/[.08] flex flex-wrap items-center gap-1.5">
                    {edits.nexusBbcode && (
                      <button
                        type="button"
                        onClick={() => triggerApply(idx, edits, "nexus")}
                        className="inline-flex h-7 items-center gap-1 rounded-lg bg-amber-300 hover:bg-amber-200 text-zinc-950 px-2.5 text-[11px] font-semibold transition-colors"
                      >
                        {appliedTag === `${idx}:nexus` ? <Check size={11} /> : <Wand2 size={11} />}
                        Apply to Nexus
                      </button>
                    )}
                    {edits.cfHtml && (
                      <button
                        type="button"
                        onClick={() => triggerApply(idx, edits, "curseforge")}
                        className="inline-flex h-7 items-center gap-1 rounded-lg bg-orange-400/20 hover:bg-orange-400/30 border border-orange-400/35 text-orange-100 px-2.5 text-[11px] font-semibold transition-colors"
                      >
                        {appliedTag === `${idx}:curseforge` ? <Check size={11} /> : <Wand2 size={11} />}
                        Apply to CurseForge
                      </button>
                    )}
                    {edits.summary && (
                      <button
                        type="button"
                        onClick={() => triggerApply(idx, edits, "summary")}
                        className="inline-flex h-7 items-center gap-1 rounded-lg border border-white/[.12] bg-white/[.05] hover:bg-white/[.1] text-zinc-100 px-2.5 text-[11px] font-medium transition-colors"
                      >
                        {appliedTag === `${idx}:summary` ? <Check size={11} /> : <CheckCircle2 size={11} />}
                        Apply Summary
                      </button>
                    )}
                    {[edits.nexusBbcode, edits.cfHtml, edits.summary].filter(Boolean).length >= 2 && (
                      <button
                        type="button"
                        onClick={() => triggerApply(idx, edits, "all")}
                        className="inline-flex h-7 items-center gap-1 rounded-lg bg-emerald-500/20 hover:bg-emerald-500/30 border border-emerald-400/35 text-emerald-200 px-2.5 text-[11px] font-semibold transition-colors"
                      >
                        {appliedTag === `${idx}:all` ? <Check size={11} /> : <Sparkles size={11} />}
                        Apply All
                      </button>
                    )}
                  </div>
                )}
              </div>
            );
          })
        )}

        {busy && (
          <div className="rounded-xl border border-amber-300/20 bg-amber-300/[.05] px-3 py-2.5 text-[11.5px] text-amber-100 flex items-center gap-2">
            <Sparkles size={12.5} className="animate-pulse text-amber-300" />
            Drafting edits for {context.modName}…
          </div>
        )}

        {error && (
          <div className="rounded-xl border border-rose-400/35 bg-rose-500/10 px-3 py-2 text-[11.5px] text-rose-200">
            {error}
          </div>
        )}
        {notice && (
          <div className="rounded-xl border border-emerald-400/30 bg-emerald-500/10 px-3 py-2 text-[11px] text-emerald-200 flex items-center justify-between gap-2">
            <span>{notice}</span>
            {canUndo && onUndo && (
              <button
                type="button"
                onClick={onUndo}
                className="text-amber-200 hover:underline font-semibold shrink-0"
              >
                Undo
              </button>
            )}
          </div>
        )}
        <div ref={endRef} />
      </div>

      {/* Prompt Input Footer */}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void sendPrompt(draft);
        }}
        className="p-3 border-t border-white/[.08] bg-zinc-900/75 space-y-2"
      >
        <div className="flex items-end gap-2">
          <textarea
            rows={2}
            value={draft}
            disabled={busy}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                void sendPrompt(draft);
              }
            }}
            placeholder={`Ask AI to edit ${context.modName}… (Enter to send, Shift+Enter for newline)`}
            className="flex-1 resize-none rounded-xl bg-zinc-950/85 border border-white/[.11] px-3 py-2 text-xs text-zinc-100 placeholder:text-zinc-500 focus:outline-none focus:border-amber-300/45"
          />
          <button
            type="submit"
            disabled={busy || !draft.trim()}
            className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-amber-300 hover:bg-amber-200 text-zinc-950 disabled:opacity-40 transition-colors"
            title="Send prompt"
          >
            <Send size={14} />
          </button>
        </div>
      </form>
    </aside>
  );
}
