import { stripRichMarkup } from "./richMarkup.ts";

export interface LicenseBadge {
  id: string;
  label: string;
  url: string;
  tone: "emerald" | "sky" | "amber" | "zinc";
  title: string;
}

const KNOWN_LICENSES: {
  pattern: RegExp;
  id: string;
  label: string;
  url: string;
  tone: LicenseBadge["tone"];
  title: string;
}[] = [
  {
    pattern: /\bMIT\b(?:\s+licen[cs]e)?/i,
    id: "mit",
    label: "MIT License",
    url: "https://choosealicense.com/licenses/mit/",
    tone: "emerald",
    title: "Permissive open-source license — click to read plain-English summary",
  },
  {
    pattern: /\bApache(?:[- ]?(?:2\.0|2))?\b/i,
    id: "apache-2.0",
    label: "Apache 2.0",
    url: "https://choosealicense.com/licenses/apache-2.0/",
    tone: "emerald",
    title: "Permissive open-source license with patent grant — click for explanation",
  },
  {
    pattern: /\bAGPL(?:[- ]?3(?:\.0)?)?\b/i,
    id: "agpl-3.0",
    label: "AGPL-3.0",
    url: "https://choosealicense.com/licenses/agpl-3.0/",
    tone: "sky",
    title: "Strong network copyleft license — click for explanation",
  },
  {
    pattern: /\bLGPL(?:[- ]?3(?:\.0)?)?\b/i,
    id: "lgpl-3.0",
    label: "LGPL-3.0",
    url: "https://choosealicense.com/licenses/lgpl-3.0/",
    tone: "sky",
    title: "Lesser GPL copyleft license — click for explanation",
  },
  {
    pattern: /\bGPL(?:[- ]?3(?:\.0)?)?\b|GNU General Public License v3/i,
    id: "gpl-3.0",
    label: "GPL-3.0",
    url: "https://choosealicense.com/licenses/gpl-3.0/",
    tone: "sky",
    title: "Copyleft open-source license — click for explanation",
  },
  {
    pattern: /\bGPL[- ]?2(?:\.0)?\b|GNU General Public License v2/i,
    id: "gpl-2.0",
    label: "GPL-2.0",
    url: "https://choosealicense.com/licenses/gpl-2.0/",
    tone: "sky",
    title: "Copyleft open-source license — click for explanation",
  },
  {
    pattern: /\bMPL[- ]?2(?:\.0)?\b/i,
    id: "mpl-2.0",
    label: "MPL-2.0",
    url: "https://choosealicense.com/licenses/mpl-2.0/",
    tone: "sky",
    title: "Mozilla Public License 2.0 — click for explanation",
  },
  {
    pattern: /\bBSD[- ]?3\b/i,
    id: "bsd-3-clause",
    label: "BSD-3-Clause",
    url: "https://choosealicense.com/licenses/bsd-3-clause/",
    tone: "emerald",
    title: "Permissive BSD 3-clause license — click for explanation",
  },
  {
    pattern: /\bBSD[- ]?2\b/i,
    id: "bsd-2-clause",
    label: "BSD-2-Clause",
    url: "https://choosealicense.com/licenses/bsd-2-clause/",
    tone: "emerald",
    title: "Permissive BSD 2-clause license — click for explanation",
  },
  {
    pattern: /\bISC\b(?:\s+licen[cs]e)?/i,
    id: "isc",
    label: "ISC License",
    url: "https://choosealicense.com/licenses/isc/",
    tone: "emerald",
    title: "Permissive ISC license — click for explanation",
  },
  {
    pattern: /\bUnlicense\b/i,
    id: "unlicense",
    label: "Unlicense",
    url: "https://choosealicense.com/licenses/unlicense/",
    tone: "emerald",
    title: "Public domain dedication — click for explanation",
  },
  {
    pattern: /\bCC0(?:[- ]?1\.0)?\b/i,
    id: "cc0",
    label: "CC0 Public Domain",
    url: "https://creativecommons.org/publicdomain/zero/1.0/",
    tone: "emerald",
    title: "Creative Commons Zero public domain — click for explanation",
  },
  {
    pattern: /\bCC[- ]?BY[- ]?NC[- ]?ND\b/i,
    id: "cc-by-nc-nd",
    label: "CC BY-NC-ND",
    url: "https://creativecommons.org/licenses/by-nc-nd/4.0/",
    tone: "amber",
    title: "Attribution, NonCommercial, NoDerivatives — click for explanation",
  },
  {
    pattern: /\bCC[- ]?BY[- ]?NC[- ]?SA\b/i,
    id: "cc-by-nc-sa",
    label: "CC BY-NC-SA",
    url: "https://creativecommons.org/licenses/by-nc-sa/4.0/",
    tone: "amber",
    title: "Attribution, NonCommercial, ShareAlike — click for explanation",
  },
  {
    pattern: /\bCC[- ]?BY[- ]?NC\b/i,
    id: "cc-by-nc",
    label: "CC BY-NC",
    url: "https://creativecommons.org/licenses/by-nc/4.0/",
    tone: "amber",
    title: "Attribution, NonCommercial — click for explanation",
  },
  {
    pattern: /\bCC[- ]?BY[- ]?SA\b/i,
    id: "cc-by-sa",
    label: "CC BY-SA",
    url: "https://creativecommons.org/licenses/by-sa/4.0/",
    tone: "sky",
    title: "Attribution, ShareAlike — click for explanation",
  },
  {
    pattern: /\bCC[- ]?BY[- ]?ND\b/i,
    id: "cc-by-nd",
    label: "CC BY-ND",
    url: "https://creativecommons.org/licenses/by-nd/4.0/",
    tone: "amber",
    title: "Attribution, NoDerivatives — click for explanation",
  },
  {
    pattern: /\bCC[- ]?BY\b/i,
    id: "cc-by",
    label: "CC BY",
    url: "https://creativecommons.org/licenses/by/4.0/",
    tone: "emerald",
    title: "Creative Commons Attribution — click for explanation",
  },
  {
    pattern: /\bJonesing4Space\b/i,
    id: "j4s",
    label: "J4S Mod License",
    url: "https://choosealicense.com/no-permission/",
    tone: "amber",
    title: "Custom author license — click to learn about All Rights Reserved terms",
  },
  {
    pattern: /\b(?:all rights reserved|do not reupload|no permission|closed permissions?)\b/i,
    id: "arr",
    label: "All Rights Reserved",
    url: "https://choosealicense.com/no-permission/",
    tone: "amber",
    title: "Author retains all rights — click for plain-English explanation",
  },
  {
    pattern: /\bopen permissions?\b/i,
    id: "open-perms",
    label: "Open Permissions",
    url: "https://help.nexusmods.com/article/28-file-submission-guidelines",
    tone: "emerald",
    title: "Author indicates open permissions — click for Nexus guidelines",
  },
];

