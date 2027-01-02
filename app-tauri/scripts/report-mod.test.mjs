import test from "node:test";
import assert from "node:assert/strict";
import {
  buildAuthorDmDestinations,
  buildReportDestination,
  buildReportEmail,
  detectReportProviders,
  formatAuthorOutreachMessage,
  formatReportSummary,
  normalizeGithubRepo,
  REPORT_QUICK_TEMPLATES,
} from "../src/lib/reportMod.ts";
import { suggestTagsForMod, formatTagSuggestionNote } from "../src/lib/modTags.ts";

test("detects Nexus, CurseForge, and GitHub providers cleanly", () => {
  assert.deepEqual(
    detectReportProviders({
      modName: "Sample",
      nexusModId: 643,
      curseforgeUrl: "https://www.curseforge.com/runescape-dragonwilds/mods/sample",
    }),
    ["nexus", "curseforge"]
  );
  assert.deepEqual(
    detectReportProviders({
      modName: "Settings Menu",
      githubRepo: "gh0sted5456-us/RSDW-SettingsMenu",
    }),
    ["github"]
  );
  assert.equal(
    normalizeGithubRepo("https://github.com/owner/repo.git"),
    "owner/repo"
  );
});

test("routes Nexus, CurseForge, and GitHub report destinations accurately by category", () => {
  const nexusMalware = buildReportDestination("nexus", "malware", {
    modName: "BadMod",
    nexusModId: 999,
  });
  assert.equal(
    nexusMalware.primaryUrl,
    "https://www.nexusmods.com/runescapedragonwilds/mods/999#report-abuse"
  );
  assert.equal(nexusMalware.primaryOpensInApp, true);
  assert.ok(nexusMalware.secondaryUrl?.includes("help.nexusmods.com"));

  const dmcaEmail = buildReportEmail(
    "nexus",
    "copyright",
    { modName: "CopiedMod", author: "Thief", nexusModId: 999 },
    "Re-uploaded without permission.",
    "https://www.nexusmods.com/runescapedragonwilds/mods/999"
  );
  assert.equal(dmcaEmail.to, "dmca@nexusmods.com");
  assert.match(dmcaEmail.subject, /DMCA.*CopiedMod.*#999/);
  assert.match(dmcaEmail.body, /Re-uploaded without permission/);
  assert.ok(dmcaEmail.mailtoUrl.startsWith("mailto:dmca@nexusmods.com?"));

  const supportEmail = buildReportEmail(
    "nexus",
    "inappropriate",
    { modName: "NSFWMod", nexusModId: 888 },
    "",
    "https://www.nexusmods.com/runescapedragonwilds/mods/888"
  );
  assert.equal(supportEmail.to, "support@nexusmods.com");

  const cfDmca = buildReportDestination("curseforge", "copyright", {
    modName: "CopiedMod",
    curseforgeUrl: "https://www.curseforge.com/runescape-dragonwilds/mods/copied",
  });
  assert.equal(
    cfDmca.primaryUrl,
    "https://support.curseforge.com/en/support/tickets/new"
  );
  assert.equal(
    cfDmca.secondaryUrl,
    "https://www.curseforge.com/runescape-dragonwilds/mods/copied"
  );

  const ghMalware = buildReportDestination("github", "malware", {
    modName: "SuspiciousTool",
    githubRepo: "someone/suspicious-mod",
  });
  assert.equal(
    ghMalware.primaryUrl,
    "https://github.com/contact/report-content?content_url=https%3A%2F%2Fgithub.com%2Fsomeone%2Fsuspicious-mod"
  );

  const ghDmca = buildReportDestination("github", "copyright", {
    modName: "SuspiciousTool",
    githubRepo: "someone/suspicious-mod",
  });
  assert.equal(ghDmca.primaryUrl, "https://github.com/contact/dmca");
});

test("formats clean copy-ready report summary", () => {
  const text = formatReportSummary(
    "nexus",
    "permissions",
    { modName: "Example Mod", author: "AuthorX", version: "1.2.0" },
    "Re-uploaded without license notice.",
    "https://www.nexusmods.com/runescapedragonwilds/mods/123"
  );
  assert.ok(text.includes("Mod Report (Nexus Mods)"));
  assert.ok(text.includes("Mod: Example Mod"));
  assert.ok(text.includes("Author: AuthorX"));
  assert.ok(text.includes("License, Permissions, or Credits Violation"));
  assert.ok(text.includes("Re-uploaded without license notice."));
});

test("builds Nexus and CurseForge author DM destinations and outreach message", () => {
  const dests = buildAuthorDmDestinations({
    modName: "Stolen Kit",
    author: "Some Author",
    curseforgeUrl: "https://www.curseforge.com/runescape-dragonwilds/mods/stolen-kit",
  });
  // Detected CurseForge storefront sorts first
  assert.equal(dests[0].provider, "curseforge");
  assert.equal(dests[0].isDetectedStorefront, true);
  assert.match(dests[0].url, /curseforge\.com\/members\/some-author/i);
  assert.equal(dests[1].provider, "nexus");
  assert.match(dests[1].url, /next\.nexusmods\.com\/profile\/Some%20Author/i);

  const msg = formatAuthorOutreachMessage({
    auditedModName: "Stolen Kit",
    referenceModName: "Original Kit",
    author: "Some Author",
    similarityScore: 82,
    containmentScore: 95,
    exactFilesCount: 12,
    blueprintMatchesCount: 4,
    saveMatchesCount: 3,
    missingLicenses: ["license-jonesing4space.txt"],
  });
  assert.match(msg, /Hi Some Author/);
  assert.match(msg, /82%/);
  assert.match(msg, /12 file\(s\)/);
  assert.match(msg, /license-jonesing4space\.txt/);
});

test("supports inappropriate content reporting templates and smart mod tag recommendations", () => {
  assert.ok(REPORT_QUICK_TEMPLATES.copyright.length >= 2);
  assert.ok(REPORT_QUICK_TEMPLATES.inappropriate.length >= 2);
  const ghInapp = buildReportDestination("github", "inappropriate", {
    modName: "Offensive Mod",
    githubRepo: "user/bad-repo",
  });
  assert.ok(ghInapp.primaryUrl.includes("/contact/report-abuse"));

  const recs = suggestTagsForMod({
    name: "Northrend Building Kit",
    summary: "Adds carved walls, floors, roofs and decorative plants via RuneSchema for co-op & dedicated servers.",
    existingTags: ["RuneSchema"],
  });
  const tags = recs.map((r) => r.tag);
  assert.ok(tags.includes("Building Kit"));
  assert.ok(tags.includes("Dedicated Server"));
  assert.ok(!tags.includes("RuneSchema")); // already present
  assert.match(formatTagSuggestionNote("Northrend Building Kit", tags.slice(0, 2)), /Suggested tags/);
});
