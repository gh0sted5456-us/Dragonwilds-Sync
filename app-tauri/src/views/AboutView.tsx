import { PrivacyNotice } from "../components/PrivacyNotice";
import captureLicense from "../windows-capture.LICENSE.txt?raw";
import {
  ExternalLink,
  Layers,
  Server,
  HardDrive,
  LifeBuoy,
  GitBranch,
  PenTool,
  Keyboard,
  MessageSquare,
  Bug,
} from "lucide-react";
import {
  openLink,
  SYNC_NEXUS_BUGS,
  SYNC_NEXUS_FORUMS,
  SYNC_NEXUS_PAGE,
} from "../lib/providerLinks";
import { openUrl } from "@tauri-apps/plugin-opener";
import type { AppSettings, GameInstallation } from "../types";
import { STORE_LABELS } from "../types";

interface AboutViewProps {
  settings: AppSettings | null;
  installations: GameInstallation[];
}

import packageInfo from "../../package.json";

export function AboutView({ settings, installations }: AboutViewProps) {
  return (
    <div className="max-w-3xl space-y-6">
      {/* Brand Card (all application branding lives cleanly here) */}
      <section className="rounded-2xl border border-white/[0.08] bg-zinc-900/50 p-6 flex flex-wrap items-center justify-between gap-5">
        <div className="flex items-center gap-4">
          <img src="/dragonwilds-sync.svg" width="56" height="56" alt="" className="shrink-0" />
          <div>
            <div className="flex items-center gap-2.5 flex-wrap">
              <h1 className="text-xl font-semibold tracking-tight text-zinc-100">
                Dragonwilds: Sync
              </h1>
              <span className="px-2.5 py-0.5 rounded-full text-[11px] font-mono bg-amber-300/[0.12] text-amber-200 border border-amber-300/25">
                v{packageInfo.version}
              </span>
            </div>
            <p className="text-xs text-zinc-400 mt-1">
              Developed by <strong className="text-zinc-200">{packageInfo.author}</strong> for RuneScape: Dragonwilds.
            </p>
            <section aria-label="Donations" className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-2">
              <h2 className="text-sm font-semibold text-zinc-200">Donations</h2>
              <button type="button" title="Donations · ko-fi.com/jonesing4space"
                onClick={()=>void openLink("https://ko-fi.com/jonesing4space")}
                className="inline-flex items-center gap-2 rounded-lg border border-white/10 bg-white/5 px-3 py-1.5 text-xs font-medium hover:bg-white/10">
                <svg viewBox="0 0 32 24" width="21" height="16" aria-hidden="true">
                  <path fill="none" stroke="#fff" strokeWidth="4" d="M21 4h4a5 5 0 0 1 0 10h-4"/>
                  <path fill="#fff" d="M1 4Q1 2 3 2h20v12a8 8 0 0 1-8 8H9a8 8 0 0 1-8-8Z"/>
                  <path fill="#ff5e5b" d="M12 18 6 12C2 7 9 4 12 8c3-4 10-1 6 4Z"/>
                </svg>
                Support J4S on Ko-fi <ExternalLink size={12} className="text-zinc-400"/>
              </button>
              <p className="basis-full text-xs text-zinc-400">Donations are optional. Sync features are <strong className="text-zinc-200">NEVER</strong> locked behind a paywall.</p>
            </section>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() =>
              openUrl("https://github.com/gh0sted5456-us/Dragonwilds-Sync")
            }
            className="px-3 py-2 rounded-xl text-xs font-medium bg-white/[0.05] hover:bg-white/[0.1] text-zinc-200 border border-white/[0.08] inline-flex items-center gap-1.5"
          >
            <GitBranch className="w-3.5 h-3.5" /> GitHub
          </button>
          <button
            type="button"
            onClick={() => void openLink(SYNC_NEXUS_FORUMS)}
            title="Open Dragonwilds: Sync Discussion Forums on Nexus Mods (#1092)"
            className="px-3 py-2 rounded-xl text-xs font-medium bg-sky-500/10 hover:bg-sky-500/20 text-sky-200 border border-sky-400/25 inline-flex items-center gap-1.5"
          >
            <MessageSquare className="w-3.5 h-3.5" /> Discussion Forums
          </button>
          <button
            type="button"
            onClick={() => void openLink(SYNC_NEXUS_BUGS)}
            title="Open Dragonwilds: Sync Bug Reports on Nexus Mods (#1092)"
            className="px-3 py-2 rounded-xl text-xs font-medium bg-rose-500/10 hover:bg-rose-500/20 text-rose-200 border border-rose-400/25 inline-flex items-center gap-1.5"
          >
            <Bug className="w-3.5 h-3.5" /> Bug Reports
          </button>
          <button
            type="button"
            onClick={() =>
              openLink(SYNC_NEXUS_PAGE)
            }
            className="px-3 py-2 rounded-xl text-xs font-semibold bg-amber-300/[0.16] hover:bg-amber-300/[0.24] text-amber-100 border border-amber-300/30 inline-flex items-center gap-1.5"
          >
            <ExternalLink className="w-3.5 h-3.5" /> Sync on Nexus
          </button>
        </div>
      </section>

      <PrivacyNotice/>

      {/* Capabilities Grid */}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
        <div className="rounded-xl border border-white/[.08] bg-zinc-900/45 p-4 space-y-1.5">
          <div className="text-xs font-semibold text-zinc-100 flex items-center gap-2">
            <Layers className="w-4 h-4 text-amber-400" strokeWidth={1.75} />
            Profiles, Smart Load Order &amp; Frameworks
          </div>
          <p className="text-xs text-zinc-400 leading-relaxed">
            Manage Steam, Epic, and Game Pass profiles with manifest-tracked installs, dependency sorting, batch downloads, and optional UE4SS, RuneSchema, Settings Menu &amp; Mod Menu updates.
          </p>
        </div>

        <div className="rounded-xl border border-white/[.08] bg-zinc-900/45 p-4 space-y-1.5">
          <div className="text-xs font-semibold text-zinc-100 flex items-center gap-2">
            <Server className="w-4 h-4 text-emerald-400" strokeWidth={1.75} />
            Dedicated Servers &amp; Mod Sync
          </div>
          <p className="text-xs text-zinc-400 leading-relaxed">
            Install and run dedicated servers with live SteamCMD progress, shared load-order tools, and hash-verified client-to-host sync.
          </p>
        </div>

        <div className="rounded-xl border border-white/[.08] bg-zinc-900/45 p-4 space-y-1.5">
          <div className="text-xs font-semibold text-zinc-100 flex items-center gap-2">
            <HardDrive className="w-4 h-4 text-sky-400" strokeWidth={1.75} />
            Worlds, RSSaves &amp; Sync Key Backups
          </div>
          <p className="text-xs text-zinc-400 leading-relaxed">
            Back up worlds, characters, and RSSaves sidecars separately, archive prior mod versions, or carry full backups on a USB Sync Key or custom backup folders.
          </p>
        </div>

        <div className="rounded-xl border border-white/[.08] bg-zinc-900/45 p-4 space-y-1.5">
          <div className="text-xs font-semibold text-zinc-100 flex items-center gap-2">
            <Keyboard className="w-4 h-4 text-indigo-400" strokeWidth={1.75} />
            Game Settings &amp; Interactive Keybinds
          </div>
          <p className="text-xs text-zinc-400 leading-relaxed">
            Tune game settings and inspect or remap game, Settings Menu, and Mod Menu keybinds directly from an interactive visual keyboard.
          </p>
        </div>

        <div className="rounded-xl border border-white/[.08] bg-zinc-900/45 p-4 space-y-1.5">
          <div className="text-xs font-semibold text-zinc-100 flex items-center gap-2">
            <PenTool className="w-4 h-4 text-purple-400" strokeWidth={1.75} />
            Mod Author Studio &amp; Collections
          </div>
          <p className="text-xs text-zinc-400 leading-relaxed">
            Two-way visual BBCode &amp; HTML editing, atomic Nexus/CurseForge release queues, Series &amp; Collection batch publishing, GitHub automation, and consolidated bug triage.
          </p>
        </div>

        <div className="rounded-xl border border-white/[.08] bg-zinc-900/45 p-4 space-y-1.5">
          <div className="text-xs font-semibold text-zinc-100 flex items-center gap-2">
            <LifeBuoy className="w-4 h-4 text-rose-400" strokeWidth={1.75} />
            Help Center &amp; AI Crash Diagnostics
          </div>
          <p className="text-xs text-zinc-400 leading-relaxed">
            Pinpoint suspect mods and Unreal assets in crash dumps, inspect live loader logs, and get guided AI assistance right inside the Help Center or Mod Editor.
          </p>
        </div>
      </div>

      {/* Environment Info */}
      <details className="rounded-xl border border-white/[0.07] bg-zinc-900/40 p-4 space-y-2.5 text-xs">
        <summary className="cursor-pointer font-semibold text-zinc-300 hover:text-amber-200">
          Workspace and installation paths
        </summary>
        {settings && (
          <div className="font-mono text-[11px] text-zinc-400 space-y-1">
            <div>
              <span className="text-zinc-500">Staging:</span> {settings.stagingDir}
            </div>
            <div>
              <span className="text-zinc-500">Backups:</span> {settings.backupsDir}
            </div>
          </div>
        )}
        <div className="pt-2 border-t border-white/[0.06] space-y-1">
          {installations.length === 0 ? (
            <div className="text-zinc-500">No game installations linked yet.</div>
          ) : (
            installations.map((inst, idx) => (
              <div
                key={`${inst.platform}-${idx}`}
                className="flex items-center justify-between gap-2 text-[11px]"
              >
                <span className="text-zinc-300 font-medium">
                  {STORE_LABELS[inst.platform]}
                </span>
                <span className="font-mono text-zinc-500 truncate">
                  {inst.rootPath}
                </span>
              </div>
            ))
          )}
        </div>
      </details>
      <details className="text-xs text-zinc-400">
        <summary className="cursor-pointer">Windows Capture · MIT license</summary>
        <pre className="mt-3 whitespace-pre-wrap font-sans leading-5">{captureLicense}</pre>
      </details>
    </div>
  );
}
