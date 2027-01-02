export type AiDisclosureTier = "none" | "assisted" | "generated" | "media_only";

export interface AiDisclosureConfig {
  tier: AiDisclosureTier;
  tools: string;
  details: string;
  includesMediaTag: boolean;
}

export interface AuthorVideoLink {
  id: string;
  title: string;
  url: string;
  provider: "youtube" | "streamable" | "vimeo" | "other";
  videoId: string;
  thumbnailUrl?: string;
  timestampSec?: number;
}

export interface AuthorPageExtras {
  categoryId?: number | null;
  categoryName: string;
  tags: string[];
  aiDisclosure: AiDisclosureConfig;
  videos: AuthorVideoLink[];
}

export interface AuthorSnapshotData {
  nexusSummary: string;
  nexusBbcode: string;
  cfHtml: string;
  extras: AuthorPageExtras;
}

export interface AuthorChangeEntry {
  id: string;
  timestamp: number;
  label: string;
  source: "live" | "edit" | "action" | "ai" | "revert" | "checkpoint";
  nexusDelta: number;
  cfDelta: number;
  snapshot: AuthorSnapshotData;
}

export const DEFAULT_AI_DISCLOSURE: AiDisclosureConfig = {
  tier: "none",
  tools: "",
  details: "",
  includesMediaTag: false,
};

export const DEFAULT_PAGE_EXTRAS: AuthorPageExtras = {
  categoryId: null,
  categoryName: "",
  tags: [],
  aiDisclosure: { ...DEFAULT_AI_DISCLOSURE },
  videos: [],
};

export const FALLBACK_DRAGONWILDS_CATEGORIES: Array<{ id: number; name: string }> = [
  { id: 2, name: "Miscellaneous" },
  { id: 3, name: "Gameplay" },
  { id: 4, name: "Visuals and Graphics" },
  { id: 5, name: "User Interface" },
  { id: 6, name: "Buildings" },
  { id: 7, name: "Armour" },
  { id: 8, name: "Weapons" },
  { id: 9, name: "Items" },
  { id: 10, name: "Crafting" },
  { id: 11, name: "Audio" },
  { id: 12, name: "Utilities" },
  { id: 13, name: "Overhauls" },
  { id: 14, name: "Bug Fixes" },
  { id: 15, name: "Cheats and God items" },
];

export const CURATED_DRAGONWILDS_TAGS = [
  "Building Kit",
  "Decoration",
  "Furniture",
  "RuneSchema",
  "UE4SS",
  "Co-op / Multiplayer",
  "Dedicated Server",
  "Lore-Friendly",
  "Quality of Life",
  "Save-Safe",
  "Client-Side",
  "Framework / Core",
  "Cosmetic",
  "Combat",
  "Crafting",
  "Skills & Progression",
  "Performance",
  "UI / HUD",
  "Overhaul",
  "No AI",
] as const;

export const AI_DISCLOSURE_TIERS: Array<{
  id: AiDisclosureTier;
  label: string;
  nexusTag: string;
  shortDesc: string;
}> = [
  {
    id: "none",
    label: "No Generative AI",
    nexusTag: "No AI",
    shortDesc: "All mod assets, code, audio, and page media were created without generative AI.",
  },
  {
    id: "assisted",
    label: "AI-Assisted",
    nexusTag: "AI-Assisted",
    shortDesc: "Human-led work with limited AI support (upscaling, code autocomplete, concept drafts). Nexus requires listing tools & usage.",
  },
  {
    id: "generated",
    label: "AI-Generated Content",
    nexusTag: "AI-Generated Content",
    shortDesc: "Generative AI produced primary in-game assets (textures, 3D meshes, voice, music, UI, or code).",
  },
  {
    id: "media_only",
    label: "AI Media Only",
    nexusTag: "AI Media",
    shortDesc: "Only promotional art, thumbnails, videos, or page copy used AI — no in-game files.",
  },
];

