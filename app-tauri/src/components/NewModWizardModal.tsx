import { useMemo, useState } from "react";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import {
  ArrowLeft,
  ArrowRight,
  Check,
  CheckCircle2,
  Copy,
  ExternalLink,
  FileArchive,
  FolderOpen,
  LayoutTemplate,
  Link2,
  Loader2,
  Plus,
  RefreshCw,
  Search,
  Sparkles,
  X,
} from "lucide-react";
import { TopModalDialog } from "./TopModalDialog";
import { ProviderBadge } from "./ProviderBadge";
import { api } from "../lib/tauri";
import { openLink } from "../lib/providerLinks";
import {
  applyPageTemplate,
  bbcodeToHtml,
  bbcodeToVisualHtml,
  BUILTIN_PAGE_TEMPLATES,
  sanitizeEditableHtml,
} from "../lib/modPageTemplates";
import type {
  AuthorCurseForgeModDetails,
  AuthorNexusMod,
  AuthorPageTemplate,
  AuthorWorkspaceLink,
  NexusModCard,
} from "../types";

export interface NewModWizardResult {
  link: AuthorWorkspaceLink;
  nexusMod?: AuthorNexusMod | null;
  nexusSummary: string;
  nexusBbcode: string;
  cfHtml: string;
  category: string;
  version: string;
  archivePath: string;
  createdOnNexus: boolean;
  createdOnCurseForge: boolean;
}

interface NewModWizardModalProps {
  existingNexusMods: AuthorNexusMod[];
  customTemplates: AuthorPageTemplate[];
  nexusUsername?: string | null;
  nexusConfigured: boolean;
  curseforgeCoreConfigured: boolean;
  onClose: () => void;
  onCompleted: (result: NewModWizardResult) => void;
}

const MOD_CATEGORIES = [
  "Buildings",
  "Gameplay",
  "Equipment & Armour",
  "Weapons & Tools",
  "Visuals & Cosmetics",
  "User Interface",
  "Companions & Mounts",
  "Utilities & Frameworks",
  "Miscellaneous",
];

const WIZARD_STEPS = [
  { id: 1, label: "Storefronts & Info" },
  { id: 2, label: "Appearance" },
  { id: 3, label: "Storefront Setup" },
  { id: 4, label: "Launch Project" },
] as const;

const INPUT =
  "w-full rounded-xl bg-zinc-950/80 border border-white/[.1] px-3 py-2 text-xs text-zinc-100 placeholder:text-zinc-500 focus:outline-none focus:border-amber-300/45 transition-colors";
const BTN =
  "inline-flex h-8 items-center justify-center gap-1.5 rounded-xl border border-white/[.1] bg-white/[.04] hover:bg-white/[.09] px-3 text-xs font-medium text-zinc-200 disabled:opacity-40 whitespace-nowrap transition-colors";
const BTN_PRIMARY =
  "inline-flex h-8 items-center justify-center gap-1.5 rounded-xl bg-amber-300 hover:bg-amber-200 text-zinc-950 px-3.5 text-xs font-semibold disabled:opacity-40 whitespace-nowrap transition-colors";

function fileBasename(path: string): string {
  return path.replace(/\\/g, "/").split("/").pop() || path;
}

function inferFromArchive(path: string): { name: string; version: string } {
  const base = fileBasename(path).replace(/\.(zip|7z|rar)$/i, "");
  const verMatch = base.match(/[-_\s]v?(\d+\.\d+(?:\.\d+)?(?:\.\d+)?)/i);
  const version = verMatch?.[1] || "1.0.0";
  const cleaned = base
    .replace(/[-_\s]v?\d+\.\d+(?:\.\d+)*(?:[-_\s]?(?:vortex|pak|mod|release))?/gi, "")
    .replace(/[_-]+/g, " ")
    .trim();
  return { name: cleaned || base, version };
}

