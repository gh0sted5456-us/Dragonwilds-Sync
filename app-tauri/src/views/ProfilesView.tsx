import { FindMetadata, MatchButton } from "../components/FindMetadata";
import { ArchiveDrop } from "../components/ArchiveDrop";
import { CoreFrameworksCard } from "../components/CoreFrameworksCard";
import { LoaderSettings } from "../components/LoaderSettings";
import { ProviderBadge } from "../components/ProviderBadge";
import { TopModalDialog } from "../components/TopModalDialog";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  DndContext,
  closestCenter,
  KeyboardSensor,
  PointerSensor,
  useSensor,
  useSensors,
  type DragEndEvent,
} from "@dnd-kit/core";
import {
  SortableContext,
  verticalListSortingStrategy,
  useSortable,
  arrayMove,
  sortableKeyboardCoordinates,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { open } from "@tauri-apps/plugin-dialog";
import { confirm } from "../components/ConfirmationDialog";
import { useBulk, Pick, Selection } from "../components/Bulk";
import { DeploymentReview } from "../components/DeploymentReview";
import { useRemember } from "../lib/navigation";
import { InspectName, profileInfo } from "../components/Inspector";
import { authorFor, cachedSnapshot } from "../components/SourceCard";
import { ModBannerBackdrop, ModThumbnail, useModThumbnails } from "../components/ModThumbnail";
import { useItemMenu } from "../components/ItemMenu";
import { buildModCommentsUrl, useFollowedBoards } from "../lib/modBoards";
import {
  ArchiveRestore,
  Plus,
  Trash2,
  Fingerprint,
  Layers,
  GripVertical,
  Pin,
  Heart,
  AlertTriangle,
  Sparkles,
  CheckCircle2,
  FolderInput,
  MessageSquare,
  Store,
  ArrowLeftRight,
  ArrowUpDown,
  FolderOpen,
  MonitorDown,
  MoreHorizontal,
  Tag,
  X,
} from "lucide-react";
import { openLink } from "../lib/providerLinks";
import { isVerifiedSelfAuthor, useVerifiedAuthor } from "../lib/verifiedAuthor";
import { profileKey, sourceFor } from "../lib/modOrigins";
import { findFamilyMasterOrigin, type LocalModRef } from "../lib/modFamilyMatcher";
import { buildSmartModGroups, findBundleCompanions, type SmartModInput } from "../lib/smartModGroups";
import { SmartModGroupList } from "../components/SmartModGroupList";
import { analyzeAndSortLoadOrder, type ModDependencyInfo } from "../lib/loadOrderSorter";
import { ModDependencyBadges } from "../components/ModDependencyBadges";
import { SortLoadOrderModal } from "../components/SortLoadOrderModal";
import {
  getRestoredArchiveInfo,
  isModAutoUpdateEnabled,
  useAutoUpdatePolicy,
  type AutoUpdatePolicy,
} from "../lib/autoUpdatePolicy";
import { AutoUpdatePolicyBar, ModArchivesModal, type ArchiveTarget } from "../components/ModArchivesModal";
import { useAdvancedSettings } from "../lib/advancedSettings";
import { safeStorageJson, safeStorageSet } from "../lib/storage";
import { api } from "../lib/tauri";
import type {
  DeploymentManifest,
  GameImportPreview,
  GameInstallation,
  GamePlatform,
  ImportGameRequest,
  ModLane,
  ModRecord,
  PakConflict,
  ProfileModEntry,
  ProfileRecord,
} from "../types";
import { hostedWorld, GAME_STORES, LANE_LABELS, STORE_LABELS, STORE_SHORT } from "../types";

type LaneTab = "ue4ss" | "runeschema" | "paks" | "loose" | "library";

import { GitHubBadge } from "../components/GitHubUpdates";
import { UpdateBadge, UpdateToolbar, type UpdateState } from "../components/ModUpdates";
import type { ModUpdate } from "../lib/modUpdates";

interface ProfilesViewProps {
  bulkToggle:(ids:string[],enabled:boolean)=>Promise<void>;
  deployNow:()=>void;
  updates: UpdateState;
  updateBusy: boolean;
  nexusKey: boolean;
  onDownloadUpdate: (update:ModUpdate)=>Promise<void>;
  onUpdatePage: (update:ModUpdate)=>void;
  onChooseUpdate:(m:ModRecord)=>void;
  onPlan:(plan?:import("../components/CollectionPlan").Collection)=>void;
  hasPlan:boolean;
  profiles: ProfileRecord[];
  activeProfile: ProfileRecord | null;
  activeStore: GamePlatform;
  activeInstallation: GameInstallation | null;
  installations: GameInstallation[];
  directoryAudit: GameImportPreview | null;
  takeoverProgress?: { stage: string; percent: number; detail: string } | null;
  profileMods: ProfileModEntry[];
  allMods: ModRecord[];
  pakConflicts: PakConflict[];
  manifest: DeploymentManifest | null;
  onBrowseArchive: () => void;
  onCreateProfile: (
    name: string,
    description: string,
    excludeMasters: boolean,
    cloneFromId?: string | null,
    storePlatform?: GamePlatform | null
  ) => Promise<void>;
  onCloneToStore: (
    sourceProfileId: string,
    newName: string,
    targetStore: GamePlatform
  ) => Promise<void>;
  onMigrated: (id:string)=>Promise<void>;
  onImportGameFolder: (req: ImportGameRequest) => Promise<void>;
  onSendToDesktop: (profileId: string) => Promise<void>;
  useInstalled: () => void;
  onUpdateProfileStores: (profileId: string, stores: GamePlatform[]) => Promise<void>;
  onUpdateModTags: (modId: string, tags: string[]) => Promise<void>;
  onDeleteProfile: (profileId: string) => Promise<void>;
  onToggleModEnabled: (modId: string, enabled: boolean) => Promise<void>;
  onToggleModMaster: (modId: string, isMaster: boolean) => Promise<void>;
  onReorderLane: (orderedModIds: string[]) => Promise<void>;
  onDeleteMod: (modId: string) => Promise<void>;
  onRefresh?: () => Promise<void>;
  onPurgeVanilla: () => Promise<void>;
  onEndorseMod: (modId: string) => Promise<void>;
  onDismissEndorse: (modId: string) => Promise<void>;
  onAuditMod?: (target: ModAuditTarget) => void;
  onEditOwnedMod?: (target: import("../types").EditOwnedModTarget) => void;
  onOpenRsSaves?: () => void;
}

import { ModActions, type RowTarget } from "../components/ModActions";
import { PackageModModal, type PackageModTarget } from "../components/PackageModModal";
import type { ModAuditTarget } from "../components/ModAuditView";
import { ReportModModal } from "../components/ReportModModal";
import type { ReportModContext } from "../lib/reportMod";
import { ManagerImport } from "../components/ManagerImport";
import { SaveButton } from "../components/SaveButton";
import { useModCategories, useModLayout, usePaneFilters, LoaderPill, LoaderPane } from "../components/ModCategories";

import { BundledMod } from "../components/BundledMod";

function modMenuKey(e:React.KeyboardEvent<HTMLElement>,mod:ModRecord,open:(t:RowTarget)=>void){
  if (e.key !== "ContextMenu" && !(e.shiftKey && e.key==="F10")) return;
  if ((e.target as HTMLElement).closest("input,select,textarea")) return;
  e.preventDefault();
  const rect=(e.target as HTMLElement).getBoundingClientRect();
  open({mod,inspect:e.currentTarget.querySelector<HTMLButtonElement>("[data-inspect]"),x:rect.left,y:rect.bottom});
}

function pinned(m:ModRecord){return m.isMaster||m.lane==="runeschema_core"||m.lane==="ue4ss_core"}
interface SortableModRowProps {
  compact:boolean;
  showThumbnails: boolean;
  hasUpdate?: boolean;
  loadOrder: string[];
  siblings: LocalModRef[];
  depInfo?: ModDependencyInfo;
  onOpenSort?: () => void;
  autoPolicy?: AutoUpdatePolicy;
  scopeId?: string;
  onOpenArchives?: () => void;
  onToggleMods: (mods: LocalModRef[], enabled: boolean) => Promise<void>;
  onUninstallMods: (mods: LocalModRef[]) => Promise<void>;
  updateBadge?: React.ReactNode;
  actions:(target:RowTarget)=>void;
  category: React.ReactNode;
  locked: boolean;
  entry: ProfileModEntry;
  index: number;
  onToggleEnabled: () => void;
  onToggleMaster: () => void;
  onEndorse: () => void;
  onUpdateTags: (tags: string[]) => void;
}

function SortableModRow({
  compact, showThumbnails, hasUpdate, loadOrder, siblings, depInfo, onOpenSort, autoPolicy, scopeId, onOpenArchives, onToggleMods, onUninstallMods, category, locked, actions, updateBadge,
  entry,
  index,
  onToggleEnabled,
  onToggleMaster,
  onEndorse,
  onUpdateTags,
}: SortableModRowProps) {
  const [addingTag, setAddingTag] = useState(false);
  const [tagDraft, setTagDraft] = useState("");
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } =
    useSortable({ id: entry.modId, disabled: locked || pinned(entry.modRecord) });

  const style = {
    transform: CSS.Transform.toString(transform),
    transition,
  };

  const m = entry.modRecord;
  const restoredArchive = autoPolicy ? getRestoredArchiveInfo(autoPolicy, m.id) : null;
  const autoKeepUpdated = autoPolicy
    ? isModAutoUpdateEnabled(autoPolicy, scopeId || "profile", m.id)
    : false;
  const verifiedAuthor = useVerifiedAuthor();
  const followedBoards = useFollowedBoards();
  const rowSrc = sourceFor({
    managedId: m.id,
    project: m.nexusModId,
    page: m.nexusUrl,
    version: m.version,
    receipt: { project: m.nexusModId, file: m.nexusFileId, version: m.version },
  });
  const thisKey = profileKey(m.id);
  const thisSibling = siblings.find((s) => s.key === thisKey);
  const inheritedMaster = !rowSrc.project && !rowSrc.repo && !rowSrc.page && thisSibling
    ? findFamilyMasterOrigin({ currentMod: thisSibling, localMods: siblings })
    : null;
  const effectiveProject = rowSrc.project ?? inheritedMaster?.project ?? m.nexusModId ?? null;
  const boardInfo = buildModCommentsUrl({
    nexusModId: effectiveProject && effectiveProject > 0 ? effectiveProject : null,
    pageUrl: rowSrc.page || m.nexusUrl || null,
  });
  const followingBoard = Boolean(boardInfo && followedBoards.some((b) => b.id === boardInfo.id));
  const author =
    authorFor(
      {
        managedId: m.id,
        project: effectiveProject ?? undefined,
        page: m.nexusUrl,
        version: m.version,
        receipt: { project: effectiveProject ?? undefined, file: rowSrc.file ?? m.nexusFileId, version: m.version },
      },
      m.author
    ) || inheritedMaster?.masterMod.author || "";
  const needsEndorse =
    (m.nexusModId ?? 0) > 0 &&
    m.endorseStatus === "unendorsed" &&
    entry.enabled;
  const isAdvancedRow = useAdvancedSettings().uiMode === "advanced";

  const cachedImg =
    cachedSnapshot(
      effectiveProject
        ? { project: effectiveProject, file: rowSrc.file ?? m.nexusFileId ?? undefined, page: "" }
        : undefined
    )?.image ?? null;

  return (
    <div
      ref={setNodeRef}
      data-load-mod={entry.modId}
      onKeyDown={e=>modMenuKey(e,m,actions)}
      onContextMenu={e=>{e.preventDefault();actions({mod:m,inspect:e.currentTarget.querySelector<HTMLButtonElement>("[data-inspect]"),x:e.clientX,y:e.clientY})}}
      onPointerDown={e=>{
        if(e.button===0&&!((e.target as HTMLElement).closest("button,input,select,textarea,a,label")))listeners?.onPointerDown?.(e);
      }}
      style={{...style,position:"relative",cursor:locked||pinned(m)?"default":isDragging?"grabbing":"grab"}}
      className={`group relative isolate overflow-hidden flex items-center ${compact?"gap-1.5 px-2 flex-wrap":"gap-3 px-3.5"} py-2.5 rounded-xl border transition-colors [&>*:not([data-banner-bg])]:relative [&>*:not([data-banner-bg])]:z-[1] ${
        isDragging
          ? "border-amber-500 bg-zinc-800 shadow-lg z-20"
          : restoredArchive
          ? "border-orange-400/60 bg-orange-500/[.10] shadow-[0_0_0_1px_rgba(251,146,60,0.25)] hover:border-orange-300/80"
          : hasUpdate
          ? "border-amber-400/55 bg-amber-400/[.05] shadow-[0_0_0_1px_rgba(251,191,36,0.18)] hover:border-amber-300/75"
          : entry.enabled
          ? "border-zinc-800 bg-zinc-950/75 hover:border-amber-300/35"
          : "border-zinc-800/60 bg-zinc-950/65 opacity-65"
      }`}
    >
      <ModBannerBackdrop
        modPath={m.stagingPath}
        project={effectiveProject}
        imageUrl={cachedImg}
        variant="row"
        warm={Boolean(hasUpdate)}
      />
      <button
        type="button"
        {...attributes}
        {...listeners}
        disabled={locked || pinned(m)}
        aria-label={"Move "+m.name}
        title={locked ? "Clear filters and select Load order to reorder" : pinned(m) ? "Core and master files stay pinned" : "Drag or press Space and use the arrow keys"}
        className={`p-1 rounded touch-none text-zinc-500 ${
          locked||pinned(m) ? "opacity-30 cursor-not-allowed" : "hover:text-zinc-200 cursor-grab active:cursor-grabbing"
        }`}
      >
        <GripVertical className="w-4 h-4" />
      </button>

      <Pick id={m.id} name={m.name}/>
      <span className="w-7 text-center text-xs font-mono text-zinc-500">
        {String(index + 1).padStart(2, "0")}
      </span>

      <input
        type="checkbox"
        checked={entry.enabled}
        onChange={onToggleEnabled}
        className="w-4 h-4 accent-amber-500 cursor-pointer"
      />

      {showThumbnails && (
        <ModThumbnail
          modPath={m.stagingPath}
          project={effectiveProject}
          imageUrl={cachedImg}
          alt={m.name}
        />
      )}

      <div className={compact?"flex-1 min-w-32":"flex-1 min-w-0"}>
        <div className="flex items-center gap-2 flex-wrap">
          <InspectName info={profileInfo(m,entry.enabled)} style={restoredArchive ? "text-sm font-medium text-orange-200" : "text-sm font-medium text-zinc-100"} loadOrder={loadOrder} siblings={siblings} onToggleMods={onToggleMods} onUninstallMods={onUninstallMods}/>
          {restoredArchive && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onOpenArchives?.();
              }}
              className="inline-flex items-center gap-1 rounded-md border border-orange-400/50 bg-orange-500/20 hover:bg-orange-500/30 px-1.5 py-0.5 text-[10px] font-semibold text-orange-200 shrink-0"
              title={`Restored archived version v${restoredArchive.version} · Click to manage archives`}
            >
              <ArchiveRestore className="w-2.5 h-2.5" />
              Archived · v{restoredArchive.version.replace(/^v/i, "")}
            </button>
          )}
          {isAdvancedRow && autoKeepUpdated && !restoredArchive && (
            <span className="inline-flex items-center gap-0.5 rounded-md border border-emerald-400/30 bg-emerald-500/10 px-1.5 py-0.5 text-[9.5px] font-medium text-emerald-300 shrink-0">
              Auto
            </span>
          )}
          {isAdvancedRow && (
            <ModDependencyBadges modName={m.name} info={depInfo} onOpenSort={onOpenSort} />
          )}
          {author && (() => {
            const isSelf = isVerifiedSelfAuthor(author, verifiedAuthor.username, {
              nexusModId: effectiveProject && effectiveProject > 0 ? effectiveProject : null,
              identity: verifiedAuthor,
            });
            return (
              <span
                className={`inline-flex items-center gap-1 text-[10px] max-w-[175px] ${
                  isSelf ? "text-emerald-300/90 font-medium" : "text-zinc-400/90"
                }`}
                title={
                  isSelf
                    ? `By: ${author} · Verified mod author (your Nexus Mods API account)`
                    : "By: " + author
                }
              >
                <span className="truncate">By: {author}</span>
                <Fingerprint
                  className={`w-3 h-3 shrink-0 ${
                    isSelf
                      ? "text-emerald-400/90"
                      : m.nexusUrl || m.nexusModId
                        ? "text-amber-300/80"
                        : "text-zinc-500/80"
                  }`}
                  aria-hidden="true"
                />
              </span>
            );
          })()}
          <BundledMod lane={m.lane} folder={m.folderName}/>
          {m.isMaster && (
            <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-semibold bg-amber-500/15 text-amber-300 border border-amber-500/30">
              <Pin className="w-3 h-3" /> MASTER
            </span>
          )}
          {!compact&&<LoaderPill lane={m.lane}/>}
          <span className="text-[11px] text-zinc-500 font-mono">
            v{m.version}
          </span>
          {updateBadge}
        </div>
        <div className="text-[11px] text-zinc-500 font-mono truncate mt-0.5">
          {m.folderName}
          {m.author ? ` • by ${m.author}` : ""}
        </div>
        <div className="flex items-center gap-1 flex-wrap mt-1">
          {category}
          {(m.tags ?? []).map((tag) => (
            <span
              key={tag}
              className="inline-flex items-center gap-1 px-1.5 py-0.2 rounded bg-zinc-800/90 border border-zinc-700/70 text-[10px] text-zinc-300"
            >
              #{tag}
              <button
                type="button"
                aria-label={"Remove tag " + tag}
                onClick={() =>
                  onUpdateTags((m.tags ?? []).filter((t) => t !== tag))
                }
                className="text-zinc-500 hover:text-rose-400"
              >
                ×
              </button>
            </span>
          ))}
          {addingTag ? (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                const cleaned = tagDraft.trim();
                if (cleaned && !(m.tags ?? []).includes(cleaned)) {
                  onUpdateTags([...(m.tags ?? []), cleaned]);
                }
                setTagDraft("");
                setAddingTag(false);
              }}
              className="inline-flex items-center gap-1"
            >
              <input
                autoFocus
                type="text"
                value={tagDraft}
                onChange={(e) => setTagDraft(e.target.value)}
                onBlur={() => setAddingTag(false)}
                placeholder="tag..."
                className="w-20 bg-zinc-950 border border-amber-500/50 rounded px-1.5 py-0.5 text-[10px] text-zinc-100 focus:outline-none"
              />
            </form>
          ) : (
            <button
              type="button"
              onClick={() => setAddingTag(true)}
              className="text-[10px] text-zinc-500 hover:text-amber-300 inline-flex items-center gap-0.5 px-1"
            >
              <Tag className="w-2.5 h-2.5" /> +tag
            </button>
          )}
        </div>
      </div>

      <div className="flex items-center gap-1.5 shrink-0">
        {needsEndorse && (
          <button
            type="button"
            onClick={onEndorse}
            title="Reminder: Endorse this mod on Nexus if you enjoy it!"
            className="px-2 py-1 rounded-lg text-[11px] font-medium bg-amber-500/15 text-amber-300 hover:bg-amber-500/25 border border-amber-500/30 inline-flex items-center gap-1"
          >
            <Heart className="w-3 h-3" /> Endorse
          </button>
        )}
        {m.endorseStatus === "endorsed" && (
          <span
            title="Endorsed on Nexus"
            className="px-2 py-1 rounded-lg text-[11px] text-emerald-400 inline-flex items-center gap-1"
          >
            <CheckCircle2 className="w-3 h-3" />
          </span>
        )}
        {boardInfo && (
          <button
            type="button"
            aria-label={`Comments for ${m.name}`}
            onClick={() => void openLink(boardInfo.postsUrl).catch(() => {})}
            title={
              followingBoard
                ? `Open ${m.name} comments / posts (Following board)`
                : `Open ${m.name} comments / posts`
            }
            className={`relative p-1.5 rounded-lg transition-colors ${
              followingBoard
                ? "text-amber-300 hover:bg-amber-400/15"
                : "text-zinc-500 hover:text-zinc-100 hover:bg-zinc-800"
            }`}
          >
            <MessageSquare className="w-3.5 h-3.5" />
            {followingBoard && (
              <span className="absolute top-1 right-1 w-1.5 h-1.5 rounded-full bg-amber-400" />
            )}
          </button>
        )}
        {((m.nexusModId && m.nexusModId > 0) || m.nexusUrl) && (
          <button
            type="button"
            aria-label={"Open " + m.name + " on " + ((m.nexusModId ?? 0) < 0 || m.nexusUrl?.includes("curseforge.com") ? "CurseForge" : "Nexus Mods")}
            onClick={() => {
              const target =
                m.nexusModId && m.nexusModId > 0
                  ? `https://www.nexusmods.com/runescapedragonwilds/mods/${m.nexusModId}`
                  : m.nexusUrl!;
              void openLink(target).catch(() => {});
            }}
            title={(m.nexusModId ?? 0) < 0 || m.nexusUrl?.includes("curseforge.com") ? "Open mod page on CurseForge" : "Open mod page on Nexus Mods"}
            className="p-1.5 rounded-lg text-zinc-400 hover:text-zinc-100 hover:bg-zinc-800"
          >
            <ProviderBadge
              provider={(m.nexusModId ?? 0) < 0 || m.nexusUrl?.includes("curseforge.com") ? "curseforge" : "nexus"}
              iconOnly
            />
          </button>
        )}
        <button
          type="button"
          onClick={onToggleMaster}
          aria-label={"Pin "+m.name+" as a master file"}
          aria-pressed={m.isMaster}
          title={m.isMaster ? "Unmark as Master File" : "Pin as Master File across profiles"}
          className={`p-1.5 rounded-lg transition-colors ${
            m.isMaster
              ? "text-amber-400 bg-amber-500/15"
              : "text-zinc-500 hover:text-amber-300 hover:bg-zinc-800"
          }`}
        >
          <Pin className="w-3.5 h-3.5" />
        </button>
        <button type="button" aria-label={"Actions for "+m.name} aria-haspopup="menu"
          onClick={e=>{const r=e.currentTarget.getBoundingClientRect();actions({mod:m,inspect:e.currentTarget.closest("[data-load-mod]")?.querySelector<HTMLButtonElement>("[data-inspect]"),x:r.right-230,y:r.bottom})}}
          className="p-1.5 rounded-lg text-zinc-400 hover:text-white hover:bg-white/10">
          <MoreHorizontal size={16}/>
        </button>
      </div>
    </div>
  );
}

