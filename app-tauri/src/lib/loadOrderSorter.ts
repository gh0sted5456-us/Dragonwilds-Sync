import { cleanWords, normalizeKey, tokenize } from "./modMatcher.ts";

export interface OnlineRequirementRef {
  name: string;
  url?: string | null;
  notes?: string;
}

export interface LoadOrderNodeInput {
  /** Unique identifier used for reordering (e.g. `path` for installed/server mods, `modId` for staged profile mods). */
  id: string;
  name: string;
  folderName: string;
  lane: string;
  /** Declared mod ID from mod.json / ID.txt / dragonwilds-sync.json (e.g. "JonesysBuildingCore", "DyeCore"). */
  modId?: string | null;
  /** Current 0-based or 1-based position within its loader list. */
  position?: number | null;
  enabled?: boolean | null;
  isMaster?: boolean;
  protected?: boolean;
  /** True when this row can be reordered in its loader list. */
  movable?: boolean;
  project?: number | null;
  /** Local requirements declared in mod.json / ID.txt / dragonwilds-sync.json. */
  localRequires?: string[];
  /** Online requirements cached from Nexus / CurseForge mod page. */
  onlineRequires?: OnlineRequirementRef[];
}

export type DependencyStatus = "fulfilled" | "disabled" | "out_of_order" | "missing";

export interface ResolvedDependency {
  rawName: string;
  status: DependencyStatus;
  targetId?: string;
  targetName?: string;
  targetLane?: string;
  optional?: boolean;
  url?: string | null;
  implicit?: boolean;
  reason?: string;
}

export type LoadOrderTier = "framework" | "primary" | "standard" | "dependent" | "patch";

export interface ModDependencyInfo {
  id: string;
  tier: LoadOrderTier;
  tierRank: number;
  isPrimary: boolean;
  /** Mods / frameworks this mod requires. */
  dependencies: ResolvedDependency[];
  /** Installed mods that require THIS mod (making it a Primary / Main file). */
  dependents: Array<{ id: string; name: string; lane: string; enabled: boolean }>;
  fulfilledCount: number;
  requiredTotal: number;
  missingCount: number;
  disabledCount: number;
  outOfOrderCount: number;
}

export interface LoadOrderMove {
  id: string;
  name: string;
  lane: string;
  fromIndex: number;
  toIndex: number;
  reason: string;
}

export interface LaneSortPlan {
  lane: string;
  beforeIds: string[];
  afterIds: string[];
  changed: boolean;
  moves: LoadOrderMove[];
  cycles: string[][];
}

export interface LoadOrderPrimarySummary {
  id: string;
  name: string;
  lane: string;
  tier: LoadOrderTier;
  enabled: boolean;
  dependents: Array<{ id: string; name: string; lane: string; enabled: boolean }>;
}

export interface LoadOrderDepEntry {
  modId: string;
  modName: string;
  lane: string;
  rawName: string;
  targetId?: string;
  targetName?: string;
  status: DependencyStatus;
  optional: boolean;
  url?: string | null;
  reason?: string;
}

export interface LoadOrderAnalysis {
  byId: Map<string, ModDependencyInfo>;
  lanePlans: LaneSortPlan[];
  totalMoves: number;
  primaryCount: number;
  primaryMods: LoadOrderPrimarySummary[];
  allDeps: LoadOrderDepEntry[];
  fulfilledDeps: number;
  totalDeps: number;
  missingDeps: Array<{ modId: string; modName: string; reqName: string; url?: string | null }>;
  disabledDeps: Array<{ modId: string; modName: string; depId: string; depName: string }>;
  outOfOrderDeps: Array<{ modId: string; modName: string; depId: string; depName: string; lane: string }>;
  cycles: string[][];
}

const FRAMEWORK_ALIASES: Array<{ canonical: string; aliases: string[] }> = [
  { canonical: "UE4SS", aliases: ["ue4ss", "reue4ss", "unrealengine4scriptingsystem", "ue4ssexperimental"] },
  { canonical: "RuneSchema", aliases: ["runeschema", "rsschema", "runeschemacore", "runeschemaloader"] },
  { canonical: "Settings Menu", aliases: ["settingsmenu", "rsdwsettingsmenu", "settingsmenumod", "sm"] },
  { canonical: "Mod Menu", aliases: ["modmenu", "ingamemodmenu", "modmenuingamesettings"] },
  { canonical: "RSSaves", aliases: ["rssaves", "runeschemasaves"] },
  { canonical: "PAKLoader", aliases: ["pakloader", "logicmods", "logicmodloader"] },
  { canonical: "Building Kit", aliases: ["jonesysbuildingcore", "buildingkit", "buildingessentials", "jonesybuildingcore"] },
];

