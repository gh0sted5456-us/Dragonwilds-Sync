export const GAME_STORES = ["steam", "epic", "gamepass"] as const;
export type GamePlatform = (typeof GAME_STORES)[number];

export const STORE_LABELS: Record<GamePlatform, string> = {
  steam: "Steam (Win64)",
  epic: "Epic Games (Win64)",
  gamepass: "Game Pass (WinGDK)",
};

export const STORE_SHORT: Record<GamePlatform, string> = {
  steam: "STEAM",
  epic: "EPIC",
  gamepass: "GAME PASS",
};

export type ModLane =
  | "ue4ss_core"
  | "ue4ss_mod"
  | "runeschema_core"
  | "runeschema_mod"
  | "vanilla_pak"
  | "loose_config";

export type EndorseStatus = "unknown" | "unendorsed" | "endorsed" | "dismissed";

export interface GameInstallation {
  platform: GamePlatform;
  rootPath: string;
  binariesDir: string;
  exePath: string;
  hasGameExecutable: boolean;
  ue4ssDir: string;
  ue4ssModsDir: string;
  runeschemaDir: string;
  runeschemaModsDir: string;
  paksDir: string;
  modsPakDir: string;
  savesDir: string;
  characterSavesDir: string | null;
  configDir: string;
  crashesDir: string;
  logsDir: string;
  buildId: string | null;
  isValid: boolean;
}

export interface ModRecord {
  id: string;
  name: string;
  folderName: string;
  version: string;
  author: string;
  lane: ModLane;
  isMaster: boolean;
  stagingPath: string;
  archiveName: string | null;
  nexusModId: number | null;
  nexusFileId: number | null;
  nexusUrl: string | null;
  endorseStatus: EndorseStatus;
  launchedWithMod: boolean;
  fomodChoicesJson: string | null;
  tags: string[];
  installedAt: string;
}

