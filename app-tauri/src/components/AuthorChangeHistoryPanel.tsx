import { useMemo, useState } from "react";
import {
  BookmarkPlus,
  ChevronDown,
  ChevronRight,
  Clock,
  GitCommitHorizontal,
  History,
  RotateCcw,
  Sparkles,
  Trash2,
  X,
} from "lucide-react";
import {
  computeLineDiff,
  type AuthorChangeEntry,
  type AuthorSnapshotData,
} from "../lib/authorExtras";

interface AuthorChangeHistoryPanelProps {
  modName: string;
  current: AuthorSnapshotData;
  liveBaseline: AuthorSnapshotData | null;
  entries: AuthorChangeEntry[];
  hasUncommitted: boolean;
  onSaveCheckpoint: (label?: string) => void;
  onRevertToEntry: (entry: AuthorChangeEntry) => void;
  onRevertToLive: () => void;
  onClearLog: () => void;
  onClose?: () => void;
}

function fmtRelativeTime(ts: number): string {
  const sec = Math.max(0, Math.round((Date.now() - ts) / 1000));
  if (sec < 10) return "just now";
  if (sec < 60) return `${sec}s ago`;
  const min = Math.round(sec / 60);
  if (min < 60) return `${min}m ago`;
  const hr = Math.round(min / 60);
  if (hr < 24) return `${hr}h ago`;
  return new Date(ts).toLocaleDateString();
}

function sourceBadge(source: AuthorChangeEntry["source"]) {
  switch (source) {
    case "live":
      return "bg-emerald-500/15 text-emerald-300 border-emerald-400/30";
    case "ai":
      return "bg-sky-500/15 text-sky-300 border-sky-400/30";
    case "revert":
      return "bg-rose-500/15 text-rose-300 border-rose-400/30";
    case "checkpoint":
      return "bg-amber-400/15 text-amber-200 border-amber-400/35";
    case "action":
      return "bg-orange-500/15 text-orange-200 border-orange-400/30";
    default:
      return "bg-white/[.06] text-zinc-300 border-white/10";
  }
}

