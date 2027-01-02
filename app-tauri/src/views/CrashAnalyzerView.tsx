import { useEffect, useMemo, useRef, useState } from "react";
import { fileActions, useItemMenu } from "../components/ItemMenu";
import { TopModalDialog } from "../components/TopModalDialog";
import {
  ContactAuthorModal,
  type ContactAuthorTarget,
  type ContactMode,
} from "../components/ContactAuthorModal";
import { useCrossStoreLinks } from "../lib/crossStoreLinks";
import { HelpAiDiagnosis } from "../components/HelpAiDiagnosis";
import { join } from "@tauri-apps/api/path";
import { open, save } from "@tauri-apps/plugin-dialog";
import { safeStorageGet, safeStorageSet } from "../lib/storage";
import { useTauriEvent } from "../lib/useTauriEvent";
import {
  FileArchive,
  Fingerprint,
  LifeBuoy,
  RefreshCw,
  FolderOpen,
  Copy,
  Check,
  AlertOctagon,
  AlertTriangle,
  Info,
  PowerOff,
  Wrench,
  MapPin,
  Archive,
  Layers,
  ShieldCheck,
  Cpu,
  ListTree,
  Clock,
  Trash2,
  Plus,
  Link2,
  X,
  Puzzle,
  MessageSquare,
  Bug,
  ExternalLink,
  FileSearch,
  FileCode2,
  Sparkles,
} from "lucide-react";
import { invoke } from "@tauri-apps/api/core";
import { openLink, SYNC_NEXUS_BUGS, SYNC_NEXUS_FORUMS } from "../lib/providerLinks";
import { api, formatBytes } from "../lib/tauri";
import { LANE_LABELS } from "../types";
import type {
  CrashItemSummary,
  CrashReport,
  ModLogSourceRecord,
  ModRecord,
  ProfileRecord,
} from "../types";

import {LiveLog,type Stream,type Drafts} from "../components/LiveLog";
import {hostedWorld} from "../types";
import {TraceLibrary} from "../components/SaveTrace";
import { changesSince } from "../lib/selectionChanges";
import { analyzeCrashAttribution } from "../lib/crashAttribution";
import {IncidentEvidence} from "../components/IncidentEvidence";
import {ReportLogs} from "../components/ReportLogs";
interface CrashAnalyzerViewProps {
  dropped?:{path:string};
  consumed:()=>void;
  openIntegration:()=>void;
  direct?:boolean;
  installation?:string;
  currentRows?:import("../types").ProfileModEntry[];
  profiles: ProfileRecord[];
  activeProfile: ProfileRecord | null;
  allMods: ModRecord[];
  onDisableSuspectMod: (modId: string) => Promise<void>;
  onCrashCountChange: (count: number) => void;
  onOpenAi?: () => void;
  onNotify: (msg: string) => void;
}

type KindFilter = "crashes" | "other" | "saved" | Stream;
const isFeed=(id:KindFilter):id is Stream=>id==="ue4ss"||id==="runeschema"||id==="eos"||id==="game"||id.startsWith("mod:");
const isHistory=(i:CrashItemSummary)=>isIncident(i)||i.isArchived||(i.sourceKind==="mod_log"&&/\.dmp$/i.test(i.path));

const isIncident = (item: CrashItemSummary) =>
  ["ue_crash_folder", "ue4ss_dump", "server_crash_folder", "server_ue4ss_dump", "archived_crash", "crash_bundle"].includes(item.sourceKind);

const exportable=(item:CrashItemSummary)=>isIncident(item)||item.sourceKind==="archived_log";
function reportName(path: string, item?: CrashItemSummary) {
  if (item?.sourceKind === "crash_bundle") {
    return item.title.replace(/\.syncreport$/i, ".zip").replace(/(?<!\.zip)$/i, ".zip");
  }
  const stem = path.split(/[\\/]/).pop()?.replace(/\.(dmp|zip|syncreport)$/i, "").replace(/[^a-z0-9_-]/gi, "_").slice(0, 76);
  return "Dragonwilds-" + (stem || "Crash") + ".zip";
}

