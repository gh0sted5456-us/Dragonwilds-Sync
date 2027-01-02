import { authorsMatch, cleanWords, MATCH_NOISE, normalizeKey, tokenize } from "./modMatcher.ts";
import { family } from "./modUpdates.ts";
import type { Origin } from "./modOrigins.ts";

export interface PageFileOption {
  fileId: number;
  name: string;
  version: string;
  categoryName: string;
  fileName: string;
}

export interface LocalModRef {
  /** Storage key used by saveOrigin (e.g. diskKey(m) or profileKey(m.id)). */
  key: string;
  /** Display name in the load order (e.g. "Dye - Bronze Trim Armor"). */
  name: string;
  /** Folder or pak name on disk. */
  folderName?: string;
  /** Full path on disk (for installed mods, enables clean multi-folder uninstall/toggle). */
  path?: string;
  /** Managed profile mod ID if this is a staged profile mod. */
  managedId?: string;
  /** Managed profile ID if this is a staged profile mod. */
  managedProfile?: string;
  /** Whether the mod is currently enabled. */
  enabled?: boolean | null;
  /** Original archive filename from receipt (if installed from the same archive). */
  receiptArchive?: string;
  /** Local/known author if any. */
  author?: string;
  /** Local installed version if any. */
  version?: string | null;
  /** Currently linked project ID (positive = Nexus, negative = CurseForge). */
  linkedProject?: number | null;
  /** Currently linked specific file ID on that project. */
  linkedFileId?: number | null;
}

export interface CompanionFolderMatch {
  mod: LocalModRef;
  status: "bundled" | "candidate";
  reason: string;
  score: number;
}

export type FamilyMatchStatus = "current" | "linked" | "unlinked" | "missing";

export interface FamilyFileMatch {
  file: PageFileOption;
  status: FamilyMatchStatus;
  localMod?: LocalModRef;
  score: number;
  confidence?: "exact" | "high" | "likely";
  reason?: string;
}

export interface ModFamilyAnalysis {
  matches: FamilyFileMatch[];
  inLoadOrderCount: number;
  linkedCount: number;
  unlinkedMatches: FamilyFileMatch[];
  missingFiles: FamilyFileMatch[];
}

export interface FamilyMasterResolution {
  project: number;
  masterMod: LocalModRef;
  sharedPrefix: string;
  siblingCount: number;
  reason: string;
  score: number;
}

export interface SingleFileMatch {
  file: PageFileOption;
  score: number;
  confidence: "exact" | "high" | "likely";
  reason: string;
}

/**
 * Common leading words that are too generic on their own to imply two mods
 * belong to the same master mod page (e.g. "Better Lighting" vs "Better Inventory").
 */
const GENERIC_FAMILY_PREFIX_STOP = new Set([
  "the",
  "new",
  "old",
  "big",
  "all",
  "for",
  "one",
  "two",
  "more",
  "better",
  "improved",
  "enhanced",
  "custom",
  "simple",
  "easy",
  "fast",
  "super",
  "ultra",
  "mega",
  "true",
  "real",
  "full",
  "plus",
  "extra",
  "base",
  "open",
  "free",
  "mini",
  "auto",
  "pro",
  "max",
  "top",
  "set",
  "fix",
  "patch",
  "pack",
  "mod",
  "mods",
  "item",
  "items",
  "game",
  "world",
  "player",
  "server",
  "client",
  "dragonwilds",
  "runescape",
  "rsdw",
  "no",
  "less",
  "high",
  "low",
  "dark",
  "light",
]);

function singularizeToken(t: string): string {
  if (t.length >= 5 && t.endsWith("ies")) return t.slice(0, -3) + "y";
  if (t.length >= 4 && t.endsWith("s") && !t.endsWith("ss")) return t.slice(0, -1);
  return t;
}

function tokensEquivalent(a: string, b: string): boolean {
  if (a === b) return true;
  const sa = singularizeToken(a);
  const sb = singularizeToken(b);
  if (sa === sb) return true;
  return a.length >= 5 && b.length >= 5 && (b.startsWith(a) || a.startsWith(b));
}