export function AuthorChangeHistoryPanel({
  modName,
  current,
  liveBaseline,
  entries,
  hasUncommitted,
  onSaveCheckpoint,
  onRevertToEntry,
  onRevertToLive,
  onClearLog,
  onClose,
}: AuthorChangeHistoryPanelProps) {
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [diffTab, setDiffTab] = useState<"nexus" | "cf">("nexus");
  const [checkpointNote, setCheckpointNote] = useState("");

  const liveDiff = useMemo(() => {
    if (!liveBaseline) return null;
    const nx = computeLineDiff(liveBaseline.nexusBbcode, current.nexusBbcode);
    const cf = computeLineDiff(liveBaseline.cfHtml, current.cfHtml);
    const summaryChanged =
      liveBaseline.nexusSummary.trim() !== current.nexusSummary.trim();
    const metaChanged =
      JSON.stringify(liveBaseline.extras) !== JSON.stringify(current.extras);
    return { nx, cf, summaryChanged, metaChanged };
  }, [liveBaseline, current]);

  return (
    <aside className="rounded-xl border border-white/15 bg-zinc-950/95 backdrop-blur-xl flex flex-col overflow-hidden h-full shadow-2xl">
      {/* Header */}
      <div className="px-3.5 py-2.5 border-b border-white/10 bg-black/25 flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <History size={14} className="text-amber-300 shrink-0" />
          <div className="min-w-0">
            <div className="text-xs font-semibold text-zinc-100 truncate">
              Change Log
            </div>
            <div className="text-[10px] text-zinc-500 truncate">{modName}</div>
          </div>
        </div>
        {onClose && (
          <button
            type="button"
            onClick={onClose}
            title="Hide Change Log"
            className="p-1 rounded hover:bg-white/10 text-zinc-400 hover:text-zinc-100"
          >
            <X size={13} />
          </button>
        )}
      </div>

      {/* Uncommitted Summary Card */}
      <div className="p-3 border-b border-white/[.08] space-y-2.5 bg-black/15">
        <div className="flex items-center justify-between gap-2">
          <span className="inline-flex items-center gap-1.5 text-[11px] font-medium">
            <span
              className={`w-2 h-2 rounded-full ${
                hasUncommitted ? "bg-amber-400" : "bg-emerald-400"
              }`}
            />
            <span className={hasUncommitted ? "text-amber-200" : "text-emerald-300"}>
              {hasUncommitted ? "Uncommitted local edits" : "Matches saved version"}
            </span>
          </span>
          {hasUncommitted && (
            <button
              type="button"
              onClick={onRevertToLive}
              className="inline-flex items-center gap-1 rounded px-2 py-0.5 text-[10.5px] border border-rose-400/25 bg-rose-500/10 hover:bg-rose-500/20 text-rose-200"
              title="Discard local draft and reload live platform content"
            >
              <RotateCcw size={10} /> Revert Live
            </button>
          )}
        </div>

        {liveDiff && (liveDiff.summaryChanged || liveDiff.nx.added > 0 || liveDiff.nx.removed > 0 || liveDiff.cf.added > 0 || liveDiff.cf.removed > 0 || liveDiff.metaChanged) && (
          <div className="rounded-lg border border-white/[.07] bg-black/30 px-2.5 py-2 space-y-1 text-[10.5px]">
            {liveDiff.summaryChanged && (
              <div className="text-amber-200">• Nexus Summary modified</div>
            )}
            {(liveDiff.nx.added > 0 || liveDiff.nx.removed > 0) && (
              <div className="flex items-center justify-between text-zinc-300">
                <span>• Nexus BBCode</span>
                <span className="font-mono">
                  <span className="text-emerald-300">+{liveDiff.nx.added}</span>{" "}
                  <span className="text-rose-300">-{liveDiff.nx.removed}</span>
                </span>
              </div>
            )}
            {(liveDiff.cf.added > 0 || liveDiff.cf.removed > 0) && (
              <div className="flex items-center justify-between text-zinc-300">
                <span>• CurseForge HTML</span>
                <span className="font-mono">
                  <span className="text-emerald-300">+{liveDiff.cf.added}</span>{" "}
                  <span className="text-rose-300">-{liveDiff.cf.removed}</span>
                </span>
              </div>
            )}
            {liveDiff.metaChanged && (
              <div className="text-sky-300">• Category / Tags / AI / Videos updated</div>
            )}
          </div>
        )}

        {/* Quick Manual Checkpoint */}
        <form
          className="flex items-center gap-1.5"
          onSubmit={(e) => {
            e.preventDefault();
            onSaveCheckpoint(checkpointNote.trim() || undefined);
            setCheckpointNote("");
          }}
        >
          <input
            className="flex-1 min-w-0 rounded-lg bg-black/40 border border-white/10 px-2.5 py-1 text-[11px] text-zinc-100 placeholder:text-zinc-500 focus:outline-none focus:border-amber-400/50"
            placeholder="Checkpoint note (optional)…"
            value={checkpointNote}
            onChange={(e) => setCheckpointNote(e.target.value)}
          />
          <button
            type="submit"
            title="Save a named snapshot you can revert to anytime"
            className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[11px] font-medium bg-amber-400/15 hover:bg-amber-400/25 text-amber-200 border border-amber-400/30 shrink-0"
          >
            <BookmarkPlus size={11} /> Save
          </button>
        </form>
      </div>

      {/* Revision Timeline */}
      <div className="flex-1 min-h-0 overflow-y-auto p-2.5 space-y-1.5">
        {entries.length === 0 ? (
          <div className="text-center py-6 px-3 space-y-1">
            <GitCommitHorizontal size={18} className="mx-auto text-zinc-600" />
            <p className="text-[11px] text-zinc-500">
              Edits auto-save as timestamped snapshots here so you can compare diffs and revert anytime.
            </p>
          </div>
        ) : (
          entries.map((entry, idx) => {
            const isExpanded = expandedId === entry.id;
            const prevEntry = entries[idx + 1];
            const compareAgainst = prevEntry?.snapshot ?? liveBaseline;
            const diffObj = isExpanded
              ? computeLineDiff(
                  diffTab === "nexus"
                    ? compareAgainst?.nexusBbcode ?? ""
                    : compareAgainst?.cfHtml ?? "",
                  diffTab === "nexus"
                    ? entry.snapshot.nexusBbcode
                    : entry.snapshot.cfHtml
                )
              : null;

            return (
              <div
                key={entry.id}
                className="rounded-lg border border-white/[.08] bg-black/25 overflow-hidden"
              >
                <div className="px-2.5 py-2 flex items-start gap-2">
                  <button
                    type="button"
                    onClick={() => setExpandedId(isExpanded ? null : entry.id)}
                    className="mt-0.5 text-zinc-500 hover:text-zinc-200 shrink-0"
                    title="Inspect diff"
                  >
                    {isExpanded ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
                  </button>
                  <div className="flex-1 min-w-0 space-y-1">
                    <div className="flex items-center justify-between gap-1.5">
                      <span className="text-[11px] font-medium text-zinc-100 truncate">
                        {entry.label}
                      </span>
                      <span
                        className={`px-1.5 py-0.2 rounded text-[9.5px] font-medium border shrink-0 ${sourceBadge(entry.source)}`}
                      >
                        {entry.source === "ai" ? (
                          <span className="inline-flex items-center gap-0.5">
                            <Sparkles size={8} /> AI
                          </span>
                        ) : (
                          entry.source
                        )}
                      </span>
                    </div>
                    <div className="flex items-center justify-between gap-2 text-[10px] text-zinc-500">
                      <span className="inline-flex items-center gap-1">
                        <Clock size={9} /> {fmtRelativeTime(entry.timestamp)}
                      </span>
                      <span className="font-mono">
                        {entry.nexusDelta !== 0 && (
                          <span
                            className={
                              entry.nexusDelta > 0 ? "text-emerald-400" : "text-rose-400"
                            }
                          >
                            NX {entry.nexusDelta > 0 ? `+${entry.nexusDelta}` : entry.nexusDelta}
                          </span>
                        )}
                        {entry.nexusDelta !== 0 && entry.cfDelta !== 0 ? " · " : ""}
                        {entry.cfDelta !== 0 && (
                          <span
                            className={
                              entry.cfDelta > 0 ? "text-emerald-400" : "text-rose-400"
                            }
                          >
                            CF {entry.cfDelta > 0 ? `+${entry.cfDelta}` : entry.cfDelta}
                          </span>
                        )}
                      </span>
                    </div>
                    <div className="flex items-center gap-1.5 pt-0.5">
                      <button
                        type="button"
                        onClick={() => onRevertToEntry(entry)}
                        className="inline-flex items-center gap-1 rounded px-2 py-0.5 text-[10px] font-medium bg-white/[.05] hover:bg-amber-400/20 text-zinc-300 hover:text-amber-200 border border-white/10 transition-colors"
                      >
                        <RotateCcw size={9} /> Revert to this
                      </button>
                      <button
                        type="button"
                        onClick={() => setExpandedId(isExpanded ? null : entry.id)}
                        className="text-[10px] text-zinc-500 hover:text-zinc-200"
                      >
                        {isExpanded ? "Hide diff" : "View diff"}
                      </button>
                    </div>
                  </div>
                </div>

                {isExpanded && diffObj && (
                  <div className="border-t border-white/[.07] bg-zinc-950/90 p-2 space-y-1.5">
                    <div className="flex items-center justify-between text-[10px]">
                      <div className="inline-flex rounded border border-white/10 bg-black/40 p-0.5">
                        <button
                          type="button"
                          onClick={() => setDiffTab("nexus")}
                          className={`px-1.5 py-0.5 rounded ${
                            diffTab === "nexus"
                              ? "bg-amber-400/20 text-amber-200"
                              : "text-zinc-400"
                          }`}
                        >
                          Nexus
                        </button>
                        <button
                          type="button"
                          onClick={() => setDiffTab("cf")}
                          className={`px-1.5 py-0.5 rounded ${
                            diffTab === "cf"
                              ? "bg-orange-400/20 text-orange-200"
                              : "text-zinc-400"
                          }`}
                        >
                          CurseForge
                        </button>
                      </div>
                      <span className="font-mono text-zinc-400">
                        <span className="text-emerald-300">+{diffObj.added}</span>{" "}
                        <span className="text-rose-300">-{diffObj.removed}</span>
                      </span>
                    </div>
                    {diffObj.lines.length === 0 ? (
                      <p className="text-[10px] text-zinc-500 italic px-1 py-1">
                        No text diff in {diffTab === "nexus" ? "Nexus BBCode" : "CurseForge HTML"} for this snapshot.
                      </p>
                    ) : (
                      <div className="max-h-40 overflow-y-auto rounded bg-black/60 p-1.5 font-mono text-[10px] leading-relaxed space-y-0.5">
                        {diffObj.lines.map((l, li) => (
                          <div
                            key={li}
                            className={`px-1 rounded whitespace-pre-wrap break-all ${
                              l.kind === "add"
                                ? "bg-emerald-500/15 text-emerald-200"
                                : l.kind === "del"
                                  ? "bg-rose-500/15 text-rose-200 line-through opacity-80"
                                  : "text-zinc-500"
                            }`}
                          >
                            {l.kind === "add" ? "+ " : l.kind === "del" ? "- " : "  "}
                            {l.text || " "}
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>

      {/* Footer */}
      {entries.length > 0 && (
        <div className="px-3 py-2 border-t border-white/[.07] bg-black/25 flex items-center justify-between text-[10px] text-zinc-500">
          <span>{entries.length} saved snapshot{entries.length === 1 ? "" : "s"}</span>
          <button
            type="button"
            onClick={onClearLog}
            className="inline-flex items-center gap-1 text-zinc-500 hover:text-rose-300"
          >
            <Trash2 size={10} /> Clear log
          </button>
        </div>
      )}
    </aside>
  );
}
