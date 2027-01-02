import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ExternalLink, History, Loader2, Sparkles, X } from "lucide-react";
import { api } from "../lib/tauri";
import { openLink } from "../lib/providerLinks";
import { RichDescription } from "./RichDescription";
import type { ModChangelogVersion } from "../types";

export interface ModChangelogTarget {
  name: string;
  version?: string | null;
  nexusModId?: number | null;
  curseforgeModId?: number | null;
  pageUrl?: string | null;
  /** Optional pre-loaded changelogs (e.g. from Mod Details page) */
  initialChangelogs?: ModChangelogVersion[];
}

interface ModChangelogModalProps {
  target: ModChangelogTarget | null;
  onClose: () => void;
  /** Called once loaded so parent feeds can remember whether this mod has changelogs */
  onLoaded?: (count: number) => void;
}

export function ModChangelogModal({
  target,
  onClose,
  onLoaded,
}: ModChangelogModalProps) {
  const [loading, setLoading] = useState(false);
  const [entries, setEntries] = useState<ModChangelogVersion[]>([]);
  const [error, setError] = useState<string | null>(null);

  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const panelRef = useRef<HTMLDivElement | null>(null);
  const onLoadedRef = useRef(onLoaded);
  onLoadedRef.current = onLoaded;
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  const isOpen = Boolean(target);
  const nxId =
    target?.nexusModId && target.nexusModId > 0 ? target.nexusModId : null;
  const cfId =
    target?.curseforgeModId && target.curseforgeModId > 0
      ? target.curseforgeModId
      : null;
  const preloaded = target?.initialChangelogs;

  useLayoutEffect(() => {
    const el = dialogRef.current;
    if (!isOpen || !el) return;
    if (!el.open) el.showModal();
    const onWeb = () => onCloseRef.current();
    window.addEventListener("sync-open-web", onWeb);
    return () => {
      window.removeEventListener("sync-open-web", onWeb);
      if (el.open) el.close();
    };
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen) return;
    if (preloaded) {
      setEntries(preloaded);
      setLoading(false);
      setError(null);
      onLoadedRef.current?.(preloaded.length);
      return;
    }
    let cancelled = false;
    setLoading(true);
    setError(null);
    setEntries([]);
    api
      .getModChangelogs(nxId, cfId)
      .then((list) => {
        if (cancelled) return;
        setEntries(list);
        onLoadedRef.current?.(list.length);
      })
      .catch((e) => {
        if (cancelled) return;
        setError(String(e));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [isOpen, nxId, cfId, preloaded]);

  if (!target) return null;

  const externalLogsUrl =
    target.nexusModId && target.nexusModId > 0
      ? `https://www.nexusmods.com/runescapedragonwilds/mods/${target.nexusModId}?tab=logs`
      : target.pageUrl || null;

  return createPortal(
    <dialog
      ref={dialogRef}
      data-top-modal=""
      aria-label={`Changelog for ${target.name}`}
      onCancel={(e) => {
        e.preventDefault();
        e.stopPropagation();
        const openDialogs = Array.from(document.querySelectorAll("dialog[open]"));
        if (openDialogs.length > 1 && openDialogs[openDialogs.length - 1] !== dialogRef.current) return;
        onCloseRef.current();
      }}
      onPointerDown={(e) => {
        e.stopPropagation();
        if (e.button !== 0 || e.target !== dialogRef.current) return;
        const openDialogs = Array.from(document.querySelectorAll("dialog[open]"));
        if (openDialogs.length > 1 && openDialogs[openDialogs.length - 1] !== dialogRef.current) return;
        const rect = panelRef.current?.getBoundingClientRect();
        if (
          !rect ||
          e.clientX < rect.left ||
          e.clientX > rect.right ||
          e.clientY < rect.top ||
          e.clientY > rect.bottom
        ) {
          onCloseRef.current();
        }
      }}
      onMouseDown={(e) => e.stopPropagation()}
      onClick={(e) => e.stopPropagation()}
      onKeyDown={(e) => e.stopPropagation()}
      className="m-auto w-[min(42rem,94vw)] max-w-none max-h-[82vh] p-0 bg-transparent border-0 text-zinc-100 overflow-visible backdrop:bg-black/75 backdrop:backdrop-blur-sm"
    >
      <div
        ref={panelRef}
        className="w-full max-h-[82vh] rounded-2xl border border-white/10 bg-zinc-950 shadow-2xl flex flex-col overflow-hidden"
      >
        <div className="flex items-center justify-between gap-3 px-4 py-3 border-b border-white/10 bg-zinc-900/70">
          <div className="flex items-center gap-2 min-w-0">
            <History className="w-4 h-4 text-amber-400 shrink-0" />
            <h3 className="text-sm font-semibold text-zinc-100 truncate">
              {target.name}
            </h3>
            {target.version && (
              <span className="px-1.5 py-0.5 rounded bg-amber-400/15 text-amber-200 border border-amber-400/30 font-mono text-[10.5px] shrink-0">
                v{target.version.replace(/^v/i, "")}
              </span>
            )}
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            {externalLogsUrl && (
              <button
                type="button"
                onClick={() => openLink(externalLogsUrl)}
                className="inline-flex h-7 items-center gap-1 rounded-lg border border-white/10 bg-white/[.04] hover:bg-white/[.09] px-2.5 text-[11px] text-zinc-200"
              >
                <ExternalLink className="w-3 h-3" /> Open Changelogs
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              className="inline-flex h-7 w-7 items-center justify-center rounded-lg border border-white/10 bg-white/[.04] hover:bg-white/[.1] text-zinc-300"
              title="Close"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>

        <div className="flex-1 overflow-y-auto p-4 space-y-3">
          {loading ? (
            <div className="py-10 flex items-center justify-center gap-2 text-xs text-zinc-400">
              <Loader2 className="w-4 h-4 animate-spin text-amber-400" />
              Loading update changelogs…
            </div>
          ) : error ? (
            <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 p-3 text-xs text-rose-200">
              Could not load changelogs: {error}
            </div>
          ) : entries.length === 0 ? (
            <div className="rounded-xl border border-white/10 bg-zinc-900/50 p-6 text-center space-y-2">
              <p className="text-xs font-medium text-zinc-200">
                No update changelog was provided by the author.
              </p>
              <p className="text-[11px] text-zinc-400">
                Some mod authors post release notes directly in the mod description or Files tab instead of the Changelogs tab.
              </p>
              {externalLogsUrl && (
                <button
                  type="button"
                  onClick={() => openLink(externalLogsUrl)}
                  className="mt-1 inline-flex h-8 items-center gap-1.5 rounded-lg border border-amber-400/35 bg-amber-400/15 hover:bg-amber-400/25 px-3 text-xs font-medium text-amber-200"
                >
                  <ExternalLink className="w-3.5 h-3.5" /> View on Storefront
                </button>
              )}
            </div>
          ) : (
            entries.map((ver, idx) => (
              <div
                key={`${ver.source}-${ver.version}-${idx}`}
                className={`rounded-xl border p-3.5 space-y-2 ${
                  idx === 0
                    ? "border-amber-400/35 bg-amber-500/[.06]"
                    : "border-white/10 bg-zinc-900/50"
                }`}
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <span className="text-xs font-bold text-zinc-100 font-mono">
                      {ver.version.startsWith("v") ? ver.version : `v${ver.version}`}
                    </span>
                    {idx === 0 && (
                      <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-amber-500 text-zinc-950 text-[10px] font-bold">
                        <Sparkles className="w-2.5 h-2.5" /> LATEST
                      </span>
                    )}
                    {ver.source === "file_notes" && (
                      <span className="px-1.5 py-0.5 rounded bg-white/10 text-zinc-300 text-[10px]">
                        Latest File Notes
                      </span>
                    )}
                    {ver.source === "curseforge" && (
                      <span className="px-1.5 py-0.5 rounded bg-orange-500/20 text-orange-300 text-[10px]">
                        CurseForge
                      </span>
                    )}
                  </div>
                </div>

                {ver.html ? (
                  <div className="text-xs text-zinc-200">
                    <RichDescription text={ver.html} compact />
                  </div>
                ) : (
                  <ul className="space-y-1 text-xs text-zinc-200 list-disc pl-4">
                    {ver.entries.map((line, i) => (
                      <li key={i} className="leading-relaxed">
                        <RichDescription
                          text={line.replace(/^\s*[-*•]\s+/, "")}
                          compact
                        />
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            ))
          )}
        </div>
      </div>
    </dialog>,
    document.body
  );
}
