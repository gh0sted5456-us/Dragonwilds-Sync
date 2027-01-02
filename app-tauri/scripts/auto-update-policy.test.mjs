import assert from "node:assert/strict";
import test from "node:test";
import {
  clearModRestoredArchive,
  getRestoredArchiveInfo,
  isModAutoUpdateEnabled,
  loadAutoUpdatePolicy,
  markModRestoredFromArchive,
  normalizePolicyModKey,
  setArchiveBeforeUpdate,
  setModAutoUpdate,
  setScopeAutoUpdate,
} from "../src/lib/autoUpdatePolicy.ts";
import { buildModSharePayload } from "../src/lib/providerRoute.ts";
import { analyzeAndSortLoadOrder } from "../src/lib/loadOrderSorter.ts";
import {
  formatChannelShortLabel,
  loadUpdateChannelPolicy,
  resolvePreferredChannel,
  setFallbackToOtherStore,
  setLargeModThresholdMb,
  setUpdateChannelMode,
} from "../src/lib/updateChannelPolicy.ts";
import {
  applyBrowserContentFilters,
  countActiveBrowserFilters,
  hideBrowserAuthor,
  loadBrowserFilters,
  resetBrowserFilters,
  setConsolidateByAuthor,
  unhideBrowserAuthor,
  updateBrowserFilter,
} from "../src/lib/browserFilters.ts";
import {
  ENDORSE_REMINDER_DELAY_MS,
  formatModUsageStats,
  hydrateEndorsementMetadata,
  isReadyForEndorsementReminder,
  loadTrackedEndorsements,
  markEndorsementStatus,
  needsMetadataHydration,
  recordActiveModPlaytime,
  snoozeEndorsementReminder,
  syncApiEndorsements,
  trackDownloadedNexusMod,
} from "../src/lib/endorsementTracker.ts";
import { classifyConsoleLine, parseSteamcmdTelemetry } from "../src/lib/steamcmdProgress.ts";
import {
  bbcodeToVisualHtml,
  finalizeVisualHtmlForHtmlMode,
  htmlToBbcode,
} from "../src/lib/modPageTemplates.ts";
import {
  applyCrossStoreLinks,
  parseCurseForgeLinkInput,
  parseGitHubRepoInput,
  parseNexusLinkInput,
  rankCrossStoreCandidates,
  removeCrossStoreLink,
  upsertCrossStoreLink,
} from "../src/lib/crossStoreLinks.ts";
import {
  detectModSupportSignals,
  rememberModSupportSignals,
  resolveModSupportSignals,
} from "../src/lib/modBadges.ts";

function makeMemoryStorage() {
  const map = new Map();
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => {
      map.set(k, String(v));
    },
  };
}

test("scope and per-mod Always Keep Updated policy respects restored archived mods", () => {
  const st = makeMemoryStorage();
  const key = normalizePolicyModKey("F:/Games/Mods/BuildingKit/");

  let policy = loadAutoUpdatePolicy(st);
  assert.equal(Boolean(policy.scopeAutoUpdate.installed), false);
  assert.equal(isModAutoUpdateEnabled(policy, "installed", key), false);

  // Enable scope-wide Always Keep Updated
  policy = setScopeAutoUpdate("installed", true, st);
  assert.equal(policy.scopeAutoUpdate.installed, true);
  assert.equal(isModAutoUpdateEnabled(policy, "installed", key), true);

  // Explicit per-mod opt-out overrides scope toggle
  policy = setModAutoUpdate(key, false, st);
  assert.equal(isModAutoUpdateEnabled(policy, "installed", key), false);

  // Clear explicit opt-out -> falls back to scope toggle (true)
  policy = setModAutoUpdate(key, null, st);
  assert.equal(isModAutoUpdateEnabled(policy, "installed", key), true);

  // Restoring an archived version pauses auto-updates and annotates archived version
  policy = markModRestoredFromArchive(
    key,
    {
      version: "1.2.0",
      archivedAt: "2027-01-01T10:00:00Z",
      restoredAt: "2027-01-01T12:00:00Z",
    },
    st
  );
  assert.equal(isModAutoUpdateEnabled(policy, "installed", key), false);
  assert.equal(getRestoredArchiveInfo(policy, key)?.version, "1.2.0");

  // Updating / clearing restored archive resumes auto-updates
  policy = clearModRestoredArchive(key, st);
  assert.equal(isModAutoUpdateEnabled(policy, "installed", key), true);
  assert.equal(getRestoredArchiveInfo(policy, key), null);

  // Archive-before-update subsetting defaults true and toggles cleanly
  assert.equal(loadAutoUpdatePolicy(st).archiveBeforeUpdate, true);
  policy = setArchiveBeforeUpdate(false, st);
  assert.equal(policy.archiveBeforeUpdate, false);
  policy = setArchiveBeforeUpdate(true, st);
  assert.equal(policy.archiveBeforeUpdate, true);
});

