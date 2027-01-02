export interface TagRecommendation {
  tag: string;
  reason: string;
}

export const DRAGONWILDS_CURATED_TAGS: readonly string[] = [
  "Building Kit",
  "Decoration",
  "Furniture",
  "RuneSchema",
  "UE4SS",
  "Blueprint LogicMod",
  "Co-op / Multiplayer",
  "Dedicated Server",
  "Save-Safe",
  "Client-Side",
  "Lore-Friendly",
  "Quality of Life",
  "UI / HUD",
  "Inventory & Storage",
  "Combat & Weapons",
  "Magic & Spells",
  "Mounts & Travel",
  "Crafting & Recipes",
  "Skills & Progression",
  "Cosmetic & Character",
  "Visuals & Lighting",
  "Performance",
  "Framework / Core",
  "Overhaul",
] as const;

const TAG_HEURISTICS: Array<{
  tag: string;
  reason: string;
  patterns: RegExp[];
}> = [
  {
    tag: "RuneSchema",
    reason: "References RuneSchema framework or schema definitions",
    patterns: [/\bruneschema\b/i, /\bjsonc\b/i, /\brssaves\b/i],
  },
  {
    tag: "UE4SS",
    reason: "Uses UE4SS Lua/DLL scripting or hooks",
    patterns: [/\bue4ss\b/i, /\bmain\.lua\b/i, /\bpakloader\b/i],
  },
  {
    tag: "Blueprint LogicMod",
    reason: "Uses Blueprint LogicMods pak loading",
    patterns: [/\blogicmods?\b/i, /\bbpmodloader\b/i],
  },
  {
    tag: "Building Kit",
    reason: "Adds walls, floors, roofs, or structural building pieces",
    patterns: [
      /\bbuilding\s*(kit|set|pieces?)\b/i,
      /\b(walls?|floors?|roofs?|foundations?|pillars?|staircases?)\b/i,
      /\barchitecture\b/i,
    ],
  },
  {
    tag: "Decoration",
    reason: "Adds decorative props, plants, or visual base pieces",
    patterns: [/\bdecor(ation|ative)?\b/i, /\bpainting\b/i, /\bplant(s)?\b/i, /\bstatue\b/i, /\bgarden\b/i],
  },
  {
    tag: "Furniture",
    reason: "Adds chairs, tables, beds, or interior furnishings",
    patterns: [/\bfurniture\b/i, /\b(chair|table|bed|shelf|shelves|lamp|lantern|rug|cabinet)\b/i],
  },
  {
    tag: "UI / HUD",
    reason: "Modifies menus, HUD panels, sliders, or overlays",
    patterns: [/\bhud\b/i, /\buser interface\b/i, /\bmenu\b/i, /\boverlay\b/i, /\bsliders?\b/i, /\bminimap\b/i],
  },
  {
    tag: "Inventory & Storage",
    reason: "Changes inventory slots, chests, stack sizes, or weight",
    patterns: [/\binventory\b/i, /\bstack\s*size\b/i, /\bstacks?\b/i, /\bweight\b/i, /\bchest(s)?\b/i, /\bstorage\b/i],
  },
  {
    tag: "Combat & Weapons",
    reason: "Affects weapons, armor, enemies, or combat balance",
    patterns: [/\bweapon(s)?\b/i, /\bcombat\b/i, /\b(sword|bow|arrow|shield|armou?r|boss)\b/i, /\bdamage\b/i],
  },
  {
    tag: "Magic & Spells",
    reason: "Modifies spells, runes, prayers, or casting",
    patterns: [/\bspell(s)?\b/i, /\bmagic\b/i, /\bprayer(s)?\b/i, /\bcast(ing)?\b/i, /\blodestone\b/i],
  },
  {
    tag: "Mounts & Travel",
    reason: "Adds or tunes mounts, movement speed, or fast travel",
    patterns: [/\bmount(s)?\b/i, /\bteleport\b/i, /\bstamina\b/i, /\bsprint\b/i, /\bmovement\b/i],
  },
  {
    tag: "Crafting & Recipes",
    reason: "Adds crafting stations, recipes, dyes, or paints",
    patterns: [/\bcraft(ing)?\b/i, /\brecipe(s)?\b/i, /\bdye(s)?\b/i, /\bpaint\b/i, /\balchemy\b/i, /\bworkbench\b/i],
  },
  {
    tag: "Skills & Progression",
    reason: "Adjusts XP rates, leveling, or skills",
    patterns: [/\bskill(s)?\b/i, /\bxp\b/i, /\bexperience\b/i, /\blevel(ing)?\b/i, /\bgather(ing)?\b/i],
  },
  {
    tag: "Cosmetic & Character",
    reason: "Customizes hair, body, capes, or character appearance",
    patterns: [/\b(hair|face|body|cape|outfit|cosmetic|appearance|character\s*editor)\b/i],
  },
  {
    tag: "Visuals & Lighting",
    reason: "Adjusts lighting, shaders, textures, or camera/FOV",
    patterns: [/\blighting\b/i, /\bshader\b/i, /\bweather\b/i, /\bfov\b/i, /\bcamera\b/i, /\btexture\b/i],
  },
  {
    tag: "Performance",
    reason: "Improves FPS, stutter, or engine optimization",
    patterns: [/\bfps\b/i, /\bperformance\b/i, /\bstutter\b/i, /\boptimi[sz]/i],
  },
  {
    tag: "Dedicated Server",
    reason: "Explicitly notes dedicated server compatibility",
    patterns: [/\bdedicated\s*servers?\b/i, /\bserver[\s-]side\b/i],
  },
  {
    tag: "Co-op / Multiplayer",
    reason: "Mentions co-op or multiplayer support",
    patterns: [/\bmultiplayer\b/i, /\bco-?op\b/i],
  },
  {
    tag: "Client-Side",
    reason: "Works client-side without server installation",
    patterns: [/\bclient[\s-]side\b/i, /\bclient\s*only\b/i],
  },
  {
    tag: "Save-Safe",
    reason: "Mentions safe addition/removal on existing saves",
    patterns: [/\bsave[\s-]safe\b/i, /\bsafe\s+to\s+(add|remove|uninstall)\b/i],
  },
  {
    tag: "Quality of Life",
    reason: "Improves convenience, tuning, or day-to-day gameplay",
    patterns: [/\bqol\b/i, /\bquality\s+of\s+life\b/i, /\bconvenience\b/i, /\bauto[\s-]/i],
  },
  {
    tag: "Framework / Core",
    reason: "Provides a shared library or core dependency",
    patterns: [/\bframework\b/i, /\bcore\b/i, /\blibrary\b/i, /\bdependency\b/i, /\bessentials\b/i],
  },
  {
    tag: "Overhaul",
    reason: "Broadly reworks game systems or mechanics",
    patterns: [/\boverhaul\b/i, /\brework\b/i, /\bcomplete\s+set\b/i],
  },
];

