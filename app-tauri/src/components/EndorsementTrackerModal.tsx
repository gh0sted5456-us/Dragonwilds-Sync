import { useEffect, useMemo, useState } from "react";
import {
  CheckCircle2,
  Clock,
  ExternalLink,
  Heart,
  Loader2,
  Package,
  RefreshCw,
  SkipForward,
  Sparkles,
  Star,
  X,
} from "lucide-react";
import {
  DEFAULT_SNOOZE_MS,
  ENDORSE_REMINDER_DELAY_MS,
  formatModUsageStats,
  hydrateEndorsementMetadata,
  isReadyForEndorsementReminder,
  isSelfOwnedModForEndorsement,
  markEndorsementStatus,
  markGitHubStarred,
  needsMetadataHydration,
  snoozeAllPendingEndorsements,
  snoozeEndorsementReminder,
  syncApiEndorsements,
  useTrackedEndorsements,
  type TrackedEndorsement,
} from "../lib/endorsementTracker";
import {
  isVerifiedSelfAuthor,
  registerApiAuthorMapping,
  useVerifiedAuthor,
} from "../lib/verifiedAuthor";
import { cachedSnapshot } from "./SourceCard";
import { openLink } from "../lib/providerLinks";
import { api } from "../lib/tauri";
import { TopModalDialog } from "./TopModalDialog";

interface EndorsementTrackerModalProps {
  open: boolean;
  nexusConfigured: boolean;
  onClose: () => void;
  onEndorseSuccess?: () => void;
}

type TrackerTab = "awaiting" | "endorsed" | "skipped";

const COMMUNITY_GITHUB_REPOS = [
  { repo: "gh0sted5456-us/Dragonwilds-Sync", label: "Dragonwilds: Sync" },
  { repo: "gh0sted5456-us/RuneSchema", label: "RuneSchema" },
  { repo: "gh0sted5456-us/RSDW-SettingsMenu", label: "Settings Menu" },
];

