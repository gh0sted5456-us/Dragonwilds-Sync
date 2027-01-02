import type { SyncModManifest, SyncPermissionKey } from "./syncManifest";
import type { AuthorNexusGalleryImage, AuthorPageTemplate } from "../types";

const PERMISSION_LABELS: Array<{ key: SyncPermissionKey; label: string }> = [
  { key: "reupload", label: "Re-upload / Mirror" },
  { key: "modify", label: "Modify & Publish Edits" },
  { key: "assetUse", label: "Use Assets in Other Mods" },
  { key: "conversions", label: "Conversions & Ports" },
  { key: "modpacks", label: "Third-Party Modpacks" },
  { key: "collections", label: "Collections (Links Original)" },
  { key: "serverSync", label: "Private Server & Sync Host Share" },
  { key: "commercial", label: "Commercial / Paywalled Use" },
];

export type PageFormat = "bbcode" | "markdown" | "html";

export interface PageTemplateVars {
  modName?: string;
  version?: string;
  author?: string;
  summary?: string;
  license?: string;
  permissionsBlock?: string;
  sharingExceptions?: string;
  credits?: string;
  requirements?: string;
  gallery?: string;
  changelog?: string;
}

export const BUILTIN_PAGE_TEMPLATES: AuthorPageTemplate[] = [
  {
    id: "builtin-building-kit",
    name: "Building Kit Showcase",
    category: "Building",
    format: "bbcode",
    summaryTemplate:
      "{{MOD_NAME}} adds custom craftable building pieces and decor for RuneScape: Dragonwilds.",
    bodyTemplate: `[center][size=5][b]{{MOD_NAME}}[/b][/size]
[i]{{SUMMARY}}[/i]
[size=2]Version {{VERSION}} · By {{AUTHOR}}[/size][/center]

[line]
[heading]Gallery[/heading]
{{GALLERY}}

[heading]Features[/heading]
[list]
[*]Custom meshes, materials, and snap points built to match vanilla Dragonwilds proportions.
[*]Clean save compatibility with structured RuneSchema registrations.
[*]Full multiplayer and dedicated server support.
[/list]

[heading]Requirements[/heading]
{{REQUIREMENTS}}

[heading]Installation[/heading]
[list=1]
[*]Install with [b]Dragonwilds: Sync[/b] using Mod Manager Download or by dropping the ZIP into Sync.
[*]Ensure required dependencies are enabled above this mod in your load order.
[*]Launch RuneScape: Dragonwilds and craft the new pieces at your workbench.
[/list]

[heading]Changelog ({{VERSION}})[/heading]
{{CHANGELOG}}

[heading]Permissions & License[/heading]
{{PERMISSIONS_TABLE}}
{{SHARING_EXCEPTIONS}}

[heading]Credits[/heading]
{{CREDITS}}`,
    updatedAt: "builtin",
  },
  {
    id: "builtin-ue4ss-utility",
    name: "UE4SS / Gameplay Mod",
    category: "Gameplay",
    format: "bbcode",
    summaryTemplate:
      "{{MOD_NAME}} enhances RuneScape: Dragonwilds gameplay with configurable options and clean compatibility.",
    bodyTemplate: `[heading]Overview[/heading]
{{SUMMARY}}

[heading]Screenshots[/heading]
{{GALLERY}}

[heading]What It Does[/heading]
[list]
[*]Feature one — describe the core gameplay change clearly.
[*]Feature two — list hotkeys, settings menu controls, or config options.
[*]Safe to install or remove without corrupting existing saves.
[/list]

[heading]Requirements[/heading]
{{REQUIREMENTS}}

[heading]Installation[/heading]
[list=1]
[*]Download with [b]Dragonwilds: Sync[/b] (recommended) or extract into your mod folder.
[*]Verify UE4SS / RuneSchema is enabled before launching.
[/list]

[heading]Changelog ({{VERSION}})[/heading]
{{CHANGELOG}}

[heading]Permissions & Credits[/heading]
{{PERMISSIONS_TABLE}}
{{SHARING_EXCEPTIONS}}
{{CREDITS}}`,
    updatedAt: "builtin",
  },
  {
    id: "builtin-addon-pack",
    name: "Addon / Submod Pack",
    category: "Addon",
    format: "bbcode",
    summaryTemplate:
      "{{MOD_NAME}} expands its base mod with optional variants, styles, and extra content.",
    bodyTemplate: `[center][size=5][b]{{MOD_NAME}}[/b][/size]
[size=2]Addon Pack · v{{VERSION}} · By {{AUTHOR}}[/size][/center]

[line]
[heading]Preview[/heading]
{{GALLERY}}

[heading]Included Variants / Optional Files[/heading]
[list]
[*][b]Main File[/b] — Core addon content.
[*][b]Optional Files[/b] — Mix and match submods directly via Dragonwilds: Sync.
[/list]

[heading]Required Base Mods[/heading]
{{REQUIREMENTS}}

[heading]Permissions & License[/heading]
{{PERMISSIONS_TABLE}}
{{SHARING_EXCEPTIONS}}

[heading]Credits[/heading]
{{CREDITS}}`,
    updatedAt: "builtin",
  },
  {
    id: "builtin-minimal",
    name: "Clean Minimal Release",
    category: "General",
    format: "bbcode",
    summaryTemplate: "{{MOD_NAME}} ({{VERSION}}) for RuneScape: Dragonwilds.",
    bodyTemplate: `[heading]{{MOD_NAME}}[/heading]
{{SUMMARY}}

{{GALLERY}}

[heading]Requirements[/heading]
{{REQUIREMENTS}}

[heading]Changelog[/heading]
{{CHANGELOG}}

[heading]License & Permissions[/heading]
{{PERMISSIONS_TABLE}}`,
    updatedAt: "builtin",
  },
];

function stateLabel(state: string): string {
  if (state === "allowed") return "Allowed";
  if (state === "ask") return "Ask first";
  return "Not allowed";
}

