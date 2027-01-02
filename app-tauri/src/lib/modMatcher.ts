import type { Origin } from "./modOrigins";

export interface MatchClues {
  name: string;
  folderName?: string;
  modId?: string;
  lane?: string;
  author?: string;
  inferredAuthor?: string;
  authorAliases: string[];
  queryChips: string[];
}

export interface MatchCandidate {
  origin: Origin;
  title: string;
  author?: string;
  version?: string;
  fromLoadOrder?: boolean;
  fromAuthorCatalog?: boolean;
  category?: string;
  tags?: string[];
}

export interface RankedMatch extends MatchCandidate {
  score: number;
  confidence: "high" | "likely" | "possible";
  reasons: string[];
}

export const MATCH_NOISE = new Set([
  "runeschema",
  "ue4ss",
  "pak",
  "mod",
  "mods",
  "core",
  "optional",
  "misc",
  "miscellaneous",
  "addon",
  "add",
  "patch",
  "submod",
  "main",
  "file",
  "pack",
  "bundle",
  "v1",
  "v2",
  "v3",
]);

const AUTHOR_ALIAS_GROUPS: string[][] = [
  ["jonesing4space", "j4s", "jonesy", "jonesys", "jonesy4space"],
  ["runeschema", "runeschemacommunity", "rscommunity"],
  ["gh0sted5456", "gh0sted5456us", "ghosted5456"],
];

export function cleanWords(s: string): string {
  return s
    .replace(/\.pak(?:\.disabled)?$/i, "")
    .replace(/_P$/i, "")
    .replace(/\bv?\d+(?:[._-]\d+)+\b/gi, " ")
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .replace(/[_-]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function normalizeKey(s: string): string {
  return cleanWords(s)
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]/gu, "");
}

export function tokenize(s: string): string[] {
  return cleanWords(s)
    .toLowerCase()
    .split(/\s+/)
    .filter((w) => w.length >= 2);
}

export function expandAuthorAliases(author?: string | null): string[] {
  const raw = (author || "").trim();
  if (!raw) return [];
  const norm = normalizeKey(raw);
  const out = new Set<string>([norm]);
  for (const group of AUTHOR_ALIAS_GROUPS) {
    if (group.some((alias) => alias === norm || norm.includes(alias) || alias.includes(norm))) {
      for (const alias of group) out.add(alias);
    }
  }
  return [...out];
}

export function canonicalAuthorQuery(author?: string | null): string {
  const raw = (author || "").trim();
  if (!raw) return "";
  const norm = normalizeKey(raw);
  if (AUTHOR_ALIAS_GROUPS[0].includes(norm)) return "Jonesing4Space";
  return raw;
}

export function authorsMatch(a?: string | null, b?: string | null): boolean {
  if (!a || !b) return false;
  const na = normalizeKey(a);
  const nb = normalizeKey(b);
  if (!na || !nb) return false;
  if (na === nb) return true;
  if (na.length >= 4 && nb.length >= 4 && (na.includes(nb) || nb.includes(na))) {
    return true;
  }
  const aliasesA = expandAuthorAliases(a);
  const aliasesB = new Set(expandAuthorAliases(b));
  return aliasesA.some((x) => aliasesB.has(x));
}

