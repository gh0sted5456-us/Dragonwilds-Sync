import { useCallback, useEffect, useMemo, useState } from "react";
import {
  AlertCircle,
  Bug,
  Check,
  CheckCheck,
  CheckCircle2,
  Copy,
  ExternalLink,
  EyeOff,
  Loader2,
  MessageSquare,
  RefreshCw,
  RotateCcw,
  Search,
  Send,
  Wrench,
} from "lucide-react";
import { api } from "../lib/tauri";
import { openLink } from "../lib/providerLinks";
import { useItemMenu } from "./ItemMenu";
import {
  acknowledgeBug,
  acknowledgeBugs,
  CANNED_BUG_REPLIES,
  groupBugsByMod,
  hasNewActivitySinceAck,
  isBugAcknowledged,
  unacknowledgeBug,
  useAcknowledgedBugs,
} from "../lib/bugTriage";
import type { AuthorNexusModBug, AuthorNexusModBugReply } from "../types";

interface AuthorBugsInboxProps {
  onOpenModBugs?: (modKey: string) => void;
}

const BUG_STATUS_OPTIONS = [
  { id: "new", label: "New" },
  { id: "known_issue", label: "Known Issue" },
  { id: "investigating", label: "Investigating" },
  { id: "needs_more_info", label: "Needs More Info" },
  { id: "fixed", label: "Fixed" },
  { id: "duplicate", label: "Duplicate" },
  { id: "not_a_bug", label: "Not a Bug" },
  { id: "wont_fix", label: "Won't Fix" },
] as const;

const BTN =
  "inline-flex h-8 items-center justify-center gap-1.5 rounded-xl border border-white/[.09] bg-white/[.04] hover:bg-white/[.09] px-3 text-xs font-medium text-zinc-200 disabled:opacity-40 whitespace-nowrap transition-colors";
const BTN_PRIMARY =
  "inline-flex h-8 items-center justify-center gap-1.5 rounded-xl bg-amber-300 hover:bg-amber-200 text-zinc-950 px-3.5 text-xs font-semibold disabled:opacity-40 whitespace-nowrap transition-colors";
const INPUT =
  "w-full rounded-xl bg-zinc-950/80 border border-white/[.1] px-3 py-2 text-xs text-zinc-100 placeholder:text-zinc-500 focus:outline-none focus:border-amber-300/45";

