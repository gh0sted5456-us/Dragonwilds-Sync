import { normalizeKey, tokenize } from "./modMatcher.ts";
import {
  findBundledCompanionFolders,
  findFamilyMasterOrigin,
  type LocalModRef,
} from "./modFamilyMatcher.ts";

export interface SmartModInput<T> {
  id: string;
  key: string;
  name: string;
  folderName: string;
  lane: string;
  path?: string;
  enabled?: boolean | null;
  protected?: boolean;
  linked?: boolean;
  master?: boolean;
  author?: string | null;
  version?: string | null;
  project?: number | null;
  fileId?: number | null;
  archiveName?: string | null;
  bundleId?: string | null;
  bundleName?: string | null;
  bundlePeerPaths?: string[];
  hasUpdate?: boolean;
  masterTitle?: string | null;
  raw: T;
}

export type SmartGroupKind = "hybrid" | "family" | "single";

export interface SmartModGroup<T> {
  id: string;
  kind: SmartGroupKind;
  title: string;
  lanes: string[];
  project: number | null;
  author: string | null;
  enabledCount: number;
  totalCount: number;
  hasUpdate: boolean;
  unlinkedCount: number;
  /** Primary representative item (core/root or first member). */
  primary: SmartModInput<T>;
  items: SmartModInput<T>[];
}

function normLaneBucket(lane: string): string {
  const lower = lane.toLowerCase();
  if (lower.startsWith("ue4ss")) return "UE4SS";
  if (lower.startsWith("runeschema")) return "RuneSchema";
  if (lower.includes("pak") || lower.includes("logic")) return "PAK";
  return lane;
}

