import { useCallback, useEffect, useMemo, useState } from "react";
import {
  Check,
  Copy,
  Eye,
  EyeOff,
  Loader2,
  Lock,
  Plug,
  Power,
  RotateCcw,
  RotateCw,
  Search,
  Shield,
  ShieldAlert,
  ShieldCheck,
} from "lucide-react";
import { api } from "../lib/tauri";
import type { McpAccessLevel, McpServerStatus, McpToolSummary } from "../types";

type TierFilter = "all" | "read" | "write" | "full" | "active";

const ACCESS_MODES: {
  id: McpAccessLevel;
  label: string;
  badge: string;
  summary: string;
  activeCls: string;
  dotCls: string;
}[] = [
  {
    id: "read",
    label: "Read",
    badge: "Safe default",
    summary:
      "Inspect profiles, mods, game settings, keybinds, Nexus/CurseForge pages, bug reports & shared docs. Zero edits.",
    activeCls: "border-emerald-400/50 bg-emerald-500/12 text-emerald-100",
    dotCls: "bg-emerald-400",
  },
  {
    id: "write",
    label: "Write",
    badge: "Local & staging",
    summary:
      "Includes Read + local edits (toggle mods, INI settings, remap keybinds, package mods, private Nexus staging & templates). Live public publishing stays locked.",
    activeCls: "border-amber-400/50 bg-amber-500/12 text-amber-100",
    dotCls: "bg-amber-400",
  },
  {
    id: "full",
    label: "Full Control",
    badge: "Live publishing",
    summary:
      "Includes Read + Write + live remote publishing (update Nexus pages, post changelogs, reply to bugs, publish to Nexus / CurseForge / GitHub & push collections).",
    activeCls: "border-rose-400/50 bg-rose-500/12 text-rose-100",
    dotCls: "bg-rose-400",
  },
];

function tierPill(tier: string) {
  if (tier === "full") {
    return {
      label: "Full Control",
      cls: "border-rose-400/35 bg-rose-500/15 text-rose-200",
    };
  }
  if (tier === "write") {
    return {
      label: "Write",
      cls: "border-amber-400/35 bg-amber-500/15 text-amber-200",
    };
  }
  return {
    label: "Read",
    cls: "border-emerald-400/30 bg-emerald-500/12 text-emerald-200",
  };
}