const BUILTIN_RUNTIME_REQS = new Set(["ue4ss", "reue4ss", "runeschema", "pakloader", "logicmods"]);

/** Known Nexus Mods project IDs that correspond to built-in core frameworks. */
const FRAMEWORK_PROJECT_IDS: Record<number, string> = {
  4: "UE4SS", // Steam / Win64 UE4SS
  935: "UE4SS", // Game Pass / WinGDK UE4SS
  570: "RuneSchema",
  939: "Settings Menu",
  548: "Mod Menu",
};

function normLane(lane: string): string {
  const l = lane.toLowerCase();
  if (l.startsWith("ue4ss")) return "UE4SS";
  if (l.startsWith("runeschema")) return "RuneSchema";
  if (l.includes("pak") || l.includes("logic")) return "PAK";
  return lane;
}

function canonicalFramework(raw: string, projectId?: number | null): string | null {
  if (projectId && FRAMEWORK_PROJECT_IDS[projectId]) {
    return FRAMEWORK_PROJECT_IDS[projectId];
  }
  const n = normalizeKey(raw);
  if (!n) return null;
  for (const group of FRAMEWORK_ALIASES) {
    // Exact alias match, or for non-runtime frameworks (e.g. "Building Kit" / "Settings Menu")
    // allow tight prefix/suffix match without mistaking "Dye - RuneSchema Cape" for RuneSchema!
    if (group.aliases.some((a) => a === n)) {
      return group.canonical;
    }
    if (
      group.canonical !== "UE4SS" &&
      group.canonical !== "RuneSchema" &&
      group.canonical !== "PAKLoader" &&
      group.aliases.some((a) => a.length >= 8 && n.includes(a))
    ) {
      return group.canonical;
    }
  }
  return null;
}

/** True if `node` is genuinely the installed runtime/framework represented by `fw`. */
function nodeMatchesFramework(node: LoadOrderNodeInput, fw: string): boolean {
  const lane = normLane(node.lane);
  if (fw === "UE4SS" || fw === "RuneSchema" || fw === "PAKLoader") {
    // A mod living inside RuneSchema/mods (e.g. "Dye - RuneSchema Cape") is NEVER the RuneSchema
    // or UE4SS core framework itself!
    if (lane === "RuneSchema") return false;
    const idNorm = node.modId ? normalizeKey(node.modId) : "";
    const folderNorm = normalizeKey(node.folderName);
    const nameNorm = normalizeKey(node.name);
    const group = FRAMEWORK_ALIASES.find((g) => g.canonical === fw);
    if (!group) return false;
    return group.aliases.some(
      (a) => a === idNorm || a === folderNorm || a === nameNorm
    );
  }
  if (node.project && FRAMEWORK_PROJECT_IDS[node.project] === fw) {
    return true;
  }
  const nodeFw = canonicalFramework(`${node.name} ${node.folderName} ${node.modId || ""}`, node.project);
  return nodeFw === fw;
}

function extractProjectFromUrl(url?: string | null): number | null {
  if (!url) return null;
  const nx = /nexusmods\.com\/[^/]+\/mods\/(\d+)/i.exec(url);
  if (nx) return Number(nx[1]);
  return null;
}

function looksLikePatch(name: string, folderName: string): boolean {
  const combined = `${name} ${folderName}`.toLowerCase();
  return /\b(patch|compat|compatibility|override|tweaks?|rebalance|fix|merger)\b/.test(combined);
}

function looksLikeFramework(item: LoadOrderNodeInput): boolean {
  const combined = `${item.name} ${item.folderName} ${item.modId || ""}`;
  const fw = canonicalFramework(combined);
  if (fw && fw !== "Building Kit") return true;
  const lower = item.lane.toLowerCase();
  return lower.endsWith("_core") || Boolean(item.protected);
}

