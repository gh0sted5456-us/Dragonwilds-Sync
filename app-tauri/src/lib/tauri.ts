import { invoke } from "../lib/activity";
import type {
  AppSettings,
  ArchiveInspection,
  CommunityNoteFeed,
  CommunityNoteItem,
  CrashItemSummary,
  CrashReport,
  DedicatedServerIniConfig,
  DeploymentManifest,
  DeploySummary,
  DiscoveredSaveFile,
  EndorseStatus,
  GameImportPreview,
  GameImportResult,
  GameInstallation,
  GamePlatform,
  AuthorAutomationState,
  AuthorCurseForgeModDetails,
  AuthorCurseForgeVersion,
  AuthorGitHubRepo,
  GitHubReleasePreview,
  GitHubSyncCheckResult,
  GitHubSyncRule,
  TimedReleaseJob,
  AuthorNexusChangelog,
  AuthorNexusFileSlot,
  AuthorNexusGalleryImage,
  AuthorStagedMedia,
  AuthorNexusMod,
  AuthorNexusModBug,
  AuthorNexusModDetails,
  AuthorPageTemplate,
  AuthorPublishResult,
  AuthorPublishStatus,
  AuthorWorkspaceLink,
  CurseForgePublishRequest,
  GitHubPublishRequest,
  McpServerStatus,
  NexusPageUpdateRequest,
  NexusPublishRequest,
  HomeDashboardData,
  ImportGameRequest,
  InstallModRequest,
  ModChangelogVersion,
  ModLegalDoc,
  ModLogSourceRecord,
  ModRecord,
  NexusCategory,
  NexusContentPreview,
  NexusDownloadRecord,
  NexusModCard,
  NexusModDetail,
  NexusModFile,
  PakConflict,
  ProfileModEntry,
  ProfileRecord,
  PublicWorldListing,
  SaveBackupRecord,
  SaveConversionResult,
  SavePlayTypeInfo,
  ServerRuntimeStatus,
  ServerWorldRecord,
  SyncHostStatus,
  SyncResult,
  VanillaBackupRecord,
  VanillaEstimate,
} from "../types";