function inferAuthorFromName(name: string, folderName?: string): string | undefined {
  const combined = `${name} ${folderName || ""}`;
  // Explicit "by <Author>" inside folder or mod name
  const byMatch = combined.match(/\bby[\s:_-]+([A-Za-z0-9][A-Za-z0-9_ -]{1,28}?)(?:\s*[-|(\[]|$)/i);
  if (byMatch?.[1]) {
    const candidate = byMatch[1].trim();
    if (candidate.length >= 2 && !MATCH_NOISE.has(candidate.toLowerCase())) {
      return canonicalAuthorQuery(candidate);
    }
  }
  // Known prefix signatures (e.g., J4S_..., Jonesys..., Jonesing4Space...)
  const tokens = tokenize(combined);
  if (tokens.some((t) => ["j4s", "jonesy", "jonesys", "jonesing4space"].includes(t))) {
    return "Jonesing4Space";
  }
  if (/^j4s[\s_-]/i.test(name) || /^jonesy/i.test(name) || (folderName && /^j4s[\s_-]|^jonesy/i.test(folderName))) {
    return "Jonesing4Space";
  }
  return undefined;
}

export function extractMatchClues(
  row: {
    name: string;
    folderName?: string;
    lane?: string;
    identity?: { author?: string | null; modId?: string | null; name?: string | null } | null;
  },
  linkedSiblings: MatchCandidate[] = []
): MatchClues {
  const explicitAuthor = row.identity?.author?.trim() || undefined;
  let inferredAuthor = explicitAuthor
    ? canonicalAuthorQuery(explicitAuthor)
    : inferAuthorFromName(row.name, row.folderName);

  const rowCoreTokens = tokenize(row.name).filter((t) => !MATCH_NOISE.has(t));
  // If no author was found on disk, infer from already-linked siblings sharing a prefix or core tokens
  if (!inferredAuthor && linkedSiblings.length > 0 && rowCoreTokens.length > 0) {
    const firstSeg = row.name
      .replace(/\.pak(?:\.disabled)?$/i, "")
      .split(/\s*[-:|/]\s*/)[0]
      ?.trim()
      .toLowerCase();
    for (const sib of linkedSiblings) {
      if (!sib.author) continue;
      const sibTokens = tokenize(sib.title);
      const sharedPrefix =
        firstSeg &&
        firstSeg.length >= 3 &&
        !MATCH_NOISE.has(firstSeg) &&
        sib.title.toLowerCase().startsWith(firstSeg);
      const overlap = rowCoreTokens.filter((t) =>
        sibTokens.some((st) => st === t || (t.length >= 4 && st.includes(t)))
      ).length;
      if (sharedPrefix || overlap >= 2) {
        inferredAuthor = canonicalAuthorQuery(sib.author);
        break;
      }
    }
  }

  const queryChips: string[] = [];
  const addChip = (v?: string | null) => {
    const clean = (v || "").trim();
    if (
      clean.length >= 2 &&
      !queryChips.some((c) => c.toLowerCase() === clean.toLowerCase())
    ) {
      queryChips.push(clean);
    }
  };

  addChip(cleanWords(row.name));
  const segments = row.name
    .replace(/\.pak(?:\.disabled)?$/i, "")
    .split(/\s*[-:|/]\s*/)
    .map((s) => cleanWords(s))
    .filter((s) => s.length >= 2);
  if (segments.length > 1) {
    addChip(segments[0]);
    addChip(segments[segments.length - 1]);
    addChip(segments.slice(0, 2).join(" "));
  }
  const meaningful = rowCoreTokens;
  if (meaningful.length >= 1) {
    addChip(meaningful.join(" "));
    if (meaningful.length >= 2) addChip(meaningful.slice(0, 2).join(" "));
    if (meaningful[0].length >= 3) addChip(meaningful[0]);
  }
  if (row.folderName && normalizeKey(row.folderName) !== normalizeKey(row.name)) {
    addChip(cleanWords(row.folderName));
  }
  if (row.identity?.name && normalizeKey(row.identity.name) !== normalizeKey(row.name)) {
    addChip(cleanWords(row.identity.name));
  }

  return {
    name: row.name,
    folderName: row.folderName,
    modId: row.identity?.modId || undefined,
    lane: row.lane,
    author: explicitAuthor,
    inferredAuthor,
    authorAliases: expandAuthorAliases(inferredAuthor || explicitAuthor),
    queryChips: queryChips.slice(0, 6),
  };
}

export function rankMatches(
  hits: MatchCandidate[],
  query: string,
  clues: MatchClues,
  authorFilter?: string
): RankedMatch[] {
  const key = normalizeKey(query);
  const rawKey = normalizeKey(clues.name);
  const folderKey = clues.folderName ? normalizeKey(clues.folderName) : "";
  const idKey = clues.modId ? normalizeKey(clues.modId) : "";
  const coreTokens = tokenize(clues.name + " " + query).filter(
    (t) => !MATCH_NOISE.has(t)
  );
  const uniqueCore = [...new Set(coreTokens)];
  const targetAuthor = (authorFilter || clues.inferredAuthor || clues.author || "").trim();

  const laneHint =
    clues.lane === "ue4ss_mod" || clues.lane === "ue4ss_core"
      ? "ue4ss"
      : clues.lane === "runeschema_mod" || clues.lane === "runeschema_core"
        ? "runeschema"
        : clues.lane === "vanilla_pak"
          ? "pak"
          : "";

  // Deduplicate by base page URL while preserving strongest flags (fromLoadOrder / fromAuthorCatalog)
  const dedup = new Map<string, MatchCandidate>();
  for (const h of hits) {
    const basePage = h.origin.page.split("?")[0].split("/files")[0];
    const prev = dedup.get(basePage);
    if (!prev) {
      dedup.set(basePage, { ...h });
    } else {
      dedup.set(basePage, {
        ...prev,
        author: prev.author || h.author,
        version: prev.version || h.version,
        category: prev.category || h.category,
        tags: prev.tags?.length ? prev.tags : h.tags,
        fromLoadOrder: Boolean(prev.fromLoadOrder || h.fromLoadOrder),
        fromAuthorCatalog: Boolean(prev.fromAuthorCatalog || h.fromAuthorCatalog),
      });
    }
  }

  const scored: RankedMatch[] = [];
  for (const hit of dedup.values()) {
    let score = 0;
    const reasons: string[] = [];
    const titleKey = normalizeKey(hit.title);
    const hayTokens = tokenize(
      `${hit.title} ${hit.author || ""} ${hit.category || ""} ${(hit.tags || []).join(" ")}`
    );

    // 1. Title similarity
    if (titleKey && (titleKey === rawKey || titleKey === key)) {
      score += 18;
      reasons.push("Exact title");
    } else if (
      titleKey &&
      ((key.length >= 4 && (titleKey.startsWith(key) || key.startsWith(titleKey))) ||
        (rawKey.length >= 4 && (titleKey.startsWith(rawKey) || rawKey.startsWith(titleKey))))
    ) {
      score += 11;
      reasons.push("Title match");
    } else if (
      titleKey &&
      ((key.length >= 4 && (titleKey.includes(key) || key.includes(titleKey))) ||
        (rawKey.length >= 4 && (titleKey.includes(rawKey) || rawKey.includes(titleKey))))
    ) {
      score += 7;
      reasons.push("Partial title");
    }

    // 2. Folder / Mod ID match
    if (
      (folderKey.length >= 4 &&
        folderKey !== rawKey &&
        (titleKey.includes(folderKey) || folderKey.includes(titleKey))) ||
      (idKey.length >= 4 &&
        idKey !== rawKey &&
        (titleKey.includes(idKey) || idKey.includes(titleKey)))
    ) {
      score += 6;
      reasons.push("Folder / ID match");
    }

    // 3. Token overlap
    let tokenMatches = 0;
    for (const tok of uniqueCore) {
      if (hayTokens.some((h) => h === tok)) {
        score += 3.5;
        tokenMatches++;
      } else if (tok.length >= 4 && hayTokens.some((h) => h.includes(tok) || tok.includes(h))) {
        score += 1.5;
        tokenMatches++;
      }
    }

    // 4. Author matching (explicit, inferred, alias, or user-entered filter)
    const authorHit = Boolean(targetAuthor && authorsMatch(hit.author, targetAuthor));
    if (authorHit) {
      score += 14;
      reasons.push("Author match");
    }
    if (hit.fromAuthorCatalog) {
      score += 5;
      if (!authorHit) reasons.push("Author's catalog");
    }

    // 5. Load order sibling page (great for Dye / multi-file submods)
    if (hit.fromLoadOrder) {
      score += tokenMatches > 0 || authorHit ? 16 : 6;
      reasons.push("Shared page in load order");
    }

    // 6. Loader compatibility hint
    if (
      laneHint &&
      (hayTokens.includes(laneHint) ||
        hit.title.toLowerCase().includes(laneHint) ||
        (hit.tags || []).some((t) => t.toLowerCase().includes(laneHint)))
    ) {
      score += 2.5;
      reasons.push(laneHint.toUpperCase() + " match");
    }

    const confidence: RankedMatch["confidence"] =
      score >= 22 ? "high" : score >= 12 ? "likely" : "possible";

    scored.push({
      ...hit,
      score,
      confidence,
      reasons: reasons.slice(0, 4),
    });
  }

  return scored.sort((a, b) => b.score - a.score);
}