function ProfileStores({ profile, save, close }: {
  profile: ProfileRecord;
  save: ProfilesViewProps["onUpdateProfileStores"];
  close: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const current = profile.targetStores?.length ? profile.targetStores : [profile.storePlatform];
  const [targets, setTargets] = useState(current);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    const el = dialog.current!;
    el.showModal();
    return () => el.close();
  }, []);

  async function apply() {
    setSaving(true);
    setError("");
    try {
      await save(profile.id, targets);
      close();
    } catch (err) {
      setError(String(err));
      setSaving(false);
    }
  }

  return (
    <dialog ref={dialog} aria-modal="true" aria-labelledby="profile-stores-heading"
      onCancel={event => { event.preventDefault(); if (!saving) close(); }}
      className="m-auto w-[26rem] rounded-2xl border border-white/10 bg-[#14141a] p-5 text-zinc-100 shadow-2xl backdrop:bg-black/70">
      <h2 id="profile-stores-heading" className="font-semibold">Profile stores</h2>
      <p className="mt-2 break-words text-xs leading-relaxed text-zinc-400">
        Choose which stores <strong className="text-zinc-200">{profile.name}</strong> targets.
        The top bar still controls where you deploy and launch.
      </p>
      <fieldset disabled={saving} className="my-4 divide-y divide-white/10 rounded-lg border border-white/10 bg-black/20 text-sm">
        {GAME_STORES.map(store => {
          const checked = targets.includes(store);
          return (
            <label key={store} className="flex items-center gap-3 px-3 py-3">
              <input type="checkbox" checked={checked} className="accent-amber-400"
                disabled={checked && targets.length === 1}
                onChange={() => setTargets(checked ? targets.filter(s => s !== store) : [...targets, store])} />
              {STORE_LABELS[store]}
              {store === targets[0] && <span className="ml-auto text-xs text-amber-200">Default</span>}
            </label>
          );
        })}
      </fieldset>
      {error && <p role="alert" className="mb-3 break-words text-xs text-rose-300">{error}</p>}
      <div className="flex justify-end gap-2 text-xs">
        <button disabled={saving} onClick={close} className="rounded-lg px-3 py-2 hover:bg-white/10">Cancel</button>
        <SaveButton saving={saving} disabled={targets.join() === current.join()} onClick={apply}>Save changes</SaveButton>
      </div>
    </dialog>
  );
}