test("buildModSharePayload formats single-store and dual-store clipboard shares cleanly", () => {
  const nexusOnly = buildModSharePayload({
    name: "UE4SS Game Pass",
    nexusModId: 935,
  });
  assert.equal(
    nexusOnly?.text,
    "https://www.nexusmods.com/runescapedragonwilds/mods/935"
  );

  const cfOnly = buildModSharePayload({
    name: "Cool Mod",
    curseforgeUrl: "https://www.curseforge.com/runescape-dragonwilds/mods/cool-mod",
  });
  assert.equal(
    cfOnly?.text,
    "https://www.curseforge.com/runescape-dragonwilds/mods/cool-mod"
  );

  const dual = buildModSharePayload({
    name: "Building Kit",
    nexusModId: 1078,
    curseforgeUrl: "https://www.curseforge.com/runescape-dragonwilds/mods/building-kit",
  });
  assert.equal(
    dual?.text,
    "Building Kit\nNexus Mods: https://www.nexusmods.com/runescapedragonwilds/mods/1078\nCurseForge: https://www.curseforge.com/runescape-dragonwilds/mods/building-kit"
  );
  assert.equal(dual?.label, "Copied Nexus & CurseForge links");
});

test("loadOrderSorter recognizes Nexus #935 and #4 as UE4SS framework dependencies", () => {
  const result = analyzeAndSortLoadOrder(
    [
      {
        id: "mod-a",
        name: "My Script Mod",
        folderName: "MyScriptMod",
        lane: "ue4ss",
        enabled: true,
        movable: true,
        onlineRequires: [
          {
            name: "Game Pass Loader",
            url: "https://www.nexusmods.com/runescapedragonwilds/mods/935",
          },
          {
            name: "Steam Loader",
            url: "https://www.nexusmods.com/runescapedragonwilds/mods/4",
          },
        ],
      },
    ],
    { hasUe4ssFramework: true, hasRuneSchemaFramework: false }
  );

  const info = result.byId.get("mod-a");
  assert.ok(info);
  assert.equal(info.missingCount, 0);
  assert.equal(info.fulfilledCount, 2);
});

test("updateChannelPolicy routes large mods to CurseForge and smaller mods to Nexus, changeable anytime", () => {
  const st = makeMemoryStorage();
  let policy = loadUpdateChannelPolicy(st);
  assert.equal(policy.mode, "auto");
  assert.equal(policy.largeModThresholdMb, 50);

  // Switch to Smart CurseForge-for-large-mods with 50 MB threshold
  policy = setUpdateChannelMode("curseforge_large", st);
  assert.equal(formatChannelShortLabel(policy), "CF ≥50 MB");

  // 180 MB mod -> routed to CurseForge
  const big = resolvePreferredChannel({
    nexusProjectId: 1078,
    curseforgeProjectId: -99201,
    nexusConfigured: true,
    curseforgeConfigured: true,
    estimatedSizeBytes: 180 * 1024 * 1024,
    policy,
  });
  assert.equal(big.provider, "curseforge");
  assert.equal(big.project, -99201);
  assert.match(big.reason, /CurseForge/);

  // 8 MB mod -> stays on Nexus
  const small = resolvePreferredChannel({
    nexusProjectId: 1078,
    curseforgeProjectId: -99201,
    nexusConfigured: true,
    curseforgeConfigured: true,
    estimatedSizeBytes: 8 * 1024 * 1024,
    policy,
  });
  assert.equal(small.provider, "nexus");
  assert.equal(small.project, 1078);

  // Change threshold to 25 MB anytime -> 30 MB mod now routes to CurseForge
  policy = setLargeModThresholdMb(25, st);
  const medium = resolvePreferredChannel({
    nexusProjectId: 1078,
    curseforgeProjectId: -99201,
    nexusConfigured: true,
    curseforgeConfigured: true,
    estimatedSizeBytes: 30 * 1024 * 1024,
    policy,
  });
  assert.equal(medium.provider, "curseforge");

  // Switch to Prefer CurseForge -> even small mods route to CurseForge
  policy = setUpdateChannelMode("curseforge", st);
  const preferCf = resolvePreferredChannel({
    nexusProjectId: 1078,
    curseforgeProjectId: -99201,
    nexusConfigured: true,
    curseforgeConfigured: true,
    estimatedSizeBytes: 2 * 1024 * 1024,
    policy,
  });
  assert.equal(preferCf.provider, "curseforge");

  // Fallback to Nexus if CurseForge key is missing
  const fallback = resolvePreferredChannel({
    nexusProjectId: 1078,
    curseforgeProjectId: -99201,
    nexusConfigured: true,
    curseforgeConfigured: false,
    estimatedSizeBytes: 200 * 1024 * 1024,
    policy: setFallbackToOtherStore(true, st),
  });
  assert.equal(fallback.provider, "nexus");
});

