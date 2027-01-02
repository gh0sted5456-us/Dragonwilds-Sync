import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  AlertTriangle,
  Check,
  Copy,
  ExternalLink,
  Flag,
  Mail,
  Scale,
  ShieldAlert,
  X,
} from "lucide-react";
import { openUrl } from "@tauri-apps/plugin-opener";
import { openLink } from "../lib/providerLinks";
import {
  buildReportDestination,
  buildReportEmail,
  detectReportProviders,
  formatReportSummary,
  REPORT_CATEGORIES,
  REPORT_QUICK_TEMPLATES,
  type ReportCategoryId,
  type ReportModContext,
  type ReportProvider,
} from "../lib/reportMod";

interface ReportModModalProps {
  mod: ReportModContext;
  initialProvider?: ReportProvider;
  initialCategory?: ReportCategoryId;
  initialDetails?: string;
  onClose: () => void;
}

const PROVIDERS: { id: ReportProvider; label: string }[] = [
  { id: "nexus", label: "Nexus Mods" },
  { id: "curseforge", label: "CurseForge" },
  { id: "github", label: "GitHub" },
];

export function ReportModModal({
  mod,
  initialProvider,
  initialCategory,
  initialDetails,
  onClose,
}: ReportModModalProps) {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const panelRef = useRef<HTMLElement | null>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  const modSignature = `${mod.modName}|${mod.nexusModId ?? ""}|${mod.curseforgeModId ?? ""}|${mod.pageUrl ?? ""}|${mod.nexusUrl ?? ""}|${mod.curseforgeUrl ?? ""}|${mod.githubRepo ?? ""}`;
  const detected = useMemo(() => detectReportProviders(mod), [modSignature]);
  const [provider, setProvider] = useState<ReportProvider>(
    () => initialProvider ?? detected[0] ?? "nexus"
  );
  const [category, setCategory] = useState<ReportCategoryId>(
    () => initialCategory ?? "copyright"
  );
  const [details, setDetails] = useState(() => initialDetails ?? "");
  const [overrideUrl, setOverrideUrl] = useState("");
  const [copied, setCopied] = useState(false);
  const [copiedEmailField, setCopiedEmailField] = useState<string | null>(null);
  const [openError, setOpenError] = useState<string | null>(null);

  useEffect(() => {
    setProvider(initialProvider ?? detected[0] ?? "nexus");
    setCategory(initialCategory ?? "copyright");
    setOverrideUrl("");
    setDetails(initialDetails ?? "");
    setCopied(false);
    setOpenError(null);
  }, [modSignature, initialProvider, initialCategory, initialDetails]);

  useLayoutEffect(() => {
    const el = dialogRef.current;
    if (!el) return;
    if (!el.open) el.showModal();
    const onWeb = () => onCloseRef.current();
    window.addEventListener("sync-open-web", onWeb);
    return () => {
      window.removeEventListener("sync-open-web", onWeb);
      if (el.open) el.close();
    };
  }, []);

  const destination = useMemo(
    () => buildReportDestination(provider, category, mod, overrideUrl),
    [provider, category, mod, overrideUrl]
  );

  const summaryText = useMemo(
    () =>
      formatReportSummary(
        provider,
        category,
        mod,
        details,
        destination.targetModUrl
      ),
    [provider, category, mod, details, destination.targetModUrl]
  );

  const emailDraft = useMemo(
    () =>
      buildReportEmail(
        provider,
        category,
        mod,
        details,
        destination.targetModUrl
      ),
    [provider, category, mod, details, destination.targetModUrl]
  );

  async function copyEmailPiece(field: string, text: string) {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedEmailField(field);
      setTimeout(() => {
        setCopiedEmailField((curr) => (curr === field ? null : curr));
      }, 2200);
    } catch {
      // ignore
    }
  }

  async function copySummary(): Promise<boolean> {
    try {
      await navigator.clipboard.writeText(summaryText);
      setCopied(true);
      setTimeout(() => setCopied(false), 2400);
      return true;
    } catch {
      return false;
    }
  }

  async function handleOpen(url: string, copyFirst = false) {
    setOpenError(null);
    if (copyFirst) {
      await copySummary();
    }
    try {
      await openLink(url);
    } catch (e) {
      setOpenError(String(e));
    }
  }

  return createPortal(
    <dialog
      ref={dialogRef}
      data-top-modal=""
      aria-label={`Report ${mod.modName}`}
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
      onContextMenu={(e) => {
        e.stopPropagation();
        e.preventDefault();
      }}
      className="m-auto w-[min(42rem,94vw)] max-w-none max-h-[88vh] p-0 bg-transparent border-0 text-xs text-zinc-200 overflow-visible backdrop:bg-black/70 backdrop:backdrop-blur-[2px]"
    >
      <section
        ref={panelRef}
        className="w-full max-h-[88vh] flex flex-col rounded-2xl border border-white/15 bg-[#121319] shadow-2xl overflow-hidden"
      >
        {/* Header */}
        <header className="flex items-start gap-3 px-5 py-4 border-b border-white/10 bg-white/[.02]">
          <div className="p-2 rounded-xl bg-rose-500/15 border border-rose-400/30 text-rose-300 shrink-0">
            <Flag size={19} />
          </div>
          <div className="flex-1 min-w-0">
            <h2 className="text-base font-semibold text-white truncate">
              Report Mod: {mod.modName}
            </h2>
            <p className="text-[11px] text-zinc-400 mt-0.5 truncate">
              {[
                mod.author ? `By ${mod.author}` : null,
                mod.version ? `v${mod.version}` : null,
                "Reports are submitted directly on the official host platform.",
              ]
                .filter(Boolean)
                .join(" · ")}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="p-1.5 rounded-lg text-zinc-400 hover:text-white hover:bg-white/10"
          >
            <X size={18} />
          </button>
        </header>

        {/* Scrollable Body */}
        <div className="flex-1 min-h-0 overflow-y-auto px-5 py-4 space-y-4">
          {/* Provider selector */}
          <div className="space-y-1.5">
            <div className="text-[11px] font-medium text-zinc-400">
              1. Choose the hosting platform to report on
            </div>
            <div className="grid grid-cols-3 gap-2">
              {PROVIDERS.map((p) => {
                const active = provider === p.id;
                const isLinked = detected.includes(p.id);
                return (
                  <button
                    key={p.id}
                    type="button"
                    onClick={() => {
                      setProvider(p.id);
                      setOverrideUrl("");
                    }}
                    className={`flex items-center justify-between gap-2 px-3 py-2 rounded-xl border text-left transition-colors ${
                      active
                        ? "border-rose-400/50 bg-rose-500/15 text-white font-medium"
                        : "border-white/10 bg-white/[.03] text-zinc-300 hover:bg-white/[.06]"
                    }`}
                  >
                    <span>{p.label}</span>
                    {isLinked && (
                      <span className="px-1.5 py-0.5 rounded bg-emerald-400/15 border border-emerald-400/30 text-[10px] text-emerald-200">
                        Linked
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Optional mod URL override if unlinked on this provider */}
          {!destination.targetModUrl && (
            <div className="space-y-1">
              <label className="block text-[11px] text-zinc-400">
                Optional {destination.providerLabel} mod URL (for direct report
                targeting)
              </label>
              <input
                type="url"
                value={overrideUrl}
                onChange={(e) => setOverrideUrl(e.target.value)}
                placeholder={
                  provider === "nexus"
                    ? "https://www.nexusmods.com/runescapedragonwilds/mods/1234"
                    : provider === "curseforge"
                      ? "https://www.curseforge.com/runescape-dragonwilds/mods/example"
                      : "https://github.com/owner/repo"
                }
                className="w-full px-3 py-2 rounded-xl bg-black/35 border border-white/10 text-xs text-zinc-100 placeholder:text-zinc-500 focus:outline-none focus:border-rose-400/50"
              />
            </div>
          )}

          {/* Category picker */}
          <div className="space-y-1.5">
            <div className="text-[11px] font-medium text-zinc-400">
              2. Select violation category
            </div>
            <div className="grid sm:grid-cols-2 gap-2">
              {REPORT_CATEGORIES.map((cat) => {
                const active = category === cat.id;
                return (
                  <button
                    key={cat.id}
                    type="button"
                    onClick={() => setCategory(cat.id)}
                    className={`p-3 rounded-xl border text-left transition-colors ${
                      active
                        ? "border-rose-400/50 bg-rose-500/12 text-white"
                        : "border-white/10 bg-white/[.02] text-zinc-300 hover:bg-white/[.05]"
                    }`}
                  >
                    <div className="flex items-center gap-1.5 font-medium text-xs">
                      {cat.severity === "critical" ? (
                        <ShieldAlert
                          size={13}
                          className="text-rose-300 shrink-0"
                        />
                      ) : cat.id === "copyright" || cat.id === "permissions" ? (
                        <Scale size={13} className="text-amber-300 shrink-0" />
                      ) : (
                        <AlertTriangle
                          size={13}
                          className="text-zinc-400 shrink-0"
                        />
                      )}
                      <span className="truncate">{cat.shortLabel}</span>
                    </div>
                    <p className="text-[11px] text-zinc-400 mt-1 leading-relaxed">
                      {cat.description}
                    </p>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Evidence / Details */}
          <div className="space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <label className="text-[11px] font-medium text-zinc-400">
                3. Notes or evidence to include (optional)
              </label>
              <button
                type="button"
                onClick={() => void copySummary()}
                className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md border border-white/10 bg-white/[.04] hover:bg-white/[.08] text-[11px] text-zinc-300"
              >
                {copied ? (
                  <>
                    <Check size={12} className="text-emerald-300" /> Copied
                    summary
                  </>
                ) : (
                  <>
                    <Copy size={12} /> Copy report summary
                  </>
                )}
              </button>
            </div>
            <div className="flex flex-wrap gap-1.5">
              {(REPORT_QUICK_TEMPLATES[category] ?? []).map((snippet) => (
                <button
                  key={snippet}
                  type="button"
                  onClick={() =>
                    setDetails((prev) =>
                      prev.trim()
                        ? prev.includes(snippet)
                          ? prev
                          : `${prev.trim()}\n${snippet}`
                        : snippet
                    )
                  }
                  className="px-2 py-1 rounded-lg border border-white/10 bg-white/[.03] hover:border-rose-400/40 hover:bg-rose-500/10 text-[10.5px] text-zinc-300 hover:text-rose-100 transition-colors text-left"
                >
                  + {snippet}
                </button>
              ))}
            </div>
            <textarea
              rows={3}
              value={details}
              onChange={(e) => setDetails(e.target.value)}
              placeholder="Include links to original mod, license/permissions notice, suspicious filenames, or exact policy violation…"
              className="w-full px-3 py-2 rounded-xl bg-black/35 border border-white/10 text-xs text-zinc-100 placeholder:text-zinc-500 focus:outline-none focus:border-rose-400/50"
            />
          </div>

          {/* Automated Copy-Paste Email (for Gmail, Outlook, Proton, or Desktop Mail) */}
          <div className="p-3.5 rounded-xl border border-sky-400/25 bg-sky-500/[.05] space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 font-semibold text-sky-200">
                <Mail size={14} className="shrink-0" />
                <span>Automated Report Email (Copy-Paste or Mail App)</span>
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => void copyEmailPiece("full", emailDraft.fullText)}
                  className="inline-flex items-center gap-1 px-2 py-1 rounded-md border border-sky-400/35 bg-sky-500/15 hover:bg-sky-500/25 text-[11px] font-medium text-sky-100"
                >
                  {copiedEmailField === "full" ? (
                    <>
                      <Check size={11} className="text-emerald-300" /> Copied Email
                    </>
                  ) : (
                    <>
                      <Copy size={11} /> Copy Full Email
                    </>
                  )}
                </button>
                <button
                  type="button"
                  onClick={() =>
                    void openUrl(emailDraft.mailtoUrl).catch((e) => setOpenError(String(e)))
                  }
                  className="inline-flex items-center gap-1 px-2 py-1 rounded-md border border-white/15 bg-white/[.05] hover:bg-white/[.1] text-[11px] text-zinc-200"
                >
                  <ExternalLink size={11} /> Open Mail App
                </button>
              </div>
            </div>

            <div className="grid sm:grid-cols-2 gap-1.5 text-[11px]">
              <div className="flex items-center justify-between gap-2 rounded-lg border border-white/[.08] bg-black/30 px-2.5 py-1.5">
                <span className="truncate">
                  <span className="text-zinc-500">To:</span>{" "}
                  <span className="font-mono text-zinc-200">{emailDraft.to}</span>
                </span>
                <button
                  type="button"
                  onClick={() => void copyEmailPiece("to", emailDraft.to)}
                  className="text-[10px] text-sky-300 hover:text-sky-200 shrink-0"
                >
                  {copiedEmailField === "to" ? "Copied!" : "Copy"}
                </button>
              </div>
              <div className="flex items-center justify-between gap-2 rounded-lg border border-white/[.08] bg-black/30 px-2.5 py-1.5">
                <span className="truncate">
                  <span className="text-zinc-500">Subject:</span>{" "}
                  <span className="text-zinc-200">{emailDraft.subject}</span>
                </span>
                <button
                  type="button"
                  onClick={() => void copyEmailPiece("subject", emailDraft.subject)}
                  className="text-[10px] text-sky-300 hover:text-sky-200 shrink-0"
                >
                  {copiedEmailField === "subject" ? "Copied!" : "Copy"}
                </button>
              </div>
            </div>

            <div className="relative">
              <pre className="max-h-36 overflow-y-auto rounded-lg border border-white/[.08] bg-black/35 p-2.5 text-[10.5px] font-sans whitespace-pre-wrap text-zinc-300 leading-relaxed">
                {emailDraft.body}
              </pre>
              <button
                type="button"
                onClick={() => void copyEmailPiece("body", emailDraft.body)}
                className="absolute top-2 right-2 inline-flex items-center gap-1 rounded border border-white/15 bg-zinc-900/90 hover:bg-zinc-800 px-2 py-0.5 text-[10px] text-zinc-200"
              >
                {copiedEmailField === "body" ? (
                  <>
                    <Check size={10} className="text-emerald-300" /> Copied
                  </>
                ) : (
                  <>
                    <Copy size={10} /> Copy Body
                  </>
                )}
              </button>
            </div>
          </div>

          {/* Destination guidance */}
          <div className="p-3.5 rounded-xl border border-white/10 bg-white/[.02] space-y-2">
            <div className="flex items-center justify-between gap-2">
              <span className="font-semibold text-zinc-100">
                Where this will take you ({destination.providerLabel})
              </span>
              <span className="text-[10px] px-2 py-0.5 rounded bg-white/[.06] text-zinc-300">
                {destination.primaryOpensInApp
                  ? "Opens in Sync browser"
                  : "Opens official web form"}
              </span>
            </div>
            <p className="font-mono text-[11px] text-zinc-400 break-all">
              {destination.primaryUrl}
            </p>
            <ol className="list-decimal list-inside space-y-1 text-[11px] text-zinc-300">
              {destination.instructions.map((step, i) => (
                <li key={i}>{step}</li>
              ))}
            </ol>
          </div>

          {openError && (
            <p
              role="alert"
              className="px-3 py-2 rounded-xl border border-rose-400/35 bg-rose-500/15 text-rose-200"
            >
              {openError}
            </p>
          )}
        </div>

        {/* Footer */}
        <footer className="flex flex-wrap items-center justify-between gap-2 px-5 py-3.5 border-t border-white/10 bg-white/[.02]">
          <div className="flex items-center gap-2">
            {destination.secondaryUrl && destination.secondaryLabel && (
              <button
                type="button"
                onClick={() => void handleOpen(destination.secondaryUrl!, false)}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-white/15 bg-white/[.04] hover:bg-white/[.08] text-zinc-200"
              >
                <ExternalLink size={13} />
                {destination.secondaryLabel}
              </button>
            )}
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="px-3.5 py-2 rounded-lg border border-white/10 bg-white/[.04] hover:bg-white/[.08] text-zinc-300"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={() => void handleOpen(destination.primaryUrl, true)}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-rose-500 hover:bg-rose-400 text-white font-semibold"
            >
              <Flag size={14} />
              Copy &amp; {destination.primaryLabel}
            </button>
          </div>
        </footer>
      </section>
    </dialog>,
    document.body
  );
}