export function mapNexusCategoryToCurseForge(nexusCategory: string): string {
  const c = nexusCategory.trim().toLowerCase();
  if (!c) return "Miscellaneous";
  if (c.includes("build") || c.includes("decor") || c.includes("furnit")) return "Building & Decoration";
  if (c.includes("armour") || c.includes("armor") || c.includes("weapon") || c.includes("item")) return "Equipment & Items";
  if (c.includes("visual") || c.includes("graphic") || c.includes("texture") || c.includes("model")) return "Visuals & Cosmetics";
  if (c.includes("ui") || c.includes("interface") || c.includes("hud")) return "User Interface";
  if (c.includes("audio") || c.includes("sound") || c.includes("music")) return "Audio";
  if (c.includes("craft") || c.includes("skill")) return "Crafting & Skills";
  if (c.includes("util") || c.includes("tool") || c.includes("framework")) return "Tools & Frameworks";
  if (c.includes("fix") || c.includes("patch")) return "Bug Fixes";
  if (c.includes("gameplay") || c.includes("combat") || c.includes("overhaul")) return "Gameplay";
  return "Miscellaneous";
}

function parseTimestampToSeconds(raw: string | null): number | undefined {
  if (!raw) return undefined;
  const s = raw.trim().toLowerCase();
  if (/^\d+$/.test(s)) return Number(s);
  const m = /(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s)?/.exec(s);
  if (!m) return undefined;
  const total = (Number(m[1] || 0) * 3600) + (Number(m[2] || 0) * 60) + Number(m[3] || 0);
  return total > 0 ? total : undefined;
}

export function parseVideoUrl(rawUrl: string, customTitle?: string): AuthorVideoLink | null {
  const trimmed = rawUrl.trim();
  if (!trimmed) return null;

  // Bare 11-char YouTube ID shortcut
  if (/^[a-zA-Z0-9_-]{11}$/.test(trimmed)) {
    return {
      id: `yt-${trimmed}-${Date.now()}`,
      title: customTitle?.trim() || "Showcase Video",
      url: `https://www.youtube.com/watch?v=${trimmed}`,
      provider: "youtube",
      videoId: trimmed,
      thumbnailUrl: `https://i.ytimg.com/vi/${trimmed}/hqdefault.jpg`,
    };
  }

  let parsed: URL;
  try {
    parsed = new URL(/^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`);
  } catch {
    return null;
  }

  const host = parsed.hostname.toLowerCase().replace(/^www\./, "");
  const parts = parsed.pathname.split("/").filter(Boolean);

  // YouTube
  if (host === "youtube.com" || host === "m.youtube.com" || host === "youtu.be") {
    let vid = "";
    if (host === "youtu.be") {
      vid = parts[0] || "";
    } else if (parts[0] === "watch") {
      vid = parsed.searchParams.get("v") || "";
    } else if (parts[0] === "shorts" || parts[0] === "embed" || parts[0] === "live") {
      vid = parts[1] || "";
    }
    vid = vid.replace(/[^a-zA-Z0-9_-]/g, "");
    if (!vid) return null;
    const timestampSec = parseTimestampToSeconds(
      parsed.searchParams.get("t") || parsed.searchParams.get("start")
    );
    return {
      id: `yt-${vid}-${Date.now()}`,
      title: customTitle?.trim() || "YouTube Video",
      url: timestampSec
        ? `https://www.youtube.com/watch?v=${vid}&t=${timestampSec}s`
        : `https://www.youtube.com/watch?v=${vid}`,
      provider: "youtube",
      videoId: vid,
      thumbnailUrl: `https://i.ytimg.com/vi/${vid}/hqdefault.jpg`,
      timestampSec,
    };
  }

  // Streamable
  if (host === "streamable.com" && parts[0]) {
    const vid = parts[0].replace(/[^a-zA-Z0-9_-]/g, "");
    if (!vid) return null;
    return {
      id: `st-${vid}-${Date.now()}`,
      title: customTitle?.trim() || "Streamable Clip",
      url: `https://streamable.com/${vid}`,
      provider: "streamable",
      videoId: vid,
    };
  }

  // Vimeo
  if (host === "vimeo.com" && parts[0] && /^\d+$/.test(parts[0])) {
    const vid = parts[0];
    return {
      id: `vm-${vid}-${Date.now()}`,
      title: customTitle?.trim() || "Vimeo Video",
      url: `https://vimeo.com/${vid}`,
      provider: "vimeo",
      videoId: vid,
    };
  }

  return {
    id: `vid-${Date.now()}`,
    title: customTitle?.trim() || "Video Link",
    url: parsed.toString(),
    provider: "other",
    videoId: "",
  };
}