export function suggestTagsForMod(input: {
  name?: string | null;
  summary?: string | null;
  description?: string | null;
  category?: string | null;
  existingTags?: string[] | null;
  requirements?: Array<{ name: string }> | null;
}): TagRecommendation[] {
  const existing = new Set(
    (input.existingTags ?? []).map((t) => t.trim().toLowerCase())
  );
  const corpus = [
    input.name ?? "",
    input.summary ?? "",
    input.category ?? "",
    (input.requirements ?? []).map((r) => r.name).join(" "),
    (input.description ?? "").slice(0, 6000),
  ].join("\n");

  const out: TagRecommendation[] = [];
  for (const rule of TAG_HEURISTICS) {
    if (existing.has(rule.tag.toLowerCase())) continue;
    if (rule.patterns.some((re) => re.test(corpus))) {
      out.push({ tag: rule.tag, reason: rule.reason });
    }
    if (out.length >= 8) break;
  }
  return out;
}

const REC_STORAGE_PREFIX = "sync.mod.recTags.v1.";

export function loadRecommendedTags(modKey: string): string[] {
  try {
    const raw = localStorage.getItem(REC_STORAGE_PREFIX + modKey);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed)
      ? parsed.filter((x): x is string => typeof x === "string" && x.trim().length > 0)
      : [];
  } catch {
    return [];
  }
}

export function saveRecommendedTags(modKey: string, tags: string[]): string[] {
  const deduped = Array.from(
    new Set(tags.map((t) => t.trim()).filter((t) => t.length > 0 && t.length <= 48))
  ).slice(0, 20);
  try {
    localStorage.setItem(REC_STORAGE_PREFIX + modKey, JSON.stringify(deduped));
  } catch {
    // ignore quota errors
  }
  return deduped;
}

export function formatTagSuggestionNote(modName: string, tags: string[]): string {
  return `Suggested tags for "${modName}": ${tags.join(", ")}`;
}
