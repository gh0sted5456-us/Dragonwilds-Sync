import test from "node:test";
import assert from "node:assert/strict";
import {
  buildGitHubActionsWorkflowYaml,
  buildPowerShellSyncScript,
  formatReleaseCountdown,
  suggestPatternForGitHubAsset,
} from "../src/lib/authorAutomation.ts";

test("suggestPatternForGitHubAsset creates collision-free patterns for RuneSchema 3-file releases", () => {
  const assets = [
    "RuneSchema-1.0.7.3-Vortex.zip",
    "RuneSchema-Core-1.0.7.3-Vortex.zip",
    "RuneSchema.Helpy-Standalone-1.0.7.3.zip",
  ];

  const mainPat = suggestPatternForGitHubAsset(assets[0], assets);
  const corePat = suggestPatternForGitHubAsset(assets[1], assets);
  const helpyPat = suggestPatternForGitHubAsset(assets[2], assets);

  assert.equal(mainPat, "RuneSchema-*-Vortex.zip, !*core*");
  assert.equal(corePat, "RuneSchema-Core-*-Vortex.zip");
  assert.equal(helpyPat, "RuneSchema.Helpy-Standalone-*.zip");
});

test("formatReleaseCountdown formats future and due timestamps cleanly", () => {
  const base = Date.parse("2026-12-31T00:00:00Z");
  assert.equal(
    formatReleaseCountdown("2026-12-31T02:15:00Z", base),
    "in 2h 15m"
  );
  assert.equal(
    formatReleaseCountdown("2027-01-02T03:00:00Z", base),
    "in 2d 3h"
  );
  assert.equal(
    formatReleaseCountdown("2026-12-30T23:59:45Z", base),
    "Due now"
  );
});

test("generates PowerShell and GitHub Actions version-checked sync scripts", () => {
  const rule = {
    id: "r1",
    modKey: "nexus:570",
    modName: "RuneSchema",
    nexusV3Id: "v3-uuid-570",
    nexusModId: 570,
    curseforgeProjectId: null,
    githubRepo: "RSDW-Modding-Community/RuneSchema",
    includePrereleases: false,
    useReleaseNotesAsChangelog: true,
    archiveExistingVersion: true,
    updateModVersion: true,
    pushToCurseforge: false,
    cfReleaseType: "release",
    cfGameVersions: [],
    mappings: [
      {
        pattern: "RuneSchema-*-Vortex.zip, !*core*",
        slotId: "slot-1",
        slotName: "RuneSchema",
        displayName: "RuneSchema",
        category: "main",
        isPrimary: true,
        toNexus: true,
        toCurseforge: false,
      },
    ],
    enabled: true,
    autoPollMinutes: 30,
  };

  const ps1 = buildPowerShellSyncScript(rule);
  assert.ok(ps1.includes("RSDW-Modding-Community/RuneSchema"));
  assert.ok(ps1.includes("$NexusModId = 570"));
  assert.ok(ps1.includes("Already up to date on Nexus Mods"));

  const yml = buildGitHubActionsWorkflowYaml(rule);
  assert.ok(yml.includes("Nexus-Mods/upload-action@v1"));
  assert.ok(yml.includes("Check Nexus live version first"));
  assert.ok(yml.includes('file_id: "slot-1"'));
});