export function EndorsementTrackerModal({
  open,
  nexusConfigured,
  onClose,
  onEndorseSuccess,
}: EndorsementTrackerModalProps) {
  const trackedMap = useTrackedEndorsements();
  const verifiedAuthor = useVerifiedAuthor();
  const [tab, setTab] = useState<TrackerTab>("awaiting");
  const [syncing, setSyncing] = useState(false);
  const [hydrating, setHydrating] = useState(false);
  const [busyId, setBusyId] = useState<number | null>(null);
  const [busyRepo, setBusyRepo] = useState<string | null>(null);
  const [githubConnected, setGithubConnected] = useState(false);
  const [starredRepos, setStarredRepos] = useState<Record<string, boolean>>({});
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const { allEntries, selfOwnedCount } = useMemo(() => {
    const raw = Object.values(trackedMap);
    let ownCount = 0;
    const filtered = raw.filter((e) => {
      const own =
        isSelfOwnedModForEndorsement(e, verifiedAuthor) ||
        isVerifiedSelfAuthor(e.author, verifiedAuthor.username, {
          nexusModId: e.nexusModId > 0 ? e.nexusModId : undefined,
          identity: verifiedAuthor,
        });
      if (own) ownCount += 1;
      return !own;
    });
    filtered.sort(
      (a, b) =>
        b.playtimeSeconds - a.playtimeSeconds ||
        b.downloadedAt - a.downloadedAt
    );
    return { allEntries: filtered, selfOwnedCount: ownCount };
  }, [trackedMap, verifiedAuthor]);

  const nowMs = Date.now();
  const awaiting = useMemo(
    () => allEntries.filter((e) => e.status === "pending"),
    [allEntries]
  );
  const readyNow = useMemo(
    () => awaiting.filter((e) => isReadyForEndorsementReminder(e, nowMs, verifiedAuthor)),
    [awaiting, nowMs, verifiedAuthor]
  );
  const endorsed = useMemo(
    () => allEntries.filter((e) => e.status === "endorsed"),
    [allEntries]
  );
  const skipped = useMemo(
    () => allEntries.filter((e) => e.status === "skipped"),
    [allEntries]
  );

  const totalPlayHours = useMemo(() => {
    const secs = allEntries.reduce((acc, e) => acc + (e.playtimeSeconds || 0), 0);
    return secs / 3600;
  }, [allEntries]);

  const maxDaysActive = useMemo(() => {
    return allEntries.reduce((max, e) => {
      const days = Math.floor((nowMs - e.firstEnabledAt) / (24 * 60 * 60 * 1000));
      return Math.max(max, days);
    }, 0);
  }, [allEntries, nowMs]);

  async function syncWithNexus() {
    if (!nexusConfigured || syncing) return;
    setSyncing(true);
    setError(null);
    setNotice(null);
    try {
      const list = await api.getNexusUserEndorsements();
      syncApiEndorsements(list);
      const endorsedCount = list.filter((x) => /^endorsed$/i.test(x.status)).length;
      setNotice(
        `Synced with Nexus Mods (${endorsedCount} endorsed Dragonwilds mod${endorsedCount === 1 ? "" : "s"} found on your account).`
      );
      onEndorseSuccess?.();
    } catch (e) {
      setError(String(e));
    } finally {
      setSyncing(false);
    }
  }

  useEffect(() => {
    if (!open) return;
    if (nexusConfigured) {
      void syncWithNexus();
    }
    // Hydrate any tracked mods missing a real title, author, or thumbnail icon
    let cancelled = false;
    const missing = Object.values(trackedMap).filter((e) => needsMetadataHydration(e));
    if (missing.length > 0) {
      const toFetch: TrackedEndorsement[] = [];
      for (const entry of missing) {
        const snap = cachedSnapshot({ project: entry.nexusModId, page: entry.pageUrl });
        if (snap) {
          hydrateEndorsementMetadata(entry.nexusModId, {
            modName: snap.title,
            author: snap.author,
            version: snap.fileVersion,
            pictureUrl: snap.image,
            pageUrl: snap.page,
          });
          if (snap.title && snap.image && snap.author) continue;
        }
        if (entry.nexusModId > 0) {
          toFetch.push(entry);
        }
      }
      if (toFetch.length > 0) {
        setHydrating(true);
        void (async () => {
          try {
            const batchSize = 4;
            for (let i = 0; i < toFetch.length && !cancelled; i += batchSize) {
              const slice = toFetch.slice(i, i + batchSize);
              await Promise.allSettled(
                slice.map(async (entry) => {
                  const detail = await api.getNexusModDetail(entry.nexusModId);
                  if (cancelled || !detail) return;
                  if (detail.author || detail.uploaderName) {
                    registerApiAuthorMapping({
                      author: detail.author,
                      uploaderName: detail.uploaderName,
                      uploaderMemberId: detail.uploaderMemberId,
                      modId: detail.modId,
                    });
                  }
                  hydrateEndorsementMetadata(entry.nexusModId, {
                    modName: detail.name,
                    author: detail.author || detail.uploaderName || null,
                    version: detail.version,
                    pictureUrl: detail.pictureUrl,
                    pageUrl: `https://www.nexusmods.com/runescapedragonwilds/mods/${detail.modId}`,
                  });
                })
              );
            }
          } finally {
            if (!cancelled) setHydrating(false);
          }
        })();
      }
    }
    // Check GitHub token & star status for community open-source repos
    api
      .authorPublishStatus()
      .then(async (st) => {
        if (cancelled) return;
        setGithubConnected(Boolean(st.githubConfigured));
        if (st.githubConfigured) {
          const results = await Promise.allSettled(
            COMMUNITY_GITHUB_REPOS.map(async (r) => ({
              repo: r.repo,
              starred: await api.checkGitHubRepoStarred(r.repo),
            }))
          );
          if (cancelled) return;
          const next: Record<string, boolean> = {};
          for (const res of results) {
            if (res.status === "fulfilled") {
              next[res.value.repo] = res.value.starred;
            }
          }
          setStarredRepos((prev) => ({ ...prev, ...next }));
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [open, nexusConfigured]);

  async function handleStarRepo(repo: string, trackedModId?: number) {
    setBusyRepo(repo);
    setError(null);
    setNotice(null);
    try {
      if (githubConnected) {
        const msg = await api.starGitHubRepo(repo);
        setStarredRepos((prev) => ({ ...prev, [repo]: true }));
        if (trackedModId) markGitHubStarred(trackedModId, true);
        setNotice(msg);
      } else {
        await openLink(`https://github.com/${repo}`);
        setNotice(`Opened ${repo} on GitHub (connect a GitHub token in Profile & Accounts for 1-click starring).`);
      }
    } catch (e) {
      setError(String(e));
    } finally {
      setBusyRepo(null);
    }
  }

  if (!open) return null;

  async function handleEndorse(entry: TrackedEndorsement) {
    setBusyId(entry.nexusModId);
    setError(null);
    setNotice(null);
    const isCf = entry.provider === "curseforge" || entry.nexusModId < 0;
    try {
      if (isCf) {
        // CurseForge's public API is read-only; open directly in Sync's persistent browser session
        await api.browseCurseforge(entry.pageUrl);
        setNotice(
          `Opened ${entry.modName} on CurseForge — click Follow/Support there, then click “I Supported It” here.`
        );
      } else if (nexusConfigured) {
        const msg = await api.endorseNexusModDirect(
          entry.nexusModId,
          entry.version || undefined
        );
        markEndorsementStatus(entry.nexusModId, "endorsed", "api");
        setNotice(`${entry.modName}: ${msg}`);
        onEndorseSuccess?.();
      } else {
        await openLink(entry.pageUrl);
        setNotice(
          `Opened ${entry.modName} on Nexus Mods — once you endorse there, click “I Endorsed It” below.`
        );
      }
    } catch (e) {
      setError(String(e));
    } finally {
      setBusyId(null);
    }
  }

  const shown = tab === "awaiting" ? awaiting : tab === "endorsed" ? endorsed : skipped;

  return (
    <TopModalDialog
      ariaLabel="Endorsement Tracker"
      onClose={onClose}
      widthClass="w-[min(46rem,94vw)]"
    >
      <section className="w-full max-h-[86vh] flex flex-col rounded-2xl border border-white/15 bg-[#13141a] shadow-2xl overflow-hidden text-xs text-zinc-200">
        <header className="px-5 py-4 border-b border-white/10 flex items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="flex items-center gap-2 flex-wrap">
              <Heart size={17} className="text-amber-300 fill-amber-300/25 shrink-0" />
              <h2 className="text-base font-semibold text-white">Endorsement Tracker</h2>
              <span className="rounded-full border border-white/10 bg-white/[.06] px-2 py-0.5 text-[10.5px] font-medium text-zinc-300">
                {nexusConfigured ? "Nexus API Synced" : "Manual Reminder Mode"}
              </span>
              {hydrating && (
                <span className="inline-flex items-center gap-1 rounded-full border border-amber-400/25 bg-amber-400/10 px-2 py-0.5 text-[10.5px] text-amber-200">
                  <Loader2 size={10} className="animate-spin" /> Loading mod details…
                </span>
              )}
            </div>
            <p className="text-zinc-400 mt-1">
              Support the creators behind your favorite free mods. Nexus unlocks endorsements 15 minutes after downloading.
              {selfOwnedCount > 0 && (
                <span className="ml-1.5 text-emerald-300/90">
                  · {selfOwnedCount} of your own mod{selfOwnedCount === 1 ? "" : "s"} automatically exempt.
                </span>
              )}
            </p>
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            {nexusConfigured && (
              <button
                type="button"
                disabled={syncing}
                onClick={() => void syncWithNexus()}
                className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-white/10 bg-white/[.04] hover:bg-white/[.09] px-2.5 text-xs text-zinc-200 disabled:opacity-45"
                title="Refresh endorsed status from your Nexus Mods account"
              >
                <RefreshCw size={12} className={syncing ? "animate-spin" : ""} />
                Sync with Nexus
              </button>
            )}
            <button
              type="button"
              aria-label="Close"
              onClick={onClose}
              className="p-1.5 rounded hover:bg-white/10 text-zinc-400 hover:text-white"
            >
              <X size={16} />
            </button>
          </div>
        </header>

        <div className="min-h-0 overflow-y-auto p-5 space-y-4">
          {/* Compelling Community Gratitude Card */}
          <div className="rounded-xl border border-amber-400/25 bg-gradient-to-r from-amber-500/[.09] via-rose-500/[.05] to-transparent p-3.5 flex flex-wrap items-center justify-between gap-3">
            <div className="space-y-1 flex-1 min-w-[220px]">
              <div className="flex items-center gap-1.5 text-amber-200 font-semibold">
                <Sparkles size={13.5} />
                Free mods are built on community love
              </div>
              <p className="text-[11.5px] text-zinc-300 leading-relaxed">
                {totalPlayHours >= 0.25 || maxDaysActive >= 1 ? (
                  <>
                    You&apos;ve enjoyed{" "}
                    {totalPlayHours >= 0.25 && (
                      <strong className="text-amber-200">
                        {totalPlayHours.toFixed(1)} hours
                      </strong>
                    )}
                    {totalPlayHours >= 0.25 && maxDaysActive >= 1 && " across "}
                    {maxDaysActive >= 1 && (
                      <strong className="text-amber-200">
                        {maxDaysActive} day{maxDaysActive === 1 ? "" : "s"}
                      </strong>
                    )}{" "}
                    with community mods enabled. Endorsing costs nothing, takes one click, and encourages authors to keep updating their free mods!
                  </>
                ) : (
                  "Mod authors spend dozens of hours building, fixing, and updating free mods for everyone. Dropping an endorsement is a quick, kind way to say thank you!"
                )}
              </p>
            </div>
            {readyNow.length > 0 && (
              <button
                type="button"
                onClick={() => {
                  snoozeAllPendingEndorsements(DEFAULT_SNOOZE_MS);
                  setNotice("Snoozed endorsement reminders for 4 hours.");
                }}
                className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-white/15 bg-black/30 hover:bg-white/10 px-3 text-[11px] font-medium text-zinc-200 shrink-0"
              >
                <Clock size={12} /> Remind me later (4h)
              </button>
            )}
          </div>

          {/* Quick 1-Click GitHub Starring Strip (when GitHub PAT connected, or direct link) */}
          <div className="rounded-xl border border-white/10 bg-black/25 p-3 flex flex-wrap items-center justify-between gap-2">
            <div className="space-y-0.5 min-w-[200px]">
              <div className="text-xs font-semibold text-zinc-100 flex items-center gap-1.5">
                <Star size={12.5} className="text-amber-300" />
                Star Open-Source Dragonwilds Tools on GitHub
                <span className="text-[10px] font-normal text-zinc-400">
                  {githubConnected ? "· 1-click via GitHub API" : "· Opens GitHub"}
                </span>
              </div>
              <p className="text-[10.5px] text-zinc-400">
                Nexus endorsements &amp; GitHub stars work directly in-app via API; CurseForge projects open in Sync&apos;s browser (CurseForge&apos;s API is read-only).
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              {COMMUNITY_GITHUB_REPOS.map((item) => {
                const isStarred = Boolean(starredRepos[item.repo]);
                const isBusy = busyRepo === item.repo;
                return (
                  <button
                    key={item.repo}
                    type="button"
                    disabled={isBusy || isStarred}
                    onClick={() => void handleStarRepo(item.repo)}
                    className={`inline-flex h-7 items-center gap-1 rounded-lg border px-2.5 text-[11px] font-medium transition-colors ${
                      isStarred
                        ? "border-amber-400/35 bg-amber-400/15 text-amber-200"
                        : "border-white/10 bg-white/[.04] hover:bg-white/[.09] text-zinc-200"
                    }`}
                  >
                    {isBusy ? (
                      <Loader2 size={11} className="animate-spin" />
                    ) : (
                      <Star size={11} className={isStarred ? "fill-amber-300 text-amber-300" : "text-zinc-400"} />
                    )}
                    {isStarred ? `Starred ${item.label}` : `Star ${item.label}`}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Filter Tabs */}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="inline-flex rounded-xl border border-white/10 bg-black/30 p-0.5 text-xs">
              {(
                [
                  ["awaiting", `Awaiting (${awaiting.length})`],
                  ["endorsed", `Endorsed (${endorsed.length})`],
                  ["skipped", `Skipped (${skipped.length})`],
                ] as [TrackerTab, string][]
              ).map(([k, lbl]) => (
                <button
                  key={k}
                  type="button"
                  onClick={() => setTab(k)}
                  className={
                    "px-3 py-1.5 rounded-lg font-medium transition-colors " +
                    (tab === k
                      ? "bg-amber-400/20 text-amber-100"
                      : "text-zinc-400 hover:text-zinc-200")
                  }
                >
                  {lbl}
                </button>
              ))}
            </div>
            {!nexusConfigured && (
              <span className="text-[11px] text-zinc-400">
                No Nexus API key connected — endorse on Nexus and click <strong>I Endorsed It</strong> or <strong>Skip</strong>.
              </span>
            )}
          </div>

          {notice && <p role="status" className="text-emerald-300">{notice}</p>}
          {error && <p role="alert" className="text-rose-300 break-words">{error}</p>}

          {shown.length === 0 ? (
            <div className="rounded-xl border border-dashed border-white/10 p-8 text-center text-zinc-400 space-y-1">
              <Heart size={20} className="mx-auto text-zinc-600" />
              <p>
                {tab === "awaiting"
                  ? "No mods currently awaiting endorsement. Thank you for supporting mod authors!"
                  : tab === "endorsed"
                    ? "No endorsed mods recorded yet."
                    : "No skipped endorsement reminders."}
              </p>
            </div>
          ) : (
            <ul className="divide-y divide-white/[.07] rounded-xl border border-white/10 bg-black/25">
              {shown.map((entry) => {
                const usage = formatModUsageStats(entry, nowMs);
                const elapsedMs = nowMs - entry.downloadedAt;
                const minsRemaining = Math.max(
                  0,
                  Math.ceil((ENDORSE_REMINDER_DELAY_MS - elapsedMs) / 60000)
                );
                const ready = elapsedMs >= ENDORSE_REMINDER_DELAY_MS;
                const snoozed = Boolean(entry.snoozeUntil && nowMs < entry.snoozeUntil);
                const isBusy = busyId === entry.nexusModId;

                return (
                  <li
                    key={entry.nexusModId}
                    className="p-3.5 flex flex-wrap items-center justify-between gap-3"
                  >
                    <div className="min-w-0 flex-1 flex items-start gap-3">
                      <button
                        type="button"
                        onClick={() => void openLink(entry.pageUrl)}
                        title={`Open ${entry.modName}`}
                        className="shrink-0 w-14 h-11 rounded-lg overflow-hidden border border-white/10 bg-zinc-900/90 flex items-center justify-center hover:border-amber-400/50 transition-colors"
                      >
                        {entry.pictureUrl ? (
                          <img
                            src={entry.pictureUrl}
                            alt={entry.modName}
                            loading="lazy"
                            className="w-full h-full object-cover"
                          />
                        ) : (
                          <Package size={16} className="text-zinc-500" />
                        )}
                      </button>

                      <div className="min-w-0 flex-1 space-y-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-semibold text-zinc-100 text-[13px] truncate max-w-[340px]" title={entry.modName}>
                            {entry.modName}
                          </span>
                          {entry.author && (
                            <span className="text-[11px] text-zinc-400">by {entry.author}</span>
                          )}
                          <span className="text-[10.5px] font-mono text-zinc-500">
                            {entry.provider === "curseforge" || entry.nexusModId < 0
                              ? `CF #${Math.abs(entry.nexusModId)}`
                              : `NX #${entry.nexusModId}`}
                          </span>
                          {usage.hoursLabel && (
                            <span className="rounded-md bg-amber-400/15 border border-amber-300/25 px-1.5 py-0.5 text-[10px] font-medium text-amber-200">
                              {usage.hoursLabel} played
                            </span>
                          )}
                          {usage.daysActive >= 1 && (
                            <span className="rounded-md bg-white/[.07] px-1.5 py-0.5 text-[10px] text-zinc-300">
                              {usage.daysActive}d enabled
                            </span>
                          )}
                          {entry.status === "endorsed" && (
                            <span className="inline-flex items-center gap-1 rounded-md bg-emerald-500/15 border border-emerald-400/30 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-300">
                              <CheckCircle2 size={10} />
                              Endorsed{entry.endorsedSource === "api" ? " (Nexus API)" : " (Confirmed)"}
                            </span>
                          )}
                          {entry.status === "pending" && !ready && (
                            <span className="inline-flex items-center gap-1 rounded-md bg-zinc-800 px-1.5 py-0.5 text-[10px] text-zinc-300">
                              <Clock size={10} /> Eligible in {minsRemaining}m
                            </span>
                          )}
                          {entry.status === "pending" && snoozed && (
                            <span className="inline-flex items-center gap-1 rounded-md bg-sky-500/15 px-1.5 py-0.5 text-[10px] text-sky-200">
                              Snoozed
                            </span>
                          )}
                        </div>
                        <p className="text-[11px] text-zinc-400 leading-snug">
                          {usage.story}
                        </p>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                      {entry.githubRepo && (
                        <button
                          type="button"
                          disabled={busyRepo === entry.githubRepo || Boolean(entry.githubStarred || starredRepos[entry.githubRepo])}
                          onClick={() => void handleStarRepo(entry.githubRepo!, entry.nexusModId)}
                          className={`inline-flex h-8 items-center gap-1 rounded-lg border px-2.5 text-[11px] font-medium transition-colors ${
                            entry.githubStarred || starredRepos[entry.githubRepo]
                              ? "border-amber-400/35 bg-amber-400/15 text-amber-200"
                              : "border-white/10 bg-white/[.04] hover:bg-white/[.09] text-zinc-200"
                          }`}
                          title={`Star ${entry.githubRepo} on GitHub`}
                        >
                          <Star
                            size={11.5}
                            className={
                              entry.githubStarred || starredRepos[entry.githubRepo]
                                ? "fill-amber-300 text-amber-300"
                                : "text-amber-300"
                            }
                          />
                          {entry.githubStarred || starredRepos[entry.githubRepo] ? "Starred" : "Star GH"}
                        </button>
                      )}
                      {entry.status === "pending" && (
                        <>
                          {entry.provider === "curseforge" || entry.nexusModId < 0 ? (
                            <>
                              <button
                                type="button"
                                onClick={() => void handleEndorse(entry)}
                                className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-orange-500/20 hover:bg-orange-500/30 border border-orange-400/35 text-orange-100 font-semibold px-3 text-xs transition-colors"
                              >
                                <ExternalLink size={12} /> Support on CF
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  markEndorsementStatus(entry.nexusModId, "endorsed", "manual");
                                  setNotice(`Marked ${entry.modName} as supported — thank you!`);
                                }}
                                className="inline-flex h-8 items-center gap-1 rounded-lg border border-emerald-400/35 bg-emerald-500/15 hover:bg-emerald-500/25 px-2.5 text-xs font-medium text-emerald-200"
                              >
                                <CheckCircle2 size={12} /> I Supported It
                              </button>
                            </>
                          ) : nexusConfigured ? (
                            <button
                              type="button"
                              disabled={isBusy || !ready}
                              onClick={() => void handleEndorse(entry)}
                              title={
                                ready
                                  ? "Endorse this mod directly via Nexus API"
                                  : `Nexus requires 15 minutes after download (${minsRemaining}m left)`
                              }
                              className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-amber-400 hover:bg-amber-300 text-zinc-950 font-semibold px-3 text-xs disabled:opacity-45 transition-colors"
                            >
                              {isBusy ? (
                                <Loader2 size={12} className="animate-spin" />
                              ) : (
                                <Heart size={12} />
                              )}
                              Endorse
                            </button>
                          ) : (
                            <>
                              <button
                                type="button"
                                onClick={() => void handleEndorse(entry)}
                                className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-amber-400 hover:bg-amber-300 text-zinc-950 font-semibold px-3 text-xs transition-colors"
                              >
                                <ExternalLink size={12} /> Open on Nexus
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  markEndorsementStatus(entry.nexusModId, "endorsed", "manual");
                                  setNotice(`Marked ${entry.modName} as endorsed — thank you!`);
                                }}
                                className="inline-flex h-8 items-center gap-1 rounded-lg border border-emerald-400/35 bg-emerald-500/15 hover:bg-emerald-500/25 px-2.5 text-xs font-medium text-emerald-200"
                              >
                                <CheckCircle2 size={12} /> I Endorsed It
                              </button>
                            </>
                          )}
                          <button
                            type="button"
                            onClick={() => {
                              snoozeEndorsementReminder(entry.nexusModId, DEFAULT_SNOOZE_MS);
                              setNotice(`We'll remind you about ${entry.modName} in 4 hours.`);
                            }}
                            title="Remind me later (4 hours)"
                            className="inline-flex h-8 items-center gap-1 rounded-lg border border-white/10 bg-white/[.04] hover:bg-white/[.09] px-2.5 text-[11px] text-zinc-300"
                          >
                            <Clock size={11.5} /> Later
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              markEndorsementStatus(entry.nexusModId, "skipped", null);
                              if (entry.localModId) {
                                void api.setModEndorseStatus(entry.localModId, "dismissed").catch(() => {});
                              }
                            }}
                            title="Skip endorsement reminder for this mod"
                            className="inline-flex h-8 items-center gap-1 rounded-lg border border-white/10 bg-white/[.03] hover:bg-white/[.08] px-2 text-[11px] text-zinc-400 hover:text-zinc-200"
                          >
                            <SkipForward size={11.5} /> Skip
                          </button>
                        </>
                      )}

                      {entry.status === "skipped" && (
                        <button
                          type="button"
                          onClick={() => markEndorsementStatus(entry.nexusModId, "pending", null)}
                          className="inline-flex h-7 items-center gap-1 rounded-lg border border-white/10 bg-white/[.04] hover:bg-white/[.09] px-2.5 text-[11px] text-zinc-300"
                        >
                          Restore reminder
                        </button>
                      )}

                      <button
                        type="button"
                        onClick={() => void openLink(entry.pageUrl)}
                        title="Open mod page on Nexus Mods"
                        className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-white/10 bg-white/[.04] hover:bg-white/[.09] text-zinc-300"
                      >
                        <ExternalLink size={12.5} />
                      </button>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </div>

        <footer className="px-5 py-3 border-t border-white/10 flex items-center justify-between gap-2 bg-black/20">
          <span className="text-[11px] text-zinc-500">
            Playtime and enabled days are tracked privately on your PC only.
          </span>
          <button
            type="button"
            onClick={onClose}
            className="inline-flex h-8 items-center rounded-lg border border-white/10 px-3 text-xs text-zinc-200 hover:bg-white/10"
          >
            Close
          </button>
        </footer>
      </section>
    </TopModalDialog>
  );
}
