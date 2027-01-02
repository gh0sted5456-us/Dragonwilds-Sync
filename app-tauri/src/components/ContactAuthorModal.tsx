import { useEffect, useMemo, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import {
  Bug,
  Check,
  CheckCircle2,
  Copy,
  ExternalLink,
  Loader2,
  Mail,
  MessageSquare,
  Send,
  X,
} from "lucide-react";
import { TopModalDialog } from "./TopModalDialog";
import { ProviderBadge, type BadgeProvider } from "./ProviderBadge";
import { openLink } from "../lib/providerLinks";

export type ContactMode = "message" | "bug";

export interface ContactModOption {
  name: string;
  version?: string | null;
  nexusModId?: number | null;
  nexusUrl?: string | null;
  curseforgeModId?: number | null;
  curseforgeUrl?: string | null;
  githubRepo?: string | null;
  githubUrl?: string | null;
  pageUrl?: string | null;
}

export interface CrashReportAttachment {
  headline: string;
  reason?: string | null;
  certainty?: number | null;
  assetOrPak?: string | null;
  platform?: string | null;
  gameVersion?: string | null;
  crashDate?: string | null;
}

export interface ContactAuthorTarget {
  author: string;
  avatarUrl?: string | null;
  nexusProfileUrl?: string | null;
  curseforgeProfileUrl?: string | null;
  githubProfileUrl?: string | null;
  /** Optional mod pre-selected (e.g. from a crash report or mod detail page) */
  mod?: ContactModOption | null;
  /** Optional list of the author's mods (e.g. from AuthorProfileModal) */
  authorMods?: ContactModOption[];
  /** Optional crash context to pre-fill bug / DM message */
  crashContext?: CrashReportAttachment | null;
  initialMode?: ContactMode;
}

interface ContactAuthorModalProps {
  target: ContactAuthorTarget | null;
  onClose: () => void;
}

function normalizeGithubRepo(raw?: string | null): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  const urlMatch = trimmed.match(/github\.com\/([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)/i);
  if (urlMatch) {
    return urlMatch[1].replace(/\.git$/i, "").replace(/\/+$/, "");
  }
  if (/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(trimmed)) {
    return trimmed.replace(/\.git$/i, "");
  }
  return null;
}

function buildDefaultSubject(
  mode: ContactMode,
  mod: ContactModOption | null,
  crash?: CrashReportAttachment | null
): string {
  const modLabel = mod?.name?.trim() || "";
  if (mode === "bug" && crash) {
    return modLabel
      ? `Crash Report (${modLabel}${mod?.version ? ` v${mod.version}` : ""}): ${crash.headline}`
      : `Crash Report: ${crash.headline}`;
  }
  if (mode === "bug") {
    return modLabel ? `Bug Report: ${modLabel}` : "Bug Report";
  }
  if (crash) {
    return modLabel
      ? `Question / Crash with ${modLabel}${mod?.version ? ` v${mod.version}` : ""}`
      : `Question regarding crash: ${crash.headline}`;
  }
  return modLabel ? `Message regarding ${modLabel}` : "Message from Dragonwilds: Sync";
}

function buildDefaultBody(
  mode: ContactMode,
  author: string,
  mod: ContactModOption | null,
  crash?: CrashReportAttachment | null
): string {
  if (crash) {
    const lines: string[] = [
      `Hi ${author || "there"},`,
      "",
      mode === "bug"
        ? `I encountered a crash in RuneScape: Dragonwilds that appears related to **${mod?.name || "your mod"}**${mod?.version ? ` (v${mod.version})` : ""}.`
        : `I wanted to reach out about a crash I hit while using **${mod?.name || "your mod"}**${mod?.version ? ` (v${mod.version})` : ""}.`,
      "",
      "**Crash Summary (from Dragonwilds: Sync)**",
      `- Headline: ${crash.headline}`,
    ];
    if (crash.certainty != null) {
      lines.push(`- Attribution Certainty: ${crash.certainty}%`);
    }
    if (crash.reason) {
      lines.push(`- Clue / Evidence: ${crash.reason}`);
    }
    if (crash.assetOrPak) {
      lines.push(`- Faulting Asset / File: ${crash.assetOrPak}`);
    }
    if (crash.platform || crash.gameVersion) {
      lines.push(
        `- Environment: ${[crash.platform, crash.gameVersion].filter(Boolean).join(" · ")}`
      );
    }
    if (crash.crashDate) {
      lines.push(`- Timestamp: ${crash.crashDate}`);
    }
    lines.push(
      "",
      "**Steps to reproduce:**",
      "1. ",
      "",
      "Thanks for your work on the mod!"
    );
    return lines.join("\n");
  }

  if (mode === "bug") {
    return [
      `Hi ${author || "there"},`,
      "",
      `I found a bug in ${mod?.name ? `**${mod.name}**${mod.version ? ` (v${mod.version})` : ""}` : "your mod"}:`,
      "",
      "**What happened:**",
      "",
      "**Steps to reproduce:**",
      "1. ",
      "",
      "Thanks!",
    ].join("\n");
  }

  return [
    `Hi ${author || "there"},`,
    "",
    mod?.name
      ? `I'm reaching out about **${mod.name}** (via Dragonwilds: Sync):`
      : "I'm reaching out via Dragonwilds: Sync:",
    "",
    "",
  ].join("\n");
}

export function ContactAuthorModal({ target, onClose }: ContactAuthorModalProps) {
  const [mode, setMode] = useState<ContactMode>(target?.initialMode ?? "message");
  const [selectedModIndex, setSelectedModIndex] = useState<number>(0);
  const [provider, setProvider] = useState<BadgeProvider>("nexus");
  const [subject, setSubject] = useState("");
  const [body, setBody] = useState("");
  const [copied, setCopied] = useState(false);
  const [ghConfigured, setGhConfigured] = useState(false);
  const [sendingApi, setSendingApi] = useState(false);
  const [apiSuccess, setApiSuccess] = useState<{ number: number; htmlUrl: string } | null>(null);
  const [error, setError] = useState<string | null>(null);

  const modOptions: ContactModOption[] = useMemo(() => {
    if (!target) return [];
    const list: ContactModOption[] = [];
    if (target.mod) list.push(target.mod);
    for (const m of target.authorMods ?? []) {
      const dup = list.some(
        (x) =>
          (x.nexusModId && m.nexusModId && x.nexusModId === m.nexusModId) ||
          x.name.toLowerCase() === m.name.toLowerCase()
      );
      if (!dup) list.push(m);
    }
    return list;
  }, [target]);

  const activeMod: ContactModOption | null =
    selectedModIndex >= 0 && selectedModIndex < modOptions.length
      ? modOptions[selectedModIndex]
      : null;

  const availableProviders = useMemo(() => {
    if (!target) return [] as BadgeProvider[];
    const set = new Set<BadgeProvider>();
    if (
      target.nexusProfileUrl ||
      (activeMod?.nexusModId && activeMod.nexusModId > 0) ||
      activeMod?.nexusUrl ||
      activeMod?.pageUrl?.toLowerCase().includes("nexusmods.com")
    ) {
      set.add("nexus");
    }
    if (
      target.curseforgeProfileUrl ||
      activeMod?.curseforgeModId ||
      activeMod?.curseforgeUrl ||
      activeMod?.pageUrl?.toLowerCase().includes("curseforge.com")
    ) {
      set.add("curseforge");
    }
    const repo =
      normalizeGithubRepo(activeMod?.githubRepo) ||
      normalizeGithubRepo(activeMod?.githubUrl) ||
      normalizeGithubRepo(activeMod?.pageUrl);
    if (repo || target.githubProfileUrl) {
      set.add("github");
    }
    if (set.size === 0) {
      set.add("nexus");
      set.add("curseforge");
    }
    return Array.from(set);
  }, [target, activeMod]);

  // Reset form when target changes
  useEffect(() => {
    if (!target) return;
    const nextMode: ContactMode = target.initialMode ?? (target.crashContext ? "bug" : "message");
    setMode(nextMode);
    setSelectedModIndex(target.mod ? 0 : modOptions.length > 0 ? 0 : -1);
    const firstMod = target.mod ?? modOptions[0] ?? null;
    setSubject(buildDefaultSubject(nextMode, firstMod, target.crashContext));
    setBody(buildDefaultBody(nextMode, target.author, firstMod, target.crashContext));
    setApiSuccess(null);
    setError(null);
    setCopied(false);

    void invoke<{ githubConfigured?: boolean }>("author_publish_status")
      .then((res) => setGhConfigured(Boolean(res?.githubConfigured)))
      .catch(() => setGhConfigured(false));
  }, [target]);

  // Keep selected provider valid when switching mods
  useEffect(() => {
    if (availableProviders.length > 0 && !availableProviders.includes(provider)) {
      setProvider(availableProviders[0]);
    }
  }, [availableProviders, provider]);

  if (!target) return null;

  const githubRepo =
    normalizeGithubRepo(activeMod?.githubRepo) ||
    normalizeGithubRepo(activeMod?.githubUrl) ||
    normalizeGithubRepo(activeMod?.pageUrl);

  const nexusModId = activeMod?.nexusModId && activeMod.nexusModId > 0 ? activeMod.nexusModId : null;
  const nexusModBaseUrl = nexusModId
    ? `https://www.nexusmods.com/runescapedragonwilds/mods/${nexusModId}`
    : activeMod?.nexusUrl?.split("?")[0].split("#")[0] ||
      (activeMod?.pageUrl?.toLowerCase().includes("nexusmods.com")
        ? activeMod.pageUrl.split("?")[0].split("#")[0]
        : null);

  const curseforgeBaseUrl = (
    activeMod?.curseforgeUrl ||
    (activeMod?.pageUrl?.toLowerCase().includes("curseforge.com") ? activeMod.pageUrl : null) ||
    ""
  )
    .split("?")[0]
    .split("#")[0]
    .replace(/\/+$/, "") || null;

  const authorSlug = target.author
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "");

  const nexusAuthorUrl =
    target.nexusProfileUrl ||
    (target.author.trim()
      ? `https://next.nexusmods.com/profile/${encodeURIComponent(target.author.trim())}`
      : "https://www.nexusmods.com/users/myaccount?tab=messages");

  const curseforgeAuthorUrl =
    target.curseforgeProfileUrl ||
    (authorSlug
      ? `https://www.curseforge.com/members/${encodeURIComponent(authorSlug)}`
      : "https://www.curseforge.com/inbox");

  const formattedCopyText = subject.trim()
    ? `${subject.trim()}\n\n${body.trim()}`
    : body.trim();

  async function copyDraft() {
    await navigator.clipboard.writeText(formattedCopyText).catch(() => {});
    setCopied(true);
    window.setTimeout(() => setCopied(false), 2000);
  }

  function switchMode(nextMode: ContactMode) {
    setMode(nextMode);
    setApiSuccess(null);
    setError(null);
    setSubject(buildDefaultSubject(nextMode, activeMod, target?.crashContext));
    setBody(buildDefaultBody(nextMode, target?.author ?? "", activeMod, target?.crashContext));
  }

  function switchMod(idx: number) {
    setSelectedModIndex(idx);
    const picked = idx >= 0 && idx < modOptions.length ? modOptions[idx] : null;
    setSubject(buildDefaultSubject(mode, picked, target?.crashContext));
    setBody(buildDefaultBody(mode, target?.author ?? "", picked, target?.crashContext));
    setApiSuccess(null);
  }

  async function handleSendGithubApi() {
    if (!githubRepo) return;
    setSendingApi(true);
    setError(null);
    setApiSuccess(null);
    try {
      const res = await invoke<{ number: number; htmlUrl: string; title: string }>(
        "create_github_issue",
        {
          repo: githubRepo,
          title: subject.trim() || `Message for ${target?.author || githubRepo}`,
          body: body.trim(),
          labels: mode === "bug" ? ["bug"] : null,
        }
      );
      setApiSuccess({ number: res.number, htmlUrl: res.htmlUrl });
    } catch (e) {
      setError(String(e).replace(/^Configuration error:\s*/i, ""));
    } finally {
      setSendingApi(false);
    }
  }

  async function handleOpenProviderDestination(url: string) {
    await copyDraft();
    void openLink(url);
  }

  // Primary + secondary in-app destination URLs for the chosen provider & mode
  const destination = (() => {
    if (provider === "github") {
      if (githubRepo) {
        const params = new URLSearchParams();
        if (subject.trim()) params.set("title", subject.trim());
        if (body.trim()) params.set("body", body.trim().slice(0, 3500));
        if (mode === "bug") params.set("labels", "bug");
        return {
          primaryLabel:
            mode === "bug"
              ? `Open Pre-Filled Issue on ${githubRepo}`
              : `Open Issue / Message on ${githubRepo}`,
          primaryUrl: `https://github.com/${githubRepo}/issues/new?${params.toString()}`,
          secondaryLabel: "View Repo Issues",
          secondaryUrl: `https://github.com/${githubRepo}/issues`,
          hint: ghConfigured
            ? "GitHub API token is connected — send directly via API above, or open the pre-filled issue page in Sync's browser."
            : "Opens GitHub's New Issue page inside Sync's browser with your subject & message pre-filled (and copied to clipboard).",
        };
      }
      return {
        primaryLabel: `Open ${target.author}'s GitHub Profile`,
        primaryUrl: target.githubProfileUrl || `https://github.com/${encodeURIComponent(target.author)}`,
        secondaryLabel: undefined,
        secondaryUrl: undefined,
        hint: "Message copied to clipboard — select the mod repository on GitHub to open an issue or discussion.",
      };
    }

    if (provider === "curseforge") {
      if (mode === "bug" && curseforgeBaseUrl) {
        return {
          primaryLabel: "Copy & Open CurseForge Issues / Comments",
          primaryUrl: `${curseforgeBaseUrl}/comments`,
          secondaryLabel: "CurseForge Mod Page",
          secondaryUrl: curseforgeBaseUrl,
          hint: "CurseForge requires web sign-in to post bug reports or comments — Sync copies your crash report and opens the mod's CurseForge page right inside the app.",
        };
      }
      return {
        primaryLabel: `Copy & Open ${target.author} on CurseForge`,
        primaryUrl: curseforgeAuthorUrl,
        secondaryLabel: "CurseForge Inbox",
        secondaryUrl: "https://www.curseforge.com/inbox",
        hint: "CurseForge DMs use your web session — Sync copies your message to the clipboard and opens the author's CurseForge profile in-app.",
      };
    }

    // Nexus Mods
    if (mode === "bug" && nexusModBaseUrl) {
      return {
        primaryLabel: "Copy & Open Nexus Bugs Tab",
        primaryUrl: `${nexusModBaseUrl}?tab=bugs`,
        secondaryLabel: "Nexus Posts / Forums",
        secondaryUrl: `${nexusModBaseUrl}?tab=posts`,
        hint: "Nexus Mods requires submitting new bug reports via your web session — Sync copies your formatted crash/bug report and opens the mod's Bugs tab right in-app.",
      };
    }
    return {
      primaryLabel: `Copy & Message ${target.author} on Nexus`,
      primaryUrl: nexusAuthorUrl,
      secondaryLabel: nexusModBaseUrl ? "Mod Posts Tab" : "Nexus Inbox",
      secondaryUrl: nexusModBaseUrl
        ? `${nexusModBaseUrl}?tab=posts`
        : "https://www.nexusmods.com/users/myaccount?tab=messages",
      hint: "Nexus Mods does not expose a public DM API — Sync copies your message to the clipboard and opens the author's Nexus profile right inside Sync's browser so you can click Send Message.",
    };
  })();

  return (
    <TopModalDialog
      ariaLabel={`Contact ${target.author}`}
      onClose={onClose}
      widthClass="w-[min(42rem,94vw)]"
    >
      <div
        role="dialog"
        aria-modal="true"
        className="w-full rounded-2xl border border-white/15 bg-zinc-900 shadow-2xl overflow-hidden flex flex-col max-h-[88vh] text-xs text-zinc-200"
      >
        {/* Header */}
        <header className="px-5 py-3.5 border-b border-white/10 bg-white/[.03] flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            {target.avatarUrl ? (
              <img
                src={target.avatarUrl}
                alt={target.author}
                className="w-9 h-9 rounded-full object-cover border border-white/15 shrink-0"
              />
            ) : (
              <div className="w-9 h-9 rounded-full bg-amber-400/15 border border-amber-400/30 flex items-center justify-center text-amber-200 shrink-0">
                {mode === "bug" ? <Bug size={16} /> : <Mail size={16} />}
              </div>
            )}
            <div className="min-w-0">
              <h2 className="text-sm font-bold text-zinc-50 truncate">
                {mode === "bug" ? "Report Bug / Crash" : "Message Mod Author"} · {target.author}
              </h2>
              <p className="text-[11px] text-zinc-400 truncate">
                {activeMod ? `Mod: ${activeMod.name}${activeMod.version ? ` v${activeMod.version}` : ""}` : "Direct outreach via linked provider"}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="p-1.5 rounded-lg text-zinc-400 hover:text-zinc-100 hover:bg-white/[.06]"
          >
            <X size={16} />
          </button>
        </header>

        {/* Body */}
        <div className="p-5 space-y-3.5 overflow-y-auto">
          {/* Mode + Provider Controls */}
          <div className="flex flex-wrap items-center justify-between gap-2.5">
            <div className="inline-flex rounded-lg border border-white/10 bg-zinc-950 p-0.5">
              <button
                type="button"
                onClick={() => switchMode("message")}
                className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-[11px] font-semibold transition-colors ${
                  mode === "message"
                    ? "bg-amber-400/20 text-amber-100"
                    : "text-zinc-400 hover:text-zinc-200"
                }`}
              >
                <MessageSquare size={12} /> Message Author
              </button>
              <button
                type="button"
                onClick={() => switchMode("bug")}
                className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-[11px] font-semibold transition-colors ${
                  mode === "bug"
                    ? "bg-rose-500/25 text-rose-100"
                    : "text-zinc-400 hover:text-zinc-200"
                }`}
              >
                <Bug size={12} /> Report Bug / Crash
              </button>
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-[10.5px] text-zinc-500 font-medium">Provider:</span>
              {availableProviders.map((p) => (
                <button
                  key={p}
                  type="button"
                  onClick={() => {
                    setProvider(p);
                    setApiSuccess(null);
                    setError(null);
                  }}
                  className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-[11px] font-semibold transition-colors ${
                    provider === p
                      ? "border-amber-400/50 bg-amber-400/15 text-amber-100"
                      : "border-white/10 bg-zinc-950 text-zinc-400 hover:text-zinc-200"
                  }`}
                >
                  <ProviderBadge provider={p} iconOnly />
                  {p === "nexus" ? "Nexus Mods" : p === "curseforge" ? "CurseForge" : "GitHub"}
                </button>
              ))}
            </div>
          </div>

          {/* Mod Picker (when author has multiple mods) */}
          {modOptions.length > 1 && (
            <label className="block space-y-1">
              <span className="text-[11px] font-medium text-zinc-400">Regarding Mod</span>
              <select
                value={selectedModIndex}
                onChange={(e) => switchMod(Number(e.target.value))}
                className="w-full h-8 rounded-lg bg-zinc-950 border border-white/10 px-2.5 text-xs text-zinc-100 focus:outline-none focus:border-amber-400/50"
              >
                <option value={-1}>General (Author Profile)</option>
                {modOptions.map((m, idx) => (
                  <option key={`${m.name}-${idx}`} value={idx}>
                    {m.name}
                    {m.version ? ` (v${m.version})` : ""}
                  </option>
                ))}
              </select>
            </label>
          )}

          {/* Subject */}
          <label className="block space-y-1">
            <span className="text-[11px] font-medium text-zinc-400">Subject / Title</span>
            <input
              type="text"
              value={subject}
              onChange={(e) => setSubject(e.target.value)}
              placeholder="Short summary of your message or bug…"
              className="w-full h-8 rounded-lg bg-zinc-950 border border-white/10 px-3 text-xs text-zinc-100 placeholder:text-zinc-500 focus:outline-none focus:border-amber-400/50"
            />
          </label>

          {/* Body */}
          <label className="block space-y-1">
            <div className="flex items-center justify-between">
              <span className="text-[11px] font-medium text-zinc-400">
                {mode === "bug" ? "Bug / Crash Report Details" : "Message"}
              </span>
              <button
                type="button"
                onClick={() => void copyDraft()}
                className="inline-flex items-center gap-1 text-[11px] text-zinc-400 hover:text-amber-200"
              >
                {copied ? <Check size={12} className="text-emerald-300" /> : <Copy size={12} />}
                {copied ? "Copied!" : "Copy text"}
              </button>
            </div>
            <textarea
              rows={8}
              value={body}
              onChange={(e) => setBody(e.target.value)}
              placeholder="Write your message or crash details…"
              className="w-full rounded-xl bg-zinc-950 border border-white/10 p-3 text-xs leading-relaxed text-zinc-100 placeholder:text-zinc-500 focus:outline-none focus:border-amber-400/50 font-mono"
            />
          </label>

          <p className="text-[11px] text-zinc-400 leading-relaxed bg-black/25 border border-white/[.06] rounded-lg px-3 py-2">
            {destination.hint}
          </p>

          {apiSuccess && (
            <div className="rounded-xl border border-emerald-400/35 bg-emerald-500/15 p-3 flex flex-wrap items-center justify-between gap-2 text-emerald-100">
              <span className="inline-flex items-center gap-1.5 font-semibold">
                <CheckCircle2 size={14} className="text-emerald-300" />
                Submitted directly via GitHub API (Issue #{apiSuccess.number})!
              </span>
              <button
                type="button"
                onClick={() => void openLink(apiSuccess.htmlUrl)}
                className="inline-flex items-center gap-1 rounded-lg border border-emerald-300/40 bg-emerald-500/20 hover:bg-emerald-500/30 px-2.5 py-1 text-[11px] font-semibold"
              >
                View Issue <ExternalLink size={11} />
              </button>
            </div>
          )}

          {error && (
            <p role="alert" className="text-xs text-rose-300">
              {error}
            </p>
          )}
        </div>

        {/* Footer Actions */}
        <footer className="px-5 py-3 border-t border-white/10 bg-white/[.02] flex flex-wrap items-center justify-between gap-2">
          <button
            type="button"
            onClick={onClose}
            className="h-8 px-3 rounded-lg border border-white/10 text-zinc-300 hover:bg-white/[.06] text-xs"
          >
            Close
          </button>

          <div className="flex flex-wrap items-center gap-2">
            {destination.secondaryLabel && destination.secondaryUrl && (
              <button
                type="button"
                onClick={() => void handleOpenProviderDestination(destination.secondaryUrl!)}
                className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-white/10 bg-white/[.05] hover:bg-white/[.1] px-3 text-xs font-medium text-zinc-200 transition-colors"
              >
                {destination.secondaryLabel}
                <ExternalLink size={11} className="opacity-75" />
              </button>
            )}

            {provider === "github" && githubRepo && ghConfigured && (
              <button
                type="button"
                disabled={sendingApi || !subject.trim() || !body.trim()}
                onClick={() => void handleSendGithubApi()}
                className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-emerald-400 hover:bg-emerald-300 text-zinc-950 px-3.5 text-xs font-semibold disabled:opacity-45 transition-colors"
              >
                {sendingApi ? <Loader2 size={13} className="animate-spin" /> : <Send size={13} />}
                Send via GitHub API
              </button>
            )}

            <button
              type="button"
              onClick={() => void handleOpenProviderDestination(destination.primaryUrl)}
              className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-amber-400 hover:bg-amber-300 text-zinc-950 px-3.5 text-xs font-semibold transition-colors"
            >
              {mode === "bug" ? <Bug size={13} /> : <Send size={13} />}
              {destination.primaryLabel}
              <ExternalLink size={11} />
            </button>
          </div>
        </footer>
      </div>
    </TopModalDialog>
  );
}