export function stripDescriptionToLines(description?: string | null): string[] {
  if (!description) return [];
  const text = stripRichMarkup(description);
  return text
    .split(/\r?\n/)
    .map((l) => l.replace(/\s+/g, " ").trim())
    .filter(Boolean);
}

function extractSection(
  lines: string[],
  headingPattern: RegExp,
  stopPattern: RegExp,
  maxLines = 8,
  maxChars = 1200
): string | undefined {
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (headingPattern.test(line)) {
      const rest = line.replace(headingPattern, "").replace(/^[:\-\s]+/, "").trim();
      const out: string[] = [];
      if (rest) out.push(rest);
      for (let j = i + 1; j < lines.length && out.length < maxLines; j++) {
        const next = lines[j];
        if (stopPattern.test(next)) break;
        out.push(next);
      }
      const joined = out.join("\n").trim();
      if (joined) return joined.slice(0, maxChars);
    }
  }
  return undefined;
}

const SECTION_STOP =
  /^(?:installation|how\s+to\s+install|requirements?|changelog|version\s+history|known\s+issues|faq|compatibility|downloads?|screenshots?|videos?|features?|description)\b[:\-]?$/i;

export function extractPermissions(description?: string | null): string | undefined {
  const lines = stripDescriptionToLines(description);
  if (!lines.length) return undefined;
  const section = extractSection(
    lines,
    /^(?:permissions?(?:\s*(?:&|and)\s*credits?)?|licen[cs]e(?:\s*(?:&|and)\s*permissions?)?|terms\s+of\s+use|redistribution)\b/i,
    SECTION_STOP
  );
  if (section) return section;
  const inline = lines.find((l) =>
    /\b(do not reupload|all rights reserved|creative commons|mit license|apache 2\.0|gpl|permission required|open permissions?|no permission)\b/i.test(
      l
    )
  );
  return inline ? inline.slice(0, 320) : undefined;
}

