import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import {
  AlertCircle,
  Check,
  Copy,
  FileWarning,
  Layers,
  Loader2,
  RotateCcw,
  Send,
  Settings2,
  ShieldCheck,
  Sparkles,
  Wrench,
} from "lucide-react";
import { AiMarkdown } from "./AiMarkdown";
import { safeStorageGet, safeStorageSet } from "../lib/storage";
import type { CrashAttributionResult } from "../lib/crashAttribution";
import type { CrashReport } from "../types";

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
  ollama: { label: "Ollama (Local)", local: true, defaultModel: "" },
  lmstudio: { label: "LM Studio (Local)", local: true, defaultModel: "" },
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

export interface HelpEnvSnapshot {
  osName: string;
  osVersion: string;
  runtimeLayer: string;
  storefront: string;
  gameVersion: string;
  ue4ssVersion: string;
  syncVersion: string;
  region?: string;
}

interface HelpAiDiagnosisProps {
  report: CrashReport | null;
  attribution?: CrashAttributionResult | null;
  envInfo?: HelpEnvSnapshot | null;
  activeProfileName?: string | null;
  autoRunSignal?: number;
  onOpenAiSetup?: () => void;
  onNotify?: (msg: string) => void;
}

function buildDiagnosticMarkdown(
  report: CrashReport | null,
  attribution: CrashAttributionResult | null | undefined,
  envInfo: HelpEnvSnapshot | null | undefined,
  activeProfileName: string | null | undefined,
  includeRawLogs: boolean
): string {
  const lines: string[] = ["# Dragonwilds: Sync — Help Center Diagnostic Context"];
  if (envInfo) {
    lines.push(
      "",
      "## Environment",
      `- OS: ${envInfo.osName}${envInfo.osVersion ? ` (${envInfo.osVersion})` : ""}`,
      `- Runtime: ${envInfo.runtimeLayer}`,
      `- Storefront: ${envInfo.storefront}`,
      `- Game Version: ${envInfo.gameVersion}`,
      `- UE4SS: ${envInfo.ue4ssVersion}`,
      `- Sync: v${envInfo.syncVersion}`
    );
  }
  if (activeProfileName) {
    lines.push(`- Active Profile: ${activeProfileName}`);
  }
  if (!report) {
    lines.push("", "_No specific crash dump selected; general troubleshooting mode._");
    return lines.join("\n");
  }

  lines.push(
    "",
    "## Crash Summary",
    `- Headline: ${report.headline}`,
    `- Severity: ${report.severity}`,
    `- Category: ${report.category}`,
    report.whatWentWrong ? `- What went wrong: ${report.whatWentWrong}` : "",
    report.whereItHappened ? `- Where it happened: ${report.whereItHappened}` : "",
    report.faultingModule ? `- Faulting module: ${report.faultingModule}` : "",
    report.exceptionCode ? `- Exception code: ${report.exceptionCode}` : "",
    report.profileName ? `- Profile at crash: ${report.profileName}` : "",
    report.sourcePath ? `- Source file: ${report.sourcePath.split(/[\\/]/).pop()}` : ""
  );

  if (attribution && attribution.sources.length > 0) {
    lines.push("", "## Ranked Source Certainty");
    for (const s of attribution.sources.slice(0, 6)) {
      lines.push(
        `- ${s.name} (${s.category}) — ${s.certainty}% (${s.confidenceLabel})${s.reasons.length ? `: ${s.reasons.slice(0, 2).join("; ")}` : ""}`
      );
    }
  }

  if (attribution && attribution.assets.length > 0) {
    lines.push("", "## Parsed Unreal Game Assets");
    for (const a of attribution.assets.slice(0, 12)) {
      lines.push(
        `- \`${a.path}\` (${a.assetType}, ${a.origin}${a.ownerHint ? ` · owner: ${a.ownerHint}` : ""}${a.isPrimary ? " · PRIMARY FAULT" : ""})`
      );
    }
  }

  if (report.matches.length > 0) {
    lines.push("", "## Matched Fingerprinted Mods");
    for (const m of report.matches.slice(0, 10)) {
      lines.push(`- **${m.name}** [${m.lane}] v${m.version}: ${m.evidence}`);
    }
  }

  if (report.suspectMods.length > 0) {
    lines.push("", "## Suspect Mods");
    for (const s of report.suspectMods.slice(0, 10)) {
      lines.push(
        `- ${s.modName}${s.lane ? ` [${s.lane}]` : ""}${s.author ? ` by ${s.author}` : ""}: ${s.reason}`
      );
    }
  }

  if (report.suggestedFixes.length > 0) {
    lines.push("", "## Local Suggested Fixes");
    for (const fix of report.suggestedFixes.slice(0, 6)) {
      lines.push(`- ${fix}`);
    }
  }

  if (report.loadedModDlls.length > 0) {
    lines.push("", "## Injected / Loaded Mod DLLs", report.loadedModDlls.slice(0, 20).join(", "));
  }

  if (report.callStackFrames.length > 0) {
    lines.push("", "## Top Call Stack Frames");
    for (const f of report.callStackFrames.slice(0, 16)) {
      lines.push(`- \`${f}\``);
    }
  }

  if (report.modlistAtCrash.length > 0) {
    lines.push("", `## Active Mods at Crash (${report.modlistAtCrash.length} active)`);
    for (const m of report.modlistAtCrash.slice(0, 45)) {
      lines.push(`- ${m.name} [${m.lane}] v${m.version}`);
    }
    if (report.modlistAtCrash.length > 45) {
      lines.push(`- … and ${report.modlistAtCrash.length - 45} more active mods`);
    }
  }

  if (includeRawLogs) {
    if (report.crashTimeline.length > 0) {
      lines.push("", "## Crash Timeline (Recent Events)");
      for (const ev of report.crashTimeline.slice(-20)) {
        lines.push(`- ${ev}`);
      }
    }
    if (report.rawExcerpt) {
      lines.push("", "## Redacted Log Excerpt", "```", report.rawExcerpt.slice(0, 4500), "```");
    } else if (report.redactedShareText) {
      lines.push(
        "",
        "## Redacted Report Summary",
        "```",
        report.redactedShareText.slice(0, 3500),
        "```"
      );
    }
  }

  return lines.filter((line) => line !== undefined).join("\n");
}

