import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { openUrl } from "@tauri-apps/plugin-opener";
import { TopModalDialog } from "./TopModalDialog";
import {
  useVerifiedAuthor,
  fetchVerifiedAuthorIdentity,
  notifyAuthorIdentityChanged,
} from "../lib/verifiedAuthor";
import { open, save } from "@tauri-apps/plugin-dialog";
import {
  Check,
  Compass,
  Download,
  ExternalLink,
  Eye,
  EyeOff,
  Fingerprint,
  FolderOpen,
  FolderPlus,
  HardDrive,
  KeyRound,
  Link2,
  Loader2,
  Lock,
  Network,
  Plus,
  RefreshCw,
  Shield,
  Smartphone,
  Sparkles,
  Trash2,
  Upload,
  UploadCloud,
  Usb,
  User,
  X,
} from "lucide-react";
import { api } from "../lib/tauri";
import {
  CURSEFORGE_API_KEYS_URL,
  CURSEFORGE_AUTHOR_TOKENS_URL,
  GITHUB_PAT_URL,
  NEXUS_API_KEYS_URL,
} from "../lib/providerRoute";
import type { AuthorPublishStatus } from "../types";
import { safeStorageGet, safeStorageSet } from "../lib/storage";
import type { ModProvider } from "./ProviderBadge";
import { MobileCompanionPanel } from "./MobileCompanionPanel";
import {
  hydrateCrossStoreLinksFromAppData,
  removeCrossStoreLink,
  useCrossStoreLinks,
} from "../lib/crossStoreLinks";
import { openLink } from "../lib/providerLinks";

interface AiChatPreferences {
  activeProvider: string;
  models: Record<string, string>;
}

const AI_PROVIDER_IDS = [
  "gemini",
  "claude",
  "openai",
  "xai",
  "deepseek",
  "openrouter",
  "ollama",
  "lmstudio",
] as const;

const AI_PROVIDER_LABELS: Record<string, string> = {
  gemini: "Gemini",
  claude: "Claude",
  openai: "OpenAI",
  xai: "Grok",
  deepseek: "DeepSeek",
  openrouter: "OpenRouter",
  ollama: "Ollama",
  lmstudio: "LM Studio",
};

function readLocalAiPreferences(): AiChatPreferences {
  const models: Record<string, string> = {};
  for (const id of AI_PROVIDER_IDS) {
    const val = safeStorageGet("sync.chat.model." + id);
    if (val) models[id] = val;
  }
  return {
    activeProvider: safeStorageGet("sync.chat.provider") ?? "gemini",
    models,
  };
}

function applyImportedAiPreferences(prefs?: AiChatPreferences | null) {
  if (!prefs) return;
  if (prefs.activeProvider) {
    safeStorageSet("sync.chat.provider", prefs.activeProvider);
  }
  for (const [provider, model] of Object.entries(prefs.models ?? {})) {
    if (model && /^[A-Za-z0-9_.:/-]{1,128}$/.test(model)) {
      safeStorageSet("sync.chat.model." + provider, model);
    }
  }
}

interface MachineFingerprint {
  profileId: string;
  computerName: string;
  region: string;
  localIp: string;
  macHash: string;
  fingerprintHash: string;
}

interface LinkedAccountView {
  provider: string;
  label: string;
  username: string;
  hasSecret: boolean;
  secretPreview: string;
  websiteUrl: string;
  notes: string;
  linkedAt: string;
}

interface SyncProfileSummary {
  profileId: string;
  displayName: string;
  createdAt: string;
  updatedAt: string;
  accounts: LinkedAccountView[];
  lanShareEnabled: boolean;
  lanSharePath: string;
  lastSyncedAt: string | null;
  encryptedOnDisk: boolean;
  fingerprint: MachineFingerprint;
  configuredAiProviders?: string[];
  aiChatCount?: number;
  aiSharedFileCount?: number;
  crossStoreLinkCount?: number;
  importedAiPreferences?: AiChatPreferences | null;
}

interface UsbBackupSummary {
  version: number;
  createdAt: string;
  sourcePc: string;
  platform: string;
  hasMods: boolean;
  hasGameSettings: boolean;
  hasSaves: boolean;
  modCount: number;
  modFileCount: number;
  settingsFileCount: number;
  saveFileCount: number;
  totalBytes: number;
}

interface UsbWriteResult {
  keyPath: string;
  backupSummary?: UsbBackupSummary | null;
}

interface UsbRestoreResult {
  profile?: SyncProfileSummary | null;
  restoredMods: number;
  restoredModFiles: number;
  restoredSettingsFiles: number;
  restoredSaveFiles: number;
  totalBytes: number;
  warnings: string[];
}

interface UsbDriveInfo {
  rootPath: string;
  label: string;
  fileSystem: string;
  freeBytes: number;
  totalBytes: number;
  hasProfileKey: boolean;
  backupSummary?: UsbBackupSummary | null;
}

interface BackupLocationInfo {
  path: string;
  label: string;
  exists: boolean;
  freeBytes: number;
  totalBytes: number;
  hasProfileKey: boolean;
  backupSummary?: UsbBackupSummary | null;
}

interface Props {
  open: boolean;
  initialTab?: Tab;
  onClose: () => void;
  nexusConfigured: boolean;
  curseforgeConfigured: boolean;
  onKeySetup: (provider: ModProvider) => void;
  onOpenModSources: () => void;
  onOpenAiSettings: () => void;
  onRunSetup: () => void;
  onOpenNetwork: () => void;
  onInstallFile?: (path: string) => void;
  onNotify: (msg: string) => void;
  onCredentialsChanged: () => Promise<void>;
}

type Tab = "accounts" | "sync" | "mobile" | "usb";

const inputCls =
  "w-full rounded-lg bg-black/40 border border-white/10 px-3 py-2 text-xs text-zinc-100 placeholder:text-zinc-500 focus:outline-none focus:border-amber-400/60";
const btnCls =
  "inline-flex items-center gap-1.5 rounded-lg border border-white/10 bg-white/[0.04] hover:bg-white/[0.09] px-3 py-1.5 text-xs font-medium text-zinc-100 transition-colors disabled:opacity-50";

function fmtGb(bytes: number) {
  if (!bytes) return "0 GB";
  if (bytes < 1024 * 1024 * 1024) {
    return (bytes / (1024 * 1024)).toFixed(1) + " MB";
  }
  return (bytes / (1024 * 1024 * 1024)).toFixed(1) + " GB";
}

function formatBackupBadge(b: UsbBackupSummary) {
  const parts: string[] = [];
  if (b.hasMods) parts.push(`${b.modCount} mod${b.modCount === 1 ? "" : "s"}`);
  if (b.hasGameSettings) parts.push("Settings");
  if (b.hasSaves) parts.push("Saves");
  parts.push(fmtGb(b.totalBytes));
  return parts.join(" · ");
}

