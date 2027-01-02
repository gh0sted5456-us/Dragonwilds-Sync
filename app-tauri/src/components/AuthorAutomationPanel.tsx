import { useCallback, useEffect, useMemo, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import {
  CalendarClock,
  Check,
  CheckCircle2,
  Clock,
  Code2,
  Copy,
  ExternalLink,
  GitBranch,
  Loader2,
  Pause,
  Play,
  Plus,
  RefreshCw,
  Save,
  Search,
  Send,
  Sparkles,
  Trash2,
} from "lucide-react";
import { api, formatBytes } from "../lib/tauri";
import { openLink } from "../lib/providerLinks";
import {
  formatDualTimestamp,
  formatSlotOptionLabel,
  matchArchiveToActiveSlot,
  partitionNexusSlots,
  type QueuedFileUpload,
} from "../lib/authorFileSlots";
import {
  buildGitHubActionsWorkflowYaml,
  buildPowerShellSyncScript,
  formatReleaseCountdown,
  suggestPatternForGitHubAsset,
} from "../lib/authorAutomation";
import type {
  AuthorAutomationState,
  AuthorNexusFileSlot,
  GitHubAssetSlotMapping,
  GitHubReleasePreview,
  GitHubSyncCheckResult,
  GitHubSyncRule,
  TimedReleaseJob,
} from "../types";

const CARD = "rounded-xl border border-white/10 bg-zinc-900/70 p-3.5 space-y-3";
const BTN =
  "inline-flex h-8 items-center justify-center gap-1.5 rounded-lg px-2.5 text-xs font-medium border border-white/10 bg-white/[.04] hover:bg-white/[.09] text-zinc-200 disabled:opacity-40 transition-colors whitespace-nowrap";
const BTN_PRIMARY =
  "inline-flex h-8 items-center justify-center gap-1.5 rounded-lg px-3 text-xs font-semibold bg-amber-400 hover:bg-amber-300 text-zinc-950 disabled:opacity-40 transition-colors whitespace-nowrap";
const INPUT =
  "w-full h-8 rounded-lg bg-black/35 border border-white/10 px-2.5 text-xs text-zinc-100 placeholder:text-zinc-500 focus:outline-none focus:border-amber-400/50";

interface AuthorAutomationPanelProps {
  modKey: string;
  modName: string;
  nexusV3Id?: string | null;
  nexusModId?: number | null;
  curseforgeProjectId?: number | null;
  defaultGithubRepo?: string | null;
  nexusSlots: AuthorNexusFileSlot[];
  /** Currently staged Per-File Queue items so they can be scheduled as a Timed Release in 1 click */
  stagedQueue: QueuedFileUpload[];
  stagedChangelog: string;
  postChangelogToNexus: boolean;
  archiveExistingVersion: boolean;
  updateModVersion: boolean;
  cfChangelogType: "markdown" | "html" | "text";
  cfGameVersions: number[];
  onRefreshModAfterSync?: () => void;
  onNotify?: (msg: string) => void;
  onError?: (msg: string) => void;
}

function defaultScheduleDateTimeLocal(): string {
  // Default to 1 hour from now, rounded to the next 15-minute mark
  const d = new Date(Date.now() + 60 * 60 * 1000);
  d.setMinutes(Math.ceil(d.getMinutes() / 15) * 15, 0, 0);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(
    d.getHours()
  )}:${pad(d.getMinutes())}`;
}

export function AuthorAutomationPanel({
  modKey,
  modName,
  nexusV3Id,
  nexusModId,
  curseforgeProjectId,
  defaultGithubRepo,
  nexusSlots,
  stagedQueue,
  stagedChangelog,
  postChangelogToNexus,
  archiveExistingVersion,
  updateModVersion,
  cfChangelogType,
  cfGameVersions,
  onRefreshModAfterSync,
  onNotify,
  onError,
}: AuthorAutomationPanelProps) {
  const [automations, setAutomations] = useState<AuthorAutomationState>({
    githubRules: [],
    timedReleases: [],
  });
  const [loading, setLoading] = useState(false);

  // GitHub -> Nexus/CF Rule Builder (bound to active mod)
  const [ruleId, setRuleId] = useState("");
  const [githubRepo, setGithubRepo] = useState(defaultGithubRepo || "");
  const [includePrereleases, setIncludePrereleases] = useState(false);
  const [useReleaseNotes, setUseReleaseNotes] = useState(true);
  const [ruleArchivePrev, setRuleArchivePrev] = useState(true);
  const [ruleUpdateVer, setRuleUpdateVer] = useState(true);
  const [pushToCf, setPushToCf] = useState(false);
  const [cfReleaseType, setCfReleaseType] = useState<"release" | "beta" | "alpha">("release");
  const [autoPollMinutes, setAutoPollMinutes] = useState<number>(0);
  const [ruleEnabled, setRuleEnabled] = useState(true);
  const [mappings, setMappings] = useState<GitHubAssetSlotMapping[]>([]);

  const [inspectingGh, setInspectingGh] = useState(false);
  const [ghPreview, setGhPreview] = useState<GitHubReleasePreview | null>(null);
  const [savingRule, setSavingRule] = useState(false);
  const [checkingRule, setCheckingRule] = useState(false);
  const [checkResult, setCheckResult] = useState<GitHubSyncCheckResult | null>(null);
  const [runningRule, setRunningRule] = useState(false);
  const [copiedScript, setCopiedScript] = useState<"ps1" | "yml" | null>(null);

  // Timed Releases
  const [scheduleInput, setScheduleInput] = useState(defaultScheduleDateTimeLocal);
  const [savingTimed, setSavingTimed] = useState(false);
  const [runningTimedId, setRunningTimedId] = useState<string | null>(null);
  const [nowTick, setNowTick] = useState(() => Date.now());

  const partitioned = useMemo(() => partitionNexusSlots(nexusSlots), [nexusSlots]);

  const loadAutomations = useCallback(async () => {
    setLoading(true);
    try {
      const state = await api.authorGetAutomations();
      setAutomations(state);
    } catch (e) {
      onError?.(String(e));
    } finally {
      setLoading(false);
    }
  }, [onError]);

  useEffect(() => {
    void loadAutomations();
    const t = window.setInterval(() => setNowTick(Date.now()), 15_000);
    let unlisten: (() => void) | undefined;
    void listen("author-automation-updated", () => {
      void loadAutomations();
      onRefreshModAfterSync?.();
    }).then((fn) => {
      unlisten = fn;
    });
    return () => {
      clearInterval(t);
      unlisten?.();
    };
  }, [loadAutomations, onRefreshModAfterSync]);

  // Hydrate rule editor whenever active mod or saved rules change
  const modRule = useMemo(
    () => automations.githubRules.find((r) => r.modKey === modKey) ?? null,
    [automations.githubRules, modKey]
  );

  useEffect(() => {
    setGhPreview(null);
    setCheckResult(null);
    if (modRule) {
      setRuleId(modRule.id);
      setGithubRepo(modRule.githubRepo);
      setIncludePrereleases(modRule.includePrereleases);
      setUseReleaseNotes(modRule.useReleaseNotesAsChangelog);
      setRuleArchivePrev(modRule.archiveExistingVersion);
      setRuleUpdateVer(modRule.updateModVersion);
      setPushToCf(modRule.pushToCurseforge);
      setCfReleaseType(modRule.cfReleaseType);
      setAutoPollMinutes(modRule.autoPollMinutes);
      setRuleEnabled(modRule.enabled);
      setMappings(modRule.mappings);
    } else {
      setRuleId("");
      setGithubRepo(defaultGithubRepo || "");
      setIncludePrereleases(false);
      setUseReleaseNotes(true);
      setRuleArchivePrev(true);
      setRuleUpdateVer(true);
      setPushToCf(false);
      setCfReleaseType("release");
      setAutoPollMinutes(0);
      setRuleEnabled(true);
      setMappings([]);
    }
  }, [modKey, modRule, defaultGithubRepo]);

  const modTimedReleases = useMemo(
    () => automations.timedReleases.filter((j) => j.modKey === modKey),
    [automations.timedReleases, modKey]
  );

  const buildRulePayload = (): GitHubSyncRule => ({
    id: ruleId,
    modKey,
    modName,
    nexusV3Id: nexusV3Id ?? null,
    nexusModId: nexusModId ?? null,
    curseforgeProjectId: curseforgeProjectId ?? null,
    githubRepo: githubRepo.trim(),
    includePrereleases,
    useReleaseNotesAsChangelog: useReleaseNotes,
    archiveExistingVersion: ruleArchivePrev,
    updateModVersion: ruleUpdateVer,
    pushToCurseforge: pushToCf,
    cfReleaseType,
    cfGameVersions,
    mappings,
    enabled: ruleEnabled,
    autoPollMinutes,
    lastCheckedAt: modRule?.lastCheckedAt ?? null,
    lastSyncedVersion: modRule?.lastSyncedVersion ?? null,
    lastStatus: modRule?.lastStatus ?? null,
    lastMessage: modRule?.lastMessage ?? null,
  });

  const handleInspectGitHub = async () => {
    if (!githubRepo.trim()) return;
    setInspectingGh(true);
    setCheckResult(null);
    try {
      const rel = await api.authorInspectGitHubRelease(
        githubRepo.trim(),
        includePrereleases
      );
      setGhPreview(rel);
      if (rel.assets.length > 0) {
        const allNames = rel.assets.map((a) => a.name);
        const autoMappings: GitHubAssetSlotMapping[] = rel.assets.map((asset) => {
          const pattern = suggestPatternForGitHubAsset(asset.name, allNames);
          const cleanBase = asset.name
            .replace(/\.(zip|7z|rar)$/i, "")
            .replace(/(?:^|[\s._-])v?\d+\.\d+(?:\.\d+){0,3}(?:$|[\s._-])/gi, " ")
            .replace(/[_-]+/g, " ")
            .trim();
          const matched = matchArchiveToActiveSlot(
            cleanBase,
            nexusSlots,
            undefined,
            asset.name
          );
          return {
            pattern,
            slotId: matched.slot?.id ?? "",
            slotName: matched.slot?.name ?? cleanBase,
            displayName: matched.slot?.name ?? cleanBase,
            category: matched.category,
            isPrimary: matched.isPrimary,
            toNexus: true,
            toCurseforge: pushToCf && Boolean(curseforgeProjectId),
          };
        });
        setMappings(autoMappings);
        onNotify?.(
          `Found GitHub ${rel.tagName} with ${rel.assets.length} archive asset(s) and auto-mapped to active Nexus slots.`
        );
      } else {
        onNotify?.(`Found GitHub ${rel.tagName}, but it has no .zip/.7z/.rar release assets.`);
      }
    } catch (e) {
      onError?.(String(e));
    } finally {
      setInspectingGh(false);
    }
  };

  const handleSaveRule = async (): Promise<GitHubSyncRule | null> => {
    if (!githubRepo.trim()) {
      onError?.("Enter a GitHub repository (owner/repo) first.");
      return null;
    }
    setSavingRule(true);
    try {
      const next = await api.authorSaveGitHubSyncRule(buildRulePayload());
      setAutomations(next);
      const saved = next.githubRules.find((r) => r.modKey === modKey) ?? null;
      if (saved) setRuleId(saved.id);
      onNotify?.(`Saved GitHub → Nexus automation rule for ${modName}.`);
      return saved;
    } catch (e) {
      onError?.(String(e));
      return null;
    } finally {
      setSavingRule(false);
    }
  };

  const handleCheckVersionDryRun = async () => {
    const saved = await handleSaveRule();
    if (!saved) return;
    setCheckingRule(true);
    setCheckResult(null);
    try {
      const res = await api.authorCheckGitHubSyncRule(saved.id);
      setCheckResult(res);
      await loadAutomations();
      onNotify?.(res.summary);
    } catch (e) {
      onError?.(String(e));
    } finally {
      setCheckingRule(false);
    }
  };

  const handleRunSync = async (force = false) => {
    const saved = await handleSaveRule();
    if (!saved) return;
    setRunningRule(true);
    try {
      const updated = await api.authorRunGitHubSyncRule(saved.id, force);
      await loadAutomations();
      onRefreshModAfterSync?.();
      onNotify?.(updated.lastMessage || `Completed GitHub sync for ${modName}.`);
    } catch (e) {
      onError?.(String(e));
    } finally {
      setRunningRule(false);
    }
  };

  const handleScheduleFromQueue = async () => {
    const pending = stagedQueue.filter(
      (q) => q.status !== "done" && (q.toNexus || q.toCurseForge)
    );
    if (pending.length === 0) {
      onError?.("Add at least one file in the Upload & Slots queue first to schedule a timed release.");
      return;
    }
    const localDate = new Date(scheduleInput);
    if (Number.isNaN(localDate.getTime())) {
      onError?.("Choose a valid date and time for the timed release.");
      return;
    }
    setSavingTimed(true);
    try {
      const job: TimedReleaseJob = {
        id: "",
        modKey,
        modName,
        nexusV3Id: nexusV3Id ?? null,
        nexusModId: nexusModId ?? null,
        curseforgeProjectId: curseforgeProjectId ?? null,
        scheduledAtUtc: localDate.toISOString(),
        changelog: stagedChangelog.trim(),
        postChangelogToNexus,
        archiveExistingVersion,
        updateModVersion,
        cfChangelogType,
        cfGameVersions,
        files: pending.map((f) => ({
          archivePath: f.archivePath,
          displayName: f.displayName,
          version: f.version,
          nexusSlotId: f.nexusSlotId,
          nexusCategory: f.nexusCategory,
          fileDescription: f.fileDescription,
          customChangelog: f.customChangelog?.trim() || null,
          isPrimary: Boolean(f.isPrimary),
          toNexus: f.toNexus,
          toCurseforge: f.toCurseForge,
          cfReleaseType: f.cfReleaseType,
        })),
        status: "scheduled",
        createdAt: new Date().toISOString(),
      };
      const next = await api.authorSaveTimedRelease(job);
      setAutomations(next);
      const dual = formatDualTimestamp(job.scheduledAtUtc);
      onNotify?.(
        `Scheduled timed release (${pending.length} file${pending.length === 1 ? "" : "s"}) for ${
          dual ? `${dual.local} local (${dual.utc})` : job.scheduledAtUtc
        }.`
      );
    } catch (e) {
      onError?.(String(e));
    } finally {
      setSavingTimed(false);
    }
  };

  const previewDualSchedule = useMemo(() => {
    const d = new Date(scheduleInput);
    if (Number.isNaN(d.getTime())) return null;
    return {
      iso: d.toISOString(),
      dual: formatDualTimestamp(d.toISOString()),
      countdown: formatReleaseCountdown(d.toISOString(), nowTick),
    };
  }, [scheduleInput, nowTick]);

  const pendingQueueCount = stagedQueue.filter(
    (q) => q.status !== "done" && (q.toNexus || q.toCurseForge)
  ).length;

  return (
    <div className="space-y-4">
      {/* ==================== 1. GITHUB RELEASE -> NEXUS / CURSEFORGE SYNC ==================== */}
      <section className={CARD}>
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div>
            <h3 className="text-xs font-semibold text-amber-200 flex items-center gap-1.5">
              <GitBranch size={14} /> GitHub Release → Nexus Mods Auto-Sync
              {modRule?.lastSyncedVersion && (
                <span className="px-1.5 py-0.2 rounded-full text-[10px] font-mono bg-emerald-500/15 text-emerald-300 border border-emerald-400/30">
                  Last synced v{modRule.lastSyncedVersion}
                </span>
              )}
            </h3>
            <p className="text-[11px] text-zinc-400">
              Pulls release archives from GitHub and pushes them to your active Nexus slots (with optional CurseForge mirror). Checks Nexus live version first so identical versions are never re-uploaded.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              className={BTN}
              disabled={loading}
              onClick={() => void loadAutomations()}
            >
              <RefreshCw size={12} className={loading ? "animate-spin" : ""} /> Refresh
            </button>
            {modRule && (
              <button
                type="button"
                className="inline-flex h-8 items-center justify-center gap-1 rounded-lg px-2.5 text-xs font-medium border border-rose-400/25 bg-rose-500/10 hover:bg-rose-500/20 text-rose-200"
                onClick={async () => {
                  const next = await api.authorDeleteGitHubSyncRule(modRule.id);
                  setAutomations(next);
                  onNotify?.("Removed GitHub sync rule.");
                }}
              >
                <Trash2 size={12} /> Delete Rule
              </button>
            )}
          </div>
        </div>

        {/* GitHub Repo + Inspect */}
        <div className="flex flex-wrap items-end gap-2">
          <label className="flex-1 min-w-[220px] text-xs text-zinc-400">
            GitHub Repository (owner/repo)
            <input
              className={`${INPUT} mt-1 font-mono`}
              placeholder="RSDW-Modding-Community/RuneSchema"
              value={githubRepo}
              onChange={(e) => setGithubRepo(e.target.value)}
            />
          </label>
          <label className="w-40 text-xs text-zinc-400">
            Auto-Poll (while open)
            <select
              className={`${INPUT} mt-1`}
              value={autoPollMinutes}
              onChange={(e) => setAutoPollMinutes(Number(e.target.value))}
            >
              <option value={0}>Manual / On-demand</option>
              <option value={15}>Every 15 min</option>
              <option value={30}>Every 30 min</option>
              <option value={60}>Every 60 min</option>
            </select>
          </label>
          <button
            type="button"
            className={BTN}
            disabled={inspectingGh || !githubRepo.trim()}
            onClick={() => void handleInspectGitHub()}
          >
            {inspectingGh ? (
              <Loader2 size={12} className="animate-spin" />
            ) : (
              <Search size={12} />
            )}
            Inspect Latest Release
          </button>
        </div>

        {/* Options row */}
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-[11px] text-zinc-300">
          <label className="inline-flex items-center gap-1.5 cursor-pointer text-amber-200">
            <input
              type="checkbox"
              className="accent-amber-400"
              checked={useReleaseNotes}
              onChange={(e) => setUseReleaseNotes(e.target.checked)}
            />
            Use GitHub release notes as changelog
          </label>
          <label className="inline-flex items-center gap-1.5 cursor-pointer">
            <input
              type="checkbox"
              className="accent-amber-400"
              checked={ruleArchivePrev}
              onChange={(e) => setRuleArchivePrev(e.target.checked)}
            />
            Archive previous version
          </label>
          <label className="inline-flex items-center gap-1.5 cursor-pointer">
            <input
              type="checkbox"
              className="accent-amber-400"
              checked={ruleUpdateVer}
              onChange={(e) => setRuleUpdateVer(e.target.checked)}
            />
            Update mod version
          </label>
          <label className="inline-flex items-center gap-1.5 cursor-pointer">
            <input
              type="checkbox"
              className="accent-amber-400"
              checked={includePrereleases}
              onChange={(e) => setIncludePrereleases(e.target.checked)}
            />
            Include pre-releases
          </label>
          <label className="inline-flex items-center gap-1.5 cursor-pointer text-orange-200">
            <input
              type="checkbox"
              className="accent-orange-400"
              disabled={!curseforgeProjectId}
              checked={pushToCf && Boolean(curseforgeProjectId)}
              onChange={(e) => setPushToCf(e.target.checked)}
            />
            Also push to CurseForge{" "}
            {!curseforgeProjectId && (
              <span className="text-zinc-500">(link CF later under Permissions &amp; Links)</span>
            )}
          </label>
          {pushToCf && Boolean(curseforgeProjectId) && (
            <select
              className="h-6 rounded bg-black/50 border border-white/10 px-1.5 text-[10.5px] text-zinc-200"
              value={cfReleaseType}
              onChange={(e) =>
                setCfReleaseType(e.target.value as "release" | "beta" | "alpha")
              }
            >
              <option value="release">CF Release</option>
              <option value="beta">CF Beta</option>
              <option value="alpha">CF Alpha</option>
            </select>
          )}
        </div>

        {/* Asset -> Active Nexus Slot Mapping Table */}
        <div className="space-y-2">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-semibold text-zinc-300">
              GitHub Asset → Active Nexus Slot Mappings ({mappings.length})
            </span>
            <button
              type="button"
              className="inline-flex h-7 items-center gap-1 rounded-md border border-white/10 bg-white/[.04] hover:bg-white/[.09] px-2 text-[11px] text-zinc-200"
              onClick={() =>
                setMappings((prev) => [
                  ...prev,
                  {
                    pattern: "*.zip",
                    slotId: partitioned.active[0]?.id ?? "",
                    slotName: partitioned.active[0]?.name ?? modName,
                    displayName: partitioned.active[0]?.name ?? modName,
                    category: "main",
                    isPrimary: Boolean(partitioned.active[0]?.isPrimary),
                    toNexus: true,
                    toCurseforge: pushToCf && Boolean(curseforgeProjectId),
                  },
                ])
              }
            >
              <Plus size={11} /> Add Mapping
            </button>
          </div>

          {mappings.length === 0 ? (
            <p className="text-[11px] text-zinc-500 rounded-lg border border-dashed border-white/10 p-3 text-center">
              Enter your GitHub repo and click <strong>Inspect Latest Release</strong> to auto-discover release zips (e.g. RuneSchema, Core, Helpy) and map them to your active Nexus slots automatically.
            </p>
          ) : (
            <div className="divide-y divide-white/[.06] rounded-lg border border-white/10 bg-black/30">
              {mappings.map((m, idx) => (
                <div key={idx} className="p-2.5 grid sm:grid-cols-12 gap-2 items-center text-xs">
                  <input
                    className={`${INPUT} sm:col-span-4 font-mono`}
                    placeholder="RuneSchema-*-Vortex.zip, !*core*"
                    title="Wildcard pattern (* and ?). Append , !*exclude* to avoid matching sibling zips."
                    value={m.pattern}
                    onChange={(e) =>
                      setMappings((prev) =>
                        prev.map((x, i) => (i === idx ? { ...x, pattern: e.target.value } : x))
                      )
                    }
                  />
                  <select
                    className={`${INPUT} sm:col-span-3`}
                    value={m.slotId}
                    onChange={(e) => {
                      const nextId = e.target.value;
                      const slot = nexusSlots.find((s) => s.id === nextId);
                      const cat = (slot?.category || "").toLowerCase();
                      setMappings((prev) =>
                        prev.map((x, i) =>
                          i === idx
                            ? {
                                ...x,
                                slotId: nextId,
                                slotName: slot?.name ?? x.slotName,
                                displayName: slot?.name ?? x.displayName,
                                isPrimary: Boolean(slot?.isPrimary),
                                category:
                                  cat === "optional"
                                    ? "optional"
                                    : cat === "miscellaneous" || cat === "misc"
                                      ? "miscellaneous"
                                      : "main",
                              }
                            : x
                        )
                      );
                    }}
                  >
                    <option value="">+ New Nexus slot</option>
                    {partitioned.active.length > 0 && (
                      <optgroup label={`Active Slots (${partitioned.active.length})`}>
                        {partitioned.active.map((s) => (
                          <option key={s.id} value={s.id}>
                            {formatSlotOptionLabel(s)}
                          </option>
                        ))}
                      </optgroup>
                    )}
                    {partitioned.inactive.length > 0 && (
                      <optgroup label={`Old & Archived (${partitioned.inactive.length})`}>
                        {partitioned.inactive.map((s) => (
                          <option key={s.id} value={s.id}>
                            {formatSlotOptionLabel(s)}
                          </option>
                        ))}
                      </optgroup>
                    )}
                  </select>
                  <input
                    className={`${INPUT} sm:col-span-2`}
                    placeholder="Display name"
                    value={m.displayName}
                    onChange={(e) =>
                      setMappings((prev) =>
                        prev.map((x, i) => (i === idx ? { ...x, displayName: e.target.value } : x))
                      )
                    }
                  />
                  <select
                    className={`${INPUT} sm:col-span-2`}
                    value={m.category}
                    onChange={(e) =>
                      setMappings((prev) =>
                        prev.map((x, i) =>
                          i === idx
                            ? {
                                ...x,
                                category: e.target.value as "main" | "optional" | "miscellaneous",
                              }
                            : x
                        )
                      )
                    }
                  >
                    <option value="main">Main</option>
                    <option value="optional">Optional</option>
                    <option value="miscellaneous">Misc</option>
                  </select>
                  <div className="sm:col-span-1 flex items-center justify-end gap-1">
                    <button
                      type="button"
                      onClick={() => setMappings((prev) => prev.filter((_, i) => i !== idx))}
                      className="inline-flex h-7 w-7 items-center justify-center rounded-md bg-white/[.05] hover:bg-rose-500/20 text-zinc-400 hover:text-rose-300"
                      title="Remove mapping"
                    >
                      <Trash2 size={12} />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Action Bar + Standalone Script Export */}
        <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              className={BTN}
              disabled={savingRule || !githubRepo.trim()}
              onClick={() => void handleSaveRule()}
            >
              {savingRule ? <Loader2 size={12} className="animate-spin" /> : <Save size={12} />}
              Save Rule
            </button>
            <button
              type="button"
              className={BTN}
              disabled={checkingRule || !githubRepo.trim() || mappings.length === 0}
              onClick={() => void handleCheckVersionDryRun()}
              title="Checks live Nexus version vs GitHub latest release without uploading"
            >
              {checkingRule ? (
                <Loader2 size={12} className="animate-spin" />
              ) : (
                <Sparkles size={12} />
              )}
              Check Version (Dry-Run)
            </button>
            <button
              type="button"
              className={BTN_PRIMARY}
              disabled={runningRule || !githubRepo.trim() || mappings.length === 0}
              onClick={() => void handleRunSync(false)}
            >
              {runningRule ? <Loader2 size={12} className="animate-spin" /> : <Send size={12} />}
              Sync Now (If Newer)
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              className={BTN}
              disabled={!githubRepo.trim()}
              onClick={async () => {
                await navigator.clipboard.writeText(buildPowerShellSyncScript(buildRulePayload()));
                setCopiedScript("ps1");
                window.setTimeout(() => setCopiedScript(null), 2000);
                onNotify?.("Copied standalone PowerShell GitHub → Nexus sync script.");
              }}
              title="Copy standalone PowerShell script (checks Nexus version first)"
            >
              {copiedScript === "ps1" ? (
                <Check size={12} className="text-emerald-300" />
              ) : (
                <Code2 size={12} />
              )}
              Copy PowerShell
            </button>
            <button
              type="button"
              className={BTN}
              disabled={!githubRepo.trim()}
              onClick={async () => {
                await navigator.clipboard.writeText(
                  buildGitHubActionsWorkflowYaml(buildRulePayload())
                );
                setCopiedScript("yml");
                window.setTimeout(() => setCopiedScript(null), 2000);
                onNotify?.("Copied GitHub Actions .yml workflow for automated releases.");
              }}
              title="Copy GitHub Actions workflow (.github/workflows/sync-nexus.yml)"
            >
              {copiedScript === "yml" ? (
                <Check size={12} className="text-emerald-300" />
              ) : (
                <Copy size={12} />
              )}
              Copy GH Actions YAML
            </button>
          </div>
        </div>

        {/* Dry-Run Check Result / Last Run Status */}
        {checkResult && (
          <div
            className={`rounded-lg border p-3 space-y-2 text-xs ${
              checkResult.updateNeeded
                ? "border-amber-400/35 bg-amber-500/[.08]"
                : "border-emerald-400/30 bg-emerald-500/[.08]"
            }`}
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-semibold text-zinc-100">{checkResult.summary}</span>
              {checkResult.release.htmlUrl && (
                <button
                  type="button"
                  onClick={() => openLink(checkResult.release.htmlUrl)}
                  className="text-[11px] text-amber-300 hover:underline inline-flex items-center gap-1"
                >
                  GitHub {checkResult.release.tagName} <ExternalLink size={11} />
                </button>
              )}
            </div>
            {checkResult.matchedAssets.length > 0 && (
              <div className="space-y-1 text-[11px]">
                {checkResult.matchedAssets.map((m, i) => (
                  <div
                    key={i}
                    className="flex flex-wrap items-center justify-between gap-2 rounded bg-black/30 px-2.5 py-1.5"
                  >
                    <span className="font-mono text-zinc-200">
                      {m.assetName}{" "}
                      <span className="text-zinc-500">({formatBytes(m.assetSize)})</span>
                    </span>
                    <span className="text-zinc-300">
                      → <strong>{m.displayName}</strong> [{m.category}
                      {m.isPrimary ? " ★" : ""}] ·{" "}
                      {m.needsUpload ? (
                        <span className="text-amber-300 font-semibold">
                          Will update (v{m.slotCurrentVersion || "none"} → v
                          {checkResult.githubVersion})
                        </span>
                      ) : (
                        <span className="text-emerald-300">
                          Up to date (v{m.slotCurrentVersion || checkResult.githubVersion})
                        </span>
                      )}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {!checkResult && modRule?.lastMessage && (
          <div className="rounded-lg border border-white/10 bg-black/30 px-3 py-2 text-[11px] text-zinc-300 flex flex-wrap items-center justify-between gap-2">
            <span>{modRule.lastMessage}</span>
            {modRule.lastCheckedAt && (
              <span className="text-zinc-500">
                Checked {formatDualTimestamp(modRule.lastCheckedAt)?.local}
              </span>
            )}
          </div>
        )}

        {ghPreview && !checkResult && (
          <div className="rounded-lg border border-white/10 bg-black/25 px-3 py-2 text-[11px] text-zinc-400">
            Latest release on GitHub: <strong className="text-zinc-200">{ghPreview.tagName}</strong>{" "}
            ({ghPreview.assets.length} archive asset{ghPreview.assets.length === 1 ? "" : "s"})
          </div>
        )}
      </section>

      {/* ==================== 2. TIMED / SCHEDULED RELEASES ==================== */}
      <section className={CARD}>
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div>
            <h3 className="text-xs font-semibold text-sky-200 flex items-center gap-1.5">
              <CalendarClock size={14} /> Timed Releases ({modTimedReleases.length})
            </h3>
            <p className="text-[11px] text-zinc-400">
              Schedule your staged Per-File Upload Queue + Release Changelog to publish automatically at an exact Local / Nexus UTC time while Dragonwilds Sync is running.
            </p>
          </div>
        </div>

        <div className="rounded-lg border border-white/10 bg-black/30 p-3 flex flex-wrap items-end justify-between gap-3">
          <div className="flex flex-wrap items-end gap-3 flex-1">
            <label className="text-xs text-zinc-400">
              Release Date &amp; Time (Local)
              <input
                type="datetime-local"
                className={`${INPUT} mt-1 w-52`}
                value={scheduleInput}
                onChange={(e) => setScheduleInput(e.target.value)}
              />
            </label>
            {previewDualSchedule?.dual && (
              <div className="pb-1 text-[11px] text-zinc-300 space-y-0.5">
                <div className="flex items-center gap-1.5">
                  <Clock size={11.5} className="text-amber-300" />
                  <span>
                    Nexus/CF Server:{" "}
                    <strong className="text-amber-200">{previewDualSchedule.dual.utc}</strong>
                  </span>
                  <span className="px-1.5 py-0.2 rounded bg-sky-500/20 text-sky-200 font-semibold text-[10px]">
                    {previewDualSchedule.countdown}
                  </span>
                </div>
                <div className="text-zinc-400">
                  Will publish{" "}
                  <strong className="text-zinc-200">
                    {pendingQueueCount} queued file{pendingQueueCount === 1 ? "" : "s"}
                  </strong>
                  {stagedChangelog.trim() ? " + staged changelog" : " (no changelog)"}
                </div>
              </div>
            )}
          </div>
          <button
            type="button"
            className={BTN_PRIMARY}
            disabled={savingTimed || pendingQueueCount === 0}
            onClick={() => void handleScheduleFromQueue()}
          >
            {savingTimed ? (
              <Loader2 size={12} className="animate-spin" />
            ) : (
              <CalendarClock size={12} />
            )}
            Schedule Staged Queue ({pendingQueueCount})
          </button>
        </div>

        {modTimedReleases.length === 0 ? (
          <p className="text-xs text-zinc-500 py-2 text-center">
            No timed releases scheduled for {modName} yet. Stage files in <strong>Upload &amp; Slots</strong>, then pick a release time above.
          </p>
        ) : (
          <div className="divide-y divide-white/[.06] rounded-lg border border-white/10 bg-black/30">
            {modTimedReleases.map((job) => {
              const dual = formatDualTimestamp(job.scheduledAtUtc);
              const countdown = formatReleaseCountdown(job.scheduledAtUtc, nowTick);
              const isBusy = runningTimedId === job.id || job.status === "running";
              return (
                <div key={job.id} className="p-3 space-y-1.5 text-xs">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <span
                        className={`px-1.5 py-0.5 rounded text-[10px] font-semibold uppercase ${
                          job.status === "completed"
                            ? "bg-emerald-500/20 text-emerald-300"
                            : job.status === "failed"
                              ? "bg-rose-500/20 text-rose-200"
                              : job.status === "paused"
                                ? "bg-zinc-500/20 text-zinc-300"
                                : job.status === "running"
                                  ? "bg-amber-400/25 text-amber-200"
                                  : "bg-sky-500/20 text-sky-200"
                        }`}
                      >
                        {job.status}
                      </span>
                      <span className="font-semibold text-zinc-100">
                        {dual ? `${dual.local} local · ${dual.utc}` : job.scheduledAtUtc}
                      </span>
                      {job.status === "scheduled" && (
                        <span className="text-[11px] text-amber-300 font-medium">{countdown}</span>
                      )}
                    </div>
                    <div className="flex items-center gap-1.5">
                      {(job.status === "scheduled" || job.status === "paused" || job.status === "failed") && (
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={async () => {
                            setRunningTimedId(job.id);
                            try {
                              const res = await api.authorRunTimedReleaseNow(job.id);
                              await loadAutomations();
                              onRefreshModAfterSync?.();
                              onNotify?.(res.lastMessage || "Timed release executed.");
                            } catch (e) {
                              onError?.(String(e));
                            } finally {
                              setRunningTimedId(null);
                            }
                          }}
                          className="inline-flex h-7 items-center gap-1 rounded-md bg-amber-400/20 hover:bg-amber-400 hover:text-zinc-950 text-amber-200 px-2 text-[11px] font-semibold"
                        >
                          {isBusy ? (
                            <Loader2 size={11} className="animate-spin" />
                          ) : (
                            <Play size={11} />
                          )}
                          Run Now
                        </button>
                      )}
                      {(job.status === "scheduled" || job.status === "paused") && (
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={async () => {
                            const nextStatus = job.status === "paused" ? "scheduled" : "paused";
                            const next = await api.authorUpdateTimedReleaseStatus(
                              job.id,
                              nextStatus
                            );
                            setAutomations(next);
                          }}
                          className="inline-flex h-7 items-center gap-1 rounded-md bg-white/[.06] hover:bg-white/[.12] text-zinc-200 px-2 text-[11px]"
                        >
                          {job.status === "paused" ? <Play size={11} /> : <Pause size={11} />}
                          {job.status === "paused" ? "Resume" : "Pause"}
                        </button>
                      )}
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={async () => {
                          const next = await api.authorDeleteTimedRelease(job.id);
                          setAutomations(next);
                        }}
                        className="inline-flex h-7 w-7 items-center justify-center rounded-md bg-white/[.05] hover:bg-rose-500/20 text-zinc-400 hover:text-rose-300"
                        title="Delete scheduled release"
                      >
                        <Trash2 size={12} />
                      </button>
                    </div>
                  </div>
                  <div className="text-[11px] text-zinc-400">
                    {job.files.length} file{job.files.length === 1 ? "" : "s"}:{" "}
                    {job.files.map((f) => `${f.displayName} v${f.version}`).join(" · ")}
                  </div>
                  {job.lastMessage && (
                    <p
                      className={`text-[11px] flex items-center gap-1 ${
                        job.status === "failed" ? "text-rose-300" : "text-emerald-300"
                      }`}
                    >
                      {job.status === "completed" && <CheckCircle2 size={11} />}
                      {job.lastMessage}
                    </p>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}
