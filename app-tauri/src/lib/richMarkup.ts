/**
 * Safe, zero-dependency BBCode + HTML + Markdown-lite AST parser for
 * Nexus Mods, CurseForge, GitHub, and FOMOD mod & file descriptions.
 *
 * Security invariants:
 * - Never produces raw HTML for dangerouslySetInnerHTML; consumers render the AST directly.
 * - Drops <script>, <style>, <object>, <embed>, <form>, <svg>, and unknown unsafe tags.
 * - Only allows http:// and https:// URLs on links, images, and YouTube embeds.
 * - Sanitizes CSS colors and clamps font sizes to legible ranges on dark themes.
 */

export type RichNode =
  | { type: "text"; text: string }
  | { type: "br" }
  | { type: "hr" }
  | { type: "heading"; level: 1 | 2 | 3 | 4; children: RichNode[] }
  | { type: "paragraph"; align?: "left" | "center" | "right"; children: RichNode[] }
  | { type: "align"; align: "left" | "center" | "right"; children: RichNode[] }
  | { type: "bold"; children: RichNode[] }
  | { type: "italic"; children: RichNode[] }
  | { type: "underline"; children: RichNode[] }
  | { type: "strike"; children: RichNode[] }
  | { type: "sub"; children: RichNode[] }
  | { type: "sup"; children: RichNode[] }
  | { type: "inlineCode"; text: string }
  | { type: "codeBlock"; lang?: string; text: string }
  | { type: "color"; color: string; children: RichNode[] }
  | { type: "size"; scale: "xs" | "sm" | "base" | "lg" | "xl" | "2xl"; children: RichNode[] }
  | { type: "link"; href: string; children: RichNode[] }
  | { type: "image"; src: string; alt?: string; width?: number }
  | { type: "youtube"; videoId: string; url: string }
  | { type: "list"; ordered: boolean; items: RichNode[][] }
  | { type: "quote"; author?: string; children: RichNode[] }
  | { type: "spoiler"; title?: string; children: RichNode[] }
  | { type: "table"; rows: { cells: { header: boolean; children: RichNode[] }[] }[] };

const NAMED_ENTITIES: Record<string, string> = {
  nbsp: " ",
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  mdash: "—",
  ndash: "–",
  hellip: "…",
  bull: "•",
  copy: "©",
  reg: "®",
  trade: "™",
  lsquo: "‘",
  rsquo: "’",
  ldquo: "“",
  rdquo: "”",
  middot: "·",
  times: "×",
  rarr: "→",
  larr: "←",
};

export function decodeHtmlEntities(input: string): string {
  if (!input.includes("&")) return input;
  return input.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (match, body: string) => {
    const low = body.toLowerCase();
    if (low.startsWith("#x")) {
      const cp = Number.parseInt(low.slice(2), 16);
      if (Number.isFinite(cp) && cp > 0 && cp <= 0x10ffff) {
        try {
          return String.fromCodePoint(cp);
        } catch {
          return match;
        }
      }
      return match;
    }
    if (low.startsWith("#")) {
      const cp = Number.parseInt(low.slice(1), 10);
      if (Number.isFinite(cp) && cp > 0 && cp <= 0x10ffff) {
        try {
          return String.fromCodePoint(cp);
        } catch {
          return match;
        }
      }
      return match;
    }
    return NAMED_ENTITIES[low] ?? match;
  });
}

