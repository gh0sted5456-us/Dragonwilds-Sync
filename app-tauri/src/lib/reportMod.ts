export type ReportProvider = "nexus" | "curseforge" | "github";

export type ReportCategoryId =
  | "copyright"
  | "inappropriate"
  | "malware"
  | "permissions"
  | "abuse"
  | "spam"
  | "other";

export interface ReportCategory {
  id: ReportCategoryId;
  label: string;
  shortLabel: string;
  description: string;
  severity: "critical" | "high" | "medium";
}

export const REPORT_CATEGORIES: ReportCategory[] = [
  {
    id: "copyright",
    label: "Copyright, Stolen Assets, or DMCA Violation",
    shortLabel: "Copyright / Stolen Assets",
    description:
      "Re-uploaded mod, stolen 3D models/textures/Blueprints/code, or copyright infringement without owner permission.",
    severity: "high",
  },
  {
    id: "inappropriate",
    label: "Inappropriate, NSFW, or Offensive Content",
    shortLabel: "Inappropriate / NSFW",
    description:
      "Unmarked adult/NSFW imagery, graphic violence, offensive material, or content violating community decency rules.",
    severity: "high",
  },
  {
    id: "malware",
    label: "Malware, Virus, or Security Threat",
    shortLabel: "Malware / Security",
    description:
      "Suspicious executables, obfuscated scripts, credential theft, or unauthorized network/file activity.",
    severity: "critical",
  },
  {
    id: "permissions",
    label: "License, Permissions, or Credits Violation",
    shortLabel: "Permissions / Credits",
    description:
      "Violates the original author's stated license, redistribution rules, or omits required attributions.",
    severity: "high",
  },
  {
    id: "abuse",
    label: "Harassment, Hate Speech, or Abusive Behavior",
    shortLabel: "Harassment / Abuse",
    description:
      "Targeted harassment, doxxing, hate speech, or prohibited content violating community standards.",
    severity: "high",
  },
  {
    id: "spam",
    label: "Misleading, Scam Link, or Spam Upload",
    shortLabel: "Spam / Misleading",
    description:
      "Fake mod listing, malicious external link, misleading download, or repetitive spam upload.",
    severity: "medium",
  },
  {
    id: "other",
    label: "Other Terms of Service Violation",
    shortLabel: "Other Policy Issue",
    description:
      "Any other breach of the host platform's moderation rules or upload guidelines.",
    severity: "medium",
  },
];

export const REPORT_QUICK_TEMPLATES: Record<ReportCategoryId, string[]> = {
  copyright: [
    "Re-uploaded original mod files without the creator's permission.",
    "Contains stolen 3D meshes, textures, or Blueprint assets from another mod.",
    "Original work URL: https://",
  ],
  inappropriate: [
    "Contains unmarked NSFW / adult content without required content filters.",
    "Includes inappropriate, graphic, or offensive imagery/text in gallery or description.",
    "Violates community decency guidelines or uses misleading SFW tags.",
  ],
  malware: [
    "Contains suspicious executable, DLL, or obfuscated script outside normal mod files.",
    "Attempts unauthorized network requests or file modifications outside the game directory.",
  ],
  permissions: [
    "License / attribution file was stripped or modified from the original package.",
    "Original author explicitly disallows re-uploads or redistribution.",
  ],
  abuse: [
    "Contains targeted harassment, hate speech, or personal information (doxxing).",
  ],
  spam: [
    "Fake or empty mod archive / misleading description / external scam link.",
  ],
  other: [
    "Violates platform upload guidelines or terms of service.",
  ],
};

export interface ReportModContext {
  modName: string;
  author?: string | null;
  version?: string | null;
  nexusModId?: number | null;
  nexusUrl?: string | null;
  curseforgeModId?: number | null;
  curseforgeUrl?: string | null;
  githubRepo?: string | null;
  githubUrl?: string | null;
  pageUrl?: string | null;
}

export interface ReportDestination {
  provider: ReportProvider;
  providerLabel: string;
  primaryLabel: string;
  primaryUrl: string;
  primaryOpensInApp: boolean;
  secondaryLabel?: string;
  secondaryUrl?: string;
  secondaryOpensInApp?: boolean;
  instructions: string[];
  targetModUrl: string | null;
}

