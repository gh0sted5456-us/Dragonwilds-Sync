export type SyncPermissionState = "allowed" | "ask" | "denied";

export interface SyncModMeta {
  id: string;
  name?: string | null;
  version?: string | null;
  /** ISO-8601 UTC timestamp when this mod build was released/packaged. */
  releasedAt?: string | null;
  author?: string | null;
  authors?: string[];
  summary?: string | null;
  lane?: string | null;
  runtimeRole?: string | null;
  hotload?: boolean | null;
  companions?: string[];
}

export interface SyncModSource {
  provider?: string | null;
  projectId?: number | null;
  fileId?: number | null;
  projectUrl?: string | null;
  curseforgeUrl?: string | null;
  githubRepo?: string | null;
  githubAsset?: string | null;
}

export interface SyncModRequirement {
  id?: string | null;
  name: string;
  provider?: "nexus" | "curseforge" | "github" | "external" | null;
  nexusModId?: number | null;
  curseforgeModId?: number | null;
  /** True when linking to a mod that is still an unpublished draft on Nexus Mods (already has a mod #). */
  isDraft?: boolean;
  url?: string | null;
  minVersion?: string | null;
  optional?: boolean;
  notes?: string | null;
}

export interface SyncModPermissions {
  reupload: SyncPermissionState;
  modify: SyncPermissionState;
  assetUse: SyncPermissionState;
  conversions: SyncPermissionState;
  modpacks: SyncPermissionState;
  collections: SyncPermissionState;
  serverSync: SyncPermissionState;
  commercial: SyncPermissionState;
  creditRequired: boolean;
}

export interface SyncModCredit {
  name: string;
  role?: string | null;
  license?: string | null;
  url?: string | null;
}

export interface SyncModDocument {
  kind: "license" | "permissions" | "credits" | "usage" | "notice" | string;
  title: string;
  filename?: string | null;
  content: string;
}

export interface SyncModLegal {
  licensePreset?: string | null;
  spdx?: string | null;
  licenseName?: string | null;
  licenseUrl?: string | null;
  permissions?: SyncModPermissions | null;
  sharingExceptions?: string[];
  permissionsNotes?: string | null;
  permissionsUrl?: string | null;
  credits?: SyncModCredit[];
  documents?: SyncModDocument[];
}

export interface SyncModManifest {
  $schema?: string | null;
  schema: "Dragonwilds.Sync.Mod.v2";
  mod: SyncModMeta;
  source?: SyncModSource | null;
  requires?: SyncModRequirement[];
  legal?: SyncModLegal | null;
  saveIds?: Record<string, string[]>;
}

export type SyncPermissionKey = Exclude<keyof SyncModPermissions, "creditRequired">;

export interface SyncPermissionRowMeta {
  key: SyncPermissionKey;
  label: string;
  shortLabel: string;
  description: string;
}

export const SYNC_PERMISSION_ROWS: SyncPermissionRowMeta[] = [
  {
    key: "reupload",
    label: "Re-upload / Mirror",
    shortLabel: "Re-upload",
    description: "Uploading this mod file to other sites or mirrors.",
  },
  {
    key: "modify",
    label: "Modify & Publish Edits",
    shortLabel: "Modify",
    description: "Editing files or publishing modified versions.",
  },
  {
    key: "assetUse",
    label: "Use Assets in Other Mods",
    shortLabel: "Asset use",
    description: "Reusing meshes, textures, audio, or scripts in other mods.",
  },
  {
    key: "conversions",
    label: "Conversions & Ports",
    shortLabel: "Conversions",
    description: "Converting or porting to other games or mod loaders.",
  },
  {
    key: "modpacks",
    label: "Third-Party Modpacks",
    shortLabel: "Modpacks",
    description: "Bundling files directly inside a third-party modpack.",
  },
  {
    key: "collections",
    label: "Collections (Links Original)",
    shortLabel: "Collections",
    description: "Listing in Nexus or Sync collections that link to the original download.",
  },
  {
    key: "serverSync",
    label: "Private Server & Sync Host Share",
    shortLabel: "Server Sync",
    description: "Sharing with players on a private server or via Dragonwilds: Sync Host Share.",
  },
  {
    key: "commercial",
    label: "Commercial / Paywalled Use",
    shortLabel: "Commercial",
    description: "Selling, paywalling, or monetizing this mod or its assets.",
  },
];

