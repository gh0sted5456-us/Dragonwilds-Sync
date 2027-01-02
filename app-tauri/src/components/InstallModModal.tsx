import {TraceOption,scanDefault} from "./SaveTrace";
import { invoke } from "@tauri-apps/api/core";
import type { HostDestination } from "./UpdateDialog";
import { archiveSource, matchCandidates, serverCandidates, type ServerMod, type UpdateCandidate, type ModUpdate } from "../lib/modUpdates";
import { ProviderBadge } from "./ProviderBadge";
import { TopModalDialog } from "./TopModalDialog";
import { useEffect, useState } from "react";
import { X, Package, ShieldCheck, FolderTree, FolderDown, AlertTriangle, RefreshCw, CheckCircle2 } from "lucide-react";
import type {
  ArchiveInspection,
  DownloadProgressEvent,
  ModLane,
} from "../types";

interface DownloadPreflight {
  ok: boolean;
  blockers: string[];
  warnings: string[];
  gameRunning: boolean;
  manualStagingDir: string;
  stagingFreeBytes: number | null;
}
import { formatBytes } from "../lib/tauri";
import { LANE_LABELS } from "../types";

import { InstallDestination, LoaderVariant, type InstallAction, type ServerTarget } from "./InstallDestination";

export interface InstallModModalProps {
  update?: ModUpdate;
  preferred?:string;
  host?:HostDestination;
  deployTo?: string;
  direct?: boolean;
  dedicated?: boolean;
  platform?: string;
  onBack?: () => void;
  inspection: ArchiveInspection;
  activeProfileId: string | null;
  transferProgress?: DownloadProgressEvent | null;
  onCancel: () => void;
  onInstall: InstallAction;
}

const ALL_LANES: ModLane[] = [
  "ue4ss_core",
  "ue4ss_mod",
  "runeschema_core",
  "runeschema_mod",
  "vanilla_pak",
  "loose_config",
];

export function InstallModModal(props:InstallModModalProps) {
  const report=props.inspection;
  const [choice,choose]=useState(()=>{
    if (props.update) {
      const idx = report.payloads.findIndex(p=>
        p.suggestedFolderName.toLowerCase()===props.update!.installed.folderName.toLowerCase()
        && p.suggestedLane===props.update!.installed.lane);
      if (idx >= 0) return idx;
    }
    const targetPath = props.host?.path ?? props.preferred;
    if (targetPath) {
      const norm = targetPath.replace(/\\/g, "/").toLowerCase();
      const targetLeaf = norm.split("/").pop() || "";
      const wantLane: ModLane | null = norm.includes("/runeschema/mods/")
        ? "runeschema_mod"
        : norm.includes("/ue4ss/mods/")
          ? "ue4ss_mod"
          : norm.includes("/~mods/") || norm.includes("/logicmods/")
            ? "vanilla_pak"
            : null;
      if (wantLane) {
        const exactIdx = report.payloads.findIndex(p =>
          p.suggestedLane === wantLane && (wantLane === "vanilla_pak" || p.suggestedFolderName.toLowerCase() === targetLeaf));
        if (exactIdx >= 0) return exactIdx;
        const laneIdx = report.payloads.findIndex(p => p.suggestedLane === wantLane);
        if (laneIdx >= 0) return laneIdx;
      }
    }
    return 0;
  });
  const [installedChoices, setInstalledChoices] = useState<number[]>([]);
  const payload=report.payloads[choice];
  const identity=payload.identity;
  const inspection={...report,...payload,
    suggestedName:identity?.name || payload.saveManifest?.name || (report.payloads.length>1?payload.suggestedFolderName:report.suggestedName),
    version:identity?.version || payload.saveManifest?.version || report.version,
    author:identity?.author || report.author,
  };
  return (
    <InstallReview
      key={choice+":"+payload.contentRoot}
      {...props}
      inspection={inspection}
      choice={choice}
      choose={choose}
      installedChoices={installedChoices}
      onComponentInstalled={(idx) => {
        const nextInstalled = installedChoices.includes(idx) ? installedChoices : [...installedChoices, idx];
        setInstalledChoices(nextInstalled);
        const nextIdx = report.payloads.findIndex((_, i) => !nextInstalled.includes(i));
        if (nextIdx >= 0) {
          choose(nextIdx);
        }
      }}
    />
  );
}

