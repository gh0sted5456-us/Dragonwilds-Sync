import { FindMetadata, MatchButton } from "../components/FindMetadata";
import { useBulk, Pick, Selection } from "./Bulk";
import { useRemember } from "../lib/navigation";
import { InspectName, installedInfo } from "./Inspector";
import { useEffect, useRef, useState } from "react";
import { TopModalDialog } from "./TopModalDialog";
import { invoke } from "../lib/activity";
import { api } from "../lib/tauri";
import { confirm } from "./ConfirmationDialog";
import { ArchiveRestore, Trash2, ArrowUpCircle, ArrowUpDown, Fingerprint, ExternalLink, Bell, BellOff, BellRing, CheckCircle2, Copy, Check, X, Image as ImageIcon, MessageSquare, Package, Flag, Scale, PenLine, Sparkles } from "lucide-react";
import { buildModCommentsUrl, toggleFollowModBoard, useFollowedBoards } from "../lib/modBoards";
import { PackageModModal, type PackageModTarget } from "./PackageModModal";
import type { ModAuditTarget } from "./ModAuditView";
import { ReportModModal } from "./ReportModModal";
import type { ReportModContext } from "../lib/reportMod";
import {sourceFor,sourceEvent,diskKey,saveOrigin,type DiskSource} from "../lib/modOrigins";
import { buildOriginForPageFile, findFamilyMasterOrigin, matchFilesToLoadOrder, matchSingleModToMasterFiles, type FamilyMasterResolution, type LocalModRef } from "../lib/modFamilyMatcher";
import { buildSmartModGroups, findBundleCompanions, type SmartModInput } from "../lib/smartModGroups";
import { SmartModGroupList } from "./SmartModGroupList";
import { analyzeAndSortLoadOrder, type ModDependencyInfo } from "../lib/loadOrderSorter";
import { ModDependencyBadges } from "./ModDependencyBadges";
import { SortLoadOrderModal } from "./SortLoadOrderModal";
import {
  getRestoredArchiveInfo,
  isModAutoUpdateEnabled,
  setModAutoUpdate,
  useAutoUpdatePolicy,
  type AutoUpdatePolicy,
} from "../lib/autoUpdatePolicy";
import { AutoUpdatePolicyBar, ModArchivesModal, type ArchiveTarget } from "./ModArchivesModal";
import { StartupUpdatesModal, type StartupUpdateCandidate } from "./StartupUpdatesModal";
import { buildUpdateIgnoreKey, useIgnoredUpdates } from "../lib/ignoredUpdates";
import { isVerifiedSelfAuthor, resolveApiAuthorOwner, useVerifiedAuthor, type VerifiedAuthorIdentity } from "../lib/verifiedAuthor";
import { useAdvancedSettings } from "../lib/advancedSettings";
import { openLink } from "../lib/providerLinks";
import { authorFor, cachedSnapshot, snapshot } from "./SourceCard";
import { ensureModThumbnail, ModBannerBackdrop, ModThumbnail, useModThumbnails } from "./ModThumbnail";
import { useInstalledUpdates } from "./ModUpdates";
import { formatModTimestamp, type BundlePeer, type ModUpdate } from "../lib/modUpdates";
import { GitHubBadge, lookup as lookupGitHub, useGitHubUpdates } from "./GitHubUpdates";
import type { UpdateChoice } from "./UpdateDialog";
import type { ArchiveInspection } from "../types";
import { BundledMod } from "./BundledMod";
import { ArchiveDrop } from "./ArchiveDrop";
import { CoreFrameworksCard } from "./CoreFrameworksCard";
import { fileActions, MoreActions, useItemMenu } from "./ItemMenu";
import { GripVertical, Power, RefreshCw } from "lucide-react";
import { LoaderPill, LoaderPane, useModCategories, useModLayout, usePaneFilters } from "./ModCategories";
import { closestCenter, DndContext, type DragEndEvent, KeyboardSensor, PointerSensor, useSensor, useSensors } from "@dnd-kit/core";
import { arrayMove, SortableContext, sortableKeyboardCoordinates, useSortable, verticalListSortingStrategy } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";

type Mod=DiskSource & {githubTag?:string;providerUpdate?:ModUpdate;managedId?:string;managedProfile?:string;master?:boolean;stagedOnly?:boolean;project?:number;page?:string;identity?:ArchiveInspection["identity"];protected?:boolean;name:string;lane:string;version:string|null;path:string;enabled:boolean|null;linked:boolean;position?:number|null;installedAt?:string|null;archivedVersion?:{version?:string|null;archivedAt?:string|null;restoredAt?:string|null}|null;bundleId?:string|null;bundleName?:string|null;bundlePeers?:BundlePeer[]};
const button="inline-flex items-center gap-2 text-xs px-3 py-2 rounded-lg border border-white/10 text-zinc-200 hover:bg-white/5 disabled:opacity-50";
const categoryId=(m:Mod)=>m.path.toLowerCase().replace(/\.pak\.disabled$/,".pak");
const canMove=(m:Mod)=>m.position!=null&&!m.linked;

type PrintResult = {
  modName: string;
  lane: string;
  version: string | null;
  loading: boolean;
  error?: string;
  result?: {
    digest: string;
    files: number;
    identity?: string;
    mounts: string[];
    ids: number;
    modules: string[];
    paths: number;
  };
};