export function SyncProfileModal({
  open: isOpen,
  initialTab,
  onClose,
  nexusConfigured,
  curseforgeConfigured,
  onKeySetup: _onKeySetup,
  onOpenModSources,
  onOpenAiSettings,
  onRunSetup,
  onOpenNetwork,
  onInstallFile,
  onNotify,
  onCredentialsChanged,
}: Props) {
  const [tab, setTab] = useState<Tab>(initialTab ?? "accounts");
  const [profile, setProfile] = useState<SyncProfileSummary | null>(null);
  const [displayName, setDisplayName] = useState("");
  const [lanEnabled, setLanEnabled] = useState(false);
  const [lanPath, setLanPath] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [status, setStatus] = useState("");
  const verifiedAuthor = useVerifiedAuthor();
  const [authorConn, setAuthorConn] = useState<AuthorPublishStatus | null>(null);
  const [nexusKeyInput, setNexusKeyInput] = useState("");
  const [cfCatalogInput, setCfCatalogInput] = useState("");
  const [cfAuthorInput, setCfAuthorInput] = useState("");
  const [ghPatInput, setGhPatInput] = useState("");
  const [showSecrets, setShowSecrets] = useState<Record<string, boolean>>({});
  const [savingKeyId, setSavingKeyId] = useState<string | null>(null);
  const [testingConns, setTestingConns] = useState(false);

  // Custom / Discord / GitHub account form
  const [newProvider, setNewProvider] = useState("discord");
  const [newLabel, setNewLabel] = useState("");
  const [newUser, setNewUser] = useState("");
  const [newSecret, setNewSecret] = useState("");
  const [newUrl, setNewUrl] = useState("");

  // Export / Import
  const [passphrase, setPassphrase] = useState("");
  const [includeCreds, setIncludeCreds] = useState(true);
  const [includeManifests, setIncludeManifests] = useState(true);

  // USB Sync Key & Custom Backup Locations
  const [usbDrives, setUsbDrives] = useState<UsbDriveInfo[]>([]);
  const [backupLocations, setBackupLocations] = useState<BackupLocationInfo[]>([]);
  const [newBackupPath, setNewBackupPath] = useState("");
  const [usbLoaded, setUsbLoaded] = useState(false);
  const [usbScanning, setUsbScanning] = useState(false);
  const [loadingProfile, setLoadingProfile] = useState(false);
  const [selectedTargetKind, setSelectedTargetKind] = useState<"usb" | "folder">("usb");
  const [selectedTargetPath, setSelectedTargetPath] = useState("");
  const [usbPassphrase, setUsbPassphrase] = useState("");
  const [usbIncludeProfile, setUsbIncludeProfile] = useState(true);
  const [usbIncludeCreds, setUsbIncludeCreds] = useState(true);
  const [usbIncludeManifests, setUsbIncludeManifests] = useState(true);
  const [usbIncludeMods, setUsbIncludeMods] = useState(true);
  const [usbIncludeGameSettings, setUsbIncludeGameSettings] = useState(true);
  const [usbIncludeSaves, setUsbIncludeSaves] = useState(false);
  const [formatConfirm, setFormatConfirm] = useState(false);

  async function refreshProfile() {
    setLoadingProfile(true);
    try {
      const [data, pubStatus] = await Promise.all([
        invoke<SyncProfileSummary>("get_sync_profile"),
        api.authorPublishStatus().catch(() => null),
      ]);
      setProfile(data);
      setAuthorConn(pubStatus);
      setDisplayName(data.displayName);
      setLanEnabled(data.lanShareEnabled);
      setLanPath(data.lanSharePath);
    } catch (e) {
      setError(String(e));
    } finally {
      setLoadingProfile(false);
    }
  }

  async function handleTestAllConnections() {
    setTestingConns(true);
    setError("");
    setStatus("");
    try {
      const [pubStatus] = await Promise.all([
        api.authorPublishStatus().catch(() => null),
        nexusConfigured ? fetchVerifiedAuthorIdentity(true).catch(() => null) : Promise.resolve(null),
      ]);
      setAuthorConn(pubStatus);
      await onCredentialsChanged();
      const connected: string[] = [];
      if (pubStatus?.nexusConfigured || nexusConfigured) connected.push("Nexus");
      if (pubStatus?.curseforgeCoreConfigured || curseforgeConfigured) connected.push("CF Catalog");
      if (pubStatus?.curseforgeAuthorConfigured) connected.push("CF Author");
      if (pubStatus?.githubConfigured) connected.push("GitHub");
      setStatus(
        connected.length > 0
          ? `Connections verified: ${connected.join(" · ")}.`
          : "No mod or author API keys connected yet."
      );
    } catch (e) {
      setError(String(e));
    } finally {
      setTestingConns(false);
    }
  }

  async function handleSaveDirectApiKey(
    which: "nexus" | "curseforge_catalog" | "curseforge_author" | "github",
    rawValue: string
  ) {
    const val = rawValue.trim();
    setSavingKeyId(which);
    setError("");
    setStatus("");
    try {
      if (which === "nexus") {
        await api.saveNexusApiKey(val);
        notifyAuthorIdentityChanged();
        if (val) await fetchVerifiedAuthorIdentity(true).catch(() => null);
        setNexusKeyInput("");
      } else if (which === "curseforge_catalog") {
        await api.saveCurseforgeApiKey(val);
        setCfCatalogInput("");
      } else if (which === "curseforge_author") {
        const updated = await api.authorSavePublishToken("curseforge_author", val);
        setAuthorConn(updated);
        setCfAuthorInput("");
      } else {
        const updated = await api.authorSavePublishToken("github", val);
        setAuthorConn(updated);
        setGhPatInput("");
      }
      const pubStatus = await api.authorPublishStatus().catch(() => null);
      if (pubStatus) setAuthorConn(pubStatus);
      await onCredentialsChanged();
      const labels: Record<typeof which, string> = {
        nexus: "Nexus Mods API Key",
        curseforge_catalog: "CurseForge Catalog API Key",
        curseforge_author: "CurseForge Author Token",
        github: "GitHub Releases PAT",
      };
      setStatus(val ? `${labels[which]} verified and saved.` : `${labels[which]} removed.`);
    } catch (e) {
      setError(String(e));
    } finally {
      setSavingKeyId(null);
    }
  }

  async function refreshUsb() {
    setUsbScanning(true);
    try {
      const [list, folders] = await Promise.all([
        invoke<UsbDriveInfo[]>("list_removable_usb_drives"),
        invoke<BackupLocationInfo[]>("list_backup_locations").catch(() => [] as BackupLocationInfo[]),
      ]);
      setUsbDrives(list);
      setBackupLocations(folders);
      setUsbLoaded(true);
      const stillValidUsb = selectedTargetKind === "usb" && list.some((d) => d.rootPath === selectedTargetPath);
      const stillValidFolder =
        selectedTargetKind === "folder" && folders.some((f) => f.path === selectedTargetPath);
      if (!stillValidUsb && !stillValidFolder) {
        if (list.length > 0) {
          setSelectedTargetKind("usb");
          setSelectedTargetPath(list[0].rootPath);
        } else if (folders.length > 0) {
          setSelectedTargetKind("folder");
          setSelectedTargetPath(folders[0].path);
        } else {
          setSelectedTargetPath("");
        }
      }
    } catch (e) {
      setError(String(e));
    } finally {
      setUsbScanning(false);
    }
  }

  async function handleBrowseBackupFolder() {
    try {
      const picked = await open({
        directory: true,
        multiple: false,
        title: "Choose a Backup Folder Location",
      });
      if (typeof picked === "string" && picked.trim()) {
        await handleAddBackupLocation(picked.trim());
      }
    } catch (e) {
      setError(String(e));
    }
  }

  async function handleAddBackupLocation(rawPath?: string) {
    const candidate = (rawPath ?? newBackupPath).trim();
    if (!candidate) {
      setError("Enter or browse for a backup folder path first.");
      return;
    }
    setBusy(true);
    setError("");
    setStatus("");
    try {
      const updated = await invoke<BackupLocationInfo[]>("add_backup_location", {
        path: candidate,
      });
      setBackupLocations(updated);
      setNewBackupPath("");
      setSelectedTargetKind("folder");
      setSelectedTargetPath(candidate);
      setFormatConfirm(false);
      setStatus(`Added backup location: ${candidate}`);
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }

  async function handleRemoveBackupLocation(pathToRemove: string) {
    setBusy(true);
    setError("");
    setStatus("");
    try {
      const updated = await invoke<BackupLocationInfo[]>("remove_backup_location", {
        path: pathToRemove,
      });
      setBackupLocations(updated);
      if (selectedTargetKind === "folder" && selectedTargetPath === pathToRemove) {
        if (updated.length > 0) {
          setSelectedTargetPath(updated[0].path);
        } else if (usbDrives.length > 0) {
          setSelectedTargetKind("usb");
          setSelectedTargetPath(usbDrives[0].rootPath);
        } else {
          setSelectedTargetPath("");
        }
      }
      setStatus("Removed backup location from list (files on disk were left untouched).");
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }

  useEffect(() => {
    if (!isOpen) return;
    if (initialTab) setTab(initialTab);
    setError("");
    setStatus("");
    setUsbLoaded(false);
    void refreshProfile();
  }, [isOpen, initialTab]);

  useEffect(() => {
    if (!isOpen || tab !== "usb" || usbLoaded || usbScanning) return;
    void refreshUsb();
  }, [isOpen, tab, usbLoaded, usbScanning]);

  useEffect(() => {
    if (!isOpen) return;
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape" && !busy) {
        e.preventDefault();
        onClose();
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [isOpen, busy, onClose]);

  if (!isOpen) return null;

  async function saveProfileMeta() {
    setBusy(true);
    setError("");
    setStatus("");
    try {
      const saved = await invoke<SyncProfileSummary>("save_sync_profile_meta", {
        displayName,
        lanShareEnabled: lanEnabled,
        lanSharePath: lanPath,
      });
      setProfile(saved);
      setStatus("Encrypted Sync profile saved.");
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }

  async function addLinkedAccount() {
    setBusy(true);
    setError("");
    setStatus("");
    try {
      const prov = newProvider.trim().toLowerCase();
      const label =
        newLabel.trim() ||
        (prov === "discord"
          ? "Discord"
          : prov === "github"
          ? "GitHub"
          : prov === "nexus"
          ? "Nexus Mods"
          : prov === "curseforge"
          ? "CurseForge"
          : newProvider);
      const saved = await invoke<SyncProfileSummary>("upsert_sync_profile_account", {
        provider: prov,
        label,
        username: newUser,
        apiKeyOrToken: newSecret,
        websiteUrl: newUrl,
        notes: "",
      });
      setProfile(saved);
      setNewUser("");
      setNewSecret("");
      setNewUrl("");
      setNewLabel("");
      setStatus(`${label} saved to encrypted profile vault.`);
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }

  async function removeAccount(provider: string) {
    setBusy(true);
    setError("");
    try {
      const saved = await invoke<SyncProfileSummary>("remove_sync_profile_account", { provider });
      setProfile(saved);
      setStatus(`Removed ${provider} from profile.`);
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }

  async function handleExport() {
    if (passphrase.trim().length < 4) {
      setError("Enter a profile key of at least 4 characters before exporting.");
      return;
    }
    const dest = await save({
      title: "Export encrypted Sync profile",
      defaultPath: `${(displayName || "SyncProfile").replace(/[^a-z0-9_-]/gi, "_")}.rsdwprofile`,
      filters: [{ name: "RSDW Encrypted Profile", extensions: ["rsdwprofile"] }],
    });
    if (!dest) return;
    setBusy(true);
    setError("");
    setStatus("");
    try {
      const written = await invoke<string>("export_sync_profile", {
        destinationPath: dest,
        passphrase,
        includeCredentials: includeCreds,
        includeManifests,
        aiPreferences: includeManifests ? readLocalAiPreferences() : null,
      });
      setStatus(`Encrypted profile exported to ${written}`);
      onNotify("Encrypted Sync profile exported.");
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }

  async function handleImport() {
    if (passphrase.trim().length < 4) {
      setError("Enter the profile key used when this file was exported.");
      return;
    }
    const src = await open({
      title: "Import encrypted Sync profile",
      filters: [{ name: "RSDW Encrypted Profile", extensions: ["rsdwprofile", "rsdwkey"] }],
    });
    if (typeof src !== "string") return;
    setBusy(true);
    setError("");
    setStatus("");
    try {
      const loaded = await invoke<SyncProfileSummary>("import_sync_profile", {
        sourcePath: src,
        passphrase,
      });
      applyImportedAiPreferences(loaded.importedAiPreferences);
      setProfile(loaded);
      await hydrateCrossStoreLinksFromAppData();
      await onCredentialsChanged();
      setStatus(`Unlocked and imported profile "${loaded.displayName}" (API keys, mod links, settings & AI chats migrated).`);
      onNotify(`Imported Sync profile "${loaded.displayName}".`);
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }

  async function handleWriteUsb(formatDrive: boolean) {
    if (!selectedTargetPath) {
      setError("Select a removable USB drive or a saved backup folder first.");
      return;
    }
    if (formatDrive && selectedTargetKind !== "usb") {
      setError("Formatting is only available for removable USB drives.");
      return;
    }
    if (usbPassphrase.trim().length < 4) {
      setError("Enter a Sync Key passphrase (at least 4 characters).");
      return;
    }
    if (formatDrive && !formatConfirm) {
      setError("Confirm the USB format checkbox first.");
      return;
    }
    setBusy(true);
    setError("");
    setStatus("");
    try {
      const backupOptions = {
        includeMods: usbIncludeMods,
        includeGameSettings: usbIncludeGameSettings,
        includeSaves: usbIncludeSaves,
      };
      const result =
        selectedTargetKind === "usb"
          ? await invoke<UsbWriteResult>("write_usb_profile_key", {
              driveRoot: selectedTargetPath,
              passphrase: usbPassphrase,
              includeCredentials: usbIncludeCreds,
              includeManifests: usbIncludeManifests,
              formatDrive,
              aiPreferences: usbIncludeManifests ? readLocalAiPreferences() : null,
              backupOptions,
            })
          : await invoke<UsbWriteResult>("write_backup_to_path", {
              targetPath: selectedTargetPath,
              passphrase: usbPassphrase,
              includeCredentials: usbIncludeCreds,
              includeManifests: usbIncludeManifests,
              aiPreferences: usbIncludeManifests ? readLocalAiPreferences() : null,
              backupOptions,
            });
      setFormatConfirm(false);
      await refreshUsb();
      const backupNote = result.backupSummary
        ? ` + Backup (${formatBackupBadge(result.backupSummary)})`
        : "";
      setStatus(
        formatDrive
          ? `USB stick formatted as RSDW_KEY and Sync Key${backupNote} written to ${result.keyPath}`
          : `Sync Key${backupNote} saved to ${result.keyPath}`
      );
      onNotify(result.backupSummary ? "Sync Key & Backup saved." : "Sync Key saved.");
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }

  async function handleReadUsb() {
    if (!selectedTargetPath) {
      setError("Select a removable USB drive or a saved backup folder first.");
      return;
    }
    if (!usbIncludeProfile && !usbIncludeMods && !usbIncludeGameSettings && !usbIncludeSaves) {
      setError("Select at least one item to restore (Profile, Mods, Game Settings, or Saves).");
      return;
    }
    if (usbIncludeProfile && usbPassphrase.trim().length < 4) {
      setError("Enter the passphrase to unlock the encrypted Sync Profile.");
      return;
    }
    setBusy(true);
    setError("");
    setStatus("");
    try {
      const restored = await invoke<UsbRestoreResult>("restore_sync_key_backup", {
        targetPath: selectedTargetPath,
        passphrase: usbPassphrase,
        restoreProfile: usbIncludeProfile,
        restoreMods: usbIncludeMods,
        restoreGameSettings: usbIncludeGameSettings,
        restoreSaves: usbIncludeSaves,
      });
      if (restored.profile) {
        applyImportedAiPreferences(restored.profile.importedAiPreferences);
        setProfile(restored.profile);
        await hydrateCrossStoreLinksFromAppData();
        await onCredentialsChanged();
      }
      const parts: string[] = [];
      if (restored.profile) parts.push(`Profile "${restored.profile.displayName}"`);
      if (restored.restoredMods > 0 || restored.restoredModFiles > 0) {
        parts.push(`${restored.restoredMods} mods (${restored.restoredModFiles} files)`);
      }
      if (restored.restoredSettingsFiles > 0) {
        parts.push(`${restored.restoredSettingsFiles} game setting files`);
      }
      if (restored.restoredSaveFiles > 0) {
        parts.push(`${restored.restoredSaveFiles} save files`);
      }
      const warnSuffix =
        restored.warnings.length > 0 ? ` · Note: ${restored.warnings.join(" ")}` : "";
      setStatus(
        `Restored ${parts.length > 0 ? parts.join(", ") : "Sync Key backup"} (${fmtGb(restored.totalBytes)}).${warnSuffix}`
      );
      onNotify("Restored from Sync Key backup.");
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <TopModalDialog
      ariaLabel="Sync Profile & Vault"
      onClose={onClose}
      busy={busy}
      widthClass="w-[min(42rem,94vw)]"
    >
      <div className="w-full max-h-[88vh] flex flex-col rounded-2xl border border-white/10 bg-[#0d1017] text-zinc-100 shadow-2xl overflow-hidden">
        {/* Header */}
        <div className="flex items-center justify-between px-5 py-3.5 border-b border-white/[0.07] bg-white/[0.02]">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-xl bg-amber-400/15 border border-amber-400/30 flex items-center justify-center text-amber-300">
              <User size={16} />
            </div>
            <div>
              <h2 className="text-sm font-semibold text-zinc-100">Sync Profile &amp; Encrypted Vault</h2>
              <p className="text-[11px] text-zinc-400">
                Encrypted locally (XChaCha20-Poly1305) · Sync-only access across LAN &amp; USB keys
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close Profile"
            className="p-1.5 rounded-lg text-zinc-400 hover:text-zinc-100 hover:bg-white/[0.08]"
          >
            <X size={16} />
          </button>
        </div>

        {/* Tabs */}
        <div className="flex gap-1 px-5 pt-3 border-b border-white/[0.07]">
          {[
            { id: "accounts" as Tab, label: "Accounts & API Keys", icon: KeyRound },
            { id: "mobile" as Tab, label: "Android / Phone", icon: Smartphone },
            { id: "sync" as Tab, label: "LAN Sync & Export", icon: Network },
            { id: "usb" as Tab, label: "Sync Key & Backup", icon: Usb },
          ].map(({ id, label, icon: Icon }) => (
            <button
              key={id}
              type="button"
              onClick={() => {
                setTab(id);
                setError("");
                setStatus("");
              }}
              className={`inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium border-b-2 transition-colors ${
                tab === id
                  ? "border-amber-400 text-amber-300"
                  : "border-transparent text-zinc-400 hover:text-zinc-200"
              }`}
            >
              <Icon size={13} />
              {label}
            </button>
          ))}
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-5 space-y-4 text-xs">
          {error && (
            <div className="rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-rose-200">
              {error}
            </div>
          )}
          {status && (
            <div className="rounded-lg border border-emerald-500/40 bg-emerald-500/10 px-3 py-2 text-emerald-200 flex items-center gap-2">
              <Check size={14} /> {status}
            </div>
          )}

          {tab === "accounts" && (
            <>
              {/* Profile Identity + Device Fingerprint */}
              <div className="rounded-xl border border-white/[0.08] bg-white/[0.02] p-3.5 space-y-3">
                <div className="flex items-end gap-2">
                  <label className="flex-1">
                    <span className="text-[11px] text-zinc-400">Profile name</span>
                    <input
                      className={inputCls + " mt-1"}
                      value={displayName}
                      onChange={(e) => setDisplayName(e.target.value)}
                      placeholder="Your Sync Profile Name"
                    />
                  </label>
                  <button type="button" disabled={busy} onClick={saveProfileMeta} className={btnCls + " h-[34px]"}>
                    <Lock size={13} className="text-amber-300" /> Save Profile
                  </button>
                </div>
                {profile ? (
                  <div className="rounded-lg bg-black/30 border border-white/[0.06] p-2.5 flex flex-wrap gap-x-4 gap-y-1 text-[11px] text-zinc-400">
                    <span className="inline-flex items-center gap-1 text-zinc-300">
                      <Fingerprint size={12} className="text-amber-300" /> ID: <code className="text-zinc-200">{profile.fingerprint.fingerprintHash.slice(0, 12)}</code>
                    </span>
                    <span>PC: <strong className="text-zinc-200">{profile.fingerprint.computerName}</strong></span>
                    <span>Region: <strong className="text-zinc-200">{profile.fingerprint.region}</strong></span>
                    <span>LAN IP: <strong className="text-zinc-200">{profile.fingerprint.localIp}</strong></span>
                    <span>MAC Hash: <code className="text-zinc-300">{profile.fingerprint.macHash.slice(0, 10)}</code></span>
                  </div>
                ) : loadingProfile ? (
                  <div className="rounded-lg bg-black/30 border border-white/[0.06] p-2.5 flex items-center gap-2 text-[11px] text-zinc-400">
                    <Loader2 size={12} className="animate-spin text-amber-300" /> Loading encrypted profile…
                  </div>
                ) : null}
              </div>

              {/* Unified Connections Hub (Nexus + CurseForge Catalog + CurseForge Author + GitHub Releases) */}
              <div className="rounded-xl border border-white/[0.08] bg-white/[0.02] p-3.5 space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <span className="font-semibold text-zinc-100">Mod &amp; Author Connections</span>
                    <p className="text-[11px] text-zinc-400">
                      All mod catalog, gallery pull, page editing, and publishing credentials in one place.
                    </p>
                  </div>
                  <button
                    type="button"
                    disabled={testingConns || busy}
                    onClick={() => void handleTestAllConnections()}
                    className={btnCls}
                  >
                    <RefreshCw size={12} className={testingConns ? "animate-spin text-amber-300" : ""} />
                    {testingConns ? "Testing…" : "Test Connections"}
                  </button>
                </div>

                <div className="divide-y divide-white/[.07] rounded-xl border border-white/[.08] bg-black/30 px-3.5">
                  {(
                    [
                      {
                        id: "nexus" as const,
                        label: "Nexus Mods",
                        icon: <img src="/helpy/icons/nexus.png" width="18" height="18" alt="" className="shrink-0" />,
                        connected: nexusConfigured,
                        badge:
                          verifiedAuthor.verified && verifiedAuthor.username
                            ? verifiedAuthor.username
                            : nexusConfigured
                              ? "Connected"
                              : "Not connected",
                        placeholder: nexusConfigured
                          ? "API key saved — paste new key to replace…"
                          : "Paste Nexus Personal API Key…",
                        value: nexusKeyInput,
                        setValue: setNexusKeyInput,
                        portalLabel: "Get API Key",
                        portalUrl: NEXUS_API_KEYS_URL,
                      },
                      {
                        id: "curseforge_catalog" as const,
                        label: "CurseForge Catalog",
                        icon: <img src="/helpy/icons/curseforge.png" width="18" height="18" alt="" className="shrink-0" />,
                        connected: curseforgeConfigured,
                        badge: curseforgeConfigured ? "Connected" : "Not connected",
                        placeholder: curseforgeConfigured
                          ? "API key saved — paste new key to replace…"
                          : "Paste CurseForge Core API Key…",
                        value: cfCatalogInput,
                        setValue: setCfCatalogInput,
                        portalLabel: "Get API Key",
                        portalUrl: CURSEFORGE_API_KEYS_URL,
                      },
                      {
                        id: "curseforge_author" as const,
                        label: "CurseForge Author",
                        icon: (
                          <div className="w-[18px] h-[18px] rounded bg-orange-500/15 border border-orange-400/35 flex items-center justify-center text-orange-300 shrink-0">
                            <UploadCloud size={11} />
                          </div>
                        ),
                        connected: Boolean(authorConn?.curseforgeAuthorConfigured),
                        badge: authorConn?.curseforgeAuthorConfigured ? "Upload Ready" : "Optional",
                        placeholder: authorConn?.curseforgeAuthorConfigured
                          ? "Upload token saved — paste to replace…"
                          : "Paste CurseForge Author Upload Token…",
                        value: cfAuthorInput,
                        setValue: setCfAuthorInput,
                        portalLabel: "Get Token",
                        portalUrl: CURSEFORGE_AUTHOR_TOKENS_URL,
                      },
                      {
                        id: "github" as const,
                        label: "GitHub Releases",
                        icon: (
                          <div className="w-[18px] h-[18px] rounded bg-sky-500/15 border border-sky-400/35 flex items-center justify-center text-sky-300 shrink-0">
                            <KeyRound size={11} />
                          </div>
                        ),
                        connected: Boolean(authorConn?.githubConfigured),
                        badge: authorConn?.githubUsername
                          ? `@${authorConn.githubUsername}`
                          : authorConn?.githubConfigured
                            ? "Connected"
                            : "Optional",
                        placeholder: authorConn?.githubConfigured
                          ? "PAT saved — paste to replace…"
                          : "Paste GitHub Personal Access Token (repo)…",
                        value: ghPatInput,
                        setValue: setGhPatInput,
                        portalLabel: "Create PAT",
                        portalUrl: GITHUB_PAT_URL,
                      },
                    ]
                  ).map((row) => {
                    const isRowSaving = savingKeyId === row.id;
                    const visible = Boolean(showSecrets[row.id]);
                    return (
                      <div key={row.id} className="py-3 space-y-2">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex items-center gap-2 min-w-0">
                            {row.icon}
                            <span className="font-semibold text-zinc-100 text-xs">{row.label}</span>
                            <span
                              className={`px-1.5 py-0.2 rounded-full text-[10px] font-semibold ${
                                row.connected
                                  ? "bg-emerald-500/15 text-emerald-300 border border-emerald-400/30"
                                  : "bg-zinc-500/20 text-zinc-400"
                              }`}
                            >
                              {row.badge}
                            </span>
                          </div>
                          <button
                            type="button"
                            onClick={() =>
                              void openUrl(row.portalUrl).catch((e) => setError(String(e)))
                            }
                            className="inline-flex items-center gap-1 text-[11px] font-medium text-amber-300 hover:text-amber-200 hover:underline shrink-0"
                            title={`Open ${row.label} API key page in your default browser`}
                          >
                            {row.portalLabel} <ExternalLink size={11} />
                          </button>
                        </div>

                        <div className="flex items-center gap-1.5">
                          <div className="relative flex-1 min-w-0">
                            <input
                              type={visible ? "text" : "password"}
                              autoComplete="off"
                              spellCheck={false}
                              disabled={busy || isRowSaving}
                              className="w-full h-8 rounded-lg bg-zinc-950/90 border border-white/10 pl-3 pr-8 text-xs text-zinc-100 placeholder:text-zinc-500 focus:outline-none focus:border-amber-400/60"
                              placeholder={row.placeholder}
                              value={row.value}
                              onChange={(e) => row.setValue(e.target.value)}
                              onKeyDown={(e) => {
                                if (e.key === "Enter" && row.value.trim()) {
                                  e.preventDefault();
                                  void handleSaveDirectApiKey(row.id, row.value);
                                }
                              }}
                            />
                            <button
                              type="button"
                              aria-label={visible ? "Hide key" : "Show key"}
                              onClick={() =>
                                setShowSecrets((prev) => ({ ...prev, [row.id]: !prev[row.id] }))
                              }
                              className="absolute right-2 top-1/2 -translate-y-1/2 text-zinc-500 hover:text-zinc-200"
                            >
                              {visible ? <EyeOff size={13} /> : <Eye size={13} />}
                            </button>
                          </div>

                          <button
                            type="button"
                            disabled={busy || isRowSaving || !row.value.trim()}
                            onClick={() => void handleSaveDirectApiKey(row.id, row.value)}
                            className="inline-flex h-8 items-center gap-1 rounded-lg bg-amber-400 hover:bg-amber-300 text-zinc-950 font-semibold px-3 text-xs disabled:opacity-40 shrink-0"
                          >
                            {isRowSaving && <Loader2 size={12} className="animate-spin" />}
                            {isRowSaving ? "Saving…" : "Save"}
                          </button>

                          {row.connected && (
                            <button
                              type="button"
                              disabled={busy || isRowSaving}
                              onClick={() => void handleSaveDirectApiKey(row.id, "")}
                              title={`Remove ${row.label} key`}
                              className="inline-flex h-8 items-center justify-center rounded-lg border border-rose-400/25 bg-rose-500/10 hover:bg-rose-500/20 px-2 text-rose-200 disabled:opacity-40 shrink-0"
                            >
                              <Trash2 size={12.5} />
                            </button>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>

              {/* AI Providers, Nicknamed Chats & Shared Context Rollup */}
              <button
                type="button"
                onClick={() => {
                  onClose();
                  onOpenAiSettings();
                }}
                className="w-full flex items-center justify-between gap-3 rounded-xl border border-white/[0.08] bg-white/[0.03] hover:bg-white/[0.07] p-3 text-left transition-colors"
              >
                <div className="flex items-center gap-3 min-w-0">
                  <div className="w-8 h-8 rounded-lg bg-amber-400/15 border border-amber-400/25 flex items-center justify-center text-amber-300 shrink-0">
                    <Sparkles size={15} />
                  </div>
                  <div className="min-w-0">
                    <div className="font-semibold text-zinc-100">AI Chat Keys, Settings &amp; Shared Folder</div>
                    <div className="text-[11px] text-zinc-400 truncate">
                      {profile?.configuredAiProviders?.length
                        ? `Connected: ${profile.configuredAiProviders.map((p) => AI_PROVIDER_LABELS[p] ?? p).join(", ")}`
                        : "Connect Gemini/Antigravity, Claude, OpenAI, Grok, DeepSeek or OpenRouter"}
                      {profile
                        ? ` · ${profile.aiChatCount ?? 0} saved chats · ${profile.aiSharedFileCount ?? 0} shared docs`
                        : ""}
                    </div>
                  </div>
                </div>
                <span className="text-[11px] text-amber-300 shrink-0 font-medium">Configure →</span>
              </button>

              {/* Linked Accounts & API Keys Vault (Discord, GitHub, Custom) */}
              <div className="rounded-xl border border-white/[0.08] bg-white/[0.02] p-3.5 space-y-3">
                <div className="flex items-center justify-between">
                  <span className="font-semibold text-zinc-200">Linked Accounts &amp; API Credentials</span>
                  <span className="text-[11px] text-zinc-500">Discord, GitHub, custom APIs</span>
                </div>
                {profile && profile.accounts.length > 0 && (
                  <div className="space-y-1.5">
                    {profile.accounts.map((acc) => (
                      <div
                        key={acc.provider}
                        className="flex items-center justify-between rounded-lg bg-black/30 border border-white/[0.06] px-3 py-2"
                      >
                        <div className="min-w-0">
                          <div className="font-medium text-zinc-100">
                            {acc.label}{" "}
                            {acc.username && <span className="text-zinc-400 font-normal">· {acc.username}</span>}
                          </div>
                          <div className="text-[11px] text-zinc-500 truncate">
                            {acc.hasSecret ? `Key/Token: ${acc.secretPreview}` : "No token saved"}
                            {acc.websiteUrl ? ` · ${acc.websiteUrl}` : ""}
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={() => removeAccount(acc.provider)}
                          className="p-1.5 rounded-md text-zinc-500 hover:text-rose-300 hover:bg-rose-500/10"
                          title="Remove linked account"
                        >
                          <Trash2 size={13} />
                        </button>
                      </div>
                    ))}
                  </div>
                )}

                <div className="grid grid-cols-2 gap-2 pt-1">
                  <select
                    className={inputCls}
                    value={newProvider}
                    onChange={(e) => setNewProvider(e.target.value)}
                  >
                    <option value="discord">Discord</option>
                    <option value="github">GitHub</option>
                    <option value="thunderstore">Thunderstore</option>
                    <option value="custom">Custom Website / API</option>
                  </select>
                  <input
                    className={inputCls}
                    value={newUser}
                    onChange={(e) => setNewUser(e.target.value)}
                    placeholder="Username / Handle"
                  />
                  {newProvider === "custom" && (
                    <input
                      className={inputCls}
                      value={newLabel}
                      onChange={(e) => setNewLabel(e.target.value)}
                      placeholder="Site / Service Label"
                    />
                  )}
                  <input
                    className={inputCls}
                    type="password"
                    value={newSecret}
                    onChange={(e) => setNewSecret(e.target.value)}
                    placeholder="API Key / Personal Access Token"
                  />
                  <input
                    className={inputCls}
                    value={newUrl}
                    onChange={(e) => setNewUrl(e.target.value)}
                    placeholder="Website URL (optional)"
                  />
                </div>
                <button type="button" disabled={busy} onClick={addLinkedAccount} className={btnCls}>
                  <Plus size={13} className="text-emerald-400" /> Save Account / API Key
                </button>
              </div>

              {/* Remembered Cross-Store Mod Links (Saved in AppData & Sync Profile) */}
              <RememberedCrossStoreLinksCard />

              {/* Quick Actions moved cleanly from Storefront */}
              <div className="flex flex-wrap gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => {
                    onClose();
                    onOpenModSources();
                  }}
                  className={btnCls}
                >
                  <Link2 size={13} className="text-amber-300" /> Download handlers (nxm:// &amp; curseforge://)
                </button>
                <button
                  type="button"
                  onClick={() => {
                    onClose();
                    onRunSetup();
                  }}
                  className={btnCls}
                >
                  <Compass size={13} className="text-sky-300" /> Guided setup
                </button>
              </div>
            </>
          )}

          {tab === "sync" && (
            <>
              <div className="rounded-xl border border-white/[0.08] bg-white/[0.02] p-3.5 space-y-3">
                <div className="flex items-center justify-between">
                  <div>
                    <div className="font-semibold text-zinc-100">Share Profile Across Local Network (LAN Sync)</div>
                    <p className="text-[11px] text-zinc-400 mt-0.5">
                      Encrypted profiles can be shared with other PCs on your network via Sync. Files stay encrypted and unreadable outside Sync.
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      onClose();
                      onOpenNetwork();
                    }}
                    className={btnCls}
                  >
                    <Network size={13} className="text-emerald-400" /> Open LAN Share
                  </button>
                </div>
                <label className="flex items-center gap-2 text-zinc-300">
                  <input
                    type="checkbox"
                    className="accent-amber-400"
                    checked={lanEnabled}
                    onChange={(e) => setLanEnabled(e.target.checked)}
                  />
                  Allow sharing this encrypted profile with paired LAN Sync devices
                </label>
                <div className="flex gap-2">
                  <input
                    className={inputCls}
                    value={lanPath}
                    onChange={(e) => setLanPath(e.target.value)}
                    placeholder="Optional LAN share path (e.g. \\192.168.1.20\Games\Profile.rsdwprofile)"
                  />
                  <button type="button" disabled={busy} onClick={saveProfileMeta} className={btnCls + " shrink-0"}>
                    Save
                  </button>
                </div>
              </div>

              <div className="rounded-xl border border-white/[0.08] bg-white/[0.02] p-3.5 space-y-3">
                <div className="font-semibold text-zinc-100 flex items-center gap-1.5">
                  <Shield size={14} className="text-amber-300" /> Key-Protected Export &amp; Import (.rsdwprofile)
                </div>
                <p className="text-[11px] text-zinc-400">
                  Export your encrypted profile with a key you choose. Nexus, CurseForge &amp; AI provider keys, Sync settings, nicknamed chats, shared AI notes, and mod manifests roll up for one-step migration.
                </p>
                <input
                  className={inputCls}
                  type="password"
                  value={passphrase}
                  onChange={(e) => setPassphrase(e.target.value)}
                  placeholder="Profile encryption key / passphrase (min 4 chars)"
                />
                <div className="flex flex-wrap gap-4 text-zinc-300">
                  <label className="inline-flex items-center gap-2">
                    <input
                      type="checkbox"
                      className="accent-amber-400"
                      checked={includeCreds}
                      onChange={(e) => setIncludeCreds(e.target.checked)}
                    />
                    Include Nexus, CurseForge, AI provider keys &amp; credentials
                  </label>
                  <label className="inline-flex items-center gap-2">
                    <input
                      type="checkbox"
                      className="accent-amber-400"
                      checked={includeManifests}
                      onChange={(e) => setIncludeManifests(e.target.checked)}
                    />
                    Include settings, AI chats, shared folder &amp; mod manifests
                  </label>
                </div>
                <div className="flex gap-2">
                  <button type="button" disabled={busy} onClick={handleExport} className={btnCls}>
                    <Upload size={13} className="text-amber-300" /> Export Encrypted Profile
                  </button>
                  <button type="button" disabled={busy} onClick={handleImport} className={btnCls}>
                    <Download size={13} className="text-emerald-400" /> Import with Key
                  </button>
                </div>
              </div>
            </>
          )}

          {tab === "mobile" && (
            <MobileCompanionPanel
              onInstallFile={(path) => {
                onClose();
                onInstallFile?.(path);
              }}
              onNotify={onNotify}
            />
          )}

          {tab === "usb" && (
            <div className="space-y-3">
              {/* Destination Picker: Removable USB Drives + Custom Backup Folders */}
              <div className="rounded-xl border border-white/[0.08] bg-white/[0.02] p-3.5 space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <div className="font-semibold text-zinc-100 flex items-center gap-1.5">
                      <Usb size={14} className="text-amber-300" /> Sync Key &amp; Full Backup Destinations
                    </div>
                    <p className="text-[11px] text-zinc-400 mt-0.5">
                      Turn a removable USB stick or any saved backup folder into a portable Sync Key with your encrypted profile, installed mods, game settings, keybinds, and optional saves.
                    </p>
                  </div>
                  <button type="button" disabled={busy || usbScanning} onClick={refreshUsb} className={btnCls + " shrink-0"}>
                    <RefreshCw size={12} className={usbScanning ? "animate-spin" : ""} /> {usbScanning ? "Scanning…" : "Rescan"}
                  </button>
                </div>

                {/* Removable USB Drives */}
                <div className="space-y-1.5">
                  <div className="text-[10px] font-semibold uppercase tracking-wider text-zinc-500">
                    Removable USB Drives
                  </div>
                  {usbScanning && !usbLoaded ? (
                    <div className="rounded-lg border border-white/[0.06] bg-black/30 p-3 text-zinc-400 flex items-center gap-2">
                      <Loader2 size={13} className="animate-spin text-amber-300" /> Scanning removable USB drives…
                    </div>
                  ) : usbDrives.length === 0 ? (
                    <div className="rounded-lg border border-white/[0.06] bg-black/30 px-3 py-2.5 text-zinc-400">
                      No removable USB sticks detected. Plug in a USB drive and click <strong>Rescan</strong>, or pick a custom folder location below.
                    </div>
                  ) : (
                    usbDrives.map((d) => {
                      const active = selectedTargetKind === "usb" && selectedTargetPath === d.rootPath;
                      return (
                        <label
                          key={d.rootPath}
                          className={`flex items-center justify-between gap-2 rounded-lg border px-3 py-2 cursor-pointer transition-colors ${
                            active
                              ? "border-amber-400/50 bg-amber-400/10"
                              : "border-white/[0.07] bg-black/30 hover:border-white/15"
                          }`}
                        >
                          <span className="flex items-center gap-2.5 min-w-0">
                            <input
                              type="radio"
                              name="syncKeyDestination"
                              checked={active}
                              onChange={() => {
                                setSelectedTargetKind("usb");
                                setSelectedTargetPath(d.rootPath);
                                setFormatConfirm(false);
                              }}
                              className="accent-amber-400 shrink-0"
                            />
                            <HardDrive size={14} className="text-amber-300 shrink-0" />
                            <span className="min-w-0">
                              <span className="block truncate">
                                <strong className="text-zinc-100">{d.rootPath}</strong> {d.label}{" "}
                                <span className="text-zinc-500">
                                  ({d.fileSystem || "RAW"} · {fmtGb(d.freeBytes)} free / {fmtGb(d.totalBytes)})
                                </span>
                              </span>
                              {d.backupSummary && (
                                <span className="block text-[10px] text-zinc-400 truncate mt-0.5">
                                  Last backup: {new Date(d.backupSummary.createdAt).toLocaleString()} · {d.backupSummary.sourcePc} ({d.backupSummary.platform})
                                </span>
                              )}
                            </span>
                          </span>
                          <span className="flex flex-wrap items-center justify-end gap-1 shrink-0">
                            {d.hasProfileKey && (
                              <span className="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-emerald-500/20 text-emerald-300">
                                Sync Key
                              </span>
                            )}
                            {d.backupSummary && (
                              <span className="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-sky-500/15 text-sky-200 border border-sky-400/25">
                                {formatBackupBadge(d.backupSummary)}
                              </span>
                            )}
                          </span>
                        </label>
                      );
                    })
                  )}
                </div>

                {/* Custom Backup Folder Locations */}
                <div className="space-y-2 pt-1 border-t border-white/[0.06]">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[10px] font-semibold uppercase tracking-wider text-zinc-500">
                      Saved Backup Folders ({backupLocations.length})
                    </span>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void handleBrowseBackupFolder()}
                      className="inline-flex items-center gap-1 rounded-md border border-amber-400/30 bg-amber-400/10 hover:bg-amber-400/20 px-2.5 py-1 text-[11px] font-medium text-amber-200 disabled:opacity-40"
                    >
                      <FolderPlus size={12} /> Browse Folder…
                    </button>
                  </div>

                  <div className="flex gap-1.5">
                    <input
                      className={inputCls}
                      value={newBackupPath}
                      onChange={(e) => setNewBackupPath(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" && newBackupPath.trim()) {
                          e.preventDefault();
                          void handleAddBackupLocation();
                        }
                      }}
                      placeholder="Add a custom backup folder path (e.g. D:\Backups\Dragonwilds or \\NAS\SyncBackup)"
                    />
                    <button
                      type="button"
                      disabled={busy || !newBackupPath.trim()}
                      onClick={() => void handleAddBackupLocation()}
                      className={btnCls + " shrink-0"}
                    >
                      <Plus size={12} className="text-emerald-400" /> Add Path
                    </button>
                  </div>

                  {backupLocations.length > 0 && (
                    <div className="space-y-1.5">
                      {backupLocations.map((loc) => {
                        const active = selectedTargetKind === "folder" && selectedTargetPath === loc.path;
                        return (
                          <div
                            key={loc.path}
                            onClick={() => {
                              setSelectedTargetKind("folder");
                              setSelectedTargetPath(loc.path);
                              setFormatConfirm(false);
                            }}
                            className={`flex items-center justify-between gap-2 rounded-lg border px-3 py-2 cursor-pointer transition-colors ${
                              active
                                ? "border-amber-400/50 bg-amber-400/10"
                                : "border-white/[0.07] bg-black/30 hover:border-white/15"
                            }`}
                          >
                            <div className="flex items-center gap-2.5 min-w-0">
                              <input
                                type="radio"
                                name="syncKeyDestination"
                                checked={active}
                                onChange={() => {
                                  setSelectedTargetKind("folder");
                                  setSelectedTargetPath(loc.path);
                                  setFormatConfirm(false);
                                }}
                                className="accent-amber-400 shrink-0"
                              />
                              <FolderOpen size={14} className="text-sky-300 shrink-0" />
                              <div className="min-w-0">
                                <div className="truncate text-zinc-100 font-medium">
                                  {loc.path}
                                  {loc.freeBytes > 0 && (
                                    <span className="text-zinc-500 font-normal ml-1.5">
                                      ({fmtGb(loc.freeBytes)} free)
                                    </span>
                                  )}
                                  {!loc.exists && (
                                    <span className="text-amber-300/90 font-normal ml-1.5">
                                      (will be created on save)
                                    </span>
                                  )}
                                </div>
                                {loc.backupSummary && (
                                  <div className="text-[10px] text-zinc-400 truncate mt-0.5">
                                    Last backup: {new Date(loc.backupSummary.createdAt).toLocaleString()} · {loc.backupSummary.sourcePc} ({loc.backupSummary.platform})
                                  </div>
                                )}
                              </div>
                            </div>
                            <div className="flex items-center gap-1.5 shrink-0">
                              {loc.hasProfileKey && (
                                <span className="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-emerald-500/20 text-emerald-300">
                                  Sync Key
                                </span>
                              )}
                              {loc.backupSummary && (
                                <span className="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-sky-500/15 text-sky-200 border border-sky-400/25">
                                  {formatBackupBadge(loc.backupSummary)}
                                </span>
                              )}
                              <button
                                type="button"
                                disabled={busy}
                                title="Remove location from list (does not delete files)"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  void handleRemoveBackupLocation(loc.path);
                                }}
                                className="p-1 rounded-md text-zinc-500 hover:text-rose-300 hover:bg-rose-500/10"
                              >
                                <Trash2 size={12.5} />
                              </button>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              </div>

              {/* Passphrase + What to Back Up / Restore */}
              <div className="rounded-xl border border-white/[0.08] bg-white/[0.02] p-3.5 space-y-3">
                <div className="space-y-1.5">
                  <div className="font-semibold text-zinc-100">What to Include (Backup &amp; Restore)</div>
                  <div className="grid sm:grid-cols-2 gap-2 text-zinc-200">
                    <label className="flex items-start gap-2 rounded-lg border border-white/[0.07] bg-black/25 p-2.5 cursor-pointer">
                      <input
                        type="checkbox"
                        className="accent-amber-400 mt-0.5"
                        checked={usbIncludeProfile}
                        onChange={(e) => setUsbIncludeProfile(e.target.checked)}
                      />
                      <span>
                        <strong className="block text-zinc-100">Encrypted Sync Profile</strong>
                        <span className="text-[10px] text-zinc-400">API keys, linked accounts, AI chats &amp; Sync settings</span>
                      </span>
                    </label>
                    <label className="flex items-start gap-2 rounded-lg border border-white/[0.07] bg-black/25 p-2.5 cursor-pointer">
                      <input
                        type="checkbox"
                        className="accent-amber-400 mt-0.5"
                        checked={usbIncludeMods}
                        onChange={(e) => setUsbIncludeMods(e.target.checked)}
                      />
                      <span>
                        <strong className="block text-zinc-100">Installed Mods &amp; Manifests</strong>
                        <span className="text-[10px] text-zinc-400">UE4SS, RuneSchema, PAKs, load orders &amp; install manifests</span>
                      </span>
                    </label>
                    <label className="flex items-start gap-2 rounded-lg border border-white/[0.07] bg-black/25 p-2.5 cursor-pointer">
                      <input
                        type="checkbox"
                        className="accent-amber-400 mt-0.5"
                        checked={usbIncludeGameSettings}
                        onChange={(e) => setUsbIncludeGameSettings(e.target.checked)}
                      />
                      <span>
                        <strong className="block text-zinc-100">Game Settings &amp; Keybinds</strong>
                        <span className="text-[10px] text-zinc-400">GameUserSettings, Input, Engine INIs, SettingsMenu &amp; ModMenu</span>
                      </span>
                    </label>
                    <label className="flex items-start gap-2 rounded-lg border border-white/[0.07] bg-black/25 p-2.5 cursor-pointer">
                      <input
                        type="checkbox"
                        className="accent-amber-400 mt-0.5"
                        checked={usbIncludeSaves}
                        onChange={(e) => setUsbIncludeSaves(e.target.checked)}
                      />
                      <span>
                        <strong className="block text-zinc-100">World &amp; Character Saves</strong>
                        <span className="text-[10px] text-zinc-400">Optional · auto-snapshots existing saves before restoring</span>
                      </span>
                    </label>
                  </div>
                </div>

                {usbIncludeProfile && (
                  <div className="flex flex-wrap gap-4 text-[11px] text-zinc-400">
                    <label className="inline-flex items-center gap-1.5">
                      <input
                        type="checkbox"
                        className="accent-amber-400"
                        checked={usbIncludeCreds}
                        onChange={(e) => setUsbIncludeCreds(e.target.checked)}
                      />
                      Include Nexus, CurseForge &amp; AI API keys
                    </label>
                    <label className="inline-flex items-center gap-1.5">
                      <input
                        type="checkbox"
                        className="accent-amber-400"
                        checked={usbIncludeManifests}
                        onChange={(e) => setUsbIncludeManifests(e.target.checked)}
                      />
                      Include AI chats, shared notes &amp; Sync preferences
                    </label>
                  </div>
                )}

                <input
                  className={inputCls}
                  type="password"
                  value={usbPassphrase}
                  onChange={(e) => setUsbPassphrase(e.target.value)}
                  placeholder="Sync Key encryption passphrase (min 4 chars — required for saving & profile unlock)"
                />

                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    disabled={busy || !selectedTargetPath}
                    onClick={() => handleWriteUsb(false)}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-amber-400 hover:bg-amber-300 text-zinc-950 font-semibold px-3.5 py-2 text-xs transition-colors disabled:opacity-40"
                  >
                    {busy ? <Loader2 size={13} className="animate-spin" /> : <Lock size={13} />}
                    Save Sync Key &amp; Backup
                  </button>
                  <button
                    type="button"
                    disabled={busy || !selectedTargetPath}
                    onClick={handleReadUsb}
                    className={btnCls}
                  >
                    <Download size={13} className="text-emerald-400" /> Restore Selected from Sync Key
                  </button>
                </div>

                {selectedTargetKind === "usb" && (
                  <div className="rounded-lg border border-rose-500/30 bg-rose-500/[0.06] p-3 space-y-2">
                    <label className="flex items-start gap-2 text-[11px] text-rose-200">
                      <input
                        type="checkbox"
                        className="accent-rose-400 mt-0.5"
                        checked={formatConfirm}
                        onChange={(e) => setFormatConfirm(e.target.checked)}
                      />
                      <span>
                        Format <strong>{selectedTargetPath || "selected USB"}</strong> as <code>RSDW_KEY</code> (exFAT) and initialize it as a dedicated Sync Key &amp; Backup stick. This erases all existing files on that USB drive.
                      </span>
                    </label>
                    <button
                      type="button"
                      disabled={busy || !selectedTargetPath || !formatConfirm}
                      onClick={() => handleWriteUsb(true)}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-rose-500/40 bg-rose-500/15 hover:bg-rose-500/25 px-3 py-1.5 text-xs font-medium text-rose-200 disabled:opacity-40"
                    >
                      <Usb size={13} /> Format USB &amp; Create Sync Key
                    </button>
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
      </div>
    </TopModalDialog>
  );
}

function RememberedCrossStoreLinksCard() {
  const links = useCrossStoreLinks();
  return (
    <div className="rounded-xl border border-white/[0.08] bg-white/[0.02] p-3.5 space-y-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Link2 size={13} className="text-amber-300 shrink-0" />
          <span className="font-semibold text-zinc-100">
            Remembered Mod Links ({links.length})
          </span>
        </div>
        <span className="text-[10.5px] text-emerald-300/90">
          Saved in AppData &amp; synced with Profile
        </span>
      </div>
      <p className="text-[11px] text-zinc-400">
        Right-click any mod in the Mod Browser to link its Nexus Mods, CurseForge, and GitHub pages. Saved links are stored in your AppData folder and travel with your Sync Profile &amp; Sync Key backups.
      </p>
      {links.length === 0 ? (
        <div className="text-[11px] text-zinc-500 rounded-lg border border-white/[.06] bg-black/25 px-3 py-2">
          No custom links saved yet. Similar Nexus &amp; CurseForge titles are linked automatically; right-click any mod card in the Mod Browser to save a permanent custom link.
        </div>
      ) : (
        <div className="divide-y divide-white/[.06] rounded-lg border border-white/[.08] bg-black/25 max-h-48 overflow-y-auto">
          {links.map((link) => (
            <div
              key={link.id}
              className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-[11px]"
            >
              <div className="min-w-0 flex-1 space-y-1">
                <div className="font-medium text-zinc-100 truncate">{link.label}</div>
                <div className="flex flex-wrap items-center gap-1.5 text-[10px]">
                  {link.nexusModId && (
                    <button
                      type="button"
                      onClick={() =>
                        void openLink(
                          link.nexusUrl ||
                            `https://www.nexusmods.com/runescapedragonwilds/mods/${link.nexusModId}`
                        )
                      }
                      className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 border border-amber-400/25 bg-amber-500/10 text-amber-200 hover:bg-amber-500/20"
                    >
                      Nexus #{link.nexusModId} <ExternalLink size={9} />
                    </button>
                  )}
                  {(link.curseforgeModId || link.curseforgeUrl) && (
                    <button
                      type="button"
                      onClick={() =>
                        link.curseforgeUrl
                          ? void openLink(link.curseforgeUrl)
                          : undefined
                      }
                      disabled={!link.curseforgeUrl}
                      className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 border border-orange-400/25 bg-orange-500/10 text-orange-200 hover:bg-orange-500/20 disabled:opacity-75"
                    >
                      CurseForge{link.curseforgeModId ? ` #${link.curseforgeModId}` : ""}{" "}
                      {link.curseforgeUrl && <ExternalLink size={9} />}
                    </button>
                  )}
                  {link.githubRepo && (
                    <button
                      type="button"
                      onClick={() => void openLink(`https://github.com/${link.githubRepo}`)}
                      className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 border border-sky-400/25 bg-sky-500/10 text-sky-200 hover:bg-sky-500/20"
                    >
                      GitHub: {link.githubRepo} <ExternalLink size={9} />
                    </button>
                  )}
                </div>
              </div>
              <button
                type="button"
                onClick={() => removeCrossStoreLink(link.id)}
                title={`Remove saved link for ${link.label}`}
                className="inline-flex items-center gap-1 rounded-md border border-white/10 bg-white/[.04] hover:border-rose-400/40 hover:bg-rose-500/15 px-2 py-1 text-[10.5px] text-zinc-400 hover:text-rose-200 shrink-0"
              >
                <Trash2 size={11} /> Remove
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