export function sanitizeUrl(raw: string | undefined | null): string | null {
  if (!raw) return null;
  const trimmed = decodeHtmlEntities(raw).trim().replace(/^["']|["']$/g, "");
  if (!trimmed) return null;
  // Support protocol-relative https URLs
  const normalized = trimmed.startsWith("//") ? `https:${trimmed}` : trimmed;
  if (!/^https?:\/\/[^\s<>"']+$/i.test(normalized)) return null;
  try {
    const u = new URL(normalized);
    if (u.protocol !== "http:" && u.protocol !== "https:") return null;
    return u.toString();
  } catch {
    return null;
  }
}

export function extractYouTubeId(raw: string): string | null {
  const s = decodeHtmlEntities(raw).trim();
  if (!s) return null;
  if (/^[a-zA-Z0-9_-]{11}$/.test(s)) return s;
  const m =
    s.match(/(?:youtube\.com\/(?:watch\?v=|embed\/|shorts\/)|youtu\.be\/)([a-zA-Z0-9_-]{11})/i);
  return m ? m[1] : null;
}

const SAFE_NAMED_COLORS = new Set([
  "white",
  "silver",
  "gray",
  "grey",
  "lightgray",
  "lightgrey",
  "red",
  "crimson",
  "coral",
  "salmon",
  "tomato",
  "orangered",
  "orange",
  "darkorange",
  "gold",
  "yellow",
  "khaki",
  "lemonchiffon",
  "lime",
  "limegreen",
  "lightgreen",
  "green",
  "mediumseagreen",
  "springgreen",
  "seagreen",
  "olive",
  "teal",
  "cyan",
  "aqua",
  "turquoise",
  "skyblue",
  "deepskyblue",
  "dodgerblue",
  "cornflowerblue",
  "royalblue",
  "steelblue",
  "lightblue",
  "blue",
  "indigo",
  "mediumpurple",
  "purple",
  "violet",
  "plum",
  "orchid",
  "magenta",
  "fuchsia",
  "hotpink",
  "deeppink",
  "pink",
  "lightpink",
  "tan",
  "wheat",
  "peru",
  "sandybrown",
  "chocolate",
  "burlywood",
]);

function isTooDarkForDarkBg(hex: string): boolean {
  const h = hex.replace("#", "");
  let r = 0,
    g = 0,
    b = 0;
  if (h.length === 3) {
    r = Number.parseInt(h[0] + h[0], 16);
    g = Number.parseInt(h[1] + h[1], 16);
    b = Number.parseInt(h[2] + h[2], 16);
  } else if (h.length === 6) {
    r = Number.parseInt(h.slice(0, 2), 16);
    g = Number.parseInt(h.slice(2, 4), 16);
    b = Number.parseInt(h.slice(4, 6), 16);
  } else {
    return false;
  }
  const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  return lum < 52;
}

export function sanitizeColor(raw: string | undefined | null): string | null {
  if (!raw) return null;
  const s = decodeHtmlEntities(raw).trim().replace(/^["']|["']$/g, "");
  if (!s) return null;
  if (/^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i.test(s)) {
    return isTooDarkForDarkBg(s) ? null : s;
  }
  const rgb = s.match(/^rgb\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})\s*\)$/i);
  if (rgb) {
    const r = Math.min(255, Number(rgb[1]));
    const g = Math.min(255, Number(rgb[2]));
    const b = Math.min(255, Number(rgb[3]));
    if (0.2126 * r + 0.7152 * g + 0.0722 * b < 52) return null;
    return `rgb(${r}, ${g}, ${b})`;
  }
  const low = s.toLowerCase();
  if (SAFE_NAMED_COLORS.has(low)) return low;
  return null;
}

function mapSizeToScale(raw: string | undefined | null): "xs" | "sm" | "base" | "lg" | "xl" | "2xl" | null {
  if (!raw) return null;
  const s = raw.trim().replace(/^["']|["']$/g, "").toLowerCase();
  const px = s.match(/^(\d+(?:\.\d+)?)px$/);
  if (px) {
    const n = Number(px[1]);
    if (n <= 11) return "xs";
    if (n <= 13) return "sm";
    if (n <= 16) return "base";
    if (n <= 19) return "lg";
    if (n <= 24) return "xl";
    return "2xl";
  }
  const pct = s.match(/^(\d+)%$/);
  if (pct) {
    const n = Number(pct[1]);
    if (n <= 80) return "xs";
    if (n <= 95) return "sm";
    if (n <= 110) return "base";
    if (n <= 135) return "lg";
    if (n <= 170) return "xl";
    return "2xl";
  }
  const num = Number.parseInt(s, 10);
  if (Number.isFinite(num)) {
    // Nexus / phpBB uses 1..7 or 8..36
    if (num <= 1) return "xs";
    if (num === 2) return "sm";
    if (num === 3) return "base";
    if (num === 4) return "lg";
    if (num === 5) return "xl";
    if (num === 6 || num === 7) return "2xl";
    if (num <= 11) return "xs";
    if (num <= 13) return "sm";
    if (num <= 16) return "base";
    if (num <= 20) return "lg";
    if (num <= 26) return "xl";
    return "2xl";
  }
  return null;
}

type Token =
  | { kind: "text"; value: string }
  | { kind: "open"; syntax: "bb" | "html"; name: string; arg?: string; attrs: Record<string, string>; selfClosing: boolean; raw: string }
  | { kind: "close"; syntax: "bb" | "html"; name: string; raw: string };

const BB_TAG_NAMES = new Set([
  "b",
  "i",
  "u",
  "s",
  "strike",
  "sub",
  "sup",
  "heading",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "size",
  "color",
  "colour",
  "font",
  "center",
  "left",
  "right",
  "url",
  "img",
  "youtube",
  "list",
  "ul",
  "ol",
  "*",
  "li",
  "quote",
  "spoiler",
  "code",
  "line",
  "hr",
  "br",
  "table",
  "tr",
  "th",
  "td",
  "indent",
]);

const HTML_TAG_NAMES = new Set([
  "p",
  "div",
  "span",
  "br",
  "hr",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "strong",
  "b",
  "em",
  "i",
  "u",
  "s",
  "del",
  "strike",
  "sub",
  "sup",
  "mark",
  "small",
  "font",
  "center",
  "a",
  "img",
  "iframe",
  "ul",
  "ol",
  "li",
  "blockquote",
  "pre",
  "code",
  "kbd",
  "details",
  "summary",
  "table",
  "thead",
  "tbody",
  "tfoot",
  "tr",
  "th",
  "td",
  "section",
  "article",
  "header",
  "footer",
  "figure",
  "figcaption",
  "script",
  "style",
  "object",
  "embed",
  "svg",
  "form",
  "input",
  "button",
]);

const VOID_HTML_TAGS = new Set(["br", "hr", "img", "input", "meta", "link"]);
const VOID_BB_TAGS = new Set(["br", "hr", "line"]);
const DROP_BODY_HTML_TAGS = new Set(["script", "style", "svg", "object", "embed"]);

function parseAttrs(str: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const re = /([a-zA-Z_:][a-zA-Z0-9_:-]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(str))) {
    const key = m[1].toLowerCase();
    const val = m[2] ?? m[3] ?? m[4] ?? "";
    attrs[key] = decodeHtmlEntities(val);
  }
  return attrs;
}

function parseStyleAttr(style: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!style) return out;
  for (const part of style.split(";")) {
    const idx = part.indexOf(":");
    if (idx === -1) continue;
    const k = part.slice(0, idx).trim().toLowerCase();
    const v = part.slice(idx + 1).trim();
    if (k && v) out[k] = v;
  }
  return out;
}

function tokenize(input: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  const n = input.length;
  let textStart = 0;

  const flushText = (end: number) => {
    if (end > textStart) {
      tokens.push({ kind: "text", value: input.slice(textStart, end) });
    }
  };

  while (i < n) {
    const ch = input[i];

    // HTML comment <!-- ... -->
    if (ch === "<" && input.startsWith("<!--", i)) {
      const end = input.indexOf("-->", i + 4);
      flushText(i);
      i = end === -1 ? n : end + 3;
      textStart = i;
      continue;
    }

    // HTML tag <...>
    if (ch === "<") {
      const rest = input.slice(i);
      const closeMatch = rest.match(/^<\/\s*([a-zA-Z][a-zA-Z0-9]*)\s*>/);
      if (closeMatch) {
        const name = closeMatch[1].toLowerCase();
        if (HTML_TAG_NAMES.has(name)) {
          flushText(i);
          tokens.push({ kind: "close", syntax: "html", name, raw: closeMatch[0] });
          i += closeMatch[0].length;
          textStart = i;
          continue;
        }
      }
      const openMatch = rest.match(/^<([a-zA-Z][a-zA-Z0-9]*)((?:\s+(?:[^>"']|"[^"]*"|'[^']*')*)?)\s*(\/?)>/);
      if (openMatch) {
        const name = openMatch[1].toLowerCase();
        if (HTML_TAG_NAMES.has(name)) {
          flushText(i);
          const attrStr = openMatch[2] || "";
          const selfClosing = openMatch[3] === "/" || VOID_HTML_TAGS.has(name);
          const raw = openMatch[0];

          // Skip body of <script>/<style>/<svg>/<object>/<embed>
          if (!selfClosing && DROP_BODY_HTML_TAGS.has(name)) {
            const closeRe = new RegExp(`</\\s*${name}\\s*>`, "i");
            const after = input.slice(i + raw.length);
            const cm = closeRe.exec(after);
            i = cm ? i + raw.length + cm.index + cm[0].length : n;
            textStart = i;
            continue;
          }

          tokens.push({
            kind: "open",
            syntax: "html",
            name,
            attrs: parseAttrs(attrStr),
            selfClosing,
            raw,
          });
          i += raw.length;
          textStart = i;
          continue;
        }
      }
    }

    // BBCode tag [...]
    if (ch === "[") {
      const rest = input.slice(i);
      const closeMatch = rest.match(/^\[\/\s*(\*|[a-zA-Z][a-zA-Z0-9]*)\s*\]/);
      if (closeMatch) {
        const name = closeMatch[1].toLowerCase();
        if (BB_TAG_NAMES.has(name)) {
          flushText(i);
          tokens.push({ kind: "close", syntax: "bb", name, raw: closeMatch[0] });
          i += closeMatch[0].length;
          textStart = i;
          continue;
        }
      }
      const openMatch = rest.match(/^\[(\*|[a-zA-Z][a-zA-Z0-9]*)(?:=([^\]]*))?(\s+[^\]]+)?\]/);
      if (openMatch) {
        const name = openMatch[1].toLowerCase();
        if (BB_TAG_NAMES.has(name)) {
          flushText(i);
          const arg = openMatch[2] !== undefined ? decodeHtmlEntities(openMatch[2].trim().replace(/^["']|["']$/g, "")) : undefined;
          const attrs = openMatch[3] ? parseAttrs(openMatch[3]) : {};
          const raw = openMatch[0];
          tokens.push({
            kind: "open",
            syntax: "bb",
            name,
            arg,
            attrs,
            selfClosing: VOID_BB_TAGS.has(name),
            raw,
          });
          i += raw.length;
          textStart = i;
          continue;
        }
      }
    }

    i += 1;
  }

  flushText(n);
  return tokens;
}

const TRAILING_URL_PUNCT = /[.,;:!?]+$/;

function balanceTrailingParen(url: string): { url: string; trailing: string } {
  let clean = url;
  let trailing = "";
  const p = clean.match(TRAILING_URL_PUNCT);
  if (p) {
    trailing = p[0] + trailing;
    clean = clean.slice(0, -p[0].length);
  }
  while (clean.endsWith(")")) {
    const opens = (clean.match(/\(/g) ?? []).length;
    const closes = (clean.match(/\)/g) ?? []).length;
    if (closes > opens) {
      clean = clean.slice(0, -1);
      trailing = ")" + trailing;
    } else {
      break;
    }
  }
  while (clean.endsWith("]")) {
    const opens = (clean.match(/\[/g) ?? []).length;
    const closes = (clean.match(/\]/g) ?? []).length;
    if (closes > opens) {
      clean = clean.slice(0, -1);
      trailing = "]" + trailing;
    } else {
      break;
    }
  }
  const p2 = clean.match(TRAILING_URL_PUNCT);
  if (p2) {
    trailing = p2[0] + trailing;
    clean = clean.slice(0, -p2[0].length);
  }
  return { url: clean, trailing };
}

function parseInlineText(rawText: string, insideLink: boolean): RichNode[] {
  const decoded = decodeHtmlEntities(rawText);
  if (!decoded) return [];

  const nodes: RichNode[] = [];
  // Split on inline `code`, **bold**, or bare https:// URLs
  const pattern = insideLink
    ? /(`[^`\n]{1,120}`|\*\*[^*\n]{1,200}\*\*)/g
    : /(`[^`\n]{1,120}`|\*\*[^*\n]{1,200}\*\*|https?:\/\/[^\s<>"']+)/g;

  let last = 0;
  let m: RegExpExecArray | null;
  while ((m = pattern.exec(decoded))) {
    if (m.index > last) {
      nodes.push({ type: "text", text: decoded.slice(last, m.index) });
    }
    const tok = m[0];
    if (tok.startsWith("`") && tok.endsWith("`") && tok.length > 2) {
      nodes.push({ type: "inlineCode", text: tok.slice(1, -1) });
    } else if (tok.startsWith("**") && tok.endsWith("**") && tok.length > 4) {
      nodes.push({ type: "bold", children: parseInlineText(tok.slice(2, -2), insideLink) });
    } else if (/^https?:\/\//i.test(tok)) {
      const { url, trailing } = balanceTrailingParen(tok);
      const safe = sanitizeUrl(url);
      if (safe) {
        nodes.push({ type: "link", href: safe, children: [{ type: "text", text: url }] });
      } else {
        nodes.push({ type: "text", text: url });
      }
      if (trailing) {
        nodes.push({ type: "text", text: trailing });
      }
    } else {
      nodes.push({ type: "text", text: tok });
    }
    last = m.index + tok.length;
  }
  if (last < decoded.length) {
    nodes.push({ type: "text", text: decoded.slice(last) });
  }
  return nodes;
}

function splitTextWithBreaks(rawText: string, insideLink: boolean): RichNode[] {
  const normalized = rawText.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  const lines = normalized.split("\n");
  const out: RichNode[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (line.length > 0) {
      out.push(...parseInlineText(line, insideLink));
    }
    if (i < lines.length - 1) {
      out.push({ type: "br" });
    }
  }
  return out;
}

function nodesToPlainText(nodes: RichNode[]): string {
  let out = "";
  for (const node of nodes) {
    switch (node.type) {
      case "text":
        out += node.text;
        break;
      case "inlineCode":
      case "codeBlock":
        out += node.text;
        break;
      case "br":
        out += "\n";
        break;
      case "hr":
        out += "\n";
        break;
      case "heading":
      case "paragraph":
      case "align":
      case "quote":
      case "spoiler":
        out += `${nodesToPlainText(node.children)}\n`;
        break;
      case "list":
        for (const item of node.items) {
          out += `${nodesToPlainText(item)}\n`;
        }
        break;
      case "table":
        for (const row of node.rows) {
          out += `${row.cells.map((c) => nodesToPlainText(c.children).trim()).join(" | ")}\n`;
        }
        break;
      case "image":
        if (node.alt) out += node.alt;
        break;
      case "youtube":
        out += node.url;
        break;
      case "bold":
      case "italic":
      case "underline":
      case "strike":
      case "sub":
      case "sup":
      case "color":
      case "size":
      case "link":
        out += nodesToPlainText(node.children);
        break;
    }
  }
  return out;
}

const BLOCK_NODE_TYPES = new Set<RichNode["type"]>([
  "heading",
  "paragraph",
  "align",
  "hr",
  "codeBlock",
  "list",
  "quote",
  "spoiler",
  "table",
  "youtube",
]);

function isBlankText(text: string): boolean {
  return /^[\s\u00a0\u200b\ufeff]*$/.test(text);
}

function hasVisibleContent(nodes: RichNode[]): boolean {
  for (const node of nodes) {
    switch (node.type) {
      case "text":
        if (!isBlankText(node.text)) return true;
        break;
      case "br":
        break;
      case "inlineCode":
      case "codeBlock":
        if (!isBlankText(node.text)) return true;
        break;
      case "hr":
      case "image":
      case "youtube":
        return true;
      case "list":
        if (node.items.some((item) => hasVisibleContent(item))) return true;
        break;
      case "table":
        if (node.rows.length > 0) return true;
        break;
      case "heading":
      case "paragraph":
      case "align":
      case "quote":
      case "spoiler":
      case "bold":
      case "italic":
      case "underline":
      case "strike":
      case "sub":
      case "sup":
      case "color":
      case "size":
      case "link":
        if (hasVisibleContent(node.children)) return true;
        break;
    }
  }
  return false;
}

function trimEdgeBreaks(nodes: RichNode[]): RichNode[] {
  let start = 0;
  let end = nodes.length;
  while (start < end) {
    const n = nodes[start];
    if (n.type === "br" || (n.type === "text" && isBlankText(n.text))) {
      start++;
    } else {
      break;
    }
  }
  while (end > start) {
    const n = nodes[end - 1];
    if (n.type === "br" || (n.type === "text" && isBlankText(n.text))) {
      end--;
    } else {
      break;
    }
  }
  return nodes.slice(start, end);
}

function collapseConsecutiveBreaks(nodes: RichNode[]): RichNode[] {
  const out: RichNode[] = [];
  let brRun = 0;
  for (const node of nodes) {
    if (node.type === "br") {
      brRun++;
      if (brRun <= 2) out.push(node);
    } else {
      brRun = 0;
      out.push(node);
    }
  }
  return out;
}

/**
 * Normalizes a flat stream of inline + block nodes into tidy paragraphs separated by
 * blank lines (\n\n) while keeping block elements (headings, lists, tables, quotes, etc.) clean.
 */
function normalizeBlocks(rawNodes: RichNode[]): RichNode[] {
  const nodes = collapseConsecutiveBreaks(trimEdgeBreaks(rawNodes));
  const result: RichNode[] = [];
  let inlineBuf: RichNode[] = [];

  const flushInline = () => {
    const trimmed = trimEdgeBreaks(inlineBuf);
    inlineBuf = [];
    if (trimmed.length === 0) return;

    // Check if the paragraph is a standalone markdown heading (# / ## / ###) or horizontal rule (---)
    if (trimmed.length === 1 && trimmed[0].type === "text") {
      const t = trimmed[0].text.trim();
      if (/^-{3,}$/.test(t) || /^\*{3,}$/.test(t)) {
        result.push({ type: "hr" });
        return;
      }
    }

    // Split on double <br> into separate paragraphs
    let seg: RichNode[] = [];
    let brCount = 0;
    const pushSeg = () => {
      const cleanSeg = trimEdgeBreaks(seg);
      seg = [];
      if (cleanSeg.length === 0) return;
      // Convert leading "# ", "## ", "### " in plain-text paragraphs to headings
      if (cleanSeg[0].type === "text") {
        const hm = cleanSeg[0].text.match(/^\s*(#{1,4})\s+(.+)$/);
        if (hm) {
          const level = Math.min(4, hm[1].length) as 1 | 2 | 3 | 4;
          const restFirst: RichNode = { type: "text", text: hm[2] };
          result.push({ type: "heading", level, children: [restFirst, ...cleanSeg.slice(1)] });
          return;
        }
      }
      result.push({ type: "paragraph", children: cleanSeg });
    };

    for (const n of trimmed) {
      if (n.type === "br") {
        brCount++;
        if (brCount >= 2) {
          pushSeg();
          brCount = 0;
        }
      } else {
        if (brCount === 1) {
          seg.push({ type: "br" });
        }
        brCount = 0;
        seg.push(n);
      }
    }
    pushSeg();
  };

  for (const node of nodes) {
    if (BLOCK_NODE_TYPES.has(node.type)) {
      flushInline();
      result.push(node);
    } else {
      inlineBuf.push(node);
    }
  }
  flushInline();
  return result;
}

class Parser {
  private pos = 0;
  private tokens: Token[];
  constructor(tokens: Token[]) {
    this.tokens = tokens;
  }

  private peek(): Token | undefined {
    return this.tokens[this.pos];
  }

  private next(): Token | undefined {
    return this.tokens[this.pos++];
  }

  private consumeRawUntilClose(syntax: "bb" | "html", tagName: string): string {
    let out = "";
    while (this.pos < this.tokens.length) {
      const tok = this.tokens[this.pos];
      if (tok.kind === "close" && tok.syntax === syntax && tok.name === tagName) {
        this.pos++;
        break;
      }
      out += tok.kind === "text" ? tok.value : tok.raw;
      this.pos++;
    }
    return decodeHtmlEntities(out);
  }

  parseUntil(stopTags: Set<string>, insideLink = false): RichNode[] {
    const out: RichNode[] = [];
    while (this.pos < this.tokens.length) {
      const tok = this.peek()!;

      if (tok.kind === "close") {
        if (stopTags.has(tok.name)) {
          return out;
        }
        // Orphan closing tag (e.g. stray [/*], [/list], </p>, </span>) — consume silently
        this.next();
        continue;
      }

      if (tok.kind === "text") {
        this.next();
        out.push(...splitTextWithBreaks(tok.value, insideLink));
        continue;
      }

      // Open tag
      // Bare [*] outside an explicit [list]: collect consecutive [*] items into a list!
      if (tok.syntax === "bb" && tok.name === "*" && !stopTags.has("*")) {
        const listNode = this.parseList(false, "bb", null);
        if (listNode) out.push(listNode);
        continue;
      }
      if (tok.syntax === "html" && tok.name === "li" && !stopTags.has("li")) {
        const listNode = this.parseList(false, "html", null);
        if (listNode) out.push(listNode);
        continue;
      }
      // If we're inside a list item, seeing the next [*] or <li> ends the current item
      if ((tok.syntax === "bb" && tok.name === "*" && stopTags.has("*")) || (tok.syntax === "html" && tok.name === "li" && stopTags.has("li"))) {
        return out;
      }
      if (tok.syntax === "html" && (tok.name === "tr" || tok.name === "td" || tok.name === "th") && stopTags.has(tok.name)) {
        return out;
      }
      if (tok.syntax === "bb" && (tok.name === "tr" || tok.name === "td" || tok.name === "th") && stopTags.has(tok.name)) {
        return out;
      }

      this.next();
      const parsed = this.parseOpenTag(tok, insideLink);
      if (parsed) {
        if (Array.isArray(parsed)) {
          out.push(...parsed);
        } else {
          out.push(parsed);
        }
      }
    }
    return out;
  }

  private consumeMatchingClose(name: string) {
    const nxt = this.peek();
    if (nxt && nxt.kind === "close" && nxt.name === name) {
      this.next();
    }
  }

  private nextNonBreakTokenIsListItem(): boolean {
    let idx = this.pos;
    while (idx < this.tokens.length) {
      const t = this.tokens[idx];
      if (t.kind === "text" && isBlankText(t.value)) {
        idx++;
        continue;
      }
      if (t.kind === "open" && t.name === "br") {
        idx++;
        continue;
      }
      return t.kind === "open" && (t.name === "*" || t.name === "li");
    }
    return false;
  }

  private parseList(ordered: boolean, syntax: "bb" | "html", containerTag: string | null): RichNode | null {
    const items: RichNode[][] = [];
    const itemTag = syntax === "bb" ? "*" : "li";
    const stopItem = new Set<string>([itemTag]);
    if (containerTag) stopItem.add(containerTag);
    if (syntax === "bb") {
      stopItem.add("list");
      stopItem.add("ul");
      stopItem.add("ol");
    } else {
      stopItem.add("ul");
      stopItem.add("ol");
    }

    while (this.pos < this.tokens.length) {
      const tok = this.peek()!;
      if (tok.kind === "close") {
        if (containerTag && tok.name === containerTag) {
          this.next();
          break;
        }
        if (tok.name === "list" || tok.name === "ul" || tok.name === "ol") {
          this.next();
          break;
        }
        // Stray [/*] or </li>
        this.next();
        continue;
      }

      if (tok.kind === "open" && (tok.name === "*" || tok.name === "li")) {
        this.next();
        const children = trimEdgeBreaks(this.parseUntil(stopItem));
        // Consume optional explicit [/*] or </li>
        const after = this.peek();
        if (after && after.kind === "close" && (after.name === "*" || after.name === "li")) {
          this.next();
        }
        if (hasVisibleContent(children)) {
          items.push(children);
        }
        continue;
      }

      // If bare list (no explicit [list] wrapper), only skip whitespace/<br> when another item follows
      if (!containerTag) {
        if (
          ((tok.kind === "text" && isBlankText(tok.value)) ||
            (tok.kind === "open" && tok.name === "br")) &&
          this.nextNonBreakTokenIsListItem()
        ) {
          this.next();
          continue;
        }
        break;
      }

      // Nexus & HTML often emit `<br />` between [list], [*], [/*], and [/list] — never turn those into blank bullets
      if (tok.kind === "open" && tok.name === "br") {
        this.next();
        continue;
      }

      // Text directly inside [list]...[/list] without [*]
      if (tok.kind === "text") {
        this.next();
        if (!isBlankText(tok.value)) {
          for (const line of tok.value.split(/\r?\n/)) {
            const clean = line.trim();
            if (clean && !isBlankText(clean)) {
              const parsedLine = trimEdgeBreaks(parseInlineText(clean, false));
              if (hasVisibleContent(parsedLine)) items.push(parsedLine);
            }
          }
        }
        continue;
      }

      // Nested list or inline element directly inside container
      this.next();
      const nested = this.parseOpenTag(tok, false);
      if (nested) {
        const listNodes = trimEdgeBreaks(Array.isArray(nested) ? nested : [nested]);
        if (hasVisibleContent(listNodes)) items.push(listNodes);
      }
    }

    return items.length > 0 ? { type: "list", ordered, items } : null;
  }

  private parseTable(): RichNode {
    const rows: { cells: { header: boolean; children: RichNode[] }[] }[] = [];
    while (this.pos < this.tokens.length) {
      const tok = this.peek()!;
      if (tok.kind === "close" && tok.name === "table") {
        this.next();
        break;
      }
      if (tok.kind === "open" && (tok.name === "thead" || tok.name === "tbody" || tok.name === "tfoot")) {
        this.next();
        continue;
      }
      if (tok.kind === "close" && (tok.name === "thead" || tok.name === "tbody" || tok.name === "tfoot")) {
        this.next();
        continue;
      }
      if (tok.kind === "open" && tok.name === "tr") {
        this.next();
        const cells: { header: boolean; children: RichNode[] }[] = [];
        while (this.pos < this.tokens.length) {
          const ct = this.peek()!;
          if (ct.kind === "close" && (ct.name === "tr" || ct.name === "table")) {
            if (ct.name === "tr") this.next();
            break;
          }
          if (ct.kind === "open" && ct.name === "tr") {
            break;
          }
          if (ct.kind === "open" && (ct.name === "td" || ct.name === "th")) {
            const isHeader = ct.name === "th";
            const cellTag = ct.name;
            this.next();
            const children = trimEdgeBreaks(
              this.parseUntil(new Set([cellTag, "td", "th", "tr", "table"]))
            );
            this.consumeMatchingClose(cellTag);
            cells.push({ header: isHeader, children });
            continue;
          }
          this.next();
        }
        if (cells.length > 0) rows.push({ cells });
        continue;
      }
      this.next();
    }
    return { type: "table", rows };
  }

  private parseOpenTag(
    tok: Extract<Token, { kind: "open" }>,
    insideLink: boolean
  ): RichNode | RichNode[] | null {
    const { name, syntax, arg, attrs, selfClosing } = tok;

    if (name === "br") {
      // Nexus / HTML often pairs `<br />` with a trailing newline (`<br />\n`);
      // consume one immediate newline so a single `<br />\n` does not double into a paragraph break.
      const nextTok = this.peek();
      if (nextTok && nextTok.kind === "text") {
        const stripped = nextTok.value.replace(/^[ \t]*\r?\n/, "");
        if (stripped !== nextTok.value) {
          if (stripped.length === 0) {
            this.next();
          } else {
            this.tokens[this.pos] = { kind: "text", value: stripped };
          }
        }
      }
      return { type: "br" };
    }
    if (name === "hr" || name === "line") return { type: "hr" };

    // Headings
    if (name === "heading" || /^h[1-6]$/.test(name)) {
      const level =
        name === "heading"
          ? 2
          : (Math.min(4, Number.parseInt(name[1], 10) || 2) as 1 | 2 | 3 | 4);
      const children = trimEdgeBreaks(this.parseUntil(new Set([name]), insideLink));
      this.consumeMatchingClose(name);
      return children.length > 0 ? { type: "heading", level, children } : null;
    }

    // Code block
    if (name === "code" && syntax === "bb") {
      const text = this.consumeRawUntilClose("bb", "code").replace(/^\r?\n|\r?\n$/g, "");
      return text ? { type: "codeBlock", lang: arg, text } : null;
    }
    if (name === "pre") {
      const rawInner = this.consumeRawUntilClose("html", "pre")
        .replace(/^<code[^>]*>/i, "")
        .replace(/<\/code>\s*$/i, "")
        .replace(/^\r?\n|\r?\n$/g, "");
      return rawInner ? { type: "codeBlock", text: rawInner } : null;
    }
    if (name === "code" || name === "kbd") {
      const text = this.consumeRawUntilClose("html", name).trim();
      return text ? { type: "inlineCode", text } : null;
    }

    // Media: Image
    if (name === "img") {
      if (syntax === "html") {
        const src = sanitizeUrl(attrs.src);
        if (!src) return null;
        const w = attrs.width ? Number.parseInt(attrs.width, 10) : undefined;
        return {
          type: "image",
          src,
          alt: attrs.alt || undefined,
          width: Number.isFinite(w) && (w as number) > 0 ? w : undefined,
        };
      }
      // BBCode [img]url[/img] or [img width=300]url[/img] or [img=300x200]url[/img]
      const rawUrl = this.consumeRawUntilClose("bb", "img").trim();
      const src = sanitizeUrl(rawUrl);
      if (!src) return null;
      let width: number | undefined;
      if (attrs.width) {
        const w = Number.parseInt(attrs.width, 10);
        if (Number.isFinite(w) && w > 0) width = w;
      } else if (arg) {
        const wm = arg.match(/^(\d+)(?:x\d+)?$/i);
        if (wm) width = Number.parseInt(wm[1], 10);
      }
      return { type: "image", src, width };
    }

    // Media: YouTube BBCode or HTML iframe
    if (name === "youtube") {
      const rawVal = selfClosing ? arg ?? "" : this.consumeRawUntilClose("bb", "youtube").trim();
      const vid = extractYouTubeId(rawVal || arg || "");
      if (!vid) return null;
      return {
        type: "youtube",
        videoId: vid,
        url: `https://www.youtube.com/watch?v=${vid}`,
      };
    }
    if (name === "iframe") {
      const src = attrs.src || "";
      if (!selfClosing) {
        this.consumeRawUntilClose("html", "iframe");
      }
      const vid = extractYouTubeId(src);
      if (!vid) return null;
      return {
        type: "youtube",
        videoId: vid,
        url: `https://www.youtube.com/watch?v=${vid}`,
      };
    }

    // Links: [url=...] or <a href="...">
    if (name === "url" || name === "a") {
      const children = this.parseUntil(new Set([name]), true);
      this.consumeMatchingClose(name);
      const rawHref = syntax === "html" ? attrs.href : arg || nodesToPlainText(children).trim();
      const href = sanitizeUrl(rawHref);
      if (!href) return children;
      const cleanChildren = children.length > 0 ? children : [{ type: "text" as const, text: href }];
      return { type: "link", href, children: cleanChildren };
    }

    // Lists
    if (name === "list" || name === "ul" || name === "ol") {
      const ordered =
        name === "ol" ||
        (name === "list" && Boolean(arg && /^(?:1|a|i|decimal|alpha)$/i.test(arg)));
      return this.parseList(ordered, syntax, name);
    }

    // Table
    if (name === "table") {
      return this.parseTable();
    }

    // Quotes
    if (name === "quote" || name === "blockquote") {
      const children = normalizeBlocks(this.parseUntil(new Set([name]), insideLink));
      this.consumeMatchingClose(name);
      return children.length > 0
        ? { type: "quote", author: arg || attrs.cite || undefined, children }
        : null;
    }

    // Spoiler / Details
    if (name === "spoiler" || name === "details") {
      let title = arg || attrs.title || undefined;
      const innerRaw = this.parseUntil(new Set([name]), insideLink);
      this.consumeMatchingClose(name);
      // Extract <summary> heading if present inside <details>
      let filtered = innerRaw;
      if (name === "details") {
        const sumIdx = innerRaw.findIndex((n) => n.type === "heading" && n.level === 4);
        if (sumIdx !== -1 && !title) {
          title = nodesToPlainText((innerRaw[sumIdx] as Extract<RichNode, { type: "heading" }>).children).trim();
          filtered = innerRaw.filter((_, idx) => idx !== sumIdx);
        }
      }
      const children = normalizeBlocks(filtered);
      return children.length > 0 ? { type: "spoiler", title, children } : null;
    }
    if (name === "summary") {
      const children = trimEdgeBreaks(this.parseUntil(new Set(["summary"]), insideLink));
      this.consumeMatchingClose("summary");
      return children.length > 0 ? { type: "heading", level: 4, children } : null;
    }

    // Inline formatting
    if (name === "b" || name === "strong") {
      const children = this.parseUntil(new Set([name]), insideLink);
      this.consumeMatchingClose(name);
      return children.length > 0 ? { type: "bold", children } : null;
    }
    if (name === "i" || name === "em") {
      const children = this.parseUntil(new Set([name]), insideLink);
      this.consumeMatchingClose(name);
      return children.length > 0 ? { type: "italic", children } : null;
    }
    if (name === "u") {
      const children = this.parseUntil(new Set([name]), insideLink);
      this.consumeMatchingClose(name);
      return children.length > 0 ? { type: "underline", children } : null;
    }
    if (name === "s" || name === "del" || name === "strike") {
      const children = this.parseUntil(new Set([name]), insideLink);
      this.consumeMatchingClose(name);
      return children.length > 0 ? { type: "strike", children } : null;
    }
    if (name === "sub") {
      const children = this.parseUntil(new Set([name]), insideLink);
      this.consumeMatchingClose(name);
      return children.length > 0 ? { type: "sub", children } : null;
    }
    if (name === "sup") {
      const children = this.parseUntil(new Set([name]), insideLink);
      this.consumeMatchingClose(name);
      return children.length > 0 ? { type: "sup", children } : null;
    }
    if (name === "small") {
      const children = this.parseUntil(new Set([name]), insideLink);
      this.consumeMatchingClose(name);
      return children.length > 0 ? { type: "size", scale: "xs", children } : null;
    }
    if (name === "mark") {
      const children = this.parseUntil(new Set([name]), insideLink);
      this.consumeMatchingClose(name);
      return children.length > 0 ? { type: "color", color: "#fde68a", children } : null;
    }

    // Color & Size
    if (name === "color" || name === "colour") {
      const children = this.parseUntil(new Set([name]), insideLink);
      this.consumeMatchingClose(name);
      const safe = sanitizeColor(arg);
      return safe && children.length > 0 ? { type: "color", color: safe, children } : children;
    }
    if (name === "size") {
      const children = this.parseUntil(new Set([name]), insideLink);
      this.consumeMatchingClose(name);
      const scale = mapSizeToScale(arg);
      return scale && children.length > 0 ? { type: "size", scale, children } : children;
    }
    if (name === "font") {
      const children = this.parseUntil(new Set([name]), insideLink);
      this.consumeMatchingClose(name);
      let wrapped: RichNode[] = children;
      const safeColor = sanitizeColor(attrs.color);
      if (safeColor && wrapped.length > 0) {
        wrapped = [{ type: "color", color: safeColor, children: wrapped }];
      }
      const scale = mapSizeToScale(attrs.size);
      if (scale && wrapped.length > 0) {
        wrapped = [{ type: "size", scale, children: wrapped }];
      }
      return wrapped;
    }

    // Alignment
    if (name === "center" || name === "left" || name === "right") {
      const children = normalizeBlocks(this.parseUntil(new Set([name]), insideLink));
      this.consumeMatchingClose(name);
      return children.length > 0 ? { type: "align", align: name, children } : null;
    }

    // Paragraph / generic block containers
    if (name === "p" || name === "div" || name === "section" || name === "article" || name === "header" || name === "footer" || name === "figure" || name === "figcaption" || name === "indent") {
      const style = parseStyleAttr(attrs.style);
      const alignRaw = (attrs.align || style["text-align"] || "").toLowerCase();
      const align =
        alignRaw === "center" || alignRaw === "right" || alignRaw === "left"
          ? alignRaw
          : undefined;
      const rawChildren = this.parseUntil(new Set([name]), insideLink);
      this.consumeMatchingClose(name);
      if (rawChildren.length === 0) return null;
      const hasBlocks = rawChildren.some((c) => BLOCK_NODE_TYPES.has(c.type));
      if (hasBlocks) {
        const blocks = normalizeBlocks(rawChildren);
        if (align && align !== "left") {
          return { type: "align", align, children: blocks };
        }
        return blocks;
      }
      const clean = trimEdgeBreaks(rawChildren);
      if (clean.length === 0) return null;
      return { type: "paragraph", align, children: clean };
    }

    // Span with optional inline color/font-weight/font-style
    if (name === "span") {
      const style = parseStyleAttr(attrs.style);
      const children = this.parseUntil(new Set(["span"]), insideLink);
      this.consumeMatchingClose("span");
      if (children.length === 0) return null;
      let wrapped: RichNode[] = children;
      const safeColor = sanitizeColor(style.color);
      if (safeColor) wrapped = [{ type: "color", color: safeColor, children: wrapped }];
      if (style["font-weight"] && (style["font-weight"] === "bold" || Number(style["font-weight"]) >= 600)) {
        wrapped = [{ type: "bold", children: wrapped }];
      }
      if (style["font-style"] === "italic") {
        wrapped = [{ type: "italic", children: wrapped }];
      }
      if (style["text-decoration"]?.includes("underline")) {
        wrapped = [{ type: "underline", children: wrapped }];
      }
      if (style["text-decoration"]?.includes("line-through")) {
        wrapped = [{ type: "strike", children: wrapped }];
      }
      return wrapped;
    }

    // Unrecognized / ignored wrapper tag (e.g. button/form) — keep children safely
    if (!selfClosing) {
      const children = this.parseUntil(new Set([name]), insideLink);
      this.consumeMatchingClose(name);
      return children;
    }
    return null;
  }
}

export function parseRichMarkup(raw: string | null | undefined): RichNode[] {
  if (!raw || !raw.trim()) return [];
  const tokens = tokenize(raw);
  const parser = new Parser(tokens);
  const rawNodes = parser.parseUntil(new Set());
  return normalizeBlocks(rawNodes);
}

/**
 * Cleanly converts BBCode / HTML descriptions to readable plain text lines
 * (for card summaries, tooltips, and license/permissions extraction).
 */
export function stripRichMarkup(raw: string | null | undefined): string {
  if (!raw || !raw.trim()) return "";
  const blocks = parseRichMarkup(raw);
  return nodesToPlainText(blocks)
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}