const CRASH_ACTIONS = [
  {
    id: "diagnose",
    label: "Diagnose this crash",
    icon: Sparkles,
    prompt:
      "Diagnose this Dragonwilds crash report clearly and concisely. Identify the most likely root cause (mod, loader, game asset, or system issue), explain why it happened in plain English, and give a short numbered checklist to fix and verify it.",
  },
  {
    id: "conflicts",
    label: "Check mod conflicts",
    icon: Layers,
    prompt:
      "Review the active modlist, suspect mods, and parsed Unreal assets in this crash report. Highlight any likely mod conflicts, load-order issues, or missing dependencies (UE4SS / RuneSchema / Settings Menu) and which mod to test disabling first.",
  },
  {
    id: "bugreport",
    label: "Draft bug report",
    icon: FileWarning,
    prompt:
      "Write a concise, polite, copy-ready bug report I can post for the mod author on Nexus Mods, CurseForge, or GitHub. Include the environment, faulting asset/module, steps to reproduce placeholder, and relevant redacted clues.",
  },
] as const;

const GENERAL_PROMPTS = [
  "Game crashes right on startup — what should I check first?",
  "My RuneSchema or UE4SS mods aren't loading in-game.",
  "How do I safely narrow down which mod is causing a crash?",
  "Difference between Steam, Epic, and Game Pass mod paths?",
];