function InstalledRow({m,locked,compact,showThumbnails,category,toggle,busy,update,ignoreUpdate,fingerprint,matchVersion,packageMod,auditMod,reportMod,editOwnedMod,smartLinkFamilyMod,openArchives,autoUpdatePolicy,verifiedAuthor,depInfo,onOpenSort,remove,loadOrder,siblings,onToggleMods,onUninstallMods}:{
  update:()=>void;ignoreUpdate?:()=>void;fingerprint?:()=>void;matchVersion?:()=>void;packageMod?:()=>void;auditMod?:()=>void;reportMod?:()=>void;editOwnedMod?:(resolvedProject:number|null)=>void;smartLinkFamilyMod?:(master:FamilyMasterResolution)=>void;openArchives?:()=>void;autoUpdatePolicy:AutoUpdatePolicy;verifiedAuthor:VerifiedAuthorIdentity;depInfo?:ModDependencyInfo;onOpenSort?:()=>void;remove:()=>void;loadOrder:string[];siblings:LocalModRef[];onToggleMods:(mods:LocalModRef[],enabled:boolean)=>Promise<void>;onUninstallMods:(mods:LocalModRef[])=>Promise<void>;
  m:Mod;locked:boolean;compact:boolean;showThumbnails:boolean;category:React.ReactNode;toggle:()=>void;busy:boolean;
}){
  const itemMenu=useItemMenu();
  const followedBoards = useFollowedBoards();
  const {setNodeRef,attributes,listeners,transition,transform,isDragging}=useSortable({id:m.path,disabled:locked});
  const src=sourceFor(m);
  const thisKey = diskKey(m);
  const thisSibling = thisKey ? siblings.find((s) => s.key === thisKey) : undefined;
  const inheritedMaster = !src.project && !src.repo && !src.page && thisSibling
    ? findFamilyMasterOrigin({ currentMod: thisSibling, localMods: siblings })
    : null;
  const effectiveProject = src.project ?? inheritedMaster?.project ?? null;
  const author=authorFor(m) || inheritedMaster?.masterMod.author || "";
  const isSelfAuthor = isVerifiedSelfAuthor(author, verifiedAuthor.username, {
    nexusModId: effectiveProject && effectiveProject > 0 ? effectiveProject : null,
    identity: verifiedAuthor,
  });
  const apiOwner = resolveApiAuthorOwner(author, {
    nexusModId: effectiveProject && effectiveProject > 0 ? effectiveProject : null,
  });
  const apiOwnerNote =
    apiOwner && author && apiOwner.owner.toLowerCase() !== author.toLowerCase()
      ? ` (API owner: ${apiOwner.owner})`
      : "";
  const cachedImg = cachedSnapshot(
    src.repo
      ? { repo: src.repo, page: "", tag: src.saved?.tag }
      : effectiveProject
        ? { project: effectiveProject, file: src.file ?? undefined, page: "" }
        : src.saved
  )?.image;
  const directPage=effectiveProject && effectiveProject > 0
    ? "https://www.nexusmods.com/runescapedragonwilds/mods/" + effectiveProject
    : src.repo
      ? "https://github.com/" + src.repo
      : src.page;
  const boardInfo = buildModCommentsUrl({
    nexusModId: effectiveProject && effectiveProject > 0 ? effectiveProject : null,
    githubRepo: src.repo || null,
    pageUrl: directPage || null,
  });
  const followingBoard = Boolean(boardInfo && followedBoards.some((b) => b.id === boardInfo.id));
  const hasUpdate=Boolean(m.githubTag||m.providerUpdate);
  const announcedVer = m.providerUpdate?.file.version || m.githubTag;
  const canMatchVersion = Boolean(announcedVer || src.project || src.repo);
  const restoredArchive = getRestoredArchiveInfo(autoUpdatePolicy, m.path, m.archivedVersion);
  const autoKeepUpdated = isModAutoUpdateEnabled(autoUpdatePolicy, "installed", m.path, m.archivedVersion);
  const isAdvancedRow = useAdvancedSettings().uiMode === "advanced";
  return <div ref={setNodeRef} {...itemMenu(m.name, [
    (!m.linked || !!m.managedId) && {label:m.enabled?"Disable":"Enable", icon:Power, disabled:busy, run:toggle},
    inheritedMaster && !!smartLinkFamilyMod && {
      label: `Smart link to ${inheritedMaster.masterMod.name}`,
      icon: Sparkles,
      disabled: busy,
      run: () => smartLinkFamilyMod(inheritedMaster),
    },
    isSelfAuthor && !!editOwnedMod && {label:"Edit Mod", icon:PenLine, run:()=>editOwnedMod(effectiveProject)},
    !m.linked && !m.managedId && !m.protected && {label:"Check / Update",icon:RefreshCw,disabled:busy,run:update},
    !m.protected && {
      label: autoKeepUpdated ? "✓ Always keep updated" : "Always keep updated",
      icon: RefreshCw,
      run: () => setModAutoUpdate(m.path, !autoKeepUpdated),
    },
    !m.protected && !!openArchives && {
      label: restoredArchive
        ? `Version Archives (Restored v${restoredArchive.version})…`
        : "Version Archives / Revert…",
      icon: ArchiveRestore,
      run: openArchives,
    },
    canMatchVersion && !!matchVersion && {
      label: announcedVer
        ? `Override local version (→ ${announcedVer})`
        : "Override local version",
      icon: CheckCircle2,
      disabled: busy,
      run: matchVersion,
    },
    hasUpdate && !!ignoreUpdate && {label:"Ignore this update",icon:BellOff,run:ignoreUpdate},
    !!directPage && {label:"Open mod page",icon:ExternalLink,dividerBefore:true,run:()=>void openLink(directPage)},
    !!boardInfo && {label:"Comments / Posts",icon:MessageSquare,dividerBefore:!directPage,run:()=>void openLink(boardInfo.postsUrl)},
    !!boardInfo && {
      label: followingBoard ? "Unfollow mod board" : "Follow mod board",
      icon: followingBoard ? BellOff : Bell,
      run: () => {
        toggleFollowModBoard({
          ...boardInfo,
          name: m.name,
          author: author || null,
          isOwnMod: isSelfAuthor,
        });
      },
    },
    ...([
      showThumbnails && !!(effectiveProject || cachedImg) && {
        label: "Refresh thumbnail",
        icon: ImageIcon,
        disabled: busy,
        run: () => void ensureModThumbnail(m.path, effectiveProject ?? null, cachedImg ?? null, true),
      },
      !!fingerprint && {label:"Fingerprint",icon:Fingerprint,disabled:busy,run:fingerprint},
      !m.protected && !!packageMod && {label:"Package mod…",icon:Package,disabled:busy,run:packageMod},
      !m.protected && !!auditMod && {label:"Audit mod…",icon:Scale,disabled:busy,run:auditMod},
      !m.protected && !!reportMod && {label:"Report mod…",icon:Flag,run:reportMod},
    ].filter((a): a is import("./ItemMenu").ItemAction => !!a).map((a, idx) => idx === 0 ? { ...a, dividerBefore: true } : a)),
    ...fileActions(m.path).map((a, idx) => idx === 0 ? { ...a, dividerBefore: true } : a),
    (!m.linked || !!m.managedId) && !m.master && !m.protected && {label:"Uninstall",danger:true,dividerBefore:true,icon:Trash2,disabled:busy,run:remove},
  ])} style={{transform:CSS.Transform.toString(transform),transition}}
    className={"group relative isolate overflow-hidden flex items-center gap-2 px-2.5 py-2.5 transition-colors [&>*:not([data-banner-bg])]:relative [&>*:not([data-banner-bg])]:z-[1] "+(isDragging?"z-10 bg-zinc-800":restoredArchive?"bg-orange-500/[.10] ring-1 ring-inset ring-orange-400/55 hover:bg-orange-500/[.14]":hasUpdate?"bg-amber-400/[.06] ring-1 ring-inset ring-amber-400/40 hover:bg-amber-400/[.09]":"hover:bg-white/[.03]")}>
    <ModBannerBackdrop modPath={m.path} project={effectiveProject} imageUrl={cachedImg ?? null} variant="row" warm={hasUpdate} />
    <button type="button" {...attributes} {...listeners} disabled={locked}
      title={locked?"Reorder listed, unlinked mods in unfiltered Load order":"Drag to move or press Space and use the arrow keys"}
      aria-label={"Move "+m.name} className="p-1 shrink-0 touch-none cursor-grab text-zinc-400 disabled:cursor-default disabled:text-zinc-700"><GripVertical size={15}/></button>
    <Pick id={m.path} name={m.name}/>
    {showThumbnails && <ModThumbnail modPath={m.path} project={effectiveProject} imageUrl={cachedImg ?? null} alt={m.name}/>}
    <BundledMod lane={m.lane} folder={m.path}/>
    <div className="flex-1 min-w-0 flex flex-wrap items-center gap-x-2 gap-y-1">
      <InspectName info={installedInfo(m)} style={restoredArchive ? "text-orange-200 font-medium" : "text-zinc-100"} loadOrder={loadOrder} siblings={siblings} onToggleMods={onToggleMods} onUninstallMods={onUninstallMods}/>
      {restoredArchive && (
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            openArchives?.();
          }}
          title={`Restored archived version v${restoredArchive.version}${restoredArchive.restoredAt ? ` on ${formatModTimestamp(restoredArchive.restoredAt)}` : ""} · Click to manage archives or update to latest`}
          className="inline-flex items-center gap-1 rounded-md border border-orange-400/50 bg-orange-500/20 hover:bg-orange-500/30 px-1.5 py-0.5 text-[10px] font-semibold text-orange-200 transition-colors shrink-0"
        >
          <ArchiveRestore size={10} />
          Archived · v{restoredArchive.version.replace(/^v/i, "")}
        </button>
      )}
      {isAdvancedRow && autoKeepUpdated && !restoredArchive && (
        <span
          title="Always Keep Updated is enabled for this mod"
          className="inline-flex items-center gap-0.5 rounded-md border border-emerald-400/30 bg-emerald-500/10 px-1.5 py-0.5 text-[9.5px] font-medium text-emerald-300 shrink-0"
        >
          <RefreshCw size={9} />
          Auto
        </span>
      )}
      {isAdvancedRow && (
        <ModDependencyBadges modName={m.name} info={depInfo} onOpenSort={onOpenSort} />
      )}
      {author&&<span className={"inline-flex items-center gap-1 text-[10px] max-w-[175px] "+(isSelfAuthor?"text-emerald-300/90 font-medium":"text-zinc-400/90")} title={"By: "+author+apiOwnerNote+(isSelfAuthor?" · Verified mod author (your Nexus Mods API account)":directPage?" · Linked source":"")}><span className="truncate">By: {author}</span><Fingerprint size={11} className={"shrink-0 "+(isSelfAuthor?"text-emerald-400/90":directPage?"text-amber-300/80":"text-zinc-500/80")}/></span>}
      {m.version&&<span className="text-zinc-500 truncate">{m.version}</span>}
      {m.providerUpdate&&<button type="button" onClick={e=>{e.stopPropagation();update()}} disabled={busy}
        title={[m.providerUpdate.file.name, m.providerUpdate.project>0?"Nexus Mods":"CurseForge", m.providerUpdate.file.uploadedAt ? `Updated ${formatModTimestamp(m.providerUpdate.file.uploadedAt)}` : null, m.installedAt ? `Installed ${formatModTimestamp(m.installedAt)}` : null].filter(Boolean).join(" · ")}
        className="inline-flex items-center gap-1 rounded-md border border-amber-300/35 bg-amber-400/15 px-1.5 py-0.5 text-[10px] font-medium text-amber-200 hover:bg-amber-400/25 disabled:opacity-50">
        <ArrowUpCircle size={11}/>Update · {m.providerUpdate.file.version}
      </button>}
      <GitHubBadge tag={m.githubTag} choose={update} disabled={busy}/>
      {m.managedId&&<span className="text-xs text-zinc-400">{m.stagedOnly?"Staged only":"Profile"}</span>}
      {category}
    </div>
    {!compact&&<LoaderPill lane={m.lane}/>}
    {isAdvancedRow && boardInfo && (
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          void openLink(boardInfo.postsUrl);
        }}
        title={
          followingBoard
            ? `Open ${m.name} comments / posts (Following board)`
            : `Open ${m.name} comments / posts`
        }
        aria-label={`Comments for ${m.name}`}
        className={`relative p-1.5 rounded-md transition-colors shrink-0 ${
          followingBoard
            ? "text-amber-300 hover:bg-amber-400/15"
            : "text-zinc-500 hover:text-zinc-200 hover:bg-white/[.07]"
        }`}
      >
        <MessageSquare size={14} />
        {followingBoard && (
          <span className="absolute top-1 right-1 w-1.5 h-1.5 rounded-full bg-amber-400" />
        )}
      </button>
    )}
    <span title={m.enabled==null?"Unlisted":m.enabled?"Enabled":"Disabled"}
      className="inline-flex gap-1.5 items-center text-zinc-400">
      <span className={"h-1.5 w-1.5 rounded-full "+(m.enabled?"bg-emerald-300/80":"bg-zinc-500")}/>
      <span className={compact?"sr-only":""}>{m.enabled==null?"Unlisted":m.enabled?"Enabled":"Disabled"}</span>
    </span>
    {m.linked&&!m.managedId?<span className="text-zinc-500 w-16 text-center" title="Manage this junction from its source profile">Linked</span>:
      <button className={button+" min-w-16 justify-center"} disabled={busy} onClick={toggle}>{m.enabled?"Disable":"Enable"}</button>}
    <MoreActions name={m.name}/>
  </div>
}