export function formatGallerySnippet(
  images: AuthorNexusGalleryImage[],
  format: PageFormat,
  layout: "single" | "centered" | "grid" = "centered"
): string {
  if (!images.length) {
    return format === "bbcode"
      ? "[i]Upload gallery images on Nexus first, then click Pull from Nexus to insert them here.[/i]"
      : "_Upload gallery images on Nexus first, then click Pull from Nexus to insert them here._";
  }

  if (format === "markdown") {
    return images
      .map((img, i) => {
        const alt = img.title.trim() || `Screenshot ${i + 1}`;
        return `![${alt}](${img.url})`;
      })
      .join("\n\n");
  }

  if (format === "html") {
    return images
      .map((img, i) => {
        const alt = (img.title.trim() || `Screenshot ${i + 1}`).replace(/"/g, "&quot;");
        const caption = img.title.trim()
          ? `<figcaption>${img.title.trim()}</figcaption>`
          : "";
        return `<figure><img src="${img.url}" alt="${alt}" />${caption}</figure>`;
      })
      .join("\n");
  }

  // Nexus BBCode
  if (layout === "grid") {
    const imgs = images.map((img) => `[img]${img.url}[/img]`).join(" ");
    return `[center]${imgs}[/center]`;
  }
  if (layout === "single") {
    return images.map((img) => `[img]${img.url}[/img]`).join("\n\n");
  }
  return images
    .map((img) => {
      const caption = img.title.trim() ? `\n[size=2][i]${img.title.trim()}[/i][/size]` : "";
      return `[center][img]${img.url}[/img]${caption}[/center]`;
    })
    .join("\n\n");
}

export function formatSingleImageSnippet(
  img: AuthorNexusGalleryImage,
  format: PageFormat,
  style: "full" | "centered" | "thumbLink" = "centered"
): string {
  const title = img.title.trim();
  if (format === "markdown") {
    const alt = title || "Screenshot";
    if (style === "thumbLink") {
      return `[![${alt}](${img.largeThumbnailUrl || img.thumbnailUrl})](${img.url})`;
    }
    return `![${alt}](${img.url})`;
  }
  if (format === "html") {
    const alt = (title || "Screenshot").replace(/"/g, "&quot;");
    if (style === "thumbLink") {
      return `<a href="${img.url}"><img src="${img.largeThumbnailUrl || img.thumbnailUrl}" alt="${alt}" /></a>`;
    }
    return `<img src="${img.url}" alt="${alt}" />`;
  }
  // Nexus BBCode
  if (style === "thumbLink") {
    return `[url=${img.url}][img]${img.largeThumbnailUrl || img.thumbnailUrl}[/img][/url]`;
  }
  if (style === "full") {
    return `[img]${img.url}[/img]`;
  }
  const caption = title ? `\n[size=2][i]${title}[/i][/size]` : "";
  return `[center][img]${img.url}[/img]${caption}[/center]`;
}

export function buildTemplateVarsFromManifest(
  manifest: SyncModManifest,
  gallery: AuthorNexusGalleryImage[],
  format: PageFormat
): PageTemplateVars {
  const legal = manifest.legal;
  const licenseLabel = legal?.licenseName || legal?.spdx || "All Rights Reserved";
  const licenseLine = legal?.licenseUrl
    ? format === "bbcode"
      ? `[b]License:[/b] [url=${legal.licenseUrl}]${licenseLabel}[/url]`
      : format === "markdown"
        ? `**License:** [${licenseLabel}](${legal.licenseUrl})`
        : `<p><strong>License:</strong> <a href="${legal.licenseUrl}">${licenseLabel}</a></p>`
    : format === "bbcode"
      ? `[b]License:[/b] ${licenseLabel}`
      : format === "markdown"
        ? `**License:** ${licenseLabel}`
        : `<p><strong>License:</strong> ${licenseLabel}</p>`;

  let permissionsBlock = licenseLine;
  if (legal?.permissions) {
    const rows = PERMISSION_LABELS.map((row) => {
      const val = stateLabel(legal.permissions![row.key]);
      if (format === "bbcode") return `[*][b]${row.label}:[/b] ${val}`;
      if (format === "markdown") return `- **${row.label}:** ${val}`;
      return `<li><strong>${row.label}:</strong> ${val}</li>`;
    });
    const creditLine = legal.permissions.creditRequired
      ? format === "bbcode"
        ? "[*][b]Attribution:[/b] Credit required"
        : format === "markdown"
          ? "- **Attribution:** Credit required"
          : "<li><strong>Attribution:</strong> Credit required</li>"
      : "";
    if (format === "bbcode") {
      permissionsBlock = `${licenseLine}\n[list]\n${[...rows, creditLine].filter(Boolean).join("\n")}\n[/list]`;
    } else if (format === "markdown") {
      permissionsBlock = `${licenseLine}\n\n${[...rows, creditLine].filter(Boolean).join("\n")}`;
    } else {
      permissionsBlock = `${licenseLine}\n<ul>\n${[...rows, creditLine].filter(Boolean).join("\n")}\n</ul>`;
    }
  }

  const exceptions = (legal?.sharingExceptions ?? []).filter((s) => s.trim().length > 0);
  const sharingExceptions = exceptions.length
    ? format === "bbcode"
      ? `[b]Sharing Exceptions:[/b]\n[list]\n${exceptions.map((e) => `[*]${e}`).join("\n")}\n[/list]`
      : format === "markdown"
        ? `**Sharing Exceptions:**\n${exceptions.map((e) => `- ${e}`).join("\n")}`
        : `<p><strong>Sharing Exceptions:</strong></p><ul>${exceptions.map((e) => `<li>${e}</li>`).join("")}</ul>`
    : "";

  const reqs = manifest.requires ?? [];
  const requirements = reqs.length
    ? format === "bbcode"
      ? `[list]\n${reqs
          .map((r) => {
            const label = r.url ? `[url=${r.url}]${r.name}[/url]` : `[b]${r.name}[/b]`;
            const extra = [r.minVersion ? `v${r.minVersion}+` : "", r.optional ? "Optional" : "", r.notes || ""]
              .filter(Boolean)
              .join(" · ");
            return `[*]${label}${extra ? ` — ${extra}` : ""}`;
          })
          .join("\n")}\n[/list]`
      : format === "markdown"
        ? reqs
            .map((r) => {
              const label = r.url ? `[${r.name}](${r.url})` : `**${r.name}**`;
              const extra = [r.minVersion ? `v${r.minVersion}+` : "", r.optional ? "Optional" : "", r.notes || ""]
                .filter(Boolean)
                .join(" · ");
              return `- ${label}${extra ? ` — ${extra}` : ""}`;
            })
            .join("\n")
        : `<ul>${reqs
            .map((r) => {
              const label = r.url ? `<a href="${r.url}">${r.name}</a>` : `<strong>${r.name}</strong>`;
              return `<li>${label}</li>`;
            })
            .join("")}</ul>`
    : format === "bbcode"
      ? "[list]\n[*]RuneSchema or UE4SS (as applicable)\n[/list]"
      : "- RuneSchema or UE4SS (as applicable)";

  const creds = legal?.credits ?? [];
  const credits = creds.length
    ? format === "bbcode"
      ? `[list]\n${creds
          .map((c) => {
            const who = c.url ? `[url=${c.url}]${c.name}[/url]` : `[b]${c.name}[/b]`;
            const meta = [c.role, c.license].filter(Boolean).join(" · ");
            return `[*]${who}${meta ? ` — ${meta}` : ""}`;
          })
          .join("\n")}\n[/list]`
      : format === "markdown"
        ? creds
            .map((c) => {
              const who = c.url ? `[${c.name}](${c.url})` : `**${c.name}**`;
              const meta = [c.role, c.license].filter(Boolean).join(" · ");
              return `- ${who}${meta ? ` — ${meta}` : ""}`;
            })
            .join("\n")
        : `<ul>${creds
            .map((c) => `<li>${c.url ? `<a href="${c.url}">${c.name}</a>` : c.name}</li>`)
            .join("")}</ul>`
    : format === "bbcode"
      ? `[list]\n[*]Created by [b]${manifest.mod.author || "Mod Author"}[/b].\n[/list]`
      : `- Created by **${manifest.mod.author || "Mod Author"}**.`;

  return {
    modName: manifest.mod.name || manifest.mod.id || "My Dragonwilds Mod",
    version: manifest.mod.version || "1.0.0",
    author: manifest.mod.author || "Mod Author",
    summary:
      manifest.mod.summary ||
      `${manifest.mod.name || manifest.mod.id || "This mod"} for RuneScape: Dragonwilds.`,
    license: licenseLabel,
    permissionsBlock,
    sharingExceptions,
    credits,
    requirements,
    gallery: formatGallerySnippet(gallery, format, "centered"),
    changelog:
      format === "bbcode"
        ? "[list]\n[*]Initial release.\n[/list]"
        : "- Initial release.",
  };
}

export function applyPageTemplate(text: string, vars: PageTemplateVars): string {
  const map: Record<string, string> = {
    MOD_NAME: vars.modName ?? "My Dragonwilds Mod",
    VERSION: vars.version ?? "1.0.0",
    AUTHOR: vars.author ?? "Mod Author",
    SUMMARY: vars.summary ?? "A RuneScape: Dragonwilds mod.",
    LICENSE: vars.license ?? "All Rights Reserved",
    PERMISSIONS_TABLE: vars.permissionsBlock ?? "[b]License:[/b] All Rights Reserved",
    SHARING_EXCEPTIONS: vars.sharingExceptions ?? "",
    CREDITS: vars.credits ?? "[list]\n[*]Created for RuneScape: Dragonwilds.\n[/list]",
    REQUIREMENTS: vars.requirements ?? "[list]\n[*]No additional requirements.\n[/list]",
    GALLERY: vars.gallery ?? "",
    CHANGELOG: vars.changelog ?? "[list]\n[*]Initial release.\n[/list]",
  };
  return text
    .replace(/\{\{([A-Z0-9_]+)\}\}/g, (match, key: string) =>
      Object.prototype.hasOwnProperty.call(map, key) ? map[key] : match
    )
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/**
 * Converts Nexus Mods BBCode cleanly into GitHub / CurseForge Markdown so
 * authors only have to write their mod page once.
 */
export function bbcodeToMarkdown(bbcode: string): string {
  let s = bbcode.replace(/\r\n/g, "\n");
  s = s.replace(/\[heading\]([\s\S]*?)\[\/heading\]/gi, (_, inner) => `\n## ${inner.trim()}\n`);
  s = s.replace(/\[line\]/gi, "\n---\n");
  s = s.replace(/\[b\]([\s\S]*?)\[\/b\]/gi, "**$1**");
  s = s.replace(/\[i\]([\s\S]*?)\[\/i\]/gi, "*$1*");
  s = s.replace(/\[s\]([\s\S]*?)\[\/s\]/gi, "~~$1~~");
  s = s.replace(/\[u\]([\s\S]*?)\[\/u\]/gi, "$1");
  s = s.replace(/\[code\]([\s\S]*?)\[\/code\]/gi, (_, inner) =>
    inner.includes("\n") ? `\n\`\`\`\n${inner.trim()}\n\`\`\`\n` : `\`${inner}\``
  );
  s = s.replace(/\[quote(?:=[^\]]*)?\]([\s\S]*?)\[\/quote\]/gi, (_, inner: string) =>
    inner
      .trim()
      .split("\n")
      .map((line) => `> ${line}`)
      .join("\n")
  );
  s = s.replace(/\[spoiler\]([\s\S]*?)\[\/spoiler\]/gi, (_, inner: string) =>
    `<details>\n<summary>Spoiler</summary>\n\n${inner.trim()}\n\n</details>`
  );
  s = s.replace(/\[url=([^\]]+)\]([\s\S]*?)\[\/url\]/gi, "[$2]($1)");
  s = s.replace(/\[url\]([^\[]+)\[\/url\]/gi, "<$1>");
  s = s.replace(/\[img\]([^\[]+)\[\/img\]/gi, "![Screenshot]($1)");
  s = s.replace(/\[youtube\]([^\[]+)\[\/youtube\]/gi, "https://www.youtube.com/watch?v=$1");
  s = s.replace(/\[list=1\]([\s\S]*?)\[\/list\]/gi, (_, inner: string) =>
    inner
      .split(/\[\*\]/i)
      .map((item) => item.replace(/\[\/\*\]/gi, "").trim())
      .filter(Boolean)
      .map((item, idx) => `${idx + 1}. ${item}`)
      .join("\n")
  );
  s = s.replace(/\[list\]([\s\S]*?)\[\/list\]/gi, (_, inner: string) =>
    inner
      .split(/\[\*\]/i)
      .map((item) => item.replace(/\[\/\*\]/gi, "").trim())
      .filter(Boolean)
      .map((item) => `- ${item}`)
      .join("\n")
  );
  s = s.replace(/\[\/?(?:center|left|right|size(?:=[^\]]*)?|color(?:=[^\]]*)?|font(?:=[^\]]*)?)\]/gi, "");
  return s.replace(/\n{3,}/g, "\n\n").trim();
}

/**
 * Extracts an 11-character YouTube video ID from a raw ID or YouTube URL.
 */
export function extractYouTubeVideoId(raw: string): string | null {
  const s = raw.trim();
  if (/^[A-Za-z0-9_-]{11}$/.test(s)) return s;
  const m = s.match(
    /(?:youtube\.com\/(?:watch\?.*?v=|embed\/|shorts\/)|youtu\.be\/)([A-Za-z0-9_-]{11})/i
  );
  return m ? m[1] : null;
}

/**
 * Renders a selectable visual YouTube video card for the WYSIWYG editor.
 * Uses `data-sync-media="youtube"` and `data-youtube-id` so `htmlToBbcode`
 * round-trips cleanly back to `[youtube]ID[/youtube]`.
 */
export function buildVisualYouTubeCardHtml(videoId: string): string {
  const safeId = videoId.replace(/[^A-Za-z0-9_-]/g, "").slice(0, 16);
  const thumb = `https://i.ytimg.com/vi/${safeId}/hqdefault.jpg`;
  return (
    `<div class="sync-media-box sync-youtube-card" data-sync-media="youtube" data-youtube-id="${safeId}" contenteditable="false" ` +
    `style="display:inline-block;position:relative;max-width:560px;width:100%;border-radius:10px;overflow:hidden;border:1px solid rgba(255,255,255,0.16);background:#09090b;margin:8px 0;cursor:pointer;vertical-align:top;text-align:left;">` +
    `<img src="${thumb}" alt="YouTube video ${safeId}" style="display:block;width:100%;aspect-ratio:16/9;object-fit:cover;pointer-events:none;margin:0;border-radius:0;" />` +
    `<div style="position:absolute;inset:0;display:flex;align-items:center;justify-content:center;background:linear-gradient(to top, rgba(0,0,0,0.75), rgba(0,0,0,0.14) 55%, transparent);pointer-events:none;">` +
    `<div style="width:54px;height:38px;border-radius:10px;background:#dc2626;display:flex;align-items:center;justify-content:center;box-shadow:0 4px 16px rgba(0,0,0,0.55);">` +
    `<span style="color:#ffffff;font-size:15px;line-height:1;margin-left:3px;">&#9654;</span>` +
    `</div></div>` +
    `<div style="position:absolute;left:10px;right:10px;bottom:8px;display:flex;align-items:center;justify-content:space-between;gap:8px;font-size:11px;font-weight:600;color:#f4f4f5;text-shadow:0 1px 4px rgba(0,0,0,0.95);pointer-events:none;">` +
    `<span>YouTube &middot; ${safeId}</span>` +
    `<span style="font-weight:500;opacity:0.85;">Click to select &amp; align</span>` +
    `</div></div>`
  );
}

/**
 * Converts Nexus Mods BBCode into clean CurseForge-safe HTML.
 */
export function bbcodeToHtml(bbcode: string): string {
  const esc = (raw: string) =>
    raw.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  let s = esc(cleanNexusLineBreaks(bbcode));
  s = s.replace(/\[heading\]([\s\S]*?)\[\/heading\]/gi, "<h2>$1</h2>");
  s = s.replace(/\[line\]/gi, "<hr />");
  s = s.replace(/\[center\]([\s\S]*?)\[\/center\]/gi, '<div style="text-align:center;">$1</div>');
  s = s.replace(/\[right\]([\s\S]*?)\[\/right\]/gi, '<div style="text-align:right;">$1</div>');
  s = s.replace(/\[left\]([\s\S]*?)\[\/left\]/gi, '<div style="text-align:left;">$1</div>');
  s = s.replace(/\[b\]([\s\S]*?)\[\/b\]/gi, "<strong>$1</strong>");
  s = s.replace(/\[i\]([\s\S]*?)\[\/i\]/gi, "<em>$1</em>");
  s = s.replace(/\[u\]([\s\S]*?)\[\/u\]/gi, "<u>$1</u>");
  s = s.replace(/\[s\]([\s\S]*?)\[\/s\]/gi, "<del>$1</del>");
  s = s.replace(/\[code\]([\s\S]*?)\[\/code\]/gi, "<pre><code>$1</code></pre>");
  s = s.replace(/\[quote(?:=[^\]]*)?\]([\s\S]*?)\[\/quote\]/gi, "<blockquote>$1</blockquote>");
  s = s.replace(/\[spoiler\]([\s\S]*?)\[\/spoiler\]/gi, "<details><summary>Spoiler</summary>$1</details>");
  s = s.replace(/\[youtube\]([^\[]+)\[\/youtube\]/gi, (_, raw: string) => {
    const id = extractYouTubeVideoId(raw);
    if (!id) return raw;
    return `<a href="https://www.youtube.com/watch?v=${id}"><img src="https://i.ytimg.com/vi/${id}/hqdefault.jpg" alt="YouTube Video" /></a>`;
  });
  s = s.replace(/\[url=(https?:\/\/[^\]]+)\]([\s\S]*?)\[\/url\]/gi, '<a href="$1">$2</a>');
  s = s.replace(/\[img\](https?:\/\/[^\[]+)\[\/img\]/gi, '<img src="$1" alt="Screenshot" />');
  const formatListItems = (inner: string) =>
    inner
      .split(/\[\*\]/i)
      .map((x) => x.replace(/\[\/\*\]/gi, "").replace(/^[\s\u00a0]+|[\s\u00a0]+$/g, ""))
      .filter((x) => x.length > 0)
      .map((x) => `<li>${x}</li>`)
      .join("");
  s = s.replace(/\[list=1\]([\s\S]*?)\[\/list\]/gi, (_, inner: string) => {
    const items = formatListItems(inner);
    return items ? `<ol>${items}</ol>` : "";
  });
  s = s.replace(/\[list\]([\s\S]*?)\[\/list\]/gi, (_, inner: string) => {
    const items = formatListItems(inner);
    return items ? `<ul>${items}</ul>` : "";
  });
  s = s.replace(/\[\/?(?:left|right|size(?:=[^\]]*)?|color(?:=[^\]]*)?|font(?:=[^\]]*)?)\]/gi, "");
  return s.replace(/\n{2,}/g, "<br /><br />\n").replace(/\n/g, "<br />\n").trim();
}