function looksLikeCoreSubmod(item: LoadOrderNodeInput): boolean {
  const combined = `${item.name} ${item.folderName} ${item.modId || ""}`.toLowerCase();
  return /\b(core|essentials|framework|library|lib|master|base)\b/.test(combined) || Boolean(item.isMaster);
}

function isOptionalNote(notes?: string, rawName?: string): boolean {
  const text = `${notes || ""} ${rawName || ""}`.toLowerCase();
  return /\b(optional|recommended|if using|only needed if|soft dep)\b/.test(text);
}

function matchRequirementToNode(
  reqName: string,
  reqUrl: string | null | undefined,
  nodes: LoadOrderNodeInput[],
  selfNode: LoadOrderNodeInput
): LoadOrderNodeInput | null {
  const reqProject = extractProjectFromUrl(reqUrl);
  const reqNorm = normalizeKey(reqName);
  const reqFw = canonicalFramework(reqName, reqProject);
  const reqTokens = tokenize(reqName).filter((t) => t.length >= 3);
  const isCoreRuntimeReq =
    reqFw === "UE4SS" || reqFw === "RuneSchema" || reqFw === "PAKLoader" || BUILTIN_RUNTIME_REQS.has(reqNorm);

  let best: { node: LoadOrderNodeInput; score: number } | null = null;

  for (const node of nodes) {
    if (node.id === selfNode.id) continue;

    // Never let a core runtime requirement ("UE4SS" / "RuneSchema") accidentally match an ordinary
    // submod that merely has "RuneSchema" in its title (e.g. "Dye - RuneSchema Cape").
    if (isCoreRuntimeReq) {
      if (reqFw && nodeMatchesFramework(node, reqFw)) {
        const score = 130;
        if (!best || score > best.score) best = { node, score };
      }
      continue;
    }

    // Never match a Nexus page requirement back onto a sibling in the exact same Nexus project
    // when selfNode is already the Core/master (prevents artificial same-family cycles).
    if (
      reqProject &&
      selfNode.project &&
      reqProject === selfNode.project &&
      node.project === selfNode.project &&
      looksLikeCoreSubmod(selfNode)
    ) {
      continue;
    }

    // 1. Direct Nexus mod project ID match from requirement URL (prefer Core/Main if multiple submods share project)
    if (reqProject && node.project === reqProject) {
      const bonus = looksLikeCoreSubmod(node) ? 20 : 0;
      const score = 120 + bonus;
      if (!best || score > best.score) best = { node, score };
      continue;
    }

    // 2. Exact modId / folderName / display name match
    const idNorm = node.modId ? normalizeKey(node.modId) : "";
    const folderNorm = normalizeKey(node.folderName);
    const nameNorm = normalizeKey(node.name);
    if (
      reqNorm.length >= 3 &&
      (reqNorm === idNorm || reqNorm === folderNorm || reqNorm === nameNorm)
    ) {
      const score = 115;
      if (!best || score > best.score) best = { node, score };
      continue;
    }

    // 3. Canonical framework / shared-core alias match (e.g. "JonesysBuildingCore" <-> "Building Kit")
    if (reqFw && nodeMatchesFramework(node, reqFw)) {
      const score = 110 + (looksLikeCoreSubmod(node) ? 5 : 0);
      if (!best || score > best.score) best = { node, score };
      continue;
    }

    // 4. Strong token containment (e.g. "Settings Menu" matching "RSDW Settings Menu")
    if (reqNorm.length >= 5) {
      if (
        (idNorm.length >= 5 && (idNorm.includes(reqNorm) || reqNorm.includes(idNorm))) ||
        (nameNorm.length >= 5 && (nameNorm.includes(reqNorm) || reqNorm.includes(nameNorm))) ||
        (folderNorm.length >= 5 && (folderNorm.includes(reqNorm) || reqNorm.includes(folderNorm)))
      ) {
        const score = 88 + (looksLikeCoreSubmod(node) ? 6 : 0);
        if (!best || score > best.score) best = { node, score };
        continue;
      }
    }

    // 5. Multi-token exact subset (all 2+ distinctive requirement tokens present in node name)
    if (reqTokens.length >= 2) {
      const nodeTokens = new Set(tokenize(`${node.name} ${node.folderName} ${node.modId || ""}`));
      if (reqTokens.every((t) => nodeTokens.has(t))) {
        const score = 80 + (looksLikeCoreSubmod(node) ? 6 : 0);
        if (!best || score > best.score) best = { node, score };
      }
    }
  }

  return best?.node ?? null;
}

