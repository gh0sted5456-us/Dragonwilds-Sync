import type { CrashReport } from "../types";

export interface ParsedGameAsset {
  /** Full Unreal package/object path, e.g. /Game/Mods/Mounts/.../DA_Mount_Farmstead_CowZombie */
  path: string;
  /** Short asset name, e.g. DA_Mount_Farmstead_CowZombie */
  assetName: string;
  /** Human-readable Unreal asset class/type inferred from prefix or className */
  assetType: string;
  /** Whether this path belongs to a mod mount or vanilla/engine content */
  origin: "mod" | "vanilla" | "engine" | "script";
  /** Extracted mod mount/namespace when origin === "mod", e.g. "Mounts" or "ColorsOfMoney" */
  modNamespace?: string;
  /** Owning PAK or matched mod name when resolvable */
  ownerHint?: string;
  /** Extra detail like class name or byte mismatch */
  detail?: string;
  /** True for the primary faulting asset (e.g. ObjectSerializationError target) */
  isPrimary: boolean;
}

export type SourceCategory = "mod" | "vanilla" | "loader" | "driver" | "system";

export interface RankedCrashSource {
  id: string;
  name: string;
  category: SourceCategory;
  /** 0–100 evidence-weighted certainty score */
  certainty: number;
  confidenceLabel: "Very High" | "Likely" | "Possible" | "Low";
  /** Observable evidence signals backing this score */
  reasons: string[];
  /** Optional linked mod ID for quick actions */
  modId?: string | null;
  /** Optional related asset or PAK name */
  assetOrPak?: string;
}

export interface CrashAttributionResult {
  assets: ParsedGameAsset[];
  sources: RankedCrashSource[];
}

function inferAssetType(assetName: string, className?: string | null): string {
  if (className?.trim()) return className.trim();
  const base = assetName.split(".")[0];
  const upper = base.toUpperCase();
  if (upper.startsWith("BP_") || upper.endsWith("_C")) return "Blueprint";
  if (upper.startsWith("WBP_") || upper.startsWith("UI_") || upper.startsWith("HUD_")) return "Widget / UI";
  if (upper.startsWith("DA_")) return "Data Asset";
  if (upper.startsWith("DT_")) return "Data Table";
  if (upper.startsWith("ITEM_")) return "Item Data";
  if (upper.startsWith("SM_")) return "Static Mesh";
  if (upper.startsWith("SKM_") || upper.startsWith("SK_")) return "Skeletal Mesh";
  if (upper.startsWith("MI_")) return "Material Instance";
  if (upper.startsWith("M_")) return "Material";
  if (upper.startsWith("T_")) return "Texture";
  if (upper.startsWith("AM_") || upper.startsWith("ABP_") || upper.startsWith("ANIM_")) return "Animation";
  if (upper.startsWith("SFX_") || upper.startsWith("SC_") || upper.startsWith("SW_")) return "Audio";
  if (upper.startsWith("NS_") || upper.startsWith("VFX_") || upper.startsWith("P_")) return "VFX / Niagara";
  if (upper.startsWith("GA_") || upper.startsWith("GE_")) return "Gameplay Ability";
  if (upper.startsWith("L_") || upper.startsWith("MAP_") || upper.startsWith("LVL_")) return "Level / Map";
  return "Unreal Asset";
}

function classifyUnrealPath(rawPath: string): {
  origin: ParsedGameAsset["origin"];
  modNamespace?: string;
} {
  const clean = rawPath.trim();
  const modsMatch = /^\/Game\/Mods\/([^/]+)/i.exec(clean);
  if (modsMatch) {
    return { origin: "mod", modNamespace: modsMatch[1] };
  }
  if (/^\/Game\//i.test(clean)) {
    return { origin: "vanilla" };
  }
  if (/^\/Engine\//i.test(clean)) {
    return { origin: "engine" };
  }
  if (/^\/Script\//i.test(clean)) {
    const modScript = /^\/Script\/([^/.]+)/i.exec(clean)?.[1];
    if (
      modScript &&
      !/^(Engine|CoreUObject|RSDragonwilds|Dominion|Slate|UMG|Niagara|PhysicsCore|Chaos|GameplayAbilities|EnhancedInput|AIModule|OnlineSubsystem|MovieScene|ReplicationGraph)/i.test(
        modScript
      )
    ) {
      return { origin: "mod", modNamespace: modScript };
    }
    return { origin: "script" };
  }
  // Custom plugin/mod mount point like /ColorsOfMoney/... or /BuildingKit/...
  const customMount = /^\/([A-Za-z][A-Za-z0-9_-]{2,})\//.exec(clean);
  if (customMount) {
    return { origin: "mod", modNamespace: customMount[1] };
  }
  return { origin: "vanilla" };
}

