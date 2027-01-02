import { useEffect, useMemo, useRef, useState } from "react";
import { usePresenceFocus } from "../lib/presence";
import { open, save } from "@tauri-apps/plugin-dialog";
import { invoke } from "../lib/activity";
import { Download, Upload, Search } from "lucide-react";
import { LibraryType, SaveType } from "../components/SaveType";
import { SaveBar } from "../components/SaveButton";
import { SaveConverter } from "../components/SaveConverter";
import { confirm, chooseWorldDeletion } from "../components/ConfirmationDialog";
import { useRemember } from "../lib/navigation";
import { InspectName } from "../components/Inspector";
import { TopModalDialog } from "../components/TopModalDialog";
import { fileActions, MoreActions, useItemMenu } from "../components/ItemMenu";
import {
  Archive,
  Database,
  HardDrive,
  RotateCcw,
  ShieldCheck,
  Trash2,
  Shield,
  Lock,
  Unlock,
  Save,
  WifiOff,
  FileCode2,
  ExternalLink,
  Globe,
  User,
  ArrowLeftRight,
  RefreshCw,
  FolderOpen,
  Sparkles,
  Wrench,
} from "lucide-react";
import { openUrl, revealItemInDir } from "@tauri-apps/plugin-opener";
import { WorldCleanup } from "../components/WorldCleanup";
import { CleanSave } from "../components/CleanSave";
import { RsSavesPanel } from "../components/RsSavesPanel";
import { api, formatBytes } from "../lib/tauri";
import type {
  DiscoveredSaveFile,
  GameInstallation,
  ProfileRecord,
  SaveBackupRecord,
  ServerWorldRecord,
  VanillaBackupRecord,
  VanillaEstimate,
} from "../types";

interface SavesBackupsViewProps {
  onImport:(paths:string[])=>void;
  jump?:import("../components/FindMenu").Destination;
  activeProfile: ProfileRecord | null;
  installation: GameInstallation | null;
  onUpdateProfile: (profile: ProfileRecord) => Promise<void>;
  onNotify: (msg: string) => void;
  onOpenFrameworks?: () => void;
  showProfileConfig: boolean;
}

import { CharacterBuilder } from "../components/CharacterBuilder";

type WorldTab = import("../components/FindMenu").SaveTab;
type BackupFilter = "all" | "world" | "player" | "both";
function category(b: SaveBackupRecord) {
  return (b.backupKind || "both").replace(/^(file|wgs_removed|wgs)_/, "");
}

function confirmChange(title: string, body: string, action: string) {
  return confirm(body, { title, kind: "warning", okLabel: action, cancelLabel: "Cancel" });
}