test("Settings Menu fulfills Mod Menu one-way (never reverse) and UE4SS (#935/#4) auto-fulfills", () => {
  // 1. Settings Menu installed -> Mod Menu requirement is FULFILLED!
  const withSm = analyzeAndSortLoadOrder([
    {
      id: "sm",
      name: "RSDW Settings Menu",
      folderName: "SettingsMenu",
      lane: "UE4SS",
      enabled: true,
      movable: true,
      project: 939,
    },
    {
      id: "mm-addon",
      name: "Some ModMenu Addon",
      folderName: "SomeAddon",
      lane: "UE4SS",
      enabled: true,
      movable: true,
      onlineRequires: [
        { name: "Mod Menu", url: "https://www.nexusmods.com/runescapedragonwilds/mods/548" },
        { name: "UE4SS Game Pass", url: "https://www.nexusmods.com/runescapedragonwilds/mods/935" },
      ],
    },
  ]);
  assert.equal(withSm.missingDeps.length, 0);
  assert.equal(withSm.byId.get("mm-addon")?.fulfilledCount, 2);

  // 2. Mod Menu installed (WITHOUT Settings Menu) -> Settings Menu requirement stays MISSING!
  const withMmOnly = analyzeAndSortLoadOrder([
    {
      id: "mm",
      name: "Mod Menu",
      folderName: "ModMenu",
      lane: "UE4SS",
      enabled: true,
      movable: true,
      project: 548,
    },
    {
      id: "sm-addon",
      name: "Prox Chat",
      folderName: "ProxChat",
      lane: "UE4SS",
      enabled: true,
      movable: true,
      onlineRequires: [
        { name: "RSDW Settings Menu", url: "https://www.nexusmods.com/runescapedragonwilds/mods/939" },
      ],
    },
  ]);
  assert.equal(withMmOnly.missingDeps.length, 1);
  assert.equal(withMmOnly.missingDeps[0].modId, "sm-addon");
});