export function formatVideoSnippet(
  video: AuthorVideoLink,
  mode: "bbcode" | "html"
): string {
  const title = video.title.trim();
  if (mode === "bbcode") {
    if (video.provider === "youtube" && video.videoId) {
      return title
        ? `[center][b]${title}[/b]\n[youtube]${video.videoId}[/youtube][/center]`
        : `[center][youtube]${video.videoId}[/youtube][/center]`;
    }
    return `[center][url=${video.url}][b]▶ ${title || "Watch Video"}[/b][/url][/center]`;
  }

  // CurseForge HTML (clean linked thumbnail card for YouTube, safe link fallback otherwise)
  const safeTitle = (title || "Watch Video").replace(/"/g, "&quot;");
  if (video.provider === "youtube" && video.videoId && video.thumbnailUrl) {
    return `<p><a href="${video.url}" target="_blank" rel="noopener noreferrer"><img src="${video.thumbnailUrl}" alt="${safeTitle}" width="560" /></a><br /><strong><a href="${video.url}" target="_blank" rel="noopener noreferrer">▶ ${safeTitle}</a></strong></p>`;
  }
  return `<p><strong><a href="${video.url}" target="_blank" rel="noopener noreferrer">▶ ${safeTitle}</a></strong></p>`;
}

export function buildAiDisclosureSnippet(
  config: AiDisclosureConfig,
  mode: "bbcode" | "html"
): string {
  const tierMeta =
    AI_DISCLOSURE_TIERS.find((t) => t.id === config.tier) ?? AI_DISCLOSURE_TIERS[0];
  const tags: string[] = [tierMeta.nexusTag];
  if (config.includesMediaTag && config.tier !== "media_only" && config.tier !== "none") {
    tags.push("AI Media");
  }
  const tools = config.tools.trim();
  const details = config.details.trim();

  if (mode === "bbcode") {
    const lines = [`[heading]AI Usage Disclosure[/heading]`];
    if (config.tier === "none") {
      lines.push(
        `[b]Declaration:[/b] No generative AI was used to create this mod's in-game assets, code, or media.`
      );
    } else {
      lines.push(`[b]Nexus AI Tag(s):[/b] ${tags.join(", ")}`);
      lines.push(`[b]Scope:[/b] ${tierMeta.shortDesc}`);
      if (tools) lines.push(`[b]Tools / Models Used:[/b] ${tools}`);
      if (details) lines.push(`[b]Where & How AI Was Used:[/b] ${details}`);
    }
    return lines.join("\n");
  }

  // CurseForge HTML
  const parts = [`<h2>AI Usage Disclosure</h2>`];
  if (config.tier === "none") {
    parts.push(
      `<p><strong>Declaration:</strong> No generative AI was used to create this mod's in-game assets, code, or media.</p>`
    );
  } else {
    parts.push(
      `<ul>`,
      `  <li><strong>AI Disclosure Tag(s):</strong> ${tags.join(", ")}</li>`,
      `  <li><strong>Scope:</strong> ${tierMeta.shortDesc}</li>`,
      ...(tools ? [`  <li><strong>Tools / Models Used:</strong> ${tools}</li>`] : []),
      ...(details ? [`  <li><strong>Where &amp; How AI Was Used:</strong> ${details}</li>`] : []),
      `</ul>`
    );
  }
  return parts.join("\n");
}

export function upsertAiDisclosureBlock(
  currentDoc: string,
  config: AiDisclosureConfig,
  mode: "bbcode" | "html"
): string {
  const block = buildAiDisclosureSnippet(config, mode);
  const trimmed = currentDoc.trim();
  if (!trimmed) return block;

  if (mode === "bbcode") {
    const rx = /\[heading\]AI Usage Disclosure\[\/heading\][\s\S]*?(?=\n\[heading\]|\n\[line\]|$)/i;
    if (rx.test(currentDoc)) {
      return currentDoc.replace(rx, block);
    }
    return `${trimmed}\n\n${block}`;
  }

  const htmlRx = /<h2>AI Usage Disclosure<\/h2>[\s\S]*?(?=\n<h2>|\n<hr|$)/i;
  if (htmlRx.test(currentDoc)) {
    return currentDoc.replace(htmlRx, block);
  }
  return `${trimmed}\n\n${block}`;
}

export const AUTHOR_PAGE_BLOCKS: Array<{
  id: string;
  label: string;
  description: string;
  bbcode: string;
  html: string;
}> = [
  {
    id: "callout",
    label: "Callout / Notice Box",
    description: "Highlighted warning or important install note",
    bbcode: `[quote][b][color=#FEEAA1]Important Note:[/color][/b]\nDescribe compatibility notes, required load-order position, or save backup tips here.[/quote]`,
    html: `<blockquote><p><strong>Important Note:</strong> Describe compatibility notes, required load-order position, or save backup tips here.</p></blockquote>`,
  },
  {
    id: "faq",
    label: "Collapsible FAQ Spoiler",
    description: "Expandable Q&A block to keep pages clean",
    bbcode: `[heading]Frequently Asked Questions[/heading]\n[spoiler]\n[b]Q: Is this safe to add mid-save?[/b]\nA: Yes — install and launch normally.\n\n[b]Q: Does this work in multiplayer / dedicated servers?[/b]\nA: Yes — install on both host/server and clients.\n[/spoiler]`,
    html: `<h2>Frequently Asked Questions</h2>\n<details><summary>Click to view FAQ</summary>\n<p><strong>Q: Is this safe to add mid-save?</strong><br />A: Yes — install and launch normally.</p>\n<p><strong>Q: Does this work in multiplayer / dedicated servers?</strong><br />A: Yes — install on both host/server and clients.</p>\n</details>`,
  },
  {
    id: "compat",
    label: "Compatibility & Load Order",
    description: "Storefront, multiplayer, and load order checklist",
    bbcode: `[heading]Compatibility & Load Order[/heading]\n[list]\n[*][b]Storefronts:[/b] Steam, Xbox Game Pass (WinGDK), and Dedicated Servers.\n[*][b]Load Order:[/b] Place below required core frameworks (UE4SS / RuneSchema / Core kits).\n[*][b]Known Conflicts:[/b] None reported.\n[/list]`,
    html: `<h2>Compatibility &amp; Load Order</h2>\n<ul>\n  <li><strong>Storefronts:</strong> Steam, Xbox Game Pass (WinGDK), and Dedicated Servers.</li>\n  <li><strong>Load Order:</strong> Place below required core frameworks (UE4SS / RuneSchema / Core kits).</li>\n  <li><strong>Known Conflicts:</strong> None reported.</li>\n</ul>`,
  },
  {
    id: "features",
    label: "Feature Highlights",
    description: "Scannable bullet list with bold lead-ins",
    bbcode: `[heading]Key Features[/heading]\n[list]\n[*][b]Feature One:[/b] Short, clear benefit.\n[*][b]Feature Two:[/b] What players can craft, tweak, or unlock.\n[*][b]Save-Friendly:[/b] Clean uninstall without breaking worlds.\n[/list]`,
    html: `<h2>Key Features</h2>\n<ul>\n  <li><strong>Feature One:</strong> Short, clear benefit.</li>\n  <li><strong>Feature Two:</strong> What players can craft, tweak, or unlock.</li>\n  <li><strong>Save-Friendly:</strong> Clean uninstall without breaking worlds.</li>\n</ul>`,
  },
  {
    id: "credits",
    label: "Credits & Support Banner",
    description: "Centered shoutouts, bug-report link, and endorsements",
    bbcode: `[line]\n[center][size=3][b]Enjoying this mod?[/b][/size]\nLeave an [b]Endorsement[/b] and share screenshots in the Gallery!\nReport bugs via the [b]Bugs[/b] tab with your Dragonwilds: Sync log bundle.[/center]`,
    html: `<hr />\n<div style="text-align:center;"><p><strong>Enjoying this mod?</strong><br />Leave a comment and share your builds! Report issues with your Dragonwilds: Sync log bundle.</p></div>`,
  },
];

// ---- Per-Mod Local Storage Helpers (Extras & Revision History) ----

const EXTRAS_PREFIX = "sync.author.extras.v1.";
const HISTORY_PREFIX = "sync.author.history.v1.";
const DRAFT_PREFIX = "sync.author.draft.v1.";
const MAX_HISTORY_ENTRIES = 40;

export function hasStoredDraftForMod(modKey: string): boolean {
  try {
    return localStorage.getItem(DRAFT_PREFIX + modKey) !== null;
  } catch {
    return false;
  }
}

export function loadPageExtras(modKey: string): AuthorPageExtras {
  try {
    const raw = localStorage.getItem(EXTRAS_PREFIX + modKey);
    if (!raw) return { ...DEFAULT_PAGE_EXTRAS, aiDisclosure: { ...DEFAULT_AI_DISCLOSURE }, tags: [], videos: [] };
    const parsed = JSON.parse(raw) as Partial<AuthorPageExtras>;
    return {
      categoryId: parsed.categoryId ?? null,
      categoryName: typeof parsed.categoryName === "string" ? parsed.categoryName : "",
      tags: Array.isArray(parsed.tags) ? parsed.tags.filter((x): x is string => typeof x === "string") : [],
      aiDisclosure: {
        tier: parsed.aiDisclosure?.tier ?? "none",
        tools: parsed.aiDisclosure?.tools ?? "",
        details: parsed.aiDisclosure?.details ?? "",
        includesMediaTag: Boolean(parsed.aiDisclosure?.includesMediaTag),
      },
      videos: Array.isArray(parsed.videos) ? parsed.videos : [],
    };
  } catch {
    return { ...DEFAULT_PAGE_EXTRAS, aiDisclosure: { ...DEFAULT_AI_DISCLOSURE }, tags: [], videos: [] };
  }
}

export function savePageExtras(modKey: string, extras: AuthorPageExtras) {
  try {
    localStorage.setItem(EXTRAS_PREFIX + modKey, JSON.stringify(extras));
  } catch {
    // ignore storage quota errors
  }
}

export function loadChangeLog(modKey: string): AuthorChangeEntry[] {
  try {
    const raw = localStorage.getItem(HISTORY_PREFIX + modKey);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as AuthorChangeEntry[]) : [];
  } catch {
    return [];
  }
}