function hasExplicitFamilyDelimiter(raw: string, leadToken: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed) return false;
  const escaped = leadToken.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  // e.g. "Dye - Dyed Armor", "Dye_Quests", "Dye | Core", "Dye: Armor", "Dye (Core)", "DyeCore"
  return (
    new RegExp(`^${escaped}(?:\\s*[-_|:(\\/]|\\s+)`, "i").test(trimmed) ||
    new RegExp(`^${escaped}[A-Z]`, "").test(trimmed)
  );
}

function stripPrefixWords(text: string, prefixTokens: Set<string>): string {
  const words = tokenize(text).filter((w) => !prefixTokens.has(w) && !MATCH_NOISE.has(w));
  return words.join(" ");
}

function coreTokens(text: string, extraStop?: Set<string>): string[] {
  return tokenize(text).filter(
    (w) => !MATCH_NOISE.has(w) && (!extraStop || !extraStop.has(w))
  );
}

/**
 * Extracts meaningful prefix tokens from the mod page title (e.g. "Dye" from "Dye Mod" or
 * "Stained Glass" from "Stained Glass Building Kit") so submods like "Dye - Skillcapes"
 * match optional files named either "Dye - Skillcapes" or simply "Skillcapes".
 */
function pagePrefixTokens(pageTitle: string): Set<string> {
  const set = new Set<string>();
  const firstSegment = pageTitle.split(/\s*[-:|(/]\s*/)[0] || pageTitle;
  for (const tok of tokenize(firstSegment)) {
    if (!MATCH_NOISE.has(tok) && tok.length >= 2) {
      set.add(tok);
    }
  }
  return set;
}

function scorePair(
  file: PageFileOption,
  mod: LocalModRef,
  project: number,
  pageTitle: string,
  pageAuthor: string | undefined,
  prefixToks: Set<string>
): { score: number; confidence: "exact" | "high" | "likely"; reason: string } | null {
  // Already explicitly bound to this exact project + file
  if (mod.linkedProject === project && mod.linkedFileId === file.fileId) {
    return { score: 200, confidence: "exact", reason: "Linked to this file" };
  }

  // If this local mod is already linked to a *different* project, never steal it
  if (mod.linkedProject && mod.linkedProject !== project) {
    return null;
  }

  const modNorm = normalizeKey(mod.name);
  const folderNorm = mod.folderName ? normalizeKey(mod.folderName) : "";
  const fileNameNorm = normalizeKey(file.name);
  const archiveNorm = normalizeKey(
    file.fileName.replace(/\.(zip|7z|rar)$/i, "")
  );

  // 1. Exact normalized match on display name or archive name
  if (
    modNorm.length >= 3 &&
    (modNorm === fileNameNorm ||
      modNorm === archiveNorm ||
      (folderNorm.length >= 3 && (folderNorm === fileNameNorm || folderNorm === archiveNorm)))
  ) {
    return { score: 130, confidence: "exact", reason: "Exact download name match" };
  }

  // 2. Family match (strips version suffixes like "-1013-1-0-2-17654321.zip")
  const modFam = family(mod.name, mod.version || "");
  const folderFam = mod.folderName ? family(mod.folderName, mod.version || "") : "";
  const fileFam = family(file.name, file.version || "");
  const archFam = family(file.fileName, file.version || "");
  if (
    modFam.length >= 4 &&
    (modFam === fileFam ||
      modFam === archFam ||
      (folderFam.length >= 4 && (folderFam === fileFam || folderFam === archFam)))
  ) {
    return { score: 120, confidence: "exact", reason: "Exact filename family match" };
  }

  // 3. Submod match after stripping the shared mod-page prefix (e.g. "Dye - Skillcapes" <-> "Skillcapes")
  const modStrippedNorm = normalizeKey(stripPrefixWords(mod.name, prefixToks));
  const modStrippedSing = singularizeToken(modStrippedNorm);
  const folderStrippedNorm = mod.folderName
    ? normalizeKey(stripPrefixWords(mod.folderName, prefixToks))
    : "";
  const folderStrippedSing = singularizeToken(folderStrippedNorm);
  const fileStrippedNorm = normalizeKey(stripPrefixWords(file.name, prefixToks));
  const fileStrippedSing = singularizeToken(fileStrippedNorm);
  const archStrippedNorm = normalizeKey(
    stripPrefixWords(file.fileName.replace(/\.(zip|7z|rar)$/i, ""), prefixToks)
  );
  const archStrippedSing = singularizeToken(archStrippedNorm);

  const modSharesPagePrefix =
    prefixToks.size > 0 &&
    tokenize(`${mod.name} ${mod.folderName || ""}`).some((t) => prefixToks.has(t));
  const sameAuthor = Boolean(pageAuthor && mod.author && authorsMatch(pageAuthor, mod.author));

  if (
    modStrippedNorm.length >= 3 &&
    (modStrippedNorm === fileStrippedNorm ||
      modStrippedNorm === archStrippedNorm ||
      (modStrippedSing.length >= 4 &&
        (modStrippedSing === fileStrippedSing || modStrippedSing === archStrippedSing)) ||
      (folderStrippedNorm.length >= 3 &&
        (folderStrippedNorm === fileStrippedNorm ||
          folderStrippedNorm === archStrippedNorm ||
          (folderStrippedSing.length >= 4 &&
            (folderStrippedSing === fileStrippedSing || folderStrippedSing === archStrippedSing))))) &&
    (modSharesPagePrefix || sameAuthor || mod.linkedProject === project)
  ) {
    const label = stripPrefixWords(mod.name, prefixToks) || mod.name;
    return {
      score: 105 + (sameAuthor ? 4 : 0) + (modSharesPagePrefix ? 4 : 0),
      confidence: "high",
      reason: `Submod match · ${label}`,
    };
  }

  // 4. Token overlap scoring (handles minor word differences like "Core - Stations and Supplies" vs "Core Stations Supplies")
  const modToks = [...new Set(coreTokens(`${mod.name} ${mod.folderName || ""}`, prefixToks))];
  const fileToks = [
    ...new Set(
      coreTokens(
        `${file.name} ${file.fileName.replace(/\.(zip|7z|rar)$/i, "")}`,
        prefixToks
      )
    ),
  ];
  if (modToks.length === 0 || fileToks.length === 0) {
    // Handle MAIN/Core file when mod name IS the master/root prefix (e.g. "Dye" or "Dye - Core"
    // against a MAIN file like "Dye" or "Dye - Core - Stations and Supplies")
    const isMainCat = /^MAIN$/i.test(file.categoryName);
    const modIsCoreOrRoot =
      modToks.length === 0 ||
      mod.name.toLowerCase().includes("core") ||
      (mod.folderName || "").toLowerCase().includes("core") ||
      modNorm === normalizeKey(pageTitle);
    const fileIsCoreOrRoot =
      fileToks.length === 0 ||
      file.name.toLowerCase().includes("core") ||
      file.fileName.toLowerCase().includes("core");
    if (isMainCat && modSharesPagePrefix && modIsCoreOrRoot && (fileIsCoreOrRoot || modToks.length === 0)) {
      return {
        score: (fileIsCoreOrRoot ? 86 : 78) + (sameAuthor ? 8 : 0),
        confidence: "high",
        reason: "Core / Main download match",
      };
    }
    return null;
  }

  const fileTokSet = new Set(fileToks);
  const modTokSet = new Set(modToks);
  const shared = modToks.filter(
    (t) => fileTokSet.has(t) || [...fileTokSet].some((ft) => tokensEquivalent(t, ft))
  );
  if (shared.length === 0) return null;

  const uniqueMod = new Set(modToks).size;
  const uniqueFile = fileTokSet.size;
  const coverageMod = shared.length / Math.max(1, uniqueMod);
  const coverageFile = shared.length / Math.max(1, uniqueFile);
  const harmonic =
    coverageMod + coverageFile > 0
      ? (2 * coverageMod * coverageFile) / (coverageMod + coverageFile)
      : 0;

  let score = Math.round(harmonic * 75);
  if (modSharesPagePrefix) score += 16;
  if (sameAuthor) score += 14;
  if (mod.linkedProject === project) score += 15;
  // Penalize single short generic word match without prefix/author corroboration
  if (shared.length === 1 && !modSharesPagePrefix && !sameAuthor && mod.linkedProject !== project) {
    score -= 25;
  }
  // Extra boost if all distinctive mod tokens appear in the file name
  if (coverageMod >= 0.99 && uniqueMod >= 2) score += 12;
  // If both share a distinctive 2+ token sequence, boost
  const cleanMod = cleanWords(mod.name).toLowerCase();
  const cleanFile = cleanWords(file.name).toLowerCase();
  if (cleanMod.length >= 6 && (cleanFile.includes(cleanMod) || cleanMod.includes(cleanFile))) {
    score += 14;
  }

  // Require corroboration (shared prefix, author, existing project link, or strong multi-token overlap)
  if (score < 58) return null;
  if (!modSharesPagePrefix && !sameAuthor && mod.linkedProject !== project && shared.length < 2) {
    return null;
  }

  // Prevent matching unrelated mods that happen to share only a single generic token when modTokSet has many other tokens
  if (coverageMod < 0.5 && coverageFile < 0.5) return null;
  if (modTokSet.size >= 3 && shared.length < 2 && !modSharesPagePrefix) return null;

  // Keep partial token overlap strictly below exact name/family/submod tiers
  score = Math.min(95, score);

  return {
    score,
    confidence: score >= 82 ? "high" : "likely",
    reason: modSharesPagePrefix
      ? `Matches family + ${shared.slice(0, 2).join(", ")}`
      : `Matches ${shared.slice(0, 3).join(", ")}`,
  };
}

/**
 * Matches all non-archived files on a Nexus/CurseForge mod page (Main, Optional, Misc, Update)
 * against the user's installed/profile load order to discover sibling/counterpart mods.
 */
export function matchFilesToLoadOrder(params: {
  project: number;
  pageTitle: string;
  pageAuthor?: string;
  files: PageFileOption[];
  localMods: LocalModRef[];
  currentModKey?: string;
  currentFileId?: number | null;
}): ModFamilyAnalysis {
  const {
    project,
    pageTitle,
    pageAuthor,
    files,
    localMods,
    currentModKey,
    currentFileId,
  } = params;

  const prefixToks = pagePrefixTokens(pageTitle);

  // Build candidate pairs (fileIdx, modIdx, score)
  type Pair = {
    fileIdx: number;
    modIdx: number;
    score: number;
    confidence: "exact" | "high" | "likely";
    reason: string;
  };
  const pairs: Pair[] = [];

  for (let fi = 0; fi < files.length; fi++) {
    const file = files[fi];
    for (let mi = 0; mi < localMods.length; mi++) {
      const mod = localMods[mi];
      // If inspecting current mod and it's explicitly bound to this file, lock it with top priority
      if (currentModKey && mod.key === currentModKey && currentFileId === file.fileId) {
        pairs.push({
          fileIdx: fi,
          modIdx: mi,
          score: 300,
          confidence: "exact",
          reason: "Currently inspecting",
        });
        continue;
      }
      const hit = scorePair(file, mod, project, pageTitle, pageAuthor, prefixToks);
      if (hit) {
        pairs.push({
          fileIdx: fi,
          modIdx: mi,
          score: hit.score,
          confidence: hit.confidence,
          reason: hit.reason,
        });
      }
    }
  }

  // Greedy 1-to-1 assignment by highest score
  pairs.sort((a, b) => b.score - a.score);
  const assignedFile = new Map<number, Pair>();
  const usedMod = new Set<number>();

  for (const p of pairs) {
    if (assignedFile.has(p.fileIdx) || usedMod.has(p.modIdx)) continue;
    assignedFile.set(p.fileIdx, p);
    usedMod.add(p.modIdx);
  }

  const matches: FamilyFileMatch[] = files.map((file, fi) => {
    const pair = assignedFile.get(fi);
    if (!pair) {
      return { file, status: "missing", score: 0 };
    }
    const localMod = localMods[pair.modIdx];
    const isCurrent = Boolean(currentModKey && localMod.key === currentModKey);
    const isAlreadyLinked =
      localMod.linkedProject === project && localMod.linkedFileId === file.fileId;
    const status: FamilyMatchStatus = isCurrent
      ? "current"
      : isAlreadyLinked
      ? "linked"
      : "unlinked";
    return {
      file,
      status,
      localMod,
      score: pair.score,
      confidence: pair.confidence,
      reason: pair.reason,
    };
  });

  // Sort: current first, then unlinked matches (actionable!), then linked, then missing
  const order: Record<FamilyMatchStatus, number> = {
    current: 0,
    unlinked: 1,
    linked: 2,
    missing: 3,
  };
  matches.sort((a, b) => {
    const d = order[a.status] - order[b.status];
    if (d !== 0) return d;
    if (b.score !== a.score) return b.score - a.score;
    return a.file.name.localeCompare(b.file.name);
  });

  const unlinkedMatches = matches.filter((m) => m.status === "unlinked");
  const missingFiles = matches.filter((m) => m.status === "missing");
  const linkedCount = matches.filter(
    (m) => m.status === "linked" || m.status === "current"
  ).length;
  const inLoadOrderCount = matches.filter((m) => m.status !== "missing").length;

  return {
    matches,
    inLoadOrderCount,
    linkedCount,
    unlinkedMatches,
    missingFiles,
  };
}

/**
 * Builds a clean saved Origin binding a local mod to a specific download file on a mod page.
 */
export function buildOriginForPageFile(params: {
  project: number;
  basePageUrl: string;
  slug?: string;
  file: PageFileOption;
  fallbackVersion?: string | null;
}): Origin {
  const { project, basePageUrl, slug, file, fallbackVersion } = params;
  const cleanBase =
    project > 0
      ? `https://www.nexusmods.com/runescapedragonwilds/mods/${project}`
      : basePageUrl.split("/files")[0].replace(/\/+$/, "");
  return {
    project,
    slug,
    file: file.fileId,
    fileName: file.name || file.fileName,
    fileCategory: file.categoryName,
    version: file.version || fallbackVersion || undefined,
    page:
      project > 0
        ? `${cleanBase}?tab=files&file_id=${file.fileId}`
        : `${cleanBase}/files/${file.fileId}`,
  };
}

/**
 * Extracts shared leading non-noise tokens between two strings (e.g.
 * "StainedGlassWalls" & "StainedGlassWindows" -> ["stained", "glass"]).
 */
function sharedLeadingTokens(a: string, b: string): string[] {
  const ta = tokenize(a).filter((t) => !MATCH_NOISE.has(t));
  const tb = tokenize(b).filter((t) => !MATCH_NOISE.has(t));
  const out: string[] = [];
  const limit = Math.min(ta.length, tb.length);
  for (let i = 0; i < limit; i++) {
    if (ta[i] === tb[i]) out.push(ta[i]);
    else break;
  }
  return out;
}

/**
 * Finds companion folders in the load order that belong to the SAME single mod download
 * (e.g. "Stained Glass | Walls" dropping both `StainedGlassWalls` and `StainedGlassWindows`),
 * so Sync can link them together for clean updates and clean multi-folder uninstalls.
 */
export function findBundledCompanionFolders(params: {
  currentMod: LocalModRef;
  localMods: LocalModRef[];
  project?: number | null;
  fileId?: number | null;
  pageAuthor?: string;
  excludeKeys?: Set<string>;
}): CompanionFolderMatch[] {
  const { currentMod, localMods, project, fileId, pageAuthor, excludeKeys } = params;
  const results: CompanionFolderMatch[] = [];
  const curArchive = currentMod.receiptArchive?.trim().toLowerCase() || "";
  const curAuthor = currentMod.author || pageAuthor;

  for (const other of localMods) {
    if (other.key === currentMod.key) continue;
    if (excludeKeys?.has(other.key)) continue;

    // 1. Already linked to the exact same project + file (or same single-file project)
    if (
      project &&
      other.linkedProject === project &&
      ((fileId && other.linkedFileId === fileId) || (!fileId && !other.linkedFileId))
    ) {
      results.push({
        mod: other,
        status: "bundled",
        reason: fileId ? `Linked to same download (#${fileId})` : "Linked to same mod page",
        score: 200,
      });
      continue;
    }

    // 2. Installed from the exact same archive receipt
    const otherArchive = other.receiptArchive?.trim().toLowerCase() || "";
    if (curArchive && otherArchive && curArchive === otherArchive) {
      results.push({
        mod: other,
        status:
          project && other.linkedProject === project ? "bundled" : "candidate",
        reason: "Installed from the same archive",
        score: 180,
      });
      continue;
    }

    // Never suggest stealing a mod already linked to a different project
    if (project && other.linkedProject && other.linkedProject !== project) {
      continue;
    }

    // 3. Shared distinctive multi-word prefix on folder name or display name
    // e.g. "StainedGlassWalls" & "StainedGlassWindows" -> ["stained", "glass"]
    // or "Stained Glass | Walls" & "Stained Glass | Windows" -> ["stained", "glass"]
    const folderPrefix =
      currentMod.folderName && other.folderName
        ? sharedLeadingTokens(currentMod.folderName, other.folderName)
        : [];
    const namePrefix = sharedLeadingTokens(currentMod.name, other.name);
    const bestPrefix = folderPrefix.length >= namePrefix.length ? folderPrefix : namePrefix;
    const prefixJoined = bestPrefix.join(" ");

    const sameAuthor = Boolean(curAuthor && other.author && authorsMatch(curAuthor, other.author));
    const sameProject = Boolean(project && other.linkedProject === project);

    // Require either:
    //  a) 2+ shared leading tokens (e.g. "stained glass"), OR
    //  b) a distinctive 1-word prefix (>= 3 chars, non-generic — e.g. "dye") corroborated by
    //     same author, same project, exact root match ("Dye" <-> "Dye_Quests"), or explicit
    //     family delimiters ("Dye - ..." / "Dye_..." / "DyeCore")
    const leadTok = bestPrefix[0] || "";
    const leadDistinctive =
      leadTok.length >= 3 && !GENERIC_FAMILY_PREFIX_STOP.has(leadTok) && !MATCH_NOISE.has(leadTok);
    const strongPrefix =
      bestPrefix.length >= 2 &&
      prefixJoined.length >= 6 &&
      bestPrefix.some((t) => !GENERIC_FAMILY_PREFIX_STOP.has(t));
    const curCore = coreTokens(currentMod.name);
    const otherCore = coreTokens(other.name);
    const oneIsExactRoot =
      leadDistinctive &&
      ((curCore.length === 1 && curCore[0] === leadTok) ||
        (otherCore.length === 1 && otherCore[0] === leadTok));
    const bothDelimited =
      leadDistinctive &&
      (hasExplicitFamilyDelimiter(currentMod.name, leadTok) ||
        hasExplicitFamilyDelimiter(currentMod.folderName || "", leadTok)) &&
      (hasExplicitFamilyDelimiter(other.name, leadTok) ||
        hasExplicitFamilyDelimiter(other.folderName || "", leadTok));
    const corroboratedPrefix =
      leadDistinctive &&
      (sameAuthor ||
        sameProject ||
        oneIsExactRoot ||
        bothDelimited);

    if (strongPrefix || corroboratedPrefix) {
      const score =
        (strongPrefix ? 85 : 68) +
        (sameAuthor ? 15 : 0) +
        (sameProject ? 15 : 0) +
        (oneIsExactRoot ? 10 : 0) +
        Math.min(15, bestPrefix.length * 4);
      results.push({
        mod: other,
        status: sameProject && (!fileId || other.linkedFileId === fileId) ? "bundled" : "candidate",
        reason: `Shared folder family “${prefixJoined}”${sameAuthor ? " · same author" : ""}`,
        score,
      });
    }
  }

  results.sort((a, b) => {
    if (a.status !== b.status) return a.status === "bundled" ? -1 : 1;
    return b.score - a.score;
  });
  return results;
}

/**
 * Reverse family lookup: given an unlinked sub-mod (e.g. `Dye_Quests` or `Dye - Dyed Armor`),
 * checks if any sibling in the same mod family is already linked to a master mod page
 * (e.g. `Dye` or `Dye - Core - Stations and Supplies`). Prevents empty "Source not linked"
 * pages for grouped mods that belong to a shared master mod page.
 */
export function findFamilyMasterOrigin(params: {
  currentMod: LocalModRef;
  localMods: LocalModRef[];
}): FamilyMasterResolution | null {
  const { currentMod, localMods } = params;
  const curArchive = currentMod.receiptArchive?.trim().toLowerCase() || "";
  const curCore = coreTokens(currentMod.name);
  const curFolderCore = currentMod.folderName ? coreTokens(currentMod.folderName) : [];

  type Candidate = {
    project: number;
    sibling: LocalModRef;
    sharedPrefix: string;
    reason: string;
    score: number;
  };
  const candidates: Candidate[] = [];

  for (const other of localMods) {
    if (other.key === currentMod.key) continue;
    if (!other.linkedProject) continue;

    // 1. Exact same install archive receipt
    const otherArchive = other.receiptArchive?.trim().toLowerCase() || "";
    if (curArchive && otherArchive && curArchive === otherArchive) {
      candidates.push({
        project: other.linkedProject,
        sibling: other,
        sharedPrefix: currentMod.name,
        reason: `Same archive as “${other.name}”`,
        score: 200,
      });
      continue;
    }

    // 2. Shared leading family tokens on display name or folder name
    const folderPrefix =
      currentMod.folderName && other.folderName
        ? sharedLeadingTokens(currentMod.folderName, other.folderName)
        : [];
    const namePrefix = sharedLeadingTokens(currentMod.name, other.name);
    const bestPrefix = folderPrefix.length >= namePrefix.length ? folderPrefix : namePrefix;
    if (bestPrefix.length === 0) continue;

    const leadTok = bestPrefix[0];
    const prefixJoined = bestPrefix.join(" ");
    const sameAuthor = Boolean(
      currentMod.author && other.author && authorsMatch(currentMod.author, other.author)
    );
    const leadDistinctive =
      leadTok.length >= 3 && !GENERIC_FAMILY_PREFIX_STOP.has(leadTok) && !MATCH_NOISE.has(leadTok);
    const strongMultiWord =
      bestPrefix.length >= 2 &&
      prefixJoined.length >= 6 &&
      bestPrefix.some((t) => !GENERIC_FAMILY_PREFIX_STOP.has(t));

    const otherCore = coreTokens(other.name);
    const otherFolderCore = other.folderName ? coreTokens(other.folderName) : [];
    const otherIsRoot =
      leadDistinctive &&
      ((otherCore.length === 1 && otherCore[0] === leadTok) ||
        (otherFolderCore.length === 1 && otherFolderCore[0] === leadTok));
    const curIsRoot =
      leadDistinctive &&
      ((curCore.length === 1 && curCore[0] === leadTok) ||
        (curFolderCore.length === 1 && curFolderCore[0] === leadTok));

    const curDelimited =
      leadDistinctive &&
      (hasExplicitFamilyDelimiter(currentMod.name, leadTok) ||
        hasExplicitFamilyDelimiter(currentMod.folderName || "", leadTok));
    const otherDelimited =
      leadDistinctive &&
      (hasExplicitFamilyDelimiter(other.name, leadTok) ||
        hasExplicitFamilyDelimiter(other.folderName || "", leadTok));

    const qualified =
      strongMultiWord ||
      (leadDistinctive &&
        ((otherIsRoot && curDelimited) ||
          (curIsRoot && otherDelimited) ||
          (curDelimited && otherDelimited) ||
          (sameAuthor && (leadTok.length >= 3))));

    if (!qualified) continue;

    const otherLooksCore =
      otherIsRoot ||
      other.name.toLowerCase().includes("core") ||
      (other.folderName || "").toLowerCase().includes("core");

    const score =
      (strongMultiWord ? 95 : 75) +
      (otherIsRoot ? 18 : 0) +
      (otherLooksCore ? 8 : 0) +
      (sameAuthor ? 18 : 0) +
      (curDelimited && otherDelimited ? 8 : 0) +
      Math.min(12, bestPrefix.length * 4);

    candidates.push({
      project: other.linkedProject,
      sibling: other,
      sharedPrefix: prefixJoined,
      reason: `Part of “${prefixJoined}” family via “${other.name}”${sameAuthor ? " · same author" : ""}`,
      score,
    });
  }

  if (!candidates.length) return null;

  // Aggregate by project so consensus across multiple siblings boosts confidence
  const byProject = new Map<
    number,
    { best: Candidate; count: number; totalBoost: number }
  >();
  for (const c of candidates) {
    const existing = byProject.get(c.project);
    if (!existing) {
      byProject.set(c.project, { best: c, count: 1, totalBoost: c.score });
    } else {
      existing.count++;
      if (c.score > existing.best.score) existing.best = c;
      existing.totalBoost = existing.best.score + Math.min(25, (existing.count - 1) * 10);
    }
  }

  const ranked = [...byProject.values()].sort((a, b) => b.totalBoost - a.totalBoost);
  const top = ranked[0];
  return {
    project: top.best.project,
    masterMod: top.best.sibling,
    sharedPrefix: top.best.sharedPrefix,
    siblingCount: top.count,
    reason: top.best.reason,
    score: top.totalBoost,
  };
}

/**
 * Identifies the best matching file download inside a master mod page for a single local mod.
 * When `localMods` (siblings) is supplied, runs full 1-to-1 family matching first so sibling
 * submods don't collide on the same download slot.
 */
export function matchSingleModToMasterFiles(params: {
  mod: LocalModRef;
  project: number;
  pageTitle: string;
  pageAuthor?: string;
  files: PageFileOption[];
  localMods?: LocalModRef[];
}): SingleFileMatch | null {
  const { mod, project, pageTitle, pageAuthor, files, localMods } = params;
  if (!files.length) return null;

  // 1. Single-file master page: directly match if there's only 1 active file
  if (files.length === 1) {
    return {
      file: files[0],
      score: 92,
      confidence: "high",
      reason: "Primary download on master mod page",
    };
  }

  // 2. If sibling load order is available, run full 1-to-1 greedy assignment so
  // e.g. Dye Core, Dye_Quests, Dye - Dyed Armor, Dye - Bronze Trim Armor each claim
  // their exact distinct file slot without collisions.
  const pool = localMods && localMods.length > 0
    ? localMods.some((s) => s.key === mod.key)
      ? localMods
      : [mod, ...localMods]
    : [mod];

  const analysis = matchFilesToLoadOrder({
    project,
    pageTitle,
    pageAuthor,
    files,
    localMods: pool,
    currentModKey: mod.key,
    currentFileId: mod.linkedFileId ?? null,
  });

  const found = analysis.matches.find((m) => m.localMod?.key === mod.key);
  if (found) {
    return {
      file: found.file,
      score: found.score,
      confidence: found.confidence || "likely",
      reason: found.reason || "Matched download on master mod page",
    };
  }

  // 3. Direct pair fallback (without sibling competition)
  const prefixToks = pagePrefixTokens(pageTitle);
  let best: SingleFileMatch | null = null;
  for (const file of files) {
    const hit = scorePair(file, mod, project, pageTitle, pageAuthor, prefixToks);
    if (hit && (!best || hit.score > best.score)) {
      best = {
        file,
        score: hit.score,
        confidence: hit.confidence,
        reason: hit.reason,
      };
    }
  }
  return best;
}
