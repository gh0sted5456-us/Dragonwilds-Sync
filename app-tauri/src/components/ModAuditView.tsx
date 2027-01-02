import { useEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { open, save } from "@tauri-apps/plugin-dialog";
import {
  AlertOctagon,
  AlertTriangle,
  ArrowLeftRight,
  Binary,
  Check,
  Copy,
  Cpu,
  Database,
  Download,
  ExternalLink,
  FileArchive,
  FileCode2,
  FileDiff,
  Flag,
  FolderOpen,
  Globe,
  Link2,
  Loader2,
  Mail,
  MessageSquare,
  Scale,
  Search,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  UploadCloud,
  X,
} from "lucide-react";
import { formatBytes } from "../lib/tauri";
import { openLink } from "../lib/providerLinks";
import { safeStorageGet, safeStorageSet } from "../lib/storage";
import type { ModRecord } from "../types";
import {
  buildAuthorDmDestinations,
  detectReportProviders,
  formatAuthorOutreachMessage,
  type ReportCategoryId,
  type ReportModContext,
  type ReportProvider,
} from "../lib/reportMod";
import { ReportModModal } from "./ReportModModal";

export interface ModAuditTarget {
  path: string;
  label: string;
  author?: string | null;
  version?: string | null;
  reportContext?: ReportModContext | null;
}

interface AuditSideSummary {
  label: string;
  sourcePath: string;
  sourceKind: string;
  modId: string | null;
  displayName: string | null;
  author: string | null;
  version: string | null;
  totalFiles: number;
  totalBytes: number;
  overallSha256: string;
  pakCount: number;
  blueprintCount: number;
  unrealAssetCount: number;
  saveRecordCount: number;
  scriptCount: number;
  licenseFiles: string[];
  contentRoots: string[];
}

interface AuditFileMatch {
  leftPath: string;
  rightPath: string;
  sha256: string;
  sizeBytes: number;
  renamed: boolean;
  category: string;
}

interface AuditSaveRecordMatch {
  kind: string;
  recordId: string;
  exactPayloadMatch: boolean;
}

interface AuditBlueprintMatch {
  symbol: string;
  kind: string;
  source: string;
}

interface AuditScriptMatch {
  leftPath: string;
  rightPath: string;
  similarityPct: number;
  sharedShingles: number;
  exactNormalized: boolean;
}

interface AuditCategoryScore {
  id: string;
  label: string;
  applicable: boolean;
  similarityPct: number;
  containmentPct: number;
  jaccardPct: number;
  matchedCount: number;
  leftCount: number;
  rightCount: number;
  summary: string;
}

interface AuditRedFlag {
  severity: "critical" | "high" | "medium" | string;
  code: string;
  title: string;
  detail: string;
}

interface AuditLicenseComparison {
  leftLicenses: string[];
  rightLicenses: string[];
  missingFromLeft: string[];
  identicalLicenses: string[];
  modifiedLicenses: string[];
}

interface AuditPublishedDoc {
  url: string;
  provider: string;
  title: string;
  author: string | null;
  summary: string;
  plainTextPreview: string;
  wordCount: number;
  themes: string[];
}

interface AuditDesignIntentComparison {
  left: AuditPublishedDoc;
  right: AuditPublishedDoc;
  intentSimilarityPct: number;
  keywordSimilarityPct: number;
  phraseSimilarityPct: number;
  sharedThemes: string[];
  leftOnlyThemes: string[];
  rightOnlyThemes: string[];
  sharedKeywords: string[];
  sharedPhrases: string[];
  copiedSentences: string[];
  assessment: string;
}

interface ModAuditReport {
  auditedAt: string;
  left: AuditSideSummary;
  right: AuditSideSummary;
  similarityScore: number;
  containmentScore: number;
  jaccardScore: number;
  verdictTier: "none" | "low" | "moderate" | "high" | "very_high" | "critical" | string;
  verdictLabel: string;
  verdictSummary: string;
  categories: AuditCategoryScore[];
  redFlags: AuditRedFlag[];
  exactFileMatches: AuditFileMatch[];
  saveRecordMatches: AuditSaveRecordMatch[];
  blueprintMatches: AuditBlueprintMatch[];
  scriptMatches: AuditScriptMatch[];
  binaryChunksMatched: number;
  binaryChunksLeft: number;
  binaryChunksRight: number;
  licenseComparison: AuditLicenseComparison;
  markdownReport: string;
}

interface InstalledDiskMod {
  name: string;
  lane: string;
  version: string | null;
  path: string;
  enabled: boolean | null;
  author?: string | null;
  project?: number | null;
  page?: string | null;
}

interface PickableMod {
  key: string;
  label: string;
  sub: string;
  path: string;
  author?: string | null;
  version?: string | null;
  reportContext?: ReportModContext | null;
}

type AuditTab = "overview" | "blueprints" | "saves" | "files" | "scripts" | "licenses";

interface ModAuditViewProps {
  initialTarget: ModAuditTarget | null;
  allMods: ModRecord[];
  drop?: string[];
  consume?: (paths: string[]) => void;
}

function filename(path: string): string {
  return path.split(/[\\/]/).pop() || path;
}

function tierVisual(tier: string): {
  ring: string;
  badge: string;
  bar: string;
  text: string;
} {
  switch (tier) {
    case "critical":
      return {
        ring: "border-rose-500/50 bg-rose-500/10",
        badge: "bg-rose-500/20 text-rose-200 border-rose-400/40",
        bar: "bg-rose-500",
        text: "text-rose-300",
      };
    case "very_high":
      return {
        ring: "border-rose-400/40 bg-rose-500/[0.08]",
        badge: "bg-rose-500/15 text-rose-200 border-rose-400/35",
        bar: "bg-rose-400",
        text: "text-rose-300",
      };
    case "high":
      return {
        ring: "border-orange-400/40 bg-orange-500/[0.08]",
        badge: "bg-orange-500/15 text-orange-200 border-orange-400/35",
        bar: "bg-orange-400",
        text: "text-orange-300",
      };
    case "moderate":
      return {
        ring: "border-amber-400/40 bg-amber-500/[0.08]",
        badge: "bg-amber-500/15 text-amber-200 border-amber-400/35",
        bar: "bg-amber-400",
        text: "text-amber-300",
      };
    case "low":
      return {
        ring: "border-sky-400/35 bg-sky-500/[0.07]",
        badge: "bg-sky-500/15 text-sky-200 border-sky-400/35",
        bar: "bg-sky-400",
        text: "text-sky-300",
      };
    default:
      return {
        ring: "border-emerald-400/35 bg-emerald-500/[0.07]",
        badge: "bg-emerald-500/15 text-emerald-200 border-emerald-400/35",
        bar: "bg-emerald-400",
        text: "text-emerald-300",
      };
  }
}

const btn =
  "inline-flex items-center justify-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-medium border border-white/10 bg-white/[0.04] hover:bg-white/[0.09] text-zinc-200 disabled:opacity-40 transition-colors";

function SimilarityRadarSvg({
  axes,
}: {
  axes: Array<{ label: string; value: number; applicable: boolean }>;
}) {
  const n = Math.max(3, axes.length);
  const cx = 130;
  const cy = 112;
  const r = 74;
  const point = (idx: number, pct: number) => {
    const angle = (Math.PI * 2 * idx) / n - Math.PI / 2;
    const rad = (r * Math.max(4, Math.min(100, pct))) / 100;
    return [cx + rad * Math.cos(angle), cy + rad * Math.sin(angle)] as const;
  };
  const ring = (pct: number) =>
    axes
      .map((_, i) => {
        const [x, y] = point(i, pct);
        return `${x.toFixed(1)},${y.toFixed(1)}`;
      })
      .join(" ");
  const dataPoly = axes
    .map((a, i) => {
      const [x, y] = point(i, a.applicable ? a.value : 0);
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(" ");

  return (
    <svg viewBox="0 0 260 228" className="w-full max-w-[260px] h-auto mx-auto select-none" role="img" aria-label="Similarity radar chart">
      {[25, 50, 75, 100].map((pct) => (
        <polygon
          key={pct}
          points={ring(pct)}
          fill="none"
          stroke="rgba(255,255,255,0.10)"
          strokeWidth={pct === 100 ? "1.1" : "0.75"}
          strokeDasharray={pct === 50 ? "3 2" : undefined}
        />
      ))}
      {axes.map((a, i) => {
        const [x2, y2] = point(i, 100);
        const [lx, ly] = point(i, 124);
        return (
          <g key={a.label}>
            <line x1={cx} y1={cy} x2={x2} y2={y2} stroke="rgba(255,255,255,0.12)" strokeWidth="0.8" />
            <text
              x={lx}
              y={ly}
              textAnchor={Math.abs(lx - cx) < 12 ? "middle" : lx > cx ? "start" : "end"}
              dominantBaseline="middle"
              fill={a.applicable ? "#d4d4d8" : "#71717a"}
              fontSize="9.5"
              fontWeight="600"
            >
              {a.label}
            </text>
          </g>
        );
      })}
      <polygon
        points={dataPoly}
        fill="rgba(251, 191, 36, 0.24)"
        stroke="#fbbf24"
        strokeWidth="2"
        strokeLinejoin="round"
      />
      {axes.map((a, i) => {
        if (!a.applicable) return null;
        const [px, py] = point(i, a.value);
        return (
          <circle
            key={`dot-${a.label}`}
            cx={px}
            cy={py}
            r="3.2"
            fill={a.value >= 75 ? "#fb7185" : a.value >= 40 ? "#fbbf24" : "#34d399"}
            stroke="#09090b"
            strokeWidth="1.2"
          />
        );
      })}
    </svg>
  );
}

function OverlapVennSvg({
  leftOnly,
  shared,
  rightOnly,
  leftName,
  rightName,
}: {
  leftOnly: number;
  shared: number;
  rightOnly: number;
  leftName: string;
  rightName: string;
}) {
  const total = Math.max(1, leftOnly + shared + rightOnly);
  const ratio = shared / total;
  const offset = 46 - Math.round(ratio * 28);
  const lx = 130 - offset;
  const rx = 130 + offset;
  return (
    <svg viewBox="0 0 260 176" className="w-full max-w-[260px] h-auto mx-auto select-none" role="img" aria-label="Overlapping items Venn diagram">
      <circle cx={lx} cy={84} r={54} fill="rgba(251, 191, 36, 0.18)" stroke="rgba(251, 191, 36, 0.7)" strokeWidth="1.6" />
      <circle cx={rx} cy={84} r={54} fill="rgba(56, 189, 248, 0.18)" stroke="rgba(56, 189, 248, 0.7)" strokeWidth="1.6" />
      <text x={lx - 18} y={81} textAnchor="middle" fill="#fde68a" fontSize="15" fontWeight="700" fontFamily="monospace">
        {leftOnly}
      </text>
      <text x={lx - 18} y={96} textAnchor="middle" fill="#a1a1aa" fontSize="8.5">
        Left only
      </text>
      <text x={130} y={81} textAnchor="middle" fill={shared > 0 ? "#fda4af" : "#6ee7b7"} fontSize="16" fontWeight="800" fontFamily="monospace">
        {shared}
      </text>
      <text x={130} y={96} textAnchor="middle" fill="#e4e4e7" fontSize="8.5" fontWeight="600">
        Overlap
      </text>
      <text x={rx + 18} y={81} textAnchor="middle" fill="#bae6fd" fontSize="15" fontWeight="700" fontFamily="monospace">
        {rightOnly}
      </text>
      <text x={rx + 18} y={96} textAnchor="middle" fill="#a1a1aa" fontSize="8.5">
        Right only
      </text>
      <text x={lx - 12} y={156} textAnchor="middle" fill="#fbbf24" fontSize="9.5" fontWeight="600">
        {leftName.slice(0, 18)}
      </text>
      <text x={rx + 12} y={156} textAnchor="middle" fill="#38bdf8" fontSize="9.5" fontWeight="600">
        {rightName.slice(0, 18)}
      </text>
    </svg>
  );
}

export function ModAuditView({
  initialTarget,
  allMods,
  drop,
  consume,
}: ModAuditViewProps) {
  const [left, setLeft] = useState<ModAuditTarget | null>(initialTarget);
  const [right, setRight] = useState<ModAuditTarget | null>(null);
  const [leftUrl, setLeftUrl] = useState<string>(initialTarget?.reportContext?.pageUrl || initialTarget?.reportContext?.nexusUrl || "");
  const [rightUrl, setRightUrl] = useState<string>("");
  const [intentComparison, setIntentComparison] = useState<AuditDesignIntentComparison | null>(null);
  const [intentBusy, setIntentBusy] = useState(false);
  const [intentError, setIntentError] = useState("");
  const [leftPreview, setLeftPreview] = useState<AuditSideSummary | null>(null);
  const [rightPreview, setRightPreview] = useState<AuditSideSummary | null>(null);
  const [report, setReport] = useState<ModAuditReport | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [tab, setTab] = useState<AuditTab>("overview");
  const [filter, setFilter] = useState("");
  const [copied, setCopied] = useState(false);
  const [exportedPath, setExportedPath] = useState("");
  const [installedDisk, setInstalledDisk] = useState<InstalledDiskMod[]>([]);
  const [pickerSide, setPickerSide] = useState<"left" | "right" | null>(null);
  const [pickerQuery, setPickerQuery] = useState("");
  const [reportModalOpen, setReportModalOpen] = useState(false);
  const [reportModalProvider, setReportModalProvider] = useState<ReportProvider | undefined>(undefined);
  const [alertThreshold, setAlertThreshold] = useState<number>(() => {
    const saved = Number(safeStorageGet("sync.audit.threshold") || "40");
    return Number.isFinite(saved) && saved >= 10 && saved <= 95 ? saved : 40;
  });
  const [dmComposerOpen, setDmComposerOpen] = useState(false);
  const [dmDraft, setDmDraft] = useState("");
  const [dmCopied, setDmCopied] = useState(false);
  const seq = useRef(0);

  // Sync incoming right-click target onto the Left ("Mod Under Audit") slot
  useEffect(() => {
    if (!initialTarget) return;
    setLeft(initialTarget);
    setLeftUrl(
      initialTarget.reportContext?.pageUrl ||
        initialTarget.reportContext?.nexusUrl ||
        initialTarget.reportContext?.curseforgeUrl ||
        ""
    );
    setReport(null);
    setIntentComparison(null);
    setError("");
    setExportedPath("");
  }, [initialTarget]);

  // Handle native Tauri drag-and-drop paths when on Author -> Mod Audit (supports dropping 2 ZIPs at once!)
  useEffect(() => {
    if (!drop?.length) return;
    if (drop.length >= 2) {
      setLeft({ path: drop[0], label: filename(drop[0]) });
      setRight({ path: drop[1], label: filename(drop[1]) });
    } else {
      const first = drop[0];
      const target: ModAuditTarget = { path: first, label: filename(first) };
      if (!left) {
        setLeft(target);
      } else {
        setRight(target);
      }
    }
    setReport(null);
    setError("");
    consume?.(drop);
  }, [drop]);

  // Load installed game-folder mods so users can pick any installed or library mod on either side
  useEffect(() => {
    let cancelled = false;
    invoke<InstalledDiskMod[]>("installed_mods")
      .then((res) => {
        if (!cancelled && Array.isArray(res)) {
          setInstalledDisk(res);
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  const pickableMods = useMemo<PickableMod[]>(() => {
    const out: PickableMod[] = [];
    const seen = new Set<string>();
    for (const m of installedDisk) {
      if (!m.path) continue;
      const k = m.path.toLowerCase();
      if (seen.has(k)) continue;
      seen.add(k);
      out.push({
        key: "disk:" + k,
        label: m.name,
        sub: [m.lane, m.version ? `v${m.version}` : null, "Installed"]
          .filter(Boolean)
          .join(" · "),
        path: m.path,
        author: m.author ?? null,
        version: m.version ?? null,
        reportContext: {
          modName: m.name,
          author: m.author ?? null,
          version: m.version ?? null,
          nexusModId: m.project && m.project > 0 ? m.project : null,
          nexusUrl:
            m.project && m.project > 0
              ? `https://www.nexusmods.com/runescapedragonwilds/mods/${m.project}`
              : null,
          curseforgeModId: m.project && m.project < 0 ? -m.project : null,
          curseforgeUrl: m.project && m.project < 0 ? m.page || null : null,
          pageUrl: m.page || null,
        },
      });
    }
    for (const m of allMods) {
      if (!m.stagingPath) continue;
      const k = m.stagingPath.toLowerCase();
      if (seen.has(k)) continue;
      seen.add(k);
      out.push({
        key: "lib:" + m.id,
        label: m.name,
        sub: [m.lane, m.version ? `v${m.version}` : null, "Library"]
          .filter(Boolean)
          .join(" · "),
        path: m.stagingPath,
        author: m.author || null,
        version: m.version || null,
        reportContext: {
          modName: m.name,
          author: m.author || null,
          version: m.version || null,
          nexusModId: m.nexusModId && m.nexusModId > 0 ? m.nexusModId : null,
          nexusUrl:
            m.nexusModId && m.nexusModId > 0
              ? `https://www.nexusmods.com/runescapedragonwilds/mods/${m.nexusModId}`
              : m.nexusUrl,
          curseforgeModId: m.nexusModId && m.nexusModId < 0 ? -m.nexusModId : null,
          curseforgeUrl: m.nexusModId && m.nexusModId < 0 ? m.nexusUrl : null,
          pageUrl: m.nexusUrl || null,
        },
      });
    }
    return out.sort((a, b) => a.label.localeCompare(b.label));
  }, [installedDisk, allMods]);

  // Quick preview of individual side when loaded before comparison
  useEffect(() => {
    if (!left) {
      setLeftPreview(null);
      return;
    }
    let cancelled = false;
    invoke<AuditSideSummary>("inspect_mod_audit_side", {
      path: left.path,
      label: left.label,
    })
      .then((res) => {
        if (!cancelled) setLeftPreview(res);
      })
      .catch(() => {
        if (!cancelled) setLeftPreview(null);
      });
    return () => {
      cancelled = true;
    };
  }, [left?.path]);

  useEffect(() => {
    if (!right) {
      setRightPreview(null);
      return;
    }
    let cancelled = false;
    invoke<AuditSideSummary>("inspect_mod_audit_side", {
      path: right.path,
      label: right.label,
    })
      .then((res) => {
        if (!cancelled) setRightPreview(res);
      })
      .catch(() => {
        if (!cancelled) setRightPreview(null);
      });
    return () => {
      cancelled = true;
    };
  }, [right?.path]);

  async function runIntentComparison(lUrl = leftUrl, rUrl = rightUrl) {
    if (!lUrl.trim() || !rUrl.trim()) return;
    setIntentBusy(true);
    setIntentError("");
    try {
      const res = await invoke<AuditDesignIntentComparison>("compare_mod_descriptions", {
        leftUrl: lUrl.trim(),
        rightUrl: rUrl.trim(),
      });
      setIntentComparison(res);
    } catch (e) {
      setIntentError(String(e));
      setIntentComparison(null);
    } finally {
      setIntentBusy(false);
    }
  }

  async function runAudit(l = left, r = right) {
    if (leftUrl.trim() && rightUrl.trim()) {
      void runIntentComparison(leftUrl, rightUrl);
    }
    if (!l || !r) return;
    const req = ++seq.current;
    setBusy(true);
    setError("");
    setExportedPath("");
    setTab("overview");
    setFilter("");
    try {
      const res = await invoke<ModAuditReport>("run_mod_audit", {
        leftPath: l.path,
        rightPath: r.path,
        leftLabel: l.label,
        rightLabel: r.label,
      });
      if (req !== seq.current) return;
      setReport(res);
      setLeftPreview(res.left);
      setRightPreview(res.right);
    } catch (e) {
      if (req === seq.current) setError(String(e));
    } finally {
      if (req === seq.current) setBusy(false);
    }
  }

  // Auto-run audit whenever both sides are present and changed
  useEffect(() => {
    if (left && right) {
      void runAudit(left, right);
    }
  }, [left?.path, right?.path]);

  async function browseSide(side: "left" | "right", mode: "archive" | "folder") {
    const picked = await open(
      mode === "folder"
        ? { directory: true, multiple: false, title: "Select mod folder to audit" }
        : {
            multiple: false,
            title: "Select mod archive or PAK file",
            filters: [
              {
                name: "Mod Archives & PAKs",
                extensions: ["zip", "7z", "rar", "pak", "utoc", "ucas"],
              },
            ],
          }
    );
    if (typeof picked !== "string") return;
    const target: ModAuditTarget = { path: picked, label: filename(picked) };
    if (side === "left") setLeft(target);
    else setRight(target);
  }

  function swapSides() {
    const nextL = right;
    const nextR = left;
    const nextLUrl = rightUrl;
    const nextRUrl = leftUrl;
    setLeft(nextL);
    setRight(nextR);
    setLeftUrl(nextLUrl);
    setRightUrl(nextRUrl);
  }

  function buildFullMarkdownReport(): string {
    const parts: string[] = [];
    if (report) parts.push(report.markdownReport);
    if (intentComparison) {
      parts.push(
        [
          "## Published Description & Design Intent Comparison",
          `- **Design Intent Similarity:** ${intentComparison.intentSimilarityPct}% (Keywords ${intentComparison.keywordSimilarityPct}%, Phrases ${intentComparison.phraseSimilarityPct}%)`,
          `- **Left Page:** ${intentComparison.left.title} (${intentComparison.left.url})`,
          `- **Right Page:** ${intentComparison.right.title} (${intentComparison.right.url})`,
          `- **Assessment:** ${intentComparison.assessment}`,
          intentComparison.sharedThemes.length
            ? `- **Shared Design Themes:** ${intentComparison.sharedThemes.join(", ")}`
            : null,
          intentComparison.sharedKeywords.length
            ? `- **Shared Keywords:** ${intentComparison.sharedKeywords.join(", ")}`
            : null,
          intentComparison.copiedSentences.length
            ? `- **Matching Description Sentences (${intentComparison.copiedSentences.length}):**\n${intentComparison.copiedSentences.map((s) => `  - "${s}"`).join("\n")}`
            : null,
        ]
          .filter(Boolean)
          .join("\n")
      );
    }
    return parts.join("\n\n");
  }

  async function copyMarkdown() {
    const md = buildFullMarkdownReport();
    if (!md) return;
    try {
      await navigator.clipboard.writeText(md);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch (e) {
      setError(String(e));
    }
  }

  async function exportDossier(format: "md" | "json") {
    if (!report && !intentComparison) return;
    const lName = report?.left.displayName || report?.left.label || intentComparison?.left.title || "Left";
    const rName = report?.right.displayName || report?.right.label || intentComparison?.right.title || "Right";
    const safeName = `${lName.replace(/[^a-z0-9_-]+/gi, "_")}_vs_${rName.replace(/[^a-z0-9_-]+/gi, "_")}`.slice(
      0,
      72
    );
    const dest = await save({
      title: "Export Mod Audit Report",
      defaultPath: `ModAudit_${safeName}.${format}`,
      filters: [
        format === "json"
          ? { name: "JSON Forensic Dossier", extensions: ["json"] }
          : { name: "Markdown / Text Report", extensions: ["md", "txt"] },
      ],
    });
    if (!dest) return;
    try {
      const content =
        format === "json"
          ? JSON.stringify({ report, designIntent: intentComparison }, null, 2)
          : buildFullMarkdownReport();
      const saved = await invoke<string>("export_mod_audit_report", {
        destPath: dest,
        content,
      });
      setExportedPath(saved);
    } catch (e) {
      setError(String(e));
    }
  }

  const reportContext: ReportModContext | null = useMemo(() => {
    if (!report) return null;
    if (left?.reportContext) {
      return {
        ...left.reportContext,
        author: left.reportContext.author || report.left.author || null,
        version: left.reportContext.version || report.left.version || null,
      };
    }
    return {
      modName: report.left.displayName || report.left.label,
      author: report.left.author || left?.author || null,
      version: report.left.version || left?.version || null,
    };
  }, [report, left]);

  const suggestedReportCategory: ReportCategoryId = useMemo(() => {
    if (!report) return "copyright";
    const strippedLicenseOnly =
      report.redFlags.some((f) => f.code === "stripped_license") &&
      report.similarityScore < 50;
    return strippedLicenseOnly ? "permissions" : "copyright";
  }, [report]);

  const detectedStorefronts = useMemo(
    () => (reportContext ? detectReportProviders(reportContext) : []),
    [reportContext]
  );

  const authorDmDestinations = useMemo(
    () => (reportContext ? buildAuthorDmDestinations(reportContext) : []),
    [reportContext]
  );

  const isAboveThreshold = Boolean(
    report &&
      (report.similarityScore >= alertThreshold ||
        report.redFlags.some((f) => f.severity === "critical"))
  );

  // Refresh default DM message whenever a new audit report completes
  useEffect(() => {
    if (!report) {
      setDmDraft("");
      setDmComposerOpen(false);
      return;
    }
    setDmDraft(
      formatAuthorOutreachMessage({
        auditedModName: report.left.displayName || report.left.label,
        referenceModName: report.right.displayName || report.right.label,
        author: reportContext?.author ?? report.left.author,
        similarityScore: report.similarityScore,
        containmentScore: report.containmentScore,
        exactFilesCount: report.exactFileMatches.length,
        blueprintMatchesCount: report.blueprintMatches.length,
        saveMatchesCount: report.saveRecordMatches.length,
        missingLicenses: report.licenseComparison.missingFromLeft,
      })
    );
  }, [report, reportContext?.author]);

  const updateThreshold = (next: number) => {
    setAlertThreshold(next);
    safeStorageSet("sync.audit.threshold", String(next));
  };

  const openReportForStorefront = (prov?: ReportProvider) => {
    setReportModalProvider(prov ?? detectedStorefronts[0]);
    setReportModalOpen(true);
  };

  const copyAndOpenDm = async (url: string) => {
    if (dmDraft.trim()) {
      await navigator.clipboard.writeText(dmDraft.trim()).catch(() => {});
      setDmCopied(true);
      window.setTimeout(() => setDmCopied(false), 2600);
    }
    await openLink(url);
  };

  const filteredPickable = useMemo(() => {
    const q = pickerQuery.trim().toLowerCase();
    if (!q) return pickableMods;
    return pickableMods.filter(
      (m) =>
        m.label.toLowerCase().includes(q) ||
        m.sub.toLowerCase().includes(q) ||
        (m.author || "").toLowerCase().includes(q)
    );
  }, [pickableMods, pickerQuery]);

  const q = filter.trim().toLowerCase();
  const vis = report ? tierVisual(report.verdictTier) : null;

  function renderSideCard(
    side: "left" | "right",
    target: ModAuditTarget | null,
    preview: AuditSideSummary | null
  ) {
    const isLeft = side === "left";
    return (
      <div
        className={`rounded-xl border p-4 space-y-3 transition-colors ${
          target
            ? isLeft
              ? "border-amber-400/35 bg-zinc-900/75"
              : "border-sky-400/35 bg-zinc-900/75"
            : "border-dashed border-white/15 bg-white/[0.02]"
        }`}
      >
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <span
              className={`inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wider ${
                isLeft
                  ? "bg-amber-400/15 text-amber-200 border border-amber-400/30"
                  : "bg-sky-400/15 text-sky-200 border border-sky-400/30"
              }`}
            >
              {isLeft ? "Left · Mod Under Audit" : "Right · Compare Against"}
            </span>
            <h3
              title={target?.path}
              className="text-sm font-semibold text-zinc-100 mt-1.5 truncate"
            >
              {preview?.displayName || target?.label || (isLeft ? "Select a mod to audit" : "Drop ZIP/7z/RAR or choose a mod")}
            </h3>
            {target && (
              <p className="text-[11px] font-mono text-zinc-500 truncate mt-0.5">
                {target.path}
              </p>
            )}
          </div>
          {target && (
            <button
              type="button"
              onClick={() => {
                if (isLeft) setLeft(null);
                else setRight(null);
                setReport(null);
              }}
              title="Clear side"
              className="p-1 rounded-md text-zinc-500 hover:text-zinc-200 hover:bg-white/10"
            >
              <X size={14} />
            </button>
          )}
        </div>

        {!target ? (
          <div className="rounded-lg border border-dashed border-white/10 bg-black/25 px-3 py-5 text-center space-y-1.5">
            <UploadCloud className="w-6 h-6 text-zinc-500 mx-auto" />
            <p className="text-xs text-zinc-300">
              {isLeft
                ? "Right-click any installed mod → Audit mod…, or pick a source below."
                : "Drag & drop a .zip, .7z, .rar, .pak, or folder anywhere on this page."}
            </p>
          </div>
        ) : preview ? (
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-1.5 text-[11px]">
            <div className="rounded-lg bg-black/30 px-2 py-1.5 border border-white/[0.05]">
              <span className="text-zinc-500 block text-[10px]">Files</span>
              <strong className="text-zinc-200 font-mono">
                {preview.totalFiles} · {formatBytes(preview.totalBytes)}
              </strong>
            </div>
            <div className="rounded-lg bg-black/30 px-2 py-1.5 border border-white/[0.05]">
              <span className="text-zinc-500 block text-[10px]">BPs &amp; Assets</span>
              <strong className="text-zinc-200 font-mono">
                {preview.blueprintCount} BP · {preview.unrealAssetCount} paths
              </strong>
            </div>
            <div className="rounded-lg bg-black/30 px-2 py-1.5 border border-white/[0.05]">
              <span className="text-zinc-500 block text-[10px]">Save Records</span>
              <strong className="text-zinc-200 font-mono">
                {preview.saveRecordCount} IDs
              </strong>
            </div>
            <div className="rounded-lg bg-black/30 px-2 py-1.5 border border-white/[0.05]">
              <span className="text-zinc-500 block text-[10px]">PAKs / Scripts</span>
              <strong className="text-zinc-200 font-mono">
                {preview.pakCount} PAK · {preview.scriptCount} code
              </strong>
            </div>
            {(preview.author || preview.modId || preview.version) && (
              <div className="col-span-2 sm:col-span-4 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[11px] text-zinc-400 pt-0.5">
                {preview.modId && (
                  <span>
                    ID: <code className="text-zinc-200">{preview.modId}</code>
                  </span>
                )}
                {preview.author && (
                  <span>
                    Author: <strong className="text-zinc-200">{preview.author}</strong>
                  </span>
                )}
                {preview.version && (
                  <span>
                    Version: <code className="text-zinc-200">{preview.version}</code>
                  </span>
                )}
                <span className="font-mono text-[10px] text-zinc-500">
                  SHA-256 {preview.overallSha256.slice(0, 12)}
                </span>
              </div>
            )}
          </div>
        ) : (
          <div className="flex items-center gap-2 text-xs text-zinc-400 py-2">
            <Loader2 size={13} className="animate-spin text-amber-300" />
            Scanning metadata, blueprints &amp; save records…
          </div>
        )}

        <div className="flex flex-wrap items-center gap-1.5 pt-1">
          <button
            type="button"
            className={btn}
            onClick={() => {
              setPickerSide(side);
              setPickerQuery("");
            }}
          >
            <Search size={13} /> Installed mod
          </button>
          <button
            type="button"
            className={btn}
            onClick={() => void browseSide(side, "archive")}
          >
            <FileArchive size={13} /> ZIP / 7z / RAR
          </button>
          <button
            type="button"
            className={btn}
            onClick={() => void browseSide(side, "folder")}
          >
            <FolderOpen size={13} /> Folder
          </button>
        </div>

        {/* Optional Published Page Link for Design-Intent Comparison */}
        <div className="flex items-center gap-1.5 pt-1 border-t border-white/[.06]">
          <Link2 size={12} className="text-zinc-500 shrink-0" />
          <input
            type="url"
            value={isLeft ? leftUrl : rightUrl}
            onChange={(e) => {
              if (isLeft) setLeftUrl(e.target.value);
              else setRightUrl(e.target.value);
            }}
            placeholder="Optional Nexus / CurseForge / GitHub link to compare design intent…"
            className="flex-1 min-w-0 h-7 rounded-md bg-black/35 border border-white/10 px-2 text-[11px] text-zinc-200 placeholder:text-zinc-500 focus:outline-none focus:border-amber-400/50"
          />
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-4 text-xs">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-base font-semibold text-zinc-100 flex items-center gap-2">
            <Scale className="w-4 h-4 text-amber-300" />
            Mod Audit &amp; Similarity Comparison
          </h2>
          <p className="text-xs text-zinc-400 mt-0.5">
            Full-house forensic comparison of save records, Unreal Blueprints, PAK/UCAS payloads, SHA-256 hashes, scripts, and licenses. Never runs mod code.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <label
            className="inline-flex items-center gap-1.5 rounded-lg border border-white/10 bg-black/30 px-2.5 py-1 text-[11px] text-zinc-400"
            title="Show storefront report & author DM escalation panel when similarity meets or exceeds this threshold"
          >
            <span>Alert threshold</span>
            <select
              value={alertThreshold}
              onChange={(e) => updateThreshold(Number(e.target.value))}
              className="bg-transparent text-amber-200 font-mono font-semibold focus:outline-none cursor-pointer"
            >
              {[25, 40, 50, 60, 75].map((pct) => (
                <option key={pct} value={pct} className="bg-zinc-950 text-zinc-100">
                  {pct}%
                </option>
              ))}
            </select>
          </label>
          <button
            type="button"
            disabled={!left && !right}
            onClick={swapSides}
            className={btn}
            title="Swap Left and Right sides"
          >
            <ArrowLeftRight size={13} /> Swap sides
          </button>
          <button
            type="button"
            disabled={!leftUrl.trim() || !rightUrl.trim() || intentBusy}
            onClick={() => void runIntentComparison()}
            className={btn}
            title="Fetch both published mod descriptions and compare overall design intent"
          >
            {intentBusy ? (
              <Loader2 size={13} className="animate-spin" />
            ) : (
              <Globe size={13} />
            )}
            Compare Links
          </button>
          <button
            type="button"
            disabled={(!left || !right) && (!leftUrl.trim() || !rightUrl.trim()) || busy}
            onClick={() => void runAudit()}
            className="inline-flex h-8 items-center justify-center gap-1.5 rounded-lg bg-amber-400 hover:bg-amber-300 text-zinc-950 font-semibold px-3.5 text-xs disabled:opacity-40 transition-colors whitespace-nowrap"
          >
            {busy ? (
              <>
                <Loader2 size={13} className="animate-spin" /> Auditing…
              </>
            ) : (
              <>
                <Scale size={13} /> Run full audit
              </>
            )}
          </button>
        </div>
      </div>

      {/* Friendly 2-ZIP Quick Drop Banner */}
      {(!left || !right) && (
        <div className="rounded-xl border border-dashed border-amber-400/35 bg-amber-400/[.05] px-4 py-3 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <UploadCloud className="w-5 h-5 text-amber-300 shrink-0" />
            <div>
              <div className="text-xs font-semibold text-amber-100">
                Quick Compare: Drag &amp; drop two ZIP / 7z / RAR files anywhere on this page
              </div>
              <div className="text-[11px] text-zinc-400">
                Sync automatically loads Left &amp; Right, runs the forensic comparison, visualizes overlapping items, and can compare published mod links for design intent.
              </div>
            </div>
          </div>
          <button
            type="button"
            className={btn}
            onClick={() => void browseSide(!left ? "left" : "right", "archive")}
          >
            <FileArchive size={13} /> Pick {!left ? "First" : "Second"} ZIP
          </button>
        </div>
      )}

      {/* Side-by-Side Comparison Inputs */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
        {renderSideCard("left", left, leftPreview)}
        {renderSideCard("right", right, rightPreview)}
      </div>

      {/* Installed Mod Picker Drawer */}
      {pickerSide && (
        <div className="rounded-xl border border-amber-400/35 bg-zinc-950/90 p-3.5 space-y-2.5">
          <div className="flex items-center justify-between gap-2">
            <span className="font-semibold text-amber-200">
              Choose an installed or library mod for{" "}
              {pickerSide === "left" ? "Left (Mod Under Audit)" : "Right (Compare Against)"}
            </span>
            <button
              type="button"
              onClick={() => setPickerSide(null)}
              className="text-zinc-400 hover:text-zinc-100"
            >
              <X size={15} />
            </button>
          </div>
          <input
            type="text"
            autoFocus
            value={pickerQuery}
            onChange={(e) => setPickerQuery(e.target.value)}
            placeholder="Filter by mod name, loader, or author…"
            className="w-full rounded-lg bg-black/40 border border-white/10 px-3 py-1.5 text-xs text-zinc-100 focus:outline-none focus:border-amber-400/60"
          />
          <div className="max-h-56 overflow-y-auto divide-y divide-white/[0.06]">
            {filteredPickable.length === 0 ? (
              <p className="py-4 text-center text-zinc-500">
                No matching installed mods found.
              </p>
            ) : (
              filteredPickable.map((m) => (
                <button
                  key={m.key}
                  type="button"
                  onClick={() => {
                    const target: ModAuditTarget = {
                      path: m.path,
                      label: m.label,
                      author: m.author,
                      version: m.version,
                      reportContext: m.reportContext,
                    };
                    if (pickerSide === "left") {
                      setLeft(target);
                      setLeftUrl(m.reportContext?.pageUrl || m.reportContext?.nexusUrl || m.reportContext?.curseforgeUrl || "");
                    } else {
                      setRight(target);
                      setRightUrl(m.reportContext?.pageUrl || m.reportContext?.nexusUrl || m.reportContext?.curseforgeUrl || "");
                    }
                    setPickerSide(null);
                  }}
                  className="w-full text-left py-2 px-2 hover:bg-white/[0.05] rounded flex items-center justify-between gap-3"
                >
                  <div className="min-w-0">
                    <div className="font-medium text-zinc-100 truncate">{m.label}</div>
                    <div className="text-[11px] text-zinc-400 truncate">
                      {m.sub}
                      {m.author ? ` · By ${m.author}` : ""}
                    </div>
                  </div>
                  <span className="shrink-0 text-[11px] text-amber-300 font-medium">
                    Select
                  </span>
                </button>
              ))
            )}
          </div>
        </div>
      )}

      {error && (
        <div
          role="alert"
          className="rounded-xl border border-rose-500/35 bg-rose-500/10 p-3 text-rose-200 flex items-center justify-between gap-2"
        >
          <span>{error}</span>
          <button type="button" onClick={() => setError("")} className="underline">
            Dismiss
          </button>
        </div>
      )}

      {/* Results Area */}
      {busy && !report && (
        <div className="rounded-xl border border-white/10 bg-zinc-900/50 p-10 text-center space-y-2">
          <Loader2 className="w-7 h-7 animate-spin text-amber-300 mx-auto" />
          <p className="text-sm font-medium text-zinc-200">
            Running full-house forensic audit…
          </p>
          <p className="text-xs text-zinc-400">
            Hashing files, scanning PAK/UCAS/UTOC containers, extracting Blueprints, save records, scripts, and licenses.
          </p>
        </div>
      )}

      {intentError && (
        <div
          role="alert"
          className="rounded-xl border border-amber-500/35 bg-amber-500/10 p-3 text-amber-200 flex items-center justify-between gap-2"
        >
          <span>Description comparison: {intentError}</span>
          <button type="button" onClick={() => setIntentError("")} className="underline">
            Dismiss
          </button>
        </div>
      )}

      {intentComparison && (
        <section className="rounded-2xl border border-violet-400/35 bg-violet-500/[.06] p-4 space-y-3">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="flex items-center gap-3">
              <div className="flex flex-col items-center justify-center rounded-xl border border-violet-400/35 bg-black/40 px-3.5 py-2 min-w-[84px]">
                <span className="text-xl font-bold font-mono text-violet-200 leading-none">
                  {intentComparison.intentSimilarityPct}%
                </span>
                <span className="text-[9.5px] uppercase tracking-wider text-zinc-400 mt-1">
                  Intent
                </span>
              </div>
              <div className="space-y-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="inline-flex items-center gap-1 font-semibold text-violet-100 text-xs">
                    <Sparkles size={13} className="text-violet-300" />
                    Published Description &amp; Overall Design Intent
                  </span>
                  <span className="text-[11px] font-mono text-zinc-400">
                    Keywords {intentComparison.keywordSimilarityPct}% · Phrases {intentComparison.phraseSimilarityPct}%
                  </span>
                </div>
                <p className="text-xs text-zinc-200 leading-relaxed max-w-2xl">
                  {intentComparison.assessment}
                </p>
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              <button type="button" className={btn} onClick={() => void openLink(intentComparison.left.url)}>
                <ExternalLink size={12} /> Left Page
              </button>
              <button type="button" className={btn} onClick={() => void openLink(intentComparison.right.url)}>
                <ExternalLink size={12} /> Right Page
              </button>
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-2.5 text-[11px]">
            <div className="rounded-xl border border-white/10 bg-zinc-950/65 p-2.5 space-y-1.5">
              <div className="font-semibold text-emerald-300">
                Shared Design Themes ({intentComparison.sharedThemes.length})
              </div>
              <div className="flex flex-wrap gap-1">
                {intentComparison.sharedThemes.length === 0 ? (
                  <span className="text-zinc-500">No shared themes detected</span>
                ) : (
                  intentComparison.sharedThemes.map((t) => (
                    <span
                      key={t}
                      className="px-2 py-0.5 rounded-full bg-emerald-500/15 border border-emerald-400/30 text-emerald-200"
                    >
                      {t}
                    </span>
                  ))
                )}
              </div>
            </div>
            <div className="rounded-xl border border-white/10 bg-zinc-950/65 p-2.5 space-y-1.5">
              <div className="font-semibold text-amber-200">
                Left-Only Themes ({intentComparison.leftOnlyThemes.length})
              </div>
              <div className="flex flex-wrap gap-1">
                {intentComparison.leftOnlyThemes.length === 0 ? (
                  <span className="text-zinc-500">None unique</span>
                ) : (
                  intentComparison.leftOnlyThemes.map((t) => (
                    <span
                      key={t}
                      className="px-2 py-0.5 rounded-full bg-amber-400/15 border border-amber-400/25 text-amber-200"
                    >
                      {t}
                    </span>
                  ))
                )}
              </div>
            </div>
            <div className="rounded-xl border border-white/10 bg-zinc-950/65 p-2.5 space-y-1.5">
              <div className="font-semibold text-sky-200">
                Right-Only Themes ({intentComparison.rightOnlyThemes.length})
              </div>
              <div className="flex flex-wrap gap-1">
                {intentComparison.rightOnlyThemes.length === 0 ? (
                  <span className="text-zinc-500">None unique</span>
                ) : (
                  intentComparison.rightOnlyThemes.map((t) => (
                    <span
                      key={t}
                      className="px-2 py-0.5 rounded-full bg-sky-400/15 border border-sky-400/25 text-sky-200"
                    >
                      {t}
                    </span>
                  ))
                )}
              </div>
            </div>
          </div>

          {intentComparison.sharedKeywords.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
              <span className="text-zinc-400 font-medium">Overlapping concepts:</span>
              {intentComparison.sharedKeywords.slice(0, 14).map((kw) => (
                <span
                  key={kw}
                  className="px-2 py-0.5 rounded bg-white/[.06] border border-white/10 text-zinc-200 font-mono text-[10.5px]"
                >
                  {kw}
                </span>
              ))}
            </div>
          )}

          {intentComparison.copiedSentences.length > 0 && (
            <div className="rounded-xl border border-rose-400/35 bg-rose-500/10 p-3 space-y-1.5">
              <div className="font-semibold text-rose-200 text-xs flex items-center gap-1.5">
                <AlertTriangle size={13} />
                Verbatim Matching Description Passages ({intentComparison.copiedSentences.length})
              </div>
              <ul className="list-disc pl-5 space-y-1 text-[11px] text-rose-100/90">
                {intentComparison.copiedSentences.map((s, i) => (
                  <li key={i}>“{s}”</li>
                ))}
              </ul>
            </div>
          )}
        </section>
      )}

      {report && vis && (
        <div className="space-y-4">
          {/* Similarity Scale Hero Card */}
          <section className={`rounded-2xl border p-4 space-y-4 ${vis.ring}`}>
            <div className="flex flex-wrap items-start justify-between gap-4">
              <div className="flex items-center gap-3.5">
                <div className="flex flex-col items-center justify-center rounded-xl border border-white/10 bg-black/40 px-4 py-2.5 min-w-[92px]">
                  <span className={`text-2xl font-bold font-mono leading-none ${vis.text}`}>
                    {report.similarityScore}%
                  </span>
                  <span className="text-[10px] uppercase tracking-wider text-zinc-400 mt-1">
                    Similarity
                  </span>
                </div>
                <div className="space-y-1">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span
                      className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-[11px] font-semibold ${vis.badge}`}
                    >
                      {report.similarityScore >= 50 ? (
                        <ShieldAlert size={12} />
                      ) : (
                        <ShieldCheck size={12} />
                      )}
                      {report.verdictLabel}
                    </span>
                    <span className="text-[11px] text-zinc-400 font-mono">
                      Subset Containment: <strong className="text-zinc-200">{report.containmentScore}%</strong> · Symmetric Jaccard: <strong className="text-zinc-200">{report.jaccardScore}%</strong>
                    </span>
                  </div>
                  <p className="text-xs text-zinc-200 leading-relaxed max-w-2xl">
                    {report.verdictSummary}
                  </p>
                </div>
              </div>

              {/* Report & Export Actions */}
              <div className="flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => openReportForStorefront(detectedStorefronts[0])}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-rose-400/40 bg-rose-500/20 hover:bg-rose-500/30 text-rose-100 font-semibold px-3 py-1.5 text-xs transition-colors"
                  title="Submit a theft / match report on Nexus Mods, CurseForge, or GitHub with this forensic evidence pre-filled"
                >
                  <Flag size={13} /> Report mod…
                </button>
                <button
                  type="button"
                  onClick={() => setDmComposerOpen((v) => !v)}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-amber-400/35 bg-amber-400/15 hover:bg-amber-400/25 text-amber-100 font-semibold px-3 py-1.5 text-xs transition-colors"
                  title="Draft a direct message to the mod author via Nexus Mods or CurseForge messaging"
                >
                  <Mail size={13} /> DM Author
                </button>
                <button type="button" onClick={() => void copyMarkdown()} className={btn}>
                  {copied ? (
                    <>
                      <Check size={13} className="text-emerald-400" /> Copied
                    </>
                  ) : (
                    <>
                      <Copy size={13} /> Copy report
                    </>
                  )}
                </button>
                <button
                  type="button"
                  onClick={() => void exportDossier("md")}
                  className={btn}
                >
                  <Download size={13} /> Export .md
                </button>
                <button
                  type="button"
                  onClick={() => void exportDossier("json")}
                  className={btn}
                >
                  <Download size={13} /> Export .json
                </button>
              </div>
            </div>

            {exportedPath && (
              <p className="text-emerald-300 text-[11px] break-all">
                Saved audit report to {exportedPath}
              </p>
            )}

            {/* Visual 0–100% Similarity Scale Bar */}
            <div className="space-y-1.5">
              <div className="relative h-3 rounded-full overflow-hidden bg-zinc-950/80 border border-white/10 flex">
                <div className="w-[10%] bg-emerald-500/55" title="0–9%: No significant overlap" />
                <div className="w-[15%] bg-sky-500/55" title="10–24%: Low similarity" />
                <div className="w-[25%] bg-amber-500/60" title="25–49%: Moderate overlap" />
                <div className="w-[25%] bg-orange-500/65" title="50–74%: High similarity" />
                <div className="w-[15%] bg-rose-500/75" title="75–89%: Very high — likely derived" />
                <div className="w-[10%] bg-red-600/85" title="90–100%: Critical — direct copy" />
                <div
                  className="absolute top-0 bottom-0 w-0.5 bg-amber-300/80"
                  style={{ left: `${alertThreshold}%` }}
                  title={`Alert threshold: ${alertThreshold}%`}
                />
                <div
                  className="absolute top-0 bottom-0 w-1.5 -ml-0.5 bg-white shadow-[0_0_8px_rgba(255,255,255,0.95)] rounded-full transition-all duration-300"
                  style={{ left: `${Math.max(1, Math.min(99, report.similarityScore))}%` }}
                />
              </div>
              <div className="flex justify-between text-[10px] text-zinc-400 font-mono px-0.5">
                <span>0% Independent</span>
                <span>25% Moderate</span>
                <span>50% High</span>
                <span>75% Likely Derived</span>
                <span>100% Direct Copy</span>
              </div>
            </div>

            {/* Category Breakdown Bars */}
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-2">
              {report.categories.map((cat) => (
                <div
                  key={cat.id}
                  className="rounded-xl border border-white/[0.08] bg-zinc-950/65 p-2.5 space-y-1.5"
                >
                  <div className="flex items-center justify-between gap-1">
                    <span className="text-[11px] font-medium text-zinc-200 truncate">
                      {cat.label}
                    </span>
                    <span
                      className={`font-mono font-semibold text-[11px] ${
                        !cat.applicable
                          ? "text-zinc-500"
                          : cat.similarityPct >= 75
                            ? "text-rose-300"
                            : cat.similarityPct >= 50
                              ? "text-orange-300"
                              : cat.similarityPct >= 25
                                ? "text-amber-300"
                                : "text-emerald-300"
                      }`}
                    >
                      {cat.applicable ? `${cat.similarityPct}%` : "n/a"}
                    </span>
                  </div>
                  <div className="h-1.5 rounded-full bg-white/[0.07] overflow-hidden">
                    <div
                      className={`h-full rounded-full transition-all ${
                        !cat.applicable
                          ? "bg-zinc-700"
                          : cat.similarityPct >= 75
                            ? "bg-rose-500"
                            : cat.similarityPct >= 50
                              ? "bg-orange-400"
                              : cat.similarityPct >= 25
                                ? "bg-amber-400"
                                : "bg-emerald-400"
                      }`}
                      style={{ width: cat.applicable ? `${Math.max(2, cat.similarityPct)}%` : "0%" }}
                    />
                  </div>
                  <div className="text-[10px] text-zinc-400">
                    {cat.applicable
                      ? `${cat.matchedCount} matched (${cat.leftCount} vs ${cat.rightCount})`
                      : "Not present on both sides"}
                  </div>
                </div>
              ))}
            </div>

            {/* Graphical Similarity Visualizations (Venn Overlap + Radar Fingerprint + Interactive Overlapping Item Map) */}
            {(() => {
              const totalLeftItems =
                report.left.totalFiles +
                report.left.blueprintCount +
                report.left.saveRecordCount;
              const totalRightItems =
                report.right.totalFiles +
                report.right.blueprintCount +
                report.right.saveRecordCount;
              const totalOverlap =
                report.exactFileMatches.length +
                report.blueprintMatches.length +
                report.saveRecordMatches.length;
              const leftOnly = Math.max(0, totalLeftItems - totalOverlap);
              const rightOnly = Math.max(0, totalRightItems - totalOverlap);
              const radarAxes = [
                ...report.categories.map((c) => ({
                  label: c.label
                    .replace("Exact / Renamed Files", "Files")
                    .replace("Binary Container Payloads", "Binary")
                    .replace("Unreal Blueprints & Paths", "Blueprints")
                    .replace("Save Records & Schema IDs", "Save IDs")
                    .replace("Scripts & Normalized JSON", "Scripts"),
                  value: c.similarityPct,
                  applicable: c.applicable,
                })),
                ...(intentComparison
                  ? [
                      {
                        label: "Design Intent",
                        value: intentComparison.intentSimilarityPct,
                        applicable: true,
                      },
                    ]
                  : []),
              ];
              return (
                <div className="grid grid-cols-1 lg:grid-cols-3 gap-3 pt-1">
                  <div className="rounded-xl border border-white/10 bg-zinc-950/70 p-3 flex flex-col items-center justify-between">
                    <div className="w-full flex items-center justify-between text-[11px] font-semibold text-zinc-200 mb-1">
                      <span>Item Overlap Map</span>
                      <span className="font-mono text-zinc-400">{totalOverlap} shared</span>
                    </div>
                    <OverlapVennSvg
                      leftOnly={leftOnly}
                      shared={totalOverlap}
                      rightOnly={rightOnly}
                      leftName={report.left.displayName || report.left.label}
                      rightName={report.right.displayName || report.right.label}
                    />
                  </div>
                  <div className="rounded-xl border border-white/10 bg-zinc-950/70 p-3 flex flex-col items-center justify-between">
                    <div className="w-full flex items-center justify-between text-[11px] font-semibold text-zinc-200 mb-1">
                      <span>Similarity Fingerprint</span>
                      <span className="font-mono text-amber-300">{report.similarityScore}%</span>
                    </div>
                    <SimilarityRadarSvg axes={radarAxes} />
                  </div>
                  <div className="rounded-xl border border-white/10 bg-zinc-950/70 p-3 space-y-2">
                    <div className="text-[11px] font-semibold text-zinc-200">
                      What Overlaps (Click to inspect)
                    </div>
                    <div className="space-y-1.5 text-[11px]">
                      <button
                        type="button"
                        onClick={() => setTab("files")}
                        className="w-full flex items-center justify-between rounded-lg border border-white/[.07] bg-white/[.03] hover:bg-white/[.07] px-2.5 py-1.5 text-left transition-colors"
                      >
                        <span className="inline-flex items-center gap-1.5 text-zinc-300">
                          <FileDiff size={12} className="text-amber-300" /> Exact / Renamed Files
                        </span>
                        <span className="font-mono font-semibold text-zinc-100">
                          {report.exactFileMatches.length}
                        </span>
                      </button>
                      <button
                        type="button"
                        onClick={() => setTab("blueprints")}
                        className="w-full flex items-center justify-between rounded-lg border border-white/[.07] bg-white/[.03] hover:bg-white/[.07] px-2.5 py-1.5 text-left transition-colors"
                      >
                        <span className="inline-flex items-center gap-1.5 text-zinc-300">
                          <Cpu size={12} className="text-sky-300" /> Unreal Blueprints &amp; Assets
                        </span>
                        <span className="font-mono font-semibold text-zinc-100">
                          {report.blueprintMatches.length}
                        </span>
                      </button>
                      <button
                        type="button"
                        onClick={() => setTab("saves")}
                        className="w-full flex items-center justify-between rounded-lg border border-white/[.07] bg-white/[.03] hover:bg-white/[.07] px-2.5 py-1.5 text-left transition-colors"
                      >
                        <span className="inline-flex items-center gap-1.5 text-zinc-300">
                          <Database size={12} className="text-emerald-300" /> Save Records &amp; Item IDs
                        </span>
                        <span className="font-mono font-semibold text-zinc-100">
                          {report.saveRecordMatches.length}
                        </span>
                      </button>
                      <button
                        type="button"
                        onClick={() => setTab("scripts")}
                        className="w-full flex items-center justify-between rounded-lg border border-white/[.07] bg-white/[.03] hover:bg-white/[.07] px-2.5 py-1.5 text-left transition-colors"
                      >
                        <span className="inline-flex items-center gap-1.5 text-zinc-300">
                          <FileCode2 size={12} className="text-violet-300" /> Scripts &amp; Binary Blocks
                        </span>
                        <span className="font-mono font-semibold text-zinc-100">
                          {report.scriptMatches.length} / {report.binaryChunksMatched}
                        </span>
                      </button>
                    </div>
                    {report.blueprintMatches.length > 0 && (
                      <div className="pt-1 border-t border-white/[.06]">
                        <div className="text-[10px] text-zinc-500 mb-1">Top shared items:</div>
                        <div className="flex flex-wrap gap-1">
                          {report.blueprintMatches.slice(0, 5).map((bp) => (
                            <span
                              key={bp.symbol}
                              className="px-1.5 py-0.5 rounded bg-sky-500/15 border border-sky-400/25 text-[10px] font-mono text-sky-200 truncate max-w-[160px]"
                              title={bp.symbol}
                            >
                              {bp.symbol}
                            </span>
                          ))}
                          {report.saveRecordMatches.slice(0, 4).map((sr) => (
                            <span
                              key={sr.recordId}
                              className="px-1.5 py-0.5 rounded bg-emerald-500/15 border border-emerald-400/25 text-[10px] font-mono text-emerald-200 truncate max-w-[160px]"
                              title={sr.recordId}
                            >
                              {sr.recordId}
                            </span>
                          ))}
                        </div>
                      </div>
                    )}
                  </div>
                </div>
              );
            })()}
          </section>

          {/* Above-Threshold Escalation & Author Outreach Panel */}
          {(isAboveThreshold || dmComposerOpen) && reportContext && (
            <section className="rounded-2xl border border-amber-400/40 bg-gradient-to-br from-rose-500/[.09] via-zinc-900/90 to-amber-500/[.07] p-4 space-y-3.5">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="space-y-1">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-rose-500/20 text-rose-200 border border-rose-400/40">
                      <ShieldAlert size={12} />
                      {isAboveThreshold
                        ? `Threshold Exceeded (${report.similarityScore}% ≥ ${alertThreshold}%)`
                        : "Author Outreach & Storefront Actions"}
                    </span>
                    {detectedStorefronts.length > 0 ? (
                      <span className="text-[11px] text-emerald-300">
                        Detected storefront:{" "}
                        <strong>
                          {detectedStorefronts
                            .map((p) =>
                              p === "nexus"
                                ? "Nexus Mods"
                                : p === "curseforge"
                                  ? "CurseForge"
                                  : "GitHub"
                            )
                            .join(" & ")}
                        </strong>
                      </span>
                    ) : (
                      <span className="text-[11px] text-zinc-400">
                        Choose the storefront where this mod is hosted below.
                      </span>
                    )}
                  </div>
                  <p className="text-xs text-zinc-300">
                    You can reach out privately to the author first via Nexus Mods or CurseForge messaging, or submit a pre-filled moderation/DMCA report directly to the hosting storefront.
                  </p>
                </div>

                {/* Direct Storefront Report Buttons */}
                <div className="flex flex-wrap items-center gap-1.5">
                  {(["nexus", "curseforge", "github"] as const).map((prov) => {
                    const isPrimary = detectedStorefronts[0] === prov;
                    const label =
                      prov === "nexus"
                        ? "Report on Nexus Mods"
                        : prov === "curseforge"
                          ? "Report on CurseForge"
                          : "Report on GitHub";
                    return (
                      <button
                        key={prov}
                        type="button"
                        onClick={() => openReportForStorefront(prov)}
                        className={
                          isPrimary
                            ? "inline-flex items-center gap-1.5 rounded-lg bg-rose-500 hover:bg-rose-400 text-white font-semibold px-3 py-1.5 text-xs transition-colors"
                            : "inline-flex items-center gap-1.5 rounded-lg border border-rose-400/30 bg-rose-500/10 hover:bg-rose-500/20 text-rose-200 font-medium px-2.5 py-1.5 text-xs transition-colors"
                        }
                      >
                        <Flag size={12} /> {label}
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Author Direct Messaging Composer (Nexus Mods / CurseForge / GitHub) */}
              <div className="rounded-xl border border-white/10 bg-black/35 p-3.5 space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 font-semibold text-amber-200 text-xs">
                    <MessageSquare size={13} />
                    Direct Message Author
                    {reportContext.author ? ` (${reportContext.author})` : ""}
                  </div>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={async () => {
                        await navigator.clipboard.writeText(dmDraft).catch(() => {});
                        setDmCopied(true);
                        window.setTimeout(() => setDmCopied(false), 2400);
                      }}
                      className={btn}
                    >
                      {dmCopied ? (
                        <>
                          <Check size={12} className="text-emerald-300" /> Copied DM
                        </>
                      ) : (
                        <>
                          <Copy size={12} /> Copy DM Text
                        </>
                      )}
                    </button>
                    {reportContext.pageUrl && (
                      <button
                        type="button"
                        onClick={() => void openLink(reportContext.pageUrl!)}
                        className={btn}
                      >
                        <ExternalLink size={12} /> Open Mod Page
                      </button>
                    )}
                  </div>
                </div>

                <textarea
                  rows={5}
                  value={dmDraft}
                  onChange={(e) => setDmDraft(e.target.value)}
                  className="w-full rounded-lg bg-zinc-950/90 border border-white/10 px-3 py-2 text-xs text-zinc-100 leading-relaxed focus:outline-none focus:border-amber-400/50 resize-y"
                />

                <div className="flex flex-wrap items-center gap-2">
                  {authorDmDestinations.map((dest) => (
                    <div key={dest.provider} className="flex items-center gap-1">
                      <button
                        type="button"
                        onClick={() => void copyAndOpenDm(dest.url)}
                        title={dest.note}
                        className={
                          dest.isDetectedStorefront
                            ? "inline-flex items-center gap-1.5 rounded-lg bg-amber-400 hover:bg-amber-300 text-zinc-950 font-semibold px-3 py-1.5 text-xs transition-colors"
                            : "inline-flex items-center gap-1.5 rounded-lg border border-white/15 bg-white/[.05] hover:bg-white/[.12] text-zinc-100 font-medium px-3 py-1.5 text-xs transition-colors"
                        }
                      >
                        <Mail size={12} /> Copy DM &amp; {dest.label}
                      </button>
                      {dest.secondaryUrl && dest.secondaryLabel && (
                        <button
                          type="button"
                          onClick={() => void copyAndOpenDm(dest.secondaryUrl!)}
                          className={btn}
                          title={`Copy message and open ${dest.secondaryLabel}`}
                        >
                          <ExternalLink size={11} /> {dest.secondaryLabel}
                        </button>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            </section>
          )}

          {/* Red Flags */}
          {report.redFlags.length > 0 && (
            <section className="rounded-xl border border-rose-500/35 bg-rose-500/[0.07] p-3.5 space-y-2">
              <div className="text-[11px] font-semibold uppercase tracking-wider text-rose-300 flex items-center gap-1.5">
                <AlertOctagon size={14} />
                Forensic Red Flags ({report.redFlags.length})
              </div>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
                {report.redFlags.map((flag, i) => (
                  <div
                    key={`${flag.code}-${i}`}
                    className="rounded-lg border border-white/10 bg-zinc-950/75 p-2.5 flex items-start gap-2.5"
                  >
                    <AlertTriangle
                      size={14}
                      className={`shrink-0 mt-0.5 ${
                        flag.severity === "critical"
                          ? "text-rose-400"
                          : flag.severity === "high"
                            ? "text-orange-400"
                            : "text-amber-300"
                      }`}
                    />
                    <div className="min-w-0">
                      <div className="font-semibold text-zinc-100">{flag.title}</div>
                      <p className="text-[11px] text-zinc-400 mt-0.5 leading-relaxed">
                        {flag.detail}
                      </p>
                    </div>
                  </div>
                ))}
              </div>
            </section>
          )}

          {/* Tabbed Evidence Explorer */}
          <div className="rounded-xl border border-white/10 bg-zinc-900/60 p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/[0.08] pb-2">
              <div className="flex flex-wrap items-center gap-1" role="tablist">
                {(
                  [
                    { id: "overview", label: "Summary", icon: Scale },
                    {
                      id: "blueprints",
                      label: "Blueprints & Assets",
                      count: report.blueprintMatches.length,
                      icon: Cpu,
                    },
                    {
                      id: "saves",
                      label: "Save Records",
                      count: report.saveRecordMatches.length,
                      icon: Database,
                    },
                    {
                      id: "files",
                      label: "Exact & Renamed Files",
                      count: report.exactFileMatches.length,
                      icon: FileDiff,
                    },
                    {
                      id: "scripts",
                      label: "Scripts & Binary",
                      count:
                        report.scriptMatches.length +
                        (report.binaryChunksMatched > 0 ? 1 : 0),
                      icon: FileCode2,
                    },
                    {
                      id: "licenses",
                      label: "Licenses",
                      count: report.licenseComparison.missingFromLeft.length || undefined,
                      icon: ShieldCheck,
                    },
                  ] as const
                ).map((t) => {
                  const Icon = t.icon;
                  const active = tab === t.id;
                  return (
                    <button
                      key={t.id}
                      type="button"
                      role="tab"
                      aria-selected={active}
                      onClick={() => setTab(t.id)}
                      className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium transition-colors ${
                        active
                          ? "bg-amber-400/15 text-amber-200 border border-amber-300/35"
                          : "text-zinc-400 hover:text-zinc-100 hover:bg-white/[.05] border border-transparent"
                      }`}
                    >
                      <Icon size={13} />
                      <span>{t.label}</span>
                      {"count" in t && t.count !== undefined && (
                        <span className="px-1.5 py-0.2 rounded bg-white/[0.08] text-[10px] font-mono">
                          {t.count}
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>

              {tab !== "overview" && tab !== "licenses" && (
                <input
                  type="text"
                  value={filter}
                  onChange={(e) => setFilter(e.target.value)}
                  placeholder="Filter matches…"
                  className="rounded-lg bg-black/40 border border-white/10 px-2.5 py-1 text-xs text-zinc-200 w-48 focus:outline-none focus:border-amber-400/60"
                />
              )}
            </div>

            {tab === "overview" && (
              <div className="space-y-3">
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                  {report.categories.map((cat) => (
                    <div
                      key={cat.id}
                      className="rounded-lg border border-white/[0.07] bg-black/25 p-3 space-y-1"
                    >
                      <div className="flex items-center justify-between">
                        <strong className="text-zinc-100">{cat.label}</strong>
                        <span className="font-mono text-zinc-300">
                          {cat.applicable
                            ? `${cat.similarityPct}% (Contain ${cat.containmentPct}% · Jaccard ${cat.jaccardPct}%)`
                            : "N/A"}
                        </span>
                      </div>
                      <p className="text-zinc-400">{cat.summary}</p>
                    </div>
                  ))}
                </div>
                <details className="rounded-lg border border-white/[0.07] bg-black/25 p-3">
                  <summary className="cursor-pointer font-medium text-zinc-300">
                    Preview Markdown Forensic Report
                  </summary>
                  <pre className="mt-2 max-h-64 overflow-auto font-mono text-[11px] text-zinc-300 whitespace-pre-wrap break-words select-text">
                    {report.markdownReport}
                  </pre>
                </details>
              </div>
            )}

            {tab === "blueprints" && (
              <div className="max-h-80 overflow-y-auto divide-y divide-white/[0.06]">
                {report.blueprintMatches.filter(
                  (b) =>
                    !q ||
                    b.symbol.toLowerCase().includes(q) ||
                    b.kind.toLowerCase().includes(q)
                ).length === 0 ? (
                  <p className="py-6 text-center text-zinc-500">
                    No overlapping Blueprints or /Game/Mods/ asset paths found.
                  </p>
                ) : (
                  report.blueprintMatches
                    .filter(
                      (b) =>
                        !q ||
                        b.symbol.toLowerCase().includes(q) ||
                        b.kind.toLowerCase().includes(q)
                    )
                    .map((b, i) => (
                      <div
                        key={`${b.symbol}-${i}`}
                        className="py-2 flex items-center justify-between gap-3"
                      >
                        <code className="text-amber-200 break-all select-text">
                          {b.symbol}
                        </code>
                        <span className="shrink-0 px-2 py-0.5 rounded bg-white/[0.07] text-[10px] text-zinc-300">
                          {b.kind}
                        </span>
                      </div>
                    ))
                )}
              </div>
            )}

            {tab === "saves" && (
              <div className="max-h-80 overflow-y-auto divide-y divide-white/[0.06]">
                {report.saveRecordMatches.filter(
                  (s) =>
                    !q ||
                    s.recordId.toLowerCase().includes(q) ||
                    s.kind.toLowerCase().includes(q)
                ).length === 0 ? (
                  <p className="py-6 text-center text-zinc-500">
                    No overlapping save persistence IDs or schema records found.
                  </p>
                ) : (
                  report.saveRecordMatches
                    .filter(
                      (s) =>
                        !q ||
                        s.recordId.toLowerCase().includes(q) ||
                        s.kind.toLowerCase().includes(q)
                    )
                    .map((s, i) => (
                      <div
                        key={`${s.kind}-${s.recordId}-${i}`}
                        className="py-2 flex items-center justify-between gap-3"
                      >
                        <div className="flex items-center gap-2 min-w-0">
                          <span className="shrink-0 px-1.5 py-0.5 rounded bg-sky-500/15 text-sky-200 text-[10px] font-semibold">
                            {s.kind}
                          </span>
                          <code className="text-zinc-100 break-all select-text">
                            {s.recordId}
                          </code>
                        </div>
                        {s.exactPayloadMatch && (
                          <span className="shrink-0 px-2 py-0.5 rounded bg-rose-500/15 text-rose-200 text-[10px]">
                            Identical JSON payload
                          </span>
                        )}
                      </div>
                    ))
                )}
              </div>
            )}

            {tab === "files" && (
              <div className="max-h-80 overflow-y-auto divide-y divide-white/[0.06]">
                {report.exactFileMatches.filter(
                  (f) =>
                    !q ||
                    f.leftPath.toLowerCase().includes(q) ||
                    f.rightPath.toLowerCase().includes(q)
                ).length === 0 ? (
                  <p className="py-6 text-center text-zinc-500">
                    No byte-identical SHA-256 files found.
                  </p>
                ) : (
                  report.exactFileMatches
                    .filter(
                      (f) =>
                        !q ||
                        f.leftPath.toLowerCase().includes(q) ||
                        f.rightPath.toLowerCase().includes(q)
                    )
                    .map((f, i) => (
                      <div
                        key={`${f.sha256}-${i}`}
                        className="py-2 flex flex-wrap items-center justify-between gap-2"
                      >
                        <div className="min-w-0 flex-1 space-y-0.5">
                          <div className="flex items-center gap-1.5 flex-wrap">
                            <code className="text-zinc-100 break-all">{f.leftPath}</code>
                            {f.renamed && (
                              <>
                                <span className="text-rose-300 font-semibold text-[10px] px-1.5 py-0.2 rounded bg-rose-500/15 border border-rose-400/30">
                                  RENAMED
                                </span>
                                <span className="text-zinc-500">↔</span>
                                <code className="text-amber-200 break-all">
                                  {f.rightPath}
                                </code>
                              </>
                            )}
                          </div>
                          <div className="text-[10px] font-mono text-zinc-500">
                            SHA-256 {f.sha256.slice(0, 16)} · {formatBytes(f.sizeBytes)} ·{" "}
                            {f.category}
                          </div>
                        </div>
                      </div>
                    ))
                )}
              </div>
            )}

            {tab === "scripts" && (
              <div className="space-y-3">
                <div className="rounded-lg border border-white/[0.08] bg-black/30 p-3 flex items-center justify-between gap-3">
                  <div className="flex items-center gap-2">
                    <Binary size={15} className="text-amber-300" />
                    <div>
                      <div className="font-semibold text-zinc-100">
                        Cooked Container Binary Payload Blocks (.pak / .ucas / .uasset)
                      </div>
                      <div className="text-[11px] text-zinc-400">
                        {report.binaryChunksMatched.toLocaleString()} matching 64-byte high-entropy blocks ({report.binaryChunksLeft.toLocaleString()} left vs {report.binaryChunksRight.toLocaleString()} right)
                      </div>
                    </div>
                  </div>
                </div>
                <div className="max-h-72 overflow-y-auto divide-y divide-white/[0.06]">
                  {report.scriptMatches.filter(
                    (s) =>
                      !q ||
                      s.leftPath.toLowerCase().includes(q) ||
                      s.rightPath.toLowerCase().includes(q)
                  ).length === 0 ? (
                    <p className="py-4 text-center text-zinc-500">
                      No matching scripts or JSON definitions after comment/whitespace normalization.
                    </p>
                  ) : (
                    report.scriptMatches
                      .filter(
                        (s) =>
                          !q ||
                          s.leftPath.toLowerCase().includes(q) ||
                          s.rightPath.toLowerCase().includes(q)
                      )
                      .map((s, i) => (
                        <div
                          key={`${s.leftPath}-${s.rightPath}-${i}`}
                          className="py-2 flex items-center justify-between gap-3"
                        >
                          <div className="min-w-0">
                            <code className="text-zinc-100 break-all">{s.leftPath}</code>
                            <span className="text-zinc-500 mx-1.5">↔</span>
                            <code className="text-sky-200 break-all">{s.rightPath}</code>
                          </div>
                          <span className="shrink-0 font-mono px-2 py-0.5 rounded bg-amber-400/15 text-amber-200">
                            {s.similarityPct}%{s.exactNormalized ? " (exact)" : ""}
                          </span>
                        </div>
                      ))
                  )}
                </div>
              </div>
            )}

            {tab === "licenses" && (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                <div className="rounded-lg border border-white/[0.08] bg-black/25 p-3 space-y-1.5">
                  <div className="font-semibold text-zinc-200">
                    Audited Mod Licenses (Left · {report.licenseComparison.leftLicenses.length})
                  </div>
                  {report.licenseComparison.leftLicenses.length === 0 ? (
                    <p className="text-zinc-500">No license or attribution files found.</p>
                  ) : (
                    report.licenseComparison.leftLicenses.map((l) => (
                      <div key={l} className="font-mono text-zinc-300">
                        {l}
                      </div>
                    ))
                  )}
                </div>
                <div className="rounded-lg border border-white/[0.08] bg-black/25 p-3 space-y-1.5">
                  <div className="font-semibold text-zinc-200">
                    Reference Mod Licenses (Right · {report.licenseComparison.rightLicenses.length})
                  </div>
                  {report.licenseComparison.rightLicenses.length === 0 ? (
                    <p className="text-zinc-500">No license or attribution files found.</p>
                  ) : (
                    report.licenseComparison.rightLicenses.map((l) => (
                      <div key={l} className="font-mono text-zinc-300">
                        {l}
                      </div>
                    ))
                  )}
                </div>
                {report.licenseComparison.missingFromLeft.length > 0 && (
                  <div className="md:col-span-2 rounded-lg border border-rose-500/35 bg-rose-500/10 p-3 text-rose-200">
                    <strong>Missing from audited mod:</strong>{" "}
                    {report.licenseComparison.missingFromLeft.join(", ")}
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      )}

      {reportModalOpen && report && reportContext && (
        <ReportModModal
          mod={reportContext}
          initialProvider={reportModalProvider}
          initialCategory={suggestedReportCategory}
          initialDetails={report.markdownReport}
          onClose={() => setReportModalOpen(false)}
        />
      )}
    </div>
  );
}