export interface SyncLicensePreset {
  id: string;
  label: string;
  spdx: string;
  licenseName: string;
  licenseUrl: string;
  summary: string;
  permissions: SyncModPermissions;
  defaultExceptions: string[];
}

export const SHARING_EXCEPTION_PRESETS: string[] = [
  "Private co-op / dedicated servers with friends (non-public)",
  "Dragonwilds: Sync LAN & Host Share sync with group members",
  "Non-monetized Nexus / Sync collections linking back to the original page",
  "Compatibility patches that require the original mod (no bundled assets)",
  "Translations & localization-only add-ons",
  "Screenshots, streams & YouTube showcases with credit",
];

export const SYNC_LICENSE_PRESETS: SyncLicensePreset[] = [
  {
    id: "all-rights-reserved",
    label: "All Rights Reserved (Default)",
    spdx: "Custom",
    licenseName: "All Rights Reserved",
    licenseUrl: "",
    summary: "Author retains all rights. Private server sharing and collections linking to the original are allowed by default.",
    permissions: {
      reupload: "denied",
      modify: "ask",
      assetUse: "denied",
      conversions: "denied",
      modpacks: "ask",
      collections: "allowed",
      serverSync: "allowed",
      commercial: "denied",
      creditRequired: true,
    },
    defaultExceptions: [
      "Private co-op / dedicated servers with friends (non-public)",
      "Dragonwilds: Sync LAN & Host Share sync with group members",
    ],
  },
  {
    id: "jonesing4space",
    label: "Jonesing4Space License",
    spdx: "Custom",
    licenseName: "Jonesing4Space License",
    licenseUrl: "",
    summary: "Private personal & co-op use permitted; no redistribution, reuploads, or commercial use.",
    permissions: {
      reupload: "denied",
      modify: "ask",
      assetUse: "denied",
      conversions: "denied",
      modpacks: "ask",
      collections: "allowed",
      serverSync: "allowed",
      commercial: "denied",
      creditRequired: true,
    },
    defaultExceptions: [
      "Private co-op / dedicated servers with friends (non-public)",
      "Dragonwilds: Sync LAN & Host Share sync with group members",
      "Screenshots, streams & YouTube showcases with credit",
    ],
  },
  {
    id: "mit",
    label: "MIT License (Open Source)",
    spdx: "MIT",
    licenseName: "MIT License",
    licenseUrl: "https://opensource.org/licenses/MIT",
    summary: "Permissive open-source license: use, modify, and redistribute freely with copyright & license notice.",
    permissions: {
      reupload: "allowed",
      modify: "allowed",
      assetUse: "allowed",
      conversions: "allowed",
      modpacks: "allowed",
      collections: "allowed",
      serverSync: "allowed",
      commercial: "allowed",
      creditRequired: true,
    },
    defaultExceptions: [],
  },
  {
    id: "apache-2.0",
    label: "Apache 2.0 (Open Source)",
    spdx: "Apache-2.0",
    licenseName: "Apache License 2.0",
    licenseUrl: "https://www.apache.org/licenses/LICENSE-2.0",
    summary: "Permissive open-source license with patent grant; preserve license & NOTICE attributions.",
    permissions: {
      reupload: "allowed",
      modify: "allowed",
      assetUse: "allowed",
      conversions: "allowed",
      modpacks: "allowed",
      collections: "allowed",
      serverSync: "allowed",
      commercial: "allowed",
      creditRequired: true,
    },
    defaultExceptions: [],
  },
  {
    id: "gpl-3.0",
    label: "GNU GPL v3 (Copyleft)",
    spdx: "GPL-3.0-only",
    licenseName: "GNU General Public License v3.0",
    licenseUrl: "https://www.gnu.org/licenses/gpl-3.0.html",
    summary: "Open-source copyleft: derivatives must also be released under GPL v3 with source.",
    permissions: {
      reupload: "allowed",
      modify: "allowed",
      assetUse: "allowed",
      conversions: "allowed",
      modpacks: "allowed",
      collections: "allowed",
      serverSync: "allowed",
      commercial: "allowed",
      creditRequired: true,
    },
    defaultExceptions: [],
  },
  {
    id: "cc-by-4.0",
    label: "CC BY 4.0 (Attribution)",
    spdx: "CC-BY-4.0",
    licenseName: "Creative Commons Attribution 4.0",
    licenseUrl: "https://creativecommons.org/licenses/by/4.0/",
    summary: "Share and adapt freely, even commercially, as long as proper author credit is given.",
    permissions: {
      reupload: "allowed",
      modify: "allowed",
      assetUse: "allowed",
      conversions: "allowed",
      modpacks: "allowed",
      collections: "allowed",
      serverSync: "allowed",
      commercial: "allowed",
      creditRequired: true,
    },
    defaultExceptions: [],
  },
  {
    id: "cc-by-nc-4.0",
    label: "CC BY-NC 4.0 (Non-Commercial)",
    spdx: "CC-BY-NC-4.0",
    licenseName: "Creative Commons Attribution-NonCommercial 4.0",
    licenseUrl: "https://creativecommons.org/licenses/by-nc/4.0/",
    summary: "Share and adapt for non-commercial purposes with credit; commercial/paywalled use prohibited.",
    permissions: {
      reupload: "allowed",
      modify: "allowed",
      assetUse: "allowed",
      conversions: "allowed",
      modpacks: "allowed",
      collections: "allowed",
      serverSync: "allowed",
      commercial: "denied",
      creditRequired: true,
    },
    defaultExceptions: [],
  },
  {
    id: "cc-by-nc-sa-4.0",
    label: "CC BY-NC-SA 4.0 (Non-Commercial ShareAlike)",
    spdx: "CC-BY-NC-SA-4.0",
    licenseName: "Creative Commons Attribution-NonCommercial-ShareAlike 4.0",
    licenseUrl: "https://creativecommons.org/licenses/by-nc-sa/4.0/",
    summary: "Non-commercial sharing and adaptation with credit; derivatives must use the same license.",
    permissions: {
      reupload: "allowed",
      modify: "allowed",
      assetUse: "allowed",
      conversions: "allowed",
      modpacks: "allowed",
      collections: "allowed",
      serverSync: "allowed",
      commercial: "denied",
      creditRequired: true,
    },
    defaultExceptions: [],
  },
  {
    id: "cc-by-nc-nd-4.0",
    label: "CC BY-NC-ND 4.0 (No Derivatives / Non-Commercial)",
    spdx: "CC-BY-NC-ND-4.0",
    licenseName: "Creative Commons Attribution-NonCommercial-NoDerivatives 4.0",
    licenseUrl: "https://creativecommons.org/licenses/by-nc-nd/4.0/",
    summary: "Non-commercial sharing unmodified with credit; no modified versions or asset reuse.",
    permissions: {
      reupload: "allowed",
      modify: "denied",
      assetUse: "denied",
      conversions: "denied",
      modpacks: "ask",
      collections: "allowed",
      serverSync: "allowed",
      commercial: "denied",
      creditRequired: true,
    },
    defaultExceptions: [
      "Compatibility patches that require the original mod (no bundled assets)",
      "Translations & localization-only add-ons",
    ],
  },
  {
    id: "unlicense",
    label: "Unlicense / Public Domain",
    spdx: "Unlicense",
    licenseName: "The Unlicense (Public Domain)",
    licenseUrl: "https://unlicense.org/",
    summary: "No restrictions — anyone may copy, modify, or distribute freely.",
    permissions: {
      reupload: "allowed",
      modify: "allowed",
      assetUse: "allowed",
      conversions: "allowed",
      modpacks: "allowed",
      collections: "allowed",
      serverSync: "allowed",
      commercial: "allowed",
      creditRequired: false,
    },
    defaultExceptions: [],
  },
  {
    id: "custom",
    label: "Custom Permissions & License",
    spdx: "Custom",
    licenseName: "Custom License",
    licenseUrl: "",
    summary: "Configure every permission toggle and sharing exception individually.",
    permissions: {
      reupload: "denied",
      modify: "ask",
      assetUse: "denied",
      conversions: "ask",
      modpacks: "ask",
      collections: "allowed",
      serverSync: "allowed",
      commercial: "denied",
      creditRequired: true,
    },
    defaultExceptions: [],
  },
];