function InstallReview({
  inspection, deployTo, dedicated, platform, onBack, choice, choose, installedChoices, onComponentInstalled, direct:asInstalled, update, preferred:requested, host,
  activeProfileId,
  transferProgress,
  onCancel,
  onInstall,
}: InstallModModalProps & {
  choice: number;
  choose: (value: number) => void;
  installedChoices: number[];
  onComponentInstalled: (idx: number) => void;
}) {
  const direct=!!host || asInstalled;
  const preferred=host?.path ?? requested;
  const [separate,setSeparate]=useState(false);
  const replacing=update && !separate ? update : undefined;
  const source=replacing ? {project:replacing.project,file:replacing.file.fileId} : archiveSource(inspection);
  const [name, setName] = useState(inspection.suggestedName);
  const [folderName, setFolderName] = useState(inspection.suggestedFolderName);
  const [version, setVersion] = useState(inspection.version);
  const [author, setAuthor] = useState(inspection.author);
  const [lane, setLane] = useState<ModLane>(inspection.suggestedLane);
  const [isMaster, setIsMaster] = useState(inspection.suggestMaster);
  const [storeVariant, setStoreVariant] = useState<string>(
    inspection.detectedStoreVariant ?? (inspection.hasUe4ssSignatures ? "" : "universal")
  );
  const [scanSaves,setScanSaves]=useState(scanDefault);
  const [installing, setInstalling] = useState(false);
  const [target,setTarget]=useState<ServerTarget|undefined>(()=>host ? {
    worldId:host.worldId,expectedDir:host.expectedDir,includeClient:false,
  }:undefined);
  const [error,setError]=useState("");
  const [preflight, setPreflight] = useState<DownloadPreflight | null>(null);
  const [preflightTick, setPreflightTick] = useState(0);
  const [manualSaving, setManualSaving] = useState(false);
  const [manualSavedPath, setManualSavedPath] = useState("");

  useEffect(() => {
    let live = true;
    invoke<DownloadPreflight>("preflight_mod_download", {
      worldId: host?.worldId ?? target?.worldId ?? null,
    })
      .then((res) => {
        if (live) setPreflight(res);
      })
      .catch(() => {
        if (live) setPreflight(null);
      });
    return () => {
      live = false;
    };
  }, [host?.worldId, target?.worldId, preflightTick]);

  async function handleSaveToManual() {
    if (manualSaving || installing) return;
    setManualSaving(true);
    setError("");
    try {
      const staged = await invoke<string>("stage_archive_for_manual", {
        sourceArchivePath: inspection.sourceArchivePath ?? null,
        archiveName: inspection.archiveName,
        tempExtractDir: inspection.tempExtractDir,
        sessionId: inspection.sessionId,
        openFolder: true,
      });
      setManualSavedPath(staged);
    } catch (e) {
      setError(String(e));
    } finally {
      setManualSaving(false);
    }
  }

  const [candidates,setCandidates]=useState<UpdateCandidate[]>([]);
  const [selection,setSelection]=useState<string>();
  const [allowMismatch,setAllowMismatch]=useState(false);
  const [checking,setChecking]=useState(true);
  const [scanError,setScanError]=useState("");
  const [scanWaiting,setScanWaiting]=useState(false);
  const [bypassScanError,setBypassScanError]=useState(false);
  const [retry,rescan]=useState(0);
  const inspectLocal=(!target || !!host) && !update && (direct || !!activeProfileId) &&
    ["ue4ss_mod","runeschema_mod","vanilla_pak"].includes(lane);
  const folder=folderName.trim() || inspection.suggestedFolderName;
  useEffect(()=>{
    setSelection(undefined);setAllowMismatch(false);setScanError("");setScanWaiting(false);setBypassScanError(false);setCandidates([]);setChecking(!!inspectLocal);
    if(!inspectLocal)return;
    let live=true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const isTransientLockError = (msg: string) =>
      /in progress|wait for|already running|busy/i.test(msg);
    const runScan = (attempt: number) => {
      const request=host
        ? invoke<ServerMod[]>("server_inventory",{worldId:host.worldId,expectedDir:host.expectedDir,folder,lane})
            .then(rows=>serverCandidates(rows,lane))
        : invoke<UpdateCandidate[]>("update_candidates",{profileId:direct?null:activeProfileId,folder,lane});
      request
        .then(rows=>{
          if(!live)return;
          setCandidates(rows);
          setScanError("");
          setScanWaiting(false);
          setChecking(false);
        })
        .catch(e=>{
          if(!live)return;
          const msg=String(e);
          if(attempt<3 && isTransientLockError(msg)){
            setScanWaiting(true);
            timer=setTimeout(()=>{ if(live) runScan(attempt+1); }, 450 * (attempt + 1));
            return;
          }
          setScanWaiting(false);
          setScanError(msg.replace(/^Configuration error:\s*/i, ""));
          setChecking(false);
        });
    };
    timer=setTimeout(()=>runScan(0),100);
    return ()=>{live=false;if(timer)clearTimeout(timer)};
  },[inspectLocal,direct,activeProfileId,folder,lane,retry,host]);
  const found=inspectLocal ? matchCandidates({...inspection,suggestedLane:lane,suggestedFolderName:folder},candidates,preferred) : [];
  // A right-click update must never silently become an install or change another mod.
  const matches=host?.path ? found.filter(m=>m.id===host.path) : found;
  const conflict=!!host?.path && found.some(m=>m.exact && m.id!==host.path) && !matches.some(m=>m.exact);
  const missingTarget=!!host?.path && (!matches.length || conflict);
  const exact=matches.filter(m=>m.exact);
  const automatic=exact.length===1 && !exact[0].blocked && (!preferred || preferred===exact[0].id) ? exact[0] : undefined;
  const selected=selection===undefined ? automatic : matches.find(m=>m.id===selection);
  const selectedNeedsMismatchConfirm = Boolean(selected?.blocked && selected?.overridable);
  const collision=host?.path || direct && matches.find(m=>m.exact && (m.folder.toLowerCase()===folder.toLowerCase() || lane==="vanilla_pak"));
  const needsChoice=matches.length>0 && !selected && (selection===undefined || !!collision);
  const updating=!!replacing || !!selected;

  const role=inspection.identity?.runtimeRole;
  const wrongRole = target || dedicated ? role==="client" : role==="server";
  const build = dedicated || target || platform!=="gamepass" ? "win64" : "wingdk";
  const differentBuild = lane==="ue4ss_core" && !!storeVariant && storeVariant!=="universal" && storeVariant!==build;
  const showDeploy=deployTo && !target && !differentBuild && !wrongRole;
  const wrongLane=!!replacing && (lane!==replacing.installed.lane || differentBuild);
  const preflightBlocked = Boolean(preflight && !preflight.ok);
  const scanBlocked = Boolean(inspectLocal && (checking || (!!scanError && !bypassScanError) || !!needsChoice));
  const disabled = installing || manualSaving || preflightBlocked || missingTarget || !!target?.checking || scanBlocked || (selectedNeedsMismatchConfirm && !allowMismatch) || wrongLane || wrongRole || (differentBuild && (!!target || !!dedicated || !!direct));

  const remainingOtherPayloads = inspection.payloads
    .map((_, i) => i)
    .filter((i) => i !== choice && !installedChoices.includes(i));
  const keepExtract = inspection.payloads.length > 1 && remainingOtherPayloads.length > 0;

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if(disabled)return;
    const deploy=showDeploy && ((e.nativeEvent as SubmitEvent).submitter as HTMLButtonElement | null)?.value==="deploy";
    setError("");setInstalling(true);
    const officialFolder = folder;
    const officialName = name.trim() || inspection.suggestedName;
    const mismatchOverride = Boolean(selectedNeedsMismatchConfirm && allowMismatch);
    try {
      await onInstall({
        scanSaves,
        sessionId: inspection.sessionId,
        tempExtractDir: inspection.tempExtractDir,
        contentRoot: inspection.contentRoot,
        name: officialName,
        folderName: lane === "vanilla_pak" ? (replacing?.installed.folderName || selected?.folder || officialFolder) : officialFolder,
        version: replacing?.file.version || version.trim() || "1.0.0",
        source,
        update:replacing
          ? {id:replacing.installed.id,installedAt:replacing.installed.installedAt,allowMismatch:mismatchOverride}
          : selected?.installedAt
            ? {id:selected.id,installedAt:selected.installedAt,manual:true,allowMismatch:mismatchOverride}
            : undefined,
        updatePath:direct&&!host?selected?.id:undefined,
        allowMismatch: mismatchOverride,
        author: author.trim(),
        lane,
        isMaster: replacing?.installed.isMaster ?? selected?.master ?? (target||direct?false:isMaster),
        archiveName: inspection.archiveName,
        nexusModId: source && source.project>0 ? source.project : null,
        nexusFileId: source && source.project>0 ? source.file : null,
        profileId: direct?null:activeProfileId,
        fomodConfig: null,
        fomodSelection: null,
        storeVariant: lane === "ue4ss_core" ? (target ? "win64" : storeVariant) : null,
        keepExtract,
      },host && target ? {...target,updatePath:selected?.id} : target,!!deploy);
      if (keepExtract) {
        onComponentInstalled(choice);
      }
    } catch(e){setError(String(e))} finally {
      setInstalling(false);
    }
  }

  return (
    <TopModalDialog
      ariaLabel={updating ? "Update mod" : "Install mod"}
      onClose={onCancel}
      busy={installing}
      dismissOnBackdrop={false}
      widthClass="w-[min(36rem,94vw)]"
    >
      <form
        onSubmit={handleSubmit}
        className="w-full max-h-[calc(100dvh-2rem)] flex flex-col rounded-2xl border border-zinc-700 bg-zinc-900 shadow-2xl overflow-hidden"
      >
        <div className="px-5 py-4 border-b border-zinc-800 flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <Package className="w-5 h-5 text-amber-400" />
            <div>
              <h2 className="text-base font-semibold text-zinc-100">
                {updating?"Update mod":"Install Mod"}
              </h2>
              <div className="flex items-center gap-2 text-xs text-zinc-400">
                {source?.project ? <ProviderBadge provider={source.project<0?"curseforge":"nexus"}/> : null}
                <span className="break-all">{inspection.archiveName}</span>
              </div>
            </div>
          </div>
          <button
            type="button"
            onClick={onCancel}
            disabled={installing}
            className="text-zinc-400 hover:text-zinc-200 p-1"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="min-h-0 overflow-y-auto p-5 space-y-4">
          {preflight && (preflight.blockers.length > 0 || preflight.warnings.length > 0) && (
            <div
              role="status"
              className={`rounded-xl border p-3 text-xs space-y-2 ${
                preflight.blockers.length > 0
                  ? "border-rose-400/40 bg-rose-500/10 text-rose-200"
                  : "border-amber-400/35 bg-amber-500/10 text-amber-100"
              }`}
            >
              <div className="flex items-start justify-between gap-2">
                <div className="flex items-start gap-2 min-w-0">
                  <AlertTriangle size={15} className="shrink-0 mt-0.5" />
                  <div className="space-y-1 min-w-0">
                    {preflight.blockers.map((b, i) => (
                      <p key={"b" + i} className="font-medium leading-relaxed">{b}</p>
                    ))}
                    {preflight.warnings.map((w, i) => (
                      <p key={"w" + i} className="leading-relaxed">{w}</p>
                    ))}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setPreflightTick((n) => n + 1)}
                  title="Re-check preflight status"
                  className="shrink-0 inline-flex items-center gap-1 rounded-md border border-white/15 bg-black/25 px-2 py-1 text-[11px] hover:bg-white/10"
                >
                  <RefreshCw size={11} /> Re-check
                </button>
              </div>
            </div>
          )}
          {manualSavedPath && (
            <div role="status" className="rounded-xl border border-emerald-400/35 bg-emerald-500/10 p-3 text-xs text-emerald-200 space-y-1">
              <p className="font-medium">Saved to Manual staging folder and opened in Explorer:</p>
              <p className="font-mono text-[11px] break-all select-text text-emerald-100/90">{manualSavedPath}</p>
            </div>
          )}
          {inspection.payloads.length>1 && (
            <div className="rounded-xl border border-sky-400/25 bg-sky-500/[0.07] p-3 space-y-2 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-semibold text-sky-200">
                  Multi-component archive ({installedChoices.length} of {inspection.payloads.length} installed)
                </span>
                <span className="text-[11px] text-zinc-400">
                  Install each component below — Sync advances to the next automatically.
                </span>
              </div>
              <div className="flex flex-wrap gap-1.5">
                {inspection.payloads.map((p, i) => {
                  const done = installedChoices.includes(i);
                  const active = choice === i;
                  return (
                    <button
                      key={i}
                      type="button"
                      disabled={installing}
                      onClick={() => choose(i)}
                      className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-[11px] font-medium transition-colors ${
                        active
                          ? "border-amber-400/60 bg-amber-400/15 text-amber-100"
                          : done
                            ? "border-emerald-400/35 bg-emerald-500/10 text-emerald-200"
                            : "border-white/10 bg-black/25 text-zinc-300 hover:bg-white/10"
                      }`}
                    >
                      {done && <CheckCircle2 size={12} className="text-emerald-300 shrink-0" />}
                      <span>{p.suggestedFolderName || p.relativePath}</span>
                      <span className="text-[10px] text-zinc-400">· {LANE_LABELS[p.suggestedLane]}</span>
                    </button>
                  );
                })}
              </div>
            </div>
          )}
          <div className="rounded-xl bg-black/20 border border-white/10 px-4 py-3 space-y-1.5">
            <div className="flex items-center gap-2 flex-wrap"><strong className="text-sm text-zinc-100 break-all">{name}</strong>
              <span className="text-xs text-zinc-400">{replacing?.file.version??version}</span>
              <span className="rounded-md bg-amber-400/10 text-amber-200 px-2 py-1 text-[11px]">{LANE_LABELS[lane]}</span>
            </div>
            <p className="text-xs text-zinc-400 break-all">{inspection.payloads[choice].reason} · {folderName}</p>
            <p className="text-xs text-zinc-300">{host?"Server · "+host.name:target?"Dedicated server":direct?"Game folder":isMaster?"Shared with compatible modded profiles":dedicated?"Server staging · applies on start":deployTo?"Profile · "+deployTo:"Stage in the mod library"}</p>
          </div>
          {inspectLocal && checking && (
            <p role="status" className="text-xs text-zinc-400 inline-flex items-center gap-1.5">
              <RefreshCw size={12} className="animate-spin text-amber-300" />
              {scanWaiting ? "Waiting for previous game folder scan to finish…" : "Checking installed mods…"}
            </p>
          )}
          {inspectLocal && scanError && (
            <div role="alert" className="rounded-xl border border-rose-400/30 bg-rose-500/[0.08] p-3 text-xs space-y-2">
              <div className="flex items-start justify-between gap-2">
                <p className="text-rose-200 leading-relaxed flex-1 min-w-0 break-words">{scanError}</p>
                <button
                  type="button"
                  disabled={installing}
                  onClick={() => { setError(""); setScanError(""); setBypassScanError(false); rescan((n) => n + 1); }}
                  className="shrink-0 inline-flex items-center gap-1.5 rounded-xl border border-amber-300/35 bg-amber-300/[0.16] hover:bg-amber-300/[0.25] px-3 py-1.5 text-xs font-semibold text-amber-100 disabled:opacity-45"
                >
                  <RefreshCw size={12} /> Retry
                </button>
              </div>
              {!host && !bypassScanError && (
                <div className="flex items-center justify-between gap-2 pt-1 border-t border-white/[0.07] text-[11px] text-zinc-300">
                  <span>Still busy? You can retry the match check or continue installing directly.</span>
                  <button
                    type="button"
                    disabled={installing}
                    onClick={() => setBypassScanError(true)}
                    className="shrink-0 rounded-lg border border-white/10 bg-white/[0.05] hover:bg-white/[0.1] px-2.5 py-1 text-[11px] font-medium text-zinc-200"
                  >
                    Install anyway
                  </button>
                </div>
              )}
              {bypassScanError && (
                <p className="text-[11px] text-amber-200">
                  Match check bypassed — click Install below to proceed directly.
                </p>
              )}
            </div>
          )}
          {(inspectLocal || host) && !checking && !scanError && preferred && !matches.some(m=>m.id===preferred) &&
            <p className="text-xs text-amber-200">The selected mod is unavailable for this component. Check the loader or reopen the archive if the mod was removed.</p>}
          {conflict && <p role="alert" className="text-xs text-rose-300">This archive matches another server mod. Choose a matching archive or drop it on the server’s mod list.</p>}
          {!conflict && matches.length>0 && <fieldset disabled={installing} className="space-y-2 rounded-xl border border-amber-200/20 p-3 text-xs">
            <legend className="px-1 text-amber-200">{matches.length===1?"Installed match":"Choose an installed copy"}</legend>
            {matches.map(m=>{
              const hardBlocked = Boolean(m.blocked && !m.overridable);
              const willRename = lane !== "vanilla_pak" && m.folder.toLowerCase() !== folder.toLowerCase();
              return <div key={m.id} className="space-y-1.5">
                <label className="flex gap-2 items-start cursor-pointer">
                  <input className="mt-1 accent-amber-200" type="radio" name="match" checked={selected?.id===m.id} disabled={hardBlocked}
                    onChange={()=>{setSelection(m.id);setAllowMismatch(false);setError("")}}/>
                  <span className="min-w-0"><strong>Update {m.name}</strong> {m.version || ""} · {m.reason}
                    <span className="block text-zinc-400 break-all" title={m.id}>{direct?m.id.split(/[\\/]/).slice(-3).join(" / "):m.folder+" · "+m.id.slice(0,8)}{m.enabled===false?" · Disabled":""}</span>
                    {m.blocked && <span className="block text-amber-200">{m.mismatchDetail ? `${m.mismatchDetail} · ` : ""}{m.blocked}</span>}
                    {willRename && !hardBlocked && (
                      <span className="block text-sky-300/90 mt-0.5">
                        Will rename folder <code className="font-mono">{m.folder}</code> → <code className="font-mono">{folder}</code> and update only matching files.
                      </span>
                    )}
                  </span>
                </label>
                {selected?.id === m.id && m.blocked && m.overridable && (
                  <label className="ml-6 flex items-start gap-2 rounded-lg border border-amber-400/35 bg-amber-500/10 px-2.5 py-2 text-amber-100 cursor-pointer">
                    <input
                      type="checkbox"
                      className="mt-0.5 accent-amber-300"
                      checked={allowMismatch}
                      onChange={(e) => { setAllowMismatch(e.target.checked); setError(""); }}
                    />
                    <span>
                      <strong>Confirm official replacement / rename</strong> — rename <code className="font-mono">{m.folder}</code> to official <code className="font-mono">{folder}</code>, update matching files, and keep other existing files, settings &amp; load order.
                    </span>
                  </label>
                )}
              </div>;
            })}
            {!collision && <label className="flex gap-2 items-center"><input type="radio" name="match" checked={selection===""}
              onChange={()=>{setSelection("");setAllowMismatch(false);setError("")}}/>Install separately</label>}
            {selected ? <p className="text-zinc-400 leading-relaxed">{!selected.exact && "Verify this is the same mod. "}
              {selected.leftovers?"Restores missing mod files and enables the mod. Existing settings are kept.":host?"Updates matching files on this server only. Keeps other existing files, load order, enabled state and recognized settings.":direct?"Updates only files included in this archive and keeps other existing files, load order, enabled state and recognized settings.":"Updates only files included in this archive and keeps other existing files, load order & enabled state in all profiles sharing this copy."} {host?"Stop the server first.":"Close the game first."}</p>
              : <p className="text-amber-200">{host?.path?"Confirm the selected server mod before updating.":collision?"Choose Update or change the installation folder below.":needsChoice?"Select a match or install separately.":"The existing copy stays in place."}</p>}
          </fieldset>}
          {update && <div className="space-y-2 rounded-lg border border-amber-200/20 bg-amber-200/5 p-3 text-xs">
            <label className="flex items-center gap-2 text-amber-100">
              <input type="checkbox" checked={!!replacing} disabled={installing} onChange={e=>{setSeparate(!e.target.checked);setTarget(undefined);setError("")}} />
              Update {update.installed.name} · {update.installed.version} → {update.file.version}
            </label>
            <p className="leading-relaxed text-zinc-400">{replacing?"Keeps the same load order and enabled state in all profiles using this copy. Close the game before updating.":"Install as a separate mod. The existing copy will keep its update badge."}</p>
            {wrongLane && <p role="alert" className="text-amber-200">Choose the component matching the existing loader and storefront.</p>}
          </div>}
          {!host && !replacing && <InstallDestination direct={direct} inspection={inspection} target={target} change={v=>{setTarget(v);setError("")}} busy={installing} profileId={activeProfileId}/>}
          {inspection.identity && inspection.identity.sourceKind !== "inferred" && inspection.identity.modId && (
            <div className="flex flex-wrap items-center gap-2 text-xs text-zinc-300">
              <span>
                {inspection.identity.sourceKind === "sync_manifest"
                  ? "dragonwilds-sync.json"
                  : inspection.identity.sourceKind === "mod_json"
                    ? "mod.json"
                    : "ID.txt"}
              </span>
              <code>{inspection.identity.modId}</code>
              {inspection.identity.runtimeRole && <span className="capitalize">{inspection.identity.runtimeRole}</span>}
              {!source?.project && inspection.identity.provider && <ProviderBadge provider={inspection.identity.provider} />}
            </div>
          )}
          {inspection.saveManifest && <div className="rounded-lg border border-amber-400/20 bg-amber-400/5 px-3 py-2 text-xs text-amber-100">
            Clean Save · {inspection.saveManifest.modId} · {inspection.saveManifest.entries} declared save IDs
            <code className="ml-2 text-zinc-400" title={inspection.saveManifest.fingerprint}>{inspection.saveManifest.fingerprint.slice(0,12)}</code>
          </div>}
          {wrongRole && <p role="alert" className="text-xs text-amber-200">This mod requires a {role} profile. Select a matching destination.</p>}
          {differentBuild && <p className="text-xs text-amber-200">This build is for a different installation. Select a matching package before deploying.</p>}
          {lane === "ue4ss_core" && <LoaderVariant inspection={inspection}
            variant={storeVariant} change={setStoreVariant} server={!!target||!!dedicated} />}
          {inspection.needsConfirmation && (
            <div className="rounded-lg border border-amber-500/40 bg-amber-500/10 p-3 text-xs text-amber-200">
              Archive layout wasn&apos;t an exact match — confirm the installation route below before staging.
            </div>
          )}

          {!replacing && <details open={inspection.needsConfirmation} className="space-y-3">
            <summary className="text-xs text-zinc-300 cursor-pointer hover:text-amber-200">Edit details and installation type</summary>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-medium text-zinc-400 mb-1">
                Display Name
              </label>
              <input
                type="text"
                required
                value={name}
                onChange={(e) => setName(e.target.value)}
                className="w-full bg-zinc-950 border border-zinc-800 rounded-lg px-3 py-2 text-sm text-zinc-100 focus:outline-none focus:border-amber-500"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-zinc-400 mb-1">
                Mod Folder / Load Order ID
              </label>
              <input
                type="text"
                required
                value={folderName}
                onChange={(e) => setFolderName(e.target.value)}
                className="w-full bg-zinc-950 border border-zinc-800 rounded-lg px-3 py-2 text-sm font-mono text-zinc-100 focus:outline-none focus:border-amber-500"
              />
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-medium text-zinc-400 mb-1">
                Version
              </label>
              <input
                type="text"
                value={version}
                onChange={(e) => setVersion(e.target.value)}
                className="w-full bg-zinc-950 border border-zinc-800 rounded-lg px-3 py-2 text-sm text-zinc-100"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-zinc-400 mb-1">
                Author
              </label>
              <input
                type="text"
                value={author}
                onChange={(e) => setAuthor(e.target.value)}
                placeholder="Optional"
                className="w-full bg-zinc-950 border border-zinc-800 rounded-lg px-3 py-2 text-sm text-zinc-100"
              />
            </div>
          </div>

          <div>
            <label className="block text-xs font-medium text-zinc-400 mb-1.5">
              Installation type
            </label>
            <div className="grid grid-cols-2 gap-2">
              {ALL_LANES.map((opt) => (
                <button
                  key={opt}
                  type="button"
                  aria-pressed={lane===opt}
                  onClick={() => {
                    setLane(opt);
                    setIsMaster(opt === "ue4ss_core" || opt === "runeschema_core");
                  }}
                  className={`px-3 py-2 rounded-lg border text-xs font-medium text-left transition-colors ${
                    lane === opt
                      ? "border-amber-500 bg-amber-500/15 text-amber-200"
                      : "border-zinc-800 bg-zinc-950 text-zinc-400 hover:border-zinc-700"
                  }`}
                >
                  {LANE_LABELS[opt]}
                </button>
              ))}
            </div>
          </div>



          {!direct && <label className="flex items-start gap-2.5 p-3 rounded-lg border border-zinc-800 bg-zinc-950/60 cursor-pointer">
            <input
              type="checkbox"
              disabled={!!target}
                  checked={!target&&isMaster}
              onChange={(e) => setIsMaster(e.target.checked)}
              className="mt-0.5 accent-amber-500"
            />
            <div>
              <div className="text-sm font-medium text-zinc-200 flex items-center gap-1.5">
                <ShieldCheck className="w-4 h-4 text-amber-400" />
                Set as Master File (shared across all modded profiles)
              </div>
              <div className="text-xs text-zinc-400 mt-0.5">
                Ideal for UE4SS, RuneSchema, and shared dependency frameworks.
              </div>
            </div>
          </label>}

          </details>}
          {inspection.detectedFilesPreview.length > 0 && (
            <div className="rounded-lg border border-zinc-800 bg-zinc-950/80 p-3">
              <div className="text-xs font-medium text-zinc-400 flex items-center gap-1.5 mb-2">
                <FolderTree className="w-3.5 h-3.5" />
                Archive Contents Preview ({inspection.detectedFilesPreview.length}
                {inspection.detectedFilesPreview.length >= 25 ? "+" : ""} files)
              </div>
              <div className="max-h-28 overflow-y-auto text-[11px] font-mono text-zinc-400 space-y-0.5">
                {inspection.detectedFilesPreview.map((f, idx) => (
                  <div key={idx} className="truncate">
                    {f}
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>

        <div className="border-t border-white/10 px-5 py-3"><TraceOption value={scanSaves} change={setScanSaves} disabled={installing}/></div>
        {installing && transferProgress && transferProgress.status === "installing" && (
          <div className="px-5 py-2.5 border-t border-emerald-400/20 bg-emerald-500/[0.06] space-y-1.5">
            <div className="flex items-center justify-between text-xs text-emerald-200 tabular-nums">
              <span className="truncate font-medium">
                {updating ? "Updating" : "Installing"} files…
                {typeof transferProgress.filesDone === "number" && transferProgress.totalFiles
                  ? ` (${transferProgress.filesDone} / ${transferProgress.totalFiles})`
                  : ""}
              </span>
              <span className="shrink-0 font-mono">
                {transferProgress.totalBytes
                  ? `${formatBytes(transferProgress.downloadedBytes)} / ${formatBytes(transferProgress.totalBytes)} (${Math.round(Math.min(100, (transferProgress.downloadedBytes / transferProgress.totalBytes) * 100))}%)`
                  : formatBytes(transferProgress.downloadedBytes)}
              </span>
            </div>
            <div className="w-full h-1.5 rounded-full bg-white/10 overflow-hidden">
              <div
                className="h-full rounded-full bg-gradient-to-r from-emerald-500 to-teal-300 transition-[width] duration-150"
                style={{
                  width: transferProgress.totalBytes
                    ? `${Math.max(3, Math.min(100, (transferProgress.downloadedBytes / transferProgress.totalBytes) * 100))}%`
                    : "45%",
                }}
              />
            </div>
          </div>
        )}
        {error && (
          <div role="alert" className="px-5 py-2.5 border-t border-rose-500/20 bg-rose-500/[0.06] flex flex-wrap items-center justify-between gap-2 text-xs text-rose-200">
            <p className="flex-1 min-w-0 break-words">{error.replace(/^Configuration error:\s*/i, "")}</p>
            <div className="flex items-center gap-1.5 shrink-0">
              {!disabled && (
                <button
                  type="submit"
                  value={showDeploy ? "deploy" : "stage"}
                  disabled={installing}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-amber-300/35 bg-amber-300/[0.18] px-3 py-1.5 text-[11px] font-semibold text-amber-100 hover:bg-amber-300/[0.26] disabled:opacity-50"
                >
                  <RefreshCw size={12} /> Retry
                </button>
              )}
              {inspectLocal && (
                <button
                  type="button"
                  disabled={installing}
                  onClick={() => { setError(""); rescan((n) => n + 1); }}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-white/10 bg-white/[0.05] px-2.5 py-1.5 text-[11px] font-medium text-zinc-200 hover:bg-white/[0.1] disabled:opacity-50"
                >
                  Refresh matches
                </button>
              )}
              <button
                type="button"
                disabled={manualSaving || installing}
                onClick={() => void handleSaveToManual()}
                className="inline-flex items-center gap-1.5 rounded-xl border border-white/10 bg-white/[0.05] px-2.5 py-1.5 text-[11px] font-medium text-zinc-200 hover:bg-white/[0.1] disabled:opacity-50"
              >
                <FolderDown size={13} /> {manualSaving ? "Saving…" : "Save to Manual"}
              </button>
            </div>
          </div>
        )}
        <div className="px-5 py-3.5 border-t border-zinc-800 bg-zinc-900/80 flex flex-wrap items-center justify-between gap-2.5">
          <button
            type="button"
            disabled={manualSaving || installing}
            onClick={() => void handleSaveToManual()}
            title={
              preflight?.manualStagingDir
                ? `Stage a clean copy in ${preflight.manualStagingDir} for manual installation`
                : "Stage a clean copy in downloads/manual for manual installation"
            }
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-white/10 bg-white/[0.04] hover:bg-white/[0.09] text-xs font-medium text-zinc-200 disabled:opacity-50"
          >
            <FolderDown size={14} /> {manualSaving ? "Saving…" : "Save to Manual"}
          </button>
          <div className="flex items-center gap-2.5 ml-auto">
          <button
            type="button"
            onClick={onBack??onCancel}
            disabled={installing}
            className="px-4 py-2 rounded-lg text-sm text-zinc-300 hover:bg-zinc-800"
          >
            {onBack?"Back":installedChoices.length>0?"Done":"Cancel"}
          </button>
          {showDeploy && <button type="submit" value="stage" disabled={disabled} className="px-4 py-2 rounded-lg border border-white/10 text-sm hover:bg-white/5 disabled:opacity-50">{updating?"Update only":"Stage only"}</button>}
          <button
            type="submit" value={showDeploy?"deploy":"stage"}
            disabled={disabled}
            className="px-5 py-2 rounded-xl text-sm font-semibold bg-amber-300/[0.16] border border-amber-300/30 hover:bg-amber-300/[0.24] text-amber-100 disabled:opacity-45"
          >
            {installing
              ? (updating?"Updating…":"Installing…")
              : error
                ? "Retry install"
              : keepExtract
                ? `${updating?"Update":"Install"} & next (${installedChoices.length + 1}/${inspection.payloads.length})`
                : updating?host?"Update server mod":showDeploy?"Update & deploy":"Update mod":target?.updatePath?"Update server mod":target?target.includeClient?"Install both":"Install to server":direct?"Install to game folder":showDeploy?"Stage & deploy":dedicated?"Stage for server":"Install to Staging"}
          </button>
          </div>
        </div>
      </form>
    </TopModalDialog>
  );
}