export function normalizeGithubRepo(input?: string | null): string | null {
  if (!input) return null;
  const trimmed = input.trim();
  if (!trimmed) return null;
  const urlMatch = /^https?:\/\/(?:www\.)?github\.com\/([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)(?:\/.*)?$/i.exec(
    trimmed
  );
  if (urlMatch) {
    return urlMatch[1].replace(/\.git$/i, "");
  }
  const plainMatch = /^([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)$/.exec(trimmed);
  if (plainMatch) {
    return plainMatch[1].replace(/\.git$/i, "");
  }
  return null;
}

export function detectReportProviders(ctx: ReportModContext): ReportProvider[] {
  const found: ReportProvider[] = [];
  const page = (ctx.pageUrl || "").toLowerCase();

  if (
    (ctx.nexusModId && ctx.nexusModId > 0) ||
    (ctx.nexusUrl && ctx.nexusUrl.toLowerCase().includes("nexusmods.com")) ||
    page.includes("nexusmods.com")
  ) {
    found.push("nexus");
  }
  if (
    (ctx.curseforgeModId && ctx.curseforgeModId > 0) ||
    (ctx.nexusModId && ctx.nexusModId < 0) ||
    (ctx.curseforgeUrl &&
      ctx.curseforgeUrl.toLowerCase().includes("curseforge.com")) ||
    page.includes("curseforge.com")
  ) {
    found.push("curseforge");
  }
  if (
    normalizeGithubRepo(ctx.githubRepo) ||
    normalizeGithubRepo(ctx.githubUrl) ||
    normalizeGithubRepo(ctx.pageUrl)
  ) {
    found.push("github");
  }
  return found;
}

export function buildReportDestination(
  provider: ReportProvider,
  category: ReportCategoryId,
  ctx: ReportModContext,
  overrideUrl?: string
): ReportDestination {
  const custom = overrideUrl?.trim() || "";

  if (provider === "nexus") {
    const directModUrl =
      (custom.toLowerCase().includes("nexusmods.com") ? custom : null) ||
      (ctx.nexusModId && ctx.nexusModId > 0
        ? `https://www.nexusmods.com/runescapedragonwilds/mods/${ctx.nexusModId}`
        : null) ||
      (ctx.nexusUrl && ctx.nexusUrl.toLowerCase().includes("nexusmods.com")
        ? ctx.nexusUrl
        : null) ||
      (ctx.pageUrl && ctx.pageUrl.toLowerCase().includes("nexusmods.com")
        ? ctx.pageUrl
        : null);

    const moderationHelpUrl =
      "https://help.nexusmods.com/article/20-moderation-and-reporting-content";

    if (directModUrl) {
      const reportJumpUrl = `${directModUrl.split("#")[0]}#report-abuse`;
      return {
        provider: "nexus",
        providerLabel: "Nexus Mods",
        primaryLabel:
          category === "copyright"
            ? "Open Mod Page → Report Abuse / DMCA"
            : "Open Mod Page → Report Abuse",
        primaryUrl: reportJumpUrl,
        primaryOpensInApp: true,
        secondaryLabel: "Nexus Reporting & DMCA Guide",
        secondaryUrl: moderationHelpUrl,
        secondaryOpensInApp: false,
        targetModUrl: directModUrl.split("#")[0],
        instructions:
          category === "copyright"
            ? [
                "Sync will scroll straight to and highlight the Report Abuse button (right next to Share, above Requirements).",
                "Or copy the pre-written DMCA email below and send it directly to dmca@nexusmods.com from your email provider.",
                "Include links to the original work, license, or proof of ownership.",
              ]
            : [
                "Sync will scroll straight to and highlight the Report Abuse button (right next to Share, above Requirements).",
                "If you don't see Report Abuse (or aren't signed in), copy the automated email below and send it to support@nexusmods.com.",
              ],
      };
    }

    return {
      provider: "nexus",
      providerLabel: "Nexus Mods",
      primaryLabel: "Open Nexus Reporting Center",
      primaryUrl: moderationHelpUrl,
      primaryOpensInApp: false,
      secondaryLabel: "Browse Dragonwilds on Nexus",
      secondaryUrl: "https://www.nexusmods.com/games/runescapedragonwilds/mods",
      secondaryOpensInApp: true,
      targetModUrl: null,
      instructions: [
        "Paste the Nexus mod URL above to jump straight to that mod's page, or open the Nexus Mods Reporting Guide.",
        "On any Nexus mod page, click Report Abuse to submit your report directly to Nexus moderation.",
      ],
    };
  }

  if (provider === "curseforge") {
    const directCfUrl =
      (custom.toLowerCase().includes("curseforge.com") ? custom : null) ||
      (ctx.curseforgeUrl &&
      ctx.curseforgeUrl.toLowerCase().includes("curseforge.com")
        ? ctx.curseforgeUrl
        : null) ||
      (ctx.pageUrl && ctx.pageUrl.toLowerCase().includes("curseforge.com")
        ? ctx.pageUrl
        : null);

    const supportTicketUrl =
      "https://support.curseforge.com/en/support/tickets/new";

    if (category === "copyright" || !directCfUrl) {
      return {
        provider: "curseforge",
        providerLabel: "CurseForge",
        primaryLabel:
          category === "copyright"
            ? "Open CurseForge Copyright / Support Ticket"
            : "Open CurseForge Support Ticket",
        primaryUrl: supportTicketUrl,
        primaryOpensInApp: false,
        secondaryLabel: directCfUrl ? "Open CurseForge Mod Page" : undefined,
        secondaryUrl: directCfUrl || undefined,
        secondaryOpensInApp: Boolean(directCfUrl),
        targetModUrl: directCfUrl,
        instructions:
          category === "copyright"
            ? [
                "Submit a formal copyright/DMCA ticket on the CurseForge Support Portal.",
                "Paste the copied report summary with the CurseForge project URL and proof of original ownership.",
              ]
            : [
                "Open the CurseForge Support Portal to file a moderation ticket, or paste the CurseForge mod URL above to open the project page directly.",
                "Paste the copied report summary into the ticket description.",
              ],
      };
    }

    return {
      provider: "curseforge",
      providerLabel: "CurseForge",
      primaryLabel: "Open CurseForge Mod Page → Report",
      primaryUrl: directCfUrl,
      primaryOpensInApp: true,
      secondaryLabel: "Open CurseForge Support Ticket",
      secondaryUrl: supportTicketUrl,
      secondaryOpensInApp: false,
      targetModUrl: directCfUrl,
      instructions: [
        "Click the Report Project button in the CurseForge project sidebar (or use Support Ticket for detailed evidence).",
        "Choose the matching reason and paste the copied report summary.",
      ],
    };
  }

  // GitHub
  const repo =
    normalizeGithubRepo(custom) ||
    normalizeGithubRepo(ctx.githubRepo) ||
    normalizeGithubRepo(ctx.githubUrl) ||
    normalizeGithubRepo(ctx.pageUrl);
  const repoUrl = repo ? `https://github.com/${repo}` : null;

  if (category === "copyright") {
    return {
      provider: "github",
      providerLabel: "GitHub",
      primaryLabel: "Open GitHub DMCA Takedown Form",
      primaryUrl: "https://github.com/contact/dmca",
      primaryOpensInApp: false,
      secondaryLabel: repoUrl ? `Open ${repo}` : undefined,
      secondaryUrl: repoUrl || undefined,
      secondaryOpensInApp: false,
      targetModUrl: repoUrl,
      instructions: [
        "GitHub handles copyright and stolen-asset takedowns through its official DMCA form.",
        "Paste the copied report summary along with the repository URL and links to the original work.",
      ],
    };
  }

  if (category === "abuse" || category === "inappropriate") {
    return {
      provider: "github",
      providerLabel: "GitHub",
      primaryLabel: "Open GitHub Report Abuse Form",
      primaryUrl: repoUrl
        ? `https://github.com/contact/report-abuse?report=${encodeURIComponent(repo!.split("/")[0])}`
        : "https://github.com/contact/report-abuse",
      primaryOpensInApp: false,
      secondaryLabel: repoUrl ? `Open ${repo}` : undefined,
      secondaryUrl: repoUrl || undefined,
      secondaryOpensInApp: false,
      targetModUrl: repoUrl,
      instructions: [
        "Use GitHub's official Report Abuse form to notify GitHub Trust & Safety.",
        "Paste the copied report summary and include links to specific releases, commits, or comments.",
      ],
    };
  }

  const reportContentUrl = repoUrl
    ? `https://github.com/contact/report-content?content_url=${encodeURIComponent(repoUrl)}`
    : "https://github.com/contact/report-content";

  return {
    provider: "github",
    providerLabel: "GitHub",
    primaryLabel: "Open GitHub Report Content Form",
    primaryUrl: reportContentUrl,
    primaryOpensInApp: false,
    secondaryLabel: repoUrl ? `Open ${repo}` : undefined,
    secondaryUrl: repoUrl || undefined,
    secondaryOpensInApp: false,
    targetModUrl: repoUrl,
    instructions: [
      "GitHub's Report Content form is pre-addressed to this repository URL when available.",
      "Choose the matching policy category and paste the copied report summary with any supporting links.",
    ],
  };
}

export interface ReportEmailDraft {
  to: string;
  subject: string;
  body: string;
  fullText: string;
  mailtoUrl: string;
}

/**
 * Generates a clean, ready-to-send report email (To, Subject, Body + mailto link)
 * so users can paste directly into Gmail/Outlook/Yahoo/Proton or open their mail client
 * whenever an on-page report button isn't visible or for formal DMCA/moderation escalation.
 */
export function buildReportEmail(
  provider: ReportProvider,
  categoryId: ReportCategoryId,
  ctx: ReportModContext,
  details: string,
  targetUrl: string | null
): ReportEmailDraft {
  const cat =
    REPORT_CATEGORIES.find((c) => c.id === categoryId) ?? REPORT_CATEGORIES[0];
  const isDmca = categoryId === "copyright";
  const to =
    provider === "nexus"
      ? isDmca
        ? "dmca@nexusmods.com"
        : "support@nexusmods.com"
      : provider === "curseforge"
        ? isDmca
          ? "dmca@overwolf.com"
          : "support@curseforge.com"
        : isDmca
          ? "copyright@github.com"
          : "support@github.com";

  const providerName =
    provider === "nexus"
      ? "Nexus Mods"
      : provider === "curseforge"
        ? "CurseForge"
        : "GitHub";
  const idTag =
    provider === "nexus" && ctx.nexusModId && ctx.nexusModId > 0
      ? ` (Nexus Mod #${ctx.nexusModId})`
      : provider === "curseforge" && ctx.curseforgeModId && ctx.curseforgeModId > 0
        ? ` (CurseForge #${ctx.curseforgeModId})`
        : "";
  const subject = `[${isDmca ? "DMCA / Copyright" : cat.shortLabel} Report] RuneScape: Dragonwilds — ${ctx.modName}${idTag}`;

  const bodyLines = [
    `Hello ${providerName} Moderation Team,`,
    "",
    `I would like to report a RuneScape: Dragonwilds mod listing for: ${cat.label}.`,
    "",
    `Mod Name: ${ctx.modName}`,
    ctx.author ? `Listed Author / Uploader: ${ctx.author}` : null,
    ctx.version ? `Version: ${ctx.version}` : null,
    targetUrl ? `Mod URL: ${targetUrl}` : null,
    "",
    "Details & Supporting Evidence:",
    details.trim() || "(Describe the issue and paste links to the original work, permissions, or evidence here.)",
    "",
    isDmca
      ? "Please review this listing for unauthorized redistribution / copyright infringement in accordance with your DMCA and permissions policies."
      : "Please review this listing in accordance with your community moderation guidelines.",
    "",
    "Thank you,",
    "[Your Name / Username]",
  ].filter((l): l is string => l !== null);

  const body = bodyLines.join("\n");
  const fullText = `To: ${to}\nSubject: ${subject}\n\n${body}`;
  const mailtoUrl = `mailto:${to}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
  return { to, subject, body, fullText, mailtoUrl };
}

export function formatReportSummary(
  provider: ReportProvider,
  categoryId: ReportCategoryId,
  ctx: ReportModContext,
  details: string,
  targetUrl: string | null
): string {
  const cat =
    REPORT_CATEGORIES.find((c) => c.id === categoryId) ?? REPORT_CATEGORIES[0];
  const providerName =
    provider === "nexus"
      ? "Nexus Mods"
      : provider === "curseforge"
        ? "CurseForge"
        : "GitHub";

  const lines = [
    `Mod Report (${providerName})`,
    `Mod: ${ctx.modName}`,
  ];
  if (ctx.author) lines.push(`Author: ${ctx.author}`);
  if (ctx.version) lines.push(`Version: ${ctx.version}`);
  if (targetUrl) lines.push(`Source URL: ${targetUrl}`);
  lines.push(`Category: ${cat.label}`);
  if (details.trim()) {
    lines.push("", "Details / Evidence:", details.trim());
  }
  return lines.join("\n");
}

export interface AuthorDmDestination {
  provider: ReportProvider;
  providerLabel: string;
  label: string;
  url: string;
  secondaryLabel?: string;
  secondaryUrl?: string;
  isDetectedStorefront: boolean;
  note: string;
}

export function buildAuthorDmDestinations(
  ctx: ReportModContext
): AuthorDmDestination[] {
  const detected = new Set(detectReportProviders(ctx));
  const author = (ctx.author || "").trim();
  const repo =
    normalizeGithubRepo(ctx.githubRepo) ||
    normalizeGithubRepo(ctx.githubUrl) ||
    normalizeGithubRepo(ctx.pageUrl);

  const out: AuthorDmDestination[] = [];

  // Nexus Mods Messaging
  const nexusAuthorUrl = author
    ? `https://next.nexusmods.com/profile/${encodeURIComponent(author)}`
    : "https://www.nexusmods.com/users/myaccount?tab=messages";
  out.push({
    provider: "nexus",
    providerLabel: "Nexus Mods",
    label: author
      ? `DM ${author} on Nexus Mods`
      : "Open Nexus Mods Messaging",
    url: nexusAuthorUrl,
    secondaryLabel: author ? "Nexus Inbox" : undefined,
    secondaryUrl: author
      ? "https://www.nexusmods.com/users/myaccount?tab=messages"
      : undefined,
    isDetectedStorefront: detected.has("nexus"),
    note: author
      ? "Opens the author's Nexus Mods profile so you can click Send Message (message is copied to your clipboard)."
      : "Opens your Nexus Mods inbox to compose a direct message to the author.",
  });

  // CurseForge Messaging
  const cfAuthorSlug = author
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "");
  const cfAuthorUrl = cfAuthorSlug
    ? `https://www.curseforge.com/members/${encodeURIComponent(cfAuthorSlug)}`
    : "https://www.curseforge.com/inbox";
  out.push({
    provider: "curseforge",
    providerLabel: "CurseForge",
    label: author
      ? `DM ${author} on CurseForge`
      : "Open CurseForge Messaging",
    url: cfAuthorUrl,
    secondaryLabel: author ? "CurseForge Inbox" : undefined,
    secondaryUrl: author ? "https://www.curseforge.com/inbox" : undefined,
    isDetectedStorefront: detected.has("curseforge"),
    note: author
      ? "Opens the author's CurseForge member profile to send a direct message (message is copied to your clipboard)."
      : "Opens CurseForge messaging inbox to reach the mod author.",
  });

  if (repo) {
    out.push({
      provider: "github",
      providerLabel: "GitHub",
      label: `Open Issue on ${repo}`,
      url: `https://github.com/${repo}/issues/new`,
      isDetectedStorefront: detected.has("github"),
      note: "Opens a new GitHub issue on the mod repository with your message copied to the clipboard.",
    });
  }

  // Sort detected storefront(s) first so the primary host is always front and center
  return out.sort(
    (a, b) => Number(b.isDetectedStorefront) - Number(a.isDetectedStorefront)
  );
}

export function formatAuthorOutreachMessage(params: {
  auditedModName: string;
  referenceModName: string;
  author?: string | null;
  similarityScore: number;
  containmentScore: number;
  exactFilesCount: number;
  blueprintMatchesCount: number;
  saveMatchesCount: number;
  missingLicenses?: string[];
}): string {
  const greeting = params.author?.trim()
    ? `Hi ${params.author.trim()},`
    : "Hello,";
  const highlights: string[] = [
    `- Overall similarity: ${params.similarityScore}% (subset containment: ${params.containmentScore}%)`,
  ];
  if (params.exactFilesCount > 0) {
    highlights.push(
      `- Identical file hashes: ${params.exactFilesCount} file(s)`
    );
  }
  if (params.blueprintMatchesCount > 0) {
    highlights.push(
      `- Matching Blueprint / asset paths: ${params.blueprintMatchesCount}`
    );
  }
  if (params.saveMatchesCount > 0) {
    highlights.push(
      `- Matching save / schema record IDs: ${params.saveMatchesCount}`
    );
  }
  if (params.missingLicenses && params.missingLicenses.length > 0) {
    highlights.push(
      `- Missing license/attribution files: ${params.missingLicenses.join(", ")}`
    );
  }

  return [
    greeting,
    "",
    `I ran a comparison between "${params.auditedModName}" and "${params.referenceModName}" and noticed significant asset/code overlap:`,
    ...highlights,
    "",
    "Before escalating this through platform moderation, I wanted to reach out directly to check whether permissions, credits, or licensing need to be updated or if shared assets should be removed.",
    "",
    "Please let me know how you'd like to resolve this. Thanks!",
  ].join("\n");
}