function InstalledList({items,compact,showThumbnails,locked,categories,busy,toggle,move,update,ignoreUpdate,fingerprint,matchVersion,packageMod,auditMod,reportMod,editOwnedMod,smartLinkFamilyMod,openArchives,autoUpdatePolicy,verifiedAuthor,depMap,onOpenSort,remove,loadOrder,siblings,onToggleMods,onUninstallMods}:{
  update:(m:Mod)=>void;ignoreUpdate:(m:Mod)=>void;fingerprint?:(m:Mod)=>void;matchVersion?:(m:Mod)=>void;packageMod?:(m:Mod)=>void;auditMod?:(m:Mod)=>void;reportMod?:(m:Mod)=>void;editOwnedMod?:(m:Mod,resolvedProject:number|null)=>void;smartLinkFamilyMod?:(m:Mod,master:FamilyMasterResolution)=>void;openArchives:(m:Mod)=>void;autoUpdatePolicy:AutoUpdatePolicy;verifiedAuthor:VerifiedAuthorIdentity;depMap:Map<string,ModDependencyInfo>;onOpenSort:()=>void;remove:(m:Mod)=>void;loadOrder:string[];siblings:LocalModRef[];onToggleMods:(mods:LocalModRef[],enabled:boolean)=>Promise<void>;onUninstallMods:(mods:LocalModRef[])=>Promise<void>;
  items:Mod[];compact:boolean;showThumbnails:boolean;locked:boolean;categories:ReturnType<typeof useModCategories>;busy:boolean;
  toggle:(m:Mod)=>void; move:(lane:string,before:string[],after:string[])=>void;
}){
  const sensors=useSensors(useSensor(PointerSensor,{activationConstraint:{distance:5}}),useSensor(KeyboardSensor,{coordinateGetter:sortableKeyboardCoordinates}));
  const movable=items.filter(canMove);
  const laneSizes=new Map<string,number>();
  for (const item of movable) laneSizes.set(item.lane,(laneSizes.get(item.lane)??0)+1);
  function finish({active,over}:DragEndEvent){
    if(locked||!over||active.id===over.id)return;
    const from=movable.find(m=>m.path===active.id);
    if(!from)return;
    const before=movable.filter(m=>m.lane===from.lane).map(m=>m.path);
    if(!before.includes(String(over.id)))return;
    move(from.lane,before,arrayMove(before,before.indexOf(from.path),before.indexOf(String(over.id))));
  }
  return <DndContext collisionDetection={closestCenter} sensors={sensors} onDragEnd={finish}>
    <SortableContext items={movable.map(m=>m.path)} strategy={verticalListSortingStrategy}>
      <div className="rounded-xl border border-white/10 divide-y divide-white/5 bg-zinc-950/40 overflow-hidden">
        {items.map(m=><InstalledRow key={m.path} m={m} busy={busy} update={()=>update(m)} ignoreUpdate={(m.providerUpdate||m.githubTag)?()=>ignoreUpdate(m):undefined} fingerprint={fingerprint?()=>fingerprint(m):undefined} matchVersion={matchVersion?()=>matchVersion(m):undefined} packageMod={packageMod?()=>packageMod(m):undefined} auditMod={auditMod?()=>auditMod(m):undefined} reportMod={reportMod?()=>reportMod(m):undefined} editOwnedMod={editOwnedMod?(resolvedProject)=>editOwnedMod(m,resolvedProject):undefined} smartLinkFamilyMod={smartLinkFamilyMod?(master)=>smartLinkFamilyMod(m,master):undefined} openArchives={()=>openArchives(m)} autoUpdatePolicy={autoUpdatePolicy} verifiedAuthor={verifiedAuthor} depInfo={depMap.get(m.path)} onOpenSort={onOpenSort} remove={()=>remove(m)} compact={compact} showThumbnails={showThumbnails} loadOrder={loadOrder} siblings={siblings} onToggleMods={onToggleMods} onUninstallMods={onUninstallMods}
          category={categories.picker(categoryId(m),m.name)} toggle={()=>toggle(m)}
          locked={locked||!canMove(m)||(laneSizes.get(m.lane)??0)<2}/>)}
      </div>
    </SortableContext>
  </DndContext>
}