export function CrashAnalyzerView({
  dropped,consumed,currentRows,profiles,direct=false,installation,openIntegration,
  activeProfile,
  allMods,
  onDisableSuspectMod,
  onCrashCountChange,
  onOpenAi,
  onNotify,
}: CrashAnalyzerViewProps) {
  const itemMenu = useItemMenu();
  const [paste,setPaste]=useState<string|null>(null);
  const [envInfo, setEnvInfo] = useState<{
    osName: string;
    osVersion: string;
    runtimeLayer: string;
    storefront: string;
    gameVersion: string;
    ue4ssVersion: string;
    syncVersion: string;
    region: string;
  } | null>(null);
  const [copiedEnv, setCopiedEnv] = useState(false);
  const [copiedFatal, setCopiedFatal] = useState(false);
  const [copiedAssetPath, setCopiedAssetPath] = useState<string | null>(null);
  async function loadEnvInfo() {
    try {
      const info = await invoke<typeof envInfo>("get_help_environment");
      setEnvInfo(info);
    } catch {
      /* optional */
    }
  }
  useEffect(() => {
    void loadEnvInfo();
  }, [installation]);
  async function analyzeText(){
    if(!paste?.trim())return;
    const seq=++inspection.current;
    setLoading(true);
    try{
      const result=await invoke<CrashReport>("analyze_pasted_crash",{text:paste,profileId:activeProfile?.id??null});
      if(seq!==inspection.current)return;
      setKindFilter("crashes");setShowGuides(false);setSelectedId("pasted-report");setReport(result);setPaste(null);
    }catch(e){onNotify(String(e))}finally{if(inspection.current===seq)setLoading(false)}
  }
  const [items, setItems] = useState<CrashItemSummary[]>([]);
  const [manualLogs, setModLogSources] = useState<ModLogSourceRecord[]>([]);
  const [foundLogs,setFoundLogs]=useState<ModLogSourceRecord[]>([]);
  const [discover,setDiscover]=useState(()=>safeStorageGet("sync.detectLogs")!=="off");
  const [hiddenLogs,hideLogs]=useState(()=>new Set((safeStorageGet("sync.hiddenLogs")||"").split(",").filter(Boolean)));
  function hideAuto(ids:Set<string>){
    hideLogs(ids);safeStorageSet("sync.hiddenLogs",[...ids].join(","));
  }
  const [profileFilter, setProfileFilter] = useState<string>("all");
  const [kindFilter, setKindFilter] = useState<KindFilter>("crashes");
  const drafts=useRef<Drafts>(new Map());
  const [world,chooseWorld]=useState(()=>!installation?hostedWorld(profiles.find(p=>hostedWorld(p))??null)??"":"");
  const [reload,reconnect]=useState(0);
  const worlds=profiles.filter(p=>hostedWorld(p));
  const target=worlds.find(p=>hostedWorld(p)===world);
  const runtime=hostedWorld(target??null);
  useEffect(()=>{
    let stopped=false,timer=0,checking=false;
    if(!discover){setFoundLogs([]);return}
    async function find(){
      if(checking||stopped)return;
      clearTimeout(timer);
      checking=true;
      if(!document.hidden){
        try{
          const result=await invoke<ModLogSourceRecord[]>("detect_mod_logs",{server:runtime});
          if(!stopped)setFoundLogs(result);
        }catch{if(!stopped)setFoundLogs([])}
      }
      checking=false;
      if(!stopped)timer=window.setTimeout(find,15000);
    }
    document.addEventListener("visibilitychange",find);
    void find();
    return ()=>{stopped=true;clearTimeout(timer);document.removeEventListener("visibilitychange",find)};
  },[runtime,installation,reload,discover]);
  const clean=(p:string)=>p.replace(/\\/g,"/").replace(/\/+$/,"").toLowerCase();
  const covered=(file:string)=>manualLogs.some(m=>clean(file)===clean(m.path)||clean(file).startsWith(clean(m.path)+"/"));
  const detected=foundLogs.filter(s=>!covered(s.path)&&!hiddenLogs.has(s.id));
  const modLogSources=[...manualLogs,...detected];
  const linked=modLogSources.find(s=>"mod:"+s.id===kindFilter);
  const live=isFeed(kindFilter);
  useEffect(()=>{
    if(kindFilter.startsWith("mod:auto-")&&!linked) changeTab("crashes");
    document.querySelector('nav[aria-label="Help Center tabs"] [aria-pressed=true]')?.scrollIntoView({block:"nearest",inline:"nearest"});
  },[kindFilter,linked?.id]);
  function changeTab(id:KindFilter){
    setKindFilter(id);setChecked([]);setShowGuides(false);
    setImportError("");setSelectedId(null);setReport(null);
    ++inspection.current;setLoading(false);
  }
  async function showSnapshot(path:string){
    changeTab("crashes");
    setProfileFilter("all");setSelectedId(path);
    onNotify("Snapshot saved in Crashes & Dumps.");
    await scanCrashes();
    await inspectPath(path,path);
  }
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [checked, setChecked] = useState<string[]>([]);
  const [pendingDelete, setPendingDelete] = useState<string[]>([]);
  const [deleting, setDeleting] = useState(false);
  const [deleteErrors, setDeleteErrors] = useState<string[]>([]);
  const [showGuides, setShowGuides] = useState(false);
  const inspection = useRef(0);
  const [report, setReport] = useState<CrashReport | null>(null);
  const crossStoreLinks = useCrossStoreLinks();
  const [contactTarget, setContactTarget] = useState<ContactAuthorTarget | null>(null);
  const attribution = useMemo(
    () => (report ? analyzeCrashAttribution(report) : null),
    [report]
  );

  function resolveLinkedMod(name: string, modId?: string | null) {
    const clean = name.trim().toLowerCase();
    const localMod =
      (modId ? allMods.find((m) => m.id === modId) : undefined) ||
      allMods.find(
        (m) =>
          m.name.trim().toLowerCase() === clean ||
          m.folderName.trim().toLowerCase() === clean ||
          (clean.length >= 4 &&
            (m.name.toLowerCase().includes(clean) ||
              m.folderName.toLowerCase().includes(clean)))
      );
    const nxId = localMod?.nexusModId && localMod.nexusModId > 0 ? localMod.nexusModId : null;
    const savedLink = crossStoreLinks.find(
      (link) =>
        (nxId && link.nexusModId === nxId) ||
        (link.label && link.label.trim().toLowerCase() === clean) ||
        (localMod && link.label && link.label.trim().toLowerCase() === localMod.name.trim().toLowerCase())
    );
    return { localMod, savedLink };
  }

  function openCrashContact(opts: {
    modName: string;
    modId?: string | null;
    author?: string | null;
    talkPageUrl?: string | null;
    bugsPageUrl?: string | null;
    reason?: string | null;
    certainty?: number | null;
    assetOrPak?: string | null;
    mode: ContactMode;
  }) {
    if (!report) return;
    const { localMod, savedLink } = resolveLinkedMod(opts.modName, opts.modId);
    const localUrl = localMod?.nexusUrl || "";
    const urlForNexusId = opts.bugsPageUrl || opts.talkPageUrl || localUrl;
    const urlNxMatch = urlForNexusId.match(/nexusmods\.com\/(?:games\/)?runescapedragonwilds\/mods\/(\d+)/i);
    const nexusModId =
      (localMod?.nexusModId && localMod.nexusModId > 0 ? localMod.nexusModId : null) ??
      savedLink?.nexusModId ??
      (urlNxMatch ? Number(urlNxMatch[1]) : null);
    const curseforgeUrl =
      savedLink?.curseforgeUrl ||
      (localUrl && /curseforge\.com/i.test(localUrl) ? localUrl : null);
    const githubUrl =
      (savedLink?.githubRepo ? `https://github.com/${savedLink.githubRepo}` : null) ||
      (localUrl && /github\.com/i.test(localUrl) ? localUrl : null);
    const authorName = (opts.author || localMod?.author || "Mod Author").trim();

    setContactTarget({
      author: authorName,
      mod: {
        name: localMod?.name || opts.modName,
        version: localMod?.version ?? null,
        nexusModId,
        nexusUrl:
          savedLink?.nexusUrl ||
          (nexusModId
            ? `https://www.nexusmods.com/runescapedragonwilds/mods/${nexusModId}`
            : null),
        curseforgeModId: savedLink?.curseforgeModId ?? null,
        curseforgeUrl,
        githubRepo: savedLink?.githubRepo ?? null,
        githubUrl,
        pageUrl:
          localUrl ||
          (nexusModId
            ? `https://www.nexusmods.com/runescapedragonwilds/mods/${nexusModId}`
            : curseforgeUrl || githubUrl || opts.talkPageUrl || null),
      },
      crashContext: {
        headline: report.headline,
        reason: opts.reason || report.whatWentWrong || null,
        certainty: opts.certainty ?? null,
        assetOrPak: opts.assetOrPak || report.faultingModule || null,
        platform: activeProfile?.storePlatform ?? null,
        gameVersion: report.engineVersion ?? null,
        crashDate: null,
      },
      initialMode: opts.mode,
    });
  }
  const differences=useMemo(()=>report&&currentRows&&report.profileId&&report.profileId===activeProfile?.id&&
    !report.sharedZip&&report.sourcePath&&report.modlistAtCrash.length&&currentRows.every(e=>e.profileId===report.profileId)
    ?changesSince(currentRows,report.modlistAtCrash):null,[currentRows,report,activeProfile?.id]);
  useEffect(()=>{
    if(dropped){consumed();void openFile(dropped.path)}
  },[dropped]);
  const [importError, setImportError] = useState("");
  const openFileRef = useRef<(path: string) => Promise<void>>(openFile);
  openFileRef.current = openFile;
  useEffect(() => {
    const handleDrop = (event: Event) => { void openFileRef.current((event as CustomEvent<string>).detail); };
    window.addEventListener("sync-inspect-drop", handleDrop);
    return () => window.removeEventListener("sync-inspect-drop", handleDrop);
  }, []);
  const [reportTab, setReportTab] = useState<"overview" | "ai" | "runtime" | "logs" | "technical">("overview");
  const [aiAutoRunSignal, setAiAutoRunSignal] = useState(0);
  useEffect(() => {
    setReportTab("overview");
  }, [report?.sourcePath, report?.sharedZip, report?.headline]);
  const [loading, setLoading] = useState(false);
  const [archiving, setArchiving] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [copied, setCopied] = useState(false);
  const copiedTimer = useRef<number | undefined>(undefined);
  const scanSeq = useRef(0);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      ++scanSeq.current;
      ++inspection.current;
      window.clearTimeout(copiedTimer.current);
    };
  }, []);

  // Link Custom Mod Log modal state
  const [showLinkModal, setShowLinkModal] = useState(false);
  const [linkModId, setLinkModId] = useState<string>("");
  const [linkModName, setLinkModName] = useState<string>("");
  const [linkLabel, setLinkLabel] = useState<string>("");
  const [linkPath, setLinkPath] = useState<string>("");
  const [linkNotes, setLinkNotes] = useState<string>("");

  useEffect(() => {
    if (!showLinkModal) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        setShowLinkModal(false);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [showLinkModal]);

  async function scanCrashes() {
    const seq = ++scanSeq.current;
    const startedAt = inspection.current;
    setLoading(true);
    try {
      const [list, sources] = await Promise.all([
        api.discoverCrashes(),
        api.listModLogSources().catch(() => []),
      ]);
      if (!mounted.current || seq !== scanSeq.current) return;
      const reportFiles=list.filter(i=>isHistory(i)||(["game_log","server_log"].includes(i.sourceKind)&&!/[\\/](?:eos|RSDragonwilds(?:Server)?)\.log$/i.test(i.path))
        ||(i.sourceKind==="runeschema_log"&&!/[\\/](RuneSchema|runtime)\.log$/i.test(i.path)));
      setItems(reportFiles);
      setChecked(paths => paths.filter(path => list.some(item => item.path === path)));
      setModLogSources(sources);
      onCrashCountChange(list.filter(isIncident).length);
      // Selection follows the filtered list. Never analyze a live log on rescan.
    } catch (error) {
      if (mounted.current && seq === scanSeq.current) onNotify(String(error));
    } finally {
      if (mounted.current && seq === scanSeq.current && startedAt === inspection.current) setLoading(false);
    }
  }

  useEffect(() => {
    void scanCrashes();
  }, []);

  useTauriEvent("crash-bundle-ready", () => {
    void scanCrashes();
  });

  const filteredItems = useMemo(() => {
    return items.filter((i) => {
      if (profileFilter !== "all" && i.profileId !== profileFilter) {
        return false;
      }
      if(kindFilter==="crashes")return isHistory(i);
      if(kindFilter==="saved")return i.isArchived;
      return kindFilter==="other"&&!isHistory(i)&&!foundLogs.some(s=>clean(s.path)===clean(i.path));
    });
  }, [items, profileFilter, kindFilter,foundLogs]);

  useEffect(() => {
    if (dropped || live || showGuides || (selectedId !== null && !items.some(item => item.id === selectedId)) ||
        filteredItems.some(item => item.id === selectedId)) return;
    if (filteredItems.length) {
      void inspectPath(filteredItems[0].path, filteredItems[0].id);
    } else {
      inspection.current++;
      setSelectedId(null);
      setReport(null);
      setLoading(false);
    }
  }, [filteredItems, selectedId, showGuides, items,live,dropped]);

  async function openFile(path: string) {
    setKindFilter("crashes");setSelectedId("inspecting");setReport(null);setShowGuides(false);
    setPaste(null);
    setChecked([]);
    setImportError("");
    if (!/\.(syncreport|zip)$/i.test(path)) return inspectPath(path);
    const sequence = ++inspection.current;
    setLoading(true);
    try {
      const shared = await invoke<CrashReport>("inspect_shared_crash", {path});
      if (inspection.current !== sequence) return;
      setSelectedId("shared-zip");
      setShowGuides(false);
      setReportTab("overview");
      setReport(shared);
    } catch (error) {
      if (inspection.current === sequence) setImportError(String(error));
    } finally {
      if (inspection.current === sequence) setLoading(false);
    }
  }

  async function inspectPath(path: string, id?: string) {
    setImportError("");
    const sequence = ++inspection.current;
    setShowGuides(false);
    setReport(null);
    setSelectedId(id ?? path);
    setLoading(true);
    try {
      const rep = await api.analyzeCrash(path);
      if (sequence === inspection.current) setReport(rep);
    } catch (e) {
      if (sequence === inspection.current) onNotify(String(e));
    } finally {
      if (sequence === inspection.current) setLoading(false);
    }
  }

  const selectedItem = items.find(i => i.path === report?.sourcePath);
  const canExport = report && !report.sharedZip && (report.bundleName ||
    (selectedItem ? exportable(selectedItem) : /\.dmp$/i.test(report.sourcePath)));

  async function exportBundle(path: string, item?: CrashItemSummary) {
    if (exporting) return;
    setExporting(true);
    try {
      const destination = await save({
        title: "Export Sync crash report (includes crash dump, context & logs)",
        defaultPath: reportName(path, item),
        filters: [
          { name: "Crash report ZIP", extensions: ["zip"] },
        ],
      });
      if (!destination) return;
      await invoke("export_crash_bundle", { path, destination });
      onNotify(`Saved report to ${destination}`);
    } catch (error) {
      onNotify(String(error));
    } finally {
      setExporting(false);
    }
  }

  async function exportChecked() {
    if (exporting || !incidents.length) return;
    if (incidents.length === 1) return exportBundle(incidents[0].path, incidents[0]);
    setExporting(true);
    try {
      const folder = await open({ directory: true, multiple: false, title: "Save one crash report .zip per selection" });
      if (!folder) return;
      const failed: string[] = [];
      const stamp = new Date().toISOString().slice(0,19).replace(/[-:]/g,"");
      for (const [index,item] of incidents.entries()) {
        try {
          const destination = await join(folder, stamp + "-" + (index + 1) + "-" + reportName(item.path,item));
          await invoke("export_crash_bundle",{path:item.path, destination});
        } catch (err) { failed.push(item.title + " — " + String(err)); }
      }
      setImportError(failed.join(" · "));
      onNotify(`Saved ${incidents.length - failed.length} of ${incidents.length} reports to ${folder}`);
    } catch (err) { onNotify(String(err)); }
    finally { setExporting(false); }
  }

  async function handleArchiveCurrent() {
    if (!report) return;
    setArchiving(true);
    try {
      const targetProfileId = report.profileId ?? activeProfile?.id ?? null;
      const savedPath = await api.archiveCrashToProfile(
        report.sourcePath,
        targetProfileId
      );
      await showSnapshot(savedPath);
    } catch (e) {
      onNotify(String(e));
    } finally {
      setArchiving(false);
    }
  }

  const visiblePaths = [...new Set(filteredItems.map(item => item.path))];
  const selectedPaths = visiblePaths.filter(path => checked.includes(path));

  const incidents = filteredItems.filter(item => exportable(item) && selectedPaths.includes(item.path));

  async function deleteSelection() {
    if (deleting) return;
    setDeleting(true);
    const failed: string[] = [];
    const removed = new Set<string>();
    try {
      for (const path of pendingDelete) {
        try {
          await api.deleteCrashLog(path);
          removed.add(path);
        } catch (error) {
          failed.push(`${path} — ${String(error)}`);
        }
      }
      if (report && removed.has(report.sourcePath)) {
        inspection.current++;
        setReport(null);
        setSelectedId(null);
      }
      setItems(previous => previous.filter(item => !removed.has(item.path)));
      setChecked(paths => paths.filter(path => !removed.has(path)));
      setDeleteErrors(failed);
      onNotify(`Deleted ${removed.size} of ${pendingDelete.length} selected items.`);
      await scanCrashes();
    } finally {
      setDeleting(false);
      setPendingDelete([]);
    }
  }

  async function handleBrowseCrashFile() {
    try {
      const selected = await open({
        multiple: false,
        filters: [
          {
            name: "Crash Dumps & Logs",
            extensions: ["zip", "syncreport", "dmp", "log", "jsonl", "xml", "runtime-xml", "txt", "json"],
          },
        ],
      });
      if (typeof selected === "string") {
        await openFile(selected);
      }
    } catch (err) {
      onNotify(String(err));
    }
  }

  async function handlePickLinkTarget(directory: boolean) {
    try {
      const selected = await open({
        directory,
        multiple: false,
        filters: directory
          ? undefined
          : [{ name: "Mod Logs", extensions: ["log", "txt", "jsonl"] }],
      });
      if (typeof selected === "string") {
        setLinkPath(selected);
        if (!linkLabel.trim()) {
          const parts = selected.replace(/\\/g, "/").split("/");
          setLinkLabel(parts[parts.length - 1] || "Mod Log");
        }
      }
    } catch (err) {
      onNotify(String(err));
    }
  }

  async function handleSaveModLogSource(e: React.FormEvent) {
    e.preventDefault();
    if (!linkPath.trim()) return;
    const normalize=(s:string)=>s.trim().replace(/\\/g,"/").replace(/\/+$/,"").toLowerCase();
    const existing=modLogSources.find(s=>normalize(s.path)===normalize(linkPath));
    if(existing){
      setShowLinkModal(false);changeTab(`mod:${existing.id}`);return;
    }
    const chosenMod = allMods.find((m) => m.id === linkModId);
    const modName = chosenMod?.name ?? (linkModName.trim() || "Custom Mod");
    const label = linkLabel.trim() || chosenMod?.name || linkModName.trim() || linkPath.trim().split(/[\\/]/).at(-1) || "Mod log";
    try {
      const source=await api.addModLogSource(
        chosenMod ? chosenMod.id : null,
        modName,
        label,
        linkPath.trim(),
        linkNotes.trim()
      );
      setShowLinkModal(false);
      setLinkModId("");
      setLinkModName("");
      setLinkLabel("");
      setLinkPath("");
      setLinkNotes("");
      changeTab(`mod:${source.id}`);
      onNotify(`Linked ${label}.`);
      await scanCrashes();
    } catch (err) {
      onNotify(String(err));
    }
  }

  async function handleRemoveModLogSource(id: string) {
    try {
      if(id.startsWith("auto-"))hideAuto(new Set([...hiddenLogs,id]));
      else {
        await api.deleteModLogSource(id);
        const previous=manualLogs.find(s=>s.id===id);
        if(previous)hideAuto(new Set([...hiddenLogs,...foundLogs.filter(s=>clean(s.path)===clean(previous.path)||clean(s.path).startsWith(clean(previous.path)+"/")).map(s=>s.id)]));
      }
      changeTab("crashes");
      onNotify("Log unlinked. The original file is unchanged.");
      await scanCrashes();
    } catch (err) {
      onNotify(String(err));
    }
  }

  async function handleCopyRedacted() {
    if (!report) return;
    try {
      await navigator.clipboard.writeText(report.redactedShareText);
      setCopied(true);
      window.clearTimeout(copiedTimer.current);
      copiedTimer.current = window.setTimeout(() => setCopied(false), 2000);
    } catch (err) {
      onNotify(String(err));
    }
  }

  return (
    <div className="mx-auto space-y-4 max-w-6xl">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold text-zinc-100">Help Center</h1>
          <p className="text-xs text-zinc-400 mt-0.5">
            Drop a crash report ZIP or log here for local analysis.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => void openLink(SYNC_NEXUS_FORUMS)}
            title="Open Dragonwilds: Sync Discussion Forums on Nexus Mods (#1092)"
            className="px-3 py-1.5 rounded-xl text-xs font-medium bg-sky-500/10 hover:bg-sky-500/20 text-sky-200 border border-sky-400/25 inline-flex items-center gap-1.5"
          >
            <MessageSquare className="w-3.5 h-3.5" /> Forums
          </button>
          <button
            type="button"
            onClick={() => void openLink(SYNC_NEXUS_BUGS)}
            title="Submit or browse Dragonwilds: Sync Bug Reports on Nexus Mods (#1092)"
            className="px-3 py-1.5 rounded-xl text-xs font-medium bg-rose-500/10 hover:bg-rose-500/20 text-rose-200 border border-rose-400/25 inline-flex items-center gap-1.5"
          >
            <Bug className="w-3.5 h-3.5" /> Bug Reports
          </button>
          <TraceLibrary/>
          <button type="button" className="px-3 py-1.5 rounded-xl text-xs font-medium bg-white/[0.04] hover:bg-white/[0.09] text-zinc-200 border border-white/[0.08]" onClick={()=>setPaste(paste===null?"":null)}>Paste error</button>
          <button
            type="button"
            onClick={() => setShowLinkModal(true)}
            className="px-3 py-1.5 rounded-xl text-xs font-medium bg-white/[0.04] hover:bg-white/[0.09] text-zinc-200 border border-white/[0.08] inline-flex items-center gap-1.5"
          >
            <Plus className="w-3.5 h-3.5 text-amber-300" /> Link mod log
          </button>
          <button
            type="button"
            onClick={handleBrowseCrashFile}
            className="px-3 py-1.5 rounded-xl text-xs font-medium bg-white/[0.04] hover:bg-white/[0.09] text-zinc-200 border border-white/[0.08] inline-flex items-center gap-1.5"
          >
            <FolderOpen className="w-3.5 h-3.5 text-zinc-300" /> Open file
          </button>
          <button
            type="button"
            onClick={()=>{reconnect(i=>i+1);void scanCrashes();void loadEnvInfo()}}
            disabled={loading}
            className="px-3.5 py-1.5 rounded-xl text-xs font-semibold bg-amber-300/[0.16] hover:bg-amber-300/[0.24] text-amber-100 border border-amber-300/30 inline-flex items-center gap-1.5 disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? "animate-spin" : ""}`} />
            Rescan
          </button>
        </div>
      </div>

      {envInfo && (
        <div className="rounded-lg border border-white/[0.07] bg-zinc-900/45 px-3 py-1.5 flex flex-wrap items-center justify-between gap-2 text-[11px]">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-zinc-400">
            <span className="inline-flex items-center gap-1.5 text-zinc-200 font-medium">
              <Cpu className="w-3.5 h-3.5 text-amber-300" />
              {envInfo.osName}{envInfo.osVersion ? ` (${envInfo.osVersion})` : ""}
            </span>
            <span>{envInfo.runtimeLayer}</span>
            <span>· {envInfo.storefront}</span>
            <span>· Game <strong className="text-zinc-200">{envInfo.gameVersion}</strong></span>
            <span>· UE4SS <strong className="text-zinc-200">{envInfo.ue4ssVersion}</strong></span>
            <span>· Sync <strong className="text-zinc-200">v{envInfo.syncVersion}</strong></span>
          </div>
          <button
            type="button"
            onClick={() => {
              const summary = [
                `OS: ${envInfo.osName}${envInfo.osVersion ? ` (${envInfo.osVersion})` : ""}`,
                `Runtime: ${envInfo.runtimeLayer}`,
                `Storefront: ${envInfo.storefront}`,
                `Game Version: ${envInfo.gameVersion}`,
                `UE4SS Version: ${envInfo.ue4ssVersion}`,
                `Dragonwilds Sync: v${envInfo.syncVersion}`,
                `Region: ${envInfo.region}`,
              ].join("\n");
              void navigator.clipboard
                .writeText(summary)
                .then(() => {
                  setCopiedEnv(true);
                  window.setTimeout(() => setCopiedEnv(false), 1800);
                })
                .catch(() => {});
            }}
            className="inline-flex items-center gap-1 rounded-md border border-white/10 bg-white/[0.04] hover:bg-white/[0.09] px-2 py-0.5 text-[11px] font-medium text-zinc-200"
          >
            {copiedEnv ? <Check className="w-3 h-3 text-emerald-400" /> : <Copy className="w-3 h-3" />}
            {copiedEnv ? "Copied specs" : "Copy specs"}
          </button>
        </div>
      )}

      {paste!==null&&<div className="rounded-xl p-4 border border-white/10 bg-zinc-900/70 space-y-2 text-xs">
        <label className="font-medium" htmlFor="paste-report">Unreal error or log excerpt</label>
        <textarea className="block mt-2 w-full font-mono p-3 rounded-lg bg-black/40 border border-white/10" id="paste-report" rows={5} autoFocus value={paste} onChange={e=>setPaste(e.target.value)} placeholder="Fatal error…"/>
        <div className="flex items-center gap-3"><span className="mr-auto text-zinc-400">Compared locally with {activeProfile?.name??"your active profile"}. Pasted text stays unsaved.</span><button onClick={()=>setPaste(null)}>Cancel</button><button disabled={!paste.trim()||loading} onClick={analyzeText} className="bg-amber-400 text-black font-semibold rounded-lg px-3 py-2 disabled:opacity-50">Analyze text</button></div>
      </div>}
      {importError && <div role="alert" className="flex gap-3 rounded-xl border border-rose-400/25 bg-rose-500/5 p-3 text-xs text-rose-200">
        <span className="mr-auto">{importError}</span>
        <button type="button" onClick={() => setImportError("")}>Dismiss</button>
      </div>}

      <div className="flex flex-wrap items-center gap-2 border-b border-white/[0.07] pb-2">
        <nav aria-label="Help Center tabs" className="flex flex-wrap min-w-0 flex-1 basis-96 gap-1 max-h-32 overflow-y-auto [scrollbar-width:thin]">
          {([["crashes","Crashes & Dumps"],["ue4ss","UE4SS"],["runeschema","RuneSchema"],["game","Game log"],["eos","EOS"],
            ["other","Other logs"],["saved","Saved"],
            ...modLogSources.filter(s=>!s.path.toLowerCase().endsWith(".dmp")).map(s=>["mod:"+s.id,s.label||s.modName])] as [KindFilter,string][]).map(([id,label])=>
            <button key={id} type="button" aria-pressed={kindFilter===id}
              title={modLogSources.find(s=>"mod:"+s.id===id)?.path||label}
              onClick={()=>{if(id!==kindFilter)changeTab(id)}}
              className="inline-flex shrink-0 gap-1.5 items-center px-3 py-2 rounded-md text-xs font-medium text-zinc-400 aria-pressed:bg-white/10 aria-pressed:text-zinc-100 hover:text-zinc-100 hover:bg-white/[.04]">
              {id.startsWith("mod:")&&<Puzzle size={12} className="text-amber-200"/>}
              <span className="truncate max-w-44">{label}</span>
            </button>)}
        </nav>
        {live?(worlds.length>0&&<select aria-label="Runtime installation" value={target?world:""} onChange={e=>{chooseWorld(e.target.value);if(kindFilter.startsWith("mod:"))changeTab("ue4ss")}}
          className="max-w-56 rounded-lg text-xs bg-zinc-900 border border-white/10 px-2 py-1.5">
          <option value="">Current game</option>
          {worlds.map(p=><option key={p.id} value={hostedWorld(p)!}>Server · {p.name}</option>)}
        </select>):<select aria-label="Filter reports by profile"
          value={profileFilter}
          onChange={(e) => { setProfileFilter(e.target.value); setChecked([]); }}
          className="bg-white/[0.04] border border-white/[0.08] rounded-lg px-2.5 py-1 text-xs text-zinc-200 focus:outline-none focus:border-amber-500/60"
        >
          <option value="all">All profiles</option>
          {profiles.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </select>}
      </div>

      {deleteErrors.length > 0 && (
        <div role="alert" className="break-all rounded-lg border border-rose-400/30 p-3 text-xs text-rose-200">
          {deleteErrors.map(message => <p key={message}>{message}</p>)}
          <button type="button" className="mt-2 underline" onClick={() => setDeleteErrors([])}>Dismiss</button>
        </div>
      )}
      {isFeed(kindFilter)?<LiveLog key={[kindFilter,linked?.path,installation,activeProfile?.id,world,reload,direct].join(":")}
        openIntegration={openIntegration} drafts={drafts.current} installation={installation} kind={kindFilter} source={linked} direct={direct} server={linked&&!linked.id.startsWith("auto-")?null:runtime}
        profile={((!linked||linked.id.startsWith("auto-"))&&target)||activeProfile} notify={onNotify} saved={showSnapshot} unlink={handleRemoveModLogSource}
      />:<div className="grid grid-cols-1 gap-4 md:grid-cols-[minmax(220px,30%)_minmax(0,1fr)]">
        {/* Left: Discovered, RuneSchema, Linked Mod, & Archived Logs */}
        <div className="min-w-0 space-y-3 rounded-xl border border-white/10 bg-zinc-950/60 p-3 self-start">
          <button type="button" onClick={() => setShowGuides(true)} aria-pressed={showGuides}
            className="flex w-full items-center gap-2 rounded-lg bg-white/5 p-2 text-sm font-medium text-zinc-200 hover:bg-white/10 aria-pressed:text-amber-300">
            <LifeBuoy size={16} /> Help guides
          </button>
          {visiblePaths.length > 0 && <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-zinc-300">
            <label className="inline-flex items-center gap-2">
              <input type="checkbox" className="accent-amber-400" checked={selectedPaths.length === visiblePaths.length}
                onChange={event => setChecked(event.target.checked ? visiblePaths : [])} /> Select all
            </label>
            {incidents.length > 0 && <button type="button" disabled={exporting || deleting} onClick={exportChecked}
              className="inline-flex items-center gap-1.5 rounded-lg border border-amber-300/20 px-2 py-1.5 text-amber-200 hover:bg-white/5 disabled:opacity-50">
              <FileArchive size={14}/>{exporting ? "Exporting…" : "Export reports (" + incidents.length + ")"}
            </button>}
            {selectedPaths.length > 0 && <button type="button" disabled={deleting || loading || exporting} onClick={() => setPendingDelete(selectedPaths)}
              className="inline-flex items-center gap-1 rounded-lg px-2 py-1.5 text-rose-300 hover:bg-rose-500/10 disabled:opacity-40">
              <Trash2 size={14} /> Delete selected ({selectedPaths.length})
            </button>}
          </div>}
          <div className="text-[11px] font-semibold uppercase tracking-wider text-zinc-500">
            Logs &amp; Dumps ({filteredItems.length})
          </div>
          {filteredItems.length === 0 ? (
            <div className="rounded-xl border border-white/[0.07] bg-zinc-900/40 p-6 text-center text-xs text-zinc-500">
              {kindFilter==="crashes"?"No crashes, dumps or saved snapshots for this selection.":"No matching logs."}
            </div>
          ) : (
            <div className="space-y-1.5 max-h-[68vh] overflow-y-auto pr-1">
              {filteredItems.map((item) => (
                <div
                  key={item.id}
                  {...itemMenu(item.title, [
                    {label:"Analyze",icon:ListTree, disabled:loading || deleting,run:()=>inspectPath(item.path,item.id)},
                    exportable(item) && {label:"Export report…",icon:FileArchive,disabled:exporting||deleting,run:()=>exportBundle(item.path,item)},
                    {label:checked.includes(item.path)?"Deselect":"Select",icon:Check,run:()=>setChecked(paths=>paths.includes(item.path)?paths.filter(p=>p!==item.path):[...paths,item.path])},
                    selectedPaths.includes(item.path) && incidents.length>1 && {label:"Export selected reports ("+incidents.length+")…",icon:FileArchive,disabled:exporting||deleting,run:exportChecked},
                    ...fileActions(item.path),
                    {label:"Delete report…",icon:Trash2,danger:true,disabled:loading||exporting||deleting,run:()=>setPendingDelete([item.path])},
                    selectedPaths.includes(item.path) && selectedPaths.length>1 && {label:"Delete selected ("+selectedPaths.length+")…",icon:Trash2,danger:true,
                      disabled:loading||exporting||deleting,run:()=>setPendingDelete(selectedPaths)},
                  ])}
                  className={`group w-full text-left p-2.5 rounded-xl border transition-colors space-y-1 ${
                    !showGuides && selectedId === item.id
                      ? "border-amber-500/50 bg-amber-500/10"
                      : "border-white/[0.07] bg-zinc-900/50 hover:border-white/[0.14]"
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <input type="checkbox" className="mt-0.5 shrink-0 accent-amber-400" aria-label={`Select ${item.title}`}
                      checked={checked.includes(item.path)} onChange={event => setChecked(event.target.checked
                        ? [...checked, item.path] : checked.filter(path => path !== item.path))} />
                    <button type="button" className="min-w-0 flex-1 truncate text-left text-xs font-semibold text-zinc-100 hover:text-amber-300"
                      title={item.path} onClick={() => inspectPath(item.path, item.id)}>
                      {item.title}
                    </button>
                    <div className="flex items-center gap-1 shrink-0">
                      {exportable(item) && <button type="button" disabled={exporting || deleting}
                        aria-label={"Export report for " + item.title} title="Export crash report .zip"
                        onClick={() => exportBundle(item.path, item)}
                        className="rounded-md p-1.5 text-amber-200 hover:bg-white/10 disabled:opacity-40">
                        <FileArchive size={15}/>
                      </button>}
                      {item.isArchived && !isIncident(item) && (
                        <span className="text-[10px] px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-300 font-medium">
                          Saved
                        </span>
                      )}
                      <button
                        type="button"
                        aria-label={"Delete " + item.title}
                        onClick={(e) => {
                          e.stopPropagation();
                          setPendingDelete([item.path]);
                        }}
                        title="Delete log / crash folder"
                        className="p-1 rounded text-zinc-500 hover:text-rose-400 hover:bg-rose-500/15 opacity-70 group-hover:opacity-100 transition-colors"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>

                  <div className="flex items-center gap-1.5 flex-wrap text-[10.5px]">
                    {item.associatedModName && (
                      <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-sky-500/15 text-sky-300 font-medium">
                        <Puzzle className="w-2.5 h-2.5" />
                        {item.associatedModName}
                      </span>
                    )}
                    {item.profileName && (
                      <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-white/[0.06] text-amber-300 font-medium">
                        <Layers className="w-2.5 h-2.5" />
                        {item.profileName}
                      </span>
                    )}
                    {item.modCount !== null && (
                      <span className="text-zinc-500">
                        {item.modCount} mod{item.modCount === 1 ? "" : "s"}
                      </span>
                    )}
                  </div>

                  <div className="text-[10.5px] text-zinc-500 flex items-center justify-between">
                    <span>
                      {item.modifiedAt
                        ? new Date(item.modifiedAt).toLocaleString()
                        : ""}
                    </span>
                    <span className="font-mono">{formatBytes(item.sizeBytes)}</span>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Right: Plain-English Diagnostic Report */}
        <div className="min-w-0 break-words">
          {showGuides || (!loading && !report && items.length === 0) ? (
            <div className="space-y-4">
              <HelpAiDiagnosis
                report={null}
                envInfo={envInfo}
                activeProfileName={activeProfile?.name ?? null}
                onOpenAiSetup={onOpenAi}
                onNotify={onNotify}
              />
              <section className="space-y-4 rounded-2xl border border-white/[0.08] bg-zinc-900/55 p-5 text-sm leading-relaxed text-zinc-300">
                <h2 className="text-base font-semibold text-white">Troubleshooting Dragonwilds</h2>
                <h3 className="font-medium text-white">Find the crash</h3>
                <p>Choose Crashes &amp; Dumps and match the time to your game session. Open file inspects a saved Unreal report or Windows dump. Look at the faulting module and the crashed thread first.</p>
                <h3 className="font-medium text-white">Review a player’s crash</h3>
                <p>Drop a crash report ZIP in Help Center or choose Open file (older .syncreport files are also supported). Sync analyzes the enclosed crash evidence and shows the sender’s mod list without changing your profiles.</p>
                <h3 className="font-medium text-white">Export a crash</h3>
                <p>Keep Sync open while playing or hosting. Choose Export .zip beside a crash or check several crashes to export them together. Captures can include matching Game, UE4SS, RuneSchema and EOS logs. To share fewer details, filter a live log and use Export lines. Review the files for private details before sharing.</p>
                <h3 className="font-medium text-white">Check a mod</h3>
                <p>Compare the crash time with UE4SS and RuneSchema errors. A loaded mod can appear in a log during normal startup. Test the same action with a clean profile before disabling individual mods.</p>
                <div className="flex flex-wrap gap-4 text-amber-200 text-xs">
                  <button type="button" className="hover:underline" onClick={() => void openLink("https://gh0sted5456-us.github.io/Dragonwilds-Sync-Web/").catch(e => onNotify(String(e)))}>Sync help site ↗</button>
                  <button type="button" className="hover:underline" onClick={() => void openLink("https://gh0sted5456-us.github.io/RuneSchema/BRIDGE-DIAGNOSTICS/").catch(e => onNotify(String(e)))}>RuneSchema help codes ↗</button>
                  <button type="button" className="hover:underline" onClick={() => void openLink("https://github.com/gh0sted5456-us/Dragonwilds-Sync/issues").catch(e => onNotify(String(e)))}>Known issues ↗</button>
                </div>
              </section>
            </div>
          ) : !report ? (
            <div className="space-y-4">
              <div className="rounded-2xl border border-white/[0.07] bg-zinc-900/40 p-8 text-center text-sm text-zinc-400 flex flex-col items-center gap-2">
                <LifeBuoy className="w-7 h-7 text-zinc-500" />
                <span>Select a crash dump, UE4SS.log, RuneSchema log, or linked mod log to inspect it — or ask Sync AI below.</span>
              </div>
              <HelpAiDiagnosis
                report={null}
                envInfo={envInfo}
                activeProfileName={activeProfile?.name ?? null}
                onOpenAiSetup={onOpenAi}
                onNotify={onNotify}
              />
            </div>
          ) : (
            <div className="rounded-2xl border border-white/[0.08] bg-zinc-900/60 p-4 space-y-4">
              {report.sharedZip && <section className="flex items-start gap-3 text-xs text-zinc-300 rounded-xl border border-amber-400/20 bg-amber-400/[.05] px-3 py-2" role="status">
                <FileArchive size={16} className="mt-0.5 shrink-0 text-amber-200" />
                <div className="min-w-0 flex-1">
                  <div className="font-semibold text-zinc-100 break-all">{report.sharedZip}</div>
                  <p className="text-zinc-400">Shared read-only report · Mod details come from the sender.</p>
                </div>
                <button type="button" className="rounded-lg border border-white/10 px-2.5 py-1 hover:bg-white/5 shrink-0"
                  onClick={() => { inspection.current++; setSelectedId(null); setReport(null); setLoading(false); }}>Close</button>
              </section>}

              {/* Headline Banner + Compact Actions */}
              <div
                className={`rounded-xl border p-3.5 flex flex-wrap items-start justify-between gap-3 ${
                  report.severity === "critical"
                    ? "border-rose-500/40 bg-rose-500/10"
                    : report.severity === "warning"
                    ? "border-amber-500/40 bg-amber-500/10"
                    : "border-sky-500/30 bg-sky-500/10"
                }`}
              >
                <div className="flex items-start gap-3 flex-1 min-w-[220px]">
                  {report.severity === "critical" ? (
                    <AlertOctagon className="w-5 h-5 text-rose-400 shrink-0 mt-0.5" />
                  ) : report.severity === "warning" ? (
                    <AlertTriangle className="w-5 h-5 text-amber-400 shrink-0 mt-0.5" />
                  ) : (
                    <Info className="w-5 h-5 text-sky-400 shrink-0 mt-0.5" />
                  )}
                  <div className="min-w-0">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="text-[11px] font-semibold uppercase tracking-wider text-zinc-300">
                        {report.category}
                      </span>
                      {report.profileName && (
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-semibold bg-zinc-950/80 text-amber-300 border border-amber-500/30">
                          <Layers className="w-3 h-3" /> {report.sharedZip?"Sender · ":report.sourcePath?"":"Compared with "}{report.profileName}
                        </span>
                      )}
                    </div>
                    <h2 className="break-words text-sm sm:text-base font-semibold text-zinc-100 mt-0.5">
                      {report.headline}
                    </h2>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => {
                      setReportTab("ai");
                      setAiAutoRunSignal((n) => n + 1);
                    }}
                    className="px-3 py-1.5 rounded-xl bg-amber-300/[0.16] hover:bg-amber-300/[0.24] border border-amber-300/30 text-xs font-semibold text-amber-100 inline-flex items-center gap-1.5"
                    title="Run integrated Sync AI diagnosis on this crash report"
                  >
                    <Sparkles className="w-3.5 h-3.5 text-amber-200" />
                    Diagnose with AI
                  </button>
                  {canExport && (
                    <button
                      type="button"
                      data-pad-start
                      disabled={exporting}
                      onClick={() => exportBundle(report.sourcePath, selectedItem)}
                      className="px-2.5 py-1.5 rounded-xl bg-white/[0.05] hover:bg-white/[0.1] border border-white/[0.09] text-xs font-medium text-zinc-200 inline-flex items-center gap-1.5 disabled:opacity-50"
                      title={`Export ${report.bundleName?.replace(/\.syncreport$/i, ".zip") || reportName(report.sourcePath, selectedItem)} (includes analysis, raw logs & crash dump)`}
                    >
                      <FileArchive className="w-3.5 h-3.5 text-amber-300" />
                      {exporting ? "Exporting…" : "Export .zip"}
                    </button>
                  )}
                  {!!report.sourcePath&&!report.isArchived && (
                    <button
                      type="button"
                      disabled={archiving}
                      onClick={handleArchiveCurrent}
                      className="px-2.5 py-1.5 rounded-xl bg-white/[0.04] hover:bg-emerald-500/15 border border-white/[0.08] hover:border-emerald-400/30 text-xs text-emerald-200 inline-flex items-center gap-1.5"
                      title="Save a frozen copy of this log + modlist into its profile folder"
                    >
                      <Archive className="w-3.5 h-3.5" />
                      {archiving ? "Saving…" : "Save"}
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={handleCopyRedacted}
                    className="px-2.5 py-1.5 rounded-xl bg-white/[0.04] hover:bg-white/[0.09] border border-white/[0.08] text-xs text-zinc-200 inline-flex items-center gap-1.5"
                    title="Copies summary + active modlist with your Windows username redacted"
                  >
                    {copied ? (
                      <>
                        <Check className="w-3.5 h-3.5 text-emerald-400" /> Copied
                      </>
                    ) : (
                      <>
                        <Copy className="w-3.5 h-3.5" /> Copy
                      </>
                    )}
                  </button>
                  {!report.sharedZip && report.sourcePath&&<button
                    type="button"
                    onClick={() => setPendingDelete([report.sourcePath])}
                    className="px-2.5 py-1.5 rounded-xl bg-white/[0.04] hover:bg-rose-500/15 border border-white/[0.08] hover:border-rose-400/30 text-xs text-rose-300 inline-flex items-center gap-1.5"
                    title="Delete this log or crash folder"
                  >
                    <Trash2 className="w-3.5 h-3.5" /> Delete
                  </button>}
                </div>
              </div>

              {/* Consolidated Analysis Sub-Tabs (eliminates vertical wall scrolling) */}
              {(() => {
                const runtimeCount =
                  (report.activity?.mods.length ?? 0) || report.modlistAtCrash.length;
                const logsCount =
                  (report.viewerLogs?.length ?? 0) + (report.evidenceSources?.length ?? 0);
                const techCount =
                  report.callStackFrames.length +
                  report.crashTimeline.length +
                  report.loadedModDlls.length;
                const hasTech = techCount > 0 || Boolean(report.rawExcerpt);
                const tabs: {
                  id: "overview" | "ai" | "runtime" | "logs" | "technical";
                  label: string;
                  badge?: string;
                }[] = [
                  {
                    id: "overview",
                    label: "Overview",
                    badge:
                      report.matches.length + report.suspectMods.length > 0
                        ? `${report.matches.length + report.suspectMods.length} clue${report.matches.length + report.suspectMods.length === 1 ? "" : "s"}`
                        : undefined,
                  },
                  {
                    id: "ai",
                    label: "AI Diagnosis",
                  },
                  {
                    id: "runtime",
                    label: "Runtime & Mods",
                    badge: runtimeCount > 0 ? String(runtimeCount) : undefined,
                  },
                  {
                    id: "logs",
                    label: "Logs & Evidence",
                    badge: logsCount > 0 ? String(logsCount) : undefined,
                  },
                  ...(hasTech
                    ? [
                        {
                          id: "technical" as const,
                          label: "Technical",
                          badge:
                            report.callStackFrames.length > 0
                              ? `${report.callStackFrames.length} frames`
                              : undefined,
                        },
                      ]
                    : []),
                ];
                return (
                  <div
                    role="tablist"
                    aria-label="Crash analysis sections"
                    className="flex flex-wrap items-center gap-1 border-b border-white/[0.08] pb-2"
                  >
                    {tabs.map((t) => {
                      const active = reportTab === t.id;
                      return (
                        <button
                          key={t.id}
                          type="button"
                          role="tab"
                          aria-selected={active}
                          onClick={() => setReportTab(t.id)}
                          className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium transition-colors ${
                            active
                              ? "bg-amber-400/15 text-amber-200 border border-amber-300/35"
                              : "text-zinc-400 hover:text-zinc-100 hover:bg-white/[.05] border border-transparent"
                          }`}
                        >
                          <span>{t.label}</span>
                          {t.badge && (
                            <span
                              className={`px-1.5 py-0.2 rounded text-[10px] ${
                                active
                                  ? "bg-amber-400/20 text-amber-100"
                                  : "bg-white/[.06] text-zinc-400"
                              }`}
                            >
                              {t.badge}
                            </span>
                          )}
                        </button>
                      );
                    })}
                  </div>
                );
              })()}

              {/* TAB 1B: INTEGRATED AI DIAGNOSIS */}
              {reportTab === "ai" && (
                <HelpAiDiagnosis
                  report={report}
                  attribution={attribution}
                  envInfo={envInfo}
                  activeProfileName={activeProfile?.name ?? null}
                  autoRunSignal={aiAutoRunSignal}
                  onOpenAiSetup={onOpenAi}
                  onNotify={onNotify}
                />
              )}

              {/* TAB 1: OVERVIEW */}
              {reportTab === "overview" && (
                <div className="space-y-4">
                  {/* Source Certainty Bars + Parsed Game Assets */}
                  {attribution && (attribution.sources.length > 0 || attribution.assets.length > 0) && (
                    <section className="rounded-xl border border-white/[0.1] bg-zinc-950/75 p-4 space-y-4 text-xs">
                      {/* Ranked Source Certainty Bars */}
                      {attribution.sources.length > 0 && (
                        <div className="space-y-2.5">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <h3 className="text-xs font-semibold uppercase tracking-wider text-zinc-200 flex items-center gap-1.5">
                              <ShieldCheck className="w-3.5 h-3.5 text-amber-300" />
                              Source Certainty Breakdown
                            </h3>
                            <span className="text-[10.5px] text-zinc-500">
                              Weighted from fingerprints, faulting assets, stack frames &amp; logs
                            </span>
                          </div>

                          <div className="space-y-2">
                            {attribution.sources.map((src) => {
                              const barColor =
                                src.certainty >= 80
                                  ? "bg-rose-400"
                                  : src.certainty >= 60
                                    ? "bg-amber-400"
                                    : src.certainty >= 38
                                      ? "bg-sky-400"
                                      : "bg-zinc-500";
                              const badgeColor =
                                src.certainty >= 80
                                  ? "bg-rose-500/15 text-rose-200 border-rose-400/35"
                                  : src.certainty >= 60
                                    ? "bg-amber-400/15 text-amber-200 border-amber-400/35"
                                    : src.certainty >= 38
                                      ? "bg-sky-500/15 text-sky-200 border-sky-400/35"
                                      : "bg-white/[.05] text-zinc-400 border-white/10";
                              const catLabel =
                                src.category === "mod"
                                  ? "Mod"
                                  : src.category === "vanilla"
                                    ? "Core Game"
                                    : src.category === "loader"
                                      ? "Loader"
                                      : src.category === "driver"
                                        ? "GPU / Driver"
                                        : "System";

                              return (
                                <div
                                  key={src.id}
                                  className="rounded-lg border border-white/[.07] bg-black/35 p-2.5 space-y-1.5"
                                >
                                  <div className="flex flex-wrap items-center justify-between gap-2">
                                    <div className="flex items-center gap-2 min-w-0">
                                      <span className="font-semibold text-zinc-100 truncate">
                                        {src.name}
                                      </span>
                                      <span className="px-1.5 py-0.2 rounded text-[10px] bg-white/[.06] text-zinc-400 border border-white/[.08]">
                                        {catLabel}
                                      </span>
                                      {src.assetOrPak && (
                                        <code className="px-1.5 py-0.2 rounded bg-white/[.05] text-[10px] text-amber-200 font-mono truncate max-w-[200px]">
                                          {src.assetOrPak}
                                        </code>
                                      )}
                                    </div>
                                    <div className="flex items-center gap-1.5 shrink-0">
                                      <span
                                        className={`px-1.5 py-0.2 rounded text-[10px] font-medium border ${badgeColor}`}
                                      >
                                        {src.confidenceLabel}
                                      </span>
                                      <span className="font-mono font-bold text-zinc-100 w-9 text-right">
                                        {src.certainty}%
                                      </span>
                                    </div>
                                  </div>

                                  <div className="h-1.5 rounded-full bg-white/[.08] overflow-hidden">
                                    <div
                                      className={`h-full rounded-full transition-all duration-300 ${barColor}`}
                                      style={{ width: `${src.certainty}%` }}
                                    />
                                  </div>

                                  <div className="text-[11px] text-zinc-400 space-y-0.5">
                                    {src.reasons.map((r, ri) => (
                                      <div key={ri} className="truncate" title={r}>
                                        • {r}
                                      </div>
                                    ))}
                                  </div>

                                  {src.category === "mod" && (
                                    <div className="flex flex-wrap items-center gap-1.5 pt-1 border-t border-white/[.05]">
                                      <button
                                        type="button"
                                        onClick={() =>
                                          openCrashContact({
                                            modName: src.name,
                                            reason: src.reasons.join("; "),
                                            certainty: src.certainty,
                                            assetOrPak: src.assetOrPak ?? null,
                                            mode: "bug",
                                          })
                                        }
                                        className="inline-flex h-6 items-center gap-1 rounded-md border border-rose-400/35 bg-rose-500/15 hover:bg-rose-500/25 px-2 text-[10.5px] font-semibold text-rose-100 transition-colors"
                                        title="Report this crash to the mod's linked Nexus, CurseForge, or GitHub page"
                                      >
                                        <Bug className="w-3 h-3" /> Report Bug
                                      </button>
                                      <button
                                        type="button"
                                        onClick={() =>
                                          openCrashContact({
                                            modName: src.name,
                                            reason: src.reasons.join("; "),
                                            certainty: src.certainty,
                                            assetOrPak: src.assetOrPak ?? null,
                                            mode: "message",
                                          })
                                        }
                                        className="inline-flex h-6 items-center gap-1 rounded-md border border-amber-400/35 bg-amber-400/10 hover:bg-amber-400/20 px-2 text-[10.5px] font-semibold text-amber-100 transition-colors"
                                        title="Message the mod author with this crash summary"
                                      >
                                        <MessageSquare className="w-3 h-3" /> Message Author
                                      </button>
                                    </div>
                                  )}
                                </div>
                              );
                            })}
                          </div>
                        </div>
                      )}

                      {/* Parsed Unreal Game Assets */}
                      {attribution.assets.length > 0 && (
                        <div className="space-y-2 pt-2 border-t border-white/[.07]">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <h3 className="text-xs font-semibold uppercase tracking-wider text-zinc-200 flex items-center gap-1.5">
                              <FileSearch className="w-3.5 h-3.5 text-sky-300" />
                              Referenced Game Assets ({attribution.assets.length})
                            </h3>
                            <span className="text-[10.5px] text-zinc-500">
                              Unreal content paths parsed from dump, error &amp; logs
                            </span>
                          </div>

                          <div className="space-y-1.5">
                            {attribution.assets.map((asset) => (
                              <div
                                key={asset.path}
                                className={`rounded-lg border p-2.5 flex flex-wrap items-start justify-between gap-2 ${
                                  asset.isPrimary
                                    ? "border-amber-400/40 bg-amber-400/[.06]"
                                    : "border-white/[.07] bg-black/30"
                                }`}
                              >
                                <div className="min-w-0 flex-1 space-y-1">
                                  <div className="flex flex-wrap items-center gap-1.5">
                                    {asset.isPrimary && (
                                      <span className="px-1.5 py-0.2 rounded text-[10px] font-semibold bg-rose-500/20 text-rose-200 border border-rose-400/35">
                                        Faulting Asset
                                      </span>
                                    )}
                                    <span className="font-semibold text-zinc-100">
                                      {asset.assetName}
                                    </span>
                                    <span className="px-1.5 py-0.2 rounded text-[10px] bg-sky-500/15 text-sky-200 border border-sky-400/25">
                                      {asset.assetType}
                                    </span>
                                    <span
                                      className={`px-1.5 py-0.2 rounded text-[10px] border ${
                                        asset.origin === "mod"
                                          ? "bg-amber-400/15 text-amber-200 border-amber-400/30"
                                          : "bg-white/[.05] text-zinc-400 border-white/10"
                                      }`}
                                    >
                                      {asset.origin === "mod"
                                        ? `Mod · ${asset.ownerHint || asset.modNamespace || "Custom"}`
                                        : asset.origin === "vanilla"
                                          ? "Core Game Asset"
                                          : asset.origin === "engine"
                                            ? "Unreal Engine"
                                            : "C++ Script"}
                                    </span>
                                  </div>
                                  <code className="block font-mono text-[11px] text-amber-100/90 break-all select-text">
                                    {asset.path}
                                  </code>
                                  {asset.detail && (
                                    <div className="text-[11px] text-zinc-400">
                                      {asset.detail}
                                    </div>
                                  )}
                                </div>

                                <button
                                  type="button"
                                  onClick={() => {
                                    void navigator.clipboard
                                      .writeText(asset.path)
                                      .then(() => {
                                        setCopiedAssetPath(asset.path);
                                        window.setTimeout(
                                          () =>
                                            setCopiedAssetPath((prev) =>
                                              prev === asset.path ? null : prev
                                            ),
                                          1800
                                        );
                                      })
                                      .catch(() => {});
                                  }}
                                  className="shrink-0 inline-flex items-center gap-1 rounded-md px-2 py-1 text-[10.5px] border border-white/10 bg-white/[.04] hover:bg-white/[.1] text-zinc-300"
                                  title="Copy Unreal asset path"
                                >
                                  {copiedAssetPath === asset.path ? (
                                    <Check className="w-3 h-3 text-emerald-400" />
                                  ) : (
                                    <Copy className="w-3 h-3" />
                                  )}
                                  {copiedAssetPath === asset.path ? "Copied" : "Copy path"}
                                </button>
                              </div>
                            ))}
                          </div>
                        </div>
                      )}
                    </section>
                  )}

                  {/* High-Fidelity Crash Dump Details Briefing */}
                  {report.brief && (
                    <section className="rounded-xl border border-white/[0.1] bg-zinc-950/75 p-4 space-y-3 text-xs">
                      <h3 className="text-sm font-semibold text-zinc-100">
                        Crash Dump Details
                      </h3>

                      <ul className="space-y-2.5 text-zinc-300">
                        {(report.brief.dumpFile ||
                          report.brief.threadId !== null ||
                          report.brief.exceptionHex ||
                          report.brief.modDllFrames) && (
                          <li className="flex flex-wrap items-center gap-1.5 leading-relaxed">
                            <span className="text-zinc-500">•</span>
                            <strong className="text-zinc-100">Dump:</strong>
                            {report.brief.dumpFile && (
                              <span className="inline-flex items-center gap-1 font-mono text-sky-300">
                                <FileCode2 className="w-3.5 h-3.5 text-sky-400/80" />
                                {report.brief.dumpFile}
                              </span>
                            )}
                            {(report.brief.threadId !== null ||
                              report.brief.threadRole ||
                              report.brief.exceptionHex ||
                              report.brief.modDllFrames) && (
                              <span className="inline-flex flex-wrap items-center gap-1.5 text-zinc-300">
                                <span className="text-zinc-500">(</span>
                                {report.brief.threadId !== null && (
                                  <code className="px-1.5 py-0.5 rounded bg-white/[0.07] text-zinc-100 font-mono text-[11px]">
                                    Thread {report.brief.threadId}
                                  </code>
                                )}
                                {report.brief.threadRole && (
                                  <span className="text-zinc-300">
                                    {report.brief.threadId !== null ? ", " : ""}
                                    {report.brief.threadRole}
                                  </span>
                                )}
                                {report.brief.exceptionHex && (
                                  <>
                                    {(report.brief.threadId !== null || report.brief.threadRole) && (
                                      <span className="text-zinc-500">,</span>
                                    )}
                                    <code className="px-1.5 py-0.5 rounded bg-white/[0.07] text-rose-200 font-mono text-[11px]">
                                      {report.brief.exceptionHex}
                                    </code>
                                  </>
                                )}
                                {report.brief.modDllFrames && (
                                  <>
                                    {(report.brief.threadId !== null ||
                                      report.brief.threadRole ||
                                      report.brief.exceptionHex) && (
                                      <span className="text-zinc-500">,</span>
                                    )}
                                    <span className="text-zinc-300">
                                      {report.brief.modDllFrames}
                                    </span>
                                  </>
                                )}
                                <span className="text-zinc-500">)</span>
                              </span>
                            )}
                          </li>
                        )}

                        {report.brief.fatalErrorBlock && (
                          <li className="space-y-1.5">
                            <div className="flex items-center gap-1.5">
                              <span className="text-zinc-500">•</span>
                              <strong className="text-zinc-100">Fatal Error:</strong>
                            </div>
                            <div className="relative rounded-lg border border-white/[0.08] bg-black/70 overflow-hidden">
                              <div className="flex items-center justify-end gap-1.5 border-b border-white/[0.06] bg-white/[0.02] px-2.5 py-1">
                                <button
                                  type="button"
                                  onClick={() => {
                                    void navigator.clipboard
                                      .writeText(report.brief?.fatalErrorBlock ?? "")
                                      .then(() => {
                                        setCopiedFatal(true);
                                        window.setTimeout(() => setCopiedFatal(false), 1800);
                                      })
                                      .catch(() => {});
                                  }}
                                  className="text-zinc-400 hover:text-zinc-100 p-0.5 rounded transition-colors"
                                  title="Copy Fatal Error"
                                  aria-label="Copy Fatal Error"
                                >
                                  {copiedFatal ? (
                                    <Check className="w-3.5 h-3.5 text-emerald-400" />
                                  ) : (
                                    <Copy className="w-3.5 h-3.5" />
                                  )}
                                </button>
                              </div>
                              <pre className="p-3 font-mono text-[11.5px] leading-relaxed text-zinc-100 whitespace-pre-wrap break-all select-text">
                                {report.brief.fatalErrorBlock}
                              </pre>
                            </div>
                          </li>
                        )}

                        {report.brief.relatedPaks && (
                          <li className="flex flex-wrap items-center gap-1.5 leading-relaxed">
                            <span className="text-zinc-500">•</span>
                            <strong className="text-zinc-100">
                              Modified {report.brief.relatedPaks.modName} PAKs
                              {report.brief.relatedPaks.modifiedLabel
                                ? ` (${report.brief.relatedPaks.modifiedLabel})`
                                : ""}
                              :
                            </strong>
                            {report.brief.relatedPaks.paks.map((pak, idx) => {
                              const isPrimary = pak === report.brief?.relatedPaks?.primaryPak;
                              return (
                                <span key={pak} className="inline-flex items-center gap-1">
                                  <code
                                    className={`px-1.5 py-0.5 rounded font-mono text-[11px] ${
                                      isPrimary
                                        ? "bg-amber-400/15 text-amber-200 border border-amber-400/30"
                                        : "bg-white/[0.07] text-sky-200"
                                    }`}
                                  >
                                    {pak}
                                  </code>
                                  {idx < (report.brief?.relatedPaks?.paks.length ?? 0) - 1 && (
                                    <span className="text-zinc-500">,</span>
                                  )}
                                </span>
                              );
                            })}
                            <span className="text-zinc-400">under</span>
                            <code className="px-1.5 py-0.5 rounded bg-white/[0.07] text-zinc-200 font-mono text-[11px]">
                              {report.brief.relatedPaks.folderDisplay}
                            </code>
                          </li>
                        )}
                      </ul>

                      {report.brief.takeaway && (
                        <p className="pt-2 border-t border-white/[0.07] text-xs sm:text-[13px] text-zinc-200 leading-relaxed">
                          {report.brief.takeaway}
                        </p>
                      )}
                    </section>
                  )}

                  {/* What Went Wrong & Where */}
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                    <div className="rounded-xl border border-white/[0.07] bg-zinc-950/60 p-3.5 space-y-1.5">
                      <div className="text-[11px] font-semibold text-zinc-400 uppercase tracking-wider">
                        {report.severity === "info" ? "What the log shows" : "What happened"}
                      </div>
                      <p className="text-xs sm:text-sm text-zinc-200 leading-relaxed">
                        {report.whatWentWrong}
                      </p>
                      {report.category.startsWith("RuneSchema") && (
                        <button type="button" className="inline-flex items-center gap-1.5 text-xs text-amber-300 hover:underline"
                          onClick={() => void openLink("https://gh0sted5456-us.github.io/RuneSchema/BRIDGE-DIAGNOSTICS/").catch(e => onNotify(String(e)))}>
                          <ExternalLink size={13} aria-hidden="true" /> RuneSchema diagnostic reference
                        </button>
                      )}
                    </div>

                    <div className="rounded-xl border border-white/[0.07] bg-zinc-950/60 p-3.5 space-y-1.5">
                      <div className="text-[11px] font-semibold text-zinc-400 uppercase tracking-wider flex items-center gap-1.5">
                        <MapPin className="w-3.5 h-3.5 text-amber-400" />
                        Where It Happened
                      </div>
                      <div className="text-xs font-mono text-amber-200 break-all">
                        {report.whereItHappened}
                      </div>
                      <div className="flex flex-wrap gap-x-3 gap-y-1 text-[11px] text-zinc-400">
                        {report.exceptionCode && <span><span className="text-zinc-500">Exception:</span> {report.exceptionCode}</span>}
                        {report.faultingModule && <span><span className="text-zinc-500">Module:</span> <span className="font-mono text-zinc-200">{report.faultingModule}</span></span>}
                        {report.crashAddress && <span className="text-rose-300 font-mono">{report.crashAddress}</span>}
                        {report.engineVersion && <span><span className="text-zinc-500">Engine:</span> {report.engineVersion}</span>}
                        {report.memorySummary && <span><span className="text-zinc-500">Memory:</span> {report.memorySummary}</span>}
                        {report.osAndCpu && <span className="inline-flex items-center gap-1"><Cpu className="w-3 h-3 text-zinc-500" />{report.osAndCpu}</span>}
                      </div>
                    </div>
                  </div>

                  {/* Fingerprint Matches */}
                  {report.matches.length>0?<section className="rounded-xl border border-amber-400/25 bg-amber-400/[.04] p-3.5 text-xs space-y-2.5">
                    <div className="flex items-center gap-2 font-semibold text-amber-200"><Fingerprint size={15}/>
                      {report.sharedZip ? "Fingerprint matches from sender" : report.matches.length===1?"Mod fingerprint match":"Multiple matching mods"}
                    </div>
                    {report.matches.map(m=><div key={m.modId} className="flex flex-wrap gap-2 items-center">
                      <div className="flex-1 min-w-0 space-y-0.5">
                        <h3 className="text-sm font-semibold break-words text-white">{m.name} <span className="text-xs font-normal text-zinc-400">{m.version} · {LANE_LABELS[m.lane]}</span></h3>
                        <p className="text-zinc-300 break-words">{m.evidence}</p>
                        <details><summary className="cursor-pointer text-zinc-400">SHA-256 · {m.digest.slice(0,12)}</summary>
                         <code className="block select-text break-all py-1">{m.digest}</code></details>
                      </div>
                      {!!m.nexusModId&&m.nexusModId>0&&<button type="button" onClick={()=>void openLink("https://www.nexusmods.com/runescapedragonwilds/mods/"+m.nexusModId+"?tab=files").catch(e=>onNotify(String(e)))} className="text-amber-200 inline-flex items-center gap-1.5 rounded-lg border border-amber-300/20 px-2.5 py-1.5">Check files <ExternalLink size={13}/></button>}
                    </div>)}
                  </section>:report.serialization&&<div className="rounded-xl border border-white/10 p-3 text-xs text-zinc-400">
                    <strong className="text-zinc-200">No matching fingerprint</strong> {report.sharedZip ? "· Ask the sender to fingerprint the mod before capturing the next crash." : "· Enable Fingerprinting in Advanced settings, right-click the mod, and analyze again."}
                  </div>}

                  {/* Asset Read Failure */}
                  {report.serialization&&<section className="rounded-xl border border-white/10 bg-black/20 p-3.5 space-y-2.5 text-xs">
                    <h3 className="text-xs font-semibold uppercase tracking-wider text-zinc-300">Asset read failure</h3>
                    <p className="font-mono text-amber-100 select-text break-all">{report.serialization.package}</p>
                    {(report.serialization.expected > 0 || report.serialization.actual > 0) && (
                      <div className="grid grid-cols-3 gap-2">{[["Expected",report.serialization.expected],["Read",report.serialization.actual],["Difference",report.serialization.actual-report.serialization.expected]].map(([label,value])=>
                        <div key={label} className="min-w-0 rounded-lg bg-white/5 p-2 text-zinc-400">{label}<strong className="block text-zinc-100 font-mono mt-0.5">{Number(value).toLocaleString()} B</strong></div>)}</div>
                    )}
                    <details><summary className="cursor-pointer text-zinc-300">Package details and original error</summary>
                      <dl className="grid grid-cols-[90px_minmax(0,1fr)] gap-1.5 mt-2">{[["Package ID",report.serialization.packageId],["Class",report.serialization.className],["Object",report.serialization.object],["Engine file",report.serialization.file],["Line",report.serialization.line]].map(([k,v])=>v!=null&&<div className="contents" key={k}><dt className="text-zinc-400">{k}</dt><dd className="select-text break-all font-mono">{v}</dd></div>)}</dl>
                      <pre className="text-zinc-300 whitespace-pre-wrap break-all mt-2 select-text">{report.serialization.message}</pre></details>
                  </section>}

                  {/* Mod clues from logs */}
                  {report.suspectMods.length > 0 && (
                    <div className="rounded-xl border border-amber-500/35 bg-amber-500/[0.07] p-3.5 space-y-2.5">
                      <div className="text-[11px] font-semibold uppercase tracking-wider text-amber-300 flex items-center gap-1.5">
                        <MessageSquare className="w-3.5 h-3.5" />
                        Mod clues from logs ({report.suspectMods.length})
                      </div>
                      <div className="space-y-2">
                        {report.suspectMods.map((s, idx) => (
                          <div
                            key={idx}
                            className="p-2.5 rounded-xl bg-zinc-950/85 border border-white/[0.08] flex flex-wrap items-center justify-between gap-2.5"
                          >
                            <div className="min-w-0 flex-1">
                              <div className="flex items-center gap-2 flex-wrap">
                                <span className="text-xs font-semibold text-zinc-100">
                                  {s.modName}
                                </span>
                                {s.author && (
                                  <span className="text-[11px] text-zinc-400">
                                    by <span className="text-zinc-200">{s.author}</span>
                                  </span>
                                )}
                                {s.lane && (
                                  <span className="text-[10px] px-1.5 py-0.5 rounded bg-white/[0.06] text-zinc-400">
                                    {LANE_LABELS[s.lane]}
                                  </span>
                                )}
                              </div>
                              <div className="text-[11px] text-zinc-400 mt-0.5">
                                {s.reason}
                              </div>
                            </div>

                            <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                              <button
                                type="button"
                                onClick={() =>
                                  openCrashContact({
                                    modName: s.modName,
                                    modId: s.modId,
                                    author: s.author,
                                    talkPageUrl: s.talkPageUrl,
                                    bugsPageUrl: s.bugsPageUrl,
                                    reason: s.reason,
                                    mode: "bug",
                                  })
                                }
                                className="px-2.5 py-1 rounded-lg bg-rose-500/20 hover:bg-rose-500/30 text-rose-100 border border-rose-400/35 text-[11px] font-semibold inline-flex items-center gap-1 transition-colors"
                                title="Send crash report directly via GitHub API or open the mod's linked Nexus / CurseForge / GitHub bug page"
                              >
                                <Bug className="w-3 h-3" /> Report Bug
                              </button>
                              <button
                                type="button"
                                onClick={() =>
                                  openCrashContact({
                                    modName: s.modName,
                                    modId: s.modId,
                                    author: s.author,
                                    talkPageUrl: s.talkPageUrl,
                                    bugsPageUrl: s.bugsPageUrl,
                                    reason: s.reason,
                                    mode: "message",
                                  })
                                }
                                className="px-2.5 py-1 rounded-lg bg-amber-500 hover:bg-amber-400 text-zinc-950 text-[11px] font-semibold inline-flex items-center gap-1 transition-colors"
                                title="Compose and send a message to this mod's author via Nexus, CurseForge, or GitHub"
                              >
                                <MessageSquare className="w-3 h-3" /> Message Author
                              </button>
                              {s.modId && activeProfile?.id===report.profileId && !report.isArchived && (
                                <button
                                  type="button"
                                  onClick={() => onDisableSuspectMod(s.modId!)}
                                  className="px-2 py-1 rounded-lg bg-rose-500/15 hover:bg-rose-500/25 text-rose-200 border border-rose-500/30 text-[11px] font-medium inline-flex items-center gap-1"
                                >
                                  <PowerOff className="w-3 h-3" /> Disable
                                </button>
                              )}
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  {/* What to try next */}
                  {report.suggestedFixes.length > 0 && (
                    <div className="rounded-xl border border-white/[0.07] bg-zinc-950/60 p-3.5 space-y-1.5">
                      <div className="text-[11px] font-semibold text-zinc-400 uppercase tracking-wider flex items-center gap-1.5">
                        <Wrench className="w-3.5 h-3.5 text-emerald-400" />
                        What to try next
                      </div>
                      <ul className="space-y-1 text-xs text-zinc-300 list-disc pl-5">
                        {report.suggestedFixes.map((fix, idx) => (
                          <li key={idx}>{fix}</li>
                        ))}
                      </ul>
                    </div>
                  )}
                </div>
              )}

              {/* TAB 2: RUNTIME & MODS */}
              {reportTab === "runtime" && (
                <div className="space-y-4">
                  <IncidentEvidence key={report.sourcePath+report.sharedZip+report.headline} report={report}/>
                  {differences&&<details className="rounded-xl border border-white/10 bg-zinc-950/60 p-3.5 text-xs">
                    <summary className="cursor-pointer font-medium text-zinc-200">Changes since the recorded session · {differences.length}</summary>
                    <p className="text-zinc-400 py-2">Compared with the current profile. A difference alone does not identify a crash cause.</p>
                    {differences.map((item,i)=><div key={i} className="flex flex-wrap gap-2 border-t border-white/10 py-1.5"><span className="mr-auto">{item.name}</span>{item.info}<span className="text-amber-200">{item.action}</span></div>)}
                  </details>}
                  <div className="rounded-xl border border-white/[0.07] bg-zinc-950/60 p-3.5 space-y-2.5">
                    <div className="flex items-center justify-between gap-2 text-xs font-semibold uppercase tracking-wider text-zinc-300">
                      <span>
                        {report.sharedZip?"Sender’s mod list":report.sourcePath?"Configured profile":"Comparison profile"}
                        {report.profileName && (
                          <span className="normal-case font-medium text-amber-300">
                            {" "}— {report.profileName}
                          </span>
                        )}
                      </span>
                      <span className="text-[11px] font-normal text-zinc-500">
                        {report.modlistAtCrash.length} mod{report.modlistAtCrash.length === 1 ? "" : "s"}
                      </span>
                    </div>
                    {report.modlistAtCrash.length === 0 ? (
                      <div className="text-xs text-zinc-500">
                        No profile selection was recorded for this session.
                      </div>
                    ) : (
                      <div className="max-h-64 overflow-y-auto space-y-1">
                        {report.modlistAtCrash.map((m, idx) => (
                          <div
                            key={`${m.modId}-${idx}`}
                            className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg bg-zinc-900/70 text-xs"
                          >
                            <div className="flex items-center gap-2 min-w-0">
                              <span className="font-mono text-[10px] text-zinc-500 w-5">
                                {String(idx + 1).padStart(2, "0")}
                              </span>
                              <span className="text-zinc-200 font-medium truncate">
                                {m.name}
                              </span>
                              {m.isMaster && (
                                <span className="inline-flex items-center gap-0.5 px-1.5 py-0.2 rounded text-[10px] bg-amber-500/15 text-amber-300 font-semibold">
                                  <ShieldCheck className="w-2.5 h-2.5" /> MASTER
                                </span>
                              )}
                            </div>
                            <div className="flex items-center gap-2 shrink-0 text-[11px] text-zinc-400">
                              <span className="px-1.5 py-0.5 rounded bg-zinc-800 text-zinc-300">
                                {LANE_LABELS[m.lane]}
                              </span>
                              <span className="font-mono text-zinc-500">
                                v{m.version}
                              </span>
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                </div>
              )}

              {/* TAB 3: LOGS & EVIDENCE */}
              {reportTab === "logs" && (
                <div className="space-y-4">
                  <ReportLogs key={report.sourcePath+report.sharedZip+report.headline} report={report} notify={onNotify}/>
                  {report.evidenceSources && report.evidenceSources.length > 0 && (
                    <div className="rounded-xl border border-white/[0.07] bg-zinc-950/60 p-3.5 space-y-2">
                      <div className="text-xs font-semibold text-zinc-300 flex items-center gap-1.5">
                        <FileSearch className="w-3.5 h-3.5 text-sky-400" />
                        Supporting evidence ({report.evidenceSources.length} source
                        {report.evidenceSources.length === 1 ? "" : "s"})
                      </div>
                      <div className="space-y-2">
                        {report.evidenceSources.map((ev, i) => (
                          <div
                            key={i}
                            className="rounded-lg border border-white/[0.06] bg-zinc-900/60 px-3 py-2 space-y-1"
                          >
                            <div className="flex items-center justify-between gap-2 text-xs">
                              <span className="font-medium text-zinc-200">
                                {ev.label}
                              </span>
                              <span className="text-[10px] px-1.5 py-0.5 rounded bg-white/[0.06] text-zinc-400">
                                {ev.sourceKind}
                              </span>
                            </div>
                            <div className="text-xs text-zinc-400">{ev.summary}</div>
                            {ev.findings.length > 0 && (
                              <div className="pt-1 space-y-0.5 font-mono text-[10.5px] text-zinc-300">
                                {ev.findings.slice(0, 3).map((f, fi) => (
                                  <div key={fi} className="truncate text-zinc-400">
                                    • {f}
                                  </div>
                                ))}
                              </div>
                            )}
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              )}

              {/* TAB 4: TECHNICAL */}
              {reportTab === "technical" && (
                <div className="space-y-4">
                  {report.loadedModDlls.length > 0 && (
                    <div className="rounded-xl border border-white/[0.07] bg-zinc-950/60 p-3.5 flex flex-wrap items-center gap-1.5">
                      <span className="text-[11px] font-semibold uppercase tracking-wider text-zinc-400 mr-1">
                        Injected DLLs:
                      </span>
                      {report.loadedModDlls.map((dll, i) => (
                        <span
                          key={i}
                          className="px-2 py-0.5 rounded bg-zinc-900 border border-zinc-700 text-[11px] font-mono text-amber-300"
                        >
                          {dll}
                        </span>
                      ))}
                    </div>
                  )}

                  {report.callStackFrames.length > 0 && (
                    <div className="rounded-xl border border-white/[0.07] bg-zinc-950/60 p-3.5 space-y-1.5">
                      <div className="text-xs font-semibold uppercase tracking-wider text-zinc-400 flex items-center gap-1.5">
                        <ListTree className="w-3.5 h-3.5 text-amber-400" />
                        Call Stack Trace ({report.callStackFrames.length})
                      </div>
                      <div className="max-h-56 overflow-y-auto font-mono text-[11px] space-y-1">
                        {report.callStackFrames.map((frame, i) => (
                          <div
                            key={i}
                            className={`px-2 py-1 rounded ${
                              i === 0
                                ? "bg-rose-500/15 text-rose-200 border border-rose-500/30"
                                : "bg-zinc-900/60 text-zinc-300"
                            }`}
                          >
                            {frame}
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  {report.crashTimeline.length > 0 && (
                    <div className="rounded-xl border border-white/[0.07] bg-zinc-950/60 p-3.5 space-y-1.5">
                      <div className="text-xs font-semibold uppercase tracking-wider text-zinc-400 flex items-center gap-1.5">
                        <Clock className="w-3.5 h-3.5 text-sky-400" />
                        Pre-Crash Timeline ({report.crashTimeline.length})
                      </div>
                      <div className="max-h-48 overflow-y-auto font-mono text-[11px] space-y-1 text-zinc-300">
                        {report.crashTimeline.map((ev, i) => (
                          <div
                            key={i}
                            className="px-2 py-1 rounded bg-zinc-900/60 break-all"
                          >
                            {ev}
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  {report.rawExcerpt && (
                    <div className="rounded-xl border border-white/[0.07] bg-zinc-950/60 p-3.5 space-y-1.5">
                      <div className="text-xs font-semibold text-zinc-400 uppercase tracking-wider">
                        Relevant Log Excerpt
                      </div>
                      <pre className="p-3 rounded-xl border border-white/[0.07] bg-black/70 text-[11px] font-mono text-zinc-300 max-h-64 overflow-auto whitespace-pre-wrap">
                        {report.rawExcerpt}
                      </pre>
                    </div>
                  )}
                </div>
              )}
            </div>
          )}
        </div>
      </div>}

      {pendingDelete.length > 0 && (
        <dialog ref={element => { if (element && !element.open) element.showModal(); }}
          aria-modal="true" aria-labelledby="delete-logs-title" onCancel={event => { event.preventDefault(); if (!deleting) setPendingDelete([]); }}
          className="m-auto w-[min(90vw,32rem)] space-y-4 rounded-2xl border border-zinc-700 bg-zinc-950 p-5 text-sm text-zinc-200 backdrop:bg-black/70">
          <h2 id="delete-logs-title" className="text-lg font-semibold">Delete {pendingDelete.length} selected {pendingDelete.length === 1 ? "item" : "items"}?</h2>
          <p>This permanently deletes the selected files and crash folders. Deleting a captured ZIP leaves the original game files in place.</p>
          <ul className="max-h-48 space-y-1 overflow-auto break-all text-xs text-zinc-400">{pendingDelete.map(path => <li key={path}>{path}</li>)}</ul>
          <div className="flex justify-end gap-3">
            <button type="button" autoFocus disabled={deleting} onClick={() => setPendingDelete([])}>Cancel</button>
            <button type="button" disabled={deleting} onClick={deleteSelection} className="rounded-lg bg-rose-500 px-3 py-1.5 font-semibold text-black">
              {deleting ? "Deleting…" : "Delete permanently"}
            </button>
          </div>
        </dialog>
      )}

      {/* Associate Custom Mod Log Modal */}
      {showLinkModal && (
        <TopModalDialog
          ariaLabel="Link a live log"
          onClose={() => setShowLinkModal(false)}
          widthClass="w-[min(32rem,94vw)]"
        >
          <form
            onSubmit={handleSaveModLogSource}
            className="w-full rounded-2xl border border-white/[0.1] bg-[#131318] p-5 space-y-4 shadow-2xl"
          >
            <div className="flex items-center justify-between">
              <h2 className="text-base font-semibold text-zinc-100 flex items-center gap-2">
                <Link2 className="w-4 h-4 text-amber-400" />
                Link a live log
              </h2>
              <button
                type="button"
                aria-label="Close"
                onClick={() => setShowLinkModal(false)}
                className="text-zinc-400 hover:text-zinc-200"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <p className="text-xs text-zinc-400">
              <label className="flex items-center gap-2 text-zinc-100 mb-2"><input type="checkbox" checked={discover} onChange={e=>{
                setDiscover(e.target.checked);safeStorageSet("sync.detectLogs",e.target.checked?"on":"off")
              }}/>Automatically link installed mod logs</label>
              {hiddenLogs.size>0&&<button type="button" onClick={()=>hideAuto(new Set())} className="text-amber-200 mb-2 block">Restore hidden log tabs ({hiddenLogs.size})</button>}
              Choose a .log, .txt or .jsonl file for a live tab. For folders, Sync follows the newest log. Unlinking keeps the original files.
            </p>

            <div>
              <label className="block text-xs text-zinc-400 mb-1">
                Associated Mod (optional)
              </label>
              <select
                value={linkModId}
                onChange={(e) => {
                  const id = e.target.value;
                  setLinkModId(id);
                  const found = allMods.find((m) => m.id === id);
                  if (found) {
                    setLinkModName(found.name);
                    if (!linkLabel.trim()) setLinkLabel(found.name);
                  }
                }}
                className="w-full bg-zinc-950 border border-zinc-800 rounded-lg px-3 py-2 text-xs text-zinc-100"
              >
                <option value="">Custom / Unlisted Mod...</option>
                {allMods.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.name} ({LANE_LABELS[m.lane]})
                  </option>
                ))}
              </select>
            </div>

            {!linkModId && (
              <div>
                <label className="block text-xs text-zinc-400 mb-1">
                  Mod Name
                </label>
                <input
                  type="text"
                  value={linkModName}
                  onChange={(e) => setLinkModName(e.target.value)}
                  placeholder="e.g. RuneSchema, ModMenu, CustomLoot"
                  className="w-full bg-zinc-950 border border-zinc-800 rounded-lg px-3 py-2 text-xs text-zinc-100"
                />
              </div>
            )}

            <div>
              <label className="block text-xs text-zinc-400 mb-1">
                Tab name (optional)
              </label>
              <input
                type="text"
                value={linkLabel}
                onChange={(e) => setLinkLabel(e.target.value)}
                placeholder="e.g. ModMenu Debug Log"
                className="w-full bg-zinc-950 border border-zinc-800 rounded-lg px-3 py-2 text-xs text-zinc-100"
              />
            </div>

            <div>
              <label className="block text-xs text-zinc-400 mb-1">
                Log File or Log Folder Path
              </label>
              <div className="flex gap-2">
                <input
                  type="text"
                  required
                  value={linkPath}
                  onChange={(e) => setLinkPath(e.target.value)}
                  placeholder="Select a .log/.txt file or a folder containing mod logs"
                  className="flex-1 bg-zinc-950 border border-zinc-800 rounded-lg px-3 py-2 text-xs font-mono text-zinc-100"
                />
                <button
                  type="button"
                  onClick={() => handlePickLinkTarget(false)}
                  className="px-2.5 py-2 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-200 text-xs shrink-0"
                >
                  File
                </button>
                <button
                  type="button"
                  onClick={() => handlePickLinkTarget(true)}
                  className="px-2.5 py-2 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-200 text-xs shrink-0"
                >
                  Folder
                </button>
              </div>
            </div>

            <div>
              <label className="block text-xs text-zinc-400 mb-1">
                Notes (optional)
              </label>
              <input
                type="text"
                value={linkNotes}
                onChange={(e) => setLinkNotes(e.target.value)}
                placeholder="Short note about what this log tracks"
                className="w-full bg-zinc-950 border border-zinc-800 rounded-lg px-3 py-2 text-xs text-zinc-100"
              />
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setShowLinkModal(false)}
                className="px-4 py-2 rounded-lg text-xs text-zinc-300 hover:bg-zinc-800"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={!linkPath.trim()}
                className="px-4 py-2 rounded-lg text-xs font-semibold bg-amber-500 hover:bg-amber-400 text-zinc-950 disabled:opacity-40"
              >
                Link log
              </button>
            </div>
          </form>
        </TopModalDialog>
      )}

      <ContactAuthorModal
        target={contactTarget}
        onClose={() => setContactTarget(null)}
      />
    </div>
  );
}