export const api = {
  browseNexus: (page: string) => invoke<void>("browse_nexus", { page }),
  browseCurseforge: (page: string) => invoke<void>("browse_curseforge", { page }),
  browseKofi: (page: string) => invoke<void>("browse_kofi", { page }),
  getCachedNexusPermissions: (modId: number) =>
    invoke<import("../types").NexusPagePermissions | null>("get_cached_nexus_permissions", {
      modId,
    }),
  getCrossStoreLinks: () =>
    invoke<import("./crossStoreLinks").CrossStoreModLink[]>("get_cross_store_links"),
  saveCrossStoreLinks: (links: import("./crossStoreLinks").CrossStoreModLink[]) =>
    invoke<import("./crossStoreLinks").CrossStoreModLink[]>("save_cross_store_links", { links }),
  getDiscordPresence: () => invoke<string>("get_discord_presence"),
  saveDiscordPresence: (application: string | null) => invoke<string>("save_discord_presence", { application }),
  refreshDiscordPresence: (view:string,showStore:boolean,provider?:string,title?:string,count?:number,worldDetails?:boolean,worldNames?:boolean) => invoke<boolean>("refresh_discord_presence",{view,showStore,provider,title,count,worldDetails,worldNames}),
  // Settings & Detection
  getSettings: () => invoke<AppSettings>("get_settings"),
  getHomeDashboard: (forceRefresh = false) =>
    invoke<HomeDashboardData>("get_home_dashboard", { forceRefresh }),
  getCommunityNotes: () =>
    invoke<CommunityNoteItem[]>("get_community_notes"),
  listCommunityNoteFeeds: () =>
    invoke<CommunityNoteFeed[]>("list_community_note_feeds"),
  saveCommunityNoteFeeds: (feeds: CommunityNoteFeed[]) =>
    invoke<CommunityNoteFeed[]>("save_community_note_feeds", { feeds }),
  saveSettings: (settings: AppSettings) =>
    invoke<AppSettings>("save_settings", { settings }),
  detectGameInstallations: () =>
    invoke<GameInstallation[]>("detect_game_installations"),
  checkGameFolder: (platform: GamePlatform, folder: string) =>
    invoke<GameInstallation>("check_game_folder", {platform, folder}),
  finishSetup: (platform: GamePlatform | null, folder: string | null, stagingDir?: string) =>
    invoke<AppSettings>("finish_setup", {platform, folder, stagingDir: stagingDir ?? null}),
  registerNxmHandler: () => invoke<boolean>("register_nxm_handler"),
  registerCurseforgeHandler: () => invoke<boolean>("register_curseforge_handler"),
  downloadAndInspectCurseforgeUri: (uri: string) =>
    invoke<ArchiveInspection>("download_and_inspect_curseforge_uri", { uri }),
  saveNexusApiKey: (apiKey: string) =>
    invoke<boolean>("save_nexus_api_key", { apiKey }),
  saveCurseforgeApiKey: (apiKey: string) =>
    invoke<string>("save_curseforge_api_key", { apiKey }),

  // Profiles & Mods
  listProfiles: () => invoke<ProfileRecord[]>("list_profiles"),
  createProfile: (
    name: string,
    description: string,
    excludeMasters: boolean,
    cloneFromId?: string | null,
    storePlatform?: GamePlatform | null
  ) =>
    invoke<ProfileRecord>("create_profile", {
      name,
      description,
      excludeMasters,
      cloneFromId: cloneFromId ?? null,
      storePlatform: storePlatform ?? null,
    }),
  cloneProfileToStore: (
    sourceProfileId: string,
    newName: string,
    targetStore: GamePlatform
  ) =>
    invoke<ProfileRecord>("clone_profile_to_store", {
      sourceProfileId,
      newName,
      targetStore,
    }),
  previewGameImport: (gameDir: string, platform: GamePlatform) =>
    invoke<GameImportPreview>("preview_game_import", { gameDir, platform }),
  auditActiveModDirectory: () =>
    invoke<GameImportPreview | null>("audit_active_mod_directory"),
  importGameAsProfile: (request: ImportGameRequest) =>
    invoke<GameImportResult>("import_game_as_profile", { request }),
  updateProfile: (profile: ProfileRecord) =>
    invoke<ProfileRecord>("update_profile", { profile }),
  deleteProfile: (profileId: string) =>
    invoke<void>("delete_profile", { profileId }),
  listAllMods: () => invoke<ModRecord[]>("list_all_mods"),
  listProfileMods: (profileId: string) =>
    invoke<ProfileModEntry[]>("list_profile_mods", { profileId }),
  setModMaster: (modId: string, isMaster: boolean) =>
    invoke<void>("set_mod_master", { modId, isMaster }),
  setModTags: (modId: string, tags: string[]) =>
    invoke<void>("set_mod_tags", { modId, tags }),
  setProfileStores: (profileId: string, stores: GamePlatform[]) =>
    invoke<ProfileRecord>("set_profile_stores", { profileId, stores }),
  setProfileModEnabled: (profileId: string, modId: string, enabled: boolean) =>
    invoke<void>("set_profile_mod_enabled", { profileId, modId, enabled }),
  reorderProfileMods: (profileId: string, orderedModIds: string[]) =>
    invoke<void>("reorder_profile_mods", { profileId, orderedModIds }),
  deleteMod: (modId: string) => invoke<void>("delete_mod", { modId }),

  // Archive Installer & FOMOD
  inspectModArchive: (archivePath: string) =>
    invoke<ArchiveInspection>("inspect_mod_archive", {
      archivePath,
      nexusModId: null,
      nexusFileId: null,
      overrideName: null,
      overrideVersion: null,
      overrideAuthor: null,
    }),
  cancelModInspection: (tempExtractDir: string) =>
    invoke<void>("cancel_mod_inspection", { tempExtractDir }),
  commitModInstall: (request: InstallModRequest) =>
    invoke<ModRecord>("commit_mod_install", { request, scanSaves:request.scanSaves??false, source: request.source ?? null, update: request.update ?? null }),

  // Deployment & Launch
  getDeploymentManifest: () =>
    invoke<DeploymentManifest | null>("get_deployment_manifest"),
  getPakConflicts: (profileId: string) =>
    invoke<PakConflict[]>("get_pak_conflicts", { profileId }),
  switchAndDeployProfile: (profileId: string, launch = false) =>
    invoke<DeploySummary>("switch_and_deploy_profile", { profileId, launch }),
  createProfileDesktopShortcut: (profileId: string) =>
    invoke<string>("create_profile_desktop_shortcut", { profileId }),
  takePendingLaunchProfile: () =>
    invoke<string | null>("take_pending_launch_profile"),
  purgeToVanilla: () => invoke<number>("purge_to_vanilla"),
  launchActiveProfile: (profileId: string) => invoke<string>("launch_active_profile", { profileId }),

  // Saves, Vanilla Backups & Configs
  backupSaveFile: (save: DiscoveredSaveFile, profileId: string, remove: boolean, withoutBackup = false, removeLocal = false) =>
    invoke<SaveBackupRecord | null>("backup_save_file", {save, profileId, delete: remove, withoutBackup, removeLocal}),
  listSaveBackups: (profileId?: string | null) =>
    invoke<SaveBackupRecord[]>("list_save_backups", {
      profileId: profileId ?? null,
    }),
  createSaveBackup: (
    profileId: string,
    label: string,
    backupKind: "world" | "player" | "both" = "both"
  ) =>
    invoke<SaveBackupRecord>("create_save_backup", {
      profileId,
      label,
      backupKind,
    }),
  discoverWorldsAndSaves: () =>
    invoke<DiscoveredSaveFile[]>("discover_worlds_and_saves"),
  readDedicatedServerIni: (serverInstallDir: string) =>
    invoke<DedicatedServerIniConfig>("read_dedicated_server_ini", {
      serverInstallDir,
    }),
  writeDedicatedServerIni: (config: DedicatedServerIniConfig) =>
    invoke<void>("write_dedicated_server_ini", { config }),
  convertWgsToSav: (
    wgsBlobPath: string,
    destDir: string,
    worldName: string
  ) =>
    invoke<SaveConversionResult>("convert_wgs_to_sav", {
      wgsBlobPath,
      destDir,
      worldName,
    }),
  convertSavToWgs: (savPath: string, target: DiscoveredSaveFile) =>
    invoke<SaveConversionResult>("convert_sav_to_wgs", {
      savPath,
      target,
    }),
  copySavWorld: (
    sourceSav: string,
    newWorldName: string,
    serverInstallDirForIni?: string | null
  ) =>
    invoke<SaveConversionResult>("copy_sav_world", {
      sourceSav,
      newWorldName,
      serverInstallDirForIni: serverInstallDirForIni ?? null,
    }),
  inspectSavePlayType: (savePath: string) =>
    invoke<SavePlayTypeInfo>("inspect_save_play_type", { savePath }),
  convertSavePlayType: (
    savePath: string,
    targetPlayType: "Standard" | "Hard" | "Creative" | "Custom",
    saveAsCopyName: string | null,
    selected: DiscoveredSaveFile | null
  ) =>
    invoke<SaveConversionResult>("convert_save_play_type", {
      savePath,
      targetPlayType,
      saveAsCopyName,
      selected,
    }),
  restoreSaveBackup: (backupId: string) =>
    invoke<void>("restore_save_backup", { backupId }),
  deleteSaveBackup: (backupId: string) =>
    invoke<void>("delete_save_backup", { backupId }),
  estimateVanillaBackup: () =>
    invoke<VanillaEstimate>("estimate_vanilla_backup"),
  listVanillaBackups: () =>
    invoke<VanillaBackupRecord[]>("list_vanilla_backups"),
  createVanillaBackup: (label: string, includePaks: boolean) =>
    invoke<VanillaBackupRecord>("create_vanilla_backup", {
      label,
      includePaks,
    }),
  restoreVanillaBackup: (backupId: string) =>
    invoke<number>("restore_vanilla_backup", { backupId }),
  deleteVanillaBackup: (backupId: string) =>
    invoke<void>("delete_vanilla_backup", { backupId }),
  setSteamUpdateLock: (lock: boolean) =>
    invoke<boolean>("set_steam_update_lock", { lock }),
  getOfflineIniPreset: () => invoke<string>("get_offline_ini_preset"),

  // Nexus Mods
  listNexusCategories: () => invoke<NexusCategory[]>("list_nexus_categories"),
  searchNexusMods: (
    query: string,
    category: string,
    sortBy: string,
    page: number,
    sourceFilter: "all" | "nexus" | "curseforge" = "all"
  ) =>
    invoke<NexusModCard[]>("search_nexus_mods", {
      query,
      category,
      sortBy,
      page,
      sourceFilter,
    }),
  searchModsByAuthor: (
    author: string,
    sourceFilter: "all" | "nexus" | "curseforge" = "all"
  ) =>
    invoke<NexusModCard[]>("search_mods_by_author", {
      author,
      sourceFilter,
    }),
  getNexusModFiles: (modId: number) =>
    invoke<NexusModFile[]>("get_nexus_mod_files", { modId }),
  getNexusModDetail: (modId: number) =>
    invoke<NexusModDetail>("get_nexus_mod_detail", { modId }),
  getModChangelogs: (
    nexusModId?: number | null,
    curseforgeModId?: number | null
  ) =>
    invoke<ModChangelogVersion[]>("get_mod_changelogs", {
      nexusModId: nexusModId ?? null,
      curseforgeModId: curseforgeModId ?? null,
    }),
  previewNexusFileContents: (
    modId: number,
    fileId: number,
    fileName?: string | null
  ) =>
    invoke<NexusContentPreview>("preview_nexus_file_contents", {
      modId,
      fileId,
      fileName: fileName ?? null,
    }),
  endorseMod: (modId: string) => invoke<string>("endorse_mod", { modId }),
  endorseNexusModDirect: (nexusModId: number, version?: string) =>
    invoke<string>("endorse_nexus_mod_direct", {
      nexusModId,
      version: version ?? null,
    }),
  getNexusUserEndorsements: () =>
    invoke<import("./endorsementTracker").NexusUserEndorsement[]>(
      "get_nexus_user_endorsements"
    ),
  starGitHubRepo: (repo: string) =>
    invoke<string>("star_github_repo", { repo }),
  checkGitHubRepoStarred: (repo: string) =>
    invoke<boolean>("check_github_repo_starred", { repo }),
  setModEndorseStatus: (modId: string, status: EndorseStatus) =>
    invoke<void>("set_mod_endorse_status", { modId, status }),
  downloadBrowserFile: (modId: number, fileId: number) =>
    invoke<ArchiveInspection>("download_browser_file", { modId, fileId }),
  downloadAndInspectNxm: (uri: string) =>
    invoke<ArchiveInspection>("download_and_inspect_nxm", { uri }),
  listNexusDownloads: () =>
    invoke<NexusDownloadRecord[]>("list_nexus_downloads"),

  // Help Center / Crash Analyzer & Mod Logs
  discoverCrashes: () => invoke<CrashItemSummary[]>("discover_crashes"),
  analyzeCrash: (path: string) => invoke<CrashReport>("analyze_crash", { path }),
  archiveCrashToProfile: (path: string, profileId?: string | null) =>
    invoke<string>("archive_crash_to_profile", {
      path,
      profileId: profileId ?? null,
    }),
  deleteCrashLog: (path: string) =>
    invoke<void>("delete_crash_log", { path }),
  listModLogSources: () =>
    invoke<ModLogSourceRecord[]>("list_mod_log_sources"),
  addModLogSource: (
    modId: string | null,
    modName: string,
    label: string,
    path: string,
    notes: string
  ) =>
    invoke<ModLogSourceRecord>("add_mod_log_source", {
      modId,
      modName,
      label,
      path,
      notes,
    }),
  deleteModLogSource: (sourceId: string) =>
    invoke<void>("delete_mod_log_source", { sourceId }),

  // Dedicated Server Host & Client-Host Sync
  listServerWorlds: () => invoke<ServerWorldRecord[]>("list_server_worlds"),
  createServerWorld: (
    name: string,
    installDir: string,
    profileId: string | null,
    gamePort: number,
    maxPlayers: number,
    syncPassword: string
  ) =>
    invoke<ServerWorldRecord>("create_server_world", {
      name,
      installDir,
      profileId,
      gamePort,
      maxPlayers,
      syncPassword,
    }),
  updateServerWorld: (world: ServerWorldRecord) =>
    invoke<ServerWorldRecord>("update_server_world", { world }),
  deleteServerWorld: (worldId: string) =>
    invoke<void>("delete_server_world", { worldId }),
  getServerStatuses: () =>
    invoke<ServerRuntimeStatus[]>("get_server_statuses"),
  getServerLogs: (worldId: string) =>
    invoke<string[]>("get_server_logs", { worldId }),
  startServerWorld: (worldId: string) =>
    invoke<ServerRuntimeStatus>("start_server_world", { worldId }),
  stopServerWorld: (worldId: string) =>
    invoke<ServerRuntimeStatus>("stop_server_world", { worldId }),
  installServerViaSteamcmd: (worldId: string) =>
    invoke<string>("install_server_via_steamcmd", { worldId }),
  getSyncHostStatus: () => invoke<SyncHostStatus>("get_sync_host_status"),
  startSyncHost: (syncPort?: number, enableLan?: boolean) =>
    invoke<SyncHostStatus>("start_sync_host", {
      syncPort: syncPort ?? null,
      enableLan: enableLan ?? null,
    }),
  stopSyncHost: () => invoke<SyncHostStatus>("stop_sync_host"),
  scanLanWorlds: () => invoke<PublicWorldListing[]>("scan_lan_worlds"),
  probeDirectSyncHost: (endpoint: string) =>
    invoke<PublicWorldListing[]>("probe_direct_sync_host", { endpoint }),
  readModLegalDocs: (folderPath: string) =>
    invoke<ModLegalDoc[]>("read_mod_legal_docs", { folderPath }),
  readSyncManifest: (folderPath: string) =>
    invoke<import("./syncManifest").SyncModManifest | null>("read_sync_manifest", {
      folderPath,
    }),
  inspectModForPackage: (
    sourcePath: string,
    lane: string,
    modName: string,
    version?: string | null,
    author?: string | null
  ) =>
    invoke<import("../types").ModPackageInspection>("inspect_mod_for_package", {
      sourcePath,
      lane,
      modName,
      version: version ?? null,
      author: author ?? null,
    }),
  packageModArchive: (request: import("../types").PackageModRequest) =>
    invoke<import("../types").PackageModResult>("package_mod_archive", {
      request,
    }),
  modThumbnailRead: (modPath: string) =>
    invoke<{
      dataUrl: string;
      sourceUrl?: string | null;
      filePath: string;
      updated: boolean;
    } | null>("mod_thumbnail_read", { modPath }),
  modThumbnailSync: (
    modPath: string,
    project?: number | null,
    imageUrl?: string | null,
    force = false
  ) =>
    invoke<{
      dataUrl: string;
      sourceUrl?: string | null;
      filePath: string;
      updated: boolean;
    } | null>("mod_thumbnail_sync", {
      modPath,
      project: project ?? null,
      imageUrl: imageUrl ?? null,
      force,
    }),
  matchModVersion: (
    target: string,
    version: string,
    isProfileMod: boolean,
    source?: { project: number; file?: number | null } | null
  ) =>
    invoke<{ version: string; updatedFiles: string[] }>("match_mod_version", {
      target,
      version,
      isProfileMod,
      source: source ?? null,
    }),
  fingerprintInstalledMod: (
    path: string,
    name: string,
    lane: string,
    version?: string | null
  ) =>
    invoke<{
      digest: string;
      files: number;
      identity?: string;
      mounts: string[];
      ids: number;
      modules: string[];
      paths: number;
    }>("fingerprint_installed_mod", {
      path,
      name,
      lane,
      version: version ?? null,
    }),
  syncWorldToEarmarkedProfile: (
    endpoint: string,
    worldId: string,
    password: string,
    approval: string
  ) =>
    invoke<SyncResult>("sync_world_to_earmarked_profile", {
      endpoint,
      worldId,
      password,
      approval,
    }),

  // Author Publish Hub & Mod Page Studio
  authorPublishStatus: () => invoke<AuthorPublishStatus>("author_publish_status"),
  authorSavePublishToken: (provider: "curseforge_author" | "github", token: string) =>
    invoke<AuthorPublishStatus>("author_save_publish_token", { provider, token }),
  authorListNexusMods: (onlyDragonwilds = true, forceRefresh = false) =>
    invoke<AuthorNexusMod[]>("author_list_nexus_mods", {
      onlyDragonwilds,
      forceRefresh,
    }),
  authorListNexusModFiles: (v3ModId?: string | null, gameScopedModId?: number | null) =>
    invoke<[string, AuthorNexusFileSlot[]]>("author_list_nexus_mod_files", {
      v3ModId: v3ModId ?? null,
      gameScopedModId: gameScopedModId ?? null,
    }),
  authorGetNexusModDetails: (
    v3ModId?: string | null,
    gameScopedModId?: number | null,
    gameDomain?: string | null,
    forceRefresh = false
  ) =>
    invoke<AuthorNexusModDetails>("author_get_nexus_mod_details", {
      v3ModId: v3ModId ?? null,
      gameScopedModId: gameScopedModId ?? null,
      gameDomain: gameDomain ?? null,
      forceRefresh,
    }),
  authorUpdateNexusModPage: (request: NexusPageUpdateRequest) =>
    invoke<AuthorPublishResult>("author_update_nexus_mod_page", { request }),
  authorListPageTemplates: () =>
    invoke<AuthorPageTemplate[]>("author_list_page_templates"),
  authorSavePageTemplate: (template: AuthorPageTemplate) =>
    invoke<AuthorPageTemplate[]>("author_save_page_template", { template }),
  authorDeletePageTemplate: (id: string) =>
    invoke<AuthorPageTemplate[]>("author_delete_page_template", { id }),
  authorGetCurseForgeModDetails: (projectIdOrUrl: string) =>
    invoke<AuthorCurseForgeModDetails>("author_get_curseforge_mod_details", {
      projectIdOrUrl,
    }),
  authorSearchCurseForgeMods: (query: string) =>
    invoke<NexusModCard[]>("author_search_curseforge_mods", { query }),
  authorListWorkspaceLinks: () =>
    invoke<AuthorWorkspaceLink[]>("author_list_workspace_links"),
  authorSaveWorkspaceLink: (link: AuthorWorkspaceLink) =>
    invoke<AuthorWorkspaceLink[]>("author_save_workspace_link", { link }),
  authorDeleteWorkspaceLink: (id: string) =>
    invoke<AuthorWorkspaceLink[]>("author_delete_workspace_link", { id }),
  authorDownloadGalleryImages: (
    images: AuthorNexusGalleryImage[],
    destinationDir: string
  ) =>
    invoke<string[]>("author_download_gallery_images", {
      images,
      destinationDir,
    }),
  authorListStagedMedia: (modKey: string) =>
    invoke<AuthorStagedMedia[]>("author_list_staged_media", { modKey }),
  authorAddStagedMedia: (modKey: string, paths: string[]) =>
    invoke<AuthorStagedMedia[]>("author_add_staged_media", { modKey, paths }),
  authorAddStagedMediaBytes: (
    modKey: string,
    filename: string,
    base64Data: string,
    title?: string | null
  ) =>
    invoke<AuthorStagedMedia[]>("author_add_staged_media_bytes", {
      modKey,
      filename,
      base64Data,
      title: title ?? null,
    }),
  authorUpdateStagedMedia: (
    modKey: string,
    mediaId: string,
    title?: string | null,
    hostedUrl?: string | null
  ) =>
    invoke<AuthorStagedMedia[]>("author_update_staged_media", {
      modKey,
      mediaId,
      title: title ?? null,
      hostedUrl: hostedUrl ?? null,
    }),
  authorRemoveStagedMedia: (modKey: string, mediaId: string) =>
    invoke<AuthorStagedMedia[]>("author_remove_staged_media", { modKey, mediaId }),
  authorRevealStagedMediaFolder: (modKey: string) =>
    invoke<string>("author_reveal_staged_media_folder", { modKey }),
  authorUploadMediaToGitHub: (modKey: string, mediaId: string, repo: string) =>
    invoke<AuthorStagedMedia>("author_upload_media_to_github", {
      modKey,
      mediaId,
      repo,
    }),
  authorListNexusChangelogs: (v3ModId?: string | null, gameScopedModId?: number | null) =>
    invoke<AuthorNexusChangelog[]>("author_list_nexus_changelogs", {
      v3ModId: v3ModId ?? null,
      gameScopedModId: gameScopedModId ?? null,
    }),
  authorAddNexusChangelog: (
    v3ModId: string | null | undefined,
    gameScopedModId: number | null | undefined,
    version: string,
    changelog: string
  ) =>
    invoke<AuthorPublishResult>("author_add_nexus_changelog", {
      v3ModId: v3ModId ?? null,
      gameScopedModId: gameScopedModId ?? null,
      version,
      changelog,
    }),
  authorListNexusModBugs: (
    v3ModId: string,
    stateFilter?: "open" | "closed" | null,
    gameScopedModId?: number | null
  ) =>
    invoke<AuthorNexusModBug[]>("author_list_nexus_mod_bugs", {
      v3ModId,
      stateFilter: stateFilter ?? null,
      gameScopedModId: gameScopedModId ?? null,
    }),
  authorListAllNexusModBugs: (stateFilter?: "open" | "closed" | null) =>
    invoke<AuthorNexusModBug[]>("author_list_all_nexus_mod_bugs", {
      stateFilter: stateFilter ?? null,
    }),
  authorGetNexusModBugReplies: (bugId: string) =>
    invoke<import("../types").AuthorNexusModBugReply[]>("author_get_nexus_mod_bug_replies", {
      bugId,
    }),
  authorReplyNexusModBug: (bugId: string, content: string) =>
    invoke<AuthorPublishResult>("author_reply_nexus_mod_bug", {
      bugId,
      content,
    }),
  authorUpdateNexusModBug: (bugId: string, status: string, fixedVersion?: string | null) =>
    invoke<AuthorPublishResult>("author_update_nexus_mod_bug", {
      bugId,
      status,
      fixedVersion: fixedVersion ?? null,
    }),
  authorGetAutomations: () =>
    invoke<AuthorAutomationState>("author_get_automations"),
  authorInspectGitHubRelease: (repo: string, includePrereleases = false) =>
    invoke<GitHubReleasePreview>("author_inspect_github_release", {
      repo,
      includePrereleases,
    }),
  authorSaveGitHubSyncRule: (rule: GitHubSyncRule) =>
    invoke<AuthorAutomationState>("author_save_github_sync_rule", { rule }),
  authorDeleteGitHubSyncRule: (ruleId: string) =>
    invoke<AuthorAutomationState>("author_delete_github_sync_rule", { ruleId }),
  authorCheckGitHubSyncRule: (ruleId: string) =>
    invoke<GitHubSyncCheckResult>("author_check_github_sync_rule", { ruleId }),
  authorRunGitHubSyncRule: (ruleId: string, force = false) =>
    invoke<GitHubSyncRule>("author_run_github_sync_rule", { ruleId, force }),
  authorSaveTimedRelease: (job: TimedReleaseJob) =>
    invoke<AuthorAutomationState>("author_save_timed_release", { job }),
  authorUpdateTimedReleaseStatus: (jobId: string, status: "scheduled" | "paused") =>
    invoke<AuthorAutomationState>("author_update_timed_release_status", {
      jobId,
      status,
    }),
  authorDeleteTimedRelease: (jobId: string) =>
    invoke<AuthorAutomationState>("author_delete_timed_release", { jobId }),
  authorRunTimedReleaseNow: (jobId: string) =>
    invoke<TimedReleaseJob>("author_run_timed_release_now", { jobId }),
  mcpServerStatus: () => invoke<McpServerStatus>("mcp_server_status"),
  mcpServerSetWriteMode: (allowWrites: boolean) =>
    invoke<McpServerStatus>("mcp_server_set_write_mode", { allowWrites }),
  mcpServerSetAccessLevel: (accessLevel: "read" | "write" | "full") =>
    invoke<McpServerStatus>("mcp_server_set_access_level", { accessLevel }),
  mcpServerSetAutoStart: (autoStart: boolean) =>
    invoke<McpServerStatus>("mcp_server_set_auto_start", { autoStart }),
  mcpServerSetToolEnabled: (toolName: string, enabled: boolean) =>
    invoke<McpServerStatus>("mcp_server_set_tool_enabled", { toolName, enabled }),
  mcpServerResetToolRules: () =>
    invoke<McpServerStatus>("mcp_server_reset_tool_rules"),
  mcpServerStart: (port?: number | null) =>
    invoke<McpServerStatus>("mcp_server_start", { port: port ?? null }),
  mcpServerStop: () => invoke<McpServerStatus>("mcp_server_stop"),
  mcpServerRotateToken: () => invoke<McpServerStatus>("mcp_server_rotate_token"),
  // Game Settings & Multi-Source Keybinds
  readGameSettings: (platform?: string | null) =>
    invoke<import("../types").GameSettingsSnapshot>("read_game_settings", {
      platform: platform ?? null,
    }),
  saveGameSettings: (request: {
    platform?: string | null;
    updates: import("../types").IniKeyValue[];
    engineIniText?: string | null;
  }) =>
    invoke<import("../types").GameSettingsSnapshot>("save_game_settings", {
      request,
    }),
  openGameConfigFolder: (platform?: string | null) =>
    invoke<string>("open_game_config_folder", { platform: platform ?? null }),
  scanAllKeybinds: (platform?: string | null) =>
    invoke<import("../types").KeybindsSnapshot>("scan_all_keybinds", {
      platform: platform ?? null,
    }),
  saveKeybindRemap: (request: {
    id: string;
    newKey: string;
    modifiers?: string[] | null;
    platform?: string | null;
  }) =>
    invoke<import("../types").KeybindsSnapshot>("save_keybind_remap", {
      request,
    }),
  syncAiGatherContext: (
    includeLoadOrder: boolean,
    includeAuthorLinks: boolean,
    includeLatestCrash = false,
    activeStorefront?: string | null,
    directMode?: boolean,
    activeProfileId?: string | null
  ) =>
    invoke<string>("sync_ai_gather_context", {
      includeLoadOrder,
      includeAuthorLinks,
      includeLatestCrash,
      activeStorefront: activeStorefront ?? null,
      directMode: directMode ?? false,
      activeProfileId: activeProfileId ?? null,
    }),
  authorStatArchiveSizes: (paths: string[]) =>
    invoke<(number | null)[]>("author_stat_archive_sizes", { paths }),
  authorStageNexusUpload: (archivePath: string) =>
    invoke<import("../types").AuthorStagedNexusUpload>("author_stage_nexus_upload", {
      archivePath,
    }),
  authorPublishNexus: (request: NexusPublishRequest) =>
    invoke<AuthorPublishResult>("author_publish_nexus", { request }),
  authorExportNexusCollection: (request: {
    name: string;
    author: string;
    summary: string;
    description: string;
    gameDomain?: string | null;
    outputZipPath: string;
    mods: {
      name: string;
      version: string;
      nexusModId: number;
      fileId?: number | null;
      fileName?: string | null;
      sizeBytes?: number | null;
      optional: boolean;
      phase: number;
      author?: string | null;
      notes?: string | null;
    }[];
  }) => invoke<AuthorPublishResult>("author_export_nexus_collection", { request }),
  authorPushNexusCollection: (request: {
    collectionId: string;
    name: string;
    summary: string;
    description: string;
    categoryId?: number | null;
    author: string;
    gameDomain?: string | null;
    mods: {
      name: string;
      version: string;
      nexusModId: number;
      fileId?: number | null;
      fileName?: string | null;
      sizeBytes?: number | null;
      optional: boolean;
      phase: number;
      author?: string | null;
      notes?: string | null;
    }[];
    pushRevision: boolean;
  }) => invoke<AuthorPublishResult>("author_push_nexus_collection", { request }),
  authorCurseForgeGameVersions: () =>
    invoke<AuthorCurseForgeVersion[]>("author_curseforge_game_versions"),
  authorPublishCurseForge: (request: CurseForgePublishRequest) =>
    invoke<AuthorPublishResult>("author_publish_curseforge", { request }),
  authorListGitHubRepos: () =>
    invoke<AuthorGitHubRepo[]>("author_list_github_repos"),
  authorPublishGitHub: (request: GitHubPublishRequest) =>
    invoke<AuthorPublishResult>("author_publish_github", { request }),
  authorGetYouTubeChannel: () =>
    invoke<import("../types").AuthorYouTubeChannel | null>("author_get_youtube_channel"),
  authorLinkYouTubeChannel: (channelInput: string) =>
    invoke<import("../types").AuthorYouTubeChannel>("author_link_youtube_channel", {
      channelInput,
    }),
  authorUnlinkYouTubeChannel: () =>
    invoke<void>("author_unlink_youtube_channel"),
  authorPollModBoards: (
    followedNexusIds: number[],
    followedGithubRepos: string[],
    followedCurseforgeIds?: number[]
  ) =>
    invoke<import("../types").ModBoardsPollResult>("author_poll_mod_boards", {
      followedNexusIds,
      followedGithubRepos,
      followedCurseforgeIds: followedCurseforgeIds ?? [],
    }),
  authorYouTubeOAuthStatus: () =>
    invoke<import("../types").YouTubeOAuthStatus>("author_youtube_oauth_status"),
  authorYouTubeSaveOAuthClient: (clientId: string, clientSecret?: string | null) =>
    invoke<import("../types").YouTubeOAuthStatus>("author_youtube_save_oauth_client", {
      clientId,
      clientSecret: clientSecret ?? null,
    }),
  authorYouTubeOAuthConnect: () =>
    invoke<import("../types").YouTubeOAuthStatus>("author_youtube_oauth_connect"),
  authorYouTubeOAuthDisconnect: () =>
    invoke<import("../types").YouTubeOAuthStatus>("author_youtube_oauth_disconnect"),
  authorYouTubeListMyVideos: (maxResults?: number) =>
    invoke<import("../types").YouTubeMyVideoItem[]>("author_youtube_list_my_videos", {
      maxResults: maxResults ?? 20,
    }),
  authorYouTubeUploadVideo: (request: import("../types").YouTubeUploadRequest) =>
    invoke<import("../types").YouTubeUploadResult>("author_youtube_upload_video", {
      request,
    }),
  checkCoreFrameworkUpdates: (
    platform: GamePlatform,
    folder: string,
    force = false
  ) =>
    invoke<import("../types").CoreFrameworkUpdateSummary[]>(
      "check_core_framework_updates",
      { platform, folder, force }
    ),
  rssavesStatus: () =>
    invoke<import("../types").RsSavesStatus>("rssaves_status"),
  rssavesBackup: (label: string) =>
    invoke<import("../types").RsSavesBackupRecord>("rssaves_backup", { label }),
  rssavesListBackups: () =>
    invoke<import("../types").RsSavesBackupRecord[]>("rssaves_list_backups"),
  rssavesRestoreBackup: (backupId: string) =>
    invoke<number>("rssaves_restore_backup", { backupId }),
  rssavesDeleteBackup: (backupId: string) =>
    invoke<void>("rssaves_delete_backup", { backupId }),
  rssavesDeleteEntry: (entryPath: string) =>
    invoke<void>("rssaves_delete_entry", { entryPath }),
  rssavesDeleteEntries: (entryPaths: string[]) =>
    invoke<number>("rssaves_delete_entries", { entryPaths }),
  mobileBridgeStatus: () =>
    invoke<import("../types").MobileBridgeStatus>("mobile_bridge_status"),
  mobileBridgeStart: (port?: number | null) =>
    invoke<import("../types").MobileBridgeStatus>("mobile_bridge_start", {
      port: port ?? null,
    }),
  mobileBridgeStop: () =>
    invoke<import("../types").MobileBridgeStatus>("mobile_bridge_stop"),
  mobileBridgeCreatePairing: (allowKeySync: boolean, hostUrl?: string | null) =>
    invoke<import("../types").MobileBridgeStatus>("mobile_bridge_create_pairing", {
      allowKeySync,
      hostUrl: hostUrl ?? null,
    }),
  mobileBridgeRevokeDevice: (deviceId: string) =>
    invoke<import("../types").MobileBridgeStatus>("mobile_bridge_revoke_device", {
      deviceId,
    }),
  mobileBridgeListInbox: () =>
    invoke<import("../types").MobileInboxItem[]>("mobile_bridge_list_inbox"),
  mobileBridgeClearInbox: () =>
    invoke<void>("mobile_bridge_clear_inbox"),
  mobileBridgePublishEvent: (
    kind: "mod_update" | "game_patch" | "server_push" | "board_activity",
    title: string,
    detail: string,
    targetTab?: "pc" | "push" | "replies"
  ) =>
    invoke<void>("mobile_bridge_publish_event", {
      kind,
      title,
      detail,
      targetTab: targetTab ?? null,
    }),
};

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let val = bytes / 1024;
  let i = 0;
  while (val >= 1024 && i < units.length - 1) {
    val /= 1024;
    i++;
  }
  return `${val.toFixed(1)} ${units[i]}`;
}