test("browserFilters consolidates alias credits by uploader/memberId/avatar and hides across aliases", () => {
  const st = makeMemoryStorage();
  const sampleMods = [
    // Same uploader using two different display names ("jonesing4space" and "j4s") via memberId/uploaderName/avatar
    { modId: 10, name: "More Skills", author: "jonesing4space", uploaderName: "jonesing4space", uploaderMemberId: 777, authorUrl: "https://www.nexusmods.com/users/777", uploaderAvatar: "https://avatars.nexusmods.com/777/100", updatedAt: new Date().toISOString() },
    { modId: 11, name: "Holster Weapons", author: "j4s", uploaderName: "jonesing4space", uploaderMemberId: 777, authorUrl: "https://www.nexusmods.com/users/777", uploaderAvatar: "https://avatars.nexusmods.com/777/100", updatedAt: new Date().toISOString() },
    // Same uploader crediting collaborator ("xxiLLWiLLxx and Claude AI" + "xxiLLWiLLxx")
    { modId: 20, name: "Aurelian Tides", author: "xxiLLWiLLxx and Claude AI", uploaderName: "xxiLLWiLLxx", uploaderMemberId: 888, authorUrl: "https://www.nexusmods.com/users/888", uploaderAvatar: "https://avatars.nexusmods.com/888/100", updatedAt: new Date().toISOString() },
    { modId: 21, name: "Aurelian Expansion", author: "xxiLLWiLLxx", uploaderName: "xxiLLWiLLxx", uploaderMemberId: 888, authorUrl: "https://www.nexusmods.com/users/888", uploaderAvatar: "https://avatars.nexusmods.com/888/100", updatedAt: new Date().toISOString() },
    // Single standalone author
    { modId: 30, name: "Standalone Mod", author: "Bob", uploaderName: "Bob", uploaderMemberId: 999, authorUrl: "https://www.nexusmods.com/users/999", uploaderAvatar: null },
    // Hidden uploader whose mod is credited under an alias ("SpamAlias")
    { modId: 40, name: "Spam Mod", author: "SpamAlias", uploaderName: "Spammer", uploaderMemberId: 555, authorUrl: "https://www.nexusmods.com/users/555" },
  ];

  hideBrowserAuthor("Spammer", st);
  setConsolidateByAuthor(true, st);
  const filters = loadBrowserFilters(st);
  const { entries, hiddenCount } = applyBrowserContentFilters(sampleMods, filters);

  assert.equal(hiddenCount, 1);
  assert.equal(entries.length, 3);

  assert.equal(entries[0].kind, "author_bundle");
  if (entries[0].kind === "author_bundle") {
    assert.equal(entries[0].author, "jonesing4space");
    assert.deepEqual(entries[0].aliases, ["j4s"]);
    assert.equal(entries[0].mods.length, 2);
  }

  assert.equal(entries[1].kind, "author_bundle");
  if (entries[1].kind === "author_bundle") {
    assert.equal(entries[1].author, "xxiLLWiLLxx");
    assert.deepEqual(entries[1].aliases, ["xxiLLWiLLxx and Claude AI"]);
    assert.equal(entries[1].mods.length, 2);
  }

  assert.equal(entries[2].kind, "mod");

  unhideBrowserAuthor("Spammer", st);
  assert.equal(loadBrowserFilters(st).hiddenAuthors.length, 0);
});