/** Extracts ONE actual minimal directed cycle inside `remaining` using DFS (never dumps unrelated downstream nodes). */
function findMinimalCycleInRemaining(
  remaining: Set<string>,
  adj: Map<string, Set<string>>
): string[] | null {
  const color = new Map<string, 0 | 1 | 2>(); // 0=unvisited, 1=on-stack, 2=done
  const stack: string[] = [];

  function dfs(u: string): string[] | null {
    color.set(u, 1);
    stack.push(u);
    for (const v of adj.get(u) ?? []) {
      if (!remaining.has(v)) continue;
      const c = color.get(v) ?? 0;
      if (c === 1) {
        const idx = stack.indexOf(v);
        if (idx >= 0) return stack.slice(idx);
      } else if (c === 0) {
        const found = dfs(v);
        if (found) return found;
      }
    }
    stack.pop();
    color.set(u, 2);
    return null;
  }

  for (const id of remaining) {
    if ((color.get(id) ?? 0) === 0) {
      const found = dfs(id);
      if (found) return found;
    }
  }
  return null;
}

/**
 * Analyzes all mods in the load order, resolving bidirectional dependencies
 * (`requires` <-> `requiredBy`), identifying Primary / Main files, detecting
 * missing/disabled/out-of-order dependencies, and computing a LOOT-inspired
 * topological Sort Load Order plan per loader lane.
 */