export function saveChangeLog(modKey: string, entries: AuthorChangeEntry[]) {
  try {
    localStorage.setItem(
      HISTORY_PREFIX + modKey,
      JSON.stringify(entries.slice(0, MAX_HISTORY_ENTRIES))
    );
  } catch {
    // Trim aggressively if quota hit
    try {
      localStorage.setItem(HISTORY_PREFIX + modKey, JSON.stringify(entries.slice(0, 12)));
    } catch {}
  }
}

export function clearChangeLog(modKey: string) {
  try {
    localStorage.removeItem(HISTORY_PREFIX + modKey);
  } catch {}
}

export interface DiffLine {
  kind: "same" | "add" | "del";
  text: string;
}

/**
 * Compact, fast line diff for comparing two mod page snapshots in the Change History panel.
 */
export function computeLineDiff(before: string, after: string): {
  added: number;
  removed: number;
  lines: DiffLine[];
} {
  const a = before.replace(/\r\n/g, "\n").split("\n");
  const b = after.replace(/\r\n/g, "\n").split("\n");

  // Guard very large inputs cleanly
  if (a.length * b.length > 160_000) {
    const lines: DiffLine[] = [];
    const setA = new Set(a);
    const setB = new Set(b);
    let removed = 0;
    let added = 0;
    for (const line of a) {
      if (!setB.has(line)) {
        removed++;
        if (lines.length < 120) lines.push({ kind: "del", text: line });
      }
    }
    for (const line of b) {
      if (!setA.has(line)) {
        added++;
        if (lines.length < 240) lines.push({ kind: "add", text: line });
      }
    }
    return { added, removed, lines };
  }

  const m = a.length;
  const n = b.length;
  const dp: Uint16Array[] = Array.from({ length: m + 1 }, () => new Uint16Array(n + 1));
  for (let i = m - 1; i >= 0; i--) {
    for (let j = n - 1; j >= 0; j--) {
      if (a[i] === b[j]) dp[i][j] = dp[i + 1][j + 1] + 1;
      else dp[i][j] = dp[i + 1][j] >= dp[i][j + 1] ? dp[i + 1][j] : dp[i][j + 1];
    }
  }

  const raw: DiffLine[] = [];
  let i = 0;
  let j = 0;
  let added = 0;
  let removed = 0;
  while (i < m && j < n) {
    if (a[i] === b[j]) {
      raw.push({ kind: "same", text: a[i] });
      i++;
      j++;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      raw.push({ kind: "del", text: a[i] });
      removed++;
      i++;
    } else {
      raw.push({ kind: "add", text: b[j] });
      added++;
      j++;
    }
  }
  while (i < m) {
    raw.push({ kind: "del", text: a[i++] });
    removed++;
  }
  while (j < n) {
    raw.push({ kind: "add", text: b[j++] });
    added++;
  }

  // Keep only changed lines plus 1 line of surrounding context for readability
  const compact: DiffLine[] = [];
  for (let idx = 0; idx < raw.length; idx++) {
    const item = raw[idx];
    const nearChange =
      item.kind !== "same" ||
      raw[idx - 1]?.kind !== "same" ||
      raw[idx + 1]?.kind !== "same";
    if (nearChange) compact.push(item);
  }

  return { added, removed, lines: compact.slice(0, 160) };
}