export function extractCredits(description?: string | null): string | undefined {
  const lines = stripDescriptionToLines(description);
  if (!lines.length) return undefined;
  return extractSection(
    lines,
    /^(?:credits?(?:\s*(?:&|and)\s*(?:thanks|attribution|acknowledg(?:e)?ments?))?|special\s+thanks|acknowledg(?:e)?ments?|attribution|contributors?)\b/i,
    SECTION_STOP
  );
}

export function extractUsageNotes(description?: string | null): string | undefined {
  const lines = stripDescriptionToLines(description);
  if (!lines.length) return undefined;
  return extractSection(
    lines,
    /^(?:usage(?:\s+guidelines?)?|modpack\s+usage|redistribution\s+rules|legal\s+notices?)\b/i,
    SECTION_STOP
  );
}

export function buildNexusPermissionsUrl(modId: number): string {
  return `https://www.nexusmods.com/runescapedragonwilds/mods/${modId}?tab=description#permissions`;
}

export function resolveLicenseBadges(input: {
  texts: Array<string | null | undefined>;
  provider?: "nexus" | "curseforge" | "github";
  permissionsUrl?: string;
  repo?: string;
}): LicenseBadge[] {
  const badges: LicenseBadge[] = [];
  const seen = new Set<string>();
  const add = (b: LicenseBadge) => {
    if (!seen.has(b.id)) {
      seen.add(b.id);
      badges.push(b);
    }
  };

  const combined = input.texts.filter(Boolean).join("\n");
  for (const rule of KNOWN_LICENSES) {
    if (rule.pattern.test(combined)) {
      add({
        id: rule.id,
        label: rule.label,
        url: rule.url,
        tone: rule.tone,
        title: rule.title,
      });
    }
  }

  if (/distribution restricted|website downloads only/i.test(combined)) {
    add({
      id: "cf-restricted",
      label: "Website Downloads Only",
      url: "https://support.curseforge.com/en/support/solutions/articles/9000207877-project-distribution-toggle",
      tone: "amber",
      title: "CurseForge author disabled 3rd-party direct downloads — click to learn more",
    });
  } else if (/direct distribution allowed/i.test(combined)) {
    add({
      id: "cf-allowed",
      label: "CurseForge Distribution OK",
      url: "https://support.curseforge.com/en/support/solutions/articles/9000207877-project-distribution-toggle",
      tone: "emerald",
      title: "CurseForge author allows direct launcher downloads — click to learn more",
    });
  }

  if (input.provider === "nexus" && input.permissionsUrl) {
    add({
      id: "nexus-perms",
      label: "Nexus Permissions",
      url: input.permissionsUrl,
      tone: "zinc",
      title: "Open mod page on Nexus Mods to view full Permissions & Credits",
    });
  } else if (input.provider === "curseforge" && input.permissionsUrl) {
    add({
      id: "cf-perms",
      label: "CurseForge License",
      url: input.permissionsUrl,
      tone: "zinc",
      title: "Open mod page on CurseForge to view license details",
    });
  } else if (input.provider === "github" && input.repo) {
    add({
      id: "gh-license",
      label: "GitHub License",
      url: "https://github.com/" + input.repo,
      tone: "zinc",
      title: "View repository license on GitHub",
    });
  }

  return badges;
}