function extractUnrealPathsFromText(text: string): string[] {
  if (!text) return [];
  const results: string[] = [];
  // Matches Unreal package/object paths like /Game/Mods/Foo/Bar_01 or /ColorsOfMoney/Core/ITEM_X.ITEM_X
  const rx = /(?:^|[\s([{"':,])(\/(?:Game|Engine|Script|[A-Z][A-Za-z0-9_-]{2,})\/[A-Za-z0-9_./-]{3,180})/g;
  let m: RegExpExecArray | null;
  while ((m = rx.exec(text)) !== null) {
    const candidate = m[1].replace(/[.,;:)\]}"']+$/, "");
    // Filter out obvious URLs or short OS-like paths
    if (
      candidate.includes("//") ||
      candidate.endsWith("/") ||
      /\.(cpp|h|hpp|cs|dll|exe|pdb|log|txt|dmp|xml|zip)$/i.test(candidate)
    ) {
      continue;
    }
    const segs = candidate.split("/").filter(Boolean);
    if (segs.length < 2) continue;
    results.push(candidate);
  }
  return results;
}

function confidenceLabelFor(score: number): RankedCrashSource["confidenceLabel"] {
  if (score >= 80) return "Very High";
  if (score >= 60) return "Likely";
  if (score >= 38) return "Possible";
  return "Low";
}

function clampPct(n: number): number {
  return Math.max(5, Math.min(98, Math.round(n)));
}

export function analyzeCrashAttribution(report: CrashReport): CrashAttributionResult {
  // 1. Parse all referenced Unreal game assets (primary faulting asset first)
  const assetMap = new Map<string, ParsedGameAsset>();

  const addAsset = (
    rawPath: string,
    opts: {
      isPrimary?: boolean;
      className?: string | null;
      detail?: string;
      ownerHint?: string;
    } = {}
  ) => {
    const normalized = rawPath.trim().replace(/[.,;:)\]}"']+$/, "");
    if (!normalized) return;
    const key = normalized.toLowerCase();
    const existing = assetMap.get(key);
    if (existing) {
      if (opts.isPrimary) existing.isPrimary = true;
      if (opts.detail && !existing.detail) existing.detail = opts.detail;
      if (opts.ownerHint && !existing.ownerHint) existing.ownerHint = opts.ownerHint;
      return;
    }
    const assetName = normalized.split("/").pop() || normalized;
    const { origin, modNamespace } = classifyUnrealPath(normalized);
    let ownerHint = opts.ownerHint;
    if (!ownerHint && modNamespace) {
      if (
        report.brief?.relatedPaks &&
        report.brief.relatedPaks.modName.toLowerCase().includes(modNamespace.toLowerCase())
      ) {
        ownerHint =
          report.brief.relatedPaks.primaryPak || report.brief.relatedPaks.modName;
      } else {
        const matchedMod =
          report.matches.find((x) =>
            x.name.toLowerCase().includes(modNamespace.toLowerCase())
          )?.name ??
          report.modlistAtCrash.find(
            (x) =>
              x.name.toLowerCase().includes(modNamespace.toLowerCase()) ||
              x.folderName.toLowerCase() === modNamespace.toLowerCase()
          )?.name;
        if (matchedMod) ownerHint = matchedMod;
      }
    }
    assetMap.set(key, {
      path: normalized,
      assetName,
      assetType: inferAssetType(assetName, opts.className),
      origin,
      modNamespace,
      ownerHint,
      detail: opts.detail,
      isPrimary: Boolean(opts.isPrimary),
    });
  };

  if (report.serialization?.package) {
    const ser = report.serialization;
    const detail =
      ser.expected > 0 || ser.actual > 0
        ? `Serial size mismatch (${ser.expected} B expected vs ${ser.actual} B read)`
        : ser.className
          ? `Serialization mismatch against ${ser.className}`
          : "ObjectSerializationError";
    addAsset(ser.package, {
      isPrimary: true,
      className: ser.className,
      detail,
      ownerHint: report.brief?.relatedPaks?.primaryPak ?? report.brief?.relatedPaks?.modName,
    });
  }

  const primaryBlobs = [
    report.brief?.fatalErrorBlock ?? "",
    report.headline,
    report.whereItHappened,
    report.whatWentWrong,
  ];
  for (const blob of primaryBlobs) {
    for (const p of extractUnrealPathsFromText(blob)) {
      addAsset(p, { isPrimary: !report.serialization && assetMap.size === 0 });
    }
  }

  const secondaryBlobs = [
    report.rawExcerpt,
    ...report.callStackFrames.slice(0, 20),
    ...report.evidenceSources.flatMap((s) => [s.summary, ...s.findings.slice(0, 8)]),
  ];
  for (const blob of secondaryBlobs) {
    for (const p of extractUnrealPathsFromText(blob)) {
      if (assetMap.size >= 14) break;
      addAsset(p);
    }
  }

  const assets = [...assetMap.values()].sort((a, b) => {
    if (a.isPrimary !== b.isPrimary) return a.isPrimary ? -1 : 1;
    if (a.origin === "mod" && b.origin !== "mod") return -1;
    if (a.origin !== "mod" && b.origin === "mod") return 1;
    return 0;
  });

  // 2. Build transparent, evidence-weighted Source Certainty Bars
  const sourceMap = new Map<
    string,
    {
      name: string;
      category: SourceCategory;
      score: number;
      reasons: string[];
      modId?: string | null;
      assetOrPak?: string;
    }
  >();

  const bumpSource = (
    key: string,
    name: string,
    category: SourceCategory,
    points: number,
    reason: string,
    extra?: { modId?: string | null; assetOrPak?: string }
  ) => {
    const k = key.toLowerCase();
    const cur = sourceMap.get(k);
    if (cur) {
      // Diminishing returns so stacked secondary clues never falsely hit 100%
      const gain = cur.score >= 70 ? Math.round(points * 0.35) : Math.round(points * 0.7);
      cur.score = clampPct(cur.score + Math.max(4, gain));
      if (!cur.reasons.includes(reason)) cur.reasons.push(reason);
      if (extra?.modId && !cur.modId) cur.modId = extra.modId;
      if (extra?.assetOrPak && !cur.assetOrPak) cur.assetOrPak = extra.assetOrPak;
    } else {
      sourceMap.set(k, {
        name,
        category,
        score: clampPct(points),
        reasons: [reason],
        modId: extra?.modId ?? null,
        assetOrPak: extra?.assetOrPak,
      });
    }
  };

  // A. Fingerprint matches (highest-precision ownership proof)
  for (const m of report.matches) {
    bumpSource(
      `mod:${m.name}`,
      m.name,
      "mod",
      90,
      `Fingerprint match: ${m.evidence}`,
      { modId: m.modId, assetOrPak: report.serialization?.package }
    );
  }

  // B. Related PAK group for primary faulting asset
  if (report.brief?.relatedPaks) {
    const rp = report.brief.relatedPaks;
    bumpSource(
      `mod:${rp.modName}`,
      rp.modName,
      "mod",
      86,
      `Owns faulting asset PAK (${rp.primaryPak ?? rp.paks[0] ?? rp.folderDisplay})`,
      { assetOrPak: rp.primaryPak ?? rp.paks[0] }
    );
  }

  // C. Primary mod asset namespace (even if not fingerprinted)
  const primaryAsset = assets.find((a) => a.isPrimary);
  if (primaryAsset) {
    if (primaryAsset.origin === "mod" && primaryAsset.modNamespace) {
      const label = primaryAsset.ownerHint || primaryAsset.modNamespace;
      bumpSource(
        `mod:${label}`,
        label,
        "mod",
        82,
        `Primary faulting asset lives under mod path ${primaryAsset.path}`,
        { assetOrPak: primaryAsset.assetName }
      );
    } else if (primaryAsset.origin === "vanilla" || primaryAsset.origin === "engine") {
      bumpSource(
        "vanilla:game",
        "RuneScape: Dragonwilds (Core Game / Vanilla Asset)",
        "vanilla",
        report.suspectMods.length === 0 ? 72 : 48,
        `Faulting asset is a core game path (${primaryAsset.assetName})`,
        { assetOrPak: primaryAsset.assetName }
      );
    }
  }

  // D. Suspect mods parsed from logs/stack
  for (const s of report.suspectMods) {
    const rLow = s.reason.toLowerCase();
    const strong =
      rLow.includes("fatal") ||
      rLow.includes("exception") ||
      rLow.includes("lua error") ||
      rLow.includes("stack") ||
      rLow.includes("serialization") ||
      rLow.includes("faulting");
    const pts = strong ? 78 : 54;
    bumpSource(`mod:${s.modName}`, s.modName, "mod", pts, s.reason, {
      modId: s.modId,
    });
  }

  // E. Runtime activity leads
  for (const lead of report.activity?.leads ?? []) {
    const basisLow = lead.basis.toLowerCase();
    const pts = basisLow.includes("error") || basisLow.includes("crash") ? 64 : 36;
    const isLoader = /ue4ss|runeschema/i.test(lead.name);
    bumpSource(
      `${isLoader ? "loader" : "mod"}:${lead.name}`,
      lead.name,
      isLoader ? "loader" : "mod",
      pts,
      `${lead.basis}: ${lead.reason}`
    );
  }

  // F. Faulting module heuristics (GPU driver, UE4SS/RuneSchema loader, or core shipping exe)
  const fMod = (report.faultingModule ?? "").toLowerCase();
  const catLow = report.category.toLowerCase();
  if (/nvwgf2umx|nvgpucomp|nvd3dumx|atidxx|amdxc64|igd12|d3d12|dxgi|vulkan/.test(fMod) || catLow.includes("gpu") || catLow.includes("d3d")) {
    bumpSource(
      "driver:gpu",
      `GPU / Graphics Driver (${report.faultingModule || "DirectX / RHI"})`,
      "driver",
      80,
      `Crash occurred inside graphics/driver module ${report.faultingModule || "D3D12/RHI"}`
    );
  } else if (/ue4ss|dwmapi|xinput1_3|runeschema/.test(fMod) || catLow.includes("ue4ss") || catLow.includes("runeschema")) {
    const loaderName = catLow.includes("runeschema") ? "RuneSchema Loader" : "UE4SS Runtime";
    bumpSource(
      `loader:${loaderName}`,
      loaderName,
      "loader",
      catLow.includes("mismatch") ? 84 : 62,
      `Category "${report.category}" points to loader/hook layer`
    );
  } else if (
    fMod.includes("rsdragonwilds") ||
    (sourceMap.size === 0 && report.severity !== "info")
  ) {
    const zeroModFrames = Boolean(
      report.brief?.modDllFrames?.toLowerCase().includes("zero frames")
    );
    bumpSource(
      "vanilla:engine",
      "Unreal Engine / Core Game Runtime",
      "vanilla",
      zeroModFrames && sourceMap.size === 0 ? 68 : 34,
      zeroModFrames
        ? `No mod DLL frames on crashed thread (${report.brief?.modDllFrames})`
        : `Faulting module reported as ${report.faultingModule || "game executable"}`
    );
  }

  const sources: RankedCrashSource[] = [...sourceMap.entries()]
    .map(([id, v]) => ({
      id,
      name: v.name,
      category: v.category,
      certainty: v.score,
      confidenceLabel: confidenceLabelFor(v.score),
      reasons: v.reasons.slice(0, 3),
      modId: v.modId,
      assetOrPak: v.assetOrPak,
    }))
    .sort((a, b) => b.certainty - a.certainty)
    .slice(0, 6);

  return { assets, sources };
}
