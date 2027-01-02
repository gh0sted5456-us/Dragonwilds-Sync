import test from "node:test";
import assert from "node:assert/strict";
import {
  buildNexusPermissionsUrl,
  extractCredits,
  extractPermissions,
  extractUsageNotes,
  resolveLicenseBadges,
} from "../src/lib/licenses.ts";
import { resolveProviderRoute } from "../src/lib/providerRoute.ts";

test("resolves SPDX and Creative Commons badges with explanation links", () => {
  const mit = resolveLicenseBadges({
    texts: ["MIT License"],
    provider: "github",
    repo: "gh0sted5456-us/RSDW-SettingsMenu",
  });
  assert.ok(mit.some((b) => b.id === "mit" && b.url === "https://choosealicense.com/licenses/mit/"));
  assert.ok(mit.some((b) => b.id === "gh-license"));

  const cc = resolveLicenseBadges({
    texts: ["Licensed under CC BY-NC-SA 4.0"],
    provider: "nexus",
    permissionsUrl: "https://www.nexusmods.com/runescapedragonwilds/mods/643",
  });
  assert.ok(cc.some((b) => b.id === "cc-by-nc-sa" && b.url === "https://creativecommons.org/licenses/by-nc-sa/4.0/"));
  assert.ok(cc.some((b) => b.id === "nexus-perms"));
});

test("resolves Jonesing4Space local license and CurseForge distribution flags", () => {
  const j4s = resolveLicenseBadges({
    texts: ["Jonesing4Space Mod License · All rights reserved"],
  });
  assert.ok(j4s.some((b) => b.id === "j4s"));
  assert.ok(j4s.some((b) => b.id === "arr"));

  const cf = resolveLicenseBadges({
    texts: ["CurseForge · Distribution restricted (website downloads only)"],
    provider: "curseforge",
    permissionsUrl: "https://www.curseforge.com/runescape-dragonwilds/mods/example",
  });
  assert.ok(cf.some((b) => b.id === "cf-restricted"));
  assert.ok(cf.some((b) => b.id === "cf-perms"));
});

test("extracts permissions, credits, usage sections and direct Nexus permissions link", () => {
  const desc = `
    <p>Description</p>
    <p>Great mod for Dragonwilds.</p>
    <h3>Permissions and Credits</h3>
    <p>Do not reupload without written permission.</p>
    <h3>Special Thanks</h3>
    <p>Thanks to the RuneSchema team and beta testers.</p>
    <h3>Usage Guidelines</h3>
    <p>Safe to include in private friend server sync lists.</p>
    <h3>Changelog</h3>
    <p>v1.0 initial</p>
  `;
  assert.match(extractPermissions(desc) ?? "", /Do not reupload/);
  assert.match(extractCredits(desc) ?? "", /RuneSchema team/);
  assert.match(extractUsageNotes(desc) ?? "", /private friend server/);
  assert.equal(
    buildNexusPermissionsUrl(643),
    "https://www.nexusmods.com/runescapedragonwilds/mods/643?tab=description#permissions"
  );
});

test("routes Nexus mod permissions in-app, strips /games/ on mod URLs, and sends help.nexusmods.com externally", () => {
  assert.deepEqual(
    resolveProviderRoute(buildNexusPermissionsUrl(643)),
    {
      kind: "nexus",
      href: "https://www.nexusmods.com/runescapedragonwilds/mods/643?tab=description#permissions",
    }
  );
  assert.deepEqual(
    resolveProviderRoute(
      "https://nexusmods.com/games/runescapedragonwilds/mods/643?tab=description#permissions"
    ),
    {
      kind: "nexus",
      href: "https://www.nexusmods.com/runescapedragonwilds/mods/643?tab=description#permissions",
    }
  );
  assert.deepEqual(
    resolveProviderRoute("https://help.nexusmods.com/article/28-file-submission-guidelines"),
    {
      kind: "external",
      href: "https://help.nexusmods.com/article/28-file-submission-guidelines",
    }
  );
  // API key settings & login portals must open in the user's real external browser (never blocked in-app)
  assert.deepEqual(
    resolveProviderRoute("https://next.nexusmods.com/settings/api-keys"),
    {
      kind: "external",
      href: "https://next.nexusmods.com/settings/api-keys",
    }
  );
  assert.deepEqual(
    resolveProviderRoute("https://users.nexusmods.com/login"),
    {
      kind: "external",
      href: "https://users.nexusmods.com/login",
    }
  );
  // Ko-fi creator pages route inside Sync's application browser; spoofed domains never do
  assert.deepEqual(
    resolveProviderRoute("https://www.ko-fi.com/jonesing4space"),
    {
      kind: "kofi",
      href: "https://ko-fi.com/jonesing4space",
    }
  );
  assert.deepEqual(
    resolveProviderRoute("http://ko-fi.com/mathayus"),
    {
      kind: "kofi",
      href: "https://ko-fi.com/mathayus",
    }
  );
  assert.deepEqual(
    resolveProviderRoute("https://ko-fi.com.evil.example/jonesing4space"),
    {
      kind: "external",
      href: "https://ko-fi.com.evil.example/jonesing4space",
    }
  );
});
