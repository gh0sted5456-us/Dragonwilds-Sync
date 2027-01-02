import { useEffect, useRef, useState } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import {
  ArrowLeft,
  ArrowRight,
  Check,
  CheckCircle2,
  FolderOpen,
  GitFork,
  Globe,
  Link2,
  Loader2,
  RefreshCw,
  Wifi,
} from "lucide-react";
import { api } from "../lib/tauri";
import type {
  AppSettings,
  GameImportPreview,
  GameInstallation,
  GamePlatform,
  NavTab,
} from "../types";
import type { ModProvider } from "./ProviderBadge";
import { STORES } from "./TopBar";
import { ModSourceKeys } from "./ModSourceKeys";
import { LoaderSetup, type Loader } from "./LoaderSetup";
import { openLink } from "../lib/providerLinks";
import type { useNetworkShare } from "../views/NetworkView";

interface Props {
  settings: AppSettings;
  serverDetected?: boolean;
  onServer?: () => Promise<void>;
  installations: GameInstallation[];
  network: ReturnType<typeof useNetworkShare>;
  onRescan: () => Promise<void>;
  onKeySetup: (provider: ModProvider) => void;
  onRegisterNxm: () => Promise<void>;
  onRegisterCurseforge: () => Promise<void>;
  onSaveSettings: (next: AppSettings) => Promise<AppSettings>;
  onRefreshAll: (overrideProfileId?: string) => Promise<void>;
  onOpenTab: (tab: NavTab) => void;
  onFinish: (
    platform: GamePlatform | null,
    folder: string | null,
    stagingDir?: string
  ) => Promise<void>;
}

const steps = ["Find game installs", "Create junctions", "Get online"];
const primary =
  "inline-flex items-center gap-2 rounded-lg border border-amber-300/25 bg-amber-300/10 px-4 py-2.5 text-xs font-semibold text-amber-100 hover:bg-amber-300/15 disabled:opacity-45";
const quiet =
  "inline-flex items-center gap-2 rounded-lg px-3 py-2 text-xs font-medium text-zinc-300 hover:bg-white/5 disabled:opacity-50";
const pathKey = (path: string) =>
  path.toLowerCase().replaceAll("\\", "/").replace(/\/+$/, "");
const storeLabel = (platform: GamePlatform) =>
  platform === "epic"
    ? "Epic Games"
    : STORES.find((s) => s.id === platform)!.label;
const rootFieldFor = (platform: GamePlatform) =>
  platform === "steam"
    ? "steamRootOverride"
    : platform === "epic"
      ? "epicRootOverride"
      : "gamepassRootOverride";