function normPathKey(p?: string | null): string {
  if (!p) return "";
  return p.replace(/\//g, "\\").replace(/\\+$/, "").toLowerCase();
}

function samePhysicalBundle<T>(a: SmartModInput<T>, b: SmartModInput<T>): boolean {
  if (a.id === b.id) return false;
  if (a.protected || b.protected) return false;

  // 1. Explicit manifest bundleId match (from .sync-file-manifest.json / install_bundles.json)
  if (a.bundleId && b.bundleId && a.bundleId === b.bundleId) {
    return true;
  }

  // 2. Explicit bundlePeers path reference
  const aPath = normPathKey(a.path);
  const bPath = normPathKey(b.path);
  if (aPath && b.bundlePeerPaths?.some((p) => normPathKey(p) === aPath)) return true;
  if (bPath && a.bundlePeerPaths?.some((p) => normPathKey(p) === bPath)) return true;

  // Never pair two items explicitly linked to *different* projects
  if (a.project && b.project && a.project !== b.project) return false;

  const laneA = normLaneBucket(a.lane);
  const laneB = normLaneBucket(b.lane);
  const crossLoader = laneA !== laneB;

  // 3. Same source archive name across loaders (legacy hybrid UE4SS + RuneSchema installs)
  const archA = (a.archiveName || "").trim().toLowerCase();
  const archB = (b.archiveName || "").trim().toLowerCase();
  if (archA && archB && archA === archB && crossLoader) {
    return true;
  }

  // 4. Same exact normalized folder name across UE4SS <-> RuneSchema (e.g. hybrid mod installed before v0.5.78)
  if (crossLoader) {
    const fA = normalizeKey(a.folderName);
    const fB = normalizeKey(b.folderName);
    const nA = normalizeKey(a.name);
    const nB = normalizeKey(b.name);
    if (fA.length >= 4 && fA === fB) return true;
    if (nA.length >= 4 && nA === nB) return true;
  }

  // 5. Same project + exact same fileId across loaders
  if (crossLoader && a.project && b.project === a.project && a.fileId && b.fileId === a.fileId) {
    return true;
  }

  return false;
}

/**
 * Finds all companion parts belonging to the same physical install bundle as `target`
 * (e.g., both the UE4SS and RuneSchema parts of a hybrid mod, or companion folders
 * stamped with the same bundleId) so uninstall removes every part cleanly with zero stranded files.
 */
export function findBundleCompanions<T>(
  target: SmartModInput<T>,
  allItems: SmartModInput<T>[]
): SmartModInput<T>[] {
  const result: SmartModInput<T>[] = [];
  const seen = new Set<string>([target.id]);
  const queue: SmartModInput<T>[] = [target];
  while (queue.length > 0) {
    const cur = queue.shift()!;
    for (const other of allItems) {
      if (seen.has(other.id)) continue;
      if (samePhysicalBundle(cur, other)) {
        seen.add(other.id);
        result.push(other);
        queue.push(other);
      }
    }
  }
  return result;
}

function toLocalRef<T>(item: SmartModInput<T>): LocalModRef {
  return {
    key: item.key,
    name: item.name,
    folderName: item.folderName,
    path: item.path,
    enabled: item.enabled,
    receiptArchive: item.archiveName || undefined,
    author: item.author || undefined,
    version: item.version || null,
    linkedProject: item.project ?? null,
    linkedFileId: item.fileId ?? null,
  };
}

function pickGroupTitle<T>(
  items: SmartModInput<T>[],
  kind: SmartGroupKind
): string {
  // 1. Prefer cached master mod title from Nexus/CurseForge
  for (const it of items) {
    if (it.masterTitle && it.masterTitle.trim()) return it.masterTitle.trim();
  }
  // 2. For hybrid bundles, prefer explicit bundleName (if cleaner than raw archive hash)
  if (kind === "hybrid") {
    const bName = items.find((i) => i.bundleName?.trim())?.bundleName?.trim();
    if (bName && !/-\d+-\d+-\d+/.test(bName)) return bName;
    // Otherwise shortest clean display name among members
    const shortest = [...items].sort((a, b) => a.name.length - b.name.length)[0];
    return shortest.name;
  }
  // 3. Common leading words across members (e.g. "Dye - Core..." + "Dye - Dyed Armor" -> "Dye")
  const tokenLists = items.map((i) => tokenize(i.name));
  if (tokenLists.length >= 2) {
    const common: string[] = [];
    const minLen = Math.min(...tokenLists.map((t) => t.length));
    for (let idx = 0; idx < minLen; idx++) {
      const tok = tokenLists[0][idx];
      if (tokenLists.every((list) => list[idx] === tok)) {
        common.push(tok);
      } else {
        break;
      }
    }
    if (common.length >= 1) {
      // Preserve original casing from first item matching the leading tokens
      const lead = common
        .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
        .join(" ");
      // Check if one member's exact name is that clean root (e.g. "Dye")
      const exactRoot = items.find(
        (i) => i.name.trim().toLowerCase() === lead.toLowerCase()
      );
      return exactRoot ? exactRoot.name.trim() : lead;
    }
  }
  return items[0].name;
}

function pickPrimaryMember<T>(items: SmartModInput<T>[]): SmartModInput<T> {
  const scored = items.map((it, idx) => {
    let score = 0;
    const lower = it.name.toLowerCase();
    if (it.project) score += 20;
    if (lower.includes("core") || lower.includes("main")) score += 15;
    if (normLaneBucket(it.lane) === "RuneSchema") score += 4;
    // Shorter name often indicates root mod (e.g. "Dye" over "Dye_Quests")
    score += Math.max(0, 12 - Math.floor(it.name.length / 4));
    return { it, score, idx };
  });
  scored.sort((a, b) => b.score - a.score || a.idx - b.idx);
  return scored[0].it;
}

/**
 * Builds the consolidated Smart View list, merging:
 *  1) Hybrid cross-loader bundles (UE4SS + RuneSchema + PAK),
 *  2) Mod families sharing a master mod page (directly linked OR inherited via `findFamilyMasterOrigin`),
 *  3) Bundled multi-folder companions sharing a distinctive family prefix + author,
 * while keeping unrelated single mods as clean standalone rows.
 */
export function buildSmartModGroups<T>(
  items: SmartModInput<T>[]
): SmartModGroup<T>[] {
  if (items.length === 0) return [];

  const n = items.length;
  const parent = Array.from({ length: n }, (_, i) => i);
  function find(x: number): number {
    while (parent[x] !== x) {
      parent[x] = parent[parent[x]];
      x = parent[x];
    }
    return x;
  }
  function unite(a: number, b: number) {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) {
      // Keep the earlier index as root to preserve load-order stability
      if (ra < rb) parent[rb] = ra;
      else parent[ra] = rb;
    }
  }

  // Step 1: Resolve effective master project for every item (including inherited family masters)
  const localRefs = items.map(toLocalRef);
  const effectiveProjects: Array<number | null> = items.map((it, idx) => {
    if (it.project) return it.project;
    if (it.protected) return null;
    const inherited = findFamilyMasterOrigin({
      currentMod: localRefs[idx],
      localMods: localRefs,
    });
    return inherited?.project ?? null;
  });

  // Step 2: Merge physical hybrid / cross-loader bundles first
  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      if (samePhysicalBundle(items[i], items[j])) {
        unite(i, j);
      }
    }
  }

  // Step 3: Merge mods sharing the same effective master project (e.g. Dye family, Stained Glass kit)
  const byProject = new Map<number, number>();
  for (let i = 0; i < n; i++) {
    const proj = effectiveProjects[i];
    if (!proj || items[i].protected) continue;
    const firstIdx = byProject.get(proj);
    if (firstIdx === undefined) {
      byProject.set(proj, i);
    } else {
      unite(firstIdx, i);
    }
  }

  // Step 4: Merge unlinked multi-folder companions detected by shared prefix/archive/author
  const refIndexByKey = new Map<string, number>();
  for (let i = 0; i < n; i++) refIndexByKey.set(items[i].key, i);
  for (let i = 0; i < n; i++) {
    if (items[i].protected) continue;
    const companions = findBundledCompanionFolders({
      currentMod: localRefs[i],
      localMods: localRefs,
      project: effectiveProjects[i],
      fileId: items[i].fileId ?? null,
      pageAuthor: items[i].author || undefined,
    });
    for (const c of companions) {
      const j = refIndexByKey.get(c.mod.key);
      if (j === undefined || items[j].protected) continue;
      // Never unite across conflicting linked projects
      const pi = effectiveProjects[i];
      const pj = effectiveProjects[j];
      if (pi && pj && pi !== pj) continue;
      unite(i, j);
    }
  }

  // Collect clusters in first-appearance order
  const clusters = new Map<number, number[]>();
  for (let i = 0; i < n; i++) {
    const r = find(i);
    const list = clusters.get(r);
    if (list) list.push(i);
    else clusters.set(r, [i]);
  }

  const groups: SmartModGroup<T>[] = [];
  for (const indices of clusters.values()) {
    const members = indices.map((i) => items[i]);
    const uniqueLanes = Array.from(new Set(members.map((m) => normLaneBucket(m.lane))));
    const groupProject =
      indices.map((i) => effectiveProjects[i]).find((p): p is number => p != null) ?? null;
    const hasHybridLink =
      members.length > 1 &&
      uniqueLanes.length > 1 &&
      members.some((a, ai) =>
        members.some((b, bi) => ai !== bi && samePhysicalBundle(a, b))
      );

    const kind: SmartGroupKind =
      members.length === 1 ? "single" : hasHybridLink ? "hybrid" : "family";
    const primary = pickPrimaryMember(members);
    // Keep primary first inside multi-member groups, rest in stable load order
    const orderedMembers =
      members.length > 1
        ? [primary, ...members.filter((m) => m.id !== primary.id)]
        : members;

    const author =
      members.find((m) => m.author && m.author.trim())?.author?.trim() ?? null;
    const enabledCount = orderedMembers.filter((m) => m.enabled === true).length;
    const hasUpdate = orderedMembers.some((m) => Boolean(m.hasUpdate));
    const unlinkedCount =
      groupProject != null
        ? orderedMembers.filter((m) => !m.project).length
        : 0;
    const title =
      kind === "single"
        ? orderedMembers[0].name
        : pickGroupTitle(orderedMembers, kind);

    groups.push({
      id:
        kind === "single"
          ? `single:${orderedMembers[0].id}`
          : groupProject
            ? `${kind}:proj:${groupProject}:${orderedMembers[0].id}`
            : `${kind}:${orderedMembers.map((m) => m.id).join("|")}`,
      kind,
      title,
      lanes: uniqueLanes,
      project: groupProject,
      author,
      enabledCount,
      totalCount: orderedMembers.length,
      hasUpdate,
      unlinkedCount,
      primary,
      items: orderedMembers,
    });
  }

  return groups;
}
