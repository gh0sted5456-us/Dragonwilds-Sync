export const NEXUS_MODS =
  "https://www.nexusmods.com/games/runescapedragonwilds/mods";
export const SYNC_NEXUS_PAGE =
  "https://www.nexusmods.com/runescapedragonwilds/mods/1092";
export const SYNC_NEXUS_FORUMS =
  "https://www.nexusmods.com/runescapedragonwilds/mods/1092?tab=forum";
export const SYNC_NEXUS_BUGS =
  "https://www.nexusmods.com/runescapedragonwilds/mods/1092?tab=bugs";
export const NEXUS_API_KEYS_URL =
  "https://next.nexusmods.com/settings/api-keys";
export const CURSEFORGE_API_KEYS_URL =
  "https://console.curseforge.com/#/api-keys";
export const CURSEFORGE_AUTHOR_TOKENS_URL =
  "https://authors.curseforge.com/#/api-tokens";
export const GITHUB_PAT_URL =
  "https://github.com/settings/tokens/new?scopes=repo&description=Dragonwilds+Sync+Publisher";

const NEXUS_INAPP_HOSTS = new Set([
  "www.nexusmods.com",
  "nexusmods.com",
  "next.nexusmods.com",
  "forums.nexusmods.com",
]);

/**
 * Nexus account, login, OAuth, and API key settings pages frequently block
 * embedded WebView2 sessions via Cloudflare/bot protection. Always route them
 * to the user's real default browser.
 */
const NEXUS_EXTERNAL_ONLY_HOSTS = new Set([
  "users.nexusmods.com",
  "auth.nexusmods.com",
  "account.nexusmods.com",
]);

function isNexusAccountOrApiPath(pathname: string, search: string): boolean {
  const p = pathname.toLowerCase();
  if (
    p.startsWith("/settings") ||
    p.startsWith("/users/myaccount") ||
    p.startsWith("/login") ||
    p.startsWith("/oauth") ||
    p.startsWith("/sso")
  ) {
    return true;
  }
  if (p.includes("/api-keys") || search.toLowerCase().includes("tab=api")) {
    return true;
  }
  return false;
}

export type ProviderRoute =
  | { kind: "nexus"; href: string }
  | { kind: "curseforge"; href: string }
  | { kind: "kofi"; href: string }
  | { kind: "external"; href: string };

export function resolveProviderRoute(page: string): ProviderRoute {
  const url = new URL(page);
  const host = url.hostname.toLowerCase();
  if (url.protocol === "https:" && NEXUS_EXTERNAL_ONLY_HOSTS.has(host)) {
    return { kind: "external", href: url.href };
  }
  if (url.protocol === "https:" && NEXUS_INAPP_HOSTS.has(host)) {
    if (isNexusAccountOrApiPath(url.pathname, url.search)) {
      return { kind: "external", href: url.href };
    }
    if (host === "nexusmods.com") url.hostname = "www.nexusmods.com";
    // Nexus uses /games/ for the catalog, but individual projects live at /<game>/mods/<id>.
    const gamesModMatch =
      /^\/games(\/runescapedragonwilds\/mods\/\d+(?:\/.*)?)$/i.exec(
        url.pathname
      );
    if (gamesModMatch) {
      url.pathname = gamesModMatch[1];
    }
    return { kind: "nexus", href: url.href };
  }
  if (
    url.protocol === "https:" &&
    (host === "www.curseforge.com" || host === "curseforge.com") &&
    (url.pathname === "/runescape-dragonwilds" ||
      url.pathname.startsWith("/runescape-dragonwilds/") ||
      url.pathname === "/games/runescape-dragonwilds" ||
      url.pathname.startsWith("/games/runescape-dragonwilds/"))
  ) {
    if (host === "curseforge.com") url.hostname = "www.curseforge.com";
    return { kind: "curseforge", href: url.href };
  }
  if (
    (url.protocol === "https:" || url.protocol === "http:") &&
    (host === "ko-fi.com" || host === "www.ko-fi.com")
  ) {
    url.protocol = "https:";
    url.hostname = "ko-fi.com";
    return { kind: "kofi", href: url.href };
  }
  if (url.protocol === "https:" || url.protocol === "http:") {
    return { kind: "external", href: url.href };
  }
  throw Error("Choose a web link.");
}

export const NEXUS_MOD_PAGE_BASE =
  "https://www.nexusmods.com/runescapedragonwilds/mods/";

export interface ModShareInput {
  name?: string | null;
  nexusModId?: number | null;
  nexusUrl?: string | null;
  curseforgeUrl?: string | null;
  pageUrl?: string | null;
}

export interface ModSharePayload {
  text: string;
  nexusUrl: string | null;
  curseforgeUrl: string | null;
  label: string;
}

function cleanHttpUrl(raw?: string | null): string | null {
  const s = (raw || "").trim();
  if (!s) return null;
  if (/^https?:\/\//i.test(s)) return s;
  return null;
}

/**
 * Formats a clean clipboard share string for a mod page on Nexus Mods, CurseForge, or both.
 * - Single storefront -> copies the bare clean URL so Discord / chat embeds work immediately.
 * - Both storefronts -> copies a compact titled pair of Nexus + CurseForge links.
 */
export function buildModSharePayload(input: ModShareInput): ModSharePayload | null {
  let nexusUrl = cleanHttpUrl(input.nexusUrl);
  let curseforgeUrl = cleanHttpUrl(input.curseforgeUrl);
  const pageUrl = cleanHttpUrl(input.pageUrl);

  if (!nexusUrl && input.nexusModId && input.nexusModId > 0) {
    nexusUrl = `${NEXUS_MOD_PAGE_BASE}${input.nexusModId}`;
  }
  if (pageUrl) {
    const lower = pageUrl.toLowerCase();
    if (!nexusUrl && lower.includes("nexusmods.com/")) {
      nexusUrl = pageUrl;
    } else if (!curseforgeUrl && lower.includes("curseforge.com/")) {
      curseforgeUrl = pageUrl;
    }
  }

  if (nexusUrl && curseforgeUrl) {
    const title = (input.name || "").trim();
    const lines = [
      ...(title ? [title] : []),
      `Nexus Mods: ${nexusUrl}`,
      `CurseForge: ${curseforgeUrl}`,
    ];
    return {
      text: lines.join("\n"),
      nexusUrl,
      curseforgeUrl,
      label: "Copied Nexus & CurseForge links",
    };
  }
  if (nexusUrl) {
    return {
      text: nexusUrl,
      nexusUrl,
      curseforgeUrl: null,
      label: "Copied Nexus Mods link",
    };
  }
  if (curseforgeUrl) {
    return {
      text: curseforgeUrl,
      nexusUrl: null,
      curseforgeUrl,
      label: "Copied CurseForge link",
    };
  }
  if (pageUrl) {
    return {
      text: pageUrl,
      nexusUrl: null,
      curseforgeUrl: null,
      label: "Copied page link",
    };
  }
  return null;
}
