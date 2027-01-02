import type { ModDonationLink, NexusModCard } from "../types";

export interface ModSupportSignals {
  syncCompatible: boolean;
  moddingCommunity: boolean;
  donationLinks: ModDonationLink[];
  hasDonationMention: boolean;
}

const CACHE_KEY = "dw_mod_support_signals_v1";

interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

function defaultStorage(): StorageLike | null {
  try {
    return typeof localStorage !== "undefined" ? localStorage : null;
  } catch {
    return null;
  }
}

const DONATION_PATTERNS: Array<{
  provider: ModDonationLink["provider"];
  label: string;
  re: RegExp;
}> = [
  {
    provider: "kofi",
    label: "Ko-fi",
    re: /https?:\/\/(?:www\.)?ko-fi\.com\/[A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_/?=&%-]*)?/gi,
  },
  {
    provider: "patreon",
    label: "Patreon",
    re: /https?:\/\/(?:www\.)?patreon\.com\/(?:c\/|cw\/|join\/|user\?u=\d+|[A-Za-z0-9_.-]+)(?:\/[A-Za-z0-9_/?=&%-]*)?/gi,
  },
  {
    provider: "buymeacoffee",
    label: "Buy Me a Coffee",
    re: /https?:\/\/(?:www\.)?buymeacoffee\.com\/[A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_/?=&%-]*)?/gi,
  },
  {
    provider: "paypal",
    label: "PayPal",
    re: /https?:\/\/(?:www\.)?(?:paypal\.me\/[A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]*)?|paypal\.com\/(?:donate|cgi-bin\/webscr)[^\s"'<>\]\)]*)/gi,
  },
  {
    provider: "github_sponsors",
    label: "GitHub Sponsors",
    re: /https?:\/\/(?:www\.)?github\.com\/sponsors\/[A-Za-z0-9_.-]+/gi,
  },
  {
    provider: "donate",
    label: "Donate",
    re: /https?:\/\/(?:www\.)?(?:streamelements\.com\/[A-Za-z0-9_.-]+\/tip|streamlabs\.com\/[A-Za-z0-9_.-]+\/tip|throne\.com\/[A-Za-z0-9_.-]+|liberapay\.com\/[A-Za-z0-9_.-]+|cash\.app\/\$[A-Za-z0-9_.-]+)/gi,
  },
];

const SYNC_VERBIAGE_RE =
  /\bdragonwilds\s*[:\-]?\s*sync\b|gh0sted5456-us\/dragonwilds-sync|\brsdw[\s-]?sync\b|\bsync-manifest\.json\b/i;

const COMMUNITY_VERBIAGE_RE =
  /\brsdw\s+modding\s+community\b|\b(?:runescape\s*[:\-]?\s*)?dragonwilds\s+modding\s+(?:community|discord|server)\b|\brsdw\s+modding\s+discord\b/i;

const DONATION_VERBIAGE_RE =
  /\bko-?fi\b|\bbuy\s+me\s+a\s+coffee\b|\bpatreon\b|\bpaypal\.me\b|\btip\s*jar\b|\bgithub\s+sponsors\b|\bsupport\s+(?:me|this\s+mod|the\s+author)\s+(?:on|via|with)\b|\bdonat(?:e|ions?)\b/i;