export function AuthorBugsInbox({ onOpenModBugs }: AuthorBugsInboxProps) {
  const ackMap = useAcknowledgedBugs();
  const itemMenu = useItemMenu();

  const [stateFilter, setStateFilter] = useState<"open" | "closed" | "all">("open");
  const [ackFilter, setAckFilter] = useState<"unacknowledged" | "all" | "acknowledged">(
    "unacknowledged"
  );
  const [viewMode, setViewMode] = useState<"grouped" | "flat">("grouped");
  const [modFilter, setModFilter] = useState<string>("all");
  const [search, setSearch] = useState("");

  const [bugs, setBugs] = useState<AuthorNexusModBug[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [savingBugId, setSavingBugId] = useState<string | null>(null);
  const [replyingBugId, setReplyingBugId] = useState<string | null>(null);
  const [replyText, setReplyText] = useState("");
  const [fixedVerInput, setFixedVerInput] = useState("");
  const [batchFixedVer, setBatchFixedVer] = useState("");
  const [batchClosingGroup, setBatchClosingGroup] = useState<string | null>(null);
  const [expandedReplies, setExpandedReplies] = useState<
    Record<string, AuthorNexusModBugReply[] | "loading" | string>
  >({});

  const loadBugs = useCallback(
    async (filter: "open" | "closed" | "all" = stateFilter) => {
      setLoading(true);
      setError(null);
      try {
        const list = await api.authorListAllNexusModBugs(filter === "all" ? null : filter);
        setBugs(list);
      } catch (e) {
        setError(String(e));
      } finally {
        setLoading(false);
      }
    },
    [stateFilter]
  );

  useEffect(() => {
    void loadBugs(stateFilter);
  }, [loadBugs, stateFilter]);

  const modOptions = useMemo(() => {
    const map = new Map<string, string>();
    for (const b of bugs) {
      const k = b.modV3Id ? `nexus:${b.modV3Id}` : b.modName || "other";
      const label = b.modName || (b.modId ? `Nexus #${b.modId}` : "Nexus Mod");
      if (!map.has(k)) map.set(k, label);
    }
    return Array.from(map.entries()).sort((a, b) => a[1].localeCompare(b[1]));
  }, [bugs]);

  const counts = useMemo(() => {
    let unack = 0;
    let acked = 0;
    let resurfaced = 0;
    for (const b of bugs) {
      if (isBugAcknowledged(b, ackMap)) {
        acked += 1;
      } else {
        unack += 1;
        if (hasNewActivitySinceAck(b, ackMap)) resurfaced += 1;
      }
    }
    return { total: bugs.length, unack, acked, resurfaced };
  }, [bugs, ackMap]);

  const filteredBugs = useMemo(() => {
    const q = search.trim().toLowerCase();
    return bugs.filter((b) => {
      const acked = isBugAcknowledged(b, ackMap);
      if (stateFilter === "open") {
        if (ackFilter === "unacknowledged" && acked) return false;
        if (ackFilter === "acknowledged" && !acked) return false;
      }
      if (modFilter !== "all") {
        const key = b.modV3Id ? `nexus:${b.modV3Id}` : b.modName || "other";
        if (key !== modFilter) return false;
      }
      if (q) {
        const hay = `${b.title} ${b.description} ${b.modName || ""} ${b.reporter} ${b.status}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [bugs, ackMap, stateFilter, ackFilter, modFilter, search]);

  const grouped = useMemo(
    () => groupBugsByMod(filteredBugs, ackMap),
    [filteredBugs, ackMap]
  );

  const handleStatusChange = async (bug: AuthorNexusModBug, nextStatus: string, fixedVer?: string) => {
    setSavingBugId(bug.id);
    setError(null);
    setNotice(null);
    try {
      const res = await api.authorUpdateNexusModBug(
        bug.id,
        nextStatus,
        nextStatus === "fixed" && fixedVer?.trim() ? fixedVer.trim() : null
      );
      setNotice(res.message);
      await loadBugs(stateFilter);
      window.dispatchEvent(new Event("sync-poll-boards"));
    } catch (e) {
      setError(String(e));
    } finally {
      setSavingBugId(null);
    }
  };

  const handlePostReply = async (bug: AuthorNexusModBug) => {
    if (!replyText.trim()) return;
    setSavingBugId(bug.id);
    setError(null);
    setNotice(null);
    try {
      const res = await api.authorReplyNexusModBug(bug.id, replyText.trim());
      setNotice(res.message);
      setReplyText("");
      setReplyingBugId(null);
      // Refresh replies & bug list; acknowledging after replying prevents self-reply noise
      const freshReplies = await api.authorGetNexusModBugReplies(bug.id).catch(() => null);
      if (freshReplies) {
        setExpandedReplies((prev) => ({ ...prev, [bug.id]: freshReplies }));
      }
      await loadBugs(stateFilter);
      window.dispatchEvent(new Event("sync-poll-boards"));
    } catch (e) {
      setError(String(e));
    } finally {
      setSavingBugId(null);
    }
  };

  const toggleReplies = async (bugId: string) => {
    if (expandedReplies[bugId] !== undefined) {
      setExpandedReplies((prev) => {
        const next = { ...prev };
        delete next[bugId];
        return next;
      });
      return;
    }
    setExpandedReplies((prev) => ({ ...prev, [bugId]: "loading" }));
    try {
      const list = await api.authorGetNexusModBugReplies(bugId);
      setExpandedReplies((prev) => ({ ...prev, [bugId]: list }));
    } catch (e) {
      setExpandedReplies((prev) => ({ ...prev, [bugId]: `Error: ${String(e)}` }));
    }
  };

  const handleBatchMarkFixed = async (groupKey: string, groupBugs: AuthorNexusModBug[]) => {
    const ver = batchFixedVer.trim();
    if (!ver || groupBugs.length === 0) return;
    setBatchClosingGroup(groupKey);
    setError(null);
    try {
      let ok = 0;
      for (const b of groupBugs) {
        await api.authorUpdateNexusModBug(b.id, "fixed", ver);
        ok += 1;
      }
      setNotice(`Marked ${ok} bug${ok === 1 ? "" : "s"} Fixed in v${ver}.`);
      setBatchFixedVer("");
      await loadBugs(stateFilter);
      window.dispatchEvent(new Event("sync-poll-boards"));
    } catch (e) {
      setError(String(e));
    } finally {
      setBatchClosingGroup(null);
    }
  };

  const renderBugCard = (bug: AuthorNexusModBug, showModLabel: boolean) => {
    const acked = isBugAcknowledged(bug, ackMap);
    const resurfaced = hasNewActivitySinceAck(bug, ackMap);
    const repliesState = expandedReplies[bug.id];
    const modKey = bug.modV3Id ? `nexus:${bug.modV3Id}` : "";

    const menuProps = itemMenu(bug.title, [
      acked
        ? {
            label: "Unacknowledge (restore to inbox)",
            icon: RotateCcw,
            run: () => unacknowledgeBug(bug.id),
          }
        : {
            label: "Acknowledge (hide until new reply)",
            icon: EyeOff,
            run: () => acknowledgeBug(bug),
          },
      {
        label: "Reply to bug",
        icon: MessageSquare,
        run: () => {
          setReplyingBugId(bug.id);
          setReplyText("");
        },
      },
      {
        label: "Mark Known Issue",
        icon: Check,
        dividerBefore: true,
        run: () => handleStatusChange(bug, "known_issue"),
      },
      {
        label: "Mark Needs More Info",
        icon: MessageSquare,
        run: () => handleStatusChange(bug, "needs_more_info"),
      },
      {
        label: "Mark Fixed",
        icon: CheckCircle2,
        run: () => handleStatusChange(bug, "fixed", fixedVerInput),
      },
      {
        label: "Mark Not a Bug",
        icon: EyeOff,
        run: () => handleStatusChange(bug, "not_a_bug"),
      },
      modKey && onOpenModBugs
        ? {
            label: "Open in Mod Editor",
            icon: Wrench,
            dividerBefore: true,
            run: () => onOpenModBugs(modKey),
          }
        : false,
      bug.url
        ? {
            label: "Open on Nexus Mods",
            icon: ExternalLink,
            run: () => openLink(bug.url!),
          }
        : false,
      {
        label: "Copy title & link",
        icon: Copy,
        run: () => navigator.clipboard.writeText(`${bug.title}${bug.url ? ` — ${bug.url}` : ""}`),
      },
    ]);

    return (
      <div
        key={bug.id}
        {...menuProps}
        className={`rounded-xl border p-3.5 space-y-2.5 transition-colors ${
          resurfaced
            ? "border-amber-300/40 bg-amber-300/[.06]"
            : acked
              ? "border-white/[.06] bg-zinc-950/35 opacity-75"
              : "border-white/[.09] bg-zinc-950/65 hover:border-white/[.16]"
        }`}
      >
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="space-y-1 min-w-0 flex-1">
            <div className="flex items-center gap-1.5 flex-wrap">
              <span className="text-xs font-semibold text-zinc-100">{bug.title}</span>
              {resurfaced && (
                <span className="px-1.5 py-0.2 rounded-full text-[9.5px] font-bold bg-amber-300 text-zinc-950">
                  New reply
                </span>
              )}
              {acked && (
                <span className="px-1.5 py-0.2 rounded-full text-[9.5px] font-medium bg-white/[.08] text-zinc-400">
                  Acknowledged
                </span>
              )}
              <span className="px-1.5 py-0.2 rounded text-[10px] font-semibold bg-rose-500/15 text-rose-200 border border-rose-400/25 capitalize">
                {bug.status.replace(/_/g, " ")}
              </span>
              {bug.priority && (
                <span className="px-1.5 py-0.2 rounded text-[10px] bg-white/[.07] text-zinc-300 capitalize">
                  {bug.priority}
                </span>
              )}
              {bug.downloadedVersion && (
                <span className="px-1.5 py-0.2 rounded text-[10px] bg-sky-500/15 text-sky-200 font-mono">
                  v{bug.downloadedVersion}
                </span>
              )}
              {bug.fixedVersion && (
                <span className="px-1.5 py-0.2 rounded text-[10px] bg-emerald-500/15 text-emerald-300 font-mono">
                  Fixed in {bug.fixedVersion}
                </span>
              )}
            </div>
            <div className="text-[11px] text-zinc-400 flex flex-wrap items-center gap-x-2 gap-y-0.5">
              {showModLabel && (
                <span className="text-amber-200/90 font-medium">
                  {bug.modName || (bug.modId ? `Nexus #${bug.modId}` : "Mod")}
                </span>
              )}
              <span>
                By <strong className="text-zinc-200">{bug.reporter}</strong>
              </span>
              <span>· {bug.createdAt.slice(0, 10)}</span>
              <span>
                · {bug.replyCount} repl{bug.replyCount === 1 ? "y" : "ies"}
              </span>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-1.5 shrink-0">
            <select
              aria-label="Bug status"
              className="h-8 rounded-lg bg-zinc-950 border border-white/[.12] px-2 text-[11px] text-zinc-100 cursor-pointer"
              value={bug.status}
              disabled={savingBugId === bug.id}
              onChange={(e) => void handleStatusChange(bug, e.target.value)}
            >
              {BUG_STATUS_OPTIONS.map((opt) => (
                <option key={opt.id} value={opt.id} className="bg-zinc-950">
                  {opt.label}
                </option>
              ))}
            </select>

            {acked ? (
              <button
                type="button"
                className={BTN}
                title="Bring back to unacknowledged inbox"
                onClick={() => unacknowledgeBug(bug.id)}
              >
                <RotateCcw size={11.5} /> Unack
              </button>
            ) : (
              <button
                type="button"
                className={BTN}
                title="Acknowledge — hides from Notifications & inbox until a new reply arrives"
                onClick={() => acknowledgeBug(bug)}
              >
                <Check size={11.5} /> Ack
              </button>
            )}

            {bug.replyCount > 0 && (
              <button
                type="button"
                className={BTN}
                onClick={() => void toggleReplies(bug.id)}
              >
                {repliesState !== undefined ? "Hide Replies" : `Replies (${bug.replyCount})`}
              </button>
            )}

            <button
              type="button"
              className={BTN}
              onClick={() => {
                setReplyingBugId((cur) => (cur === bug.id ? null : bug.id));
                setReplyText("");
              }}
            >
              <MessageSquare size={11.5} /> Reply
            </button>

            {bug.url && (
              <button
                type="button"
                className={BTN}
                title="Open on Nexus Mods"
                onClick={() => openLink(bug.url!)}
              >
                <ExternalLink size={11.5} />
              </button>
            )}
          </div>
        </div>

        {bug.description && (
          <p className="text-xs text-zinc-300 whitespace-pre-wrap leading-relaxed bg-zinc-900/70 rounded-lg p-2.5 border border-white/[.06]">
            {bug.description}
          </p>
        )}

        {repliesState !== undefined && (
          <div className="rounded-lg border border-white/[.08] bg-zinc-900/60 p-2.5 space-y-2">
            {repliesState === "loading" ? (
              <div className="text-[11px] text-zinc-400 flex items-center gap-1.5">
                <Loader2 size={11} className="animate-spin" /> Loading replies…
              </div>
            ) : typeof repliesState === "string" ? (
              <p className="text-[11px] text-rose-300">{repliesState}</p>
            ) : repliesState.length === 0 ? (
              <p className="text-[11px] text-zinc-500">No replies returned.</p>
            ) : (
              repliesState.map((rep) => (
                <div
                  key={rep.id}
                  className="rounded-lg border border-white/[.06] bg-zinc-950/60 p-2 space-y-1 text-[11.5px]"
                >
                  <div className="flex items-center justify-between gap-2 text-[10.5px] text-zinc-400">
                    <strong className="text-amber-200">{rep.author}</strong>
                    <span>{rep.createdAt.slice(0, 10)}</span>
                  </div>
                  <p className="text-zinc-200 whitespace-pre-wrap leading-relaxed">
                    {rep.content}
                  </p>
                </div>
              ))
            )}
          </div>
        )}

        {replyingBugId === bug.id && (
          <div className="rounded-xl border border-amber-300/30 bg-zinc-900/90 p-3 space-y-2">
            <div className="flex flex-wrap items-center gap-1">
              <span className="text-[10.5px] text-zinc-400 mr-1">Quick replies:</span>
              {CANNED_BUG_REPLIES.map((preset) => (
                <button
                  key={preset.label}
                  type="button"
                  onClick={() => setReplyText(preset.body)}
                  className="px-2 py-0.5 rounded-md text-[10.5px] bg-white/[.05] hover:bg-amber-300/15 text-zinc-300 hover:text-amber-100 border border-white/[.08] transition-colors"
                >
                  {preset.label}
                </button>
              ))}
            </div>
            <textarea
              rows={3}
              className={INPUT}
              placeholder="Write your author reply (Nexus BBCode supported)…"
              value={replyText}
              onChange={(e) => setReplyText(e.target.value)}
            />
            <div className="flex flex-wrap items-center justify-between gap-2">
              <input
                className="h-8 rounded-lg bg-zinc-950 border border-white/10 px-2.5 text-[11px] text-zinc-200 w-44"
                placeholder="Fixed version (optional)"
                value={fixedVerInput}
                onChange={(e) => setFixedVerInput(e.target.value)}
              />
              <div className="flex items-center gap-1.5">
                <button type="button" className={BTN} onClick={() => setReplyingBugId(null)}>
                  Cancel
                </button>
                <button
                  type="button"
                  className={BTN_PRIMARY}
                  disabled={savingBugId === bug.id || !replyText.trim()}
                  onClick={() => void handlePostReply(bug)}
                >
                  {savingBugId === bug.id ? (
                    <Loader2 size={11.5} className="animate-spin" />
                  ) : (
                    <Send size={11.5} />
                  )}
                  Post Reply
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    );
  };

  return (
    <div className="space-y-4 pb-8">
      {/* Header & Consolidated Filter Bar */}
      <section className="rounded-2xl border border-white/[.08] bg-zinc-900/55 p-4 sm:p-5 space-y-3.5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-sm font-semibold text-zinc-100 flex items-center gap-2">
              <Bug size={15} className="text-rose-300" />
              Consolidated Bug Triage
              <span className="px-2 py-0.5 rounded-full text-[10.5px] font-semibold bg-rose-500/15 text-rose-200 border border-rose-400/25">
                {counts.unack} active
              </span>
              {counts.acked > 0 && (
                <span className="px-2 py-0.5 rounded-full text-[10.5px] font-medium bg-white/[.06] text-zinc-400 border border-white/[.08]">
                  {counts.acked} acknowledged
                </span>
              )}
              {counts.resurfaced > 0 && (
                <span className="px-2 py-0.5 rounded-full text-[10.5px] font-bold bg-amber-300 text-zinc-950">
                  {counts.resurfaced} new repl{counts.resurfaced === 1 ? "y" : "ies"}
                </span>
              )}
            </h2>
            <p className="text-xs text-zinc-400 mt-0.5">
              Triage bug reports across every mod in one place. Right-click or click Ack to quiet known bugs until someone responds.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            {filteredBugs.some((b) => !isBugAcknowledged(b, ackMap)) && (
              <button
                type="button"
                className={BTN}
                onClick={() => {
                  acknowledgeBugs(filteredBugs);
                  setNotice(
                    `Acknowledged ${filteredBugs.length} bug${filteredBugs.length === 1 ? "" : "s"} — they'll resurface automatically if anyone replies.`
                  );
                }}
              >
                <CheckCheck size={12.5} /> Ack All Visible
              </button>
            )}
            <button
              type="button"
              className={BTN}
              disabled={loading}
              onClick={() => void loadBugs(stateFilter)}
            >
              <RefreshCw size={12.5} className={loading ? "animate-spin" : ""} /> Refresh
            </button>
          </div>
        </div>

        {/* Filter Controls */}
        <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-white/[.06]">
          <div className="relative flex-1 min-w-[200px] max-w-xs">
            <Search
              size={12.5}
              className="absolute left-2.5 top-1/2 -translate-y-1/2 text-zinc-500"
            />
            <input
              className="w-full h-8 rounded-xl bg-zinc-950/75 border border-white/[.09] pl-8 pr-3 text-xs text-zinc-100 placeholder:text-zinc-500 focus:outline-none focus:border-amber-300/40"
              placeholder="Search bug title, mod, reporter…"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </div>

          <div className="inline-flex rounded-xl border border-white/[.08] bg-zinc-950/70 p-0.5 text-[11px]">
            {(["open", "closed", "all"] as const).map((st) => (
              <button
                key={st}
                type="button"
                onClick={() => setStateFilter(st)}
                className={`px-2.5 py-1 rounded-lg font-medium capitalize transition-colors ${
                  stateFilter === st
                    ? "bg-amber-300/20 text-amber-100"
                    : "text-zinc-400 hover:text-zinc-200"
                }`}
              >
                {st}
              </button>
            ))}
          </div>

          {stateFilter === "open" && (
            <div className="inline-flex rounded-xl border border-white/[.08] bg-zinc-950/70 p-0.5 text-[11px]">
              {(
                [
                  { id: "unacknowledged", label: `Needs Review (${counts.unack})` },
                  { id: "all", label: `All (${counts.total})` },
                  { id: "acknowledged", label: `Acknowledged (${counts.acked})` },
                ] as const
              ).map((f) => (
                <button
                  key={f.id}
                  type="button"
                  onClick={() => setAckFilter(f.id)}
                  className={`px-2.5 py-1 rounded-lg font-medium transition-colors ${
                    ackFilter === f.id
                      ? "bg-rose-500/20 text-rose-100"
                      : "text-zinc-400 hover:text-zinc-200"
                  }`}
                >
                  {f.label}
                </button>
              ))}
            </div>
          )}

          {modOptions.length > 1 && (
            <select
              aria-label="Filter by mod"
              value={modFilter}
              onChange={(e) => setModFilter(e.target.value)}
              className="h-8 max-w-[220px] rounded-xl border border-white/[.09] bg-zinc-950/80 px-2.5 text-xs text-zinc-200 cursor-pointer"
            >
              <option value="all" className="bg-zinc-950">
                All Mods ({modOptions.length})
              </option>
              {modOptions.map(([key, label]) => (
                <option key={key} value={key} className="bg-zinc-950">
                  {label}
                </option>
              ))}
            </select>
          )}

          <div className="inline-flex rounded-xl border border-white/[.08] bg-zinc-950/70 p-0.5 text-[11px] ml-auto">
            {(
              [
                { id: "grouped", label: "By Mod" },
                { id: "flat", label: "Timeline" },
              ] as const
            ).map((v) => (
              <button
                key={v.id}
                type="button"
                onClick={() => setViewMode(v.id)}
                className={`px-2.5 py-1 rounded-lg font-medium transition-colors ${
                  viewMode === v.id
                    ? "bg-white/[.12] text-zinc-100"
                    : "text-zinc-400 hover:text-zinc-200"
                }`}
              >
                {v.label}
              </button>
            ))}
          </div>
        </div>

        {error && (
          <div className="rounded-xl border border-rose-400/35 bg-rose-500/10 px-3.5 py-2.5 text-xs text-rose-200 flex items-center gap-2">
            <AlertCircle size={13} className="shrink-0" />
            <span>{error}</span>
          </div>
        )}
        {notice && (
          <div className="rounded-xl border border-emerald-400/30 bg-emerald-500/10 px-3.5 py-2 text-xs text-emerald-200 flex items-center gap-2">
            <CheckCircle2 size={13} className="shrink-0" />
            <span>{notice}</span>
          </div>
        )}
      </section>

      {/* Bug List */}
      {loading ? (
        <div className="rounded-2xl border border-white/[.07] bg-zinc-900/45 py-12 text-center text-xs text-zinc-400 flex items-center justify-center gap-2">
          <Loader2 size={14} className="animate-spin text-amber-300" />
          Loading bug reports across your mods…
        </div>
      ) : filteredBugs.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-white/[.1] bg-zinc-900/35 py-12 text-center space-y-2">
          <CheckCircle2 size={26} className="mx-auto text-emerald-400/80" />
          <div className="text-sm font-semibold text-zinc-100">
            {stateFilter === "open" && ackFilter === "unacknowledged" && counts.acked > 0
              ? "All caught up!"
              : "No matching bug reports"}
          </div>
          <p className="text-xs text-zinc-400 max-w-md mx-auto">
            {stateFilter === "open" && ackFilter === "unacknowledged" && counts.acked > 0
              ? `${counts.acked} acknowledged bug${counts.acked === 1 ? "" : "s"} quietly tracked — any new reply will automatically resurface here.`
              : "No bug reports match the current filter."}
          </p>
          {stateFilter === "open" && ackFilter === "unacknowledged" && counts.acked > 0 && (
            <button
              type="button"
              className={BTN}
              onClick={() => setAckFilter("acknowledged")}
            >
              View {counts.acked} Acknowledged
            </button>
          )}
        </div>
      ) : viewMode === "grouped" ? (
        <div className="space-y-4">
          {grouped.map((g) => (
            <section
              key={g.groupKey}
              className="rounded-2xl border border-white/[.08] bg-zinc-900/55 p-4 space-y-3"
            >
              <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-white/[.07]">
                <div className="flex items-center gap-2 flex-wrap">
                  <h3 className="text-xs font-semibold text-zinc-100">{g.modName}</h3>
                  {g.modId && (
                    <span className="px-1.5 py-0.5 rounded text-[10px] font-semibold bg-amber-400/15 text-amber-200 border border-amber-400/25">
                      NX #{g.modId}
                    </span>
                  )}
                  <span className="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-white/[.07] text-zinc-300">
                    {g.bugs.length} report{g.bugs.length === 1 ? "" : "s"}
                  </span>
                </div>

                <div className="flex flex-wrap items-center gap-1.5">
                  {stateFilter === "open" && g.bugs.length > 0 && (
                    <div className="inline-flex items-center gap-1">
                      <input
                        className="h-7 w-28 rounded-lg bg-zinc-950/80 border border-white/10 px-2 text-[11px] text-zinc-200 placeholder:text-zinc-500"
                        placeholder="Fixed vX.Y…"
                        value={batchFixedVer}
                        onChange={(e) => setBatchFixedVer(e.target.value)}
                      />
                      <button
                        type="button"
                        className="inline-flex h-7 items-center gap-1 rounded-lg border border-emerald-400/25 bg-emerald-500/10 hover:bg-emerald-500/20 px-2 text-[11px] font-medium text-emerald-200 disabled:opacity-40"
                        disabled={!batchFixedVer.trim() || batchClosingGroup === g.groupKey}
                        onClick={() => void handleBatchMarkFixed(g.groupKey, g.bugs)}
                      >
                        <CheckCircle2 size={11} /> Close All Fixed
                      </button>
                    </div>
                  )}
                  {g.unacknowledgedBugs.length > 0 && (
                    <button
                      type="button"
                      className={BTN}
                      onClick={() => acknowledgeBugs(g.unacknowledgedBugs)}
                    >
                      <CheckCheck size={11.5} /> Ack Mod ({g.unacknowledgedBugs.length})
                    </button>
                  )}
                  {g.modV3Id && onOpenModBugs && (
                    <button
                      type="button"
                      className={BTN}
                      onClick={() => onOpenModBugs(`nexus:${g.modV3Id}`)}
                    >
                      <Wrench size={11.5} /> Open Mod
                    </button>
                  )}
                </div>
              </div>

              <div className="space-y-2.5">
                {g.bugs.map((bug) => renderBugCard(bug, false))}
              </div>
            </section>
          ))}
        </div>
      ) : (
        <div className="space-y-2.5">
          {filteredBugs.map((bug) => renderBugCard(bug, true))}
        </div>
      )}
    </div>
  );
}