export function SavesBackupsView({
  onImport,
  jump,
  activeProfile,
  installation,
  onUpdateProfile,
  onNotify,
  onOpenFrameworks,
  showProfileConfig,
}: SavesBackupsViewProps) {
  const itemMenu = useItemMenu();
  const [tab, setTab] = useRemember<WorldTab>("save.page",jump?.save??"worlds");
  usePresenceFocus("saves",tab==="worlds"?"saves":tab);
  useEffect(()=>{if(jump?.save)setTab(jump.save)},[jump]);
  const [saveFeedback, setSaveFeedback] = useState("");
  useEffect(() => { setSaveFeedback(""); }, [tab]);
  const [cleanupPath, setCleanupPath] = useState("");
  const [oldSave,setOldSave]=useState<{path:string}>();
  useEffect(()=>{
    function receive(e:Event){setOldSave({path:(e as CustomEvent<string>).detail});setTab("builder")}
    window.addEventListener("sync-character-drop",receive);
    return ()=>window.removeEventListener("sync-character-drop",receive);
  },[]);
  const [discoveredSaves, setDiscoveredSaves] = useState<DiscoveredSaveFile[]>([]);
  const [serverWorlds, setServerWorlds] = useState<ServerWorldRecord[]>([]);
  const [rssavesSummary, setRssavesSummary] = useState<{ active: boolean; count: number }>({ active: false, count: 0 });
  // Play-type & format converter state
  const [selectedSavePath, setSelectedSavePath] = useState<string>("");
  // Backups & Vanilla state
  const [saveBackups, setSaveBackups] = useState<SaveBackupRecord[]>([]);
  const [backupFilter, setBackupFilter] = useState<BackupFilter>("all");
  const [vanillaBackups, setVanillaBackups] = useState<VanillaBackupRecord[]>([]);
  const [estimate, setEstimate] = useState<VanillaEstimate | null>(null);
  const [saveLabel, setSaveLabel] = useState("manual_backup");
  const [vanillaLabel, setVanillaLabel] = useState("Pre-Patch Snapshot");
  const [includePaks, setIncludePaks] = useState(false);
  const [offlinePresetPreview, setOfflinePresetPreview] = useState("");
  const [busy, setBusy] = useState(false);

  // Local draft of active profile config
  const [offlineMode, setOfflineMode] = useState(activeProfile?.offlineMode ?? false);
  const [isolateSaves, setIsolateSaves] = useState(activeProfile?.isolateSaves ?? true);
  const [launchArgs, setLaunchArgs] = useState(activeProfile?.launchArgs ?? "");
  const [customIni, setCustomIni] = useState(activeProfile?.customEngineIni ?? "");

  useEffect(() => {
    if (activeProfile) {
      setOfflineMode(activeProfile.offlineMode);
      setIsolateSaves(activeProfile.isolateSaves);
      setLaunchArgs(activeProfile.launchArgs);
      setCustomIni(activeProfile.customEngineIni);
    }
  }, [activeProfile?.id, activeProfile?.updatedAt]);

  const scanId = useRef(0);
  const [scanning, setScanning] = useState(true);
  const [scanError, setScanError] = useState("");
  async function refresh() {
    const id = ++scanId.current;
    setScanning(true);
    setScanError("");
    try {
      const [saves, vanillas, preset, files, srvList, rsStatus] = await Promise.all([
        api.listSaveBackups(activeProfile?.id ?? null), api.listVanillaBackups(),
        api.getOfflineIniPreset(), api.discoverWorldsAndSaves(), api.listServerWorlds(),
        api.rssavesStatus().catch(() => null),
      ]);
      if (id !== scanId.current) return;
      setSaveBackups(saves);
      setVanillaBackups(vanillas);
      setOfflinePresetPreview(preset);
      setDiscoveredSaves(files);
      setServerWorlds(srvList);
      if (rsStatus) {
        setRssavesSummary({
          active: rsStatus.runeschemaInstalled || Boolean(rsStatus.dataDir),
          count: rsStatus.characterSidecarCount + rsStatus.worldSidecarCount,
        });
      }
    } catch (e) {
      if(id===scanId.current)setScanError("Could not refresh saves. "+String(e));
    } finally {
      if(id===scanId.current)setScanning(false);
    }
  }

  useEffect(() => {
    setDiscoveredSaves([]);
    setSaveBackups([]);
    setSelectedSavePath("");
    void refresh();
    return () => { ++scanId.current; };
  }, [activeProfile?.id, installation?.rootPath]);

  useEffect(() => {
    if(tab!=="backups" || !installation?.isValid)return;
    let live=true;
    setEstimate(null);
    api.estimateVanillaBackup().then(result=>{if(live)setEstimate(result)}).catch(()=>{});
    return ()=>{live=false};
  },[tab,installation?.rootPath,installation?.isValid]);

  async function handleCreateSaveBackup(kind: "world" | "player" | "both") {
    if (!activeProfile) return;
    setBusy(true);
    try {
      await api.createSaveBackup(
        activeProfile.id,
        saveLabel.trim() || `${kind}_backup`,
        kind
      );
      await refresh();
      onNotify(
        kind === "world"
          ? "World Save backup created."
          : kind === "player"
          ? "Player (Character) Save backup created."
          : "Full (World + Player) save backup created."
      );
    } catch (e) {
      onNotify(String(e));
    } finally {
      setBusy(false);
    }
  }

  async function backupFile(save: DiscoveredSaveFile, remove = false) {
    if (!activeProfile || busy) return;
    setBusy(true);
    try {
      let withoutBackup = false;
      const removeLocal=remove && save.format==="wgs";
      if(removeLocal){
        if(!await confirmChange("Remove local "+(save.saveType==="world"?"world":"character")+"?",
          "Sync will verify a backup of “"+save.name+"” before removing this file from this PC. This can make the local slot unavailable. Xbox may download it again. Sync leaves cloud data and the Xbox index alone.\n\n"+save.sourceLabel+"\n"+save.path,
          "Back up and remove"))return;
      }else if (remove) {
        const choice = await chooseWorldDeletion(save.name, save.sourceLabel, save.path);
        if (choice === "cancel") return;
        withoutBackup = choice === "delete";
      }
      await api.backupSaveFile(save, activeProfile.id, remove, withoutBackup, removeLocal);
      if (remove) {
        if (selectedSavePath === save.path) setSelectedSavePath("");
        if (oldSave?.path === save.path) setOldSave(undefined);
        if (cleanupPath === save.path) setCleanupPath("");
      }
      setBackupFilter("all");
      await refresh();
      setSaveFeedback(removeLocal ? "Removed the local copy. Restore it from Backups & Rollback while its slot is empty." : withoutBackup ? "Deleted " + save.name + " without a backup." : (remove ? "Backed up and deleted " : "Backed up ") + save.name + ". Find the ZIP in Backups & Rollback.");
    } catch (error) {
      onNotify(String(error));
      await refresh().catch(() => {});
    } finally {
      setBusy(false);
    }
  }

  async function handleRestoreSave(b: SaveBackupRecord) {
    const single = b.backupKind.startsWith("file_");
    const scope = b.backupKind.startsWith("wgs_removed_") ? "Restore only the missing local Xbox file? Sync will stop if the slot already contains save data." : single ? "Restore this save to its original location? Sync backs up the current file if it exists."
      : "Replace the entire " + (b.backupKind === "both" ? "world and character folders" :
          b.backupKind === "world" ? "world folder" : "character folder") + " with this snapshot? Sync takes a safety backup first.";
    if (!await confirmChange("Restore backup?", b.label + "\n" + scope, "Restore")) return;
    setBusy(true);
    try {
      await api.restoreSaveBackup(b.id);
      await refresh();
      onNotify(single || b.backupKind.startsWith("wgs_removed_") ? "Restored the selected save." : "Restored the snapshot. A safety backup was created.");
    } catch (e) {
      onNotify(String(e));
    } finally {
      setBusy(false);
    }
  }

  async function handleDeleteSave(id: string) {
    if (!await confirmChange("Delete backup?", "Permanently delete this ZIP? Your live saves will stay in place.\n\n" +
      saveBackups.find(b => b.id === id)?.archivePath, "Delete backup")) return;
    setBusy(true);
    try {
      await api.deleteSaveBackup(id);
      await refresh();
    } catch (e) {
      onNotify(String(e));
    } finally {
      setBusy(false);
    }
  }

  async function handleCreateVanillaBackup() {
    setBusy(true);
    try {
      await api.createVanillaBackup(
        vanillaLabel.trim() || "Vanilla Snapshot",
        includePaks
      );
      await refresh();
      onNotify("Vanilla game snapshot created.");
    } catch (e) {
      onNotify(String(e));
    } finally {
      setBusy(false);
    }
  }

  async function handleRestoreVanilla(id: string) {
    if (!await confirmChange("Restore game files?", "Overwrite the installed game files with this snapshot?\n\n" +
      vanillaBackups.find(b => b.id === id)?.label, "Restore")) return;
    setBusy(true);
    try {
      const count = await api.restoreVanillaBackup(id);
      onNotify(`Restored ${count} vanilla game file(s).`);
    } catch (e) {
      onNotify(String(e));
    } finally {
      setBusy(false);
    }
  }

  async function handleDeleteVanilla(id: string) {
    if (!await confirmChange("Delete game snapshot?", "Permanently delete this backup folder and its files?\n\n" +
      vanillaBackups.find(b => b.id === id)?.backupDir, "Delete snapshot")) return;
    setBusy(true);
    try {
      await api.deleteVanillaBackup(id);
      await refresh();
    } catch (e) {
      onNotify(String(e));
    } finally {
      setBusy(false);
    }
  }

  async function handleToggleSteamLock() {
    if (!estimate) return;
    setBusy(true);
    try {
      const locked = await api.setSteamUpdateLock(!estimate.steamUpdateLocked);
      await refresh();
      onNotify(
        locked
          ? "Steam appmanifest_1374490.acf set Read-Only to prevent auto-updates."
          : "Steam update lock removed."
      );
    } catch (e) {
      onNotify(String(e));
    } finally {
      setBusy(false);
    }
  }

  const configDirty = !!activeProfile && (
    offlineMode !== (activeProfile.offlineMode ?? false) || isolateSaves !== (activeProfile.isolateSaves ?? true) ||
    launchArgs !== (activeProfile.launchArgs ?? "") || customIni !== (activeProfile.customEngineIni ?? "")
  );
  const [configError, setConfigError] = useState("");
  const [savingConfig, setSavingConfig] = useState(false);
  useEffect(() => setConfigError(""), [activeProfile?.id]);
  async function handleSaveProfileConfig() {
    if (!activeProfile) return;
    setBusy(true);
    setConfigError("");
    setSavingConfig(true);
    try {
      await onUpdateProfile({
        ...activeProfile,
        offlineMode,
        isolateSaves,
        launchArgs,
        customEngineIni: customIni,
      });
    } catch (e) {
      setConfigError(String(e));
    } finally {
      setSavingConfig(false);
      setBusy(false);
    }
  }

  const worldFiles = useMemo(
    () => discoveredSaves.filter((s) => s.saveType === "world"),
    [discoveredSaves]
  );
  const playerFiles = useMemo(
    () => discoveredSaves.filter((s) => s.saveType === "player"),
    [discoveredSaves]
  );
  const filteredBackups = useMemo(
    () =>
      backupFilter === "all"
        ? saveBackups
        : saveBackups.filter((b) => category(b) === backupFilter),
    [backupFilter, saveBackups]
  );

  const [filter,setFilter]=useState("");
  const [selection,setSelection]=useState<string[]>([]);
  useEffect(()=>{setSelection([])},[discoveredSaves]);
  const selected=discoveredSaves.filter(s=>selection.includes(s.path));
  const [bulkDeleteConfirm, setBulkDeleteConfirm] = useState<DiscoveredSaveFile[] | null>(null);
  const [bulkProgress, setBulkProgress] = useState<string>("");
  const [selectedBackups, setSelectedBackups] = useState<string[]>([]);
  useEffect(() => { setSelectedBackups([]); }, [saveBackups]);
  const matches=(s:DiscoveredSaveFile)=>[s.name,s.format,s.sourceLabel,s.wgsSlot].join(" ").toLowerCase().includes(filter.trim().toLowerCase());
  function toggle(rows:DiscoveredSaveFile[],checked:boolean){
    const paths=new Set(rows.map(s=>s.path));
    setSelection(old=>checked?[...new Set([...old,...paths])]:old.filter(p=>!paths.has(p)));
  }
  async function runBulkDeleteSaves(targets: DiscoveredSaveFile[], withoutBackup: boolean) {
    if (!activeProfile || !targets.length || busy) return;
    setBulkDeleteConfirm(null);
    setBusy(true);
    setSaveFeedback("");
    let removed = 0;
    const failed: string[] = [];
    try {
      for (let i = 0; i < targets.length; i++) {
        const s = targets[i];
        setBulkProgress(`Deleting ${i + 1}/${targets.length}: ${s.name}…`);
        const removeLocal = s.format === "wgs";
        const skipBackup = withoutBackup && !removeLocal;
        try {
          await api.backupSaveFile(s, activeProfile.id, true, skipBackup, removeLocal);
          removed++;
          if (selectedSavePath === s.path) setSelectedSavePath("");
          if (oldSave?.path === s.path) setOldSave(undefined);
          if (cleanupPath === s.path) setCleanupPath("");
        } catch (err) {
          failed.push(`${s.name}: ${String(err)}`);
        }
      }
      setSelection([]);
      setBackupFilter("all");
      await refresh();
      const summary = withoutBackup
        ? `Deleted ${removed} of ${targets.length} save${targets.length === 1 ? "" : "s"}.`
        : `Backed up and deleted ${removed} of ${targets.length} save${targets.length === 1 ? "" : "s"}. Find safety ZIPs in Backups.`;
      setSaveFeedback(failed.length ? `${summary} ${failed.length} failed (${failed[0]}).` : summary);
    } finally {
      setBulkProgress("");
      setBusy(false);
    }
  }
  async function runBulkDeleteBackups() {
    const targets = filteredBackups.filter((b) => selectedBackups.includes(b.id));
    if (!targets.length || busy) return;
    const totalSize = formatBytes(targets.reduce((acc, b) => acc + b.sizeBytes, 0));
    const listPreview = targets.slice(0, 8).map((b) => `• ${b.label}`).join("\n") + (targets.length > 8 ? `\n…and ${targets.length - 8} more` : "");
    if (
      !(await confirmChange(
        `Delete ${targets.length} backup${targets.length === 1 ? "" : "s"}?`,
        `Permanently delete ${targets.length} backup ZIP${targets.length === 1 ? "" : "s"} (${totalSize})? Your live saves stay untouched.\n\n${listPreview}`,
        `Delete ${targets.length} backup${targets.length === 1 ? "" : "s"}`
      ))
    ) {
      return;
    }
    setBusy(true);
    let deleted = 0;
    try {
      for (let i = 0; i < targets.length; i++) {
        setBulkProgress(`Deleting backup ${i + 1}/${targets.length}…`);
        await api.deleteSaveBackup(targets[i].id);
        deleted++;
      }
      setSelectedBackups([]);
      await refresh();
      setSaveFeedback(`Deleted ${deleted} backup${deleted === 1 ? "" : "s"}.`);
    } catch (e) {
      onNotify(`Deleted ${deleted} of ${targets.length} backups. ${String(e)}`);
      await refresh().catch(() => {});
    } finally {
      setBulkProgress("");
      setBusy(false);
    }
  }
  async function browseSaves(){
    try{
      const paths=await open({multiple:true,filters:[{name:"Dragonwilds saves and archives",extensions:["zip","rar","7z","sav","json","wgs","bak","backup"]}]});
      if(paths)onImport(paths);
    }catch(e){setSaveFeedback(String(e))}
  }
  async function exportZip(saves:DiscoveredSaveFile[]){
    setBusy(true);setSaveFeedback("");
    try{
      const path=await save({defaultPath:"Dragonwilds-saves-"+new Date().toISOString().replace(/[:.]/g,"-")+".zip",filters:[{name:"ZIP archive",extensions:["zip"]}]});
      if(!path)return;
      const output=/\.zip$/i.test(path)?path:path+".zip";
      await invoke("export_save_pack",{saves,output});
      setSaveFeedback("Exported "+saves.length+(saves.length===1?" save to ":" saves to ")+output);
      setSelection([]);
    }catch(e){setSaveFeedback(String(e))}finally{setBusy(false)}
  }
  function saveRow(s: DiscoveredSaveFile) {
    const world = s.saveType === "world";
    const cloud = s.format === "wgs";
    function convert() {
      setTab("convert");
      setSelectedSavePath(s.path);
    }
    const marked=selection.includes(s.path);
    return <div key={s.path} {...itemMenu(s.name, [
      {label:"Export ZIP",icon:Download,disabled:busy,run:()=>exportZip([s])},
      { label: cloud ? "Back up local copy" : "Back up", icon: Save, disabled: busy || !activeProfile, run: () => backupFile(s) },
      { label: world ? "Convert world" : "Convert character", icon: ArrowLeftRight, dividerBefore: true, run: convert },
      { label: world ? "Clean world" : "Clean save", icon: Sparkles,
        run: () => {setCleanupPath(s.path); setTab(world ? "cleanup" : "clean");} },
      !world && { label: "Recover in Save Builder", icon: User, run: () => {setOldSave({path:s.path}); setTab("builder");} },
      ...fileActions(s.path).map((a, idx) => idx === 0 ? { ...a, dividerBefore: true } : a),
      { label: cloud ? "Delete local copy…" : world ? "Delete world…" : "Delete character…", icon: Trash2, danger: true, dividerBefore: true,
            disabled: busy || !activeProfile, run: () => backupFile(s, true) },
    ])} className={"flex items-center gap-2 rounded-lg border p-2.5 "+(marked?"border-amber-300/30 bg-amber-300/[.05]":"border-white/[.06] bg-zinc-950/60 hover:border-white/15")}>
      <input type="checkbox" aria-label={"Select "+s.name+" "+s.sourceLabel} className="h-4 w-4 shrink-0 cursor-pointer accent-amber-300" checked={marked} onChange={e=>toggle([s],e.target.checked)}/>
      <LibraryType save={s}/>
      <div className="min-w-0 flex-1" title={s.path}>
        <div className="flex items-center gap-1.5 text-xs font-semibold text-zinc-100">
          <InspectName info={{name:s.name,path:s.path,kind:world?"World":"Character",fields:{Format:s.format.toUpperCase(),Location:s.sourceLabel,Slot:s.wgsSlot,Scope:s.scope,Size:formatBytes(s.sizeBytes),Modified:s.modifiedAt}}}/>
          <span className={"shrink-0 rounded px-1.5 text-[10px] uppercase " +
            (world ? "bg-emerald-500/15 text-emerald-300" : "bg-sky-500/15 text-sky-300")}>{s.format}</span>
        </div>
        <div className="truncate text-[10.5px] text-zinc-500">{s.sourceLabel} • {formatBytes(s.sizeBytes)}</div>
      </div>
      <button type="button" onClick={convert} className="shrink-0 rounded bg-white/[0.06] px-2 py-1 text-[11px] text-amber-300 hover:bg-white/[0.12]">
        Convert
      </button>
      <MoreActions name={s.name}/>
    </div>;
  }

  const TAB_SUBTITLES: Record<WorldTab, string> = {
    worlds: "Browse, back up, import, or share your worlds and characters in one place.",
    rssaves: "Inspect and back up RuneSchema (RSSaves) character and world sidecar databases.",
    backups: "Create safety snapshots and restore previous saves or vanilla game files.",
    clean: "Remove leftover mod data from a character save into a safe separate copy.",
    cleanup: "Repair broken buildings or remove modded structures from a world save.",
    convert: "Convert worlds and characters between Steam, Epic, Game Pass, and server formats.",
    builder: "Recover or rebuild character inventory, recipes, and unlocks safely.",
  };

  const showRsSavesTab = rssavesSummary.active || tab === "rssaves";
  const saveTabs: {
    id: WorldTab;
    label: string;
    icon: typeof FolderOpen;
    count: number | null;
    group: "library" | "tools";
  }[] = [
    { id: "worlds", label: "All saves", icon: FolderOpen, count: discoveredSaves.length, group: "library" },
    { id: "backups", label: "Backups", icon: Archive, count: saveBackups.length + vanillaBackups.length, group: "library" },
    ...(showRsSavesTab
      ? [{ id: "rssaves" as WorldTab, label: "RSSaves", icon: Database, count: rssavesSummary.active ? rssavesSummary.count : null, group: "library" as const }]
      : []),
    { id: "clean", label: "Clean Save", icon: ShieldCheck, count: null, group: "tools" },
    { id: "cleanup", label: "Clean World", icon: Sparkles, count: null, group: "tools" },
    { id: "convert", label: "Convert", icon: ArrowLeftRight, count: null, group: "tools" },
    { id: "builder", label: "Save Builder", icon: Wrench, count: null, group: "tools" },
  ];

  return (
    <div className="mx-auto space-y-4 max-w-5xl">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold text-zinc-100">Saves &amp; Worlds</h1>
          <p className="text-xs text-zinc-400 mt-0.5">
            {TAB_SUBTITLES[tab]}
          </p>
        </div>
        <button
          type="button"
          disabled={scanning || busy} onClick={() => void refresh()}
          className="px-3 py-1.5 rounded-lg text-xs font-medium bg-white/[0.05] hover:bg-white/[0.1] text-zinc-200 border border-white/[0.08] inline-flex items-center gap-1.5"
        >
          <RefreshCw className={"w-3.5 h-3.5 "+(scanning?"animate-spin":"")} /> {scanning?"Scanning…":"Rescan Saves"}
        </button>
      </div>

      {scanError && <p role="alert" className="text-xs text-rose-200">{scanError} Use Rescan Saves to try again.</p>}
      {/* Clean Underlined Sub-Tabs */}
      <div className="flex flex-wrap items-center gap-1 border-b border-white/[0.07]">
        {saveTabs.map(({ id, label, icon: Icon, count, group }, idx) => {
          const active = tab === id;
          const startsTools = group === "tools" && (idx === 0 || saveTabs[idx - 1].group !== "tools");
          return (
            <div key={id} className="inline-flex items-center">
              {startsTools && <span aria-hidden="true" className="mx-1.5 h-4 w-px bg-white/10" />}
              <button
                type="button"
                aria-pressed={active}
                onClick={() => setTab(id)}
                className={`relative px-3 py-2.5 text-xs font-medium whitespace-nowrap transition-colors inline-flex items-center gap-1.5 ${
                  active ? "text-zinc-100" : "text-zinc-400 hover:text-zinc-200"
                }`}
              >
                <Icon size={13.5} className={active ? "text-amber-300 shrink-0" : "text-zinc-500 shrink-0"} />
                <span>{label}</span>
                {count !== null && (
                  <span
                    className={`px-1.5 py-0.2 rounded-full text-[10px] font-mono ${
                      active
                        ? "bg-amber-500/20 text-amber-300"
                        : "bg-white/[0.06] text-zinc-500"
                    }`}
                  >
                    {count}
                  </span>
                )}
                {active && (
                  <span className="absolute left-2 right-2 bottom-0 h-[2px] rounded-t-full bg-amber-400" />
                )}
              </button>
            </div>
          );
        })}
      </div>

      {saveFeedback && <div role="status" className="flex items-center gap-2 rounded-lg border border-white/10 bg-zinc-900/70 px-3 py-2 text-xs">
        <span className="flex-1 text-zinc-200">{saveFeedback}</span>
        <button type="button" className="text-zinc-400 hover:text-zinc-100" onClick={() => setSaveFeedback("")}>Dismiss</button>
      </div>}

      {/* TAB: RSSAVES (RuneSchema Save Extensions) */}
      {tab === "rssaves" && (
        <RsSavesPanel
          onOpenCleanSave={(p) => {
            setCleanupPath(p);
            setTab("clean");
          }}
          onOpenFrameworks={onOpenFrameworks}
          onNotify={onNotify}
        />
      )}

      {/* TAB 1: WORLDS & SETTINGS */}
      {tab === "worlds" && (
        <div className="space-y-5">
          <div data-save-library="" className="space-y-3">
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <label className="relative min-w-48 flex-1">
                <Search size={14} className="absolute left-3 top-2.5 text-zinc-500"/>
                <input type="search" aria-label="Search saves" placeholder="Search names, source or format" className="h-9 w-full rounded-lg border border-white/10 bg-white/[.035] !pl-9 pr-3 focus:border-amber-300/50" value={filter} onChange={e=>setFilter(e.target.value)}/>
              </label>
              {!!selected.length&&<button className="px-2 py-2 text-zinc-400 hover:text-white" onClick={()=>setSelection([])}>Clear selection</button>}
              <button className="inline-flex items-center gap-2 rounded-lg border border-white/10 bg-white/5 px-3 py-2 hover:bg-white/10" disabled={busy} onClick={browseSaves}><Upload size={14}/>Import</button>
              <button className="inline-flex items-center gap-2 rounded-lg border border-amber-300/30 bg-amber-300/10 px-3 py-2 font-semibold text-amber-200 hover:bg-amber-300/15 disabled:opacity-50" disabled={busy||scanning||!selected.length} onClick={()=>exportZip(selected)}>
                <Download size={14}/>Export ZIP{selected.length?" ("+selected.length+")":""}
              </button>
              <button
                type="button"
                className="inline-flex items-center gap-2 rounded-lg border border-rose-400/35 bg-rose-500/10 px-3 py-2 font-semibold text-rose-200 hover:bg-rose-500/20 disabled:opacity-45"
                disabled={busy || scanning || !selected.length || !activeProfile}
                title={!activeProfile ? "Select a profile first" : "Delete all selected worlds and characters"}
                onClick={() => setBulkDeleteConfirm(selected)}
              >
                <Trash2 size={14}/>Delete{selected.length?" ("+selected.length+")":""}
              </button>
            </div>
            {bulkProgress && (
              <p role="status" className="text-xs text-amber-200">{bulkProgress}</p>
            )}
            {!!selected.length&&<p className="text-xs text-zinc-400" aria-live="polite">{selected.length} selected · {formatBytes(selected.reduce((total,s)=>total+s.sizeBytes,0))}
              {selected.some(s=>!matches(s))?" · "+selected.filter(s=>!matches(s)).length+" hidden by search":""} · Includes in-game names and progress. Xbox saves export as standalone copies.</p>}
            <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
              {[worldFiles,playerFiles].map((files,index)=>{
                const rows=files.filter(matches);
                const title=index?"Characters":"Worlds";
                const count=rows.filter(s=>selection.includes(s.path)).length;
                return <section key={title} className="min-w-0 rounded-xl border border-white/[.08] bg-zinc-900/40 p-3">
                  <div className="mb-3 flex items-center justify-between gap-1 px-1">
                    <h2 className={"flex items-center gap-2 text-xs font-semibold "+(index?"text-sky-300":"text-emerald-300")}>
                      {index?<User size={15}/>:<Globe size={15}/>}{title}<span className="rounded-full bg-white/5 px-2 text-zinc-400">{rows.length}</span>
                    </h2>
                    {!!rows.length&&<button className="text-[11px] text-zinc-400 hover:text-white" onClick={()=>toggle(rows,count!==rows.length)}>{count===rows.length?"Clear":filter?"Select visible":"Select all"} {title.toLowerCase()}</button>}
                  </div>
                  <div className="max-h-[clamp(14rem,52vh,44rem)] space-y-1.5 overflow-y-auto pr-1">
                    {rows.map(saveRow)}
                    {!rows.length&&<p className="py-8 text-center text-xs text-zinc-500">{scanning?"Scanning…":filter?"No matching saves":"No "+title.toLowerCase()+" found"}</p>}
                  </div>
                </section>
              })}
            </div>
          </div>

          {/* Singleplayer / Profile Isolation, Offline .ini & Launch Config */}
          {showProfileConfig && activeProfile && (
            <section className="rounded-xl border border-white/[0.07] bg-zinc-900/50 p-5 space-y-4">
              <div className="flex items-center justify-between gap-3">
                <h2 className="text-sm font-semibold text-zinc-200 flex items-center gap-2">
                  <WifiOff className="w-4 h-4 text-amber-400" />
                  Singleplayer Profile Config — &quot;{activeProfile.name}&quot;
                </h2>
                {installation?.platform === "steam" && (
                  <button
                    type="button"
                    onClick={() => void openUrl("steam://gameproperties/1374490").catch(e => onNotify(String(e)))}
                    className="px-2.5 py-1 rounded-lg bg-white/[0.06] hover:bg-white/[0.11] text-xs text-zinc-200 inline-flex items-center gap-1"
                  >
                    <ExternalLink className="w-3 h-3" /> Steam Cloud Settings
                  </button>
                )}
              </div>

              <SaveBar saving={savingConfig} dirty={configDirty} disabled={busy} error={configError} onClick={handleSaveProfileConfig}>Save profile settings</SaveBar>
              <fieldset className="min-w-0 space-y-3" disabled={busy} onChange={()=>setConfigError("")}>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                <label className="flex items-start gap-2.5 p-3 rounded-lg border border-white/[0.07] bg-zinc-950/60 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={isolateSaves}
                    onChange={(e) => setIsolateSaves(e.target.checked)}
                    className="mt-0.5 accent-amber-500"
                  />
                  <div>
                    <div className="text-xs font-medium text-zinc-200">
                      Isolate World &amp; Player Saves Per Profile
                    </div>
                    <div className="text-[11px] text-zinc-400 mt-0.5">
                      {installation?.platform === "gamepass"
                        ? "Game Pass uses cloud-safe wgs snapshots."
                        : "Swaps worlds & characters cleanly between profiles."}
                    </div>
                  </div>
                </label>

                <label className="flex items-start gap-2.5 p-3 rounded-lg border border-white/[0.07] bg-zinc-950/60 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={offlineMode}
                    onChange={(e) => setOfflineMode(e.target.checked)}
                    className="mt-0.5 accent-amber-500"
                  />
                  <div>
                    <div className="text-xs font-medium text-zinc-200">
                      Offline / Local Engine.ini Preset
                    </div>
                    <div className="text-[11px] text-zinc-400 mt-0.5">
                      Applies <span className="font-mono">OnlineSubsystem=Null</span>{" "}
                      for local play without cloud mixing.
                    </div>
                  </div>
                </label>
              </div>

              {offlineMode && (
                <pre className="p-2.5 rounded-lg bg-zinc-950 border border-amber-500/25 text-[11px] font-mono text-zinc-400 overflow-x-auto">
                  {offlinePresetPreview}
                </pre>
              )}

              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                <div>
                  <label className="block text-[11px] font-medium text-zinc-400 mb-1">
                    Custom Launch Arguments
                  </label>
                  <input
                    type="text"
                    value={launchArgs}
                    onChange={(e) => setLaunchArgs(e.target.value)}
                    placeholder="e.g. -log -dx11"
                    className="w-full bg-zinc-950 border border-zinc-800 rounded-lg px-3 py-1.5 text-xs font-mono text-zinc-100"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-medium text-zinc-400 mb-1 flex items-center gap-1">
                    <FileCode2 className="w-3.5 h-3.5" /> Extra Engine.ini Lines
                  </label>
                  <textarea
                    rows={2}
                    value={customIni}
                    onChange={(e) => setCustomIni(e.target.value)}
                    placeholder={"[SystemSettings]\nr.VolumetricFog=0"}
                    className="w-full bg-zinc-950 border border-zinc-800 rounded-lg px-3 py-1.5 text-xs font-mono text-zinc-100"
                  />
                </div>
              </div>
              </fieldset>
            </section>
          )}
        </div>
      )}

      {tab === "builder" && <CharacterBuilder saves={playerFiles} drop={oldSave}/>}

      {tab === "cleanup" && <WorldCleanup worlds={worldFiles} initialPath={cleanupPath && worldFiles.some(s=>s.path===cleanupPath) ? cleanupPath : ""} />}

      {tab === "clean" && <CleanSave saves={playerFiles} initialPath={cleanupPath && playerFiles.some(s=>s.path===cleanupPath) ? cleanupPath : ""} />}

      {tab === "convert" && (
        <SaveConverter saves={discoveredSaves} initialPath={selectedSavePath} installation={installation}
          servers={serverWorlds} refresh={refresh} notify={onNotify}/>
      )}

      {/* TAB 3: BACKUPS & ROLLBACK (Clearly Separated World vs Player Saves!) */}
      {tab === "backups" && (
        <div className="space-y-5">
          {/* Save Snapshots with Clear World vs Player Identification */}
          <section className="rounded-xl border border-white/[0.07] bg-zinc-900/50 p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="text-sm font-semibold text-zinc-200 flex items-center gap-2">
                  <HardDrive className="w-4 h-4 text-emerald-400" />
                  World &amp; Player Save Backups
                </h2>
                <p className="text-xs text-zinc-400 mt-0.5">
                  These buttons back up whole folders. For one file, right-click a save in Worlds &amp; Settings and choose Back up.
                </p>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2 p-3 rounded-xl border border-white/[0.06] bg-zinc-950/60">
              <input
                type="text"
                value={saveLabel}
                onChange={(e) => setSaveLabel(e.target.value)}
                placeholder="Backup label..."
                className="bg-zinc-900 border border-zinc-800 rounded-lg px-3 py-1.5 text-xs text-zinc-100 flex-1 min-w-[160px]"
              />
              <button
                type="button"
                disabled={busy || !installation?.isValid || !activeProfile}
                onClick={() => handleCreateSaveBackup("world")}
                className="px-3 py-1.5 rounded-lg bg-emerald-600/25 hover:bg-emerald-600/35 text-emerald-200 border border-emerald-500/35 text-xs font-semibold inline-flex items-center gap-1.5 disabled:opacity-40"
              >
                <Globe className="w-3.5 h-3.5" /> Backup World Save
              </button>
              <button
                type="button"
                disabled={busy || !installation?.isValid || !activeProfile}
                onClick={() => handleCreateSaveBackup("player")}
                className="px-3 py-1.5 rounded-lg bg-sky-600/25 hover:bg-sky-600/35 text-sky-200 border border-sky-500/35 text-xs font-semibold inline-flex items-center gap-1.5 disabled:opacity-40"
              >
                <User className="w-3.5 h-3.5" /> Backup Player Save
              </button>
              <button
                type="button"
                disabled={busy || !installation?.isValid || !activeProfile}
                onClick={() => handleCreateSaveBackup("both")}
                className="px-3 py-1.5 rounded-lg bg-amber-500 hover:bg-amber-400 text-zinc-950 text-xs font-semibold disabled:opacity-40"
              >
                Backup Both
              </button>
            </div>

            {/* Filter by Backup Type + Mass Delete */}
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 flex-wrap">
                {(
                  [
                    ["all", "All"],
                    ["world", "World Saves"],
                    ["player", "Player Saves"],
                    ["both", "World + Player"],
                  ] as [BackupFilter, string][]
                ).map(([id, label]) => (
                  <button
                    key={id}
                    type="button"
                    onClick={() => setBackupFilter(id)}
                    className={`px-2.5 py-1 rounded-md text-[11px] font-medium transition-colors ${
                      backupFilter === id
                        ? "bg-white/[0.1] text-zinc-100"
                        : "text-zinc-400 hover:text-zinc-200 bg-white/[0.03]"
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>
              {filteredBackups.length > 0 && (
                <div className="flex items-center gap-2 text-xs">
                  <button
                    type="button"
                    className="text-[11px] text-zinc-400 hover:text-zinc-100"
                    onClick={() => {
                      const visibleIds = filteredBackups.map((b) => b.id);
                      const allChecked = visibleIds.every((id) => selectedBackups.includes(id));
                      setSelectedBackups(allChecked ? [] : visibleIds);
                    }}
                  >
                    {filteredBackups.every((b) => selectedBackups.includes(b.id)) ? "Clear selection" : "Select all"}
                  </button>
                  {selectedBackups.some((id) => filteredBackups.some((b) => b.id === id)) && (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void runBulkDeleteBackups()}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-rose-400/35 bg-rose-500/10 hover:bg-rose-500/20 px-2.5 py-1 text-[11px] font-semibold text-rose-200 disabled:opacity-45"
                    >
                      <Trash2 className="w-3 h-3" />
                      Delete selected ({filteredBackups.filter((b) => selectedBackups.includes(b.id)).length})
                    </button>
                  )}
                </div>
              )}
            </div>

            {filteredBackups.length === 0 ? (
              <div className="text-xs text-zinc-500 py-4 text-center">
                No save backups match this filter yet.
              </div>
            ) : (
              <div className="space-y-2">
                {filteredBackups.map((b) => {
                  const kind = category(b);
                  const removed=b.backupKind.startsWith("wgs_removed_");
                  const cloud = !removed&&b.backupKind.startsWith("wgs_");
                  const single = removed||b.backupKind.startsWith("file_");
                  const canRestore = !busy && (single || (installation?.platform === b.platform && b.worldCount + b.playerCount > 0));
                  const badgeCls =
                    kind === "world"
                      ? "bg-emerald-500/15 text-emerald-300 border-emerald-500/30"
                      : kind === "player"
                      ? "bg-sky-500/15 text-sky-300 border-sky-500/30"
                      : "bg-amber-500/15 text-amber-300 border-amber-500/30";
                  const kindLabel =
                    kind === "world"
                      ? "WORLD SAVE"
                      : kind === "player"
                      ? "PLAYER SAVE"
                      : "WORLD + PLAYER";
                  return (
                    <div
                      key={b.id}
                      {...itemMenu(b.label, [
                        !cloud && { label: single ? "Restore save…" : "Restore snapshot…", icon: RotateCcw, disabled: !canRestore, run: () => handleRestoreSave(b) },
                        ...fileActions(b.archivePath),
                        { label: "Delete backup…", icon: Trash2, danger:true, disabled:busy, run: () => handleDeleteSave(b.id) },
                      ])}
                      className={`flex items-center justify-between gap-3 px-3.5 py-2.5 rounded-lg border ${selectedBackups.includes(b.id) ? "border-amber-300/35 bg-amber-300/[.05]" : "border-white/[0.07] bg-zinc-950/60"}`}
                    >
                      <div className="flex items-center gap-2.5 min-w-0">
                        <input
                          type="checkbox"
                          aria-label={"Select backup " + b.label}
                          checked={selectedBackups.includes(b.id)}
                          onChange={(e) =>
                            setSelectedBackups((old) =>
                              e.target.checked
                                ? [...new Set([...old, b.id])]
                                : old.filter((id) => id !== b.id)
                            )
                          }
                          className="h-4 w-4 shrink-0 cursor-pointer accent-amber-300"
                        />
                      <div className="min-w-0">
                        <div className="flex items-center gap-2 flex-wrap">
                          <span
                            className={`inline-flex items-center gap-1 px-2 py-0.5 rounded text-[10px] font-bold border ${badgeCls}`}
                          >
                            {kind==="world"||kind==="player"?<SaveType kind={kind}/>:<HardDrive size={12}/>}
                            {removed ? "LOCAL XBOX COPY" : cloud ? "WGS · EXPORT ONLY" : single ? (kind === "world" ? "ONE WORLD" : "ONE CHARACTER") : kindLabel}
                          </span>
                          <span className="text-sm font-medium text-zinc-200">
                            {b.label}
                          </span>
                          {(b.worldCount > 0 || b.playerCount > 0) && (
                            <span className="text-[11px] text-zinc-500">
                              {b.worldCount > 0 ? `${b.worldCount} world` : ""}
                              {b.worldCount > 0 && b.playerCount > 0 ? " • " : ""}
                              {b.playerCount > 0 ? `${b.playerCount} player` : ""}
                            </span>
                          )}
                        </div>
                        <div className="text-[11px] text-zinc-500 font-mono mt-0.5">
                          {new Date(b.createdAt).toLocaleString()} •{" "}
                          {formatBytes(b.sizeBytes)} • {single ? "ORIGINAL LOCATION" : b.platform.toUpperCase()}
                        </div>
                      </div>
                      </div>
                      <div className="flex items-center gap-1.5 shrink-0">
                        {cloud ? <button type="button" className="inline-flex items-center gap-1 rounded-lg bg-zinc-800 px-2.5 py-1 text-xs"
                          onClick={() => revealItemInDir(b.archivePath).catch(e => onNotify(String(e)))}><FolderOpen size={13}/> Show ZIP</button> : <button
                          type="button"
                          disabled={!canRestore}
                          title={!canRestore ? "Choose a non-empty snapshot for the active storefront." : undefined}
                          onClick={() => handleRestoreSave(b)}
                          className="px-2.5 py-1 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-200 text-xs inline-flex items-center gap-1"
                        >
                          <RotateCcw className="w-3 h-3" /> Restore
                        </button>}
                        <button
                          type="button"
                          aria-label={"Delete backup " + b.label}
                          disabled={busy}
                          onClick={() => handleDeleteSave(b.id)}
                          className="p-1.5 rounded-lg text-zinc-500 hover:text-rose-400"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </section>

          {/* Vanilla Game Files Backup (Exe & Paks) */}
          <section className="rounded-xl border border-white/[0.07] bg-zinc-900/50 p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="text-sm font-semibold text-zinc-200 flex items-center gap-2">
                  <Shield className="w-4 h-4 text-amber-400" />
                  Vanilla Game Snapshot (Exe &amp; Paks Version Rollback)
                </h2>
                <p className="text-xs text-zinc-400 mt-0.5">
                  Keep a working game version on hand if an update breaks UE4SS or
                  co-op parity.
                </p>
              </div>
              {installation?.platform === "steam" && estimate && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={handleToggleSteamLock}
                  className={`px-3 py-1.5 rounded-lg text-xs font-semibold border inline-flex items-center gap-1.5 ${
                    estimate.steamUpdateLocked
                      ? "border-amber-500/40 bg-amber-500/15 text-amber-300"
                      : "border-zinc-700 bg-zinc-800 text-zinc-200"
                  }`}
                >
                  {estimate.steamUpdateLocked ? (
                    <>
                      <Lock className="w-3.5 h-3.5" /> Steam Update Lock ON
                    </>
                  ) : (
                    <>
                      <Unlock className="w-3.5 h-3.5" /> Lock Steam AppManifest
                    </>
                  )}
                </button>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-3 p-3 rounded-lg border border-white/[0.06] bg-zinc-950/60">
              <input
                type="text"
                value={vanillaLabel}
                onChange={(e) => setVanillaLabel(e.target.value)}
                placeholder="Snapshot name"
                className="bg-zinc-900 border border-zinc-800 rounded-lg px-3 py-1.5 text-xs text-zinc-100 flex-1 min-w-[180px]"
              />
              <label className="flex items-center gap-2 text-xs text-zinc-300 cursor-pointer">
                <input
                  type="checkbox"
                  checked={includePaks}
                  onChange={(e) => setIncludePaks(e.target.checked)}
                  className="accent-amber-500"
                />
                Include Vanilla Paks (
                {estimate ? formatBytes(estimate.paksBytes) : "large"})
              </label>
              <button
                type="button"
                disabled={busy || !installation?.isValid}
                onClick={handleCreateVanillaBackup}
                className="px-4 py-1.5 rounded-lg bg-amber-500 hover:bg-amber-400 text-zinc-950 text-xs font-semibold disabled:opacity-40"
              >
                Create Snapshot (
                {estimate
                  ? formatBytes(
                      estimate.exeBytes + (includePaks ? estimate.paksBytes : 0)
                    )
                  : "..."}
                )
              </button>
            </div>

            {vanillaBackups.length === 0 ? (
              <div className="text-xs text-zinc-500 py-3 text-center">
                No vanilla game snapshots stored yet.
              </div>
            ) : (
              <div className="space-y-2">
                {vanillaBackups.map((b) => (
                  <div
                    key={b.id}
                    {...itemMenu(b.label, [
                      { label:"Restore game files…", icon:RotateCcw, disabled:busy || installation?.platform !== b.platform, run:()=>handleRestoreVanilla(b.id) },
                      ...fileActions(b.backupDir),
                      { label:"Delete snapshot…", icon:Trash2, danger:true, disabled:busy, run:()=>handleDeleteVanilla(b.id) },
                    ])}
                    className="flex items-center justify-between gap-3 px-3.5 py-2.5 rounded-lg border border-white/[0.07] bg-zinc-950/60"
                  >
                    <div className="min-w-0">
                      <div className="text-sm font-medium text-zinc-200 flex items-center gap-2">
                        {b.label}
                        {b.includePaks && (
                          <span className="text-[10px] px-1.5 py-0.5 rounded bg-amber-500/15 text-amber-300">
                            EXE + PAKS
                          </span>
                        )}
                        {b.buildId && (
                          <span className="text-[11px] font-mono text-zinc-400">
                            Build {b.buildId}
                          </span>
                        )}
                      </div>
                      <div className="text-[11px] text-zinc-500 font-mono">
                        {new Date(b.createdAt).toLocaleString()} • {b.fileCount}{" "}
                        files • {formatBytes(b.sizeBytes)}
                      </div>
                    </div>
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        disabled={busy || installation?.platform !== b.platform}
                        onClick={() => handleRestoreVanilla(b.id)}
                        className="px-2.5 py-1 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-200 text-xs inline-flex items-center gap-1"
                      >
                        <RotateCcw className="w-3 h-3" /> Restore
                      </button>
                      <button
                        type="button"
                        disabled={busy}
                        aria-label={"Delete snapshot " + b.label}
                        onClick={() => handleDeleteVanilla(b.id)}
                        className="p-1.5 rounded-lg text-zinc-500 hover:text-rose-400"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>
        </div>
      )}

      {bulkDeleteConfirm && bulkDeleteConfirm.length > 0 && (() => {
        const wCount = bulkDeleteConfirm.filter((s) => s.saveType === "world").length;
        const pCount = bulkDeleteConfirm.filter((s) => s.saveType === "player").length;
        const wgsCount = bulkDeleteConfirm.filter((s) => s.format === "wgs").length;
        const nonWgsCount = bulkDeleteConfirm.length - wgsCount;
        const summaryParts: string[] = [];
        if (wCount) summaryParts.push(`${wCount} world${wCount === 1 ? "" : "s"}`);
        if (pCount) summaryParts.push(`${pCount} character${pCount === 1 ? "" : "s"}`);
        return (
          <TopModalDialog
            ariaLabel="Delete selected saves"
            onClose={() => setBulkDeleteConfirm(null)}
            widthClass="w-[min(32rem,94vw)]"
          >
            <div className="w-full rounded-2xl border border-rose-500/35 bg-[#121319] text-zinc-100 shadow-2xl overflow-hidden">
              <div className="px-5 py-4 border-b border-white/10 flex items-center gap-2.5 bg-rose-500/[0.07]">
                <Trash2 className="w-4 h-4 text-rose-400 shrink-0" />
                <h2 className="text-sm font-semibold text-zinc-100">
                  Delete {bulkDeleteConfirm.length} selected save{bulkDeleteConfirm.length === 1 ? "" : "s"} ({summaryParts.join(" · ")})?
                </h2>
              </div>
              <div className="p-5 space-y-3 text-xs text-zinc-300">
                <p>
                  <strong>Back up &amp; delete</strong> verifies a ZIP backup of each selected save before removing it so you can restore anytime in <strong>Backups</strong>.
                </p>
                {wgsCount > 0 && (
                  <p className="rounded-lg border border-amber-400/25 bg-amber-400/[0.07] px-3 py-2 text-amber-200">
                    {wgsCount} selected item{wgsCount === 1 ? " is an" : "s are"} Xbox Game Pass local slot{wgsCount === 1 ? "" : "s"} (WGS). Sync always verifies a safety backup before removing local Xbox copies and leaves cloud data untouched.
                  </p>
                )}
                <div className="max-h-48 overflow-y-auto rounded-lg border border-white/10 bg-black/35 divide-y divide-white/[0.06]">
                  {bulkDeleteConfirm.map((s) => (
                    <div key={s.path} className="px-3 py-2 flex items-center justify-between gap-2">
                      <div className="min-w-0">
                        <div className="font-medium text-zinc-100 truncate">{s.name}</div>
                        <div className="text-[10.5px] text-zinc-500 truncate">{s.sourceLabel} · {s.format.toUpperCase()}</div>
                      </div>
                      <span className="text-[10.5px] text-zinc-400 shrink-0">{formatBytes(s.sizeBytes)}</span>
                    </div>
                  ))}
                </div>
              </div>
              <div className="px-5 py-3.5 border-t border-white/10 bg-black/25 flex flex-wrap items-center justify-end gap-2 text-xs">
                <button
                  type="button"
                  onClick={() => setBulkDeleteConfirm(null)}
                  className="px-3 py-1.5 rounded-lg border border-white/10 text-zinc-300 hover:bg-white/10"
                >
                  Cancel
                </button>
                {nonWgsCount > 0 && (
                  <button
                    type="button"
                    onClick={() => void runBulkDeleteSaves(bulkDeleteConfirm, true)}
                    className="px-3 py-1.5 rounded-lg border border-rose-400/40 bg-rose-500/15 hover:bg-rose-500/25 text-rose-200 font-semibold"
                  >
                    {wgsCount > 0 ? "Delete without backup (local files)" : `Delete without backup (${bulkDeleteConfirm.length})`}
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => void runBulkDeleteSaves(bulkDeleteConfirm, false)}
                  className="px-3.5 py-1.5 rounded-lg bg-amber-500 hover:bg-amber-400 text-zinc-950 font-semibold"
                >
                  Back up &amp; delete ({bulkDeleteConfirm.length})
                </button>
              </div>
            </div>
          </TopModalDialog>
        );
      })()}
    </div>
  );
}