function cleanMatchedUrl(raw: string): string {
  return raw
    .trim()
    .replace(/[\[\]"'<>),.;:!?]+$/g, "")
    .replace(/^http:\/\//i, "https://");
}

export function detectModSupportSignals(
  texts: Array<string | null | undefined>
): ModSupportSignals {
  const combined = texts.filter((t): t is string => Boolean(t && t.trim())).join("\n");
  if (!combined) {
    return {
      syncCompatible: false,
      moddingCommunity: false,
      donationLinks: [],
      hasDonationMention: false,
    };
  }

  const syncCompatible = SYNC_VERBIAGE_RE.test(combined);
  const moddingCommunity = COMMUNITY_VERBIAGE_RE.test(combined);
  const donationLinks: ModDonationLink[] = [];
  const seenUrls = new Set<string>();
  const seenProviders = new Set<string>();

  for (const spec of DONATION_PATTERNS) {
    spec.re.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = spec.re.exec(combined)) !== null) {
      const url = cleanMatchedUrl(m[0]);
      if (!url || !url.startsWith("https://")) continue;
      // Skip bare homepages like https://ko-fi.com/ without a creator handle
      const pathPart = url.replace(/^https:\/\/[^/]+/i, "").replace(/^\/+|\/+$/g, "");
      if (!pathPart || pathPart.toLowerCase() === "home") continue;
      const norm = url.toLowerCase().replace(/\/+$/, "");
      if (seenUrls.has(norm) || seenProviders.has(spec.provider)) continue;
      seenUrls.add(norm);
      seenProviders.add(spec.provider);
      donationLinks.push({
        provider: spec.provider,
        label: spec.label,
        url,
      });
    }
  }

  const hasDonationMention =
    donationLinks.length > 0 || DONATION_VERBIAGE_RE.test(combined);

  return { syncCompatible, moddingCommunity, donationLinks, hasDonationMention };
}

function readCache(storage?: StorageLike | null): Record<string, ModSupportSignals> {
  const st = storage !== undefined ? storage : defaultStorage();
  try {
    const raw = st?.getItem(CACHE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

export function rememberModSupportSignals(
  modId: number,
  signals: ModSupportSignals,
  storage?: StorageLike | null
): void {
  if (
    !modId ||
    (!signals.syncCompatible &&
      !signals.moddingCommunity &&
      signals.donationLinks.length === 0 &&
      !signals.hasDonationMention)
  ) {
    return;
  }
  const st = storage !== undefined ? storage : defaultStorage();
  if (!st) return;
  try {
    const cur = readCache(st);
    const key = String(modId);
    const prev = cur[key];
    const mergedLinks = mergeDonationLinks(prev?.donationLinks ?? [], signals.donationLinks);
    cur[key] = {
      syncCompatible: Boolean(prev?.syncCompatible || signals.syncCompatible),
      moddingCommunity: Boolean(prev?.moddingCommunity || signals.moddingCommunity),
      donationLinks: mergedLinks,
      hasDonationMention: Boolean(
        prev?.hasDonationMention || signals.hasDonationMention || mergedLinks.length > 0
      ),
    };
    const entries = Object.entries(cur);
    const trimmed =
      entries.length > 400 ? Object.fromEntries(entries.slice(entries.length - 400)) : cur;
    st.setItem(CACHE_KEY, JSON.stringify(trimmed));
  } catch {
    // ignore quota errors
  }
}

export function mergeDonationLinks(
  ...lists: Array<ModDonationLink[] | undefined | null>
): ModDonationLink[] {
  const out: ModDonationLink[] = [];
  const seen = new Set<string>();
  for (const list of lists) {
    if (!Array.isArray(list)) continue;
    for (const item of list) {
      if (!item?.url || !item.url.startsWith("https://")) continue;
      const key = `${item.provider}:${item.url.toLowerCase().replace(/\/+$/, "")}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(item);
    }
  }
  return out;
}

export function resolveModSupportSignals(
  mod: Pick<
    NexusModCard,
    | "modId"
    | "summary"
    | "curseforgeSummary"
    | "syncCompatible"
    | "moddingCommunity"
    | "donationLinks"
    | "hasDonationMention"
  >,
  extraText?: string | null,
  storage?: StorageLike | null
): ModSupportSignals {
  const cached = readCache(storage)[String(mod.modId)];
  const scanned = detectModSupportSignals([mod.summary, mod.curseforgeSummary, extraText]);
  const donationLinks = mergeDonationLinks(
    mod.donationLinks,
    cached?.donationLinks,
    scanned.donationLinks
  );
  return {
    syncCompatible: Boolean(
      mod.syncCompatible || cached?.syncCompatible || scanned.syncCompatible
    ),
    moddingCommunity: Boolean(
      mod.moddingCommunity || cached?.moddingCommunity || scanned.moddingCommunity
    ),
    donationLinks,
    hasDonationMention: Boolean(
      mod.hasDonationMention ||
        cached?.hasDonationMention ||
        scanned.hasDonationMention ||
        donationLinks.length > 0
    ),
  };
}