export function NewModWizardModal({
  existingNexusMods,
  customTemplates,
  nexusUsername,
  nexusConfigured,
  curseforgeCoreConfigured,
  onClose,
  onCompleted,
}: NewModWizardModalProps) {
  const [step, setStep] = useState<1 | 2 | 3 | 4>(1);
  const [targetNexus, setTargetNexus] = useState(true);
  const [targetCurseForge, setTargetCurseForge] = useState(true);

  const [modName, setModName] = useState("");
  const [version, setVersion] = useState("1.0.0");
  const [category, setCategory] = useState("Buildings");
  const [summary, setSummary] = useState("");
  const [archivePath, setArchivePath] = useState("");

  const allTemplates = useMemo<AuthorPageTemplate[]>(
    () => [
      ...customTemplates,
      ...BUILTIN_PAGE_TEMPLATES,
      {
        id: "builtin-minimal-blank",
        name: "Clean Minimal",
        category: "General",
        format: "bbcode",
        summaryTemplate: "{{SUMMARY}}",
        bodyTemplate: `[center][size=5][b]{{MOD_NAME}}[/b][/size]\n[i]{{SUMMARY}}[/i][/center]\n\n[heading]Overview[/heading]\nDescribe what your mod adds or changes.\n\n[heading]Installation[/heading]\n[list=1]\n[*]Install with [b]Dragonwilds: Sync[/b] or drop the ZIP into Sync.\n[*]Enable required dependencies and launch.\n[/list]`,
        updatedAt: "builtin",
      },
    ],
    [customTemplates]
  );

  const [selectedTemplateId, setSelectedTemplateId] = useState<string>(
    BUILTIN_PAGE_TEMPLATES[0]?.id || "builtin-minimal-blank"
  );
  const [previewPlatform, setPreviewPlatform] = useState<"nexus" | "curseforge">("nexus");

  // Storefront creation / linking state (Step 3)
  const [detectingNexus, setDetectingNexus] = useState(false);
  const [detectedNexusMod, setDetectedNexusMod] = useState<AuthorNexusMod | null>(null);
  const [manualNexusId, setManualNexusId] = useState("");
  const [nexusNote, setNexusNote] = useState<string | null>(null);

  const [cfInput, setCfInput] = useState("");
  const [resolvingCf, setResolvingCf] = useState(false);
  const [linkedCf, setLinkedCf] = useState<AuthorCurseForgeModDetails | null>(null);
  const [cfSearchHits, setCfSearchHits] = useState<NexusModCard[]>([]);
  const [cfNote, setCfNote] = useState<string | null>(null);

  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const generated = useMemo(() => {
    const tpl =
      allTemplates.find((t) => t.id === selectedTemplateId) || allTemplates[0];
    const cleanName = modName.trim() || "My Dragonwilds Mod";
    const cleanSummary =
      summary.trim() || `${cleanName} for RuneScape: Dragonwilds.`;
    const vars = {
      modName: cleanName,
      version: version.trim() || "1.0.0",
      author: nexusUsername || "Author",
      summary: cleanSummary,
      requirements: "[list]\n[*]UE4SS\n[*]RuneSchema\n[/list]",
      changelog: `[list]\n[*]Initial release v${version.trim() || "1.0.0"}.\n[/list]`,
    };
    const appliedSummary = applyPageTemplate(tpl.summaryTemplate || "{{SUMMARY}}", vars);
    const bbcode = applyPageTemplate(tpl.bodyTemplate || "", vars);
    const html = bbcodeToHtml(bbcode);
    return {
      summary: summary.trim() || appliedSummary || cleanSummary,
      bbcode,
      html,
    };
  }, [allTemplates, selectedTemplateId, modName, version, summary, nexusUsername]);

  const previewHtml = useMemo(() => {
    return sanitizeEditableHtml(
      previewPlatform === "nexus"
        ? bbcodeToVisualHtml(generated.bbcode)
        : generated.html
    );
  }, [previewPlatform, generated.bbcode, generated.html]);

  const copyText = async (key: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(key);
      window.setTimeout(() => {
        setCopiedKey((cur) => (cur === key ? null : cur));
      }, 1600);
    } catch {
      // ignore clipboard errors
    }
  };

  const handlePickArchive = async () => {
    try {
      const picked = await openDialog({
        multiple: false,
        title: "Choose Mod Archive (.zip, .7z, .rar)",
        filters: [{ name: "Mod Archives", extensions: ["zip", "7z", "rar"] }],
      });
      if (typeof picked === "string" && picked.trim()) {
        setArchivePath(picked);
        const inferred = inferFromArchive(picked);
        if (!modName.trim()) setModName(inferred.name);
        if (version === "1.0.0" && inferred.version !== "1.0.0") {
          setVersion(inferred.version);
        }
      }
    } catch {
      // cancelled
    }
  };

  const handleDetectNewNexusDraft = async () => {
    setDetectingNexus(true);
    setNexusNote(null);
    setError(null);
    try {
      const fresh = await api.authorListNexusMods(true);
      const existingIds = new Set(existingNexusMods.map((m) => m.v3Id));
      const cleanName = modName.trim().toLowerCase();
      const brandNew =
        fresh.find((m) => !existingIds.has(m.v3Id)) ||
        fresh.find(
          (m) =>
            cleanName.length >= 3 &&
            m.name.toLowerCase().includes(cleanName)
        ) ||
        fresh.find((m) => m.status === "not_published");

      if (brandNew) {
        setDetectedNexusMod(brandNew);
        if (brandNew.modId > 0) setManualNexusId(String(brandNew.modId));
        setNexusNote(
          `Found "${brandNew.name}" (${brandNew.status === "not_published" ? "Draft" : "Live"} · NX #${brandNew.modId}).`
        );
      } else {
        setNexusNote(
          "No new Nexus draft detected yet. Save Step 1 on Nexus Mods first, then click Detect again."
        );
      }
    } catch (e) {
      setError(String(e));
    } finally {
      setDetectingNexus(false);
    }
  };

  const handleResolveCurseForge = async () => {
    if (!cfInput.trim()) return;
    setResolvingCf(true);
    setCfNote(null);
    setCfSearchHits([]);
    setError(null);
    try {
      const q = cfInput.trim();
      const looksLikeIdOrUrl = /^\d+$/.test(q) || q.includes("curseforge.com");
      if (looksLikeIdOrUrl) {
        const det = await api.authorGetCurseForgeModDetails(q);
        setLinkedCf(det);
        setCfNote(`Linked CurseForge project "${det.name}" (CF #${det.projectId}).`);
      } else {
        const hits = await api.authorSearchCurseForgeMods(q);
        setCfSearchHits(hits.slice(0, 5));
        if (hits.length === 0) {
          setCfNote("No CurseForge projects matched that search. Try pasting the numeric Project ID.");
        }
      }
    } catch (e) {
      setError(String(e));
    } finally {
      setResolvingCf(false);
    }
  };

  const handlePickCfSearchHit = async (hit: NexusModCard) => {
    setResolvingCf(true);
    setError(null);
    try {
      const det = await api.authorGetCurseForgeModDetails(String(hit.modId));
      setLinkedCf(det);
      setCfInput(String(det.projectId));
      setCfSearchHits([]);
      setCfNote(`Linked CurseForge project "${det.name}" (CF #${det.projectId}).`);
    } catch (e) {
      setError(String(e));
    } finally {
      setResolvingCf(false);
    }
  };

  const handleCreateProject = async () => {
    const cleanName = modName.trim();
    if (!cleanName) {
      setError("Enter a mod name to create your project.");
      setStep(1);
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const parsedManualNexusId = Number(manualNexusId.trim()) || null;
      const nexusModId = detectedNexusMod?.modId || parsedManualNexusId;
      const nexusV3Id = detectedNexusMod?.v3Id || null;
      const cfId = linkedCf?.projectId || (/^\d+$/.test(cfInput.trim()) ? Number(cfInput.trim()) : null);
      const cfSlug = linkedCf?.slug || null;

      const linkId = nexusV3Id
        ? `nexus:${nexusV3Id}`
        : cfId
          ? `cf:${cfId}`
          : `project:${Date.now()}`;

      const linkPayload: AuthorWorkspaceLink = {
        id: linkId,
        displayName: cleanName,
        nexusV3Id,
        nexusModId,
        nexusDomain: detectedNexusMod?.gameDomain || "runescapedragonwilds",
        curseforgeProjectId: cfId,
        curseforgeSlug: cfSlug,
        githubRepo: null,
        localModId: null,
        updatedAt: "",
      };

      await api.authorSaveWorkspaceLink(linkPayload);

      onCompleted({
        link: linkPayload,
        nexusMod: detectedNexusMod,
        nexusSummary: generated.summary,
        nexusBbcode: generated.bbcode,
        cfHtml: generated.html,
        category,
        version: version.trim() || "1.0.0",
        archivePath: archivePath.trim(),
        createdOnNexus: Boolean(nexusV3Id || nexusModId),
        createdOnCurseForge: Boolean(cfId),
      });
    } catch (e) {
      setError(String(e));
    } finally {
      setSaving(false);
    }
  };

  const canAdvanceStep1 = modName.trim().length > 0 && (targetNexus || targetCurseForge);

  return (
    <TopModalDialog
      ariaLabel="Create New Mod Project"
      onClose={onClose}
      widthClass="w-[min(46rem,95vw)]"
      busy={saving}
    >
      <div className="rounded-2xl border border-white/[.12] bg-zinc-950/95 shadow-2xl overflow-hidden flex flex-col max-h-[88vh]">
        {/* Header */}
        <div className="px-5 py-4 border-b border-white/[.08] flex items-center justify-between gap-3 bg-zinc-900/60">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-8 h-8 rounded-xl bg-amber-300/15 border border-amber-300/30 flex items-center justify-center text-amber-200 shrink-0">
              <Plus size={16} />
            </div>
            <div className="min-w-0">
              <h2 className="text-sm font-semibold text-zinc-100 truncate">
                New Mod Walkthrough
              </h2>
              <p className="text-[11px] text-zinc-400">
                Set up your mod identity, appearance, and Nexus / CurseForge storefronts in one flow.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={saving}
            className="p-1.5 rounded-lg text-zinc-400 hover:text-zinc-100 hover:bg-white/[.07] transition-colors"
            title="Close"
          >
            <X size={15} />
          </button>
        </div>

        {/* Clean Stepper */}
        <div className="px-5 py-2.5 border-b border-white/[.06] bg-zinc-950/70 flex items-center gap-2 overflow-x-auto">
          {WIZARD_STEPS.map((s, idx) => {
            const active = step === s.id;
            const done = step > s.id;
            return (
              <button
                key={s.id}
                type="button"
                onClick={() => {
                  if (s.id === 1 || canAdvanceStep1) setStep(s.id);
                }}
                className={`inline-flex items-center gap-2 rounded-lg px-2.5 py-1 text-[11px] font-medium whitespace-nowrap transition-colors ${
                  active
                    ? "bg-amber-300/[.14] text-amber-100 border border-amber-300/30"
                    : done
                      ? "text-emerald-300 hover:bg-white/[.04] border border-transparent"
                      : "text-zinc-500 hover:text-zinc-300 border border-transparent"
                }`}
              >
                <span
                  className={`w-4 h-4 rounded-full text-[10px] font-bold flex items-center justify-center ${
                    done
                      ? "bg-emerald-500/20 text-emerald-300"
                      : active
                        ? "bg-amber-300 text-zinc-950"
                        : "bg-white/[.08] text-zinc-400"
                  }`}
                >
                  {done ? "✓" : idx + 1}
                </span>
                {s.label}
              </button>
            );
          })}
        </div>

        {/* Body */}
        <div className="p-5 overflow-y-auto space-y-4 flex-1">
          {error && (
            <div className="rounded-xl border border-rose-400/35 bg-rose-500/10 px-3.5 py-2.5 text-xs text-rose-200">
              {error}
            </div>
          )}

          {/* STEP 1: Storefronts & Identity */}
          {step === 1 && (
            <div className="space-y-4">
              <div className="space-y-2">
                <label className="text-[11px] font-semibold uppercase tracking-wider text-zinc-400">
                  Target Storefronts
                </label>
                <div className="grid sm:grid-cols-2 gap-2.5">
                  <button
                    type="button"
                    onClick={() => setTargetNexus((v) => !v)}
                    className={`rounded-xl border p-3 text-left flex items-center justify-between gap-3 transition-colors ${
                      targetNexus
                        ? "border-amber-300/40 bg-amber-300/[.1]"
                        : "border-white/[.08] bg-zinc-900/50 hover:bg-zinc-900"
                    }`}
                  >
                    <div className="flex items-center gap-2.5">
                      <ProviderBadge provider="nexus" iconOnly />
                      <div>
                        <div className="text-xs font-semibold text-zinc-100">Nexus Mods</div>
                        <div className="text-[10.5px] text-zinc-400">
                          BBCode page · Direct v3 save &amp; atomic uploads
                        </div>
                      </div>
                    </div>
                    <span
                      className={`w-5 h-5 rounded-full flex items-center justify-center border ${
                        targetNexus
                          ? "bg-amber-300 border-amber-300 text-zinc-950"
                          : "border-white/20"
                      }`}
                    >
                      {targetNexus && <Check size={12} />}
                    </span>
                  </button>

                  <button
                    type="button"
                    onClick={() => setTargetCurseForge((v) => !v)}
                    className={`rounded-xl border p-3 text-left flex items-center justify-between gap-3 transition-colors ${
                      targetCurseForge
                        ? "border-orange-400/40 bg-orange-500/[.1]"
                        : "border-white/[.08] bg-zinc-900/50 hover:bg-zinc-900"
                    }`}
                  >
                    <div className="flex items-center gap-2.5">
                      <ProviderBadge provider="curseforge" iconOnly />
                      <div>
                        <div className="text-xs font-semibold text-zinc-100">CurseForge</div>
                        <div className="text-[10.5px] text-zinc-400">
                          HTML page · Cross-platform parity &amp; file uploads
                        </div>
                      </div>
                    </div>
                    <span
                      className={`w-5 h-5 rounded-full flex items-center justify-center border ${
                        targetCurseForge
                          ? "bg-orange-400 border-orange-400 text-zinc-950"
                          : "border-white/20"
                      }`}
                    >
                      {targetCurseForge && <Check size={12} />}
                    </span>
                  </button>
                </div>
              </div>

              <div className="grid sm:grid-cols-[1fr_110px_170px] gap-2.5">
                <div className="space-y-1">
                  <label className="text-[11px] font-medium text-zinc-300">Mod Name *</label>
                  <input
                    className={INPUT}
                    placeholder="e.g. J4S' Northrend Timber Kit"
                    value={modName}
                    onChange={(e) => setModName(e.target.value)}
                    autoFocus
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-[11px] font-medium text-zinc-300">Version</label>
                  <input
                    className={INPUT}
                    placeholder="1.0.0"
                    value={version}
                    onChange={(e) => setVersion(e.target.value)}
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-[11px] font-medium text-zinc-300">Category</label>
                  <select
                    className={`${INPUT} cursor-pointer`}
                    value={category}
                    onChange={(e) => setCategory(e.target.value)}
                  >
                    {MOD_CATEGORIES.map((c) => (
                      <option key={c} value={c} className="bg-zinc-950 text-zinc-100">
                        {c}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="space-y-1">
                <div className="flex items-center justify-between text-[11px]">
                  <label className="font-medium text-zinc-300">Short Summary</label>
                  <span className={summary.length > 350 ? "text-rose-300" : "text-zinc-500"}>
                    {summary.length} / 350
                  </span>
                </div>
                <input
                  className={INPUT}
                  maxLength={350}
                  placeholder="One-sentence pitch shown on Nexus & CurseForge browse tiles…"
                  value={summary}
                  onChange={(e) => setSummary(e.target.value)}
                />
              </div>

              <div className="rounded-xl border border-white/[.08] bg-zinc-900/40 p-3 flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2.5 min-w-0">
                  <FileArchive size={16} className="text-amber-300 shrink-0" />
                  <div className="min-w-0">
                    <div className="text-xs font-medium text-zinc-200 truncate">
                      {archivePath ? fileBasename(archivePath) : "Optional: Attach first release archive"}
                    </div>
                    <div className="text-[10.5px] text-zinc-500">
                      {archivePath
                        ? "Will be pre-staged in your Upload Queue automatically."
                        : "Auto-fills name & version and stages your file for upload."}
                    </div>
                  </div>
                </div>
                <div className="flex items-center gap-1.5">
                  <button type="button" className={BTN} onClick={() => void handlePickArchive()}>
                    <FolderOpen size={12} /> Choose Archive
                  </button>
                  {archivePath && (
                    <button
                      type="button"
                      className="p-1.5 text-zinc-400 hover:text-zinc-100"
                      onClick={() => setArchivePath("")}
                      title="Remove archive"
                    >
                      <X size={13} />
                    </button>
                  )}
                </div>
              </div>
            </div>
          )}

          {/* STEP 2: Starter Appearance */}
          {step === 2 && (
            <div className="space-y-4">
              <div className="space-y-2">
                <label className="text-[11px] font-semibold uppercase tracking-wider text-zinc-400">
                  Choose Starter Appearance (Generates both Nexus BBCode &amp; CurseForge HTML)
                </label>
                <div className="grid sm:grid-cols-2 lg:grid-cols-4 gap-2">
                  {allTemplates.slice(0, 8).map((tpl) => {
                    const active = tpl.id === selectedTemplateId;
                    return (
                      <button
                        key={tpl.id}
                        type="button"
                        onClick={() => setSelectedTemplateId(tpl.id)}
                        className={`rounded-xl border p-2.5 text-left transition-colors ${
                          active
                            ? "border-amber-300/45 bg-amber-300/[.12] text-amber-100"
                            : "border-white/[.08] bg-zinc-900/50 text-zinc-300 hover:bg-zinc-900"
                        }`}
                      >
                        <div className="text-xs font-semibold truncate">{tpl.name}</div>
                        <div className="text-[10px] text-zinc-400 mt-0.5">{tpl.category}</div>
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="rounded-xl border border-white/[.09] bg-zinc-900/50 overflow-hidden">
                <div className="px-3 py-2 border-b border-white/[.07] flex items-center justify-between gap-2 bg-zinc-950/60">
                  <div className="flex items-center gap-1.5 text-[11px] text-zinc-300 font-medium">
                    <LayoutTemplate size={12.5} className="text-amber-300" />
                    Live Page Preview
                  </div>
                  <div className="inline-flex rounded-lg border border-white/[.08] bg-zinc-900 p-0.5 text-[10.5px]">
                    <button
                      type="button"
                      onClick={() => setPreviewPlatform("nexus")}
                      className={`px-2 py-0.5 rounded-md font-medium ${
                        previewPlatform === "nexus"
                          ? "bg-amber-300/20 text-amber-100"
                          : "text-zinc-400 hover:text-zinc-200"
                      }`}
                    >
                      Nexus BBCode
                    </button>
                    <button
                      type="button"
                      onClick={() => setPreviewPlatform("curseforge")}
                      className={`px-2 py-0.5 rounded-md font-medium ${
                        previewPlatform === "curseforge"
                          ? "bg-orange-400/20 text-orange-100"
                          : "text-zinc-400 hover:text-zinc-200"
                      }`}
                    >
                      CurseForge HTML
                    </button>
                  </div>
                </div>
                <div
                  className="p-4 max-h-56 overflow-y-auto text-xs leading-relaxed text-zinc-200 prose prose-invert prose-sm max-w-none"
                  dangerouslySetInnerHTML={{ __html: previewHtml }}
                />
              </div>
            </div>
          )}

          {/* STEP 3: Create / Link on Storefronts */}
          {step === 3 && (
            <div className="space-y-3.5">
              <p className="text-xs text-zinc-400 leading-relaxed">
                Nexus Mods and CurseForge require their web creation form for brand-new projects (ToS &amp; anti-spam). Use the 1-click copy buttons below, open the creation page right inside Sync, and link it immediately—or skip to finish locally and link anytime.
              </p>

              {targetNexus && (
                <div className="rounded-xl border border-amber-300/25 bg-amber-300/[.04] p-3.5 space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <ProviderBadge provider="nexus" iconOnly />
                      <span className="text-xs font-semibold text-amber-100">
                        Nexus Mods Project
                      </span>
                      {detectedNexusMod && (
                        <span className="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-emerald-500/20 text-emerald-300 border border-emerald-400/30">
                          Linked · NX #{detectedNexusMod.modId}
                        </span>
                      )}
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5">
                      <button
                        type="button"
                        className={BTN}
                        onClick={() => void copyText("nx-title", modName.trim())}
                      >
                        {copiedKey === "nx-title" ? <Check size={11} className="text-emerald-300" /> : <Copy size={11} />}
                        Copy Title
                      </button>
                      <button
                        type="button"
                        className={BTN}
                        onClick={() => void copyText("nx-sum", generated.summary)}
                      >
                        {copiedKey === "nx-sum" ? <Check size={11} className="text-emerald-300" /> : <Copy size={11} />}
                        Copy Summary
                      </button>
                      <button
                        type="button"
                        className={BTN}
                        onClick={() => void copyText("nx-bb", generated.bbcode)}
                      >
                        {copiedKey === "nx-bb" ? <Check size={11} className="text-emerald-300" /> : <Copy size={11} />}
                        Copy BBCode
                      </button>
                      <button
                        type="button"
                        className={BTN_PRIMARY}
                        onClick={() =>
                          openLink("https://www.nexusmods.com/runescapedragonwilds/mods/add")
                        }
                      >
                        <ExternalLink size={11} /> Create on Nexus
                      </button>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      className={BTN}
                      disabled={detectingNexus || !nexusConfigured}
                      onClick={() => void handleDetectNewNexusDraft()}
                    >
                      {detectingNexus ? (
                        <Loader2 size={12} className="animate-spin" />
                      ) : (
                        <RefreshCw size={12} />
                      )}
                      Detect My New Nexus Draft
                    </button>
                    <input
                      className={`${INPUT} flex-1 min-w-[170px]`}
                      placeholder="Or paste Nexus Mod ID (optional, e.g. 1142)"
                      value={manualNexusId}
                      onChange={(e) => setManualNexusId(e.target.value)}
                    />
                  </div>
                  {nexusNote && (
                    <p className="text-[11px] text-amber-200/90">{nexusNote}</p>
                  )}
                </div>
              )}

              {targetCurseForge && (
                <div className="rounded-xl border border-orange-400/25 bg-orange-500/[.04] p-3.5 space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <ProviderBadge provider="curseforge" iconOnly />
                      <span className="text-xs font-semibold text-orange-100">
                        CurseForge Project
                      </span>
                      {linkedCf && (
                        <span className="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-emerald-500/20 text-emerald-300 border border-emerald-400/30">
                          Linked · CF #{linkedCf.projectId}
                        </span>
                      )}
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5">
                      <button
                        type="button"
                        className={BTN}
                        onClick={() => void copyText("cf-sum", generated.summary)}
                      >
                        {copiedKey === "cf-sum" ? <Check size={11} className="text-emerald-300" /> : <Copy size={11} />}
                        Copy Summary
                      </button>
                      <button
                        type="button"
                        className={BTN}
                        onClick={() => void copyText("cf-html", generated.html)}
                      >
                        {copiedKey === "cf-html" ? <Check size={11} className="text-emerald-300" /> : <Copy size={11} />}
                        Copy HTML
                      </button>
                      <button
                        type="button"
                        className={BTN_PRIMARY}
                        onClick={() =>
                          openLink("https://authors.curseforge.com/#/projects/create/choose-game")
                        }
                      >
                        <ExternalLink size={11} /> Create on CurseForge
                      </button>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <input
                      className={`${INPUT} flex-1 min-w-[210px]`}
                      placeholder="Paste CurseForge Project ID, URL, or search by name…"
                      value={cfInput}
                      onChange={(e) => setCfInput(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") {
                          e.preventDefault();
                          void handleResolveCurseForge();
                        }
                      }}
                    />
                    <button
                      type="button"
                      className={BTN}
                      disabled={resolvingCf || !cfInput.trim() || !curseforgeCoreConfigured}
                      onClick={() => void handleResolveCurseForge()}
                    >
                      {resolvingCf ? (
                        <Loader2 size={12} className="animate-spin" />
                      ) : (
                        <Search size={12} />
                      )}
                      Find &amp; Link
                    </button>
                  </div>

                  {cfSearchHits.length > 0 && (
                    <div className="space-y-1">
                      {cfSearchHits.map((hit) => (
                        <button
                          key={hit.modId}
                          type="button"
                          onClick={() => void handlePickCfSearchHit(hit)}
                          className="w-full text-left rounded-lg border border-white/[.08] bg-zinc-950/70 hover:bg-zinc-900 px-2.5 py-1.5 flex items-center justify-between gap-2 text-xs"
                        >
                          <span className="truncate text-zinc-100">{hit.name}</span>
                          <span className="text-[10px] font-mono text-orange-300 shrink-0">
                            CF #{hit.modId} · Link
                          </span>
                        </button>
                      ))}
                    </div>
                  )}

                  {cfNote && <p className="text-[11px] text-orange-200/90">{cfNote}</p>}
                </div>
              )}
            </div>
          )}

          {/* STEP 4: Review & Launch */}
          {step === 4 && (
            <div className="space-y-3.5">
              <div className="rounded-xl border border-white/[.1] bg-zinc-900/60 p-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <div className="text-sm font-semibold text-zinc-100 flex items-center gap-2">
                      <Sparkles size={14} className="text-amber-300" />
                      {modName.trim()}
                      <span className="px-2 py-0.5 rounded-full text-[10px] font-mono bg-white/[.08] text-zinc-300">
                        v{version.trim() || "1.0.0"}
                      </span>
                    </div>
                    <p className="text-xs text-zinc-400 mt-1">{generated.summary}</p>
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    {targetNexus && (
                      <span className="inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[11px] font-semibold bg-amber-300/15 text-amber-200 border border-amber-300/30">
                        <ProviderBadge provider="nexus" iconOnly />
                        {detectedNexusMod?.modId || manualNexusId.trim()
                          ? `NX #${detectedNexusMod?.modId || manualNexusId.trim()}`
                          : "Nexus (Link later)"}
                      </span>
                    )}
                    {targetCurseForge && (
                      <span className="inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[11px] font-semibold bg-orange-500/15 text-orange-200 border border-orange-400/30">
                        <ProviderBadge provider="curseforge" iconOnly />
                        {linkedCf?.projectId
                          ? `CF #${linkedCf.projectId}`
                          : "CurseForge (Link later)"}
                      </span>
                    )}
                  </div>
                </div>

                <div className="grid sm:grid-cols-3 gap-2 pt-2 border-t border-white/[.07] text-[11px]">
                  <div className="rounded-lg bg-zinc-950/60 px-2.5 py-2">
                    <div className="text-zinc-500">Category</div>
                    <div className="text-zinc-200 font-medium mt-0.5">{category}</div>
                  </div>
                  <div className="rounded-lg bg-zinc-950/60 px-2.5 py-2">
                    <div className="text-zinc-500">Page Drafts Seeded</div>
                    <div className="text-emerald-300 font-medium mt-0.5 inline-flex items-center gap-1">
                      <CheckCircle2 size={11} /> Nexus BBCode + CF HTML
                    </div>
                  </div>
                  <div className="rounded-lg bg-zinc-950/60 px-2.5 py-2">
                    <div className="text-zinc-500">Staged Archive</div>
                    <div className="text-zinc-200 font-medium mt-0.5 truncate">
                      {archivePath ? fileBasename(archivePath) : "None (add anytime)"}
                    </div>
                  </div>
                </div>
              </div>

              <div className="rounded-xl border border-emerald-400/20 bg-emerald-500/[.06] px-3.5 py-2.5 text-[11px] text-emerald-200 flex items-center gap-2">
                <Link2 size={13} className="shrink-0" />
                Your new project will appear immediately in My Mods with both Nexus Mode &amp; CurseForge Mode pre-filled and ready to edit or publish.
              </div>
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="px-5 py-3 border-t border-white/[.08] bg-zinc-900/60 flex items-center justify-between gap-2">
          <div>
            {step > 1 ? (
              <button
                type="button"
                className={BTN}
                disabled={saving}
                onClick={() => setStep((s) => (s > 1 ? ((s - 1) as 1 | 2 | 3 | 4) : s))}
              >
                <ArrowLeft size={12} /> Back
              </button>
            ) : (
              <button type="button" className={BTN} onClick={onClose}>
                Cancel
              </button>
            )}
          </div>
          <div className="flex items-center gap-2">
            {step < 4 ? (
              <button
                type="button"
                className={BTN_PRIMARY}
                disabled={step === 1 && !canAdvanceStep1}
                onClick={() => setStep((s) => (s < 4 ? ((s + 1) as 1 | 2 | 3 | 4) : s))}
              >
                {step === 3 ? "Review & Finish" : "Next"} <ArrowRight size={12} />
              </button>
            ) : (
              <button
                type="button"
                className={BTN_PRIMARY}
                disabled={saving}
                onClick={() => void handleCreateProject()}
              >
                {saving ? (
                  <Loader2 size={12} className="animate-spin" />
                ) : (
                  <Check size={12} />
                )}
                Create &amp; Open in Mod Management
              </button>
            )}
          </div>
        </div>
      </div>
    </TopModalDialog>
  );
}