test("endorsementTracker enforces 15-min window, Remind Later snooze, API sync & playtime tracking", () => {
  const st = makeMemoryStorage();
  const t0 = 1_800_000_000_000;

  const entry = trackDownloadedNexusMod(
    {
      nexusModId: 1078,
      modName: "Building Kit",
      author: "Jonesing4Space",
      downloadedAt: t0,
    },
    st
  );
  assert.ok(entry);
  // Before 15 min -> NOT ready
  assert.equal(isReadyForEndorsementReminder(entry, t0 + 10 * 60 * 1000), false);
  // After 15 min -> READY
  assert.equal(isReadyForEndorsementReminder(entry, t0 + ENDORSE_REMINDER_DELAY_MS), true);

  // Remind me later snoozes reminder
  const afterSnooze = snoozeEndorsementReminder(1078, 4 * 60 * 60 * 1000, t0 + ENDORSE_REMINDER_DELAY_MS, st);
  assert.equal(isReadyForEndorsementReminder(afterSnooze[1078], t0 + 2 * 60 * 60 * 1000), false);
  assert.equal(isReadyForEndorsementReminder(afterSnooze[1078], t0 + 5 * 60 * 60 * 1000), true);

  // Playtime & days active story
  const withTime = recordActiveModPlaytime([1078], 5400, st); // 1.5 hrs
  const stats = formatModUsageStats(withTime[1078], t0 + 3 * 24 * 60 * 60 * 1000);
  assert.equal(stats.hoursLabel, "1.5 hrs");
  assert.equal(stats.daysActive, 3);
  assert.match(stats.story, /1\.5 hrs/);
  assert.match(stats.story, /3 days/);

  // API sync marks mod as endorsed
  syncApiEndorsements([{ modId: 1078, status: "Endorsed", timestamp: Math.floor(t0 / 1000) }], st);
  assert.equal(loadTrackedEndorsements(st)[1078].status, "endorsed");
  assert.equal(loadTrackedEndorsements(st)[1078].endorsedSource, "api");

  // Non-API manual confirm / skip
  trackDownloadedNexusMod({ nexusModId: 999, modName: "Manual Mod", downloadedAt: t0 }, st);
  markEndorsementStatus(999, "endorsed", "manual", st);
  assert.equal(loadTrackedEndorsements(st)[999].endorsedSource, "manual");

  // Author's own mods are automatically exempt from endorsement reminders (by ownedModId, username, or alias)
  const ownById = trackDownloadedNexusMod(
    { nexusModId: 939, modName: "RSDW Settings Menu", author: "Some Display Name", downloadedAt: t0 },
    st
  );
  const ownByAlias = trackDownloadedNexusMod(
    { nexusModId: 1095, modName: "Holster Weapons", author: "J4S", downloadedAt: t0 },
    st
  );
  const authorIdentity = {
    verified: true,
    username: "Jonesing4Space",
    ownedModIds: [939],
    authorAliases: ["J4S"],
  };
  assert.equal(isReadyForEndorsementReminder(ownById, t0 + ENDORSE_REMINDER_DELAY_MS, authorIdentity), false);
  assert.equal(isReadyForEndorsementReminder(ownByAlias, t0 + ENDORSE_REMINDER_DELAY_MS, authorIdentity), false);

  // Placeholder "Nexus #1101" gets hydrated cleanly with real mod title, author & thumbnail icon
  const placeholder = trackDownloadedNexusMod(
    { nexusModId: 1101, modName: "Nexus #1101", downloadedAt: t0 },
    st
  );
  assert.equal(needsMetadataHydration(placeholder), true);
  hydrateEndorsementMetadata(
    1101,
    {
      modName: "Aurelian Tides - Water Overhaul",
      author: "xxiLLWiLLxx",
      pictureUrl: "https://staticdelivery.nexusmods.com/mods/7680/images/1101/thumb.jpg",
    },
    st
  );
  const hydrated = loadTrackedEndorsements(st)[1101];
  assert.equal(hydrated.modName, "Aurelian Tides - Water Overhaul");
  assert.equal(hydrated.author, "xxiLLWiLLxx");
  assert.match(hydrated.pictureUrl || "", /thumb\.jpg/);
  assert.equal(needsMetadataHydration(hydrated), false);
  // Subsequent placeholder seed must NOT clobber real hydrated title
  trackDownloadedNexusMod({ nexusModId: 1101, modName: "Nexus #1101", downloadedAt: t0 }, st);
  assert.equal(loadTrackedEndorsements(st)[1101].modName, "Aurelian Tides - Water Overhaul");
});

test("steamcmdProgress derives 5-step phase, byte totals, percent, and console line tones", () => {
  const sample = [
    "[Sync] Step 1/5: Using installed SteamCMD at C:\\steamcmd\\steamcmd.exe",
    "[Sync] Step 2/5: Connecting anonymously to Steam servers (no Steam account required)…",
    "Update state (0x61) downloading, progress: 50.00 (1073741824 / 2147483648)",
    "[Sync] Step 3/5: Downloading RuneScape: Dragonwilds Dedicated Server (AppID 4019830) — 50.0% (1.00 GB / 2.00 GB)",
  ];
  const tel = parseSteamcmdTelemetry(sample);
  assert.equal(tel.step, 3);
  assert.equal(tel.percent, 50);
  assert.equal(tel.bytesLabel, "1.00 GB / 2.00 GB");
  assert.equal(tel.hasError, false);
  assert.equal(classifyConsoleLine(sample[0]), "sync");
  assert.equal(classifyConsoleLine("Error! App '4019830' state is 0x202"), "error");
  assert.equal(classifyConsoleLine("Success! App '4019830' fully installed."), "success");
});

test("Visual Editor renders YouTube videos as selectable cards and round-trips centered BBCode & CF HTML", () => {
  const srcBbcode = "[center][youtube]BlCyhYirEKU[/youtube][/center]";
  const visualHtml = bbcodeToVisualHtml(srcBbcode);
  assert.match(visualHtml, /data-sync-media="youtube"/);
  assert.match(visualHtml, /data-youtube-id="BlCyhYirEKU"/);
  assert.match(visualHtml, /i\.ytimg\.com\/vi\/BlCyhYirEKU\/hqdefault\.jpg/);

  // Round-trip back to Nexus BBCode keeps [center][youtube]...[/youtube][/center]
  const backBbcode = htmlToBbcode(visualHtml);
  assert.equal(backBbcode, "[center][youtube]BlCyhYirEKU[/youtube][/center]");

  // Finalize for CurseForge HTML replaces internal card with clean clickable thumbnail
  const cfHtml = finalizeVisualHtmlForHtmlMode(visualHtml);
  assert.match(cfHtml, /youtube\.com\/watch\?v=BlCyhYirEKU/);
  assert.ok(!cfHtml.includes("data-sync-media"));
});