export function HelpAiDiagnosis({
  report,
  attribution,
  envInfo,
  activeProfileName,
  autoRunSignal = 0,
  onOpenAiSetup,
  onNotify,
}: HelpAiDiagnosisProps) {
  const [provider] = useState<Provider>(getStoredProvider);
  const [model, setModel] = useState<string>(() => getStoredModel(getStoredProvider()));
  const [ready, setReady] = useState<boolean | null>(null);
  const [includeRawLogs, setIncludeRawLogs] = useState(true);
  const [turns, setTurns] = useState<Turn[]>([]);
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [copiedIdx, setCopiedIdx] = useState<number | null>(null);
  const lastAutoRun = useRef(0);
  const endRef = useRef<HTMLDivElement | null>(null);

  const meta = PROVIDER_LABELS[provider];
  const reportKey = report ? `${report.sourcePath}|${report.headline}` : "general";

  // Reset conversation when switching to a different crash report
  useEffect(() => {
    setTurns([]);
    setDraft("");
    setError(null);
    setNotice(null);
  }, [reportKey]);

  // Check if active provider has a configured key / local model
  useEffect(() => {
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
  }, [provider, meta.local, model]);

  useEffect(() => {
    if (turns.length > 0) {
      endRef.current?.scrollIntoView({ behavior: "smooth", block: "nearest" });
    }
  }, [turns.length, busy]);

  const diagnosticDoc = useMemo(
    () =>
      buildDiagnosticMarkdown(
        report,
        attribution,
        envInfo,
        activeProfileName,
        includeRawLogs
      ),
    [report, attribution, envInfo, activeProfileName, includeRawLogs]
  );

  const sendPrompt = useCallback(
    async (promptText: string) => {
      const clean = promptText.trim();
      if (!clean || busy) return;
      if (ready === false) {
        setError(
          meta.local
            ? `No running ${meta.label} model detected. Start it locally or switch providers in Sync AI.`
            : `Add your ${meta.label} API key in Sync AI to diagnose crashes inline.`
        );
        return;
      }

      const prevTurns = turns;
      const nextTurns: Turn[] = [...prevTurns, { role: "user", text: clean }];
      setTurns(nextTurns);
      setDraft("");
      setBusy(true);
      setError(null);
      setNotice(null);

      try {
        const res = await invoke<ChatReplyEx>("support_chat_ex", {
          request: {
            provider,
            model: model.trim() || meta.defaultModel,
            focus: "player",
            length: "detailed",
            files: [],
            contextNotes: [{ name: "help-center-diagnostic.md", text: diagnosticDoc }],
            sharedFiles: [],
            messages: nextTurns,
            confirmed: true,
          },
        });
        const resolvedModel = res.resolvedModel || model.trim();
        if (res.autoSwitchedFrom && resolvedModel && resolvedModel !== model.trim()) {
          setModel(resolvedModel);
          safeStorageSet("sync.chat.model." + provider, resolvedModel);
          setNotice(`Switched model to ${resolvedModel} for your ${meta.label} key.`);
        }
        setTurns([...nextTurns, { role: "assistant", text: res.reply }]);
      } catch (e) {
        setTurns(prevTurns);
        setDraft(clean);
        setError(String(e));
      } finally {
        setBusy(false);
      }
    },
    [busy, ready, meta.local, meta.label, meta.defaultModel, turns, provider, model, diagnosticDoc]
  );

  // Auto-run diagnosis when triggered from the crash headline button
  useEffect(() => {
    if (
      autoRunSignal > 0 &&
      autoRunSignal !== lastAutoRun.current &&
      report &&
      ready === true &&
      !busy &&
      turns.length === 0
    ) {
      lastAutoRun.current = autoRunSignal;
      void sendPrompt(CRASH_ACTIONS[0].prompt);
    }
  }, [autoRunSignal, report, ready, busy, turns.length, sendPrompt]);

  async function copyAnswer(text: string, idx: number) {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedIdx(idx);
      onNotify?.("Copied AI diagnosis to clipboard.");
      window.setTimeout(() => {
        setCopiedIdx((curr) => (curr === idx ? null : curr));
      }, 1800);
    } catch {
      // ignore
    }
  }

  return (
    <section className="rounded-2xl border border-white/[0.08] bg-zinc-950/65 p-4 space-y-3.5 text-xs">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-2.5">
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="w-8 h-8 rounded-xl bg-amber-300/[0.12] border border-amber-300/25 flex items-center justify-center text-amber-200 shrink-0">
            <Sparkles className="w-4 h-4" />
          </div>
          <div className="min-w-0">
            <div className="flex items-center gap-2 flex-wrap">
              <h3 className="text-sm font-semibold text-zinc-100">
                {report ? "AI Crash Diagnosis" : "AI Troubleshooting Assistant"}
              </h3>
              <span className="px-2 py-0.5 rounded-full text-[10.5px] font-medium bg-white/[0.05] border border-white/[0.08] text-zinc-300">
                {meta.label}
                {model ? ` · ${model}` : ""}
              </span>
            </div>
            <p className="text-[11px] text-zinc-400 mt-0.5">
              {report
                ? "Analyzes this report's source certainty, Unreal assets, stack frames, and mod list using your own Sync AI key."
                : "Ask about game crashes, loader setup, or mod conflicts right inside Help Center."}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2">
          {report && (
            <label className="inline-flex items-center gap-1.5 text-[11px] text-zinc-400 hover:text-zinc-200 cursor-pointer select-none px-2 py-1 rounded-lg bg-white/[0.03] border border-white/[0.06]">
              <input
                type="checkbox"
                checked={includeRawLogs}
                onChange={(e) => setIncludeRawLogs(e.target.checked)}
                className="accent-amber-300"
              />
              Include log excerpt
            </label>
          )}
          {turns.length > 0 && (
            <button
              type="button"
              disabled={busy}
              onClick={() => {
                setTurns([]);
                setError(null);
                setNotice(null);
              }}
              className="px-2.5 py-1.5 rounded-xl bg-white/[0.04] hover:bg-white/[0.08] border border-white/[0.08] text-zinc-300 inline-flex items-center gap-1.5 disabled:opacity-45"
            >
              <RotateCcw className="w-3.5 h-3.5" /> Reset
            </button>
          )}
          {onOpenAiSetup && (
            <button
              type="button"
              onClick={onOpenAiSetup}
              className="px-2.5 py-1.5 rounded-xl bg-white/[0.04] hover:bg-white/[0.08] border border-white/[0.08] text-zinc-300 hover:text-zinc-100 inline-flex items-center gap-1.5"
              title="Change AI provider, model, or API key in Sync AI"
            >
              <Settings2 className="w-3.5 h-3.5" /> AI settings
            </button>
          )}
        </div>
      </div>

      {/* Setup Banner when no key / local model is ready */}
      {ready === false && (
        <div className="rounded-xl border border-amber-300/25 bg-amber-300/[0.06] p-3.5 flex flex-wrap items-center justify-between gap-3">
          <div className="space-y-0.5 min-w-0 flex-1">
            <div className="font-medium text-amber-100 flex items-center gap-1.5">
              <Wrench className="w-3.5 h-3.5 text-amber-300" />
              Connect your AI key to enable inline Help diagnostics
            </div>
            <p className="text-[11px] text-zinc-300/90">
              Sync uses your own API key (Gemini, Claude, OpenAI, Grok, DeepSeek, OpenRouter) or a free local Ollama / LM Studio model. Personal paths are redacted automatically.
            </p>
          </div>
          {onOpenAiSetup && (
            <button
              type="button"
              onClick={onOpenAiSetup}
              className="px-3.5 py-2 rounded-xl bg-amber-300/[0.16] hover:bg-amber-300/[0.24] border border-amber-300/35 text-amber-100 font-medium inline-flex items-center gap-1.5 shrink-0"
            >
              <Sparkles className="w-3.5 h-3.5" /> Set up Sync AI
            </button>
          )}
        </div>
      )}

      {/* Guided Action Pills */}
      {report ? (
        <div className="flex flex-wrap items-center gap-2">
          {CRASH_ACTIONS.map((act, idx) => {
            const Icon = act.icon;
            return (
              <button
                key={act.id}
                type="button"
                disabled={busy || ready === false}
                onClick={() => void sendPrompt(act.prompt)}
                className={
                  idx === 0
                    ? "px-3.5 py-2 rounded-xl bg-amber-300/[0.15] hover:bg-amber-300/[0.23] border border-amber-300/30 text-amber-100 font-medium inline-flex items-center gap-1.5 disabled:opacity-45"
                    : "px-3 py-2 rounded-xl bg-white/[0.04] hover:bg-white/[0.09] border border-white/[0.08] text-zinc-200 font-medium inline-flex items-center gap-1.5 disabled:opacity-45"
                }
              >
                <Icon className="w-3.5 h-3.5 text-amber-300" />
                {act.label}
              </button>
            );
          })}
          <span className="ml-auto hidden sm:inline-flex items-center gap-1 text-[10.5px] text-zinc-500">
            <ShieldCheck className="w-3.5 h-3.5 text-emerald-400/80" />
            Redacted locally before sending
          </span>
        </div>
      ) : (
        turns.length === 0 && (
          <div className="flex flex-wrap gap-1.5">
            {GENERAL_PROMPTS.map((q) => (
              <button
                key={q}
                type="button"
                disabled={busy || ready === false}
                onClick={() => void sendPrompt(q)}
                className="px-3 py-1.5 rounded-xl bg-white/[0.04] hover:bg-white/[0.08] border border-white/[0.07] text-[11.5px] text-zinc-300 hover:text-zinc-100 text-left disabled:opacity-45"
              >
                {q}
              </button>
            ))}
          </div>
        )
      )}

      {notice && (
        <div className="rounded-xl border border-emerald-400/25 bg-emerald-400/[0.08] px-3 py-2 text-[11px] text-emerald-200">
          {notice}
        </div>
      )}

      {error && (
        <div
          role="alert"
          className="rounded-xl border border-rose-400/30 bg-rose-500/[0.09] px-3 py-2 text-[11.5px] text-rose-200 flex items-start gap-2"
        >
          <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-rose-300" />
          <span className="break-words">{error}</span>
        </div>
      )}

      {/* Diagnosis Thread */}
      {(turns.length > 0 || busy) && (
        <div className="space-y-3 max-h-[28rem] overflow-y-auto pr-1">
          {turns.map((turn, idx) => (
            <div
              key={idx}
              className={
                turn.role === "user"
                  ? "rounded-xl border border-white/[0.07] bg-white/[0.03] px-3.5 py-2.5 text-zinc-200"
                  : "rounded-xl border border-amber-300/20 bg-zinc-900/75 p-4 space-y-2.5 text-zinc-100"
              }
            >
              <div className="flex items-center justify-between gap-2 text-[10.5px] uppercase tracking-wider font-semibold text-zinc-400">
                <span className={turn.role === "assistant" ? "text-amber-200 inline-flex items-center gap-1.5" : ""}>
                  {turn.role === "assistant" ? (
                    <>
                      <Sparkles className="w-3 h-3 text-amber-300" />
                      Sync AI Diagnosis
                    </>
                  ) : (
                    "Your Question"
                  )}
                </span>
                {turn.role === "assistant" && (
                  <button
                    type="button"
                    onClick={() => void copyAnswer(turn.text, idx)}
                    className="normal-case tracking-normal font-medium px-2 py-0.5 rounded-lg bg-white/[0.05] hover:bg-white/[0.1] text-zinc-300 inline-flex items-center gap-1"
                  >
                    {copiedIdx === idx ? (
                      <>
                        <Check className="w-3 h-3 text-emerald-400" /> Copied
                      </>
                    ) : (
                      <>
                        <Copy className="w-3 h-3" /> Copy
                      </>
                    )}
                  </button>
                )}
              </div>
              {turn.role === "assistant" ? (
                <div className="text-xs leading-relaxed">
                  <AiMarkdown text={turn.text} />
                </div>
              ) : (
                <p className="text-xs text-zinc-200 whitespace-pre-wrap">{turn.text}</p>
              )}
            </div>
          ))}

          {busy && (
            <div className="rounded-xl border border-amber-300/20 bg-amber-300/[0.05] px-4 py-3 flex items-center gap-2.5 text-amber-100">
              <Loader2 className="w-4 h-4 animate-spin text-amber-300" />
              <span>Analyzing diagnostic evidence with {meta.label}…</span>
            </div>
          )}
          <div ref={endRef} />
        </div>
      )}

      {/* Inline Follow-up Input */}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void sendPrompt(draft);
        }}
        className="flex items-center gap-2 pt-1"
      >
        <input
          type="text"
          value={draft}
          disabled={busy || ready === false}
          onChange={(e) => setDraft(e.target.value)}
          placeholder={
            report
              ? "Ask a follow-up about this crash (e.g. 'Is it safe to disable this mod mid-save?')…"
              : "Describe your issue or paste an error message…"
          }
          className="flex-1 min-w-0 rounded-xl border border-white/[0.09] bg-black/35 px-3.5 py-2 text-xs text-zinc-100 placeholder:text-zinc-500 outline-none focus:border-amber-300/45 disabled:opacity-50"
        />
        <button
          type="submit"
          disabled={busy || ready === false || !draft.trim()}
          className="px-3.5 py-2 rounded-xl bg-amber-300/[0.18] hover:bg-amber-300/[0.28] border border-amber-300/35 text-amber-100 font-medium inline-flex items-center gap-1.5 shrink-0 disabled:opacity-40"
        >
          <Send className="w-3.5 h-3.5" />
          Ask AI
        </button>
      </form>
    </section>
  );
}
