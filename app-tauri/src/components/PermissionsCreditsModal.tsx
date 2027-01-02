import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  Check,
  Copy,
  ExternalLink,
  FileText,
  Scale,
  ScrollText,
  ShieldCheck,
  Sparkles,
  Users,
  X,
} from "lucide-react";
import { openLink } from "../lib/providerLinks";
import { RichDescription } from "./RichDescription";
import {
  permissionStateLabel,
  SYNC_PERMISSION_ROWS,
  type SyncModManifest,
  type SyncPermissionState,
} from "../lib/syncManifest";
import type { LicenseBadge } from "../lib/licenses";
import type { ModLegalDoc, NexusPagePermissions } from "../types";

export interface SourcePermissionsLink {
  label: string;
  url: string;
  provider: "nexus" | "curseforge" | "github" | "other";
  hint?: string;
}

interface PermissionsCreditsModalProps {
  open: boolean;
  onClose: () => void;
  modName: string;
  author?: string | null;
  badges: LicenseBadge[];
  licenseSummary?: string | null;
  permissionsText?: string | null;
  creditsText?: string | null;
  usageText?: string | null;
  legalDocs: ModLegalDoc[];
  sourceLinks: SourcePermissionsLink[];
  syncManifest?: SyncModManifest | null;
  nexusPagePermissions?: NexusPagePermissions | null;
  initialTab?: ModalTab;
  initialDocIndex?: number;
}

type ModalTab = "overview" | "credits" | "files";

function badgeToneClass(tone: LicenseBadge["tone"]) {
  if (tone === "emerald")
    return "border-emerald-400/35 bg-emerald-400/10 text-emerald-200 hover:bg-emerald-400/20";
  if (tone === "sky")
    return "border-sky-400/35 bg-sky-400/10 text-sky-200 hover:bg-sky-400/20";
  if (tone === "amber")
    return "border-amber-300/35 bg-amber-300/10 text-amber-200 hover:bg-amber-300/20";
  return "border-white/15 bg-white/[.05] text-zinc-200 hover:bg-white/[.1]";
}

function kindMeta(kind: string): { label: string; cls: string } {
  switch (kind) {
    case "license":
      return {
        label: "License",
        cls: "bg-amber-500/15 text-amber-200 border-amber-400/35",
      };
    case "permissions":
      return {
        label: "Permissions",
        cls: "bg-emerald-500/15 text-emerald-200 border-emerald-400/35",
      };
    case "credits":
      return {
        label: "Credits",
        cls: "bg-sky-500/15 text-sky-200 border-sky-400/35",
      };
    case "usage":
      return {
        label: "Usage",
        cls: "bg-purple-500/15 text-purple-200 border-purple-400/35",
      };
    default:
      return {
        label: "Notice",
        cls: "bg-zinc-500/15 text-zinc-200 border-zinc-400/30",
      };
  }
}

function permStatePillClass(state: SyncPermissionState): string {
  switch (state) {
    case "allowed":
      return "border-emerald-400/35 bg-emerald-500/15 text-emerald-200";
    case "ask":
      return "border-amber-400/35 bg-amber-500/15 text-amber-200";
    default:
      return "border-rose-400/35 bg-rose-500/15 text-rose-200";
  }
}