function decodeHtmlEntities(raw: string): string {
  return raw
    .replace(/&nbsp;/gi, " ")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&amp;/gi, "&");
}

/**
 * Converts CurseForge HTML descriptions into clean Nexus Mods BBCode so authors
 * can pull a CurseForge mod page and copy/sync it straight onto Nexus Mods.
 */
export function htmlToBbcode(html: string): string {
  let s = html.replace(/\r\n/g, "\n");
  // Strip script/style blocks completely
  s = s.replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1>/gi, "");
  // Convert visual YouTube cards (data-sync-media="youtube") back into [youtube]ID[/youtube]
  // BEFORE stripping inner <img> or wrapper <div>s!
  {
    const markerRe = /<div\b[^>]*data-sync-media=["']youtube["'][^>]*>/i;
    let guard = 0;
    while (guard++ < 200) {
      const match = markerRe.exec(s);
      if (!match || match.index === undefined) break;
      const start = match.index;
      const openTag = match[0];
      const idMatch = openTag.match(/data-youtube-id=["']([A-Za-z0-9_-]{6,20})["']/i);
      const vid = idMatch ? idMatch[1] : "";
      // Walk balanced nested <div> ... </div> so the entire card is replaced cleanly
      let depth = 1;
      let cursor = start + openTag.length;
      const tagRe = /<\/?div\b[^>]*>/gi;
      tagRe.lastIndex = cursor;
      let end = s.length;
      let tMatch: RegExpExecArray | null;
      while ((tMatch = tagRe.exec(s)) !== null) {
        if (tMatch[0].startsWith("</")) {
          depth -= 1;
          if (depth === 0) {
            end = tMatch.index + tMatch[0].length;
            break;
          }
        } else {
          depth += 1;
        }
      }
      const replacement = vid ? `[youtube]${vid}[/youtube]` : "";
      s = s.slice(0, start) + replacement + s.slice(end);
    }
  }
  // Font tags from contentEditable execCommand (color / size)
  s = s.replace(
    /<font\b[^>]*\bcolor=["']([^"']+)["'][^>]*>([\s\S]*?)<\/font>/gi,
    (_, color: string, inner: string) => `[color=${color.trim()}]${inner}[/color]`
  );
  s = s.replace(
    /<font\b[^>]*\bsize=["']([1-7])["'][^>]*>([\s\S]*?)<\/font>/gi,
    (_, sz: string, inner: string) => `[size=${Math.min(6, Math.max(1, Number(sz) || 3))}]${inner}[/size]`
  );
  // Span inline color & font-size styles -> [color=#...] / [size=N] (innermost-first for nested spans!)
  for (let pass = 0; pass < 4; pass++) {
    const before = s;
    s = s.replace(
      /<span\b[^>]*style=["']([^"']+)["'][^>]*>((?:(?!<span\b)[\s\S])*?)<\/span>/gi,
      (_, styleStr: string, inner: string) => {
        let out = inner;
        const colorMatch = styleStr.match(/(?:^|;)\s*color\s*:\s*([^;]+)/i);
        const sizeMatch = styleStr.match(/(?:^|;)\s*font-size\s*:\s*(\d+(?:\.\d+)?)(px|rem|em)?/i);
        const boldMatch = /(?:^|;)\s*font-weight\s*:\s*(?:bold|[6-9]00)/i.test(styleStr);
        const italicMatch = /(?:^|;)\s*font-style\s*:\s*italic/i.test(styleStr);
        const underlineMatch = /(?:^|;)\s*text-decoration[^;]*underline/i.test(styleStr);
        const strikeMatch = /(?:^|;)\s*text-decoration[^;]*line-through/i.test(styleStr);
        if (boldMatch) out = `[b]${out}[/b]`;
        if (italicMatch) out = `[i]${out}[/i]`;
        if (underlineMatch) out = `[u]${out}[/u]`;
        if (strikeMatch) out = `[s]${out}[/s]`;
        if (colorMatch) {
          const rawColor = colorMatch[1].trim();
          const hex = rgbCssToHex(rawColor);
          if (hex) out = `[color=${hex}]${out}[/color]`;
        }
        if (sizeMatch) {
          const val = parseFloat(sizeMatch[1]);
          const unit = (sizeMatch[2] || "px").toLowerCase();
          const px = unit === "px" ? val : val * 16;
          const bbSize = px <= 11 ? 1 : px <= 13 ? 2 : px <= 15 ? 3 : px <= 19 ? 4 : px <= 24 ? 5 : 6;
          out = `[size=${bbSize}]${out}[/size]`;
        }
        return out;
      }
    );
    if (s === before) break;
  }
  // Headings -> [heading] (preserving center/right alignment if set via Word toolbar!)
  s = s.replace(/<h([1-6])([^>]*)>([\s\S]*?)<\/h\1>/gi, (_, _lvl: string, attrs: string, inner: string) => {
    const clean = inner.replace(/<[^>]+>/g, "").trim();
    if (!clean) return "";
    if (/text-align\s*:\s*center|align=["']?center/i.test(attrs)) {
      return `\n[center][heading]${clean}[/heading][/center]\n`;
    }
    if (/text-align\s*:\s*right|align=["']?right/i.test(attrs)) {
      return `\n[right][heading]${clean}[/heading][/right]\n`;
    }
    return `\n[heading]${clean}[/heading]\n`;
  });
  // Horizontal rules
  s = s.replace(/<hr\s*\/?>/gi, "\n[line]\n");
  // Code blocks & inline code
  s = s.replace(/<pre[^>]*>\s*<code[^>]*>([\s\S]*?)<\/code>\s*<\/pre>/gi, (_, inner: string) =>
    `\n[code]\n${inner.trim()}\n[/code]\n`
  );
  s = s.replace(/<code[^>]*>([\s\S]*?)<\/code>/gi, "[code]$1[/code]");
  // Blockquotes & details/spoilers
  s = s.replace(/<blockquote[^>]*>([\s\S]*?)<\/blockquote>/gi, (_, inner: string) =>
    `\n[quote]${inner.trim()}[/quote]\n`
  );
  s = s.replace(
    /<details[^>]*>(?:\s*<summary[^>]*>[\s\S]*?<\/summary>)?([\s\S]*?)<\/details>/gi,
    (_, inner: string) => `\n[spoiler]\n${inner.trim()}\n[/spoiler]\n`
  );
  // Images (before links so clickable thumbnails preserve [url=...][img]...[/img][/url])
  s = s.replace(/<img\b[^>]*\bsrc=["']([^"']+)["'][^>]*\/?>/gi, (_, src: string) =>
    `[img]${src.trim()}[/img]`
  );
  // Anchors
  s = s.replace(
    /<a\b[^>]*\bhref=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi,
    (_, href: string, text: string) => {
      const cleanHref = href.trim();
      const cleanText = text.trim();
      if (!/^https?:\/\//i.test(cleanHref)) return cleanText;
      return `[url=${cleanHref}]${cleanText || cleanHref}[/url]`;
    }
  );
  // Inline emphasis
  s = s.replace(/<(strong|b)\b[^>]*>([\s\S]*?)<\/\1>/gi, "[b]$2[/b]");
  s = s.replace(/<(em|i)\b[^>]*>([\s\S]*?)<\/\1>/gi, "[i]$2[/i]");
  s = s.replace(/<u\b[^>]*>([\s\S]*?)<\/u>/gi, "[u]$1[/u]");
  s = s.replace(/<(del|s|strike)\b[^>]*>([\s\S]*?)<\/\1>/gi, "[s]$2[/s]");
  // Centered / Right-aligned blocks (supports style="text-align:..." AND align="..." AND <center>)
  s = s.replace(
    /<center\b[^>]*>([\s\S]*?)<\/center>/gi,
    (_, inner: string) => `\n[center]${inner.trim()}[/center]\n`
  );
  s = s.replace(
    /<(div|p)\b[^>]*(?:text-align\s*:\s*center|align=["']?center)[^>]*>([\s\S]*?)<\/\1>/gi,
    (_, __, inner: string) => `\n[center]${inner.trim()}[/center]\n`
  );
  s = s.replace(
    /<(div|p)\b[^>]*(?:text-align\s*:\s*right|align=["']?right)[^>]*>([\s\S]*?)<\/\1>/gi,
    (_, __, inner: string) => `\n[right]${inner.trim()}[/right]\n`
  );
  // Ordered & unordered lists
  s = s.replace(/<ol\b[^>]*>([\s\S]*?)<\/ol>/gi, (_, inner: string) => {
    const items = [...inner.matchAll(/<li\b[^>]*>([\s\S]*?)<\/li>/gi)]
      .map((m) => `[*]${m[1].replace(/<\/?p[^>]*>/gi, "").trim()}`)
      .filter(Boolean);
    return items.length ? `\n[list=1]\n${items.join("\n")}\n[/list]\n` : "";
  });
  s = s.replace(/<ul\b[^>]*>([\s\S]*?)<\/ul>/gi, (_, inner: string) => {
    const items = [...inner.matchAll(/<li\b[^>]*>([\s\S]*?)<\/li>/gi)]
      .map((m) => `[*]${m[1].replace(/<\/?p[^>]*>/gi, "").trim()}`)
      .filter(Boolean);
    return items.length ? `\n[list]\n${items.join("\n")}\n[/list]\n` : "";
  });
  // Line breaks & paragraphs
  s = s.replace(/<br\s*\/?>/gi, "\n");
  s = s.replace(/<\/(p|div|figure|figcaption|tr)>/gi, "\n");
  s = s.replace(/<(p|div|figure|figcaption|span|table|thead|tbody|tr|td|th)[^>]*>/gi, "");
  // Strip any remaining unknown tags
  s = s.replace(/<[^>]+>/g, "");
  return decodeHtmlEntities(s)
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function rgbCssToHex(raw: string): string | null {
  const trimmed = raw.trim();
  if (/^#[0-9a-f]{3,8}$/i.test(trimmed)) return trimmed.toUpperCase();
  const m = trimmed.match(/^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/i);
  if (!m) return null;
  const toHex = (n: string) =>
    Math.max(0, Math.min(255, Number(n) || 0))
      .toString(16)
      .padStart(2, "0")
      .toUpperCase();
  return `#${toHex(m[1])}${toHex(m[2])}${toHex(m[3])}`;
}

const BBCODE_SIZE_PX: Record<number, number> = {
  1: 11,
  2: 12,
  3: 14,
  4: 18,
  5: 22,
  6: 28,
};

/**
 * Cleans raw Nexus `<br />` tags into standard newlines so authors can edit
 * pulled Nexus descriptions cleanly without HTML break clutter.
 */
export function cleanNexusLineBreaks(bbcode: string): string {
  return bbcode
    .replace(/\r\n/g, "\n")
    .replace(/<br\s*\/?>\s*\n?/gi, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/**
 * Converts Nexus BBCode into safe visual HTML suitable for the editable WYSIWYG
 * surface (preserving colors, sizes, alignment, headings, lists, links, images).
 */
export function bbcodeToVisualHtml(bbcode: string): string {
  const esc = (raw: string) =>
    raw.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  let s = cleanNexusLineBreaks(bbcode);
  s = esc(s);
  s = s.replace(/\[heading\]([\s\S]*?)\[\/heading\]/gi, "<h2>$1</h2>");
  s = s.replace(/\[line\]/gi, "<hr />");
  s = s.replace(/\[center\]([\s\S]*?)\[\/center\]/gi, '<div style="text-align:center;">$1</div>');
  s = s.replace(/\[right\]([\s\S]*?)\[\/right\]/gi, '<div style="text-align:right;">$1</div>');
  s = s.replace(/\[left\]([\s\S]*?)\[\/left\]/gi, '<div style="text-align:left;">$1</div>');
  // Apply color & size recursively up to 3 passes for nested tags
  for (let pass = 0; pass < 3; pass++) {
    s = s.replace(
      /\[color=(#[0-9a-f]{3,8}|[a-z]{3,20})\]([\s\S]*?)\[\/color\]/gi,
      (_, c: string, inner: string) => `<span style="color:${c};">${inner}</span>`
    );
    s = s.replace(
      /\[size=([1-6])\]([\s\S]*?)\[\/size\]/gi,
      (_, n: string, inner: string) => {
        const px = BBCODE_SIZE_PX[Number(n)] ?? 14;
        return `<span style="font-size:${px}px;">${inner}</span>`;
      }
    );
  }
  s = s.replace(/\[b\]([\s\S]*?)\[\/b\]/gi, "<strong>$1</strong>");
  s = s.replace(/\[i\]([\s\S]*?)\[\/i\]/gi, "<em>$1</em>");
  s = s.replace(/\[u\]([\s\S]*?)\[\/u\]/gi, "<u>$1</u>");
  s = s.replace(/\[s\]([\s\S]*?)\[\/s\]/gi, "<del>$1</del>");
  s = s.replace(/\[code\]([\s\S]*?)\[\/code\]/gi, "<pre><code>$1</code></pre>");
  s = s.replace(/\[quote(?:=[^\]]*)?\]([\s\S]*?)\[\/quote\]/gi, "<blockquote>$1</blockquote>");
  s = s.replace(
    /\[spoiler\]([\s\S]*?)\[\/spoiler\]/gi,
    "<details open><summary>Spoiler</summary>$1</details>"
  );
  s = s.replace(/\[youtube\]([^\[]+)\[\/youtube\]/gi, (_, raw: string) => {
    const id = extractYouTubeVideoId(raw);
    return id ? buildVisualYouTubeCardHtml(id) : `[youtube]${raw}[/youtube]`;
  });
  s = s.replace(
    /\[url=(https?:\/\/[^\]]+)\]([\s\S]*?)\[\/url\]/gi,
    '<a href="$1">$2</a>'
  );
  s = s.replace(
    /\[img\](https?:\/\/[^\[]+)\[\/img\]/gi,
    '<img src="$1" alt="Screenshot" style="display:inline-block;max-width:100%;border-radius:8px;margin:6px 0;cursor:pointer;vertical-align:top;" />'
  );
  const formatVisualListItems = (inner: string) =>
    inner
      .split(/\[\*\]/i)
      .map((x) => x.replace(/\[\/\*\]/gi, "").replace(/^[\s\u00a0]+|[\s\u00a0]+$/g, ""))
      .filter((x) => x.length > 0)
      .map((x) => `<li>${x}</li>`)
      .join("");
  s = s.replace(/\[list=1\]([\s\S]*?)\[\/list\]/gi, (_, inner: string) => {
    const items = formatVisualListItems(inner);
    return items ? `<ol>${items}</ol>` : "";
  });
  s = s.replace(/\[list\]([\s\S]*?)\[\/list\]/gi, (_, inner: string) => {
    const items = formatVisualListItems(inner);
    return items ? `<ul>${items}</ul>` : "";
  });
  return s.replace(/\n/g, "<br />");
}

/**
 * Sanitizes HTML edited inside contentEditable before storing in CurseForge HTML,
 * stripping internal editor selection markers and converting visual YouTube cards
 * into clean CurseForge-compatible linked thumbnails.
 */
export function sanitizeEditableHtml(html: string): string {
  let s = html
    .replace(/<(script|style|iframe|object|embed)\b[^>]*>[\s\S]*?<\/\1>/gi, "")
    .replace(/\son[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, "")
    .replace(/\sdata-sync-selected=["'][^"']*["']/gi, "")
    .replace(/javascript:/gi, "");
  return s.trim();
}

/**
 * Converts editor-only YouTube cards into standard clickable CurseForge thumbnails
 * when saving in HTML mode.
 */
export function finalizeVisualHtmlForHtmlMode(html: string): string {
  let s = sanitizeEditableHtml(html);
  const markerRe = /<div\b[^>]*data-sync-media=["']youtube["'][^>]*>/i;
  let guard = 0;
  while (guard++ < 200) {
    const match = markerRe.exec(s);
    if (!match || match.index === undefined) break;
    const start = match.index;
    const openTag = match[0];
    const idMatch = openTag.match(/data-youtube-id=["']([A-Za-z0-9_-]{6,20})["']/i);
    const vid = idMatch ? idMatch[1] : "";
    let depth = 1;
    let cursor = start + openTag.length;
    const tagRe = /<\/?div\b[^>]*>/gi;
    tagRe.lastIndex = cursor;
    let end = s.length;
    let tMatch: RegExpExecArray | null;
    while ((tMatch = tagRe.exec(s)) !== null) {
      if (tMatch[0].startsWith("</")) {
        depth -= 1;
        if (depth === 0) {
          end = tMatch.index + tMatch[0].length;
          break;
        }
      } else {
        depth += 1;
      }
    }
    const replacement = vid
      ? `<a href="https://www.youtube.com/watch?v=${vid}"><img src="https://i.ytimg.com/vi/${vid}/hqdefault.jpg" alt="YouTube Video" /></a>`
      : "";
    s = s.slice(0, start) + replacement + s.slice(end);
  }
  return s.trim();
}

/**
 * Upgrades clickable YouTube thumbnail links in CurseForge HTML into visual
 * selectable YouTube video cards inside the WYSIWYG editor.
 */
export function prepareHtmlForVisualEditor(html: string): string {
  let s = sanitizeEditableHtml(html);
  s = s.replace(
    /<a\b[^>]*href=["']https?:\/\/(?:www\.)?(?:youtube\.com\/watch\?[^"']*v=|youtu\.be\/)([A-Za-z0-9_-]{11})[^"']*["'][^>]*>\s*<img\b[^>]*i\.ytimg\.com[^>]*\/?>\s*<\/a>/gi,
    (_, id: string) => buildVisualYouTubeCardHtml(id)
  );
  return s;
}

export type DescriptionParityStatus =
  | "synced"
  | "out_of_sync"
  | "missing_cf"
  | "missing_nexus"
  | "empty";

export interface PlatformParityReport {
  scorePct: number;
  descriptionStatus: DescriptionParityStatus;
  hasNexus: boolean;
  hasCurseForge: boolean;
  nexusImagesCount: number;
  cfImagesCount: number;
  nexusUrlsInCfHtml: number;
  cfUrlsInNexusBbcode: number;
  summaryReady: boolean;
}

function normalizeForParity(raw: string): string {
  return raw
    .replace(/<[^>]+>/g, " ")
    .replace(/\[[^\]]+\]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

export function computePlatformParity(input: {
  hasNexus: boolean;
  hasCurseForge: boolean;
  nexusSummary: string;
  nexusBbcode: string;
  cfHtml: string;
  nexusImagesCount: number;
  cfImagesCount: number;
}): PlatformParityReport {
  const nxHasText = input.nexusBbcode.trim().length > 0;
  const cfHasText = input.cfHtml.trim().length > 0;

  let descriptionStatus: DescriptionParityStatus = "empty";
  if (nxHasText && !cfHasText) {
    descriptionStatus = "missing_cf";
  } else if (!nxHasText && cfHasText) {
    descriptionStatus = "missing_nexus";
  } else if (nxHasText && cfHasText) {
    const nxNorm = normalizeForParity(bbcodeToHtml(input.nexusBbcode));
    const cfNorm = normalizeForParity(input.cfHtml);
    descriptionStatus = nxNorm === cfNorm ? "synced" : "out_of_sync";
  }

  const nexusUrlsInCfHtml = (
    input.cfHtml.match(/https?:\/\/[^"'\s<>]*nexusmods\.com[^"'\s<>]*/gi) ?? []
  ).length;
  const cfUrlsInNexusBbcode = (
    input.nexusBbcode.match(/https?:\/\/[^\]\s]*forgecdn\.net[^\]\s]*/gi) ?? []
  ).length;

  const summaryReady = input.nexusSummary.trim().length > 0;

  // Score out of 5 concrete parity checks
  let passed = 0;
  if (input.hasNexus && input.hasCurseForge) passed += 1;
  if (summaryReady) passed += 1;
  if (descriptionStatus === "synced") passed += 1;
  if (
    input.nexusImagesCount > 0 &&
    input.cfImagesCount >= input.nexusImagesCount
  ) {
    passed += 1;
  } else if (input.nexusImagesCount === 0 && input.cfImagesCount === 0) {
    passed += 1;
  }
  if (nexusUrlsInCfHtml === 0 && cfUrlsInNexusBbcode === 0) passed += 1;

  return {
    scorePct: Math.round((passed / 5) * 100),
    descriptionStatus,
    hasNexus: input.hasNexus,
    hasCurseForge: input.hasCurseForge,
    nexusImagesCount: input.nexusImagesCount,
    cfImagesCount: input.cfImagesCount,
    nexusUrlsInCfHtml,
    cfUrlsInNexusBbcode,
    summaryReady,
  };
}

/**
 * Replaces ordered gallery URLs from one platform with matching ordered gallery
 * URLs from the target platform (e.g., Nexus CDN -> CurseForge ForgeCDN after
 * uploading the downloaded gallery screenshots to CurseForge).
 */
export function remapGalleryImageUrls(
  markup: string,
  sourceImages: AuthorNexusGalleryImage[],
  targetImages: AuthorNexusGalleryImage[]
): { updated: string; replacedCount: number } {
  const count = Math.min(sourceImages.length, targetImages.length);
  let updated = markup;
  let replacedCount = 0;
  for (let i = 0; i < count; i++) {
    const src = sourceImages[i];
    const dst = targetImages[i];
    const candidates = [src.url, src.largeThumbnailUrl, src.thumbnailUrl].filter(Boolean);
    for (const oldUrl of candidates) {
      if (oldUrl && updated.includes(oldUrl)) {
        updated = updated.split(oldUrl).join(dst.url);
        replacedCount += 1;
      }
    }
  }
  return { updated, replacedCount };
}

export interface PageLintIssue {
  severity: "warning" | "info";
  message: string;
}

export interface PageLintReport {
  words: number;
  chars: number;
  headings: number;
  images: number;
  issues: PageLintIssue[];
}

/**
 * Live pre-publish linter for Nexus BBCode and CurseForge HTML mod pages.
 * Catches unclosed tags, leftover template placeholders, and cross-hosted images.
 */
export function lintModPageMarkup(
  text: string,
  format: "bbcode" | "html"
): PageLintReport {
  const issues: PageLintIssue[] = [];
  const plain = text
    .replace(/<[^>]+>/g, " ")
    .replace(/\[[^\]]+\]/g, " ")
    .trim();
  const words = plain ? plain.split(/\s+/).filter(Boolean).length : 0;
  const chars = text.length;

  const placeholders = text.match(/\{\{[A-Z0-9_]+\}\}/g) ?? [];
  if (placeholders.length > 0) {
    const uniq = Array.from(new Set(placeholders)).slice(0, 3).join(", ");
    issues.push({
      severity: "warning",
      message: `Unfilled template placeholder${placeholders.length === 1 ? "" : "s"}: ${uniq}`,
    });
  }

  let headings = 0;
  let images = 0;

  if (format === "bbcode") {
    headings = (text.match(/\[heading\]/gi) ?? []).length;
    images = (text.match(/\[img\]/gi) ?? []).length;
    const pairedTags = [
      "heading",
      "b",
      "i",
      "u",
      "center",
      "list",
      "url",
      "spoiler",
      "quote",
      "code",
    ];
    for (const tag of pairedTags) {
      const opens = (
        text.match(new RegExp(`\\[${tag}(?:=[^\\]]*)?\\]`, "gi")) ?? []
      ).length;
      const closes = (text.match(new RegExp(`\\[\\/${tag}\\]`, "gi")) ?? []).length;
      if (opens !== closes) {
        issues.push({
          severity: "warning",
          message: `Unbalanced [${tag}] tag (${opens} open, ${closes} close).`,
        });
      }
    }
    const cfUrls = (text.match(/https?:\/\/[^\]\s]*forgecdn\.net/gi) ?? []).length;
    if (cfUrls > 0) {
      issues.push({
        severity: "info",
        message: `${cfUrls} CurseForge-hosted image URL(s) referenced in Nexus BBCode.`,
      });
    }
  } else {
    headings = (text.match(/<h[1-6]\b/gi) ?? []).length;
    images = (text.match(/<img\b/gi) ?? []).length;
    const pairedHtml = ["h2", "h3", "strong", "em", "ul", "ol", "a", "blockquote", "details"];
    for (const tag of pairedHtml) {
      const opens = (text.match(new RegExp(`<${tag}\\b[^>]*>`, "gi")) ?? []).length;
      const closes = (text.match(new RegExp(`<\\/${tag}>`, "gi")) ?? []).length;
      if (opens !== closes) {
        issues.push({
          severity: "warning",
          message: `Unbalanced <${tag}> tag (${opens} open, ${closes} close).`,
        });
      }
    }
    const nxUrls = (text.match(/https?:\/\/[^"'\s<>]*nexusmods\.com/gi) ?? []).length;
    if (nxUrls > 0) {
      issues.push({
        severity: "info",
        message: `${nxUrls} Nexus-hosted image URL(s) in CurseForge HTML (swap under Port & Parity once uploaded to CF).`,
      });
    }
  }

  return { words, chars, headings, images, issues };
}

/**
 * Clones a mod page's visual layout/appearance onto another mod by replacing
 * the source mod's title cleanly while keeping all BBCode/HTML styling, colors,
 * sizes, headings, lists, and sections intact. Optionally strips source-specific
 * [img] / <img> tags so the target mod starts with clean image slots.
 */
export function cloneModAppearance(
  sourceMarkup: string,
  sourceModName: string,
  targetModName: string,
  options?: { stripImages?: boolean }
): string {
  let out = sourceMarkup || "";
  const srcName = sourceModName.trim();
  const dstName = targetModName.trim();
  if (srcName && dstName && srcName.toLowerCase() !== dstName.toLowerCase()) {
    const escaped = srcName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    out = out.replace(new RegExp(escaped, "gi"), dstName);
  }
  if (options?.stripImages) {
    out = out
      .replace(/\[img\][\s\S]*?\[\/img\]/gi, "")
      .replace(/<img\b[^>]*\/?>/gi, "")
      .replace(/\n{3,}/g, "\n\n")
      .trim();
  }
  return out;
}