export function analyzeAndSortLoadOrder(
  nodes: LoadOrderNodeInput[],
  opts?: { hasUe4ssFramework?: boolean; hasRuneSchemaFramework?: boolean }
): LoadOrderAnalysis {
  const byId = new Map<string, ModDependencyInfo>();
  const nodeById = new Map<string, LoadOrderNodeInput>();
  const indexByLane = new Map<string, Map<string, number>>();

  // Dragonwilds: Sync natively provides & updates clean UE4SS builds (NX #935 Game Pass & NX #4 Steam),
  // so UE4SS dependencies are fulfilled automatically unless a caller explicitly passes false.
  const hasUe4ss = opts?.hasUe4ssFramework ?? true;
  const hasRuneSchema =
    opts?.hasRuneSchemaFramework ??
    nodes.some((n) => normLane(n.lane) === "RuneSchema");
  // Locate Settings Menu node (if installed) for the one-way compatibility rule:
  // Settings Menu fulfills Mod Menu requirements, while Mod Menu does NOT fulfill Settings Menu.
  const settingsMenuNode =
    nodes.find((n) => nodeMatchesFramework(n, "Settings Menu")) ?? null;

  // Record original relative indices within each loader lane
  for (const node of nodes) {
    nodeById.set(node.id, node);
    const lane = normLane(node.lane);
    let map = indexByLane.get(lane);
    if (!map) {
      map = new Map();
      indexByLane.set(lane, map);
    }
    map.set(node.id, map.size);
  }

  // Raw dependency map: modId -> ResolvedDependency[]
  const rawDepsByMod = new Map<string, ResolvedDependency[]>();
  const dependentsMap = new Map<string, Array<{ id: string; name: string; lane: string; enabled: boolean }>>();
  // Directed same-lane constraints: prerequisiteId -> Set<dependentId>
  const sameLaneEdges = new Map<string, Map<string, Set<string>>>();

  function addSameLaneEdge(lane: string, prereqId: string, depId: string) {
    if (prereqId === depId) return;
    let laneMap = sameLaneEdges.get(lane);
    if (!laneMap) {
      laneMap = new Map();
      sameLaneEdges.set(lane, laneMap);
    }
    let set = laneMap.get(prereqId);
    if (!set) {
      set = new Set();
      laneMap.set(prereqId, set);
    }
    set.add(depId);
  }

  function recordDependent(targetId: string, dependent: LoadOrderNodeInput) {
    const list = dependentsMap.get(targetId) ?? [];
    if (!list.some((x) => x.id === dependent.id)) {
      list.push({
        id: dependent.id,
        name: dependent.name,
        lane: normLane(dependent.lane),
        enabled: dependent.enabled !== false,
      });
      dependentsMap.set(targetId, list);
    }
  }

  // Pass 1: Resolve explicit local + cached online requirements for every node
  for (const node of nodes) {
    const lane = normLane(node.lane);
    const seenReq = new Set<string>();
    const combined: Array<{ name: string; url?: string | null; optional: boolean }> = [];

    for (const r of node.localRequires ?? []) {
      const clean = r.trim();
      const k = normalizeKey(clean);
      if (!k || seenReq.has(k)) continue;
      seenReq.add(k);
      combined.push({ name: clean, optional: isOptionalNote(undefined, clean) });
    }
    for (const r of node.onlineRequires ?? []) {
      const clean = (r.name || "").trim();
      const k = normalizeKey(clean);
      if (!k || seenReq.has(k)) continue;
      seenReq.add(k);
      combined.push({
        name: clean,
        url: r.url,
        optional: isOptionalNote(r.notes, clean),
      });
    }

    const resolvedList: ResolvedDependency[] = [];
    const matchedTargetIds = new Set<string>();

    for (const req of combined) {
      const target = matchRequirementToNode(req.name, req.url, nodes, node);
      if (target) {
        if (matchedTargetIds.has(target.id)) continue;
        matchedTargetIds.add(target.id);
        const targetLane = normLane(target.lane);
        const sameLane = targetLane === lane;
        const laneIndices = indexByLane.get(lane);
        const myIdx = laneIndices?.get(node.id) ?? 0;
        const targetIdx = laneIndices?.get(target.id) ?? 0;
        const isTargetEnabled = target.enabled !== false;
        const isOutOfOrder = sameLane && isTargetEnabled && targetIdx > myIdx;

        let status: DependencyStatus = "fulfilled";
        let reason = `Loaded via ${target.name}`;
        if (!isTargetEnabled) {
          status = "disabled";
          reason = `${target.name} is installed but disabled`;
        } else if (isOutOfOrder) {
          status = "out_of_order";
          reason = `${target.name} currently loads after ${node.name}`;
        }

        resolvedList.push({
          rawName: req.name,
          status,
          targetId: target.id,
          targetName: target.name,
          targetLane,
          optional: req.optional,
          url: req.url,
          reason,
        });
        recordDependent(target.id, node);
        if (sameLane) {
          addSameLaneEdge(lane, target.id, node.id);
        }
        continue;
      }

      // Check if requirement refers to an active built-in runtime (UE4SS / RuneSchema / PAKLoader)
      // OR one-way Settings Menu -> Mod Menu compatibility!
      const reqProject = extractProjectFromUrl(req.url);
      const reqNorm = normalizeKey(req.name);
      const reqFw = canonicalFramework(req.name, reqProject);

      // One-way superset: Settings Menu fulfills Mod Menu requirements (NOT vice-versa!)
      if (reqFw === "Mod Menu" && settingsMenuNode && settingsMenuNode.id !== node.id) {
        const smLane = normLane(settingsMenuNode.lane);
        const sameLane = smLane === lane;
        const laneIndices = indexByLane.get(lane);
        const myIdx = laneIndices?.get(node.id) ?? 0;
        const smIdx = laneIndices?.get(settingsMenuNode.id) ?? 0;
        const smEnabled = settingsMenuNode.enabled !== false;
        const isOutOfOrder = sameLane && smEnabled && smIdx > myIdx;
        let status: DependencyStatus = "fulfilled";
        let reason = "Fulfilled by Settings Menu (satisfies Mod Menu requirements)";
        if (!smEnabled) {
          status = "disabled";
          reason = "Settings Menu (fulfills Mod Menu) is installed but disabled";
        } else if (isOutOfOrder) {
          status = "out_of_order";
          reason = `Settings Menu (fulfills Mod Menu) loads after ${node.name}`;
        }
        resolvedList.push({
          rawName: req.name,
          status,
          targetId: settingsMenuNode.id,
          targetName: `${settingsMenuNode.name} (fulfills Mod Menu)`,
          targetLane: smLane,
          optional: req.optional,
          url: req.url,
          reason,
        });
        recordDependent(settingsMenuNode.id, node);
        if (sameLane) {
          addSameLaneEdge(lane, settingsMenuNode.id, node.id);
        }
        continue;
      }

      const runtimeSatisfied =
        ((reqFw === "UE4SS" || reqNorm === "ue4ss" || reqNorm === "reue4ss") && hasUe4ss) ||
        ((reqFw === "RuneSchema" || reqNorm === "runeschema") && hasRuneSchema) ||
        (BUILTIN_RUNTIME_REQS.has(reqNorm) && (hasUe4ss || hasRuneSchema));

      if (runtimeSatisfied) {
        const isUe4ssReq =
          reqFw === "UE4SS" || reqNorm === "ue4ss" || reqNorm === "reue4ss" || reqProject === 4 || reqProject === 935;
        resolvedList.push({
          rawName: req.name,
          status: "fulfilled",
          targetName: isUe4ssReq ? "UE4SS (Built into Sync)" : reqFw || req.name,
          optional: req.optional,
          url: req.url,
          reason: isUe4ssReq
            ? "Provided automatically by Dragonwilds: Sync (NX #935 / #4)"
            : "Active core runtime",
        });
      } else {
        resolvedList.push({
          rawName: req.name,
          status: "missing",
          optional: req.optional,
          url: req.url,
          reason: req.optional ? "Optional mod not installed" : "Required mod not found in load order",
        });
      }
    }

    rawDepsByMod.set(node.id, resolvedList);
  }

  // Pass 2: Implicit family Core -> Submod relationships (e.g. "Dye - Core - Stations and Supplies"
  // must load before "Dye - Dyed Armor" & "Dye_Quests" in the same loader even if mod.json omitted requires!)
  const byProjectAndLane = new Map<string, LoadOrderNodeInput[]>();
  for (const node of nodes) {
    if (!node.project) continue;
    const bucketKey = `${normLane(node.lane)}:${node.project}`;
    const list = byProjectAndLane.get(bucketKey) ?? [];
    list.push(node);
    byProjectAndLane.set(bucketKey, list);
  }
  for (const group of byProjectAndLane.values()) {
    if (group.length < 2) continue;
    const coreCandidates = group.filter(
      (n) =>
        looksLikeCoreSubmod(n) ||
        cleanWords(n.name).split(/\s+/).length === 1
    );
    if (coreCandidates.length !== 1) continue;
    const core = coreCandidates[0];
    const lane = normLane(core.lane);
    const laneIndices = indexByLane.get(lane);
    const coreIdx = laneIndices?.get(core.id) ?? 0;

    for (const sub of group) {
      if (sub.id === core.id) continue;
      const deps = rawDepsByMod.get(sub.id) ?? [];
      if (deps.some((d) => d.targetId === core.id)) continue;
      const subIdx = laneIndices?.get(sub.id) ?? 0;
      const coreEnabled = core.enabled !== false;
      const outOfOrder = coreEnabled && coreIdx > subIdx;
      deps.push({
        rawName: core.name,
        status: !coreEnabled ? "disabled" : outOfOrder ? "out_of_order" : "fulfilled",
        targetId: core.id,
        targetName: core.name,
        targetLane: lane,
        implicit: true,
        reason: !coreEnabled
          ? `Family core “${core.name}” is disabled`
          : outOfOrder
            ? `Family core “${core.name}” loads after ${sub.name}`
            : `Family core “${core.name}”`,
      });
      rawDepsByMod.set(sub.id, deps);
      recordDependent(core.id, sub);
      addSameLaneEdge(lane, core.id, sub.id);
    }
  }

  // Pass 3: Compute tier & summary stats per mod
  let primaryCount = 0;
  const primaryMods: LoadOrderPrimarySummary[] = [];
  const allDeps: LoadOrderDepEntry[] = [];
  let fulfilledDeps = 0;
  let totalDeps = 0;
  const missingDeps: LoadOrderAnalysis["missingDeps"] = [];
  const disabledDeps: LoadOrderAnalysis["disabledDeps"] = [];
  const outOfOrderDeps: LoadOrderAnalysis["outOfOrderDeps"] = [];

  for (const node of nodes) {
    const deps = rawDepsByMod.get(node.id) ?? [];
    const dependents = dependentsMap.get(node.id) ?? [];
    const requiredOnly = deps.filter((d) => !d.optional);
    const fulfilledCount = requiredOnly.filter((d) => d.status === "fulfilled").length;
    const missingCount = requiredOnly.filter((d) => d.status === "missing").length;
    const disabledCount = requiredOnly.filter((d) => d.status === "disabled").length;
    const outOfOrderCount = requiredOnly.filter((d) => d.status === "out_of_order").length;

    totalDeps += requiredOnly.length;
    fulfilledDeps += fulfilledCount;

    for (const d of deps) {
      allDeps.push({
        modId: node.id,
        modName: node.name,
        lane: normLane(node.lane),
        rawName: d.rawName,
        targetId: d.targetId,
        targetName: d.targetName,
        status: d.status,
        optional: Boolean(d.optional),
        url: d.url,
        reason: d.reason,
      });
    }

    for (const d of requiredOnly) {
      if (d.status === "missing") {
        missingDeps.push({ modId: node.id, modName: node.name, reqName: d.rawName, url: d.url });
      } else if (d.status === "disabled" && d.targetId && d.targetName) {
        disabledDeps.push({
          modId: node.id,
          modName: node.name,
          depId: d.targetId,
          depName: d.targetName,
        });
      } else if (d.status === "out_of_order" && d.targetId && d.targetName) {
        outOfOrderDeps.push({
          modId: node.id,
          modName: node.name,
          depId: d.targetId,
          depName: d.targetName,
          lane: normLane(node.lane),
        });
      }
    }

    const isFw = looksLikeFramework(node);
    const isPatch = looksLikePatch(node.name, node.folderName);
    const isPrimary = Boolean(
      isFw || node.isMaster || dependents.length > 0 || looksLikeCoreSubmod(node)
    );

    let tier: LoadOrderTier;
    let tierRank: number;
    if (isFw) {
      tier = "framework";
      tierRank = 0;
    } else if (isPrimary) {
      tier = "primary";
      tierRank = 1;
    } else if (isPatch) {
      tier = "patch";
      tierRank = 4;
    } else if (requiredOnly.some((d) => d.targetId)) {
      tier = "dependent";
      tierRank = 3;
    } else {
      tier = "standard";
      tierRank = 2;
    }

    if (isPrimary) {
      primaryCount++;
      primaryMods.push({
        id: node.id,
        name: node.name,
        lane: normLane(node.lane),
        tier,
        enabled: node.enabled !== false,
        dependents,
      });
    }

    byId.set(node.id, {
      id: node.id,
      tier,
      tierRank,
      isPrimary,
      dependencies: deps,
      dependents,
      fulfilledCount,
      requiredTotal: requiredOnly.length,
      missingCount,
      disabledCount,
      outOfOrderCount,
    });
  }

  // Pass 4: LOOT-style Priority-Queue Kahn Topological Sort per loader lane
  const lanesSeen = Array.from(new Set(nodes.map((n) => normLane(n.lane))));
  const lanePlans: LaneSortPlan[] = [];
  const allCycles: string[][] = [];

  for (const lane of lanesSeen) {
    const laneNodes = nodes.filter(
      (n) => normLane(n.lane) === lane && n.movable !== false && !n.protected
    );
    if (laneNodes.length < 2) {
      lanePlans.push({
        lane,
        beforeIds: laneNodes.map((n) => n.id),
        afterIds: laneNodes.map((n) => n.id),
        changed: false,
        moves: [],
        cycles: [],
      });
      continue;
    }

    const movableSet = new Set(laneNodes.map((n) => n.id));
    const origIndex = new Map<string, number>();
    laneNodes.forEach((n, idx) => origIndex.set(n.id, idx));

    // Build adjacency & in-degree restricted to movable nodes in this lane
    const adj = new Map<string, Set<string>>();
    const inDeg = new Map<string, number>();
    for (const n of laneNodes) {
      adj.set(n.id, new Set());
      inDeg.set(n.id, 0);
    }

    const edges = sameLaneEdges.get(lane);
    if (edges) {
      for (const [u, vs] of edges.entries()) {
        if (!movableSet.has(u)) continue;
        for (const v of vs) {
          if (!movableSet.has(v) || u === v) continue;
          if (!adj.get(u)!.has(v)) {
            adj.get(u)!.add(v);
            inDeg.set(v, (inDeg.get(v) ?? 0) + 1);
          }
        }
      }
    }

    // Priority comparator (LOOT-style):
    // 1) Tier rank (framework < primary < standard < dependent < patch)
    // 2) For primaries: more dependents first
    // 3) Original load-order index (preserves user ordering when no rule forces a change!)
    const compareReady = (aId: string, bId: string): number => {
      const ia = byId.get(aId)!;
      const ib = byId.get(bId)!;
      if (ia.tierRank !== ib.tierRank) return ia.tierRank - ib.tierRank;
      if (ia.isPrimary && ib.isPrimary && ia.dependents.length !== ib.dependents.length) {
        return ib.dependents.length - ia.dependents.length;
      }
      return (origIndex.get(aId) ?? 0) - (origIndex.get(bId) ?? 0);
    };

    const sorted: string[] = [];
    const remaining = new Set(laneNodes.map((n) => n.id));
    const laneCycles: string[][] = [];

    while (remaining.size > 0) {
      const ready = [...remaining].filter((id) => (inDeg.get(id) ?? 0) === 0);
      if (ready.length > 0) {
        ready.sort(compareReady);
        const pick = ready[0];
        sorted.push(pick);
        remaining.delete(pick);
        for (const next of adj.get(pick) ?? []) {
          inDeg.set(next, Math.max(0, (inDeg.get(next) ?? 0) - 1));
        }
      } else {
        // Real cycle detected! Extract ONLY the minimal directed cycle (never dump unrelated downstream nodes)
        const minimal = findMinimalCycleInRemaining(remaining, adj);
        const cycleIds = (minimal && minimal.length >= 2 ? minimal : [...remaining]).sort(compareReady);
        laneCycles.push(cycleIds.map((id) => nodeById.get(id)?.name || id));
        const pick = cycleIds[0];
        sorted.push(pick);
        remaining.delete(pick);
        for (const next of adj.get(pick) ?? []) {
          inDeg.set(next, Math.max(0, (inDeg.get(next) ?? 0) - 1));
        }
      }
    }

    const beforeIds = laneNodes.map((n) => n.id);
    const changed = beforeIds.some((id, i) => sorted[i] !== id);
    const moves: LoadOrderMove[] = [];

    if (changed) {
      sorted.forEach((id, newIdx) => {
        const oldIdx = origIndex.get(id) ?? newIdx;
        if (oldIdx === newIdx) return;
        const info = byId.get(id)!;
        const node = nodeById.get(id)!;
        let reason = "Sorted by load-order tier";
        if (info.tier === "framework") {
          reason = "Core framework loads first";
        } else if (info.dependents.length > 0) {
          reason = `Primary · required by ${info.dependents.length} mod${info.dependents.length === 1 ? "" : "s"}`;
        } else if (info.isPrimary) {
          reason = "Primary / Core master file loads first";
        } else if (info.tier === "patch") {
          reason = "Compatibility patch / override loads last";
        } else {
          const sameLaneDeps = info.dependencies.filter(
            (d) => d.targetId && d.targetLane === lane
          );
          if (sameLaneDeps.length > 0) {
            const depNames = sameLaneDeps
              .slice(0, 2)
              .map((d) => d.targetName || d.rawName)
              .join(", ");
            reason = `Loads after ${depNames}`;
          }
        }
        moves.push({
          id,
          name: node.name,
          lane,
          fromIndex: oldIdx,
          toIndex: newIdx,
          reason,
        });
      });
    }

    allCycles.push(...laneCycles);
    lanePlans.push({
      lane,
      beforeIds,
      afterIds: sorted,
      changed,
      moves,
      cycles: laneCycles,
    });
  }

  const totalMoves = lanePlans.reduce((sum, p) => sum + p.moves.length, 0);

  primaryMods.sort((a, b) => b.dependents.length - a.dependents.length || a.name.localeCompare(b.name));

  return {
    byId,
    lanePlans,
    totalMoves,
    primaryCount,
    primaryMods,
    allDeps,
    fulfilledDeps,
    totalDeps,
    missingDeps,
    disabledDeps,
    outOfOrderDeps,
    cycles: allCycles,
  };
}
