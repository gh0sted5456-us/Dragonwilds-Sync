import test from "node:test";
import assert from "node:assert/strict";
import {
  applyLicensePreset,
  createDefaultSyncManifest,
  inferSourceFromUrl,
  parseRequirementReference,
  parseSyncManifestJson,
  sanitizeManifestModId,
  serializeSyncManifestJson,
  SHARING_EXCEPTION_PRESETS,
  SYNC_LICENSE_PRESETS,
} from "../src/lib/syncManifest.ts";

test("createDefaultSyncManifest seeds identity, source, and default permissions cleanly", () => {
  const manifest = createDefaultSyncManifest({
    id: "Northrend Building Kit!",
    name: "Northrend Building Kit",
    version: "0.4.2",
    author: "Jonesing4Space",
    lane: "runeschema",
    projectUrl: "https://www.nexusmods.com/runescapedragonwilds/mods/1024",
    presetId: "jonesing4space",
  });

  assert.equal(manifest.schema, "Dragonwilds.Sync.Mod.v2");
  assert.equal(manifest.mod.id, "Northrend_Building_Kit");
  assert.equal(manifest.source?.provider, "nexus");
  assert.equal(manifest.source?.projectId, 1024);
  assert.equal(manifest.legal?.licensePreset, "jonesing4space");
  assert.equal(manifest.legal?.permissions?.reupload, "denied");
  assert.equal(manifest.legal?.permissions?.serverSync, "allowed");
  assert.equal(manifest.legal?.permissions?.creditRequired, true);
  assert.ok((manifest.legal?.sharingExceptions?.length ?? 0) >= 2);
});

test("applyLicensePreset updates permissions matrix and preserves custom notes", () => {
  const base = createDefaultSyncManifest({ id: "DemoMod", presetId: "all-rights-reserved" });
  base.legal.permissionsNotes = "Ask on Discord first.";
  const mit = applyLicensePreset(base, "mit");

  assert.equal(mit.legal?.spdx, "MIT");
  assert.equal(mit.legal?.permissions?.reupload, "allowed");
  assert.equal(mit.legal?.permissions?.modify, "allowed");
  assert.equal(mit.legal?.permissions?.commercial, "allowed");
  assert.equal(mit.legal?.permissionsNotes, "Ask on Discord first.");

  const ccNcNd = applyLicensePreset(mit, "cc-by-nc-nd-4.0");
  assert.equal(ccNcNd.legal?.spdx, "CC-BY-NC-ND-4.0");
  assert.equal(ccNcNd.legal?.permissions?.modify, "denied");
  assert.equal(ccNcNd.legal?.permissions?.commercial, "denied");
  assert.equal(ccNcNd.legal?.permissions?.serverSync, "allowed");
  assert.ok(ccNcNd.legal?.sharingExceptions?.length > 0);
});

test("serializeSyncManifestJson and parseSyncManifestJson round-trip cleanly with sharing exceptions", () => {
  const manifest = createDefaultSyncManifest({
    id: "StainedGlass",
    name: "Stained Glass",
    author: "Jonesing4Space",
    version: "1.2.0",
  });
  manifest.legal.sharingExceptions = [
    SHARING_EXCEPTION_PRESETS[0],
    "Allowed on private guild servers with credit",
  ];
  manifest.legal.credits = [
    { name: "RE-UE4SS Team", role: "UE4SS", license: "MIT", url: "https://github.com/UE4SS-RE/RE-UE4SS" },
  ];

  const json = serializeSyncManifestJson(manifest);
  const parsed = parseSyncManifestJson(json);
  assert.ok(parsed);
  assert.equal(parsed.mod.id, "StainedGlass");
  assert.equal(parsed.legal?.sharingExceptions?.length, 2);
  assert.equal(parsed.legal?.credits?.[0]?.name, "RE-UE4SS Team");
  assert.equal(parseSyncManifestJson('{"schema":"Dragonwilds.Sync.Save.v1"}'), null);
});

test("inferSourceFromUrl detects Nexus, CurseForge, and GitHub links", () => {
  assert.deepEqual(inferSourceFromUrl("https://www.nexusmods.com/runescapedragonwilds/mods/939"), {
    provider: "nexus",
    projectUrl: "https://www.nexusmods.com/runescapedragonwilds/mods/939",
    projectId: 939,
  });
  assert.deepEqual(inferSourceFromUrl("https://github.com/gh0sted5456-us/RSDW-SettingsMenu"), {
    provider: "github",
    projectUrl: "https://github.com/gh0sted5456-us/RSDW-SettingsMenu",
    githubRepo: "gh0sted5456-us/RSDW-SettingsMenu",
  });
  assert.equal(sanitizeManifestModId("   My / Cool * Mod!  "), "My_Cool_Mod");
  assert.ok(SYNC_LICENSE_PRESETS.length >= 10);
});

test("parseRequirementReference and manifest round-trip support unpublished draft Nexus mod numbers", () => {
  const bare = parseRequirementReference("1078");
  assert.equal(bare?.provider, "nexus");
  assert.equal(bare?.nexusModId, 1078);
  assert.equal(bare?.url, "https://www.nexusmods.com/runescapedragonwilds/mods/1078");

  const prefixed = parseRequirementReference("NX #1128");
  assert.equal(prefixed?.nexusModId, 1128);

  const editUrl = parseRequirementReference(
    "https://www.nexusmods.com/runescapedragonwilds/mods/edit/?id=1078&step=details"
  );
  assert.equal(editUrl?.nexusModId, 1078);
  assert.equal(editUrl?.url, "https://www.nexusmods.com/runescapedragonwilds/mods/1078");

  const manifest = createDefaultSyncManifest({
    id: "NorthrendCottage",
    name: "Northrend Cottage",
  });
  manifest.requires = [
    {
      id: "JonesysBuildingCore",
      name: "Building Kit",
      provider: "nexus",
      nexusModId: 1078,
      isDraft: true,
      url: "https://www.nexusmods.com/runescapedragonwilds/mods/1078",
      minVersion: "0.2.0",
    },
  ];
  const parsed = parseSyncManifestJson(serializeSyncManifestJson(manifest));
  assert.equal(parsed?.requires?.length, 1);
  assert.equal(parsed?.requires?.[0]?.nexusModId, 1078);
  assert.equal(parsed?.requires?.[0]?.isDraft, true);
  assert.equal(parsed?.requires?.[0]?.id, "JonesysBuildingCore");
});