test("crossStoreLinks manually links & merges mismatched Nexus/CurseForge/GitHub feed cards like Dragon Mounts", () => {
  const st = makeMemoryStorage();
  const nexusCard = {
    modId: 612,
    name: "Dragon Mounts",
    summary: "Ride dragons in Ashenfall",
    author: "DragonTamer",
    authorUrl: "https://www.nexusmods.com/users/101",
    uploaderAvatar: null,
    version: "1.2",
    endorsements: 40,
    downloads: 500,
    pictureUrl: "https://img/nx-dragon.jpg",
    category: "Gameplay",
    tags: [],
    requirements: [],
    createdAt: "2026-12-01T00:00:00Z",
    updatedAt: "2027-01-01T00:00:00Z",
    pageUrl: "https://www.nexusmods.com/runescapedragonwilds/mods/612",
    sources: ["nexus"],
    curseforgeModId: null,
    curseforgeUrl: null,
    curseforgeDownloads: null,
    curseforgeUpdatedAt: null,
    curseforgeSummary: null,
  };
  const cfCard = {
    ...nexusCard,
    modId: -987654,
    name: "Dragon Mounts - Flyable Dragons",
    author: "TamerOfDragons",
    downloads: 850,
    pageUrl: "https://www.curseforge.com/runescape-dragonwilds/mods/dragon-mounts",
    sources: ["curseforge"],
    curseforgeModId: 987654,
    curseforgeUrl: "https://www.curseforge.com/runescape-dragonwilds/mods/dragon-mounts",
  };

  // Candidate suggestion ranks the CF Dragon Mounts card at the top
  const cands = rankCrossStoreCandidates(nexusCard, [nexusCard, cfCard]);
  assert.equal(cands[0].modId, -987654);

  // URL parsers handle Nexus, CurseForge, and GitHub inputs cleanly
  assert.equal(parseNexusLinkInput("https://www.nexusmods.com/runescapedragonwilds/mods/612").modId, 612);
  assert.equal(parseCurseForgeLinkInput("https://www.curseforge.com/runescape-dragonwilds/mods/dragon-mounts").url, "https://www.curseforge.com/runescape-dragonwilds/mods/dragon-mounts");
  assert.equal(parseGitHubRepoInput("https://github.com/dragontamer/dragon-mounts"), "dragontamer/dragon-mounts");

  // Automatic similar-name linking merges "Dragon Mounts" <-> "Dragon Mounts - Flyable Dragons" even with no manual links!
  const autoMerged = applyCrossStoreLinks([nexusCard, cfCard], []);
  assert.equal(autoMerged.length, 1);
  assert.equal(autoMerged[0].modId, 612);
  assert.equal(autoMerged[0].curseforgeModId, 987654);

  // Distinct sibling mods sharing a series prefix NEVER falsely auto-merge!
  const roofsCard = { ...nexusCard, modId: 1101, name: "Stained Glass | Roofs", author: "jonesing4space" };
  const doorsCard = { ...cfCard, modId: -77100, curseforgeModId: 77100, name: "Stained Glass | Doors", author: "jonesing4space" };
  assert.equal(applyCrossStoreLinks([roofsCard, doorsCard], []).length, 2);

  // Manual link works even when store names are completely different, and unlinking separates them again!
  const renamedCf = {
    ...cfCard,
    modId: -555111,
    curseforgeModId: 555111,
    name: "Wyvern Rider Overhaul",
    author: "OtherHandle",
    curseforgeUrl: "https://www.curseforge.com/runescape-dragonwilds/mods/wyvern-rider",
    pageUrl: "https://www.curseforge.com/runescape-dragonwilds/mods/wyvern-rider",
  };
  assert.equal(applyCrossStoreLinks([nexusCard, renamedCf], []).length, 2);

  const links = upsertCrossStoreLink(
    {
      label: "Dragon Mounts",
      nexusModId: 612,
      curseforgeModId: 555111,
      curseforgeUrl: renamedCf.curseforgeUrl,
      githubRepo: "dragontamer/dragon-mounts",
    },
    st
  );
  const mergedFeed = applyCrossStoreLinks([nexusCard, renamedCf], links);
  assert.equal(mergedFeed.length, 1);
  assert.equal(mergedFeed[0].modId, 612);
  assert.equal(mergedFeed[0].curseforgeModId, 555111);
  assert.equal(mergedFeed[0].githubRepo, "dragontamer/dragon-mounts");
  assert.ok(mergedFeed[0].sources.includes("nexus"));
  assert.ok(mergedFeed[0].sources.includes("curseforge"));
  assert.ok(mergedFeed[0].sources.includes("github"));

  // Unlinking restores both separate cards
  const afterRemove = removeCrossStoreLink(links[0].id, st);
  assert.equal(applyCrossStoreLinks([nexusCard, renamedCf], afterRemove).length, 2);
});