export function ProfilesView({
  bulkToggle,deployNow,
  useInstalled,
  profiles,
  activeProfile,
  activeStore,
  activeInstallation,
  installations,
  directoryAudit,
  takeoverProgress,
  profileMods,
  allMods,
  pakConflicts,
  manifest,
  onBrowseArchive,
  onCreateProfile,
  onCloneToStore,
  onMigrated,
  onImportGameFolder,
  onSendToDesktop,
  onUpdateProfileStores,
  onUpdateModTags,
  onDeleteProfile,
  onToggleModEnabled,
  onToggleModMaster,
  onReorderLane, onPlan, hasPlan, updates, updateBusy, nexusKey, onDownloadUpdate, onUpdatePage, onChooseUpdate,
  onDeleteMod,
  onRefresh,
  onPurgeVanilla,
  onEndorseMod,
  onDismissEndorse,
  onAuditMod,
  onEditOwnedMod,
  onOpenRsSaves,
}: ProfilesViewProps) {
  const [target,setTarget]=useState<RowTarget>();
  const [packageTarget,setPackageTarget]=useState<PackageModTarget|null>(null);
  const [reportTarget,setReportTarget]=useState<ReportModContext|null>(null);
  const [review,showReview]=useState<ModUpdate|"history">();
  const updateBadge=(id:string)=><>
    <UpdateBadge update={updates.current.find(u=>u.installed.id===id)} show={showReview}/>
    <GitHubBadge tag={updates.github?.get(id)} choose={()=>{
      const row=profileMods.find(e=>e.modId===id);
      if(row)onChooseUpdate(row.modRecord);
    }}/>
  </>;
  const [orderError,setOrderError]=useState("");
  const [reordering,setReordering]=useState(false);
  const [laneTab, setLaneTab] = useRemember<LaneTab>("profile.lane","ue4ss");
  const [matching,setMatching]=useState(false);
  const [sortModalOpen,setSortModalOpen]=useState(false);
  const [archiveTarget,setArchiveTarget]=useState<ArchiveTarget|null>(null);
  const autoPolicy = useAutoUpdatePolicy();
  const isAdvanced = useAdvancedSettings().uiMode === "advanced";
  const profileScopeId = activeProfile ? `profile:${activeProfile.id}` : "profile";
  const matchRows=useMemo(()=>profileMods.map(({modRecord:m})=>({
    managedId:m.id,name:m.name,lane:m.lane,folderName:m.folderName,version:m.version,project:m.nexusModId,page:m.nexusUrl
  })),[profileMods]);
  const [tagFilter, setTagFilter] = useRemember<string>("profile.tags","all");
  const [customTags, setCustomTags] = useState<string[]>(() =>
    safeStorageJson<string[]>(
      "dw_custom_tags",
      [],
      (v): v is string[] => Array.isArray(v) && v.every((t): t is string => typeof t === "string")
    )
  );
  const [addingGlobalTag, setAddingGlobalTag] = useState(false);
  const [globalTagDraft, setGlobalTagDraft] = useState("");
  const [libraryTagModId, setLibraryTagModId] = useState<string | null>(null);
  const [libraryTagDraft, setLibraryTagDraft] = useState("");
  const itemMenu = useItemMenu();
  const [editStores, setEditStores] = useState(false);
  const profileActions = useRef<HTMLButtonElement>(null);
  const [showNewProfile, setShowNewProfile] = useState(false);
  const [newName, setNewName] = useState("");
  const [newDesc, setNewDesc] = useState("");
  const [newStore, setNewStore] = useState<GamePlatform>(activeStore);
  const [newExcludeMasters, setNewExcludeMasters] = useState(false);
  const [cloneFromId, setCloneFromId] = useState<string>("");

  // Import Existing Game Folder Modal state
  const [showImportGame, setShowImportGame] = useState(false);
  const [migration,setMigration]=useState(false);
  const [importDir, setImportDir] = useState(activeInstallation?.rootPath ?? "");
  const [importStore, setImportStore] = useState<GamePlatform>(activeStore);
  const [importName, setImportName] = useState("");
  const [importPreview, setImportPreview] = useState<GameImportPreview | null>(null);
  const [importMods, setImportMods] = useState(true);
  const [importSaves, setImportSaves] = useState(true);
  const [importIni, setImportIni] = useState(true);
  const [convertJunctions, setConvertJunctions] = useState(true);
  const [importing, setImporting] = useState(false);
  const [importError, setImportError] = useState("");

  // Sync / Clone to Another Store Modal state
  const [showStoreSync, setShowStoreSync] = useState(false);
  const [targetStore, setTargetStore] = useState<GamePlatform>(
    activeStore === "gamepass" ? "steam" : "gamepass"
  );
  const [syncProfileName, setSyncProfileName] = useState("");

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 5 } }),
    useSensor(KeyboardSensor,{coordinateGetter:sortableKeyboardCoordinates})
  );

  const laneFilter = (lane: ModLane, tab = laneTab): boolean => {
    switch (tab) {
      case "ue4ss":
        return lane === "ue4ss_core" || lane === "ue4ss_mod";
      case "runeschema":
        return lane === "runeschema_mod";
      case "paks":
        return lane === "vanilla_pak";
      case "loose":
        return lane === "loose_config";
      default:
        return true;
    }
  };

  const availableTags = useMemo(() => {
    const s = new Set<string>(customTags);
    allMods.forEach((m) => (m.tags ?? []).forEach((t) => s.add(t)));
    return Array.from(s).sort((a, b) => a.localeCompare(b));
  }, [allMods, customTags]);

  function handleAddGlobalTag(e: React.FormEvent) {
    e.preventDefault();
    const cleaned = globalTagDraft.trim().replace(/^#/, "");
    if (cleaned && !availableTags.some((t) => t.toLowerCase() === cleaned.toLowerCase())) {
      const next = [...customTags, cleaned];
      setCustomTags(next);
      safeStorageSet("dw_custom_tags", JSON.stringify(next));
      setTagFilter(cleaned);
    } else if (cleaned) {
      setTagFilter(cleaned);
    }
    setGlobalTagDraft("");
    setAddingGlobalTag(false);
  }

  function handleRemoveCustomTag(tag: string) {
    const next = customTags.filter((t) => t !== tag);
    setCustomTags(next);
    safeStorageSet("dw_custom_tags", JSON.stringify(next));
    if (tagFilter === tag) setTagFilter("all");
  }

  const categories=useModCategories();
  const ue=usePaneFilters("profile","UE4SS",categories.shared);
  const rs=usePaneFilters("profile","RuneSchema",categories.shared);
  const [query,setQuery]=useRemember("profile.search","");
  const term=query.trim().toLowerCase();
  function matches(m:ModRecord){return !term||[m.name,m.folderName,m.author,m.version,...(m.tags??[])].join(" ").toLowerCase().includes(term)}
  const manual=categories.manual && tagFilter==="all"&&!term;
  const byMod = useMemo(()=>new Map(profileMods.map(m=>[m.modId,m])),[profileMods]);
  const filteredAllMods = useMemo(
    () =>
      categories.organize(
        allMods.filter(
          (m) => matches(m) && (tagFilter === "all" || m.tags?.includes(tagFilter))
        ),
        (m) => ({
          id: m.id,
          name: m.name,
          lane: m.lane,
          version: m.version,
          enabled: byMod.get(m.id)?.enabled,
        })
      ),
    [allMods, byMod, categories, tagFilter, term]
  );
  const layout=useModLayout();
  const thumbnails=useModThumbnails();
  const onLoadTab=laneTab==="ue4ss"||laneTab==="runeschema";
  const split=layout.split&&onLoadTab;
  const smart=layout.smart&&onLoadTab;
  const entriesByTab = useMemo(() => {
    const compute = (tab: LaneTab) => {
      const pane = split ? (tab === "ue4ss" ? ue : rs) : null;
      const laneEntries = (pane ?? categories).organize(
        profileMods.filter(
          (e) =>
            (pane
              ? pane.matches(
                  [
                    e.modRecord.name,
                    e.modRecord.folderName,
                    e.modRecord.author,
                    e.modRecord.version,
                    categories.category(e.modId),
                    ...(e.modRecord.tags ?? []),
                  ].join(" ")
                )
              : matches(e.modRecord)) &&
            laneFilter(e.modRecord.lane, tab) &&
            (tagFilter === "all" || e.modRecord.tags?.includes(tagFilter))
        ),
        (e) => ({
          id: e.modId,
          name: e.modRecord.name,
          lane: e.modRecord.lane,
          version: e.modRecord.version,
          enabled: e.enabled,
        })
      );
      if (pane ? pane.manual && tagFilter === "all" : manual) {
        laneEntries.sort(
          (a, b) => Number(pinned(b.modRecord)) - Number(pinned(a.modRecord))
        );
      }
      return laneEntries;
    };
    if (split || smart) {
      const ueEntries = compute("ue4ss");
      const rsEntries = compute("runeschema");
      return {
        ue4ss: ueEntries,
        runeschema: rsEntries,
        active: smart ? [...ueEntries, ...rsEntries] : laneTab === "ue4ss" ? ueEntries : rsEntries,
      };
    }
    const active = compute(laneTab);
    return { ue4ss: active, runeschema: active, active };
  }, [profileMods, split, smart, ue, rs, categories, tagFilter, term, manual, laneTab]);
  const laneEntries = entriesByTab.active;
  const bulk=useBulk((split?[...entriesByTab.ue4ss,...entriesByTab.runeschema]:laneEntries)
    .filter(e=>!pinned(e.modRecord)).map(e=>({id:e.modId,name:e.modRecord.name,enabled:e.enabled})),
    updateBusy||reordering,bulkToggle,activeProfile?.name||"this profile");

  function profileEntryToSmartInput(e: ProfileModEntry): SmartModInput<ProfileModEntry> {
    const m = e.modRecord;
    const s = sourceFor({
      managedId: m.id,
      project: m.nexusModId,
      page: m.nexusUrl,
      version: m.version,
      receipt: { archive: m.archiveName ?? undefined, file: m.nexusFileId, project: m.nexusModId, version: m.version },
    });
    const effProj = s.project ?? m.nexusModId ?? null;
    const snap = effProj ? cachedSnapshot({ project: effProj, file: s.file ?? m.nexusFileId ?? undefined, page: "" }) : undefined;
    return {
      id: e.modId,
      key: profileKey(m.id),
      name: m.name,
      folderName: m.folderName,
      lane: m.lane,
      path: m.stagingPath,
      enabled: e.enabled,
      protected: pinned(m),
      master: m.isMaster,
      author: authorFor({ managedId: m.id, project: effProj ?? undefined, page: m.nexusUrl, version: m.version }, m.author) || null,
      version: m.version,
      project: effProj,
      fileId: s.file ?? m.nexusFileId ?? null,
      archiveName: m.archiveName ?? null,
      hasUpdate: Boolean(updates.current.some((u) => u.installed.id === e.modId) || updates.github?.has(e.modId)),
      masterTitle: snap?.title ?? null,
      raw: e,
    };
  }

  async function deleteProfileModSmart(modId: string) {
    const allInputs = profileMods.map(profileEntryToSmartInput);
    const self = allInputs.find((x) => x.id === modId);
    const companions = self ? findBundleCompanions(self, allInputs) : [];
    if (companions.length > 0 && self) {
      const targets = [self, ...companions];
      const summary = targets
        .map((t) => `• [${LANE_LABELS[t.raw.modRecord.lane] || t.lane}] ${t.name}`)
        .join("\n");
      if (
        await confirm(
          `This mod has ${targets.length} linked parts across loaders. Remove all ${targets.length} parts cleanly so no files are left behind?\n\n${summary}`,
          { title: `Delete ${targets.length} linked parts`, kind: "warning", okLabel: `Delete all (${targets.length})` }
        )
      ) {
        for (const t of targets) {
          await onDeleteMod(t.id);
        }
        return;
      }
      return;
    }
    await onDeleteMod(modId);
  }

  const profileSmartGroups = useMemo(
    () => (smart ? buildSmartModGroups(laneEntries.map(profileEntryToSmartInput)) : []),
    [smart, laneEntries, updates.current, updates.github]
  );

  const profileLoadOrderAnalysis = useMemo(
    () =>
      analyzeAndSortLoadOrder(
        profileMods.map((e) => {
          const m = e.modRecord;
          const s = sourceFor({
            managedId: m.id,
            project: m.nexusModId,
            page: m.nexusUrl,
            version: m.version,
            receipt: {
              archive: m.archiveName ?? undefined,
              file: m.nexusFileId,
              project: m.nexusModId,
              version: m.version,
            },
          });
          const effProj = s.project ?? m.nexusModId ?? null;
          const snap = effProj
            ? cachedSnapshot({ project: effProj, file: s.file ?? m.nexusFileId ?? undefined, page: "" })
            : undefined;
          return {
            id: e.modId,
            name: m.name,
            folderName: m.folderName,
            lane: m.lane,
            enabled: e.enabled,
            isMaster: m.isMaster,
            protected: pinned(m),
            movable: !pinned(m),
            project: effProj,
            onlineRequires: snap?.requirements ?? [],
          };
        })
      ),
    [profileMods]
  );
  function loadList(rows: ProfileModEntry[],canMove=manual){
    const movable=rows.filter(e=>!pinned(e.modRecord));
    return (
          <Selection.Provider value={bulk.mode}><DndContext
            sensors={sensors}
            collisionDetection={closestCenter}
            onDragEnd={event=>handleDragEnd(event,movable,canMove)}
          >
            <SortableContext
              items={movable.map((e) => e.modId)}
              strategy={verticalListSortingStrategy}
            >
              <div className="space-y-2">
                {rows.map((entry, idx) => (
                  <SortableModRow
                    compact={split}
                    showThumbnails={thumbnails.enabled}
                    hasUpdate={Boolean(updates.current.some(u=>u.installed.id===entry.modId)||updates.github?.has(entry.modId))}
                    loadOrder={loadOrderNames}
                    siblings={profileSiblings}
                    depInfo={profileLoadOrderAnalysis.byId.get(entry.modId)}
                    onOpenSort={() => setSortModalOpen(true)}
                    autoPolicy={autoPolicy}
                    scopeId={profileScopeId}
                    onOpenArchives={() =>
                      setArchiveTarget({
                        modKey: entry.modId,
                        modName: entry.modRecord.name,
                        lane: entry.modRecord.lane,
                        path: entry.modRecord.stagingPath,
                        version: entry.modRecord.version,
                      })
                    }
                    onToggleMods={toggleFamilyProfileMods}
                    onUninstallMods={uninstallFamilyProfileMods}
                    updateBadge={updateBadge(entry.modId)}
                    category={categories.picker(entry.modId,entry.modRecord.name)}
                    locked={!canMove||reordering||!!bulk.mode}
                    key={entry.modId}
                    entry={entry}
                    index={idx}
                    onToggleEnabled={() =>
                      onToggleModEnabled(entry.modId, !entry.enabled)
                    }
                    onToggleMaster={() =>
                      onToggleModMaster(entry.modId, !entry.modRecord.isMaster)
                    }
                    actions={setTarget}
                    onEndorse={() => onEndorseMod(entry.modId)}
                    onUpdateTags={(tags) => onUpdateModTags(entry.modId, tags)}
                  />
                ))}
              </div>
            </SortableContext>
          </DndContext></Selection.Provider>
    );
  }
  const loadOrderNames = useMemo(() => {
    const set = new Set<string>();
    for (const e of profileMods) {
      if (!e.enabled) continue;
      set.add(e.modRecord.name);
      set.add(e.modRecord.folderName);
      if (e.modRecord.lane === "ue4ss_mod" || e.modRecord.lane === "ue4ss_core") set.add("UE4SS");
      if (e.modRecord.lane === "runeschema_mod" || e.modRecord.lane === "runeschema_core") set.add("RuneSchema");
    }
    if (directoryAudit?.hasUe4ssCore) set.add("UE4SS");
    if (directoryAudit?.hasRuneschemaCore) set.add("RuneSchema");
    return [...set];
  }, [profileMods, directoryAudit]);
  const profileSiblings = useMemo<LocalModRef[]>(() => {
    const enabledMap = new Map(profileMods.map((e) => [e.modId, e.enabled]));
    const sourceList = allMods.length ? allMods : profileMods.map((e) => e.modRecord);
    return sourceList.map((m) => {
      const s = sourceFor({
        managedId: m.id,
        project: m.nexusModId,
        page: m.nexusUrl,
        version: m.version,
        receipt: { archive: m.archiveName ?? undefined, file: m.nexusFileId, project: m.nexusModId, version: m.version },
      });
      return {
        key: profileKey(m.id),
        name: m.name,
        folderName: m.folderName,
        path: m.stagingPath,
        managedId: m.id,
        managedProfile: activeProfile?.id,
        enabled: enabledMap.get(m.id) ?? false,
        receiptArchive: m.archiveName ?? undefined,
        author: authorFor({ managedId: m.id, project: m.nexusModId, page: m.nexusUrl, version: m.version }, m.author) || undefined,
        version: m.version,
        linkedProject: s.project ?? null,
        linkedFileId: s.file ?? null,
      };
    });
  }, [allMods, profileMods, activeProfile?.id]);
  async function toggleFamilyProfileMods(targets: LocalModRef[], enabled: boolean) {
    const ids = targets.map((t) => t.managedId).filter((id): id is string => Boolean(id));
    if (ids.length) await bulkToggle(ids, enabled);
  }
  async function uninstallFamilyProfileMods(targets: LocalModRef[]) {
    const ids = targets.map((t) => t.managedId).filter((id): id is string => Boolean(id));
    if (!ids.length) return;
    if (
      !(await confirm(
        `Delete all ${ids.length} bundled mods from staging and every profile?\n\n` +
          targets.map((t) => `• ${t.name} (${t.folderName || t.key})`).join("\n"),
        { title: `Uninstall ${ids.length} bundled mods?`, kind: "warning", okLabel: `Delete all (${ids.length})` }
      ))
    ) {
      return;
    }
    for (const id of ids) {
      await api.deleteMod(id);
    }
    await onRefresh?.();
  }
  const endorseReminders = useMemo(
    () =>
      profileMods.filter(
        (e) =>
          e.enabled &&
          (e.modRecord.nexusModId ?? 0) > 0 &&
          e.modRecord.endorseStatus === "unendorsed"
      ),
    [profileMods]
  );

  const counts = useMemo(() => {
    const c = { ue4ss: 0, runeschema: 0, paks: 0, loose: 0 };
    profileMods.forEach((e) => {
      if (e.modRecord.lane === "ue4ss_core" || e.modRecord.lane === "ue4ss_mod") c.ue4ss++;
      else if (e.modRecord.lane === "runeschema_mod") c.runeschema++;
      else if (e.modRecord.lane === "vanilla_pak") c.paks++;
      else if (e.modRecord.lane === "loose_config") c.loose++;
    });
    return c;
  }, [profileMods]);

  async function handleDragEnd(event: DragEndEvent, movable:ProfileModEntry[],canMove:boolean) {
    const { active, over } = event;
    if (!over || active.id === over.id) return;
    if(!canMove||reordering)return;
    const from=movable.findIndex(e=>e.modId===active.id);
    const to=movable.findIndex(e=>e.modId===over.id);
    if(from<0||to<0)return;
    setReordering(true);setOrderError("");
    try{await onReorderLane(arrayMove(movable,from,to).map(e=>e.modId))}
    catch(error){setOrderError(String(error))}
    finally{setReordering(false)}
  }

  async function handleCreateProfileSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!newName.trim()) return;
    await onCreateProfile(
      newName.trim(),
      newDesc.trim(),
      newExcludeMasters,
      cloneFromId || null,
      newStore
    );
    setNewName("");
    setNewDesc("");
    setNewExcludeMasters(false);
    setCloneFromId("");
    setShowNewProfile(false);
  }

  async function scanImportFolder(dir: string, store: GamePlatform) {
    if (!dir.trim()) return;
    const prev = await api.previewGameImport(dir.trim(), store);
    setImportPreview(prev);
    if (prev.isValid && prev.detectedPlatform !== store) {
      setImportStore(prev.detectedPlatform);
    }
  }

  useEffect(() => {
    if (!showNewProfile && !showImportGame && !showStoreSync) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      if (showStoreSync) {
        e.preventDefault();
        setShowStoreSync(false);
      } else if (showImportGame && !importing) {
        e.preventDefault();
        setShowImportGame(false);
      } else if (showNewProfile) {
        e.preventDefault();
        setShowNewProfile(false);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [showNewProfile, showImportGame, showStoreSync, importing]);

  function openTakeoverModal(dir?: string, store?: GamePlatform) {
    const targetDir = dir ?? activeInstallation?.rootPath ?? "";
    const targetPlatform = store ?? activeStore;
    setImportDir(targetDir);
    setImportStore(targetPlatform);
    setImportName(`Adopted ${STORE_SHORT[targetPlatform]} Setup`);
    setConvertJunctions(true);
    setImportError("");
    setShowImportGame(true);
    if (targetDir) {
      scanImportFolder(targetDir, targetPlatform).catch(() => {});
    }
  }

  async function handleBrowseImportFolder() {
    setImportError("");
    try {
      const selected = await open({ directory: true, multiple: false });
      if (typeof selected === "string") {
        setImportDir(selected);
        await scanImportFolder(selected, importStore);
      }
    } catch (err) {
      setImportError(String(err));
    }
  }

  async function handleRunImport(e: React.FormEvent) {
    e.preventDefault();
    if (!importDir.trim()) return;
    setImporting(true);
    try {
      await onImportGameFolder({
        gameDir: importDir.trim(),
        platform: importStore,
        profileName: importName.trim() || `Imported (${STORE_SHORT[importStore]})`,
        importMods,
        importSaves,
        importEngineIni: importIni,
        convertToManagedJunctions: convertJunctions,
        keepLoaders: true,
      });
      setShowImportGame(false);
      setImportPreview(null);
      setImportName("");
    } finally {
      setImporting(false);
    }
  }

  async function handleRunStoreSync(e: React.FormEvent) {
    e.preventDefault();
    if (!activeProfile) return;
    await onCloneToStore(
      activeProfile.id,
      syncProfileName.trim() || `${activeProfile.name} (${STORE_SHORT[targetStore]})`,
      targetStore
    );
    setShowStoreSync(false);
    setSyncProfileName("");
  }


  const dedicated = Boolean(hostedWorld(activeProfile));
  const verifiedAuthor = useVerifiedAuthor();
  const reviewFolder = !dedicated && directoryAudit && (directoryAudit.unmanagedCount > 0 || directoryAudit.externalManager);
  const detectedFolders = installations.filter(inst => inst.isValid);

  return (
    <div className={"space-y-5 mx-auto "+(split?"max-w-7xl":"max-w-5xl")}>
      {target&&<ModActions update={onChooseUpdate} target={target} enabled={profileMods.some(e=>e.modId===target.mod.id&&e.enabled)}
        close={()=>setTarget(undefined)} toggle={onToggleModEnabled} remove={deleteProfileModSmart}
        siblings={profileSiblings}
        profileScopeId={profileScopeId}
        onOpenArchives={(m) =>
          setArchiveTarget({
            modKey: m.id,
            modName: m.name,
            lane: m.lane,
            path: m.stagingPath,
            version: m.version,
          })
        }
        onVersionMatched={()=>{ void onRefresh?.(); updates.check(); }}
        onPackage={(pkg)=>setPackageTarget(pkg)}
        onAudit={onAuditMod}
        onEditOwnedMod={onEditOwnedMod}
        onReport={(rep)=>setReportTarget(rep)}/>}
      {packageTarget&&<PackageModModal target={packageTarget} onClose={()=>setPackageTarget(null)}
        onSourceCleaned={()=>{ void onRefresh?.(); }}/>}
      {reportTarget&&<ReportModModal mod={reportTarget} onClose={()=>setReportTarget(null)}/>}
      {migration&&<ManagerImport plan={onPlan} close={()=>setMigration(false)} done={onMigrated} assign={categories.importCategories}/>}
      {/* Header + Profile Actions */}
      <div className="flex flex-wrap items-center justify-between gap-3" {...(!dedicated && activeProfile && itemMenu(activeProfile.name, [
        {label:"Profile stores", icon:Store, run:()=>setEditStores(true)},
        {label:"Create desktop shortcut", icon:MonitorDown, run:()=>onSendToDesktop(activeProfile.id)},
        {label:"Duplicate profile…", icon:Layers, run:()=>{
          setNewStore(activeStore); setCloneFromId(activeProfile.id); setShowNewProfile(true);
        }},
        {label:"Copy to another store", icon:ArrowLeftRight, run:()=>{
          const store = activeProfile.storePlatform === "gamepass" ? "steam" : "gamepass";
          setTargetStore(store);
          setSyncProfileName(activeProfile.name + " (" + STORE_SHORT[store] + ")");
          setShowStoreSync(true);
        }},
        {label:"Purge to vanilla…", icon:Sparkles, danger:true, run:async()=>{
          if (await confirm("Remove the currently deployed mods from the game folder?", {title:"Purge to vanilla?",kind:"warning",okLabel:"Purge mods"})) await onPurgeVanilla();
        }},
        profiles.length>1 && !activeProfile.isActive && {label:"Delete profile…", icon:Trash2, danger:true, run:async()=>{
          if (await confirm("Delete the profile “" + activeProfile.name + "”?", {title:"Delete profile?",kind:"warning",okLabel:"Delete profile"})) await onDeleteProfile(activeProfile.id);
        }},
      ]))}>
        <div>
          <div className="flex flex-wrap items-center gap-3"><h1 className="text-xl font-semibold text-zinc-100">Profiles &amp; Mods</h1><span role="status" className="text-xs text-zinc-400">{reordering ? "Saving order…" : "Load order saves automatically"}</span></div>
          <p className="text-xs text-zinc-400 mt-0.5">
            {!dedicated&&<button type="button" role="switch" aria-checked={false} aria-label="Launch as installed"
              onClick={useInstalled} title="Manage the current game folder without deploying a profile" className="inline-flex items-center gap-2 mr-3 text-zinc-300 align-middle">
              <span className="w-7 h-4 flex items-center px-0.5 rounded-full bg-white/10"><span className="w-3 h-3 rounded-full bg-zinc-400"/></span>Launch as installed
            </button>}
            {dedicated ? "Staged mods apply when this server starts." : manifest
              ? manifest.profileId === activeProfile?.id
                ? `Deployed · ${manifest.entries.length} managed links`
                : `Currently deployed · ${manifest.profileName}`
              : "No profile deployed"}
            {activeProfile?.syncEndpoint
              ? ` • Synced from ${activeProfile.syncEndpoint}`
              : ""}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 relative">
          {!dedicated&&activeProfile&&<DeploymentReview profileId={activeProfile.id} restore={bulkToggle} name={activeProfile.name} rows={profileMods} manifest={manifest} conflicts={pakConflicts} deploy={deployNow} busy={updateBusy}/>}
          {activeProfile&&<LoaderSettings key={activeProfile.id+activeStore} profileId={activeProfile.id} name={activeProfile.name} server={dedicated}/>}
          {hasPlan&&<button type="button" onClick={()=>onPlan()} className="px-3 py-1.5 rounded-lg text-xs text-amber-200 bg-amber-400/10">Resume plan</button>}
          <button type="button" title="Import from Relic, Vortex, MO2, a game folder or a collection" className="px-3 py-1.5 rounded-lg text-xs font-medium border border-amber-200/25 hover:bg-amber-200/10 text-amber-200" onClick={()=>setMigration(true)}>Import mods</button>
          {!dedicated && !reviewFolder && <button
            type="button"
            onClick={() => openTakeoverModal()}
            className="px-3 py-1.5 rounded-lg text-xs font-medium bg-white/[0.05] hover:bg-white/[0.1] text-zinc-200 border border-white/[0.08] inline-flex items-center gap-1.5 transition-colors"
          >
            <FolderInput className="w-3.5 h-3.5 text-amber-400" /> Manage game folder
          </button>}
          <button
            type="button"
            onClick={() => {
              setNewStore(activeStore);
              setCloneFromId("");
              setShowNewProfile(true);
            }}
            className="px-3 py-1.5 rounded-lg text-xs font-medium bg-white/[0.05] hover:bg-white/[0.1] text-zinc-200 border border-white/[0.08] inline-flex items-center gap-1.5 transition-colors"
          >
            <Plus className="w-3.5 h-3.5" /> {dedicated ? "New client profile" : "New profile"}
          </button>

          {!dedicated && activeProfile && <button
            ref={profileActions} type="button" aria-label="More profile actions" aria-haspopup="menu"
            title="More profile actions" className="rounded-lg border border-white/10 bg-white/5 p-1.5 text-zinc-300 hover:bg-white/10"
            onClick={e=>e.currentTarget.dispatchEvent(new MouseEvent("contextmenu",{bubbles:true,cancelable:true}))}
          ><MoreHorizontal size={16}/></button>}
        </div>
      </div>

      {editStores && activeProfile && (
        <ProfileStores key={activeProfile.id} profile={activeProfile} save={onUpdateProfileStores}
          close={() => { setEditStores(false); profileActions.current?.focus(); }} />
      )}

      <ArchiveDrop browse={onBrowseArchive} disabled={updateBusy}/>

      {directoryAudit && reviewFolder && (
          <div className="rounded-xl border border-amber-500/50 bg-amber-500/10 p-4 flex flex-wrap items-center justify-between gap-4">
            <div className="space-y-1 min-w-0 flex-1">
              <div className="text-xs font-semibold text-amber-200 flex items-center gap-2 flex-wrap">
                <FolderInput className="w-4 h-4 text-amber-400 shrink-0" />
                <span>
                  {directoryAudit.unmanagedCount > 0
                    ? `${directoryAudit.unmanagedCount} unmanaged mod${directoryAudit.unmanagedCount === 1 ? "" : "s"} in the game folder`
                    : "Another mod manager controls this folder"}
                </span>
                {directoryAudit.externalManager && (
                  <span className="px-2 py-0.5 rounded bg-rose-500/20 text-rose-200 border border-rose-500/30 text-[10px]">
                    {directoryAudit.externalManager} Detected
                  </span>
                )}
              </div>
              <div className="text-xs text-zinc-300">
                {[
                  directoryAudit.hasUe4ssCore && !directoryAudit.ue4ssCoreManaged
                    ? "UE4SS Core"
                    : null,
                  directoryAudit.hasRuneschemaCore &&
                  !directoryAudit.runeschemaCoreManaged
                    ? "RuneSchema Core"
                    : null,
                  directoryAudit.ue4ssMods.filter((m) => !m.isManaged).length > 0
                    ? `${
                        directoryAudit.ue4ssMods.filter((m) => !m.isManaged)
                          .length
                      } UE4SS`
                    : null,
                  directoryAudit.runeschemaMods.filter((m) => !m.isManaged)
                    .length > 0
                    ? `${
                        directoryAudit.runeschemaMods.filter((m) => !m.isManaged)
                          .length
                      } RuneSchema`
                    : null,
                  directoryAudit.pakMods.filter((m) => !m.isManaged).length > 0
                    ? `${
                        directoryAudit.pakMods.filter((m) => !m.isManaged).length
                      } Paks`
                    : null,
                ]
                  .filter(Boolean)
                  .join(" · ") || "External mod files"}. Review the files before copying them or letting Sync manage the folder.
              </div>
            </div>
            <button
              type="button"
              onClick={() =>
                openTakeoverModal(
                  directoryAudit.normalizedRoot,
                  directoryAudit.detectedPlatform
                )
              }
              className="px-4 py-2 rounded-lg bg-amber-500 hover:bg-amber-400 text-zinc-950 text-xs font-semibold shrink-0 inline-flex items-center gap-1.5"
            >
              <FolderInput className="w-3.5 h-3.5" /> Review folder
            </button>
          </div>
        )}

      {/* Game Pass (WinGDK) UE4SS Signatures Requirement Notice */}
      {!dedicated && activeStore === "gamepass" &&
        !activeProfile?.excludeMasters &&
        profileMods.some(
          (e) =>
            e.enabled &&
            (e.modRecord.lane === "ue4ss_core" ||
              e.modRecord.lane === "ue4ss_mod" ||
              e.modRecord.lane === "runeschema_core" ||
              e.modRecord.lane === "runeschema_mod")
        ) &&
        !profileMods.some(
          (e) =>
            e.enabled &&
            e.modRecord.lane === "ue4ss_core" &&
            (e.modRecord.tags ?? []).some((t) =>
              t.toLowerCase().includes("signature")
            )
        ) &&
        (directoryAudit?.ue4ssSigCount ?? 0) === 0 && (
          <div className="rounded-xl border border-amber-500/40 bg-amber-500/10 p-3.5 flex flex-wrap items-center justify-between gap-3 text-xs">
            <div className="flex items-start gap-2.5 text-amber-100 min-w-0 flex-1">
              <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
              <div>
                <span className="font-semibold">
                  Game Pass (WinGDK) requires{" "}
                  <span className="font-mono">UE4SS_Signatures</span>
                </span>{" "}
                — Import your game folder or add a Game Pass UE4SS signatures archive below.
              </div>
            </div>
          </div>
        )}



      {/* Endorsement Reminder Banner */}
      {endorseReminders.length > 0 && (
        <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 p-3.5 flex items-center justify-between gap-4">
          <div className="flex items-center gap-2.5 text-xs text-amber-200">
            <Heart className="w-4 h-4 text-amber-400 shrink-0" />
            <span>
              <strong>Support Mod Authors:</strong> You have{" "}
              {endorseReminders.length} active Nexus mod
              {endorseReminders.length > 1 ? "s" : ""} in your load order not yet endorsed (
              {endorseReminders
                .slice(0, 2)
                .map((e) => e.modRecord.name)
                .join(", ")}
              {endorseReminders.length > 2 ? "..." : ""}).
            </span>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => onEndorseMod(endorseReminders[0].modId)}
              className="px-2.5 py-1 rounded-lg bg-amber-500 hover:bg-amber-400 text-zinc-950 text-xs font-semibold"
            >
              Endorse {endorseReminders[0].modRecord.name}
            </button>
            <button
              type="button"
              aria-label="Dismiss endorsement reminder"
              onClick={() => onDismissEndorse(endorseReminders[0].modId)}
              className="p-1 text-amber-300/70 hover:text-amber-200"
              title="Dismiss reminder for this mod"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      )}

      {/* Pak Conflict Warning */}
      {pakConflicts.length > 0 && (
        <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 p-3.5 text-xs text-rose-200 space-y-1">
          <div className="font-semibold flex items-center gap-1.5">
            <AlertTriangle className="w-4 h-4 text-rose-400" />
            Vanilla Pak Load Order Overrides Detected
          </div>
          {pakConflicts.map((c) => (
            <div key={c.filename} className="text-rose-200/90">
              <span className="font-mono">{c.filename}</span> provided by{" "}
              {c.modNames.join(" → ")} — <strong>{c.winner}</strong> wins (loads last).
            </div>
          ))}
        </div>
      )}

      <CoreFrameworksCard
        compact
        platform={activeStore}
        folder={activeInstallation?.isValid ? activeInstallation.rootPath : null}
        onChanged={onRefresh ? () => void onRefresh() : undefined}
        onOpenRsSaves={onOpenRsSaves}
      />

      {profileMods.length>0 && <UpdateToolbar state={updates} selected={review} show={showReview}
        busy={updateBusy} nexusKey={nexusKey} onDownload={onDownloadUpdate} onPage={onUpdatePage}/>}
      {/* Crisp Underlined Load Order Tabs */}
      <div className="flex items-center gap-1 border-b border-white/[0.07] overflow-x-auto">
        {(
          [
            ["ue4ss", "UE4SS", counts.ue4ss],
            ["runeschema", "RuneSchema", counts.runeschema],
            ["paks", "Vanilla Paks", counts.paks],
            ...((isAdvanced || counts.loose > 0) ? ([["loose", "Loose", counts.loose]] as [LaneTab, string, number][]) : []),
            ["library", "All Staged", allMods.length],
          ] as [LaneTab, string, number][]
        ).map(([id, label, count]) => {
          if((layout.split||layout.smart)&&id==="runeschema")return null;
          const together=(layout.split||layout.smart)&&id==="ue4ss";
          if(together){label="Load order";count+=counts.runeschema}
          const active = !matching && (laneTab === id || (together&&onLoadTab));
          const available = profileMods.filter(e=>
            (updates.github?.has(e.modId)||updates.current.some(u=>u.installed.id===e.modId))
              && (laneFilter(e.modRecord.lane,id)||(together&&laneFilter(e.modRecord.lane,"runeschema")))).length;
          return (
            <button
              key={id}
              type="button"
              onClick={() => {setMatching(false);setLaneTab(id)}}
              className={`relative px-3.5 py-2.5 text-xs font-medium whitespace-nowrap transition-colors inline-flex items-center gap-2 ${
                active ? "text-zinc-100" : "text-zinc-400 hover:text-zinc-200"
              }`}
            >
              <span>{label}</span>
              <span
                className={`px-1.5 py-0.2 rounded-full text-[10px] font-mono ${
                  active
                    ? "bg-amber-500/20 text-amber-300"
                    : "bg-white/[0.06] text-zinc-500"
                }`}
              >
                {count}
              </span>
              {available>0 && <span className="text-[11px] text-amber-200">{available} {available===1?"update":"updates"}</span>}
              {active && (
                <span className="absolute left-2 right-2 bottom-0 h-[2px] rounded-t-full bg-amber-400" />
              )}
            </button>
          );
        })}
        {!matching && profileMods.length > 1 && (isAdvanced || profileLoadOrderAnalysis.totalMoves > 0 || profileLoadOrderAnalysis.outOfOrderDeps.length > 0 || profileLoadOrderAnalysis.missingDeps.length > 0 || profileLoadOrderAnalysis.disabledDeps.length > 0) && (
          <button
            type="button"
            disabled={updateBusy || reordering}
            onClick={() => setSortModalOpen(true)}
            className={
              profileLoadOrderAnalysis.totalMoves > 0 || profileLoadOrderAnalysis.outOfOrderDeps.length > 0
                ? "ml-auto inline-flex h-8 items-center gap-1.5 rounded-lg border border-amber-300/45 bg-amber-400/15 hover:bg-amber-400/25 px-2.5 text-xs font-semibold text-amber-100 disabled:opacity-50 transition-colors"
                : "ml-auto inline-flex h-8 items-center gap-1.5 rounded-lg border border-white/10 bg-white/[.04] hover:bg-white/[.08] px-2.5 text-xs text-zinc-200 disabled:opacity-50 transition-colors"
            }
            title="Analyze dependencies and sort primary / main files ahead of dependent mods (LOOT-style)"
          >
            <ArrowUpDown size={13} />
            Sort Load Order
            {profileLoadOrderAnalysis.totalMoves > 0 && (
              <span className="rounded-full bg-amber-300/25 px-1.5 py-0.2 text-[10px] font-bold">
                {profileLoadOrderAnalysis.totalMoves}
              </span>
            )}
          </button>
        )}
        {isAdvanced && <MatchButton active={matching} toggle={()=>setMatching(!matching)}/>}
      </div>
      {matching ? <FindMetadata key={activeProfile?.id} rows={matchRows} close={()=>setMatching(false)}/> : <>
      <div className="flex flex-wrap gap-2 items-center">
        {onLoadTab&&layout.control}
        {isAdvanced && thumbnails.control}
        {isAdvanced && <AutoUpdatePolicyBar scopeId={profileScopeId} />}
        {!split&&<input type="search" className="rounded-lg text-xs px-3 py-2 border border-white/10 bg-white/[.03] min-w-32 flex-1" aria-label="Filter mods" placeholder="Filter by mod, tag or author" value={query} onChange={e=>setQuery(e.target.value)}/>}
        {isAdvanced && laneTab!=="library"&&bulk.toolbar}
        {isAdvanced && !split&&<div className="flex-1 min-w-[240px]">{categories.toolbar}</div>}
      </div>
      {/* Clean Tag Bar: shown in Advanced View (or when a tag filter is active) */}
      {(isAdvanced || tagFilter !== "all") && (
      <div className="flex items-center gap-1.5 flex-wrap">
        {addingGlobalTag ? (
          <form
            onSubmit={handleAddGlobalTag}
            className="inline-flex items-center gap-1"
          >
            <input
              autoFocus
              type="text"
              value={globalTagDraft}
              onChange={(e) => setGlobalTagDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Escape") {
                  setAddingGlobalTag(false);
                  setGlobalTagDraft("");
                }
              }}
              placeholder="New tag name..."
              className="w-32 bg-zinc-950 border border-amber-500/60 rounded-md px-2 py-0.5 text-[11px] text-zinc-100 focus:outline-none"
            />
            <button
              type="submit"
              className="px-2 py-0.5 rounded-md bg-amber-500 text-zinc-950 text-[11px] font-semibold"
            >
              Add
            </button>
            <button
              type="button"
              aria-label="Cancel adding tag"
              onClick={() => {
                setAddingGlobalTag(false);
                setGlobalTagDraft("");
              }}
              className="p-0.5 text-zinc-500 hover:text-zinc-200"
            >
              <X className="w-3 h-3" />
            </button>
          </form>
        ) : (
          <button
            type="button"
            onClick={() => setAddingGlobalTag(true)}
            className="px-2 py-0.5 rounded-md text-[11px] font-medium bg-white/[0.04] hover:bg-white/[0.09] text-zinc-300 border border-white/[0.08] inline-flex items-center gap-1 transition-colors"
          >
            <Plus className="w-3 h-3 text-amber-400" /> Add Tag
          </button>
        )}

        {availableTags.length > 0 && (
          <>
            <button
              type="button"
              onClick={() => setTagFilter("all")}
              className={`px-2 py-0.5 rounded-md text-[11px] border transition-colors ${
                tagFilter === "all"
                  ? "bg-amber-500/15 text-amber-300 border-amber-500/30"
                  : "bg-white/[0.03] text-zinc-400 border-white/[0.07] hover:text-zinc-200"
              }`}
            >
              All
            </button>
            {availableTags.map((t) => {
              const isCustomOnly =
                customTags.includes(t) &&
                !allMods.some((m) => (m.tags ?? []).includes(t));
              return (
                <span
                  key={t}
                  className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] border transition-colors ${
                    tagFilter === t
                      ? "bg-amber-500/15 text-amber-300 border-amber-500/30"
                      : "bg-white/[0.03] text-zinc-400 border-white/[0.07] hover:text-zinc-200"
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => setTagFilter(tagFilter === t ? "all" : t)}
                  >
                    #{t}
                  </button>
                  {isCustomOnly && (
                    <button
                      type="button"
                      aria-label={"Remove tag " + t}
                      onClick={() => handleRemoveCustomTag(t)}
                      className="text-zinc-500 hover:text-rose-400"
                      title="Remove unused tag"
                    >
                      ×
                    </button>
                  )}
                </span>
              );
            })}
          </>
        )}
      </div>
      )}

      {/* Lane Content */}
      {laneTab === "library" ? (
        <div className="space-y-2">
          <p className="text-xs text-zinc-400">
            Enable any staged mod into <strong>{activeProfile?.name}</strong>, tag
            mods for quick filtering, or pin frameworks as Master Files.
          </p>
          {filteredAllMods.length === 0 ? (
            <div className="rounded-xl border border-zinc-800 bg-zinc-900/30 p-8 text-center text-sm text-zinc-500">
              {allMods.length === 0
                ? "No mods installed yet. Drop a mod archive above to get started."
                : "No staged mods match the selected filters."}
            </div>
          ) : (
            filteredAllMods.map((m) => {
              const inProfile = byMod.has(m.id);
              const entry = byMod.get(m.id);
              const hasUpdate = Boolean(updates.current.some(u=>u.installed.id===m.id)||updates.github?.has(m.id));
              const author = authorFor({managedId:m.id,project:m.nexusModId,page:m.nexusUrl,version:m.version,receipt:{project:m.nexusModId,file:m.nexusFileId,version:m.version}}, m.author);
              const cachedImg =
                cachedSnapshot(
                  m.nexusModId
                    ? { project: m.nexusModId, file: m.nexusFileId ?? undefined, page: "" }
                    : undefined
                )?.image ?? null;
              return (
                <div
                  key={m.id}
                  data-staged-mod={m.id}
                  onKeyDown={e=>modMenuKey(e,m,setTarget)}
                  onContextMenu={e=>{e.preventDefault();setTarget({mod:m,inspect:e.currentTarget.querySelector<HTMLButtonElement>("[data-inspect]"),x:e.clientX,y:e.clientY})}}
                  className={`group relative isolate overflow-hidden flex items-center justify-between gap-3 px-4 py-2.5 rounded-xl border transition-colors [&>*:not([data-banner-bg])]:relative [&>*:not([data-banner-bg])]:z-[1] ${hasUpdate ? "border-amber-400/55 bg-amber-400/[.05] shadow-[0_0_0_1px_rgba(251,191,36,0.18)]" : "border-zinc-800 bg-zinc-950/70 hover:border-amber-300/35"}`}
                >
                  <ModBannerBackdrop
                    modPath={m.stagingPath}
                    project={m.nexusModId}
                    imageUrl={cachedImg}
                    variant="row"
                    warm={hasUpdate}
                  />
                  <div className="flex items-center gap-3 min-w-0">
                    {thumbnails.enabled && (
                      <ModThumbnail
                        modPath={m.stagingPath}
                        project={m.nexusModId}
                        imageUrl={
                          cachedSnapshot(
                            m.nexusModId
                              ? { project: m.nexusModId, file: m.nexusFileId ?? undefined, page: "" }
                              : undefined
                          )?.image ?? null
                        }
                        alt={m.name}
                      />
                    )}
                  <div className="min-w-0">
                    <div className="flex items-center gap-2 flex-wrap">
                      <InspectName info={profileInfo(m,!!byMod.get(m.id)?.enabled)} style="text-sm font-medium text-zinc-100" loadOrder={loadOrderNames} siblings={profileSiblings} onToggleMods={toggleFamilyProfileMods} onUninstallMods={uninstallFamilyProfileMods}/>
                      {author && (() => {
                        const isSelf = isVerifiedSelfAuthor(author, verifiedAuthor.username, {
                          nexusModId: m.nexusModId && m.nexusModId > 0 ? m.nexusModId : null,
                          identity: verifiedAuthor,
                        });
                        return (
                          <span
                            className={`inline-flex items-center gap-1 text-[10px] max-w-[175px] ${
                              isSelf ? "text-emerald-300/90 font-medium" : "text-zinc-400/90"
                            }`}
                            title={
                              isSelf
                                ? `By: ${author} · Verified mod author (your Nexus Mods API account)`
                                : "By: " + author
                            }
                          >
                            <span className="truncate">By: {author}</span>
                            <Fingerprint
                              className={`w-3 h-3 shrink-0 ${
                                isSelf
                                  ? "text-emerald-400/90"
                                  : m.nexusUrl || m.nexusModId
                                    ? "text-amber-300/80"
                                    : "text-zinc-500/80"
                              }`}
                              aria-hidden="true"
                            />
                          </span>
                        );
                      })()}
                      <BundledMod lane={m.lane} folder={m.folderName}/>
                      {updateBadge(m.id)}
                      {categories.picker(m.id,m.name)}
                      {m.isMaster && (
                        <span className="px-1.5 py-0.5 rounded text-[10px] font-semibold bg-amber-500/15 text-amber-300">
                          MASTER
                        </span>
                      )}
                      <LoaderPill lane={m.lane}/>
                    </div>
                    <div className="text-[11px] text-zinc-500 font-mono">
                      {m.folderName} • v{m.version}
                    </div>
                    <div className="flex items-center gap-1 flex-wrap mt-1">
                      {(m.tags ?? []).map((tag) => (
                        <span
                          key={tag}
                          className="inline-flex items-center gap-1 px-1.5 py-0.2 rounded bg-white/[0.05] border border-white/[0.08] text-[10px] text-zinc-300"
                        >
                          #{tag}
                          <button
                            type="button"
                            aria-label={"Remove tag " + tag}
                            onClick={() =>
                              onUpdateModTags(
                                m.id,
                                (m.tags ?? []).filter((t) => t !== tag)
                              )
                            }
                            className="text-zinc-500 hover:text-rose-400"
                          >
                            ×
                          </button>
                        </span>
                      ))}
                      {libraryTagModId === m.id ? (
                        <form
                          onSubmit={(e) => {
                            e.preventDefault();
                            const cleaned = libraryTagDraft.trim().replace(/^#/, "");
                            if (cleaned && !(m.tags ?? []).includes(cleaned)) {
                              onUpdateModTags(m.id, [...(m.tags ?? []), cleaned]);
                            }
                            setLibraryTagDraft("");
                            setLibraryTagModId(null);
                          }}
                          className="inline-flex items-center gap-1"
                        >
                          <input
                            autoFocus
                            type="text"
                            value={libraryTagDraft}
                            onChange={(e) => setLibraryTagDraft(e.target.value)}
                            onBlur={() => setLibraryTagModId(null)}
                            placeholder="tag..."
                            className="w-20 bg-zinc-950 border border-amber-500/50 rounded px-1.5 py-0.5 text-[10px] text-zinc-100 focus:outline-none"
                          />
                        </form>
                      ) : (
                        <button
                          type="button"
                          onClick={() => {
                            setLibraryTagModId(m.id);
                            setLibraryTagDraft("");
                          }}
                          className="text-[10px] text-zinc-500 hover:text-amber-300 inline-flex items-center gap-0.5 px-1"
                        >
                          <Tag className="w-2.5 h-2.5" /> +tag
                        </button>
                      )}
                    </div>
                  </div>
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => onToggleModMaster(m.id, !m.isMaster)}
                      className={`px-2.5 py-1 rounded-lg text-xs border ${
                        m.isMaster
                          ? "border-amber-500/40 bg-amber-500/15 text-amber-300"
                          : "border-zinc-700 bg-zinc-800 text-zinc-300"
                      }`}
                    >
                      {m.isMaster ? "Master File" : "Make Master"}
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        onToggleModEnabled(m.id, !(inProfile && entry?.enabled))
                      }
                      className={`px-3 py-1 rounded-lg text-xs font-semibold ${
                        inProfile && entry?.enabled
                          ? "bg-emerald-500/20 text-emerald-300 border border-emerald-500/30"
                          : "bg-zinc-800 hover:bg-zinc-700 text-zinc-200"
                      }`}
                    >
                      {inProfile && entry?.enabled ? "Enabled" : "Add / Enable"}
                    </button>
                    <button
                      type="button"
                      aria-label={"Delete " + m.name}
                      onClick={() => onDeleteMod(m.id)}
                      className="p-1.5 rounded-lg text-zinc-500 hover:text-rose-400"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              );
            })
          )}
        </div>
      ) : split ? (
        <div className="space-y-3">
          <p className="text-xs text-zinc-400">Each pane remembers its own view. Clear filters and choose Load order to drag within a pane.</p>
          {orderError&&<p role="alert" className="text-rose-300 text-xs">{orderError}</p>}
          <div className="grid gap-4 grid-cols-[repeat(auto-fit,minmax(min(100%,340px),1fr))]">
            {(["ue4ss","runeschema"] as const).map(lane=>{
              const rows=entriesByTab[lane];
              const pane=lane==="ue4ss"?ue:rs;
              return <LoaderPane tools={pane.tools} key={lane} lane={lane==="ue4ss"?"UE4SS":"RuneSchema"} count={rows.length}>{loadList(rows,pane.manual&&tagFilter==="all")}</LoaderPane>
            })}
          </div>
        </div>
      ) : smart ? (
        laneEntries.length === 0 ? (
          <div className="rounded-xl border border-zinc-800 bg-zinc-900/30 p-8 text-center text-sm text-zinc-500">
            No matching mods here. Check your filters or enable mods in All Staged.
          </div>
        ) : (
          <div className="space-y-2">
            <p className="text-xs text-zinc-400">
              Smart view merges hybrid UE4SS + RuneSchema mods and mod families into unified groups. Expand any group to manage individual parts.
            </p>
            <Selection.Provider value={bulk.mode}>
              <SmartModGroupList
                groups={profileSmartGroups}
                showThumbnails={thumbnails.enabled}
                busy={updateBusy || reordering}
                verifiedAuthor={verifiedAuthor}
                autoExpand={Boolean(term)}
                renderRow={(entry) => (
                  <SortableModRow
                    key={entry.modId}
                    compact={false}
                    showThumbnails={thumbnails.enabled}
                    hasUpdate={Boolean(updates.current.some((u) => u.installed.id === entry.modId) || updates.github?.has(entry.modId))}
                    loadOrder={loadOrderNames}
                    siblings={profileSiblings}
                    depInfo={profileLoadOrderAnalysis.byId.get(entry.modId)}
                    onOpenSort={() => setSortModalOpen(true)}
                    autoPolicy={autoPolicy}
                    scopeId={profileScopeId}
                    onOpenArchives={() =>
                      setArchiveTarget({
                        modKey: entry.modId,
                        modName: entry.modRecord.name,
                        lane: entry.modRecord.lane,
                        path: entry.modRecord.stagingPath,
                        version: entry.modRecord.version,
                      })
                    }
                    onToggleMods={toggleFamilyProfileMods}
                    onUninstallMods={uninstallFamilyProfileMods}
                    updateBadge={updateBadge(entry.modId)}
                    category={categories.picker(entry.modId, entry.modRecord.name)}
                    locked={true}
                    entry={entry}
                    index={laneEntries.indexOf(entry)}
                    onToggleEnabled={() => onToggleModEnabled(entry.modId, !entry.enabled)}
                    onToggleMaster={() => onToggleModMaster(entry.modId, !entry.modRecord.isMaster)}
                    actions={setTarget}
                    onEndorse={() => onEndorseMod(entry.modId)}
                    onUpdateTags={(tags) => onUpdateModTags(entry.modId, tags)}
                  />
                )}
                onToggleGroup={async (entries, enabled) => {
                  const ids = entries.filter((e) => !pinned(e.modRecord)).map((e) => e.modId);
                  if (ids.length) await bulkToggle(ids, enabled);
                }}
                onUninstallGroup={async (entries, title) => {
                  const ids = entries.filter((e) => !pinned(e.modRecord)).map((e) => e.modId);
                  if (!ids.length) return;
                  if (
                    await confirm(
                      `Delete all ${ids.length} parts of “${title}” from staging and every profile?\n\n` +
                        entries.map((e) => `• [${LANE_LABELS[e.modRecord.lane] || e.modRecord.lane}] ${e.modRecord.name}`).join("\n"),
                      { title: `Delete ${ids.length} linked parts`, kind: "warning", okLabel: `Delete all (${ids.length})` }
                    )
                  ) {
                    for (const id of ids) await onDeleteMod(id);
                  }
                }}
                onEditOwnedGroup={onEditOwnedMod ? (group) => {
                  onEditOwnedMod({
                    name: group.title,
                    nexusModId: group.project && group.project > 0 ? group.project : null,
                    curseforgeModId: group.project && group.project < 0 ? -group.project : null,
                    localModId: group.primary.raw.modId,
                    token: Date.now(),
                  });
                } : undefined}
              />
            </Selection.Provider>
          </div>
        )
      ) : laneEntries.length === 0 ? (
        <div className="rounded-xl border border-zinc-800 bg-zinc-900/30 p-8 text-center text-sm text-zinc-500">
          {reviewFolder && !profileMods.length
            ? "This profile is empty. Choose Launch as installed to use the game folder, or Review folder to import mods."
            : !allMods.length ? "Drop a mod archive above or choose Import mods to get started."
            : "No matching mods here. Check your filters or enable mods in All Staged."}
        </div>
      ) : (
        <div className="space-y-2">
          <div className="text-xs text-zinc-400">
            {!manual ? "Sorting and filtering only change this view. Clear filters and select Load order to drag mods." : laneTab === "paks"
              ? "Drag mods to change ~mods load order. Lower items get higher prefixes (010_, 020_...) and win asset overrides; .utoc/.ucas files stay paired automatically."
              : laneTab === "runeschema"
              ? "Only RuneSchema/mods entries load here. Drag patches below their base mods, then deploy to update runeschema.txt."
              : laneTab==="ue4ss" ? "Drag UE4SS rows to reorder ue4ss/Mods/mods.txt. RuneSchema loads its own list separately. Deploy to apply."
              : "Drag rows to set the loose file deployment order."}
          </div>
          {orderError&&<p role="alert" className="text-rose-300 text-xs">{orderError}</p>}
          {loadList(laneEntries)}
        </div>
      )}

      </>}
      <ModArchivesModal
        target={archiveTarget}
        onClose={() => setArchiveTarget(null)}
        onRestored={() => {
          void onRefresh?.();
        }}
      />
      <SortLoadOrderModal
        open={sortModalOpen}
        title={activeProfile ? `Sort Load Order · ${activeProfile.name}` : "Sort Load Order"}
        analysis={profileLoadOrderAnalysis}
        busy={updateBusy || reordering}
        onClose={() => setSortModalOpen(false)}
        onApply={async (plans) => {
          setReordering(true);
          setOrderError("");
          try {
            for (const plan of plans) {
              await onReorderLane(plan.afterIds);
            }
          } catch (error) {
            setOrderError(String(error));
            throw error;
          } finally {
            setReordering(false);
          }
        }}
        onEnableDependency={async (depId) => {
          await onToggleModEnabled(depId, true);
        }}
      />
      {/* New Profile Modal */}
      {showNewProfile && (
        <TopModalDialog
          ariaLabel="Create Profile"
          onClose={() => setShowNewProfile(false)}
          widthClass="w-[min(28rem,94vw)]"
        >
          <form
            onSubmit={handleCreateProfileSubmit}
            className="w-full rounded-2xl border border-zinc-700 bg-zinc-900 p-5 space-y-4"
          >
            <div className="flex items-center justify-between">
              <h2 className="text-base font-semibold text-zinc-100">
                Create Profile
              </h2>
              <button
                type="button"
                aria-label="Close"
                onClick={() => setShowNewProfile(false)}
                className="text-zinc-400 hover:text-zinc-200"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div>
              <label className="block text-xs text-zinc-400 mb-1">
                Profile Name
              </label>
              <input
                type="text"
                required
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
                placeholder="e.g. Friends Co-op, Hardcore Solo"
                className="w-full bg-zinc-950 border border-zinc-800 rounded-lg px-3 py-2 text-sm text-zinc-100"
              />
            </div>

            <div>
              <label className="block text-xs text-zinc-400 mb-1">
                Description (optional)
              </label>
              <input
                type="text"
                value={newDesc}
                onChange={(e) => setNewDesc(e.target.value)}
                placeholder="Short note about this mod setup"
                className="w-full bg-zinc-950 border border-zinc-800 rounded-lg px-3 py-2 text-sm text-zinc-100"
              />
            </div>

            <div>
              <label className="block text-xs text-zinc-400 mb-1">
                Default store for this profile
              </label>
              <select
                value={newStore}
                onChange={(e) => setNewStore(e.target.value as GamePlatform)}
                className="w-full bg-zinc-950 border border-zinc-800 rounded-lg px-3 py-2 text-sm text-zinc-100"
              >
                {GAME_STORES.map((s) => (
                  <option key={s} value={s}>
                    {STORE_LABELS[s]}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-xs text-zinc-400 mb-1">
                Clone Load Order From (optional)
              </label>
              <select
                value={cloneFromId}
                onChange={(e) => setCloneFromId(e.target.value)}
                className="w-full bg-zinc-950 border border-zinc-800 rounded-lg px-3 py-2 text-sm text-zinc-100"
              >
                <option value="">Start fresh (Masters only)</option>
                {profiles.map((p) => (
                  <option key={p.id} value={p.id}>
                    Clone from {p.name}
                  </option>
                ))}
              </select>
            </div>

            <label className="flex items-center gap-2 text-xs text-zinc-300 cursor-pointer">
              <input
                type="checkbox"
                checked={newExcludeMasters}
                onChange={(e) => setNewExcludeMasters(e.target.checked)}
                className="accent-amber-500"
              />
              Pure Vanilla profile (exclude UE4SS &amp; RuneSchema Master Files)
            </label>

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setShowNewProfile(false)}
                className="px-4 py-2 rounded-lg text-sm text-zinc-300 hover:bg-zinc-800"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="px-4 py-2 rounded-lg text-sm font-semibold bg-amber-500 hover:bg-amber-400 text-zinc-950"
              >
                Create Profile
              </button>
            </div>
          </form>
        </TopModalDialog>
      )}

      {/* Take Over / Import Existing Game Folder as Profile Modal */}
      {showImportGame && (
        <TopModalDialog
          ariaLabel="Import game folder"
          onClose={() => setShowImportGame(false)}
          busy={importing}
          dismissOnBackdrop={false}
          widthClass="w-[min(42rem,94vw)]"
        >
          <form
            onSubmit={handleRunImport}
            className="w-full max-h-[90vh] overflow-y-auto rounded-2xl border border-zinc-700 bg-zinc-900 p-5 space-y-4"
          >
            <div className="flex items-center justify-between">
              <h2 className="text-base font-semibold text-zinc-100 flex items-center gap-2">
                <FolderInput className="w-4 h-4 text-amber-400" />
                Import game folder
              </h2>
              <button
                type="button"
                aria-label="Close"
                disabled={importing}
                onClick={() => setShowImportGame(false)}
                className="text-zinc-400 hover:text-zinc-200 disabled:opacity-40"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            {importError && (
              <p role="alert" className="text-xs text-rose-300 break-words">
                {importError}
              </p>
            )}
            <p className="text-xs text-zinc-400">
              Choose a game or mod folder. Sync checks for loaders, mods, saves and Engine.ini.
            </p>

            {detectedFolders.length > 0 && (
              <label className="block space-y-1 text-xs text-zinc-400">
                <span>Detected installations</span>
                <select className="w-full rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-2 text-zinc-100"
                  value={detectedFolders.findIndex(inst => inst.platform === importStore && inst.rootPath === importDir)}
                  onChange={e => {
                    const inst = detectedFolders[Number(e.target.value)];
                    if (!inst) return;
                    setImportDir(inst.rootPath);
                    setImportStore(inst.platform);
                    setImportName(`Adopted ${STORE_SHORT[inst.platform]} Setup`);
                    scanImportFolder(inst.rootPath, inst.platform).catch(() => {});
                  }}>
                  <option disabled value={-1}>Choose a folder or enter a path below</option>
                  {detectedFolders.map((inst, index) => (
                    <option key={index} value={index}>{STORE_LABELS[inst.platform]} · {inst.rootPath}</option>
                  ))}
                </select>
              </label>
            )}

            <div>
              <div className="flex items-center justify-between gap-2 mb-1 text-xs text-zinc-400">
                <label htmlFor="import-path">Game or mod folder</label>
                <label className="flex items-center gap-2">
                  Source store
                  <select value={importStore} className="rounded-md border border-white/10 bg-zinc-950 p-1 text-zinc-200"
                    onChange={e => {
                      const store = e.target.value as GamePlatform;
                      setImportStore(store);
                      if (importDir) scanImportFolder(importDir, store).catch(() => {});
                    }}>
                    {GAME_STORES.map(store => <option key={store} value={store}>{STORE_LABELS[store]}</option>)}
                  </select>
                </label>
              </div>
              <div className="flex gap-2">
                <input
                  id="import-path"
                  type="text"
                  required
                  value={importDir}
                  onChange={(e) => setImportDir(e.target.value)}
                  onBlur={() => scanImportFolder(importDir, importStore).catch(() => {})}
                  placeholder="Path to RSDragonwilds root, Content/, ue4ss/Mods, or ~mods"
                  className="flex-1 bg-zinc-950 border border-zinc-800 rounded-lg px-3 py-2 text-xs font-mono text-zinc-100"
                />
                <button
                  type="button"
                  onClick={handleBrowseImportFolder}
                  className="px-3 py-2 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-200 text-xs inline-flex items-center gap-1"
                >
                  <FolderOpen className="w-3.5 h-3.5" /> Browse
                </button>
              </div>
            </div>

            <div>
              <label className="block text-xs text-zinc-400 mb-1">
                New Profile Name
              </label>
              <input
                type="text"
                required
                value={importName}
                onChange={(e) => setImportName(e.target.value)}
                placeholder="e.g. Adopted Steam Mod Setup"
                className="w-full bg-zinc-950 border border-zinc-800 rounded-lg px-3 py-2 text-sm text-zinc-100"
              />
            </div>

            {importPreview && (
              <div className="rounded-xl border border-zinc-800 bg-zinc-950/70 p-3.5 text-xs space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="font-semibold text-zinc-200">
                    Scan Results ({importPreview.isValid ? `Valid ${STORE_SHORT[importPreview.detectedPlatform]} Folder` : "Folder Incomplete"})
                  </div>
                  <div className="flex items-center gap-1.5">
                    {importPreview.externalManager && (
                      <span className="px-2 py-0.5 rounded bg-rose-500/20 text-rose-200 text-[10px] font-semibold">
                        {importPreview.externalManager} Detected
                      </span>
                    )}
                    <span className="px-2 py-0.5 rounded bg-amber-500/15 text-amber-300 text-[10px] font-semibold">
                      {importPreview.unmanagedCount} Unmanaged
                    </span>
                    <span className="px-2 py-0.5 rounded bg-emerald-500/15 text-emerald-300 text-[10px] font-semibold">
                      {importPreview.managedCount} Managed
                    </span>
                  </div>
                </div>
                <div className="text-[11px] font-mono text-zinc-500 truncate">
                  Resolved Root: {importPreview.normalizedRoot}
                </div>
                <div className="grid grid-cols-2 gap-1.5 text-zinc-300">
                  <div>
                    • UE4SS Core: {importPreview.hasUe4ssCore ? "Found" : "No"}
                    {importPreview.ue4ssCoreManaged ? " (managed)" : ""}
                  </div>
                  <div>
                    • UE4SS Signatures:{" "}
                    <span
                      className={
                        importPreview.missingGamepassSigs
                          ? "text-amber-300 font-semibold"
                          : importPreview.ue4ssSigCount > 0
                          ? "text-emerald-300 font-semibold"
                          : ""
                      }
                    >
                      {importPreview.ue4ssSigCount} .lua file
                      {importPreview.ue4ssSigCount === 1 ? "" : "s"}
                      {importPreview.missingGamepassSigs
                        ? " (Required for Game Pass!)"
                        : ""}
                    </span>
                  </div>
                  <div>
                    • RuneSchema Core:{" "}
                    {importPreview.hasRuneschemaCore ? "Found" : "No"}
                    {importPreview.runeschemaCoreManaged ? " (managed)" : ""}
                  </div>
                  <div>• UE4SS Mods: {importPreview.ue4ssMods.length}</div>
                  <div>• RuneSchema Mods: {importPreview.runeschemaMods.length}</div>
                  <div>• Vanilla / Logic / Loose Paks: {importPreview.pakMods.length}</div>
                  <div>
                    • Saves: {importPreview.worldSaveCount} world /{" "}
                    {importPreview.charSaveCount} char
                  </div>
                </div>

                {importPreview.discoveredDirs.length > 0 && (
                  <div className="pt-2 border-t border-zinc-800/80 space-y-1">
                    <div className="text-[10px] font-semibold uppercase tracking-wider text-zinc-500">
                      Discovered Mod Directories
                    </div>
                    {importPreview.discoveredDirs.map((d, i) => (
                      <div
                        key={`${d.path}-${i}`}
                        className="flex items-center justify-between gap-2 text-[11px]"
                      >
                        <span className="truncate font-mono text-zinc-400">
                          <span className="text-zinc-200 font-sans font-medium">
                            {d.label}:
                          </span>{" "}
                          {d.path}
                        </span>
                        <span
                          className={`shrink-0 px-1.5 py-0.5 rounded text-[10px] font-semibold ${
                            d.itemCount > 0
                              ? d.isLegacyLayout
                                ? "bg-amber-500/20 text-amber-300"
                                : "bg-sky-500/15 text-sky-300"
                              : "bg-zinc-900 text-zinc-500"
                          }`}
                        >
                          {d.itemCount} item{d.itemCount === 1 ? "" : "s"}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}

            <div className="space-y-2 text-xs text-zinc-300">
              <label className="flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={importMods}
                  onChange={(e) => setImportMods(e.target.checked)}
                  className="accent-amber-500"
                />
                Adopt all detected mods &amp; preserve exact load order (mods.txt / runeschema.txt / ~mods / LogicMods)
              </label>
              <label className="flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={importSaves}
                  onChange={(e) => setImportSaves(e.target.checked)}
                  className="accent-amber-500"
                />
                Pull &amp; back up current World &amp; Character saves into this profile
              </label>
              <label className="flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={importIni}
                  onChange={(e) => setImportIni(e.target.checked)}
                  className="accent-amber-500"
                />
                Import custom Engine.ini settings
              </label>
              <label className="flex items-center gap-2 cursor-pointer text-amber-300 font-medium">
                <input
                  type="checkbox"
                  checked={convertJunctions}
                  onChange={(e) => setConvertJunctions(e.target.checked)}
                  className="accent-amber-500"
                />
                Use profile junctions now. UE4SS, RuneSchema and Settings Menu stay in the game folder. Original add-ons go to the backup folder.
              </label>
            </div>

            {importing && (
              <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 p-3.5 space-y-2">
                <div className="flex items-center justify-between text-xs text-amber-200">
                  <span className="truncate font-medium">
                    {takeoverProgress?.detail ?? "Processing directory takeover..."}
                  </span>
                  <span className="font-mono shrink-0 ml-2">
                    {takeoverProgress?.percent ?? 10}%
                  </span>
                </div>
                <div className="w-full h-1.5 rounded-full bg-zinc-900 overflow-hidden">
                  <div
                    className="h-full bg-amber-400 transition-all duration-150"
                    style={{ width: `${takeoverProgress?.percent ?? 10}%` }}
                  />
                </div>
              </div>
            )}

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                disabled={importing}
                onClick={() => setShowImportGame(false)}
                className="px-4 py-2 rounded-lg text-sm text-zinc-300 hover:bg-zinc-800 disabled:opacity-40"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={importing || !importDir.trim()}
                className="px-5 py-2 rounded-lg text-sm font-semibold bg-amber-500 hover:bg-amber-400 text-zinc-950 disabled:opacity-40"
              >
                {importing
                  ? "Taking Over..."
                  : convertJunctions
                  ? "Take Over & Create Profile"
                  : "Copy Only (Import Profile)"}
              </button>
            </div>
          </form>
        </TopModalDialog>
      )}

      {/* Sync / Clone Profile to Another Store Modal */}
      {showStoreSync && activeProfile && (
        <TopModalDialog
          ariaLabel="Copy profile to another store"
          onClose={() => setShowStoreSync(false)}
          widthClass="w-[min(28rem,94vw)]"
        >
          <form
            onSubmit={handleRunStoreSync}
            className="w-full rounded-2xl border border-zinc-700 bg-zinc-900 p-5 space-y-4"
          >
            <div className="flex items-center justify-between">
              <h2 className="text-base font-semibold text-zinc-100 flex items-center gap-2">
                <ArrowLeftRight className="w-4 h-4 text-amber-400" />
                Copy profile to another store
              </h2>
              <button
                type="button"
                aria-label="Close"
                onClick={() => setShowStoreSync(false)}
                className="text-zinc-400 hover:text-zinc-200"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <p className="text-xs text-zinc-400">
              Clones <strong>{activeProfile.name}</strong> ({STORE_SHORT[activeProfile.storePlatform]}) to another store with all Lua, RuneSchema, and Pak mods intact. Store-specific UE4SS binaries (Win64 vs WinGDK) stay cleanly separated.
            </p>
            <div>
              <label className="block text-xs text-zinc-400 mb-1">
                Destination Store
              </label>
              <select
                value={targetStore}
                onChange={(e) => {
                  const next = e.target.value as GamePlatform;
                  if (syncProfileName === `${activeProfile.name} (${STORE_SHORT[targetStore]})`) {
                    setSyncProfileName(`${activeProfile.name} (${STORE_SHORT[next]})`);
                  }
                  setTargetStore(next);
                }}
                className="w-full bg-zinc-950 border border-zinc-800 rounded-lg px-3 py-2 text-sm text-zinc-100"
              >
                {GAME_STORES.map((s) => (
                  <option key={s} value={s}>
                    {STORE_LABELS[s]}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-xs text-zinc-400 mb-1">
                New Profile Name
              </label>
              <input
                type="text"
                required
                value={syncProfileName}
                onChange={(e) => setSyncProfileName(e.target.value)}
                className="w-full bg-zinc-950 border border-zinc-800 rounded-lg px-3 py-2 text-sm text-zinc-100"
              />
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setShowStoreSync(false)}
                className="px-4 py-2 rounded-lg text-sm text-zinc-300 hover:bg-zinc-800"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="px-4 py-2 rounded-lg text-sm font-semibold bg-amber-500 hover:bg-amber-400 text-zinc-950"
              >
                Create copy
              </button>
            </div>
          </form>
        </TopModalDialog>
      )}
    </div>
  );
}
