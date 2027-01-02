export interface ExtractedAiPageEdits {
  summary: string | null;
  nexusBbcode: string | null;
  cfHtml: string | null;
}

/**
 * Extracts direct-edit blocks (summary, Nexus BBCode, CurseForge HTML) from an
 * AI assistant reply so the author can apply edits to their live mod page in one click.
 */
export function extractAiPageEdits(reply: string): ExtractedAiPageEdits {
  let summary: string | null = null;
  let nexusBbcode: string | null = null;
  let cfHtml: string | null = null;

  const fenceRegex = /```([a-zA-Z0-9_-]*)[ \t]*\r?\n([\s\S]*?)```/g;
  let match: RegExpExecArray | null;

  while ((match = fenceRegex.exec(reply)) !== null) {
    const lang = (match[1] || "").trim().toLowerCase();
    const body = (match[2] || "").trim();
    if (!body) continue;

    if (lang === "nexus-summary" || lang === "summary") {
      summary = body.replace(/\s+/g, " ").trim().slice(0, 350);
    } else if (lang === "bbcode" || lang === "nexus" || lang === "nexus-bbcode") {
      nexusBbcode = body;
    } else if (lang === "html" || lang === "cf-html" || lang === "curseforge" || lang === "curseforge-html") {
      cfHtml = body;
    } else if (!lang || lang === "text" || lang === "txt") {
      // Heuristic fallback when a model omits the fence language tag
      if (!nexusBbcode && /\[(heading|center|size|color|list|b|url|img)\b/i.test(body)) {
        nexusBbcode = body;
      } else if (!cfHtml && /<(h[1-4]|p|ul|ol|div|strong|img)\b/i.test(body)) {
        cfHtml = body;
      }
    }
  }

  return { summary, nexusBbcode, cfHtml };
}

export function hasAnyAiPageEdits(edits: ExtractedAiPageEdits): boolean {
  return Boolean(edits.summary || edits.nexusBbcode || edits.cfHtml);
}