export function InstalledMods({root,platform="steam",revision,browse,exit,chooseUpdate,onQueueAutoUpdates,changed,onAudit,onEditOwnedMod,onOpenRsSaves}:{chooseUpdate:(item:UpdateChoice)=>void;onQueueAutoUpdates?:(updates:ModUpdate[],startNow?:boolean)=>void;changed:()=>void;root?:string;platform?:import("../types").GamePlatform;revision:number;browse:()=>void;exit:()=>void;onAudit?:(target:ModAuditTarget)=>void;onEditOwnedMod?:(target:import("../types").EditOwnedModTarget)=>void;onOpenRsSaves?:()=>void}){
  const categories=useModCategories(false,"installed");
  const ue=usePaneFilters("installed","UE4SS",categories.shared);
  const rs=usePaneFilters("installed","RuneSchema",categories.shared);
  const layout=useModLayout();
  const thumbnails=useModThumbnails();
  const [mods,setMods]=useState<Mod[]>([]);
  const [busy,setBusy]=useState(false);
  const [notice,setNotice]=useState("");
  const [search,setSearch]=useRemember("installed.search","");
  const [tick,rescan]=useState(0);
  const [matching,setMatching]=useState(false);
  const [sortModalOpen,setSortModalOpen]=useState(false);
  const [archiveTarget,setArchiveTarget]=useState<ArchiveTarget|null>(null);
  const [startupModalOpen,setStartupModalOpen]=useState(false);
  const [startupCandidates,setStartupCandidates]=useState<StartupUpdateCandidate[]>([]);
  const startupHandledRef=useRef(false);
  const autoQueuedKeysRef=useRef(new Set<string>());
  const autoUpdatePolicy=useAutoUpdatePolicy();
  const [printModal,setPrintModal]=useState<PrintResult|null>(null);
  const [packageTarget,setPackageTarget]=useState<PackageModTarget|null>(null);
  const [reportTarget,setReportTarget]=useState<ReportModContext|null>(null);
  const [copiedDigest,setCopiedDigest]=useState(false);
  const verifiedAuthor = useVerifiedAuthor();
  const advanced = useAdvancedSettings();
  useEffect(()=>setMods([]),[root]);
  useEffect(()=>{
    let live=true;
    setBusy(true);setNotice("");
    invoke<Mod[]>("installed_mods").then(rows=>{if(live)setMods(rows)}).catch(e=>{if(live){setMods([]);setNotice(String(e))}}).finally(()=>{if(live)setBusy(false)});
    return ()=>{live=false};
  },[root,tick,revision]);
  const ignoredStore = useIgnoredUpdates();
  async function matchVersionToOnline(m: Mod) {
    setBusy(true);
    setNotice("");
    try {
      const src = sourceFor(m);
      const pu = providerUpdates.all.get(m.path);
      const gh = github.found.get(m.path);
      let announcedVersion = pu?.file.version || gh || "";
      let sourcePayload: { project: number; file?: number | null } | null = pu
        ? { project: pu.project, file: pu.file.fileId }
        : src.project
          ? { project: src.project, file: src.file ?? null }
          : null;
      if (!announcedVersion && src.project) {
        const detail = await api.getNexusModDetail(src.project);
        const primary = detail.files.find((f) => f.primary) ?? detail.files[0];
        announcedVersion = primary?.version || detail.version || "";
        if (primary && !sourcePayload?.file) {
          sourcePayload = { project: src.project, file: primary.fileId };
        }
      } else if (!announcedVersion && src.repo) {
        const res = await lookupGitHub(src.repo, false);
        announcedVersion = res.release?.tag_name || "";
      }
      if (!announcedVersion) {
        setNotice(`No announced online version found for ${m.name}. Link its source first.`);
        return;
      }
      const res = await api.matchModVersion(
        m.managedId || m.path,
        announcedVersion,
        Boolean(m.managedId),
        sourcePayload
      );
      const key = diskKey(m);
      if (key && src.saved) {
        saveOrigin(key, {
          ...src.saved,
          version: res.version,
          file: sourcePayload?.file ?? src.saved.file,
        });
      }
      const updatedList = res.updatedFiles.length
        ? ` (${res.updatedFiles.join(", ")})`
        : "";
      setNotice(`Matched ${m.name} version to ${res.version}${updatedList}.`);
      rescan((n) => n + 1);
      if (m.managedId) changed();
    } catch (e) {
      setNotice(String(e));
    } finally {
      setBusy(false);
    }
  }
  async function runFingerprint(m: Mod) {
    setCopiedDigest(false);
    setPrintModal({
      modName: m.name,
      lane: m.lane,
      version: m.version,
      loading: true,
    });
    try {
      const res = m.managedId
        ? await invoke<NonNullable<PrintResult["result"]>>("fingerprint_mod", {
            modId: m.managedId,
          })
        : await api.fingerprintInstalledMod(m.path, m.name, m.lane, m.version);
      setPrintModal({
        modName: m.name,
        lane: m.lane,
        version: m.version,
        loading: false,
        result: res,
      });
    } catch (e) {
      setPrintModal({
        modName: m.name,
        lane: m.lane,
        version: m.version,
        loading: false,
        error: String(e),
      });
    }
  }
  function update(m:Mod){
    const {identity,id:sourceKey,project,page}=sourceFor(m);
    const pu = providerUpdates.all.get(m.path);
    const gh = github.found.get(m.path);
    const ignoreKey = pu
      ? providerUpdates.ignoreKeyFor(m.path, pu)
      : gh
        ? buildUpdateIgnoreKey(m.path, "github", gh)
        : undefined;
    const ignoreLabel = pu ? pu.file.version : gh || undefined;
    const canMatch = advanced.allowVersionOverride && Boolean(pu || gh || project || identity?.githubRepo);
    chooseUpdate({
      sourceKey,
      identity,
      id: m.path,
      name: m.name,
      page,
      project,
      installedVersion: m.version || identity?.version || null,
      installedAt: m.installedAt || null,
      latestVersion: pu?.file.version || gh || null,
      latestUploadedAt: pu?.file.uploadedAt || null,
      ignoreKey,
      ignoreLabel,
      matchVersion: canMatch ? ignoreLabel : undefined,
      onMatchVersion: canMatch ? () => matchVersionToOnline(m) : undefined,
    });
  }
  function ignoreModUpdate(m:Mod){
    const pu = providerUpdates.all.get(m.path);
    if (pu) {
      providerUpdates.ignore(m.path, pu);
      setNotice(`Ignored update ${pu.file.version} for ${m.name}.`);
      return;
    }
    const gh = github.found.get(m.path);
    if (gh) {
      ignoredStore.setIgnored(buildUpdateIgnoreKey(m.path, "github", gh), true);
      setNotice(`Ignored GitHub update ${gh} for ${m.name}.`);
    }
  }
  function toSmartInput(m: Mod): SmartModInput<Mod> {
    const s = sourceFor(m);
    const snap = s.project
      ? cachedSnapshot({ project: s.project, file: s.file ?? undefined, page: "" })
      : undefined;
    return {
      id: m.path,
      key: diskKey(m) || m.path,
      name: m.name,
      folderName: m.path.split(/[\\/]/).pop() || m.name,
      lane: m.lane,
      path: m.path,
      enabled: m.enabled,
      protected: m.protected,
      linked: m.linked && !m.managedId,
      master: m.master,
      author: authorFor(m) || null,
      version: m.version,
      project: s.project ?? null,
      fileId: s.file ?? null,
      archiveName: m.receipt?.archive || null,
      bundleId: m.bundleId ?? null,
      bundleName: m.bundleName ?? null,
      bundlePeerPaths: m.bundlePeers?.map((p) => p.path),
      hasUpdate: Boolean(m.githubTag || m.providerUpdate),
      masterTitle: snap?.title ?? null,
      raw: m,
    };
  }

  async function removeBundleItems(targets: Mod[], title: string) {
    const summary = targets
      .map((t) => `• [${t.lane}] ${t.name}\n  ${t.path}`)
      .join("\n");
    if (
      !(await confirm(
        `Cleanly uninstall all ${targets.length} parts of “${title}” (no stranded files, loader entries, or companion PAKs left behind)?\n\n${summary}`,
        {
          title: `Uninstall ${targets.length} linked parts`,
          kind: "warning",
          okLabel: `Uninstall all (${targets.length})`,
        }
      ))
    ) {
      return;
    }
    setBusy(true);
    setNotice("");
    try {
      const managed = targets.filter((t) => t.managedId && t.managedProfile);
      const directPaths = targets
        .filter((t) => !t.managedId)
        .map((t) => t.path);
      for (const t of managed) {
        await invoke("remove_profile_mod", {
          profileId: t.managedProfile,
          modId: t.managedId,
        });
      }
      if (directPaths.length > 0) {
        await invoke("uninstall_installed_bundle", { paths: directPaths });
      }
      setNotice(`Cleanly uninstalled all ${targets.length} parts of “${title}”.`);
      changed();
      rescan((n) => n + 1);
    } catch (e) {
      setNotice(String(e));
      setBusy(false);
    }
  }

  async function remove(m:Mod){
    const allInputs = mods.map(toSmartInput);
    const selfInput = allInputs.find((x) => x.id === m.path);
    const companions = selfInput
      ? findBundleCompanions(selfInput, allInputs).map((c) => c.raw)
      : [];
    if (companions.length > 0) {
      await removeBundleItems([m, ...companions], m.bundleName || m.name);
      return;
    }
    if(!await confirm(m.managedId?"Remove "+m.name+" from the deployed profile? Its staging folder is removed if no other profile uses it.":"Remove "+m.name+" and its settings from the game folder? This also removes its loader entry or matching PAK files.\n\n"+m.path,
      {title:"Uninstall mod",kind:"warning",okLabel:"Uninstall"}))return;
    setBusy(true);setNotice("");
    try{
      if(m.managedId)await invoke("remove_profile_mod",{profileId:m.managedProfile,modId:m.managedId});
      else await invoke("uninstall_installed",{path:m.path});
      changed()
    }
    catch(e){setNotice(String(e));setBusy(false)}
  }
  async function toggle(m:Mod){
    setBusy(true);setNotice("");
    try{
      if(m.managedId){
        await invoke("set_profile_mod_enabled",{profileId:m.managedProfile,modId:m.managedId,enabled:!m.enabled});
        changed();
      }else{
        await invoke("toggle_installed",{path:m.path,enabled:!m.enabled});
        rescan(n=>n+1)
      }
    }
    catch(e){setNotice(String(e));setBusy(false)}
  }
  async function move(lane:string,before:string[],after:string[]){
    setBusy(true);setNotice("");
    try{
      await invoke("reorder_installed",{lane,before,after});
      rescan(n=>n+1);
    }catch(e){setNotice(String(e));setBusy(false)}
  }
  const term=search.trim().toLowerCase();
  useEffect(()=>{const refresh=()=>setMods(rows=>rows.slice());window.addEventListener(sourceEvent,refresh);return ()=>window.removeEventListener(sourceEvent,refresh)},[]);
  const github=useGitHubUpdates(mods.filter(m=>!m.linked&&!m.managedId&&!m.protected).map(m=>({id:m.path,name:m.name,identity:sourceFor(m).identity})),"profiles",tick);
  const providerUpdates=useInstalledUpdates(mods,tick);

  // Startup Confirmation + Live Auto-Update Feed into Download Queue for Installed Mods
  useEffect(() => {
    if (!onQueueAutoUpdates || providerUpdates.updates.size === 0) return;
    const optedIn: Array<{ mod: Mod; update: ModUpdate }> = [];
    for (const m of mods) {
      const pu = providerUpdates.updates.get(m.path);
      if (!pu) continue;
      if (isModAutoUpdateEnabled(autoUpdatePolicy, "installed", m.path, m.archivedVersion)) {
        optedIn.push({ mod: m, update: pu });
      }
    }
    if (!optedIn.length) return;

    if (!startupHandledRef.current) {
      startupHandledRef.current = true;
      setStartupCandidates(
        optedIn.map(({ mod, update }) => ({
          key: `installed:${mod.path}:${update.project}:${update.file.fileId}`,
          update,
          autoUpdateEnabled: true,
        }))
      );
      setStartupModalOpen(true);
      return;
    }

    const fresh: ModUpdate[] = [];
    for (const { mod, update } of optedIn) {
      const sig = `${mod.path}:${update.project}:${update.file.fileId}`;
      if (!autoQueuedKeysRef.current.has(sig)) {
        autoQueuedKeysRef.current.add(sig);
        fresh.push(update);
      }
    }
    if (fresh.length > 0) {
      onQueueAutoUpdates(fresh, true);
    }
  }, [mods, providerUpdates.updates, autoUpdatePolicy, onQueueAutoUpdates]);
  const loadOrder=Array.from(new Set(mods.flatMap(m=>[
    m.name,
    m.path.split(/[\\/]/).pop()||"",
    m.identity?.modId||"",
    m.lane,
  ]).filter(Boolean)));
  const siblings: LocalModRef[] = mods.flatMap((m) => {
    const key = diskKey(m);
    if (!key) return [];
    const s = sourceFor(m);
    return [{
      key,
      name: m.name,
      folderName: m.path.split(/[\\/]/).pop() || m.name,
      path: m.path,
      managedId: m.managedId,
      managedProfile: m.managedProfile,
      enabled: m.enabled,
      receiptArchive: m.receipt?.archive,
      author: authorFor(m) || undefined,
      version: m.version,
      linkedProject: s.project ?? null,
      linkedFileId: s.file ?? null,
    }];
  });
  const smartLinkableFamilyMods = mods
    .map((m) => {
      const s = sourceFor(m);
      if (s.project || s.repo || s.page) return null;
      const key = diskKey(m);
      const ref = key ? siblings.find((x) => x.key === key) : undefined;
      if (!ref) return null;
      const master = findFamilyMasterOrigin({ currentMod: ref, localMods: siblings });
      return master ? { mod: m, ref, master } : null;
    })
    .filter((entry): entry is { mod: Mod; ref: LocalModRef; master: FamilyMasterResolution } => Boolean(entry));

  async function smartLinkSingleFamilyMod(m: Mod, master: FamilyMasterResolution) {
    const key = diskKey(m);
    if (!key) return;
    setBusy(true);
    setNotice("");
    try {
      const basePage =
        master.project > 0
          ? `https://www.nexusmods.com/runescapedragonwilds/mods/${master.project}`
          : "";
      const detail = await snapshot({ project: master.project, page: basePage }, false).catch(() => undefined);
      const cleanBase = detail?.page ? detail.page.split("?")[0].split("/files")[0] : basePage;
      const ref = siblings.find((s) => s.key === key);
      const matched =
        ref && detail?.files?.length
          ? matchSingleModToMasterFiles({
              mod: ref,
              project: master.project,
              pageTitle: detail.title || master.masterMod.name,
              pageAuthor: detail.author || master.masterMod.author,
              files: detail.files,
              localMods: siblings,
            })
          : null;
      const next = matched
        ? buildOriginForPageFile({
            project: master.project,
            basePageUrl: cleanBase,
            file: matched.file,
            fallbackVersion: m.version,
          })
        : {
            project: master.project,
            page: cleanBase,
            version: m.version || detail?.fileVersion || undefined,
          };
      saveOrigin(key, next);
      setNotice(
        matched
          ? `Smart-linked “${m.name}” → ${matched.file.name} (#${matched.file.fileId}) on ${detail?.title || master.masterMod.name}.`
          : `Linked “${m.name}” to master mod ${detail?.title || master.masterMod.name}.`
      );
      rescan((n) => n + 1);
    } catch (e) {
      setNotice(String(e));
    } finally {
      setBusy(false);
    }
  }

  async function smartLinkAllInstalledFamilies() {
    if (!smartLinkableFamilyMods.length) return;
    setBusy(true);
    setNotice("");
    try {
      const byProject = new Map<number, typeof smartLinkableFamilyMods>();
      for (const entry of smartLinkableFamilyMods) {
        const list = byProject.get(entry.master.project) ?? [];
        list.push(entry);
        byProject.set(entry.master.project, list);
      }
      let linkedCount = 0;
      let fileMatchedCount = 0;
      for (const [project, entries] of byProject.entries()) {
        const basePage =
          project > 0 ? `https://www.nexusmods.com/runescapedragonwilds/mods/${project}` : "";
        const detail = await snapshot({ project, page: basePage }, false).catch(() => undefined);
        const cleanBase = detail?.page ? detail.page.split("?")[0].split("/files")[0] : basePage;
        const analysis =
          detail?.files?.length
            ? matchFilesToLoadOrder({
                project,
                pageTitle: detail.title || entries[0].master.masterMod.name,
                pageAuthor: detail.author || entries[0].master.masterMod.author,
                files: detail.files,
                localMods: siblings,
              })
            : null;
        for (const { mod, ref } of entries) {
          const fileMatch =
            analysis?.matches.find((x) => x.localMod?.key === ref.key)?.file ??
            (detail?.files?.length
              ? matchSingleModToMasterFiles({
                  mod: ref,
                  project,
                  pageTitle: detail.title || entries[0].master.masterMod.name,
                  pageAuthor: detail.author || entries[0].master.masterMod.author,
                  files: detail.files,
                  localMods: siblings,
                })?.file
              : undefined);
          const next = fileMatch
            ? buildOriginForPageFile({
                project,
                basePageUrl: cleanBase,
                file: fileMatch,
                fallbackVersion: mod.version,
              })
            : {
                project,
                page: cleanBase,
                version: mod.version || detail?.fileVersion || undefined,
              };
          saveOrigin(ref.key, next);
          linkedCount++;
          if (fileMatch) fileMatchedCount++;
        }
      }
      setNotice(
        `Smart-linked ${linkedCount} family mod${linkedCount === 1 ? "" : "s"}` +
          (fileMatchedCount > 0
            ? ` (${fileMatchedCount} matched to their exact file downloads).`
            : " to their master mod pages.")
      );
      rescan((n) => n + 1);
    } catch (e) {
      setNotice(String(e));
    } finally {
      setBusy(false);
    }
  }
  async function toggleFamilyMods(targets: LocalModRef[], enabled: boolean) {
    setBusy(true);
    setNotice("");
    let touchedManaged = false;
    try {
      for (const t of targets) {
        if (t.managedId && t.managedProfile) {
          await invoke("set_profile_mod_enabled", { profileId: t.managedProfile, modId: t.managedId, enabled });
          touchedManaged = true;
        } else if (t.path) {
          await invoke("toggle_installed", { path: t.path, enabled });
        }
      }
      setNotice(`${enabled ? "Enabled" : "Disabled"} ${targets.length} companion folder${targets.length === 1 ? "" : "s"}.`);
      if (touchedManaged) changed();
      rescan((n) => n + 1);
    } catch (e) {
      setNotice(String(e));
    } finally {
      setBusy(false);
    }
  }
  async function uninstallFamilyMods(targets: LocalModRef[]) {
    const listText = targets.map((t) => `• ${t.name}${t.path ? `\n  ${t.path}` : ""}`).join("\n");
    if (
      !(await confirm(
        `Cleanly uninstall all ${targets.length} bundled folders for this mod?\n\n${listText}`,
        { title: `Uninstall ${targets.length} bundled folders?`, kind: "warning", okLabel: `Uninstall all (${targets.length})` }
      ))
    ) {
      return;
    }
    setBusy(true);
    setNotice("");
    try {
      for (const t of targets) {
        if (t.managedId && t.managedProfile) {
          await invoke("remove_profile_mod", { profileId: t.managedProfile, modId: t.managedId });
        } else if (t.path) {
          await invoke("uninstall_installed", { path: t.path });
        }
      }
      setNotice(`Cleanly uninstalled ${targets.length} bundled mod folder${targets.length === 1 ? "" : "s"}.`);
      changed();
      rescan((n) => n + 1);
    } catch (e) {
      setNotice(String(e));
    } finally {
      setBusy(false);
    }
  }
  const githubIgnoredKeys: string[] = [];
  const all=mods.map(m=>{
    const rawGh = github.found.get(m.path);
    const ghKey = rawGh ? buildUpdateIgnoreKey(m.path, "github", rawGh) : "";
    const ghIgnored = Boolean(ghKey && ignoredStore.isIgnored(ghKey));
    if (ghIgnored) githubIgnoredKeys.push(ghKey);
    return {...m,githubTag:ghIgnored?undefined:rawGh,providerUpdate:providerUpdates.updates.get(m.path)};
  });
  const totalIgnoredUpdates = providerUpdates.ignoredCount + githubIgnoredKeys.length;
  const fields=(m:Mod)=>[m.name,m.lane,authorFor(m)||"",categories.category(categoryId(m))].join(" ");
  const info=(m:Mod)=>({...m,id:categoryId(m)});
  const other=all.filter(m=>!["UE4SS","RuneSchema"].includes(m.lane));
  const lanes=[{lane:"UE4SS",filter:ue},{lane:"RuneSchema",filter:rs}].map(({lane,filter})=>({
    lane,filter,rows:filter.organize(all.filter(m=>m.lane===lane&&filter.matches(fields(m))),info)
  }));
  const visible=layout.split?[...lanes.flatMap(p=>p.rows),...other]:categories.organize(all.filter(m=>fields(m).toLowerCase().includes(term)),info);
  const bulk=useBulk(visible.filter(m=>!m.linked&&!m.managedId&&!m.master&&!m.protected)
    .map(m=>({id:m.path,name:m.name,enabled:m.enabled})),busy,async(ids,enabled)=>{
      if(busy)throw Error("Game folder is busy.");
      setBusy(true);
      let done=0;
      try{
        for(const path of ids){await invoke("toggle_installed",{path,enabled});done++}
      }catch(e){throw Error("Changed "+done+" of "+ids.length+" mods. "+String(e))}
      finally{rescan(n=>n+1)}
    },"the game folder");
  function list(items:Mod[],compact=false,manual=categories.manual&&!term){
    return <Selection.Provider value={bulk.mode}><InstalledList items={items} compact={compact} showThumbnails={thumbnails.enabled} categories={categories} busy={busy} toggle={toggle} move={move} update={update} ignoreUpdate={ignoreModUpdate} fingerprint={advanced.showFingerprintTools?runFingerprint:undefined} matchVersion={advanced.allowVersionOverride?matchVersionToOnline:undefined} packageMod={advanced.showModAuthorTools?(m)=>setPackageTarget({sourcePath:m.path,modName:m.name,lane:m.lane,version:m.version,author:authorFor(m)||null}):undefined} auditMod={advanced.showModAuthorTools && onAudit?(m)=>{
      const s = sourceFor(m);
      onAudit({
        path: m.path,
        label: m.name,
        author: authorFor(m) || null,
        version: m.version || null,
        reportContext: {
          modName: m.name,
          author: authorFor(m) || null,
          version: m.version || null,
          nexusModId: s.project && s.project > 0 ? s.project : null,
          nexusUrl: s.project && s.project > 0 ? `https://www.nexusmods.com/runescapedragonwilds/mods/${s.project}` : null,
          curseforgeModId: s.project && s.project < 0 ? -s.project : null,
          curseforgeUrl: s.project && s.project < 0 ? s.page || null : null,
          githubRepo: s.repo || null,
          githubUrl: s.repo ? `https://github.com/${s.repo}` : null,
          pageUrl: s.page || null,
        },
      });
    }:undefined} reportMod={(m)=>{
      const s = sourceFor(m);
      setReportTarget({
        modName: m.name,
        author: authorFor(m) || null,
        version: m.version || null,
        nexusModId: s.project && s.project > 0 ? s.project : null,
        nexusUrl: s.project && s.project > 0 ? `https://www.nexusmods.com/runescapedragonwilds/mods/${s.project}` : null,
        curseforgeModId: s.project && s.project < 0 ? -s.project : null,
        curseforgeUrl: s.project && s.project < 0 ? s.page || null : null,
        githubRepo: s.repo || null,
        githubUrl: s.repo ? `https://github.com/${s.repo}` : null,
        pageUrl: s.page || null,
      });
    }} editOwnedMod={onEditOwnedMod ? (m, resolvedProject) => {
      const s = sourceFor(m);
      const effProject = s.project ?? resolvedProject;
      onEditOwnedMod({
        name: m.name,
        nexusModId: effProject && effProject > 0 ? effProject : null,
        curseforgeModId: effProject && effProject < 0 ? -effProject : null,
        localModId: m.managedId ?? null,
        token: Date.now(),
      });
    } : undefined} smartLinkFamilyMod={(m, master) => void smartLinkSingleFamilyMod(m, master)} openArchives={(m) => setArchiveTarget({ modKey: m.path, modName: m.name, lane: m.lane, path: m.path, version: m.version, manifestArchived: m.archivedVersion })} autoUpdatePolicy={autoUpdatePolicy} verifiedAuthor={verifiedAuthor} depMap={loadOrderAnalysis.byId} onOpenSort={() => setSortModalOpen(true)} remove={remove} loadOrder={loadOrder} siblings={siblings} onToggleMods={toggleFamilyMods} onUninstallMods={uninstallFamilyMods}
      locked={busy||!manual||!!bulk.mode}/></Selection.Provider>;
  }
  const loadOrderAnalysis = analyzeAndSortLoadOrder(
    mods.map((m) => {
      const s = sourceFor(m);
      const snap = s.project
        ? cachedSnapshot({ project: s.project, file: s.file ?? undefined, page: "" })
        : undefined;
      return {
        id: m.path,
        name: m.name,
        folderName: m.path.split(/[\\/]/).pop() || m.name,
        lane: m.lane,
        modId: m.identity?.modId ?? null,
        position: m.position ?? null,
        enabled: m.enabled,
        isMaster: Boolean(m.master),
        protected: Boolean(m.protected),
        movable: canMove(m),
        project: s.project ?? null,
        localRequires: m.identity?.requires ?? [],
        onlineRequires: snap?.requirements ?? [],
      };
    })
  );

  const smartGroups = layout.smart ? buildSmartModGroups(visible.map(toSmartInput)) : [];
  async function toggleGroupMods(items: Mod[], enabled: boolean) {
    setBusy(true);
    setNotice("");
    let touchedManaged = false;
    try {
      for (const m of items) {
        if (m.linked && !m.managedId) continue;
        if (m.enabled === enabled) continue;
        if (m.managedId && m.managedProfile) {
          await invoke("set_profile_mod_enabled", { profileId: m.managedProfile, modId: m.managedId, enabled });
          touchedManaged = true;
        } else {
          await invoke("toggle_installed", { path: m.path, enabled });
        }
      }
      if (touchedManaged) changed();
      rescan((n) => n + 1);
    } catch (e) {
      setNotice(String(e));
    } finally {
      setBusy(false);
    }
  }
  const isAdvanced = advanced.uiMode === "advanced";
  const hasSortAttention =
    loadOrderAnalysis.totalMoves > 0 ||
    loadOrderAnalysis.outOfOrderDeps.length > 0 ||
    loadOrderAnalysis.missingDeps.length > 0 ||
    loadOrderAnalysis.disabledDeps.length > 0;
  return <section className={"mx-auto space-y-4 text-xs "+(layout.split?"max-w-7xl":"max-w-5xl")}>
    <div className="flex flex-wrap justify-between gap-3 items-center">
      <div><h1 className="font-semibold text-xl">Installed mods</h1>
        <p className="text-zinc-400 mt-1">{matching?"Match searches the selected mod name on Nexus Mods, CurseForge and GitHub.":"Changes save automatically in the game folder. Launch uses these files directly."}</p></div>
      <div className="flex gap-2 items-center flex-wrap">
        {isAdvanced && !matching && smartLinkableFamilyMods.length > 0 && (
          <button
            type="button"
            className="inline-flex h-8 items-center gap-1.5 text-xs px-3 rounded-lg border border-amber-300/45 bg-amber-400/15 hover:bg-amber-400/25 text-amber-100 font-semibold disabled:opacity-50 transition-colors"
            disabled={busy}
            onClick={() => void smartLinkAllInstalledFamilies()}
            title="Automatically link grouped sub-mods to their master mod page and exact file download"
          >
            <Sparkles size={13} />
            Smart Link Families ({smartLinkableFamilyMods.length})
          </button>
        )}
        {!matching && mods.length > 1 && (isAdvanced || hasSortAttention) && (
          <button
            type="button"
            className={
              loadOrderAnalysis.totalMoves > 0 || loadOrderAnalysis.outOfOrderDeps.length > 0
                ? "inline-flex h-8 items-center gap-1.5 text-xs px-3 rounded-lg border border-amber-300/45 bg-amber-400/15 hover:bg-amber-400/25 text-amber-100 font-semibold disabled:opacity-50 transition-colors"
                : button
            }
            disabled={busy}
            onClick={() => setSortModalOpen(true)}
            title="Analyze dependencies and sort primary / main files ahead of dependent mods (LOOT-style)"
          >
            <ArrowUpDown size={13} />
            Sort Load Order
            {loadOrderAnalysis.totalMoves > 0 && (
              <span className="rounded-full bg-amber-300/25 px-1.5 py-0.2 text-[10px] font-bold">
                {loadOrderAnalysis.totalMoves}
              </span>
            )}
          </button>
        )}
        {isAdvanced && <MatchButton active={matching} toggle={()=>setMatching(!matching)}/>}
        <button className={button} disabled={busy} onClick={()=>rescan(n=>n+1)}><RefreshCw size={13}/>Refresh</button>
      </div>
    </div>
    {matching ? busy?<p>Checking the game folder…</p>:notice?<p role="alert">{notice}</p>:
      <FindMetadata key={root} rows={mods} close={()=>setMatching(false)}/> : <>
    <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-white/[0.07] bg-white/[0.02] px-3 py-2">
      <div className="flex flex-wrap items-center gap-3 min-w-0">
        <button role="switch" aria-checked={true} aria-label="Launch as installed" className="inline-flex gap-2 items-center text-zinc-200 font-medium" onClick={exit}>
          <span className="w-7 h-4 flex justify-end items-center px-0.5 rounded-full bg-amber-300/25"><span className="w-3 h-3 rounded-full bg-amber-300"/></span>Launch as installed
        </button>
        {isAdvanced && <AutoUpdatePolicyBar scopeId="installed" />}
        {isAdvanced && <details className="min-w-0 text-zinc-400"><summary className="cursor-pointer hover:text-zinc-200">Game folder</summary><p className="select-text break-all pt-1 text-[11px]">{root}</p></details>}
      </div>
      <span className="text-[11px] text-zinc-400 tabular-nums shrink-0">{visible.length!==mods.length?visible.length+" shown":mods.filter(m=>m.enabled).length+" enabled · "+mods.filter(m=>!m.stagedOnly).length+" installed"}</span>
    </div>
    <CoreFrameworksCard compact platform={platform} folder={root} onChanged={changed} onOpenRsSaves={onOpenRsSaves} />
    <ArchiveDrop browse={browse} disabled={!root||busy}/>
    <div className="flex flex-wrap gap-2 items-center">{layout.control}{isAdvanced && thumbnails.control}{!layout.split&&<input className="flex-1 min-w-44 rounded-lg px-3 py-1.5 bg-white/[0.03] border border-white/10" placeholder="Filter by mod, loader or category" value={search} onChange={e=>setSearch(e.target.value)}/>}{totalIgnoredUpdates>0&&<button type="button" onClick={()=>{providerUpdates.restoreAll();if(githubIgnoredKeys.length)ignoredStore.clear(githubIgnoredKeys);setNotice("Restored ignored updates.")}} className="inline-flex items-center gap-1 rounded-md border border-white/10 bg-white/[.04] px-2 py-1 text-[11px] text-zinc-300 hover:border-amber-300/40 hover:text-amber-200"><BellRing size={11}/>{totalIgnoredUpdates} ignored · Restore</button>}</div>
    {isAdvanced && <div className="flex gap-2 flex-wrap items-center">{bulk.toolbar}{!layout.split&&categories.toolbar}</div>}
    {notice&&<p role="alert" className="text-amber-200">{notice}</p>}
    {!visible.length&&!layout.split?<p className="p-8 text-center text-zinc-400">{busy?"Checking the game folder…":mods.length?"No matching mods.":"No installed UE4SS, RuneSchema or PAK mods found."}</p>:
      layout.split?<><div className="grid gap-4 grid-cols-[repeat(auto-fit,minmax(min(100%,340px),1fr))]">
        {lanes.map(({lane,rows,filter})=><LoaderPane key={lane} lane={lane} count={rows.length} tools={filter.tools}>{list(rows,true,filter.manual)}</LoaderPane>)}
      </div>{other.length>0&&list(other,false,true)}</>:layout.smart?<Selection.Provider value={bulk.mode}><SmartModGroupList
        groups={smartGroups}
        showThumbnails={thumbnails.enabled}
        busy={busy}
        verifiedAuthor={verifiedAuthor}
        autoExpand={Boolean(term)}
        renderRow={(m) => (
          <InstalledRow
            key={m.path}
            m={m}
            busy={busy}
            update={() => update(m)}
            ignoreUpdate={m.providerUpdate || m.githubTag ? () => ignoreModUpdate(m) : undefined}
            fingerprint={advanced.showFingerprintTools ? () => runFingerprint(m) : undefined}
            matchVersion={advanced.allowVersionOverride ? () => matchVersionToOnline(m) : undefined}
            packageMod={advanced.showModAuthorTools ? () => setPackageTarget({ sourcePath: m.path, modName: m.name, lane: m.lane, version: m.version, author: authorFor(m) || null }) : undefined}
            auditMod={advanced.showModAuthorTools && onAudit ? () => {
              const s = sourceFor(m);
              onAudit({
                path: m.path,
                label: m.name,
                author: authorFor(m) || null,
                version: m.version || null,
                reportContext: {
                  modName: m.name,
                  author: authorFor(m) || null,
                  version: m.version || null,
                  nexusModId: s.project && s.project > 0 ? s.project : null,
                  nexusUrl: s.project && s.project > 0 ? `https://www.nexusmods.com/runescapedragonwilds/mods/${s.project}` : null,
                  curseforgeModId: s.project && s.project < 0 ? -s.project : null,
                  curseforgeUrl: s.project && s.project < 0 ? s.page || null : null,
                  githubRepo: s.repo || null,
                  githubUrl: s.repo ? `https://github.com/${s.repo}` : null,
                  pageUrl: s.page || null,
                },
              });
            } : undefined}
            reportMod={() => {
              const s = sourceFor(m);
              setReportTarget({
                modName: m.name,
                author: authorFor(m) || null,
                version: m.version || null,
                nexusModId: s.project && s.project > 0 ? s.project : null,
                nexusUrl: s.project && s.project > 0 ? `https://www.nexusmods.com/runescapedragonwilds/mods/${s.project}` : null,
                curseforgeModId: s.project && s.project < 0 ? -s.project : null,
                curseforgeUrl: s.project && s.project < 0 ? s.page || null : null,
                githubRepo: s.repo || null,
                githubUrl: s.repo ? `https://github.com/${s.repo}` : null,
                pageUrl: s.page || null,
              });
            }}
            editOwnedMod={onEditOwnedMod ? (resolvedProject) => {
              const s = sourceFor(m);
              const effProject = s.project ?? resolvedProject;
              onEditOwnedMod({
                name: m.name,
                nexusModId: effProject && effProject > 0 ? effProject : null,
                curseforgeModId: effProject && effProject < 0 ? -effProject : null,
                localModId: m.managedId ?? null,
                token: Date.now(),
              });
            } : undefined}
            smartLinkFamilyMod={(master) => void smartLinkSingleFamilyMod(m, master)}
            openArchives={() => setArchiveTarget({ modKey: m.path, modName: m.name, lane: m.lane, path: m.path, version: m.version, manifestArchived: m.archivedVersion })}
            autoUpdatePolicy={autoUpdatePolicy}
            verifiedAuthor={verifiedAuthor}
            depInfo={loadOrderAnalysis.byId.get(m.path)}
            onOpenSort={() => setSortModalOpen(true)}
            remove={() => void remove(m)}
            compact={false}
            showThumbnails={thumbnails.enabled}
            loadOrder={loadOrder}
            siblings={siblings}
            onToggleMods={toggleFamilyMods}
            onUninstallMods={uninstallFamilyMods}
            category={categories.picker(categoryId(m), m.name)}
            toggle={() => void toggle(m)}
            locked={true}
          />
        )}
        onToggleGroup={toggleGroupMods}
        onUninstallGroup={(items, title) => void removeBundleItems(items, title)}
        onSmartLinkGroup={() => void smartLinkAllInstalledFamilies()}
        onEditOwnedGroup={onEditOwnedMod ? (group) => {
          onEditOwnedMod({
            name: group.title,
            nexusModId: group.project && group.project > 0 ? group.project : null,
            curseforgeModId: group.project && group.project < 0 ? -group.project : null,
            localModId: group.primary.raw.managedId ?? null,
            token: Date.now(),
          });
        } : undefined}
      /></Selection.Provider>:list(visible)}
    {isAdvanced && (
      <p className="text-zinc-500">Drag listed mods within their loader to change the order on disk. Clear filters and choose Load order first. Profile rows also change the deployed profile. Other linked folders are read-only.</p>
    )}
    </>}
    <StartupUpdatesModal
      open={startupModalOpen}
      candidates={startupCandidates}
      onConfirm={(selected) => {
        setStartupModalOpen(false);
        for (const u of selected) {
          autoQueuedKeysRef.current.add(`${u.installed.id}:${u.project}:${u.file.fileId}`);
        }
        onQueueAutoUpdates?.(selected, true);
      }}
      onDismiss={() => {
        setStartupModalOpen(false);
        for (const c of startupCandidates) {
          autoQueuedKeysRef.current.add(`${c.update.installed.id}:${c.update.project}:${c.update.file.fileId}`);
        }
      }}
    />
    <ModArchivesModal
      target={archiveTarget}
      onClose={() => setArchiveTarget(null)}
      onRestored={(res) => {
        setNotice(`Restored archived version v${res.version} of “${res.modName}” (${res.filesRestored} files). Marked orange in load order.`);
        rescan((n) => n + 1);
      }}
    />
    <SortLoadOrderModal
      open={sortModalOpen}
      title="Sort Installed Load Order"
      analysis={loadOrderAnalysis}
      busy={busy}
      onClose={() => setSortModalOpen(false)}
      onApply={async (plans) => {
        setBusy(true);
        setNotice("");
        try {
          for (const plan of plans) {
            await invoke("reorder_installed", {
              lane: plan.lane,
              before: plan.beforeIds,
              after: plan.afterIds,
            });
          }
          setNotice(
            `Sorted load order across ${plans.length} loader${plans.length === 1 ? "" : "s"} (${plans.reduce((s, p) => s + p.moves.length, 0)} position updates).`
          );
          rescan((n) => n + 1);
        } finally {
          setBusy(false);
        }
      }}
      onEnableDependency={async (depPath) => {
        const targetMod = mods.find((m) => m.path === depPath);
        if (targetMod && !targetMod.enabled) {
          await toggle(targetMod);
        }
      }}
    />
    {packageTarget && (
      <PackageModModal
        target={packageTarget}
        onClose={() => setPackageTarget(null)}
        onSourceCleaned={() => {
          rescan((n) => n + 1);
          changed();
        }}
      />
    )}
    {reportTarget && (
      <ReportModModal
        mod={reportTarget}
        onClose={() => setReportTarget(null)}
      />
    )}
    {printModal && (
      <TopModalDialog
        ariaLabel="Mod fingerprint"
        onClose={() => setPrintModal(null)}
        widthClass="w-[min(32rem,90vw)]"
      >
        <section className="sync-legal-modal w-full space-y-4 rounded-2xl p-5 bg-[#13141a] border border-white/15 shadow-2xl">
          <header className="flex items-start gap-3">
            <Fingerprint size={22} className="text-amber-300 shrink-0" />
            <div className="flex-1 min-w-0">
              <h3 className="font-semibold text-base text-white break-words">{printModal.modName}</h3>
              <p className="text-zinc-400">
                {printModal.lane}{printModal.version ? ` · ${printModal.version}` : ""}
              </p>
            </div>
            <button type="button" aria-label="Close" onClick={() => setPrintModal(null)} className="p-1 hover:bg-white/10 rounded">
              <X size={17} />
            </button>
          </header>
          {printModal.error ? (
            <p role="alert" className="text-rose-300">{printModal.error}</p>
          ) : printModal.loading || !printModal.result ? (
            <p className="text-zinc-300">Scanning mod files locally…</p>
          ) : (
            <>
              <p className="text-emerald-300">Fingerprint saved locally for Help Center</p>
              <p>
                {printModal.result.files} files · {printModal.result.ids} declared IDs · {printModal.result.paths} asset paths
              </p>
              {[printModal.result.identity, ...printModal.result.mounts, ...printModal.result.modules].filter(Boolean).length > 0 && (
                <p className="text-zinc-300 break-words max-h-28 overflow-auto">
                  {[printModal.result.identity, ...printModal.result.mounts, ...printModal.result.modules].filter(Boolean).join(" · ")}
                </p>
              )}
              <button
                type="button"
                title="Copy SHA-256"
                className="flex gap-3 w-full rounded-xl p-3 bg-black/30 border border-white/10 text-left font-mono break-all hover:bg-black/45"
                onClick={async () => {
                  try {
                    await navigator.clipboard.writeText(printModal.result!.digest);
                    setCopiedDigest(true);
                  } catch {
                    // ignore
                  }
                }}
              >
                <span className="flex-1">{printModal.result.digest}</span>
                {copiedDigest ? <Check size={15} className="text-emerald-300 shrink-0" /> : <Copy size={15} className="shrink-0" />}
              </button>
              <p className="text-zinc-400">
                Help Center uses matching asset paths, IDs, and module names as crash clues. Refresh the fingerprint after editing or updating this mod.
              </p>
            </>
          )}
        </section>
      </TopModalDialog>
    )}
  </section>
}