export function SetupGuide({
  serverDetected,
  onServer,
  settings,
  installations,
  network,
  onRescan,
  onKeySetup,
  onRegisterNxm,
  onRegisterCurseforge,
  onSaveSettings,
  onRefreshAll,
  onOpenTab,
  onFinish,
}: Props) {
  const modal = useRef<HTMLDialogElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const [staging, setStaging] = useState<string>();
  const [step, setStep] = useState(0);
  const [busy, setBusy] = useState(false);
  const [review, setReview] = useState<Loader | null>(null);
  const [applied, setApplied] = useState(false);
  const [error, setError] = useState("");
  const [manual, setManual] = useState<GameInstallation[]>([]);
  const [chosen, setChosen] = useState<Partial<Record<GamePlatform, string>>>({});
  const [confirmed, setConfirmed] = useState<string | null>(null);

  // Step 2: Junctions & mod takeover state
  const [audit, setAudit] = useState<GameImportPreview | null>(null);
  const [auditing, setAuditing] = useState(false);
  const [profileName, setProfileName] = useState("My Modded Profile");
  const [junctionResult, setJunctionResult] = useState("");
  const [loadersOpen, setLoadersOpen] = useState(false);

  const playable = installations.filter((inst) => inst.hasGameExecutable);
  const [platform, setPlatform] = useState<GamePlatform>(() =>
    settings.setupPending &&
    !playable.some((i) => i.platform === settings.activePlatform)
      ? playable[0]?.platform ?? settings.activePlatform
      : settings.activePlatform
  );
  const found = [...manual, ...playable].filter((i) => i.platform === platform);
  const paths = found
    .map((i) => i.rootPath)
    .filter(
      (path, index, all) =>
        all.findIndex((other) => pathKey(other) === pathKey(path)) === index
    );
  const selected =
    paths.find((path) => pathKey(path) === pathKey(chosen[platform] ?? "")) ??
    paths[0];
  const label = storeLabel(platform);
  const loaderName =
    review === "ue4ss"
      ? "UE4SS"
      : review === "settingsmenu"
        ? "Settings Menu"
        : review === "modmenu"
          ? "Mod Menu"
          : "RuneSchema";
  const arch = platform === "gamepass" ? "WinGDK" : "Win64";

  const finish = async (openAfter?: NavTab) => {
    await onFinish(platform, confirmed, staging);
    if (openAfter) onOpenTab(openAfter);
  };

  useEffect(() => {
    const dialog = modal.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  useEffect(() => {
    heading.current?.focus();
  }, [step, review]);

  useEffect(() => {
    if (step !== 1 || !confirmed) return;
    let live = true;
    setAuditing(true);
    setAudit(null);
    api
      .previewGameImport(confirmed, platform)
      .then((res) => {
        if (live) setAudit(res);
      })
      .catch((e) => {
        if (live) setError(String(e));
      })
      .finally(() => {
        if (live) setAuditing(false);
      });
    return () => {
      live = false;
    };
  }, [step, confirmed, platform]);

  function go(nextStep: number) {
    setError("");
    setStep(nextStep);
  }
  async function attempt(action: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      await action();
    } catch (e) {
      setError(String(e).replace(/^Configuration error: /, ""));
    } finally {
      setBusy(false);
    }
  }
  function browse() {
    void attempt(async () => {
      const path = await open({
        title: "Choose your Dragonwilds game folder",
        directory: true,
        multiple: false,
      });
      if (typeof path !== "string") return;
      const game = await api.checkGameFolder(platform, path);
      setManual((current) => [
        game,
        ...current.filter((i) => i.platform !== platform),
      ]);
      setChosen((current) => ({ ...current, [platform]: game.rootPath }));
    });
  }

  async function ensureFolderSaved() {
    if (!confirmed) return;
    const field = rootFieldFor(platform);
    const desiredStaging = staging ?? settings.stagingDir;
    if (
      settings.activePlatform !== platform ||
      settings[field] !== confirmed ||
      settings.stagingDir !== desiredStaging
    ) {
      await onSaveSettings({
        ...settings,
        activePlatform: platform,
        [field]: confirmed,
        stagingDir: desiredStaging,
      });
    }
  }

  function createJunctions() {
    if (!confirmed) return;
    void attempt(async () => {
      await ensureFolderSaved();
      if (audit && audit.unmanagedCount > 0) {
        const res = await api.importGameAsProfile({
          gameDir: confirmed,
          platform,
          profileName: profileName.trim() || "My Modded Profile",
          importMods: true,
          keepLoaders: true,
          importSaves: true,
          importEngineIni: true,
          convertToManagedJunctions: true,
        });
        setApplied(true);
        setJunctionResult(
          `Imported ${res.importedModsCount} mod(s) into "${res.profile.name}" and linked them with managed NTFS junctions.`
        );
        const fresh = await api
          .previewGameImport(confirmed, platform)
          .catch(() => null);
        if (fresh) setAudit(fresh);
        await onRefreshAll(res.profile.id);
      } else {
        const profs = await api.listProfiles();
        const target =
          profs.find(
            (p) => !p.isServerProfile && p.storePlatform === platform && p.isActive
          ) ??
          profs.find((p) => !p.isServerProfile && p.storePlatform === platform) ??
          profs.find((p) => !p.isServerProfile);
        if (!target) {
          const created = await api.createProfile(
            "Default Modded",
            "Primary modded profile",
            false,
            null,
            platform
          );
          await api.switchAndDeployProfile(created.id);
          setJunctionResult(
            `Initialized "${created.name}" — managed junctions are ready for ${label}.`
          );
          await onRefreshAll(created.id);
        } else {
          const summary = await api.switchAndDeployProfile(target.id);
          setJunctionResult(
            `Managed junctions verified for "${summary.profileName}"${
              summary.crossDriveFallbackUsed
                ? " (cross-drive tracked copies enabled)"
                : ""
            }.`
          );
          await onRefreshAll(target.id);
        }
        setApplied(true);
      }
    });
  }

  function next() {
    if (step === 0) {
      void attempt(async () => {
        const folder = selected
          ? (await api.checkGameFolder(platform, selected)).rootPath
          : null;
        setConfirmed(folder);
        go(folder ? 1 : 2);
      });
      return;
    }
    if (step === 1) {
      go(2);
      return;
    }
    void attempt(() => finish());
  }

  function skip() {
    if (busy) return;
    if (review) {
      setReview(null);
      setError("");
      return;
    }
    if (applied) {
      void attempt(() => finish());
      return;
    }
    void attempt(() => onFinish(null, null));
  }

  return (
    <dialog
      ref={modal}
      aria-modal="true"
      data-setup-guide
      aria-labelledby="setup-heading"
      onCancel={(event) => {
        event.preventDefault();
        skip();
      }}
      className="m-auto w-[min(650px,94vw)] max-h-[92vh] overflow-y-auto rounded-2xl border border-white/10 bg-[#131318] text-zinc-100 shadow-2xl backdrop:bg-black/75 backdrop:backdrop-blur-sm"
    >
      <header className="flex items-center gap-2.5 border-b border-white/10 px-6 py-3.5">
        <img src="/dragonwilds-sync.svg" width={26} height={26} alt="" />
        <span className="mr-auto text-sm font-semibold tracking-tight">
          Dragonwilds: <span className="text-amber-200">Sync</span>
          <span className="ml-2 text-xs font-normal text-zinc-400">
            Guided setup
          </span>
        </span>
        {!review && !applied && (
          <button
            type="button"
            className={quiet}
            onClick={skip}
            disabled={busy}
          >
            {settings.setupPending ? "Skip setup" : "Close"}
          </button>
        )}
      </header>

      <div className="space-y-5 px-6 py-5">
        {/* 3-step progress */}
        <ol aria-label="Setup progress" className="flex items-center gap-3 text-xs">
          {steps.map((name, i) => (
            <li
              key={name}
              aria-current={i === step ? "step" : undefined}
              className={`flex items-center gap-2 ${
                i < steps.length - 1 ? "flex-1" : ""
              } ${i <= step ? "text-zinc-100" : "text-zinc-500"}`}
            >
              <span
                className={`grid size-5 shrink-0 place-items-center rounded-full border text-[11px] ${
                  i === step
                    ? "border-amber-300/50 bg-amber-300/10 text-amber-200"
                    : i < step
                      ? "border-emerald-400/40 bg-emerald-400/10"
                      : "border-white/10"
                }`}
              >
                {i < step ? (
                  <Check size={12} className="text-emerald-300" />
                ) : (
                  i + 1
                )}
              </span>
              <span className="whitespace-nowrap">{name}</span>
              {i < steps.length - 1 && (
                <span aria-hidden="true" className="ml-1 h-px flex-1 bg-white/10" />
              )}
            </li>
          ))}
        </ol>

        <div className="space-y-1">
          <h1
            id="setup-heading"
            tabIndex={-1}
            ref={heading}
            className="text-xl font-semibold tracking-tight outline-none"
          >
            {step === 0
              ? "1. Find your game installs"
              : step === 1
                ? review
                  ? loaderName + " for " + label
                  : "2. Set up managed junctions"
                : "3. Get online & connected"}
          </h1>
          <p className="text-sm leading-relaxed text-zinc-400">
            {step === 0
              ? "Pick your storefront and confirm where Dragonwilds is installed. You can re-run this guide anytime in Settings → Game setup."
              : step === 1
                ? review
                  ? review === "settingsmenu"
                    ? "Choose a Settings Menu release from a source you trust."
                    : review === "modmenu"
                      ? "Choose a Mod Menu release from a source you trust."
                      : "Choose a " + arch + " client package from a source you trust."
                  : "Link mods from your staging folder into the game with instant NTFS junctions—zero duplicate gigabytes and 1-click profile switching."
                : "Enable 1-click Nexus downloads, optional API keys, and zero-code Local LAN Share so you’re ready to mod and play together."}
          </p>
        </div>

        {/* STEP 1: FIND GAME INSTALLS */}
        {step === 0 && (
          <div className="space-y-4">
            {onServer && (
              <button
                type="button"
                disabled={busy}
                onClick={() => void attempt(onServer)}
                className="block w-full rounded-xl border border-amber-300/25 bg-amber-400/5 p-3 text-left text-sm text-amber-200 hover:bg-amber-400/10"
              >
                {serverDetected
                  ? "Dedicated server detected · Open Host"
                  : "Setting up a dedicated server PC? Open Host"}
                <span className="mt-1 block text-xs text-zinc-400">
                  Manage a Steam or SteamCMD server directly and skip client setup on this PC.
                </span>
              </button>
            )}

            <div
              role="group"
              aria-label="Choose a storefront"
              className="grid grid-cols-3 gap-3"
            >
              {STORES.map(({ id, icon }) => {
                const detected = [...manual, ...playable].some(
                  (i) => i.platform === id
                );
                return (
                  <button
                    type="button"
                    key={id}
                    disabled={busy}
                    aria-pressed={id === platform}
                    onClick={() => setPlatform(id)}
                    className="relative flex flex-col items-center gap-1.5 rounded-xl border border-white/10 bg-white/[.02] px-3 py-4 hover:bg-white/5 aria-pressed:border-amber-300/45 aria-pressed:bg-amber-300/[.055]"
                  >
                    {id === platform && (
                      <CheckCircle2
                        aria-hidden="true"
                        size={15}
                        className="absolute right-2.5 top-2.5 text-amber-200"
                      />
                    )}
                    <img
                      src={icon}
                      className="mb-1 size-7 object-contain"
                      alt=""
                    />
                    <span className="text-sm font-semibold">
                      {storeLabel(id)}
                    </span>
                    <span
                      className={`text-xs ${
                        detected ? "text-emerald-300" : "text-zinc-500"
                      }`}
                    >
                      {detected ? "Detected" : "Not found"}
                    </span>
                  </button>
                );
              })}
            </div>

            <div className="space-y-2.5 rounded-xl border border-white/10 bg-black/20 p-3.5">
              <div className="flex items-center justify-between gap-2 text-xs">
                <strong className="text-zinc-200">{label} game folder</strong>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    disabled={busy}
                    className={quiet + " border border-white/10 !py-1.5"}
                    onClick={browse}
                  >
                    <FolderOpen size={13} /> Browse
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    className={quiet + " !py-1.5"}
                    onClick={() =>
                      void attempt(async () => {
                        await onRescan();
                        setManual([]);
                        setChosen({});
                      })
                    }
                  >
                    <RefreshCw size={13} /> Scan drives
                  </button>
                </div>
              </div>

              {paths.length > 0 ? (
                <div
                  role="group"
                  aria-label="Game installations"
                  className="max-h-36 space-y-1.5 overflow-y-auto"
                >
                  {paths.map((path) => (
                    <button
                      key={path}
                      type="button"
                      aria-pressed={selected === path}
                      onClick={() => {
                        setError("");
                        setChosen((prev) => ({ ...prev, [platform]: path }));
                      }}
                      disabled={busy}
                      className="flex w-full items-center gap-2.5 rounded-lg border border-white/10 bg-black/25 p-2.5 text-left hover:bg-white/5 aria-pressed:border-amber-300/40"
                    >
                      <FolderOpen className="shrink-0 text-zinc-400" size={16} />
                      <span className="min-w-0 flex-1 break-all font-mono text-xs text-zinc-200">
                        {path}
                      </span>
                      {selected === path && (
                        <CheckCircle2
                          size={15}
                          className="shrink-0 text-emerald-300"
                        />
                      )}
                    </button>
                  ))}
                </div>
              ) : (
                <p className="text-xs text-zinc-400">
                  No {label} installation detected yet. Click <strong>Browse</strong> to select your game folder, or continue to set it later.
                </p>
              )}

              <details className="border-t border-white/10 pt-2.5 text-xs text-zinc-400">
                <summary className="cursor-pointer text-zinc-300">
                  Mod staging folder (optional) ·{" "}
                  <span className="font-mono text-zinc-400">
                    {staging ?? settings.stagingDir}
                  </span>
                </summary>
                <p className="mt-2 leading-relaxed">
                  Keep staging on the same drive as your game for instant zero-copy NTFS junctions.
                </p>
                <div className="mt-2 flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    className={quiet + " border border-white/10"}
                    disabled={busy}
                    onClick={() =>
                      void attempt(async () => {
                        const dir = await open({
                          directory: true,
                          multiple: false,
                          title: "Choose mod staging folder",
                        });
                        if (typeof dir === "string") setStaging(dir);
                      })
                    }
                  >
                    <FolderOpen size={13} /> Change staging folder
                  </button>
                  {staging && (
                    <button
                      type="button"
                      disabled={busy}
                      className={quiet}
                      onClick={() => setStaging(undefined)}
                    >
                      Undo
                    </button>
                  )}
                </div>
              </details>
            </div>
          </div>
        )}

        {/* STEP 2: CREATE JUNCTIONS + OPTIONAL LOADERS */}
        {step === 1 && confirmed && (
          <div className="space-y-4">
            {!review && (
              <section className="rounded-xl border border-white/10 bg-black/20 p-4 space-y-3 text-xs">
                <div className="flex items-start gap-3">
                  <div className="grid size-9 shrink-0 place-items-center rounded-lg border border-amber-300/25 bg-amber-300/10 text-amber-200">
                    <GitFork size={17} />
                  </div>
                  <div className="min-w-0 flex-1 space-y-1">
                    <h2 className="text-sm font-semibold text-zinc-100">
                      Managed junctions for {label} ({arch})
                    </h2>
                    <p className="break-all font-mono text-[11px] text-zinc-400">
                      {confirmed}
                    </p>
                  </div>
                </div>

                {auditing ? (
                  <p className="flex items-center gap-2 text-zinc-400">
                    <Loader2 size={14} className="animate-spin" /> Scanning game
                    folder for existing mods and junctions…
                  </p>
                ) : audit ? (
                  <div className="space-y-3">
                    <div className="grid grid-cols-3 gap-2 text-center">
                      <div className="rounded-lg border border-white/10 bg-black/25 p-2">
                        <div className="text-sm font-semibold text-zinc-100">
                          {audit.managedCount}
                        </div>
                        <div className="text-[11px] text-emerald-300">
                          Managed junctions
                        </div>
                      </div>
                      <div className="rounded-lg border border-white/10 bg-black/25 p-2">
                        <div className="text-sm font-semibold text-zinc-100">
                          {audit.unmanagedCount}
                        </div>
                        <div className="text-[11px] text-amber-200">
                          Loose / unmanaged
                        </div>
                      </div>
                      <div className="rounded-lg border border-white/10 bg-black/25 p-2">
                        <div className="text-sm font-semibold text-zinc-100">
                          {audit.worldSaveCount + audit.charSaveCount}
                        </div>
                        <div className="text-[11px] text-zinc-400">
                          Saves detected
                        </div>
                      </div>
                    </div>

                    {junctionResult ? (
                      <p
                        role="status"
                        className="flex items-center gap-2 rounded-lg border border-emerald-400/25 bg-emerald-400/10 p-2.5 text-emerald-200"
                      >
                        <CheckCircle2 size={15} className="shrink-0" />
                        <span>{junctionResult}</span>
                      </p>
                    ) : audit.unmanagedCount > 0 ? (
                      <div className="space-y-2.5">
                        <p className="leading-relaxed text-zinc-300">
                          Found{" "}
                          <strong>{audit.unmanagedCount} unmanaged mod(s)</strong>{" "}
                          installed directly in your game folder. Import them into
                          a managed profile and replace them with safe NTFS
                          junctions (your saves and originals are backed up first).
                        </p>
                        <label className="block text-zinc-300">
                          Profile name
                          <input
                            value={profileName}
                            disabled={busy}
                            onChange={(e) => setProfileName(e.target.value)}
                            className="mt-1 w-full rounded-lg border border-white/10 bg-black/30 px-3 py-2 text-zinc-100"
                          />
                        </label>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={createJunctions}
                          className={primary}
                        >
                          <GitFork size={14} />
                          Import {audit.unmanagedCount} mod(s) &amp; create junctions
                        </button>
                      </div>
                    ) : audit.managedCount > 0 ? (
                      <p className="flex items-center gap-2 text-emerald-300">
                        <CheckCircle2 size={15} /> Managed junctions are already
                        active on this installation.
                      </p>
                    ) : (
                      <div className="space-y-2.5">
                        <p className="leading-relaxed text-zinc-300">
                          This game folder is clean vanilla. Click below to
                          initialize your default profile and verify managed
                          junctions right away, or skip and deploy once you add
                          your first mod.
                        </p>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={createJunctions}
                          className={primary}
                        >
                          <GitFork size={14} /> Initialize managed junctions
                        </button>
                      </div>
                    )}
                  </div>
                ) : null}
              </section>
            )}

            {/* Optional loaders & Settings Menu */}
            {review ? (
              <LoaderSetup
                folder={confirmed}
                platform={platform}
                hasKey={settings.nexusApiKeyConfigured}
                busy={busy}
                attempt={attempt}
                review={review}
                select={(loader) => {
                  setReview(loader);
                  setError("");
                }}
                connect={() => onKeySetup("nexus")}
                installed={() => setApplied(true)}
                openFiles={(page) =>
                  attempt(async () => {
                    await finish();
                    await openLink(page);
                  })
                }
              />
            ) : (
              <details
                open={loadersOpen}
                onToggle={(e) => setLoadersOpen(e.currentTarget.open)}
                className="rounded-xl border border-white/10 bg-black/15 p-3.5 text-xs"
              >
                <summary className="cursor-pointer font-semibold text-zinc-200">
                  Mod loaders &amp; Settings Menu (UE4SS, RuneSchema, Settings
                  Menu)
                </summary>
                <div className="mt-3">
                  <LoaderSetup
                    folder={confirmed}
                    platform={platform}
                    hasKey={settings.nexusApiKeyConfigured}
                    busy={busy}
                    attempt={attempt}
                    review={review}
                    select={(loader) => {
                      setReview(loader);
                      setError("");
                    }}
                    connect={() => onKeySetup("nexus")}
                    installed={() => setApplied(true)}
                    openFiles={(page) =>
                      attempt(async () => {
                        await finish();
                        await openLink(page);
                      })
                    }
                  />
                </div>
              </details>
            )}
          </div>
        )}

        {/* STEP 3: GET ONLINE */}
        {step === 2 && (
          <div className="space-y-4 text-xs">
            {/* Mod downloads & nxm:// */}
            <section className="rounded-xl border border-white/10 bg-black/20 p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2.5">
                  <Globe size={17} className="text-amber-200 shrink-0" />
                  <div>
                    <h2 className="text-sm font-semibold text-zinc-100">
                      Mod downloads &amp; updates
                    </h2>
                    <p className="text-zinc-400">
                      Open Nexus (<code className="font-mono">nxm://</code>) and CurseForge (<code className="font-mono">curseforge://</code>) links directly in Sync. Relink anytime in Settings → Mod sources.
                    </p>
                  </div>
                </div>
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void attempt(onRegisterNxm)}
                    className={
                      settings.nxmRegistered
                        ? quiet + " border border-emerald-400/30 text-emerald-300"
                        : primary
                    }
                  >
                    {settings.nxmRegistered ? (
                      <>
                        <CheckCircle2 size={14} /> nxm:// Linked
                      </>
                    ) : (
                      <>
                        <Link2 size={14} /> Link nxm://
                      </>
                    )}
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void attempt(onRegisterCurseforge)}
                    className={
                      settings.curseforgeHandlerRegistered
                        ? quiet + " border border-emerald-400/30 text-emerald-300"
                        : quiet + " border border-white/10"
                    }
                  >
                    {settings.curseforgeHandlerRegistered ? (
                      <>
                        <CheckCircle2 size={14} /> curseforge:// Linked
                      </>
                    ) : (
                      <>
                        <Link2 size={14} /> Link curseforge://
                      </>
                    )}
                  </button>
                </div>
              </div>
              <div className="border-t border-white/10 pt-2">
                <ModSourceKeys
                  settings={settings}
                  onKeySetup={onKeySetup}
                  disabled={busy}
                />
              </div>
            </section>

            {/* Zero-code LAN Share & Multiplayer */}
            <section className="rounded-xl border border-white/10 bg-black/20 p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-2.5 min-w-0 flex-1">
                  <Wifi size={17} className="text-amber-200 shrink-0" />
                  <div>
                    <h2 className="text-sm font-semibold text-zinc-100">
                      Local LAN Share (zero-code)
                    </h2>
                    <p className="text-zinc-400 leading-relaxed">
                      Discover other PCs and dedicated servers on your home
                      network and connect with one click—no pairing codes
                      needed.
                    </p>
                  </div>
                </div>
                <label className="inline-flex items-center gap-2 cursor-pointer shrink-0">
                  <input
                    type="checkbox"
                    className="size-4 accent-amber-400"
                    checked={!!network.status?.enabled}
                    disabled={!network.status || network.pending || busy}
                    onChange={(e) =>
                      void network.control(
                        e.target.checked ? "enable" : "disable"
                      )
                    }
                  />
                  <span className="font-medium text-zinc-200">
                    {network.status?.enabled ? "Enabled" : "Off"}
                  </span>
                </label>
              </div>
              <p className="text-zinc-400 leading-relaxed">
                Playing with friends outside your LAN? You can also enter a
                host’s direct IP or HTTPS sync address anytime in{" "}
                <strong className="text-zinc-200">Join &amp; Sync</strong>.
              </p>
            </section>
          </div>
        )}

        {error && (
          <p
            role="alert"
            className="break-words rounded-lg border border-rose-300/20 bg-rose-400/5 p-3 text-xs text-rose-200"
          >
            {error}
          </p>
        )}
      </div>

      <footer className="flex flex-wrap items-center gap-2 border-t border-white/10 px-6 py-4">
        {review ? (
          <button
            type="button"
            className={quiet}
            disabled={busy}
            onClick={skip}
          >
            <ArrowLeft size={14} /> Back to junctions
          </button>
        ) : step > 0 ? (
          <button
            type="button"
            data-controller-back
            className={quiet}
            disabled={busy}
            onClick={() => go(step === 2 && !confirmed ? 0 : step - 1)}
          >
            <ArrowLeft size={14} /> Back
          </button>
        ) : (
          <span className="text-xs text-zinc-400">
            Re-run anytime in Settings → Game setup.
          </span>
        )}

        {!review && (
          <div className="ml-auto flex flex-wrap items-center gap-2">
            {step === 0 && selected && (
              <button
                type="button"
                disabled={busy}
                className={quiet}
                onClick={() => {
                  setConfirmed(null);
                  go(2);
                }}
              >
                Choose later
              </button>
            )}
            {step === 2 && network.status?.enabled && (
              <button
                type="button"
                disabled={busy}
                className={quiet + " border border-white/10"}
                onClick={() => void attempt(() => finish("network"))}
              >
                <Wifi size={14} /> Finish &amp; open LAN Share
              </button>
            )}
            <button
              type="button"
              className={primary}
              disabled={busy}
              onClick={next}
            >
              {busy ? (
                <>
                  <Loader2 size={14} className="animate-spin" /> Working…
                </>
              ) : (
                <>
                  {step === 2
                    ? "Finish setup"
                    : step === 0
                      ? selected
                        ? "Continue to junctions"
                        : "Skip to get online"
                      : "Continue to get online"}
                  {step === 2 ? <Check size={14} /> : <ArrowRight size={14} />}
                </>
              )}
            </button>
          </div>
        )}
      </footer>
    </dialog>
  );
}