export function McpServerPanel() {
  const [status, setStatus] = useState<McpServerStatus | null>(null);
  const [portInput, setPortInput] = useState("47831");
  const [busy, setBusy] = useState(false);
  const [showToken, setShowToken] = useState(false);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [tierFilter, setTierFilter] = useState<TierFilter>("all");
  const [toolSearch, setToolSearch] = useState("");

  const flashCopied = (id: string) => {
    setCopiedId(id);
    window.setTimeout(() => {
      setCopiedId((curr) => (curr === id ? null : curr));
    }, 1800);
  };

  const refresh = useCallback(async () => {
    try {
      const st = await api.mcpServerStatus();
      setStatus(st);
      setPortInput(String(st.port));
      setError("");
    } catch (e) {
      setError(String(e));
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  async function runAction(fn: () => Promise<McpServerStatus>, okMsg?: string) {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const next = await fn();
      setStatus(next);
      setPortInput(String(next.port));
      if (okMsg) setNotice(okMsg);
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }

  const accessLevel: McpAccessLevel = (status?.accessLevel ??
    (status?.allowWrites === false ? "read" : "full")) as McpAccessLevel;

  const toolCounts = useMemo(() => {
    const tools = status?.tools ?? [];
    return {
      total: tools.length,
      active: tools.filter((t) => t.active !== false).length,
      read: tools.filter((t) => (t.tier || (t.mutates ? "write" : "read")) === "read").length,
      write: tools.filter((t) => t.tier === "write").length,
      full: tools.filter((t) => t.tier === "full").length,
    };
  }, [status?.tools]);

  const groupedTools = useMemo(() => {
    const tools = status?.tools ?? [];
    const q = toolSearch.trim().toLowerCase();
    const filtered = tools.filter((t) => {
      const tier = t.tier || (t.mutates ? "write" : "read");
      if (tierFilter === "active" && !t.active) return false;
      if (tierFilter !== "all" && tierFilter !== "active" && tier !== tierFilter) {
        return false;
      }
      if (q) {
        const hay = `${t.name} ${t.category ?? ""} ${t.description}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
    const map = new Map<string, McpToolSummary[]>();
    for (const t of filtered) {
      const cat = t.category || "Launcher";
      const list = map.get(cat) ?? [];
      list.push(t);
      map.set(cat, list);
    }
    return Array.from(map.entries());
  }, [status?.tools, tierFilter, toolSearch]);

  return (
    <section className="space-y-4">
      {/* Main Server Control & Startup Card */}
      <div className="rounded-xl border border-white/[.08] bg-zinc-900/65 p-5 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="space-y-1 min-w-0 flex-1">
            <h2 className="text-base font-semibold text-zinc-100 flex flex-wrap items-center gap-2">
              <Plug size={16} className="text-emerald-300 shrink-0" />
              <span>Local MCP Server</span>
              <span className="text-[10.5px] font-mono font-normal px-1.5 py-0.5 rounded bg-white/[.06] text-zinc-400">
                JSON-RPC 2.0
              </span>
              <span
                className={`px-2 py-0.5 rounded-full text-[10.5px] font-semibold border ${
                  status?.running
                    ? "bg-emerald-500/15 text-emerald-200 border-emerald-400/35"
                    : "bg-zinc-700/30 text-zinc-400 border-white/10"
                }`}
              >
                {status?.running ? "Running" : "Stopped"}
              </span>
            </h2>
            <p className="text-xs text-zinc-400 leading-relaxed max-w-2xl">
              Connect Antigravity, Claude Desktop, Cursor, or any Model Context Protocol client to Dragonwilds: Sync over local loopback (<code>127.0.0.1</code>). Control exact permissions below with Read, Write, Full Control, and per-tool rules.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <label className="inline-flex items-center gap-1.5 text-xs text-zinc-400">
              Port
              <input
                className="w-20 h-8 rounded-lg bg-zinc-950 border border-white/[.08] px-2 text-xs font-mono text-zinc-100 disabled:opacity-50 focus:border-amber-400/50 focus:outline-none"
                value={portInput}
                disabled={status?.running || busy}
                onChange={(e) => setPortInput(e.target.value)}
              />
            </label>
            {status?.running ? (
              <button
                type="button"
                disabled={busy}
                onClick={() => void runAction(() => api.mcpServerStop(), "Stopped local MCP server.")}
                className="inline-flex h-8 items-center gap-1.5 rounded-lg px-3.5 text-xs font-semibold bg-rose-500/20 hover:bg-rose-500/30 border border-rose-400/40 text-rose-200 disabled:opacity-50"
              >
                {busy ? <Loader2 size={13} className="animate-spin" /> : <Power size={13} />}
                Stop Server
              </button>
            ) : (
              <button
                type="button"
                disabled={busy}
                onClick={() =>
                  void runAction(
                    () => api.mcpServerStart(Number(portInput) || 47831),
                    `Local MCP server started on 127.0.0.1:${Number(portInput) || 47831}.`
                  )
                }
                className="inline-flex h-8 items-center gap-1.5 rounded-lg px-3.5 text-xs font-semibold bg-emerald-400 hover:bg-emerald-300 text-zinc-950 disabled:opacity-50"
              >
                {busy ? <Loader2 size={13} className="animate-spin" /> : <Power size={13} />}
                Start MCP Server
              </button>
            )}
          </div>
        </div>

        {/* Auto-Start on Launch + Security Strip */}
        <div className="rounded-xl border border-white/[.08] bg-zinc-950/60 px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-3 text-xs">
          <label className="inline-flex items-center gap-2.5 cursor-pointer select-none">
            <input
              type="checkbox"
              checked={Boolean(status?.autoStart)}
              disabled={busy || !status}
              onChange={(e) =>
                void runAction(
                  () => api.mcpServerSetAutoStart(e.target.checked),
                  e.target.checked
                    ? "MCP server will start automatically whenever Dragonwilds: Sync launches."
                    : "MCP auto-start disabled."
                )
              }
              className="accent-emerald-400 w-4 h-4 rounded"
            />
            <div>
              <div className="font-medium text-zinc-100">
                Start MCP server automatically when Dragonwilds: Sync launches
              </div>
              <div className="text-[11px] text-zinc-400">
                Starts silently on <code>127.0.0.1:{status?.port ?? 47831}</code> at program boot so AI clients can connect immediately.
              </div>
            </div>
          </label>
          <span className="inline-flex items-center gap-1.5 text-[11px] text-emerald-300/90 shrink-0">
            <ShieldCheck size={13} /> Loopback only · Bearer token auth · Zero telemetry
          </span>
        </div>

        {/* 3-Tier Permission Selector: Read / Write / Full Control */}
        <div className="space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="text-xs font-semibold text-zinc-100 flex items-center gap-1.5">
              <Shield size={13} className="text-amber-300" />
              Permission Mode
            </div>
            <span className="text-[11px] text-zinc-400">
              {toolCounts.active} of {toolCounts.total} tools active
            </span>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-2.5">
            {ACCESS_MODES.map((mode) => {
              const selected = accessLevel === mode.id;
              return (
                <button
                  key={mode.id}
                  type="button"
                  disabled={busy || !status}
                  aria-pressed={selected}
                  onClick={() =>
                    void runAction(
                      () => api.mcpServerSetAccessLevel(mode.id),
                      `MCP permission mode set to ${mode.label}.`
                    )
                  }
                  className={`rounded-xl border p-3 text-left transition-colors space-y-1.5 disabled:opacity-50 ${
                    selected
                      ? mode.activeCls
                      : "border-white/[.08] bg-zinc-950/55 text-zinc-300 hover:border-white/20 hover:bg-white/[.03]"
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-2 text-xs font-semibold">
                      <span
                        className={`w-2 h-2 rounded-full ${selected ? mode.dotCls : "bg-zinc-600"}`}
                      />
                      {mode.label}
                    </span>
                    <span className="text-[10px] px-1.5 py-0.5 rounded bg-black/30 text-zinc-300">
                      {mode.badge}
                    </span>
                  </div>
                  <p className="text-[11px] text-zinc-400 leading-relaxed">{mode.summary}</p>
                </button>
              );
            })}
          </div>
        </div>

        {notice && (
          <p role="status" className="text-xs text-emerald-300 flex items-center gap-1.5">
            <Check size={13} /> {notice}
          </p>
        )}
        {error && (
          <p role="alert" className="text-xs text-rose-300 flex items-center gap-1.5">
            <ShieldAlert size={13} /> {error}
          </p>
        )}

        {/* Endpoint, Token & Client Config JSON */}
        {status && (
          <div className="grid md:grid-cols-2 gap-3.5 pt-1">
            <div className="rounded-xl border border-white/[.08] bg-zinc-950/60 p-3.5 space-y-2.5">
              <div className="text-xs font-semibold text-zinc-100">Endpoint &amp; Auth Token</div>
              <div className="space-y-1">
                <div className="text-[10.5px] text-zinc-400">MCP JSON-RPC Endpoint</div>
                <div className="flex items-center gap-1.5">
                  <code className="flex-1 rounded-lg bg-black/50 border border-white/[.08] px-2.5 py-1.5 text-[11px] text-amber-200 truncate">
                    {status.endpoint}
                  </code>
                  <button
                    type="button"
                    title="Copy endpoint URL"
                    onClick={async () => {
                      await navigator.clipboard.writeText(status.endpoint);
                      flashCopied("mcp-url");
                    }}
                    className="h-7 w-7 inline-flex items-center justify-center rounded-lg border border-white/10 bg-white/[.05] hover:bg-white/[.1]"
                  >
                    {copiedId === "mcp-url" ? (
                      <Check size={12} className="text-emerald-300" />
                    ) : (
                      <Copy size={12} />
                    )}
                  </button>
                </div>
              </div>

              <div className="space-y-1">
                <div className="text-[10.5px] text-zinc-400">Bearer Token</div>
                <div className="flex items-center gap-1.5">
                  <code className="flex-1 rounded-lg bg-black/50 border border-white/[.08] px-2.5 py-1.5 text-[11px] text-zinc-200 truncate">
                    {showToken ? status.token : "••••••••••••••••••••••••••••••••"}
                  </code>
                  <button
                    type="button"
                    title={showToken ? "Hide token" : "Reveal token"}
                    onClick={() => setShowToken((v) => !v)}
                    className="h-7 w-7 inline-flex items-center justify-center rounded-lg border border-white/10 bg-white/[.05] hover:bg-white/[.1]"
                  >
                    {showToken ? <EyeOff size={12} /> : <Eye size={12} />}
                  </button>
                  <button
                    type="button"
                    title="Copy Bearer token"
                    onClick={async () => {
                      await navigator.clipboard.writeText(status.token);
                      flashCopied("mcp-token");
                    }}
                    className="h-7 w-7 inline-flex items-center justify-center rounded-lg border border-white/10 bg-white/[.05] hover:bg-white/[.1]"
                  >
                    {copiedId === "mcp-token" ? (
                      <Check size={12} className="text-emerald-300" />
                    ) : (
                      <Copy size={12} />
                    )}
                  </button>
                  <button
                    type="button"
                    title="Rotate Bearer token"
                    disabled={busy}
                    onClick={() =>
                      void runAction(
                        () => api.mcpServerRotateToken(),
                        "Rotated Bearer token. Update external MCP clients with the new config."
                      )
                    }
                    className="h-7 w-7 inline-flex items-center justify-center rounded-lg border border-white/10 bg-white/[.05] hover:bg-white/[.1] disabled:opacity-45"
                  >
                    <RotateCw size={12} />
                  </button>
                </div>
              </div>
            </div>

            <div className="rounded-xl border border-white/[.08] bg-zinc-950/60 p-3.5 space-y-2">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-semibold text-zinc-100">
                  Client Config (Antigravity / Claude / Cursor)
                </span>
                <button
                  type="button"
                  onClick={async () => {
                    await navigator.clipboard.writeText(status.clientConfigJson);
                    flashCopied("mcp-cfg");
                  }}
                  className="inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-[11px] font-semibold bg-amber-400/15 hover:bg-amber-400/25 text-amber-200 border border-amber-400/30"
                >
                  {copiedId === "mcp-cfg" ? (
                    <Check size={11} className="text-emerald-300" />
                  ) : (
                    <Copy size={11} />
                  )}
                  Copy JSON
                </button>
              </div>
              <pre className="rounded-lg bg-black/50 border border-white/[.08] p-2.5 text-[10.5px] font-mono text-zinc-300 overflow-x-auto max-h-36">
                {status.clientConfigJson}
              </pre>
            </div>
          </div>
        )}
      </div>

      {/* Granular Per-Tool MCP Rules */}
      {status && (
        <div className="rounded-xl border border-white/[.08] bg-zinc-900/65 p-5 space-y-3.5">
          <div className="flex flex-wrap items-center justify-between gap-2.5">
            <div>
              <h3 className="text-sm font-semibold text-zinc-100">
                MCP Tool Rules ({toolCounts.active}/{toolCounts.total} active)
              </h3>
              <p className="text-[11px] text-zinc-400 mt-0.5">
                Toggle individual tools on or off. Tools above your current permission mode stay locked until you raise the mode above.
              </p>
            </div>
            {(status.disabledTools?.length ?? 0) > 0 && (
              <button
                type="button"
                disabled={busy}
                onClick={() =>
                  void runAction(
                    () => api.mcpServerResetToolRules(),
                    "Re-enabled all individual MCP tool rules."
                  )
                }
                className="inline-flex h-7 items-center gap-1.5 rounded-lg border border-white/10 bg-white/[.04] hover:bg-white/[.09] px-2.5 text-[11px] text-zinc-200"
              >
                <RotateCcw size={11} /> Reset overrides ({status.disabledTools?.length})
              </button>
            )}
          </div>

          {/* Filter pills + search */}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
              {(
                [
                  ["all", `All (${toolCounts.total})`],
                  ["active", `Active (${toolCounts.active})`],
                  ["read", `Read (${toolCounts.read})`],
                  ["write", `Write (${toolCounts.write})`],
                  ["full", `Full Control (${toolCounts.full})`],
                ] as [TierFilter, string][]
              ).map(([id, label]) => (
                <button
                  key={id}
                  type="button"
                  onClick={() => setTierFilter(id)}
                  className={`px-2.5 py-1 rounded-lg border font-medium transition-colors ${
                    tierFilter === id
                      ? "border-amber-300/40 bg-amber-400/15 text-amber-100"
                      : "border-white/[.08] bg-white/[.03] text-zinc-400 hover:text-zinc-200"
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
            <label className="relative w-full sm:w-56">
              <Search
                size={12}
                className="absolute left-2.5 top-1/2 -translate-y-1/2 text-zinc-500"
              />
              <input
                type="search"
                value={toolSearch}
                onChange={(e) => setToolSearch(e.target.value)}
                placeholder="Filter tools…"
                className="w-full h-7 rounded-lg bg-zinc-950 border border-white/[.08] pl-7 pr-2.5 text-xs text-zinc-100 placeholder:text-zinc-500 focus:border-amber-400/50 focus:outline-none"
              />
            </label>
          </div>

          {groupedTools.length === 0 ? (
            <p className="text-xs text-zinc-500 py-4 text-center">
              No MCP tools match the current filter.
            </p>
          ) : (
            <div className="space-y-4">
              {groupedTools.map(([cat, list]) => (
                <div key={cat} className="space-y-1.5">
                  <div className="text-[10.5px] font-semibold uppercase tracking-wider text-zinc-500 px-1">
                    {cat} ({list.length})
                  </div>
                  <div className="divide-y divide-white/[.06] rounded-xl border border-white/[.08] bg-zinc-950/55">
                    {list.map((t) => {
                      const tier = t.tier || (t.mutates ? "write" : "read");
                      const pill = tierPill(tier);
                      const ruleOn = t.ruleEnabled !== false;
                      const isActive = t.active !== false;
                      const lockedByTier = ruleOn && !isActive;
                      return (
                        <div
                          key={t.name}
                          className={`flex items-start justify-between gap-3 px-3.5 py-2.5 transition-colors ${
                            isActive ? "hover:bg-white/[.02]" : "opacity-60"
                          }`}
                        >
                          <div className="min-w-0 flex-1 space-y-0.5">
                            <div className="flex flex-wrap items-center gap-2">
                              <code className="text-[11.5px] font-semibold text-zinc-100">
                                {t.name}
                              </code>
                              <span
                                className={`px-1.5 py-0.2 rounded border text-[9.5px] font-semibold ${pill.cls}`}
                              >
                                {pill.label}
                              </span>
                              {lockedByTier && (
                                <span className="inline-flex items-center gap-1 text-[10px] text-zinc-400">
                                  <Lock size={10} /> Requires {pill.label}
                                </span>
                              )}
                            </div>
                            <p className="text-[11px] text-zinc-400 leading-relaxed">
                              {t.description}
                            </p>
                          </div>

                          <label
                            className="inline-flex items-center gap-2 shrink-0 pt-0.5 cursor-pointer"
                            title={
                              ruleOn
                                ? `Disable ${t.name}`
                                : `Enable ${t.name}`
                            }
                          >
                            <input
                              type="checkbox"
                              checked={ruleOn}
                              disabled={busy}
                              onChange={(e) =>
                                void runAction(() =>
                                  api.mcpServerSetToolEnabled(t.name, e.target.checked)
                                )
                              }
                              className="sr-only peer"
                            />
                            <span className="w-8 h-4.5 rounded-full bg-zinc-700 peer-checked:bg-emerald-500/80 relative transition-colors after:content-[''] after:absolute after:top-0.5 after:left-0.5 after:w-3.5 after:h-3.5 after:rounded-full after:bg-white after:transition-transform peer-checked:after:translate-x-3.5" />
                          </label>
                        </div>
                      );
                    })}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </section>
  );
}