export function sanitizeManifestModId(raw: string, fallback = "CustomMod"): string {
  const cleaned = raw
    .trim()
    .replace(/[^a-zA-Z0-9._-]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 96);
  return cleaned || fallback;
}

export function inferSourceFromUrl(
  rawUrl?: string | null,
  curseforgeId?: number | null
): SyncModSource | null {
  const url = (rawUrl || "").trim();
  const src: SyncModSource = {};
  if (/nexusmods\.com\//i.test(url)) {
    src.provider = "nexus";
    src.projectUrl = url;
    const m = url.match(/\/mods\/(\d+)/i);
    if (m) src.projectId = Number(m[1]);
  } else if (/curseforge\.com\//i.test(url)) {
    src.provider = "curseforge";
    src.projectUrl = url;
    src.curseforgeUrl = url;
    if (curseforgeId && curseforgeId > 0) src.projectId = curseforgeId;
  } else if (/github\.com\//i.test(url)) {
    src.provider = "github";
    src.projectUrl = url;
    const m = url.match(/github\.com\/([^/\s?#]+)\/([^/\s?#]+)/i);
    if (m) src.githubRepo = `${m[1]}/${m[2].replace(/\.git$/i, "")}`;
  } else if (curseforgeId && curseforgeId > 0) {
    src.provider = "curseforge";
    src.projectId = curseforgeId;
  }
  return Object.keys(src).length > 0 ? src : null;
}

export function createDefaultSyncManifest(seed?: {
  id?: string | null;
  name?: string | null;
  version?: string | null;
  author?: string | null;
  summary?: string | null;
  lane?: string | null;
  runtimeRole?: string | null;
  projectUrl?: string | null;
  curseforgeId?: number | null;
  githubRepo?: string | null;
  requires?: SyncModRequirement[];
  presetId?: string;
}): SyncModManifest {
  const preset =
    SYNC_LICENSE_PRESETS.find((p) => p.id === (seed?.presetId || "all-rights-reserved")) ??
    SYNC_LICENSE_PRESETS[0];

  const source = inferSourceFromUrl(seed?.projectUrl, seed?.curseforgeId) ?? {};
  if (seed?.githubRepo && !source.githubRepo) {
    source.githubRepo = seed.githubRepo;
    if (!source.provider) source.provider = "github";
  }

  return {
    schema: "Dragonwilds.Sync.Mod.v2",
    mod: {
      id: sanitizeManifestModId(seed?.id || seed?.name || "CustomMod"),
      name: seed?.name?.trim() || undefined,
      version: seed?.version?.trim() || "1.0.0",
      author: seed?.author?.trim() || undefined,
      summary: seed?.summary?.trim() || undefined,
      lane: seed?.lane?.trim() || undefined,
      runtimeRole: seed?.runtimeRole?.trim() || "both",
      companions: [],
    },
    source: Object.keys(source).length > 0 ? source : undefined,
    requires: seed?.requires ?? [],
    legal: {
      licensePreset: preset.id,
      spdx: preset.spdx,
      licenseName: preset.licenseName,
      licenseUrl: preset.licenseUrl || undefined,
      permissions: { ...preset.permissions },
      sharingExceptions: [...preset.defaultExceptions],
      permissionsNotes: "",
      permissionsUrl: undefined,
      credits: [],
      documents: [],
    },
  };
}

export function applyLicensePreset(
  manifest: SyncModManifest,
  presetId: string
): SyncModManifest {
  const preset = SYNC_LICENSE_PRESETS.find((p) => p.id === presetId);
  if (!preset) return manifest;
  const prevLegal = manifest.legal ?? {};
  if (preset.id === "custom") {
    return {
      ...manifest,
      legal: {
        ...prevLegal,
        licensePreset: "custom",
        permissions: prevLegal.permissions
          ? { ...prevLegal.permissions }
          : { ...preset.permissions },
      },
    };
  }
  return {
    ...manifest,
    legal: {
      ...prevLegal,
      licensePreset: preset.id,
      spdx: preset.spdx,
      licenseName: preset.licenseName,
      licenseUrl: preset.licenseUrl || undefined,
      permissions: { ...preset.permissions },
      sharingExceptions:
        preset.defaultExceptions.length > 0
          ? [...preset.defaultExceptions]
          : prevLegal.sharingExceptions ?? [],
    },
  };
}

export function parseSyncManifestJson(raw?: string | null): SyncModManifest | null {
  if (!raw || !raw.trim()) return null;
  try {
    const parsed = JSON.parse(raw);
    if (
      parsed &&
      typeof parsed === "object" &&
      parsed.schema === "Dragonwilds.Sync.Mod.v2" &&
      parsed.mod &&
      typeof parsed.mod.id === "string"
    ) {
      return parsed as SyncModManifest;
    }
  } catch {
    // ignore malformed draft
  }
  return null;
}

export function serializeSyncManifestJson(manifest: SyncModManifest): string {
  const cleaned: SyncModManifest = {
    schema: "Dragonwilds.Sync.Mod.v2",
    mod: {
      id: sanitizeManifestModId(manifest.mod.id || manifest.mod.name || "CustomMod"),
      ...(manifest.mod.name?.trim() ? { name: manifest.mod.name.trim() } : {}),
      ...(manifest.mod.version?.trim() ? { version: manifest.mod.version.trim() } : {}),
      ...(manifest.mod.releasedAt?.trim() ? { releasedAt: manifest.mod.releasedAt.trim() } : {}),
      ...(manifest.mod.author?.trim() ? { author: manifest.mod.author.trim() } : {}),
      ...(manifest.mod.summary?.trim() ? { summary: manifest.mod.summary.trim() } : {}),
      ...(manifest.mod.lane?.trim() ? { lane: manifest.mod.lane.trim() } : {}),
      ...(manifest.mod.runtimeRole?.trim()
        ? { runtimeRole: manifest.mod.runtimeRole.trim() }
        : {}),
      ...(manifest.mod.companions && manifest.mod.companions.length > 0
        ? { companions: manifest.mod.companions.map((s) => s.trim()).filter(Boolean) }
        : {}),
    },
  };

  if (manifest.source) {
    const s = manifest.source;
    const nextSrc: SyncModSource = {
      ...(s.provider?.trim() ? { provider: s.provider.trim() } : {}),
      ...(s.projectId && s.projectId > 0 ? { projectId: s.projectId } : {}),
      ...(s.fileId && s.fileId > 0 ? { fileId: s.fileId } : {}),
      ...(s.projectUrl?.trim() ? { projectUrl: s.projectUrl.trim() } : {}),
      ...(s.curseforgeUrl?.trim() ? { curseforgeUrl: s.curseforgeUrl.trim() } : {}),
      ...(s.githubRepo?.trim() ? { githubRepo: s.githubRepo.trim() } : {}),
      ...(s.githubAsset?.trim() ? { githubAsset: s.githubAsset.trim() } : {}),
    };
    if (Object.keys(nextSrc).length > 0) cleaned.source = nextSrc;
  }

  if (manifest.requires && manifest.requires.length > 0) {
    const reqs = manifest.requires
      .filter((r) => r.name?.trim() || r.id?.trim())
      .map((r) => ({
        ...(r.id?.trim() ? { id: r.id.trim() } : {}),
        name: (r.name || r.id || "").trim(),
        ...(r.provider ? { provider: r.provider } : {}),
        ...(r.nexusModId && r.nexusModId > 0 ? { nexusModId: r.nexusModId } : {}),
        ...(r.curseforgeModId && r.curseforgeModId > 0 ? { curseforgeModId: r.curseforgeModId } : {}),
        ...(r.isDraft ? { isDraft: true } : {}),
        ...(r.url?.trim() ? { url: r.url.trim() } : {}),
        ...(r.minVersion?.trim() ? { minVersion: r.minVersion.trim() } : {}),
        ...(r.optional ? { optional: true } : {}),
        ...(r.notes?.trim() ? { notes: r.notes.trim() } : {}),
      }));
    if (reqs.length > 0) cleaned.requires = reqs;
  }

  if (manifest.legal) {
    const l = manifest.legal;
    const exceptions = (l.sharingExceptions ?? [])
      .map((x) => x.trim())
      .filter(Boolean);
    const credits = (l.credits ?? [])
      .filter((c) => c.name?.trim())
      .map((c) => ({
        name: c.name.trim(),
        ...(c.role?.trim() ? { role: c.role.trim() } : {}),
        ...(c.license?.trim() ? { license: c.license.trim() } : {}),
        ...(c.url?.trim() ? { url: c.url.trim() } : {}),
      }));
    const documents = (l.documents ?? [])
      .filter((d) => d.content?.trim())
      .map((d) => ({
        kind: d.kind || "license",
        title: (d.title || d.filename || "License").trim(),
        ...(d.filename?.trim() ? { filename: d.filename.trim() } : {}),
        content: d.content.trim(),
      }));
    cleaned.legal = {
      ...(l.licensePreset?.trim() ? { licensePreset: l.licensePreset.trim() } : {}),
      ...(l.spdx?.trim() ? { spdx: l.spdx.trim() } : {}),
      ...(l.licenseName?.trim() ? { licenseName: l.licenseName.trim() } : {}),
      ...(l.licenseUrl?.trim() ? { licenseUrl: l.licenseUrl.trim() } : {}),
      ...(l.permissions ? { permissions: { ...l.permissions } } : {}),
      ...(exceptions.length > 0 ? { sharingExceptions: exceptions } : {}),
      ...(l.permissionsNotes?.trim()
        ? { permissionsNotes: l.permissionsNotes.trim() }
        : {}),
      ...(l.permissionsUrl?.trim() ? { permissionsUrl: l.permissionsUrl.trim() } : {}),
      ...(credits.length > 0 ? { credits } : {}),
      ...(documents.length > 0 ? { documents } : {}),
    };
  }

  if (manifest.saveIds && Object.keys(manifest.saveIds).length > 0) {
    cleaned.saveIds = manifest.saveIds;
  }

  return JSON.stringify(cleaned, null, 2) + "\n";
}

export interface ParsedRequirementRef {
  provider: "nexus" | "curseforge" | "github" | "external";
  nexusModId?: number;
  curseforgeModId?: number;
  url: string;
  suggestedName?: string;
}

/**
 * Parses a bare Nexus Mod # (`1078`, `#1078`, `NX #1078`), a Nexus Edit/Draft URL
 * (`.../mods/edit/?id=1078`), a public Nexus/CurseForge/GitHub URL, or any https link
 * into a structured requirement reference — works seamlessly for unpublished draft mods!
 */
export function parseRequirementReference(
  raw: string,
  domain = "runescapedragonwilds"
): ParsedRequirementRef | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;

  const bareNexus = trimmed.match(/^(?:(?:nx|nexus)\s*[:#-]?\s*|#)?(\d{1,8})$/i);
  if (bareNexus) {
    const id = Number(bareNexus[1]);
    if (Number.isFinite(id) && id > 0) {
      return {
        provider: "nexus",
        nexusModId: id,
        url: `https://www.nexusmods.com/${domain}/mods/${id}`,
        suggestedName: `Nexus Mod #${id}`,
      };
    }
  }

  const nexusEdit = trimmed.match(
    /^https?:\/\/(?:www\.)?nexusmods\.com\/([a-z0-9_-]+)\/mods\/edit\/?\?[^#]*\bid=(\d+)/i
  );
  if (nexusEdit) {
    const d = nexusEdit[1].toLowerCase();
    const id = Number(nexusEdit[2]);
    if (Number.isFinite(id) && id > 0) {
      return {
        provider: "nexus",
        nexusModId: id,
        url: `https://www.nexusmods.com/${d}/mods/${id}`,
        suggestedName: `Nexus Mod #${id}`,
      };
    }
  }

  const nexusStd = trimmed.match(
    /^https?:\/\/(?:www\.)?nexusmods\.com\/(?:games\/)?([a-z0-9_-]+)\/mods\/(\d+)/i
  );
  if (nexusStd) {
    const d = nexusStd[1].toLowerCase();
    const id = Number(nexusStd[2]);
    if (Number.isFinite(id) && id > 0) {
      return {
        provider: "nexus",
        nexusModId: id,
        url: `https://www.nexusmods.com/${d}/mods/${id}`,
        suggestedName: `Nexus Mod #${id}`,
      };
    }
  }

  const cfProj = trimmed.match(/^https?:\/\/(?:www\.|legacy\.)?curseforge\.com\/projects\/(\d+)/i);
  if (cfProj) {
    const id = Number(cfProj[1]);
    return {
      provider: "curseforge",
      curseforgeModId: Number.isFinite(id) && id > 0 ? id : undefined,
      url: trimmed,
    };
  }

  if (/^https?:\/\/(?:www\.|legacy\.)?curseforge\.com\//i.test(trimmed)) {
    return { provider: "curseforge", url: trimmed };
  }

  const ghMatch = trimmed.match(/^https?:\/\/(?:www\.)?github\.com\/([^/\s#?]+)\/([^/\s#?]+)/i);
  if (ghMatch) {
    return {
      provider: "github",
      url: `https://github.com/${ghMatch[1]}/${ghMatch[2].replace(/\.git$/i, "")}`,
      suggestedName: ghMatch[2].replace(/\.git$/i, ""),
    };
  }

  if (/^https?:\/\//i.test(trimmed)) {
    return { provider: "external", url: trimmed };
  }

  return null;
}

export function permissionStateLabel(state: SyncPermissionState): string {
  switch (state) {
    case "allowed":
      return "Allowed";
    case "ask":
      return "Ask first";
    default:
      return "Not allowed";
  }
}