export interface ProfileRecord {
  id: string;
  name: string;
  description: string;
  isActive: boolean;
  excludeMasters: boolean;
  offlineMode: boolean;
  isolateSaves: boolean;
  launchArgs: string;
  customEngineIni: string;
  storePlatform: GamePlatform;
  targetStores: GamePlatform[];
  isServerProfile: boolean;
  serverWorldId: string | null;
  syncEndpoint: string | null;
  syncRevision: string | null;
  lastSyncedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

// A synced client profile also carries a server ID. It still launches the game.
export function hostedWorld(profile: ProfileRecord | null): string | null {
  return profile?.isServerProfile && !profile.syncEndpoint ? profile.serverWorldId : null;
}

export interface ProfileModEntry {
  profileId: string;
  modId: string;
  enabled: boolean;
  sortOrder: number;
  modRecord: ModRecord;
}

export interface AppSettings {
  setupPending: boolean;
  activePlatform: GamePlatform;
  steamRootOverride: string | null;
  epicRootOverride: string | null;
  gamepassRootOverride: string | null;
  stagingDir: string;
  backupsDir: string;
  autoBackupSavesOnSwitch: boolean;
  nexusApiKeyConfigured: boolean;
  curseforgeApiKeyConfigured: boolean;
  nxmRegistered: boolean;
  curseforgeHandlerRegistered: boolean;
  syncPort: number;
  lanDiscoveryEnabled: boolean;
}

export interface FomodFileMapping {
  source: string;
  destination: string;
  isFolder: boolean;
  priority: number;
}

export interface FomodFlagSet {
  name: string;
  value: string;
}

export interface FomodFlagDependency {
  flag: string;
  value: string;
}

export interface FomodPlugin {
  name: string;
  description: string;
  imagePath: string | null;
  imageDataUri: string | null;
  defaultType: string;
  files: FomodFileMapping[];
  conditionFlags: FomodFlagSet[];
}

export interface FomodGroup {
  name: string;
  groupType: string;
  plugins: FomodPlugin[];
}

export interface FomodStep {
  name: string;
  visibleOperator: string;
  visibleFlags: FomodFlagDependency[];
  groups: FomodGroup[];
}

export interface FomodConditionalPattern {
  operator: string;
  flagDependencies: FomodFlagDependency[];
  files: FomodFileMapping[];
}

export interface FomodConfig {
  moduleName: string;
  fomodRoot: string;
  requiredFiles: FomodFileMapping[];
  steps: FomodStep[];
  conditionalInstalls: FomodConditionalPattern[];
}

export interface FomodSelection {
  selected: Record<number, Record<number, number[]>>;
}

export interface InstallPayload {
  contentRoot: string;
  suggestedFolderName: string;
  suggestedLane: ModLane;
  suggestMaster: boolean;
  reason: string;
  relativePath: string;
  needsConfirmation: boolean;
  detectedFilesPreview: string[];
  detectedStoreVariant: string | null;
  hasUe4ssSignatures: boolean;
  isSignaturesPack: boolean;
  identity: ArchiveInspection["identity"];
  saveManifest: ArchiveInspection["saveManifest"];
}

export interface ModSource { project: number; file: number | null }
export interface ModUpdateTarget { id: string; installedAt: string; manual?:boolean; allowMismatch?:boolean }

export interface ArchiveInspection {
  saveSource?:string;
  saves?: {hash:string;kind:"world"|"player";mode?:string;name:string;size:number}[];
  downloadSource?: ModSource;
  payloads: InstallPayload[];
  saveManifest?: { modId:string; name:string; version:string; entries:number; fingerprint:string } | null;
  sessionId: string;
  identity?: {
    modId: string;
    githubRepo?: string | null;
    githubAsset?: string | null;
    name?: string | null;
    author?: string | null;
    version?: string | null;
    provider: "nexus" | "curseforge" | null;
    projectId?: number | null;
    fileId?: number | null;
    projectUrl: string | null;
    runtimeRole: string | null;
    hotload: boolean | null;
    license?: string | null;
    requires?: string[];
    sourceKind?: string | null;
  } | null;
  archiveName: string;
  sourceArchivePath?: string | null;
  tempExtractDir: string;
  suggestedName: string;
  suggestedFolderName: string;
  suggestedLane: ModLane;
  suggestMaster: boolean;
  contentRoot: string;
  detectedFilesPreview: string[];
  hasFomod: boolean;
  fomod: FomodConfig | null;
  needsConfirmation: boolean;
  nexusModId: number | null;
  nexusFileId: number | null;
  version: string;
  author: string;
  detectedStoreVariant: string | null;
  hasUe4ssSignatures: boolean;
  isSignaturesPack: boolean;
}

export interface InstallModRequest {
  scanSaves?: boolean;
  source?: ModSource;
  update?: ModUpdateTarget;
  updatePath?: string;
  allowMismatch?: boolean;
  sessionId: string;
  tempExtractDir: string;
  contentRoot: string;
  name: string;
  folderName: string;
  version: string;
  author: string;
  lane: ModLane;
  isMaster: boolean;
  archiveName: string | null;
  nexusModId: number | null;
  nexusFileId: number | null;
  profileId: string | null;
  fomodConfig: FomodConfig | null;
  fomodSelection: FomodSelection | null;
  storeVariant?: string | null;
  keepExtract?: boolean;
}

export interface PakConflict {
  filename: string;
  modNames: string[];
  winner: string;
}

export interface DeploySummary {
  launchMessage: string | null;
  profileId: string;
  profileName: string;
  junctionsCreated: number;
  hardlinksCreated: number;
  copiesCreated: number;
  generatedFiles: number;
  pakConflicts: PakConflict[];
  crossDriveFallbackUsed: boolean;
  warnings: string[];
}

export interface DeploymentRecord {
  sourcePath: string;
  targetPath: string;
  linkType: string;
  modId: string | null;
  modName: string | null;
  lane: ModLane | null;
  sha256: string | null;
}

export interface DeploymentManifest {
  profileId: string;
  profileName: string;
  platform: GamePlatform;
  deployedAt: string;
  entries: DeploymentRecord[];
  backedUpVanillaFiles: string[];
  selection?: ModSnapshotEntry[] | null;
}

export interface SaveBackupRecord {
  id: string;
  profileId: string;
  platform: GamePlatform;
  label: string;
  backupKind: "world" | "player" | "both" | string;
  worldCount: number;
  playerCount: number;
  archivePath: string;
  sizeBytes: number;
  createdAt: string;
}

export interface DiscoveredSaveFile {
  wgsSlot?: "Current" | "Backup" | "Unlisted" | "Unknown slot" | null;
  id: string;
  name: string;
  saveType: "world" | "player" | string;
  format: "sav" | "wgs" | string;
  scope: "singleplayer" | "gamepass" | "server" | string;
  sourceLabel: string;
  serverWorldId: string | null;
  path: string;
  sizeBytes: number;
  modifiedAt: string;
}

export interface DedicatedServerIniConfig {
  iniPath: string;
  exists: boolean;
  serverName: string;
  defaultWorldName: string;
  ownerId: string;
  worldPassword: string;
  platformPolicy: string;
  serverGuid: string;
}

export interface SavePlayTypeInfo {
  path: string;
  saveType: "world" | "player" | string;
  containerFormat: string;
  detectedPlayType: "Standard" | "Hard" | "Creative" | "Custom" | "Unknown" | string;
  fieldName: string | null;
  canConvertPlayType: boolean;
  note: string;
}

export interface SaveConversionResult {
  outputPath: string;
  backupPath: string | null;
  inputBytes: number;
  outputBytes: number;
  summary: string;
}

export interface VanillaEstimate {
  exeBytes: number;
  exeFileCount: number;
  paksBytes: number;
  paksFileCount: number;
  buildId: string | null;
  steamUpdateLocked: boolean;
}

export interface VanillaBackupRecord {
  id: string;
  platform: GamePlatform;
  label: string;
  buildId: string | null;
  includePaks: boolean;
  backupDir: string;
  sizeBytes: number;
  fileCount: number;
  createdAt: string;
}

export interface NexusCategory {
  id: number;
  name: string;
}

export interface NexusRequirement {
  modId: number | null;
  name: string;
  url: string | null;
  notes: string;
  isFrameworkHint: boolean;
}

export interface ModDonationLink {
  provider: "kofi" | "patreon" | "buymeacoffee" | "paypal" | "github_sponsors" | "donate" | string;
  label: string;
  url: string;
}

export interface NexusPermissionItem {
  title: string;
  status: "allowed" | "ask" | "denied" | "info" | string;
  description: string;
}

export interface NexusStickyPost {
  author: string;
  snippet: string;
}

export interface NexusPagePermissions {
  modId: number;
  items: NexusPermissionItem[];
  authorNotes?: string | null;
  fileCredits?: string | null;
  donationPoints?: string | null;
  aiDisclosure?: string | null;
  postsCount?: number | null;
  hasForumTab?: boolean | null;
  bugsCount?: number | null;
  imagesCount?: number | null;
  videosCount?: number | null;
  stickyPosts?: NexusStickyPost[];
  capturedAt: number;
}

export interface NexusModCard {
  modId: number;
  name: string;
  summary: string;
  author: string;
  uploaderName?: string | null;
  uploaderMemberId?: number | null;
  coAuthors?: string[];
  authorUrl: string;
  uploaderAvatar: string | null;
  version: string;
  endorsements: number;
  downloads: number;
  uniqueDownloads?: number | null;
  pictureUrl: string | null;
  category: string;
  tags: string[];
  requirements: NexusRequirement[];
  createdAt: string;
  updatedAt: string;
  pageUrl: string;
  sources: string[];
  curseforgeModId: number | null;
  curseforgeUrl: string | null;
  curseforgeDownloads: number | null;
  curseforgeUpdatedAt: string | null;
  curseforgeSummary: string | null;
  githubRepo?: string | null;
  githubUrl?: string | null;
  syncCompatible?: boolean;
  moddingCommunity?: boolean;
  donationLinks?: ModDonationLink[];
  hasDonationMention?: boolean;
}

export interface NexusContentPreview {
  modId: number;
  fileId: number;
  detectedRoute: string;
  hasFomod: boolean;
  entries: string[];
  note: string | null;
}

export interface ModLegalDoc {
  filename: string;
  relativePath: string;
  kind: "license" | "permissions" | "credits" | "usage" | "notice" | string;
  title: string;
  content: string;
  truncated: boolean;
}

export interface NexusModDetail {
  modId: number;
  name: string;
  summary: string;
  description: string;
  author: string;
  uploaderName?: string | null;
  uploaderMemberId?: number | null;
  authorUrl: string;
  uploaderAvatar: string | null;
  version: string;
  endorsements: number;
  downloads: number;
  uniqueDownloads?: number | null;
  pictureUrl: string | null;
  category: string;
  tags: string[];
  requirements: NexusRequirement[];
  createdAt: string;
  updatedAt: string;
  pageUrl: string;
  files: NexusModFile[];
  sources: string[];
  curseforgeModId: number | null;
  curseforgeUrl: string | null;
  curseforgeDownloads: number | null;
  curseforgeUpdatedAt: string | null;
  curseforgeSummary: string | null;
  license?: string | null;
  permissionsUrl?: string | null;
}

export interface DiscoveredModDir {
  label: string;
  path: string;
  exists: boolean;
  itemCount: number;
  isLegacyLayout: boolean;
}

export interface DetectedImportItem {
  name: string;
  folderName: string;
  lane: ModLane;
  enabled: boolean;
  sortOrder: number;
  paths: string[];
  sourceLocation: string;
  isManaged: boolean;
}

export interface GameImportPreview {
  gameDir: string;
  normalizedRoot: string;
  platform: GamePlatform;
  detectedPlatform: GamePlatform;
  isValid: boolean;
  hasUe4ssCore: boolean;
  ue4ssCoreManaged: boolean;
  ue4ssSigCount: number;
  missingGamepassSigs: boolean;
  hasRuneschemaCore: boolean;
  runeschemaCoreManaged: boolean;
  ue4ssMods: DetectedImportItem[];
  runeschemaMods: DetectedImportItem[];
  pakMods: DetectedImportItem[];
  worldSaveCount: number;
  charSaveCount: number;
  hasEngineIni: boolean;
  unmanagedCount: number;
  managedCount: number;
  externalManager: string | null;
  discoveredDirs: DiscoveredModDir[];
}

export interface ImportGameRequest {
  gameDir: string;
  platform: GamePlatform;
  profileName: string;
  importMods: boolean;
  importSaves: boolean;
  importEngineIni: boolean;
  convertToManagedJunctions: boolean;
  keepLoaders?: boolean;
}

export interface GameImportResult {
  profile: ProfileRecord;
  importedModsCount: number;
  importedSaves: boolean;
  importedEngineIni: boolean;
  convertedToJunctions: boolean;
  quarantinePath: string | null;
}

export interface NexusDownloadRecord {
  nexusModId: number;
  nexusFileId: number | null;
  lastDownloadedAt: string;
}

export interface ModSnapshotEntry {
  modId: string;
  name: string;
  folderName: string;
  version: string;
  lane: ModLane;
  isMaster: boolean;
  sortOrder: number;
}

export interface NexusModFile {
  primary?: boolean;
  fileId: number;
  name: string;
  version: string;
  categoryName: string;
  fileName: string;
  sizeKb: number;
  description: string;
  uploadedAt?: string | null;
}

export interface DownloadProgressEvent {
  modId: number;
  fileId: number;
  fileName: string;
  downloadedBytes: number;
  totalBytes: number | null;
  status: string;
  provider?: string | null;
  currentFile?: string | null;
  filesDone?: number | null;
  totalFiles?: number | null;
}

export interface CrashItemSummary {
  id: string;
  sourceKind: string;
  title: string;
  path: string;
  modifiedAt: string;
  sizeBytes: number;
  profileId: string | null;
  profileName: string | null;
  modCount: number | null;
  isArchived: boolean;
  associatedModId: string | null;
  associatedModName: string | null;
}

export interface ModLogSourceRecord {
  id: string;
  modId: string | null;
  modName: string;
  label: string;
  path: string;
  notes: string;
  createdAt: string;
}

export interface EvidenceSource {
  sourceKind: string;
  label: string;
  summary: string;
  findings: string[];
}

export interface SuspectMod {
  modId: string | null;
  modName: string;
  author: string | null;
  lane: ModLane | null;
  reason: string;
  nexusModId: number | null;
  talkPageUrl: string | null;
  bugsPageUrl: string | null;
  searchNexusUrl: string;
}

export interface RelatedPakGroup {
  modName: string;
  folderDisplay: string;
  primaryPak: string | null;
  paks: string[];
  modifiedLabel: string | null;
}

export interface CrashBrief {
  dumpFile: string | null;
  threadId: number | null;
  threadRole: string | null;
  exceptionHex: string | null;
  modDllFrames: string | null;
  fatalErrorBlock: string | null;
  relatedPaks: RelatedPakGroup | null;
  takeaway: string | null;
}

export type IncidentLead={name:string;reason:string;basis:string};
export interface CrashReport {
  activity?:{
    mods:Array<{folder:string;name:string;loader:string;version:string;state:string;source:string;line:number;evidence:string}>;
    faultOwner?:string|null;instruction?:string|null;thread?:string|null;stall?:string|null;
    samples:string[];leads:IncidentLead[];similar?:IncidentLead[];
  };
  brief?: CrashBrief | null;
  viewerLogs?:[string,string][];
  bundleName?: string | null;
  sharedZip?: string | null;
  matches:Array<{modId:string;name:string;version:string;lane:ModLane;evidence:string;digest:string;nexusModId:number|null}>;
  serialization?: {package:string;packageId?:string;object?:string;className?:string;file?:string;line?:number;expected:number;actual:number;message:string}|null;
  sourcePath: string;
  severity: "critical" | "warning" | "info";
  category: string;
  headline: string;
  whatWentWrong: string;
  whereItHappened: string;
  suspectMods: SuspectMod[];
  evidenceSources: EvidenceSource[];
  suggestedFixes: string[];
  engineVersion: string | null;
  exceptionCode: string | null;
  crashAddress: string | null;
  faultingModule: string | null;
  callStackFrames: string[];
  crashTimeline: string[];
  loadedModDlls: string[];
  memorySummary: string | null;
  osAndCpu: string | null;
  rawExcerpt: string;
  redactedShareText: string;
  profileId: string | null;
  profileName: string | null;
  modlistAtCrash: ModSnapshotEntry[];
  isArchived: boolean;
}

export interface ServerWorldRecord {
  inherited: boolean;
  id: string;
  name: string;
  installDir: string;
  profileId: string;
  gamePort: number;
  queryPort: number;
  restApiPort: number;
  restApiEnabled: boolean;
  maxPlayers: number;
  modsEnabled: boolean;
  serverPassword: string;
  syncEnabled: boolean;
  syncPassword: string;
  extraArgs: string;
  createdAt: string;
  updatedAt: string;
}

export interface ServerRuntimeStatus {
  installing: boolean;
  worldId: string;
  running: boolean;
  pid: number | null;
  hasBinary: boolean;
  binaryPath: string;
  logCount: number;
}

export interface ServerLogEvent {
  worldId: string;
  line: string;
}

export interface WorldCard {
  about:string; community:string; communityNotes?:string; notesUpdatedAt?:string; showWorld:boolean; activeWorld:string; gameMode:string; rules:string[]; players:number; policy:string;
}
export interface PublicWorldListing {
  card?:WorldCard;
  worldId: string;
  name: string;
  gamePort: number;
  syncPort: number;
  passwordRequired: boolean;
  modCount: number;
  revision: string;
  queriedIp: string | null;
}

export interface SyncHostStatus {
  running: boolean;
  syncPort: number;
  lanBroadcasting: boolean;
  publishedWorlds: number;
}

export interface SyncProgressEvent {
  approval?: string | null;
  stage: string;
  worldName: string;
  currentFile: string;
  completedFiles: number;
  totalFiles: number;
  downloadedBytes: number;
  totalBytes: number;
  reusedFiles: number;
}

export interface SyncResult {
  profile: ProfileRecord;
  revision: string;
  downloadedFiles: number;
  reusedFiles: number;
  totalBytes: number;
  unitsSynced: number;
}

export interface SteamNewsItem {
  gid: string;
  title: string;
  url: string;
  author: string;
  summary: string;
  feedLabel: string;
  feedName: string;
  isOfficial: boolean;
  publishedAt: string;
}

export interface LauncherReleaseItem {
  tag: string;
  title: string;
  summary: string;
  url: string;
  publishedAt: string;
  prerelease: boolean;
  kind: "release" | "commit" | string;
}

export interface DiscordActiveMember {
  id: string;
  name: string;
  avatar: string | null;
  status: string | null;
}

export interface DiscordCommunityInfo {
  inviteUrl: string;
  guildId: string | null;
  guildName: string;
  guildDescription?: string | null;
  guildIcon: string | null;
  onlineCount: number;
  memberCount: number;
  widgetEnabled: boolean;
  activeMembers: DiscordActiveMember[];
  live: boolean;
}

export interface CommunityNoteItem {
  id: string;
  source: "server_live" | "server_lan" | "server_local" | "discord" | "feed" | string;
  serverName: string;
  title: string;
  body: string;
  worldName?: string | null;
  gameMode?: string | null;
  modCount?: number | null;
  endpoint?: string | null;
  url?: string | null;
  publishedAt: string;
  rules: string[];
  pinned: boolean;
}

export interface CommunityNoteFeed {
  id: string;
  label: string;
  url: string;
}

export interface PackageFileEntry {
  relativePath: string;
  sizeBytes: number;
  category: "legal" | "mod_file" | "junk" | string;
  reason: string;
  includeByDefault: boolean;
  legalKind?: string | null;
  hasFindings: boolean;
}

export interface SterilizationFinding {
  relativePath: string;
  kind: "local_path" | "secret" | string;
  severity: "warning" | "high" | string;
  line: number;
  summary: string;
  snippet: string;
  autoScrubbable: boolean;
}

export interface ModPackageInspection {
  sourcePath: string;
  isDirectory: boolean;
  modName: string;
  modId?: string | null;
  version: string;
  author: string;
  lane: string;
  folderName: string;
  suggestedZipName: string;
  suggestedOutputDir: string;
  files: PackageFileEntry[];
  legalDocs: ModLegalDoc[];
  findings: SterilizationFinding[];
  totalFiles: number;
  includedDefaultCount: number;
  junkCount: number;
  legalCount: number;
  totalBytes: number;
  includedDefaultBytes: number;
  junkBytes: number;
  skippedSymlinks: number;
  existingSyncManifest?: import("../lib/syncManifest").SyncModManifest | null;
  detectedSourceUrl?: string | null;
  detectedProvider?: string | null;
  detectedProjectId?: number | null;
  detectedGithubRepo?: string | null;
  detectedRequires?: string[];
  detectedRuntimeRole?: string | null;
}

export interface ExtraLegalFile {
  filename: string;
  content?: string | null;
  sourcePath?: string | null;
}

export interface PackageModRequest {
  sourcePath: string;
  outputZipPath: string;
  rootLayout: "mod_folder" | "loader_relative" | "flat";
  lane: string;
  wrapperFolderName: string;
  includedFiles: string[];
  extraLegalFiles: ExtraLegalFile[];
  scrubLocalPaths: boolean;
  normalizeTimestamps: boolean;
  writeSha256Sidecar: boolean;
  cleanSourceFolder: boolean;
  deleteFromSource: string[];
  stripEmptyDirsOnSource: boolean;
  syncManifest?: import("../lib/syncManifest").SyncModManifest | null;
  embedLegalDocsInManifest?: boolean;
  keepStandaloneLegalFiles?: boolean;
  syncRequiresToModJson?: boolean;
}

export interface PackageModResult {
  outputZipPath: string;
  sha256: string;
  sha256SidecarPath?: string | null;
  zipSizeBytes: number;
  uncompressedBytes: number;
  packagedFiles: number;
  legalFilesIncluded: number;
  filesScrubbed: number;
  sourceFilesDeleted: number;
  sourceDirsRemoved: number;
}

export interface AuthorPublishProgressEvent {
  provider: string;
  stage: string;
  detail: string;
  current: number;
  total: number;
  fileName?: string | null;
}

export interface AuthorPublishStatus {
  nexusConfigured: boolean;
  nexusUsername?: string | null;
  curseforgeCoreConfigured: boolean;
  curseforgeAuthorConfigured: boolean;
  githubConfigured: boolean;
  githubUsername?: string | null;
}

export interface AuthorCurseForgeModDetails {
  projectId: number;
  slug: string;
  name: string;
  summary: string;
  descriptionHtml: string;
  author: string;
  downloads: number;
  logoUrl?: string | null;
  screenshots: AuthorNexusGalleryImage[];
  pageUrl: string;
  consoleUrl: string;
  editDescriptionUrl: string;
  filesUrl: string;
  imagesUrl: string;
}

export interface AuthorNexusChangelog {
  version: string;
  entries: string[];
}

export interface ModChangelogVersion {
  version: string;
  entries: string[];
  html?: string | null;
  source: "nexus" | "curseforge" | "file_notes" | string;
}

export interface AuthorNexusModBug {
  id: string;
  modV3Id?: string;
  modName?: string;
  modId?: number | null;
  title: string;
  description: string;
  status: string;
  priority: string;
  isPrivate: boolean;
  isLocked: boolean;
  reporter: string;
  downloadedVersion?: string | null;
  fixedVersion?: string | null;
  replyCount: number;
  createdAt: string;
  lastActivityAt?: string;
  url?: string;
}

export interface AuthorNexusModBugReply {
  id: string;
  author: string;
  content: string;
  createdAt: string;
}

export type McpAccessLevel = "read" | "write" | "full";

export interface McpToolSummary {
  name: string;
  description: string;
  category?: string;
  mutates?: boolean;
  tier?: McpAccessLevel | string;
  ruleEnabled?: boolean;
  active?: boolean;
}

export interface McpServerStatus {
  running: boolean;
  port: number;
  endpoint: string;
  token: string;
  allowWrites?: boolean;
  accessLevel?: McpAccessLevel;
  autoStart?: boolean;
  disabledTools?: string[];
  tools: McpToolSummary[];
  clientConfigJson: string;
}

export interface AuthorWorkspaceLink {
  id: string;
  displayName: string;
  nexusV3Id?: string | null;
  nexusModId?: number | null;
  nexusDomain?: string | null;
  curseforgeProjectId?: number | null;
  curseforgeSlug?: string | null;
  githubRepo?: string | null;
  localModId?: string | null;
  updatedAt: string;
}

export interface AuthorNexusMod {
  v3Id: string;
  gameScopedId: string;
  modId: number;
  name: string;
  gameDomain: string;
  gameName: string;
  thumbnailUrl?: string | null;
  status: string;
  affiliation: string;
  openBugCount: number;
  pageUrl: string;
  editUrl: string;
  imagesUrl: string;
  filesUrl: string;
  permissionsUrl: string;
  bugsUrl: string;
  categoryName?: string | null;
  downloads?: number;
  uniqueDownloads?: number;
  endorsements?: number;
  views?: number;
  commentCount?: number;
  fileCount?: number;
  quarantinedFileCount?: number;
  pendingMediaCount?: number;
  updatedAt?: string;
}

export type NexusSlotLifecycleStatus = "active" | "old" | "archived" | "removed";

export interface AuthorNexusFileSlot {
  id: string;
  name: string;
  isActive: boolean;
  lastFileUploadedAt?: string | null;
  versionsCount: number;
  archivedCount: number;
  removedCount: number;
  slotStatus?: NexusSlotLifecycleStatus;
  category?: string | null;
  latestVersion?: string | null;
  activeVersionsCount?: number;
  isPrimary?: boolean;
  latestFileName?: string | null;
  liveFileId?: number | null;
  sizeBytes?: number | null;
}

export interface AuthorNexusGalleryImage {
  id: string;
  title: string;
  url: string;
  thumbnailUrl: string;
  largeThumbnailUrl: string;
}

export interface AuthorStagedMedia {
  id: string;
  filename: string;
  title: string;
  mime: string;
  sizeBytes: number;
  isGif: boolean;
  localPath: string;
  hostedUrl?: string | null;
  createdAt: string;
}

export interface AuthorNexusModDetails {
  v3Id: string;
  gameScopedId: string;
  modId: number;
  gameDomain: string;
  name: string;
  summary: string;
  description: string;
  version: string;
  author: string;
  status: string;
  categoryName?: string | null;
  downloads: number;
  uniqueDownloads: number;
  endorsements: number;
  views: number;
  primaryImage?: AuthorNexusGalleryImage | null;
  galleryImages: AuthorNexusGalleryImage[];
  pageUrl: string;
  editUrl: string;
  imagesUrl: string;
  filesUrl: string;
  permissionsUrl: string;
}

export interface NexusPageUpdateRequest {
  v3ModId?: string | null;
  gameScopedModId?: number | null;
  gameDomain?: string | null;
  name?: string | null;
  summary?: string | null;
  description?: string | null;
}

export interface AuthorPageTemplate {
  id: string;
  name: string;
  category: string;
  format: "bbcode" | "markdown" | "html" | string;
  summaryTemplate: string;
  bodyTemplate: string;
  updatedAt: string;
}

export interface AuthorCurseForgeVersion {
  id: number;
  name: string;
  slug: string;
  gameVersionTypeId?: number | null;
}

export interface AuthorGitHubRepo {
  fullName: string;
  name: string;
  private: boolean;
  htmlUrl: string;
  description?: string | null;
  updatedAt?: string | null;
}

export interface NexusPublishRequest {
  v3ModId?: string | null;
  gameScopedModId?: number | null;
  fileId?: string | null;
  archivePath: string;
  displayName: string;
  version: string;
  category: "main" | "optional" | "miscellaneous";
  description?: string | null;
  changelog?: string | null;
  archiveExistingVersion: boolean;
  updateModVersion: boolean;
  primaryModManagerDownload: boolean;
  allowModManagerDownload: boolean;
  showRequirementsPopUp: boolean;
  stagedUploadId?: string | null;
}

export interface AuthorStagedNexusUpload {
  uploadId: string;
  filename: string;
  sizeBytes: number;
}

export interface CurseForgePublishRequest {
  projectId: number;
  archivePath: string;
  displayName: string;
  changelog: string;
  changelogType: "markdown" | "html" | "text";
  releaseType: "release" | "beta" | "alpha";
  gameVersions: number[];
  isMarkedForManualRelease: boolean;
}

export interface GitHubPublishRequest {
  repo: string;
  tagName: string;
  releaseName: string;
  body: string;
  archivePath: string;
  draft: boolean;
  prerelease: boolean;
  uploadSha256: boolean;
}

export interface AuthorPublishResult {
  provider: string;
  id: string;
  url: string;
  message: string;
}

export interface GitHubAssetSlotMapping {
  pattern: string;
  slotId: string;
  slotName: string;
  displayName: string;
  category: "main" | "optional" | "miscellaneous";
  isPrimary: boolean;
  toNexus: boolean;
  toCurseforge: boolean;
}

export interface GitHubSyncRule {
  id: string;
  modKey: string;
  modName: string;
  nexusV3Id?: string | null;
  nexusModId?: number | null;
  curseforgeProjectId?: number | null;
  githubRepo: string;
  includePrereleases: boolean;
  useReleaseNotesAsChangelog: boolean;
  archiveExistingVersion: boolean;
  updateModVersion: boolean;
  pushToCurseforge: boolean;
  cfReleaseType: "release" | "beta" | "alpha";
  cfGameVersions: number[];
  mappings: GitHubAssetSlotMapping[];
  enabled: boolean;
  autoPollMinutes: number;
  lastCheckedAt?: string | null;
  lastSyncedVersion?: string | null;
  lastStatus?: string | null;
  lastMessage?: string | null;
}

export interface TimedReleaseFile {
  archivePath: string;
  displayName: string;
  version: string;
  nexusSlotId: string;
  nexusCategory: "main" | "optional" | "miscellaneous";
  fileDescription: string;
  customChangelog?: string | null;
  isPrimary: boolean;
  toNexus: boolean;
  toCurseforge: boolean;
  cfReleaseType: "release" | "beta" | "alpha";
}

export interface TimedReleaseJob {
  id: string;
  modKey: string;
  modName: string;
  nexusV3Id?: string | null;
  nexusModId?: number | null;
  curseforgeProjectId?: number | null;
  scheduledAtUtc: string;
  changelog: string;
  postChangelogToNexus: boolean;
  archiveExistingVersion: boolean;
  updateModVersion: boolean;
  cfChangelogType: "markdown" | "html" | "text";
  cfGameVersions: number[];
  files: TimedReleaseFile[];
  status: "scheduled" | "paused" | "running" | "completed" | "failed" | string;
  createdAt: string;
  executedAt?: string | null;
  lastMessage?: string | null;
}

export interface AuthorAutomationState {
  githubRules: GitHubSyncRule[];
  timedReleases: TimedReleaseJob[];
}

export interface GitHubReleaseAssetInfo {
  id: number;
  name: string;
  size: number;
  downloadUrl: string;
}

export interface GitHubReleasePreview {
  tagName: string;
  version: string;
  name: string;
  body: string;
  publishedAt: string;
  htmlUrl: string;
  prerelease: boolean;
  assets: GitHubReleaseAssetInfo[];
}

export interface MatchedGitHubAsset {
  assetName: string;
  assetSize: number;
  downloadUrl: string;
  slotId: string;
  slotName: string;
  displayName: string;
  category: string;
  isPrimary: boolean;
  slotCurrentVersion?: string | null;
  needsUpload: boolean;
  toNexus: boolean;
  toCurseforge: boolean;
}

export interface GitHubSyncCheckResult {
  githubVersion: string;
  nexusVersion?: string | null;
  updateNeeded: boolean;
  summary: string;
  matchedAssets: MatchedGitHubAsset[];
  release: GitHubReleasePreview;
}

export interface AuthorYouTubeVideo {
  videoId: string;
  title: string;
  url: string;
  thumbnailUrl: string;
  publishedAt: string;
}

export interface AuthorYouTubeChannel {
  channelId: string;
  handle?: string | null;
  title: string;
  channelUrl: string;
  studioUploadUrl: string;
  studioVideosUrl: string;
  videos: AuthorYouTubeVideo[];
  updatedAt: string;
}

export interface CurseForgeBoardSnapshot {
  projectId: number;
  name: string;
  statusCode: number;
  statusLabel: string;
  latestFileId?: number | null;
  latestFileName: string;
  latestFileDate: string;
  dateModified: string;
  downloads: number;
  pageUrl: string;
  filesUrl: string;
  isAuthored: boolean;
}

export interface ModBoardsPollResult {
  nexusUnreadNotifications?: number | null;
  authoredMods: Array<{
    v3Id: string;
    modId: number;
    name: string;
    openBugCount: number;
    commentCount?: number;
    quarantinedFileCount?: number;
    pendingMediaCount?: number;
    postsUrl: string;
    bugsUrl: string;
  }>;
  recentNexusBugs: AuthorNexusModBug[];
  curseforgeProjects: CurseForgeBoardSnapshot[];
  followedNexus: Array<{
    modId: number;
    name: string;
    version: string;
    updatedAt: string;
    endorsements: number;
  }>;
  followedGithub: Array<{
    repo: string;
    latestIssueNumber: number;
    latestIssueTitle: string;
    latestUpdatedAt: string;
    commentsCount: number;
    htmlUrl: string;
  }>;
}

export interface CoreFrameworkUpdateSummary {
  loader: "ue4ss" | "runeschema" | "settingsmenu" | "modmenu";
  installed: boolean;
  installedVersion: string | null;
  latestVersion: string | null;
  releaseId: string | null;
  source: string;
  updateAvailable: boolean;
  issue: string | null;
  managed: boolean;
  rssavesInstalled: boolean;
  rssavesVersion?: string | null;
}

export interface RsSavesSidecarEntry {
  id: string;
  name: string;
  kind: "character" | "world" | "vault_backup" | "preview_recovery" | string;
  path: string;
  metaPath?: string | null;
  sizeBytes: number;
  modifiedAt: string;
  sectionCount: number;
  note?: string | null;
}

export interface RsSavesBackupRecord {
  id: string;
  fileName: string;
  label: string;
  archivePath: string;
  sizeBytes: number;
  fileCount: number;
  createdAt: string;
}

export interface RsSavesStatus {
  runeschemaInstalled: boolean;
  runeschemaVersion?: string | null;
  rssavesPluginInstalled: boolean;
  rssavesVersion?: string | null;
  dataDir?: string | null;
  secondaryDataDirs: string[];
  sqlitePresent: boolean;
  sqliteBytes: number;
  wingdkSqlitePresent: boolean;
  wingdkSqliteBytes: number;
  recoveryVaultPresent: boolean;
  recoveryCatalogPresent: boolean;
  attributionCatalogPresent: boolean;
  characterSidecarCount: number;
  worldSidecarCount: number;
  vaultBackupCount: number;
  previewRecoveryCount: number;
  totalBytes: number;
  entries: RsSavesSidecarEntry[];
}

export interface YouTubeOAuthStatus {
  clientConfigured: boolean;
  clientIdHint?: string | null;
  connected: boolean;
  channelId?: string | null;
  channelTitle?: string | null;
  expiresAt?: number | null;
}

export interface YouTubeUploadRequest {
  videoPath: string;
  title: string;
  description: string;
  tags: string[];
  privacyStatus: "private" | "unlisted" | "public";
  categoryId?: string | null;
  madeForKids: boolean;
  thumbnailPath?: string | null;
}

export interface YouTubeUploadProgressEvent {
  stage: string;
  detail: string;
  bytesUploaded: number;
  totalBytes: number;
  percent: number;
}

export interface YouTubeUploadResult {
  videoId: string;
  url: string;
  studioEditUrl: string;
  privacyStatus: string;
  thumbnailApplied: boolean;
  thumbnailWarning?: string | null;
}

export interface YouTubeMyVideoItem {
  videoId: string;
  title: string;
  url: string;
  thumbnailUrl: string;
  publishedAt: string;
  privacyStatus: string;
}

export interface DetectedEndpoint {
  kind: "lan" | "tailscale" | "local" | string;
  label: string;
  ip: string;
  url: string;
}

export interface PairedMobileDeviceView {
  deviceId: string;
  deviceName: string;
  platform: string;
  pairedAt: string;
  lastSeenAt: string;
  keysSynced: boolean;
}

export interface MobilePairingSessionView {
  pairingToken: string;
  pin: string;
  pairingUrl: string;
  hostUrl: string;
  expiresInSecs: number;
  allowKeySync: boolean;
}

export interface MobileInboxItem {
  id: string;
  kind: "file" | "link" | string;
  label: string;
  pathOrUrl: string;
  note?: string | null;
  deviceName: string;
  sizeBytes?: number | null;
  receivedAt: string;
}

export interface MobileBridgeStatus {
  running: boolean;
  port: number;
  computerName: string;
  endpoints: DetectedEndpoint[];
  devices: PairedMobileDeviceView[];
  activePairing?: MobilePairingSessionView | null;
  inboxCount: number;
}

export interface HomeDashboardData {
  fetchedAt: string;
  currentVersion: string;
  latestReleaseTag: string | null;
  updateAvailable: boolean;
  steamNews: SteamNewsItem[];
  launcherUpdates: LauncherReleaseItem[];
  modUpdates: NexusModCard[];
  topMods?: NexusModCard[];
  discord: DiscordCommunityInfo;
  curseforgeConnected: boolean;
}

export type NavTab =
  | "home"
  | "profiles"
  | "nexus"
  | "saves"
  | "gamesettings"
  | "keybinds"
  | "author"
  | "ai"
  | "servers"
  | "sync"
  | "network"
  | "crashes"
  | "captures"
  | "settings"
  | "about";

export interface IniKeyValue {
  section: string;
  key: string;
  value: string;
}

export interface GameSettingsSnapshot {
  platform: string;
  configDir: string;
  gameUserSettingsPath: string;
  engineIniPath: string;
  exists: boolean;
  entries: IniKeyValue[];
  engineIniText: string;
}

export interface KeybindEntry {
  id: string;
  source: "game" | "settingsmenu" | "modmenu" | "ue4ss" | string;
  sourceName: string;
  modFolder?: string | null;
  action: string;
  label: string;
  category: string;
  key: string;
  defaultKey: string;
  modifiers: string[];
  filePath: string;
  section?: string | null;
  configKey: string;
  format: "input_ini" | "ini" | "json" | "lua" | string;
  editable: boolean;
  isCustom: boolean;
  conflictsWith: string[];
}

export interface EditOwnedModTarget {
  name: string;
  nexusModId?: number | null;
  curseforgeModId?: number | null;
  localModId?: string | null;
  token: number;
}

export interface KeybindsSnapshot {
  platform: string;
  configDir: string;
  ue4ssModsDir?: string | null;
  keybinds: KeybindEntry[];
  conflictCount: number;
  sourcesFound: string[];
}

export const LANE_LABELS: Record<ModLane, string> = {
  ue4ss_core: "UE4SS Core",
  ue4ss_mod: "UE4SS Mod",
  runeschema_core: "RuneSchema Core",
  runeschema_mod: "RuneSchema Mod",
  vanilla_pak: "Vanilla Pak (~mods)",
  loose_config: "Loose / Config",
};