export function PermissionsCreditsModal({
  open,
  onClose,
  modName,
  author,
  badges,
  licenseSummary,
  permissionsText,
  creditsText,
  usageText,
  legalDocs,
  sourceLinks,
  syncManifest,
  nexusPagePermissions,
  initialTab,
  initialDocIndex,
}: PermissionsCreditsModalProps) {
  const creditDocs = useMemo(
    () => legalDocs.filter((d) => d.kind === "credits" || d.kind === "usage"),
    [legalDocs]
  );
  const licenseAndPermDocs = useMemo(
    () =>
      legalDocs.filter(
        (d) =>
          d.kind === "license" ||
          d.kind === "permissions" ||
          d.kind === "notice"
      ),
    [legalDocs]
  );

  const [tab, setTab] = useState<ModalTab>("overview");
  const [selectedDocIndex, setSelectedDocIndex] = useState(0);
  const [copiedPath, setCopiedPath] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    const clampedIdx =
      typeof initialDocIndex === "number" &&
      initialDocIndex >= 0 &&
      initialDocIndex < legalDocs.length
        ? initialDocIndex
        : 0;
    setSelectedDocIndex(clampedIdx);
    if (initialTab) {
      setTab(initialTab);
    } else if (
      legalDocs.length > 0 &&
      !permissionsText &&
      !licenseSummary &&
      !creditsText &&
      !syncManifest?.legal?.permissions &&
      !(syncManifest?.legal?.sharingExceptions?.length) &&
      !(nexusPagePermissions && nexusPagePermissions.items.length > 0)
    ) {
      setTab("files");
    } else {
      setTab("overview");
    }
  }, [open, initialTab, initialDocIndex, legalDocs.length, permissionsText, licenseSummary, creditsText, syncManifest, nexusPagePermissions]);

  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const panelRef = useRef<HTMLDivElement | null>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useLayoutEffect(() => {
    const el = dialogRef.current;
    if (!open || !el) return;
    if (!el.open) el.showModal();
    const onWeb = () => onCloseRef.current();
    window.addEventListener("sync-open-web", onWeb);
    return () => {
      window.removeEventListener("sync-open-web", onWeb);
      if (el.open) el.close();
    };
  }, [open]);

  if (!open) return null;

  const activeDoc = legalDocs[selectedDocIndex] ?? legalDocs[0] ?? null;
  const explainerBadges = badges.filter(
    (b) => b.id !== "nexus-perms" && b.id !== "cf-perms" && b.id !== "gh-license"
  );
  const manifestLegal = syncManifest?.legal ?? null;
  const manifestPerms = manifestLegal?.permissions ?? null;
  const manifestExceptions = manifestLegal?.sharingExceptions ?? [];
  const manifestCredits = manifestLegal?.credits ?? [];
  const hasCreditsSection = Boolean(
    creditsText ||
      usageText ||
      creditDocs.length > 0 ||
      manifestCredits.length > 0 ||
      nexusPagePermissions?.fileCredits ||
      nexusPagePermissions?.authorNotes
  );

  async function copyContent(doc: ModLegalDoc) {
    try {
      await navigator.clipboard.writeText(doc.content);
      setCopiedPath(doc.relativePath);
      setTimeout(() => {
        setCopiedPath((prev) => (prev === doc.relativePath ? null : prev));
      }, 1800);
    } catch {
      // ignore clipboard denial
    }
  }

  return createPortal(
    <dialog
      ref={dialogRef}
      data-top-modal=""
      aria-label={`Licenses, permissions and credits for ${modName}`}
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
      className="m-auto w-[min(48rem,94vw)] max-w-none max-h-[86vh] p-0 bg-transparent border-0 text-zinc-100 overflow-visible backdrop:bg-black/70 backdrop:backdrop-blur-sm"
    >
      <div
        ref={panelRef}
        className="sync-legal-modal w-full max-h-[86vh] flex flex-col rounded-2xl border border-white/15 bg-[#101219] text-zinc-100 shadow-2xl overflow-hidden"
      >
        {/* Header */}
        <div className="px-6 py-4 border-b border-white/10 bg-gradient-to-r from-amber-500/[0.08] via-transparent to-sky-500/[0.06] flex items-start justify-between gap-4">
          <div className="min-w-0 space-y-1">
            <div className="flex items-center gap-2 text-[11px] uppercase tracking-wider font-semibold text-amber-300">
              <ShieldCheck className="w-4 h-4 shrink-0" />
              <span>Permissions, License &amp; Credits</span>
            </div>
            <h2 className="text-lg font-bold text-zinc-100 truncate">
              {modName}
            </h2>
            {author && (
              <p className="text-xs text-zinc-400">
                By <span className="text-zinc-200 font-medium">{author}</span>
              </p>
            )}
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close permissions and credits"
            className="p-1.5 rounded-lg text-zinc-400 hover:text-zinc-100 hover:bg-white/10 transition-colors shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Direct Source Links + Detected License Badges */}
        <div className="px-6 py-3 border-b border-white/[0.08] bg-black/20 flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-1.5">
            {explainerBadges.length > 0 ? (
              explainerBadges.map((b) => (
                <button
                  key={b.id}
                  type="button"
                  title={b.title}
                  onClick={() => void openLink(b.url)}
                  className={
                    "inline-flex items-center gap-1 rounded-md border px-2 py-1 text-[11px] font-medium transition-colors " +
                    badgeToneClass(b.tone)
                  }
                >
                  <Scale className="w-3 h-3 shrink-0" />
                  <span>{b.label}</span>
                  <ExternalLink className="w-2.5 h-2.5 opacity-80" />
                </button>
              ))
            ) : (
              <span className="text-xs text-zinc-400">
                Review author terms below or open the official source page.
              </span>
            )}
          </div>

          {sourceLinks.length > 0 && (
            <div className="flex flex-wrap items-center gap-2">
              {sourceLinks.map((src) => (
                <button
                  key={src.url}
                  type="button"
                  title={src.hint || `Open ${src.url}`}
                  onClick={() => {
                    onClose();
                    void openLink(src.url);
                  }}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-amber-400/40 bg-amber-500/15 hover:bg-amber-500/25 px-3 py-1.5 text-xs font-semibold text-amber-200 transition-colors"
                >
                  <ExternalLink className="w-3.5 h-3.5" />
                  <span>{src.label}</span>
                </button>
              ))}
            </div>
          )}
        </div>

        {/* Tabs */}
        <div className="px-6 pt-3 border-b border-white/[0.08] flex items-center gap-1 text-xs">
          <button
            type="button"
            onClick={() => setTab("overview")}
            className={`inline-flex items-center gap-1.5 px-3.5 py-2 border-b-2 font-medium transition-colors ${
              tab === "overview"
                ? "border-amber-400 text-amber-200"
                : "border-transparent text-zinc-400 hover:text-zinc-200"
            }`}
          >
            <ShieldCheck className="w-3.5 h-3.5" />
            Permissions &amp; License
          </button>

          <button
            type="button"
            onClick={() => setTab("credits")}
            className={`inline-flex items-center gap-1.5 px-3.5 py-2 border-b-2 font-medium transition-colors ${
              tab === "credits"
                ? "border-amber-400 text-amber-200"
                : "border-transparent text-zinc-400 hover:text-zinc-200"
            }`}
          >
            <Users className="w-3.5 h-3.5" />
            Credits &amp; Usage
            {hasCreditsSection && (
              <span className="px-1.5 py-0.2 rounded-full bg-sky-500/20 text-sky-300 text-[10px]">
                {creditDocs.length + manifestCredits.length + (creditsText ? 1 : 0) + (usageText ? 1 : 0)}
              </span>
            )}
          </button>

          <button
            type="button"
            onClick={() => setTab("files")}
            className={`inline-flex items-center gap-1.5 px-3.5 py-2 border-b-2 font-medium transition-colors ${
              tab === "files"
                ? "border-amber-400 text-amber-200"
                : "border-transparent text-zinc-400 hover:text-zinc-200"
            }`}
          >
            <ScrollText className="w-3.5 h-3.5" />
            Bundled Files
            <span
              className={`px-1.5 py-0.2 rounded-full text-[10px] ${
                legalDocs.length > 0
                  ? "bg-amber-500/20 text-amber-200"
                  : "bg-white/10 text-zinc-400"
              }`}
            >
              {legalDocs.length}
            </span>
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-6 space-y-4 text-xs leading-relaxed">
          {tab === "overview" && (
            <>
              {nexusPagePermissions &&
                (nexusPagePermissions.items.length > 0 ||
                  nexusPagePermissions.donationPoints ||
                  nexusPagePermissions.aiDisclosure ||
                  nexusPagePermissions.authorNotes ||
                  nexusPagePermissions.fileCredits) && (
                  <section className="rounded-xl border border-emerald-400/25 bg-emerald-500/[0.04] p-4 space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="text-[11px] font-semibold uppercase tracking-wider text-emerald-300 flex items-center gap-1.5">
                        <ShieldCheck className="w-3.5 h-3.5" />
                        Nexus Mods Permissions &amp; Credits
                        <span className="normal-case font-mono text-[10px] px-1.5 py-0.2 rounded bg-white/10 text-zinc-300">
                          Read from Nexus page
                        </span>
                      </div>
                      {nexusPagePermissions.donationPoints && (
                        <span className="px-2 py-0.5 rounded-md border border-amber-400/30 bg-amber-500/10 text-[10.5px] text-amber-200">
                          {nexusPagePermissions.donationPoints}
                        </span>
                      )}
                    </div>
                    {nexusPagePermissions.items.length > 0 && (
                      <div className="space-y-1.5">
                        {nexusPagePermissions.items.map((item, idx) => {
                          const pill =
                            item.status === "allowed"
                              ? "border-emerald-400/35 bg-emerald-500/15 text-emerald-200"
                              : item.status === "ask"
                                ? "border-amber-400/35 bg-amber-500/15 text-amber-200"
                                : item.status === "denied"
                                  ? "border-rose-400/35 bg-rose-500/15 text-rose-200"
                                  : "border-white/15 bg-white/[.05] text-zinc-300";
                          const pillText =
                            item.status === "allowed"
                              ? "Allowed"
                              : item.status === "ask"
                                ? "Ask Author"
                                : item.status === "denied"
                                  ? "Not Allowed"
                                  : "Info";
                          return (
                            <div
                              key={`${item.title}-${idx}`}
                              className="rounded-lg border border-white/[.07] bg-black/25 px-3 py-2 space-y-0.5"
                            >
                              <div className="flex flex-wrap items-center justify-between gap-2">
                                <span className="font-semibold text-zinc-100">{item.title}</span>
                                <span
                                  className={`px-2 py-0.5 rounded-full border text-[10px] font-semibold ${pill}`}
                                >
                                  {pillText}
                                </span>
                              </div>
                              {item.description && (
                                <p className="text-[11px] text-zinc-400">{item.description}</p>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    )}
                    {nexusPagePermissions.authorNotes && (
                      <div className="rounded-lg border border-white/[.07] bg-black/25 px-3 py-2 space-y-0.5">
                        <div className="text-[10.5px] font-semibold uppercase tracking-wider text-zinc-400">
                          Author Notes
                        </div>
                        <p className="text-xs text-zinc-200 whitespace-pre-wrap">
                          {nexusPagePermissions.authorNotes}
                        </p>
                      </div>
                    )}
                    {nexusPagePermissions.fileCredits && (
                      <div className="rounded-lg border border-white/[.07] bg-black/25 px-3 py-2 space-y-0.5">
                        <div className="text-[10.5px] font-semibold uppercase tracking-wider text-zinc-400">
                          File Credits
                        </div>
                        <p className="text-xs text-zinc-200 whitespace-pre-wrap">
                          {nexusPagePermissions.fileCredits}
                        </p>
                      </div>
                    )}
                    {nexusPagePermissions.aiDisclosure && (
                      <div className="rounded-lg border border-purple-400/25 bg-purple-500/[.07] px-3 py-2 space-y-0.5">
                        <div className="text-[10.5px] font-semibold uppercase tracking-wider text-purple-200">
                          AI Disclosure
                        </div>
                        <p className="text-xs text-zinc-200 whitespace-pre-wrap">
                          {nexusPagePermissions.aiDisclosure}
                        </p>
                      </div>
                    )}
                  </section>
                )}

              {manifestPerms && (
                <section className="rounded-xl border border-amber-400/25 bg-amber-500/[0.04] p-4 space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="text-[11px] font-semibold uppercase tracking-wider text-amber-300 flex items-center gap-1.5">
                      <ShieldCheck className="w-3.5 h-3.5" />
                      Author Permissions Matrix
                      <span className="normal-case font-mono text-[10px] px-1.5 py-0.2 rounded bg-white/10 text-zinc-300">
                        dragonwilds-sync.json
                      </span>
                    </div>
                    <div className="flex items-center gap-1.5">
                      {manifestLegal?.licenseName && (
                        manifestLegal.licenseUrl ? (
                          <button
                            type="button"
                            onClick={() => void openLink(manifestLegal.licenseUrl!)}
                            className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md border border-amber-400/35 bg-amber-500/15 text-[10.5px] font-semibold text-amber-200 hover:bg-amber-500/25"
                          >
                            <Scale className="w-3 h-3" />
                            {manifestLegal.licenseName}
                            <ExternalLink className="w-2.5 h-2.5" />
                          </button>
                        ) : (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md border border-amber-400/30 bg-amber-500/10 text-[10.5px] font-semibold text-amber-200">
                            <Scale className="w-3 h-3" />
                            {manifestLegal.licenseName}
                          </span>
                        )
                      )}
                      <span
                        className={`px-2 py-0.5 rounded-md border text-[10.5px] font-medium ${
                          manifestPerms.creditRequired
                            ? "border-sky-400/35 bg-sky-500/15 text-sky-200"
                            : "border-white/10 bg-white/[0.05] text-zinc-300"
                        }`}
                      >
                        {manifestPerms.creditRequired ? "Credit required" : "Credit optional"}
                      </span>
                    </div>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
                    {SYNC_PERMISSION_ROWS.map((row) => {
                      const state = manifestPerms[row.key] ?? "ask";
                      return (
                        <div
                          key={row.key}
                          className="flex items-center justify-between gap-2 rounded-lg border border-white/[0.08] bg-black/30 px-2.5 py-1.5"
                          title={row.description}
                        >
                          <span className="text-zinc-200 truncate">{row.label}</span>
                          <span
                            className={
                              "px-2 py-0.5 rounded border text-[10.5px] font-semibold shrink-0 " +
                              permStatePillClass(state)
                            }
                          >
                            {permissionStateLabel(state)}
                          </span>
                        </div>
                      );
                    })}
                  </div>
                </section>
              )}

              {manifestExceptions.length > 0 && (
                <section className="rounded-xl border border-sky-400/25 bg-sky-500/[0.05] p-4 space-y-2">
                  <div className="text-[11px] font-semibold uppercase tracking-wider text-sky-300 flex items-center gap-1.5">
                    <Check className="w-3.5 h-3.5" />
                    Sharing Exceptions Granted ({manifestExceptions.length})
                  </div>
                  <ul className="space-y-1 text-zinc-200">
                    {manifestExceptions.map((ex, idx) => (
                      <li key={idx} className="flex items-start gap-2">
                        <Check className="w-3.5 h-3.5 text-sky-300 shrink-0 mt-0.5" />
                        <span className="break-words">{ex}</span>
                      </li>
                    ))}
                  </ul>
                </section>
              )}

              {manifestLegal?.permissionsNotes && (
                <section className="rounded-xl border border-white/10 bg-white/[0.025] p-4 space-y-1.5">
                  <div className="text-[11px] font-semibold uppercase tracking-wider text-emerald-300 flex items-center gap-1.5">
                    <ShieldCheck className="w-3.5 h-3.5" />
                    Author Permissions Notes (From Package Manifest)
                  </div>
                  <p className="text-zinc-200 whitespace-pre-wrap break-words">
                    {manifestLegal.permissionsNotes}
                  </p>
                </section>
              )}

              {licenseSummary && (
                <section className="rounded-xl border border-white/10 bg-white/[0.025] p-4 space-y-1.5">
                  <div className="text-[11px] font-semibold uppercase tracking-wider text-amber-300 flex items-center gap-1.5">
                    <Scale className="w-3.5 h-3.5" />
                    Detected License Summary
                  </div>
                  <p className="text-zinc-200 whitespace-pre-wrap break-words">
                    {licenseSummary}
                  </p>
                </section>
              )}

              {permissionsText && (
                <section className="rounded-xl border border-white/10 bg-white/[0.025] p-4 space-y-1.5">
                  <div className="text-[11px] font-semibold uppercase tracking-wider text-emerald-300 flex items-center gap-1.5">
                    <ShieldCheck className="w-3.5 h-3.5" />
                    Author Permissions Notes (From Source Page)
                  </div>
                  <RichDescription compact text={permissionsText} className="text-zinc-200" />
                </section>
              )}

              {licenseAndPermDocs.length > 0 && (
                <section className="space-y-2.5">
                  <div className="text-[11px] font-semibold uppercase tracking-wider text-zinc-400 flex items-center gap-1.5">
                    <FileText className="w-3.5 h-3.5 text-amber-300" />
                    Included License &amp; Notice Files ({licenseAndPermDocs.length})
                  </div>
                  {licenseAndPermDocs.map((doc) => {
                    const meta = kindMeta(doc.kind);
                    return (
                      <article
                        key={doc.relativePath}
                        className="rounded-xl border border-white/10 bg-black/30 overflow-hidden"
                      >
                        <div className="px-3.5 py-2 border-b border-white/[0.08] flex items-center justify-between gap-2 bg-white/[0.02]">
                          <div className="flex items-center gap-2 min-w-0">
                            <span
                              className={
                                "px-1.5 py-0.5 rounded border text-[10px] font-semibold " +
                                meta.cls
                              }
                            >
                              {meta.label}
                            </span>
                            <span className="font-semibold text-zinc-100 truncate">
                              {doc.title}
                            </span>
                            <span className="text-[11px] font-mono text-zinc-500 truncate">
                              {doc.relativePath}
                            </span>
                          </div>
                          <button
                            type="button"
                            onClick={() => void copyContent(doc)}
                            className="inline-flex items-center gap-1 px-2 py-1 rounded border border-white/10 text-[11px] text-zinc-300 hover:bg-white/10 shrink-0"
                          >
                            {copiedPath === doc.relativePath ? (
                              <>
                                <Check className="w-3 h-3 text-emerald-300" /> Copied
                              </>
                            ) : (
                              <>
                                <Copy className="w-3 h-3" /> Copy
                              </>
                            )}
                          </button>
                        </div>
                        <pre className="p-3.5 text-[11.5px] leading-relaxed text-zinc-200 whitespace-pre-wrap break-words font-mono max-h-60 overflow-y-auto">
                          {doc.content}
                        </pre>
                      </article>
                    );
                  })}
                </section>
              )}

              {!licenseSummary &&
                !permissionsText &&
                !manifestPerms &&
                manifestExceptions.length === 0 &&
                !manifestLegal?.permissionsNotes &&
                licenseAndPermDocs.length === 0 && (
                  <div className="rounded-xl border border-white/10 bg-white/[0.02] p-5 text-center space-y-2.5">
                    <Sparkles className="w-5 h-5 text-amber-300 mx-auto" />
                    <p className="text-zinc-200 font-medium">
                      No embedded license text was found in this mod&apos;s description or folder.
                    </p>
                    <p className="text-zinc-400 max-w-md mx-auto">
                      Nexus Mods keeps its structured &ldquo;Permissions and credits&rdquo; checklist directly on the mod page. Use the button above to jump straight to it inside Sync&apos;s browser.
                    </p>
                  </div>
                )}
            </>
          )}

          {tab === "credits" && (
            <>
              {manifestCredits.length > 0 && (
                <section className="rounded-xl border border-white/10 bg-white/[0.025] p-4 space-y-2">
                  <div className="text-[11px] font-semibold uppercase tracking-wider text-amber-300 flex items-center gap-1.5">
                    <Users className="w-3.5 h-3.5" />
                    Bundled Credits &amp; Attributions ({manifestCredits.length})
                  </div>
                  <div className="divide-y divide-white/[0.07]">
                    {manifestCredits.map((c, idx) => (
                      <div
                        key={`${c.name}-${idx}`}
                        className="py-2 first:pt-0.5 last:pb-0.5 flex items-center justify-between gap-2"
                      >
                        <div className="min-w-0">
                          <div className="font-semibold text-zinc-100">
                            {c.name}
                            {c.role && (
                              <span className="font-normal text-zinc-400"> · {c.role}</span>
                            )}
                          </div>
                          {c.license && (
                            <span className="inline-block mt-0.5 px-1.5 py-0.2 rounded bg-white/10 text-[10px] font-mono text-amber-200">
                              {c.license}
                            </span>
                          )}
                        </div>
                        {c.url && (
                          <button
                            type="button"
                            onClick={() => void openLink(c.url!)}
                            className="inline-flex items-center gap-1 rounded-md border border-white/10 bg-white/[0.04] hover:bg-white/[0.1] px-2 py-1 text-[11px] text-sky-300 shrink-0"
                          >
                            Source <ExternalLink className="w-3 h-3" />
                          </button>
                        )}
                      </div>
                    ))}
                  </div>
                </section>
              )}

              {creditsText && (
                <section className="rounded-xl border border-white/10 bg-white/[0.025] p-4 space-y-1.5">
                  <div className="text-[11px] font-semibold uppercase tracking-wider text-sky-300 flex items-center gap-1.5">
                    <Users className="w-3.5 h-3.5" />
                    Credits &amp; Acknowledgements (From Source Page)
                  </div>
                  <RichDescription compact text={creditsText} className="text-zinc-200" />
                </section>
              )}

              {usageText && (
                <section className="rounded-xl border border-white/10 bg-white/[0.025] p-4 space-y-1.5">
                  <div className="text-[11px] font-semibold uppercase tracking-wider text-purple-300 flex items-center gap-1.5">
                    <FileText className="w-3.5 h-3.5" />
                    Usage Guidelines (From Source Page)
                  </div>
                  <RichDescription compact text={usageText} className="text-zinc-200" />
                </section>
              )}

              {creditDocs.map((doc) => {
                const meta = kindMeta(doc.kind);
                return (
                  <article
                    key={doc.relativePath}
                    className="rounded-xl border border-white/10 bg-black/30 overflow-hidden"
                  >
                    <div className="px-3.5 py-2 border-b border-white/[0.08] flex items-center justify-between gap-2 bg-white/[0.02]">
                      <div className="flex items-center gap-2 min-w-0">
                        <span
                          className={
                            "px-1.5 py-0.5 rounded border text-[10px] font-semibold " +
                            meta.cls
                          }
                        >
                          {meta.label}
                        </span>
                        <span className="font-semibold text-zinc-100 truncate">
                          {doc.title}
                        </span>
                        <span className="text-[11px] font-mono text-zinc-500 truncate">
                          {doc.relativePath}
                        </span>
                      </div>
                      <button
                        type="button"
                        onClick={() => void copyContent(doc)}
                        className="inline-flex items-center gap-1 px-2 py-1 rounded border border-white/10 text-[11px] text-zinc-300 hover:bg-white/10 shrink-0"
                      >
                        {copiedPath === doc.relativePath ? (
                          <>
                            <Check className="w-3 h-3 text-emerald-300" /> Copied
                          </>
                        ) : (
                          <>
                            <Copy className="w-3 h-3" /> Copy
                          </>
                        )}
                      </button>
                    </div>
                    <pre className="p-3.5 text-[11.5px] leading-relaxed text-zinc-200 whitespace-pre-wrap break-words font-mono max-h-72 overflow-y-auto">
                      {doc.content}
                    </pre>
                  </article>
                );
              })}

              {!hasCreditsSection && (
                <div className="rounded-xl border border-white/10 bg-white/[0.02] p-5 text-center space-y-2">
                  <Users className="w-5 h-5 text-zinc-500 mx-auto" />
                  <p className="text-zinc-300">
                    No separate credits or usage files were detected for this mod.
                  </p>
                  <p className="text-zinc-500">
                    Files named <span className="font-mono">CREDITS.*</span>,{" "}
                    <span className="font-mono">USAGE.*</span>,{" "}
                    <span className="font-mono">ATTRIBUTION.*</span>, or{" "}
                    <span className="font-mono">PERMISSIONS.*</span> appear here automatically.
                  </p>
                </div>
              )}
            </>
          )}

          {tab === "files" && (
            <>
              {legalDocs.length === 0 ? (
                <div className="rounded-xl border border-white/10 bg-white/[0.02] p-6 text-center space-y-2">
                  <ScrollText className="w-5 h-5 text-zinc-500 mx-auto" />
                  <p className="text-zinc-300 font-medium">
                    No bundled license, credits, or usage files found locally.
                  </p>
                  <p className="text-zinc-500">
                    When a mod includes files matching{" "}
                    <span className="font-mono">license*</span>,{" "}
                    <span className="font-mono">credits*</span>,{" "}
                    <span className="font-mono">usage*</span>,{" "}
                    <span className="font-mono">permissions*</span>, or{" "}
                    <span className="font-mono">notice*</span>, Sync discovers and formats them here automatically.
                  </p>
                </div>
              ) : (
                <div className="space-y-3">
                  <div className="flex flex-wrap gap-1.5">
                    {legalDocs.map((doc, idx) => {
                      const active = idx === selectedDocIndex;
                      const meta = kindMeta(doc.kind);
                      return (
                        <button
                          key={doc.relativePath}
                          type="button"
                          onClick={() => setSelectedDocIndex(idx)}
                          className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border text-xs transition-colors ${
                            active
                              ? "border-amber-400 bg-amber-500/15 text-amber-100"
                              : "border-white/10 bg-white/[0.03] text-zinc-300 hover:border-white/25"
                          }`}
                        >
                          <span
                            className={
                              "px-1.5 py-0.5 rounded border text-[9px] font-semibold " +
                              meta.cls
                            }
                          >
                            {meta.label}
                          </span>
                          <span className="font-mono text-[11px]">
                            {doc.relativePath}
                          </span>
                        </button>
                      );
                    })}
                  </div>

                  {activeDoc && (
                    <div className="rounded-xl border border-white/10 bg-black/35 overflow-hidden">
                      <div className="px-4 py-2.5 border-b border-white/[0.08] flex items-center justify-between gap-2 bg-white/[0.02]">
                        <div className="min-w-0">
                          <div className="font-semibold text-zinc-100 truncate">
                            {activeDoc.title}
                          </div>
                          <div className="text-[11px] font-mono text-zinc-500 truncate">
                            {activeDoc.relativePath}
                            {activeDoc.truncated ? " · truncated at 64 KB" : ""}
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={() => void copyContent(activeDoc)}
                          className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border border-white/10 text-xs text-zinc-200 hover:bg-white/10 shrink-0"
                        >
                          {copiedPath === activeDoc.relativePath ? (
                            <>
                              <Check className="w-3.5 h-3.5 text-emerald-300" /> Copied
                            </>
                          ) : (
                            <>
                              <Copy className="w-3.5 h-3.5" /> Copy text
                            </>
                          )}
                        </button>
                      </div>
                      <pre className="p-4 text-[12px] leading-relaxed text-zinc-200 whitespace-pre-wrap break-words font-mono max-h-[44vh] overflow-y-auto">
                        {activeDoc.content}
                      </pre>
                    </div>
                  )}
                </div>
              )}
            </>
          )}
        </div>

        {/* Footer */}
        <div className="px-6 py-3 border-t border-white/10 bg-black/25 flex flex-wrap items-center justify-between gap-2 text-[11px] text-zinc-400">
          <span>
            Source links open directly to the mod&apos;s official page (Nexus Mods opens straight to Permissions &amp; Credits in Sync&apos;s browser).
          </span>
          <button
            type="button"
            onClick={onClose}
            className="px-3.5 py-1.5 rounded-lg bg-white/10 hover:bg-white/15 text-zinc-100 font-medium transition-colors"
          >
            Done
          </button>
        </div>
      </div>
    </dialog>,
    document.body
  );
}