test("modBadges detects Dragonwilds: Sync, RSDW Modding Community, and Ko-fi/Patreon links + parameter filters", () => {
  const st = makeMemoryStorage();
  const sig = detectModSupportSignals([
    "Works seamlessly with Dragonwilds: Sync! Built with the RSDW Modding Community. Buy me a coffee at [url=https://ko-fi.com/modcreator]Ko-fi[/url] or https://www.patreon.com/modcreator.",
  ]);
  assert.equal(sig.syncCompatible, true);
  assert.equal(sig.moddingCommunity, true);
  assert.equal(sig.hasDonationMention, true);
  assert.equal(sig.donationLinks.length, 2);
  assert.equal(sig.donationLinks[0].provider, "kofi");
  assert.equal(sig.donationLinks[0].url, "https://ko-fi.com/modcreator");
  assert.equal(sig.donationLinks[1].provider, "patreon");
  assert.equal(sig.donationLinks[1].url, "https://www.patreon.com/modcreator");

  // Caching from full description makes short feed cards inherit direct donation links too
  rememberModSupportSignals(505, sig, st);
  const resolved = resolveModSupportSignals(
    { modId: 505, summary: "Short summary without links", curseforgeSummary: null },
    null,
    st
  );
  assert.equal(resolved.syncCompatible, true);
  assert.equal(resolved.moddingCommunity, true);
  assert.equal(resolved.donationLinks.length, 2);

  // Rich parameter filters: donations, Sync, RSDW Modding Community, RuneSchema, UE4SS, Standalone
  const feed = [
    {
      modId: 1,
      name: "Mod One",
      summary: "Dragonwilds: Sync supported. Join the RSDW Modding Community! https://ko-fi.com/one",
      author: "Alice",
      authorUrl: "",
      uploaderAvatar: null,
      requirements: [{ modId: 226, name: "RuneSchema" }, { modId: 935, name: "UE4SS" }],
      tags: [],
      sources: ["nexus", "curseforge"],
      updatedAt: new Date().toISOString(),
    },
    {
      modId: 2,
      name: "Simple Pak Texture",
      summary: "Pure texture replacer",
      author: "Bob",
      authorUrl: "",
      uploaderAvatar: null,
      requirements: [],
      tags: [],
      sources: ["nexus"],
      updatedAt: "2026-01-01T00:00:00Z",
    },
  ];

  const f1 = updateBrowserFilter(
    { onlyWithDonations: true, onlySyncMentioned: true, onlyModdingCommunity: true, requiresRuneschema: true, requiresUe4ss: true },
    st
  );
  assert.equal(countActiveBrowserFilters(f1), 5);
  const r1 = applyBrowserContentFilters(feed, f1);
  assert.equal(r1.entries.length, 1);
  assert.equal(r1.filteredOutCount, 1);

  const f2 = updateBrowserFilter({ onlyStandalone: true, onlyWithDonations: false, onlySyncMentioned: false, onlyModdingCommunity: false }, st);
  assert.equal(f2.requiresRuneschema, false); // mutually exclusive with standalone
  const r2 = applyBrowserContentFilters(feed, f2);
  assert.equal(r2.entries.length, 1);
  assert.equal(r2.entries[0].kind === "mod" && r2.entries[0].mod.modId, 2);

  const fReset = resetBrowserFilters(st);
  assert.equal(countActiveBrowserFilters(fReset), 0);
});
