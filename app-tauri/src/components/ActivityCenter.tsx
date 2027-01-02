import { useState, useSyncExternalStore } from "react";
import { invoke } from "@tauri-apps/api/core";
import {
  CheckCircle2,
  CircleAlert,
  FolderOpen,
  ListChecks,
  LoaderCircle,
} from "lucide-react";
import { activity } from "../lib/activity";
import { fileActions } from "./ItemMenu";
import { Drawer } from "./Inspector";

type StatusFilter = "all" | "running" | "done" | "failed";

export function ActivityCenter() {
  const jobs = useSyncExternalStore(activity.subscribe, activity.read);
  const [open, toggle] = useState(false);
  const [filter, setFilter] = useState("");
  const [statusFilter, setStatusFilter] = useState<StatusFilter>("all");
  const [error, setError] = useState("");

  const running = jobs.filter((j) => j.state === "Running");
  const failed = jobs.filter((j) => j.state === "Failed");
  const ended = jobs.filter((j) => j.state !== "Running");

  const openDownloads = async () => {
    setError("");
    try {
      await invoke("open_downloads_folder");
    } catch (e) {
      setError(String(e));
    }
  };

  return (
    <>
      <button
        type="button"
        title="Downloads & activity"
        aria-label="Downloads & activity"
        className="relative w-8 h-8 rounded-md flex items-center justify-center text-zinc-400 hover:text-zinc-100 hover:bg-white/[0.08] transition-colors"
        onClick={() => toggle(true)}
      >
        <ListChecks size={15} strokeWidth={1.75} />
        {!!running.length && (
          <span className="absolute top-1 right-1 min-w-[14px] h-[14px] px-1 rounded-full bg-amber-300 text-zinc-950 font-bold text-[9px] leading-[14px]">
            {running.length}
          </span>
        )}
        {!running.length && !!failed.length && (
          <span
            className="absolute top-1.5 right-1.5 w-2 h-2 rounded-full bg-rose-400"
            title={`${failed.length} failed task(s)`}
          />
        )}
      </button>

      {open && (
        <Drawer
          title="Downloads & activity"
          subtitle="Live transfers, archive inspections & history"
          close={() => toggle(false)}
        >
          <div className="flex items-center gap-2">
            <input
              aria-label="Filter activity"
              placeholder="Filter by task, file or status"
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
              className="bg-black/25 px-2.5 py-2 rounded-lg border border-white/10 flex-1 text-xs text-zinc-100"
            />
            <button
              type="button"
              onClick={() => void openDownloads()}
              title="Open Sync's mod downloads folder in Explorer"
              className="inline-flex items-center gap-1.5 rounded-lg px-2.5 py-2 text-xs border border-white/10 bg-white/[.05] hover:bg-white/[.12] text-zinc-200 shrink-0"
            >
              <FolderOpen size={13} /> Downloads
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-1 text-[11px]">
            {(
              [
                { id: "all", label: `All (${jobs.length})` },
                { id: "running", label: `Active (${running.length})` },
                { id: "done", label: `Done (${ended.length - failed.length})` },
                { id: "failed", label: `Failed (${failed.length})` },
              ] as const
            ).map((f) => (
              <button
                key={f.id}
                type="button"
                onClick={() => setStatusFilter(f.id)}
                className={`rounded-md px-2 py-1 font-medium border transition-colors ${
                  statusFilter === f.id
                    ? "border-amber-400/40 bg-amber-400/15 text-amber-200"
                    : "border-white/10 bg-white/[.03] text-zinc-400 hover:text-zinc-200"
                }`}
              >
                {f.label}
              </button>
            ))}
          </div>

          {error && (
            <p role="alert" className="text-rose-200 text-xs">
              {error}
            </p>
          )}

          {[running, ended].map((group, i) => {
            if (statusFilter === "running" && i === 1) return null;
            if ((statusFilter === "done" || statusFilter === "failed") && i === 0) {
              return null;
            }
            const results = group.filter((j) => {
              if (statusFilter === "done" && j.state === "Failed") return false;
              if (statusFilter === "failed" && j.state !== "Failed") return false;
              return [j.title, j.detail, j.state]
                .join(" ")
                .toLowerCase()
                .includes(filter.trim().toLowerCase());
            });
            return (
              <section key={i}>
                <div className="flex justify-between items-center py-2">
                  <h3 className="font-semibold text-xs">
                    {i ? "History" : "In progress"} · {results.length}
                  </h3>
                  {!!i && !!group.length && (
                    <button
                      type="button"
                      onClick={activity.clear}
                      className="text-xs text-zinc-400 hover:text-white"
                    >
                      Clear history
                    </button>
                  )}
                </div>
                {!results.length && (
                  <p className="text-zinc-400 text-xs py-3">
                    {filter || statusFilter !== "all"
                      ? "No matching tasks."
                      : i
                        ? "Completed downloads and tasks will appear here."
                        : "No active downloads or tasks."}
                  </p>
                )}
                {results.map((j) => (
                  <article
                    key={j.id}
                    className="border-t border-white/10 flex gap-3 py-3 text-xs"
                  >
                    {j.state === "Running" ? (
                      <LoaderCircle
                        size={16}
                        className="animate-spin text-amber-200 shrink-0 mt-0.5"
                      />
                    ) : j.state === "Failed" ? (
                      <CircleAlert
                        size={16}
                        className="text-rose-300 shrink-0 mt-0.5"
                      />
                    ) : (
                      <CheckCircle2
                        size={16}
                        className="text-emerald-300 shrink-0 mt-0.5"
                      />
                    )}
                    <div className="flex-1 min-w-0 space-y-1.5">
                      <div className="flex justify-between gap-2">
                        <b className="truncate text-zinc-100">{j.title}</b>
                        <span className="text-zinc-500 shrink-0 text-[11px]">
                          {new Date(j.time).toLocaleTimeString()}
                        </span>
                      </div>
                      <p className="text-zinc-400 break-words">
                        {j.state}
                        {j.detail && " · " + j.detail}
                      </p>
                      {j.state === "Running" && j.percent != null && (
                        <div className="space-y-1">
                          <div className="h-1.5 w-full rounded-full bg-white/10 overflow-hidden">
                            <div
                              className="h-full rounded-full bg-amber-400 transition-[width] duration-150"
                              style={{ width: `${Math.max(3, Math.min(100, j.percent))}%` }}
                            />
                          </div>
                          <div className="text-[10px] font-mono text-amber-200 text-right">
                            {Math.round(j.percent)}%
                          </div>
                        </div>
                      )}
                      {j.path &&
                        fileActions(j.path).map((a) => (
                          <button
                            type="button"
                            className="mr-3 text-amber-200 hover:underline"
                            key={a.label}
                            onClick={async () => {
                              try {
                                await a.run();
                              } catch (e) {
                                setError(String(e));
                              }
                            }}
                          >
                            {a.label}
                          </button>
                        ))}
                    </div>
                  </article>
                ))}
              </section>
            );
          })}
        </Drawer>
      )}
    </>
  );
}
