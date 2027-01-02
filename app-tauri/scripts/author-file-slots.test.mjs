import test from "node:test";
import assert from "node:assert/strict";
import {
  buildConsolidatedChangelog,
  clearStagedUploadDraft,
  formatDualTimestamp,
  formatServerVsLocalClock,
  formatSlotOptionLabel,
  getEffectiveSlotStatus,
  getStagedUploadDraftSummary,
  LARGE_UPLOAD_THRESHOLD_BYTES,
  matchArchiveToActiveSlot,
  partitionNexusSlots,
  planQueueChangelogDispatch,
  readStagedUploadDraft,
  runSmartConcurrentQueue,
  shouldUseAtomicStagePublish,
  writeStagedUploadDraft,
} from "../src/lib/authorFileSlots.ts";
import {
  buildSeriesChangelogForMod,
  createAuthorCollection,
  createAuthorCollectionFromSeries,
  deleteAuthorCollection,
  loadAuthorCollections,
  matchArchiveToSeriesMod,
  updateAuthorCollection,
} from "../src/lib/authorSeries.ts";

function makeMemoryStorage() {
  const map = new Map();
  return {
    getItem(k) {
      return map.has(k) ? map.get(k) : null;
    },
    setItem(k, v) {
      map.set(k, String(v));
    },
    removeItem(k) {
      map.delete(k);
    },
  };
}

test("discriminates active, old, archived, and removed Nexus slots accurately", () => {
  const slots = [
    {
      id: "s-main",
      name: "RuneSchema",
      isActive: true,
      versionsCount: 6,
      archivedCount: 5,
      removedCount: 0,
      slotStatus: "active",
      category: "main",
      latestVersion: "1.0.7.2",
    },
    {
      id: "s-core-active",
      name: "RuneSchema Core",
      isActive: true,
      versionsCount: 4,
      archivedCount: 3,
      removedCount: 0,
      slotStatus: "active",
      category: "optional",
      latestVersion: "1.0.7.2",
    },
    {
      id: "s-core-old",
      name: "RuneSchema Core 1.0.7",
      isActive: false,
      versionsCount: 1,
      archivedCount: 0,
      removedCount: 0,
      slotStatus: "old",
      category: "old",
      latestVersion: "1.0.7",
    },
    {
      id: "s-archived-inferred",
      name: "RuneSchema 1.0.4",
      isActive: true,
      versionsCount: 2,
      archivedCount: 2,
      removedCount: 0,
    },
    {
      id: "s-removed-inferred",
      name: "Bad Build",
      isActive: false,
      versionsCount: 1,
      archivedCount: 0,
      removedCount: 1,
    },
  ];

  assert.equal(getEffectiveSlotStatus(slots[3]), "archived");
  assert.equal(getEffectiveSlotStatus(slots[4]), "removed");

  const part = partitionNexusSlots(slots);
  assert.equal(part.active.length, 2);
  assert.equal(part.old.length, 1);
  assert.equal(part.archived.length, 1);
  assert.equal(part.removed.length, 1);
  assert.equal(part.inactive.length, 3);

  assert.equal(
    formatSlotOptionLabel(slots[0]),
    "RuneSchema [Main · v1.0.7.2]"
  );
  assert.equal(
    formatSlotOptionLabel(slots[2]),
    "[OLD] RuneSchema Core 1.0.7 · v1.0.7"
  );
});

test("auto-matching strictly ignores old/archived slots and inherits real category", () => {
  const slots = [
    {
      id: "s-old-core",
      name: "RuneSchema Core 1.0.7",
      isActive: false,
      versionsCount: 1,
      archivedCount: 1,
      removedCount: 0,
      slotStatus: "archived",
      category: "archived",
    },
    {
      id: "s-active-core",
      name: "RuneSchema Core",
      isActive: true,
      versionsCount: 3,
      archivedCount: 2,
      removedCount: 0,
      slotStatus: "active",
      category: "optional",
    },
    {
      id: "s-active-main",
      name: "RuneSchema",
      isActive: true,
      versionsCount: 5,
      archivedCount: 4,
      removedCount: 0,
      slotStatus: "active",
      category: "main",
    },
  ];

  const m1 = matchArchiveToActiveSlot("RuneSchema Core Vortex", slots);
  assert.equal(m1.slot?.id, "s-active-core");
  assert.equal(m1.category, "optional");

  const m2 = matchArchiveToActiveSlot("RuneSchema Vortex", slots);
  assert.equal(m2.slot?.id, "s-active-main");
  assert.equal(m2.category, "main");

  // Previous archive filename lineage (`latestFileName`) accurately identifies active override slot & isPrimary
  const lineageSlots = [
    {
      id: "s-main-primary",
      name: "Core Framework",
      isActive: true,
      versionsCount: 5,
      archivedCount: 4,
      removedCount: 0,
      slotStatus: "active",
      category: "main",
      isPrimary: true,
      latestFileName: "RuneSchema-1.0.7.2-Vortex.zip",
    },
    {
      id: "s-core-secondary",
      name: "Secondary Package",
      isActive: true,
      versionsCount: 3,
      archivedCount: 2,
      removedCount: 0,
      slotStatus: "active",
      category: "main",
      isPrimary: false,
      latestFileName: "RuneSchema-Core-1.0.7.2-Vortex.zip",
    },
  ];
  const mLineagePrimary = matchArchiveToActiveSlot(
    "RuneSchema",
    lineageSlots,
    undefined,
    "RuneSchema-1.0.7.3-Vortex.zip"
  );
  assert.equal(mLineagePrimary.slot?.id, "s-main-primary");
  assert.equal(mLineagePrimary.isPrimary, true);

  const mLineageSecondary = matchArchiveToActiveSlot(
    "RuneSchema Core",
    lineageSlots,
    undefined,
    "RuneSchema-Core-1.0.7.3-Vortex.zip"
  );
  assert.equal(mLineageSecondary.slot?.id, "s-core-secondary");
  assert.equal(mLineageSecondary.isPrimary, false);

  // Archived-only slot must never be auto-matched
  const archivedOnly = [slots[0]];
  const m3 = matchArchiveToActiveSlot("RuneSchema Core", archivedOnly);
  assert.equal(m3.slot, null);
});

test("consolidates general and per-file changelogs into one deduplicated Nexus v3 changelog per version", () => {
  const items = [
    {
      id: "f1",
      displayName: "JBM Core",
      archivePath: "JBM-Core-v263.zip",
      version: "2.0.1",
      customChangelog: "- Fixed torso triangles\n- Optimized texture packing",
      toNexus: true,
      toCurseForge: true,
    },
    {
      id: "f2",
      displayName: "JBM Armour (REQ)",
      archivePath: "JBM-Armour-v263.zip",
      version: "2.0.1",
      customChangelog: "- Fixed glass specular on 3 armors",
      toNexus: true,
      toCurseForge: true,
    },
    {
      id: "f3",
      displayName: "JBM Hair (REQ)",
      archivePath: "JBM-Hair-v263.zip",
      version: "2.0.1",
      customChangelog: "",
      toNexus: true,
      toCurseForge: true,
    },
  ];

  const consolidated = buildConsolidatedChangelog(
    items,
    "- Added Unreal FSkipServer tags",
    true
  );
  assert.equal(consolidated.generalLineCount, 1);
  assert.equal(consolidated.fileSectionCount, 2);
  assert.equal(consolidated.fileLineCount, 3);
  assert.equal(
    consolidated.text,
    [
      "- Added Unreal FSkipServer tags",
      "- [JBM Core] Fixed torso triangles",
      "- [JBM Core] Optimized texture packing",
      "- [JBM Armour (REQ)] Fixed glass specular on 3 armors",
    ].join("\n")
  );

  const plan = planQueueChangelogDispatch(
    items,
    "- Added Unreal FSkipServer tags",
    "2.0.1",
    true,
    true
  );

  // First Nexus upload for v2.0.1 posts the FULL consolidated changelog ONCE; subsequent files skip duplicate Nexus posts
  assert.equal(plan.get("f1")?.nexusChangelog, consolidated.text);
  assert.equal(plan.get("f2")?.nexusChangelog, null);
  assert.equal(plan.get("f3")?.nexusChangelog, null);

  // CurseForge files with individual notes get general + their own notes; files without individual notes get full consolidated changelog
  assert.equal(
    plan.get("f1")?.curseforgeChangelog,
    "- Added Unreal FSkipServer tags\n- Fixed torso triangles\n- Optimized texture packing"
  );
  assert.equal(
    plan.get("f2")?.curseforgeChangelog,
    "- Added Unreal FSkipServer tags\n- Fixed glass specular on 3 armors"
  );
  assert.equal(plan.get("f3")?.curseforgeChangelog, consolidated.text);
});

test("persists and restores staged upload drafts safely across sessions", () => {
  const store = makeMemoryStorage();
  const saved = writeStagedUploadDraft(
    "nexus:570",
    {
      savedAt: 1700000000000,
      fileQueue: [
        {
          id: "q1",
          archivePath: "C:\\Builds\\RuneSchema-1.0.7.3-Vortex.zip",
          displayName: "RuneSchema",
          version: "1.0.7.3",
          nexusSlotId: "s-main",
          nexusCategory: "main",
          fileDescription: "Main package",
          toNexus: true,
          toCurseForge: false,
          cfReleaseType: "release",
          status: "uploading", // interrupted mid-upload
          message: "Uploading…",
        },
      ],
      changelog: "- Fixed slot loader",
      changelogVersion: "1.0.7.3",
      postChangelogToNexus: true,
      archivePath: "",
      displayName: "RuneSchema",
      version: "1.0.7.3",
      pubNexusSlotId: "s-main",
      pubNexusCategory: "main",
      pubNexusFileDesc: "",
      pubNexusArchivePrev: true,
      pubNexusUpdateVer: true,
      pubNexusPrimaryMm: true,
      pubNexusAllowMm: true,
      pubNexusReqPopup: false,
      cfReleaseType: "release",
      cfChangelogType: "markdown",
      cfManualHold: false,
      ghTag: "v1.0.7.3",
      ghReleaseTitle: "",
      ghDraft: false,
      ghPrerelease: false,
      ghUploadSha: true,
    },
    store
  );
  assert.equal(saved, true);

  const restored = readStagedUploadDraft("nexus:570", store);
  assert.ok(restored);
  assert.equal(restored.fileQueue.length, 1);
  // Interrupted "uploading" status resets cleanly to "queued"
  assert.equal(restored.fileQueue[0].status, "queued");
  assert.equal(restored.atomicStagePublish, true);
  assert.equal(restored.changelog, "- Fixed slot loader");

  const summary = getStagedUploadDraftSummary("nexus:570", store);
  assert.equal(summary?.queuedCount, 1);
  assert.equal(summary?.hasChangelog, true);

  clearStagedUploadDraft("nexus:570", store);
  assert.equal(readStagedUploadDraft("nexus:570", store), null);
});

test("atomic staged publishing activates for 2+ Nexus files and preserves stagedUploadId across sessions", () => {
  assert.equal(
    shouldUseAtomicStagePublish(
      [
        { toNexus: true, status: "queued" },
        { toNexus: true, status: "queued" },
      ],
      true
    ),
    true
  );
  // Single Nexus file does not need a separate staging phase
  assert.equal(
    shouldUseAtomicStagePublish([{ toNexus: true, status: "queued" }], true),
    false
  );
  // Respects user toggle when disabled
  assert.equal(
    shouldUseAtomicStagePublish(
      [
        { toNexus: true, status: "queued" },
        { toNexus: true, status: "queued" },
      ],
      false
    ),
    false
  );

  const mem = new Map();
  const fakeStorage = {
    getItem: (k) => (mem.has(k) ? mem.get(k) : null),
    setItem: (k, v) => {
      mem.set(k, String(v));
    },
    removeItem: (k) => {
      mem.delete(k);
    },
  };
  writeStagedUploadDraft(
    "nexus:mod-993",
    {
      savedAt: 1735600000000,
      fileQueue: [
        {
          id: "q1",
          archivePath: "C:/mods/JBM-Core.zip",
          displayName: "JBM Core",
          version: "2.0.1",
          nexusSlotId: "slot-1",
          nexusCategory: "main",
          fileDescription: "",
          toNexus: true,
          toCurseForge: false,
          cfReleaseType: "release",
          status: "staged",
          stagedUploadId: "up-uuid-1",
        },
        {
          id: "q2",
          archivePath: "C:/mods/JBM-Armour.zip",
          displayName: "JBM Armour",
          version: "2.0.1",
          nexusSlotId: "slot-2",
          nexusCategory: "optional",
          fileDescription: "",
          toNexus: true,
          toCurseForge: false,
          cfReleaseType: "release",
          status: "staging",
          stagedUploadId: null,
        },
      ],
      changelog: "- Test",
      changelogVersion: "2.0.1",
      postChangelogToNexus: true,
      atomicStagePublish: true,
      archivePath: "",
      displayName: "JBM",
      version: "2.0.1",
      pubNexusSlotId: "",
      pubNexusCategory: "main",
      pubNexusFileDesc: "",
      pubNexusArchivePrev: true,
      pubNexusUpdateVer: true,
      pubNexusPrimaryMm: true,
      pubNexusAllowMm: true,
      pubNexusReqPopup: false,
      cfReleaseType: "release",
      cfChangelogType: "markdown",
      cfManualHold: false,
      ghTag: "v2.0.1",
      ghReleaseTitle: "",
      ghDraft: false,
      ghPrerelease: false,
      ghUploadSha: true,
    },
    fakeStorage
  );
  const restored = readStagedUploadDraft("nexus:mod-993", fakeStorage);
  assert.ok(restored);
  assert.equal(restored.fileQueue[0].status, "staged");
  assert.equal(restored.fileQueue[0].stagedUploadId, "up-uuid-1");
  // Interrupted mid-staging item resets cleanly to queued
  assert.equal(restored.fileQueue[1].status, "queued");
  assert.equal(restored.fileQueue[1].stagedUploadId, null);
});

test("formats Nexus/CurseForge UTC server clock vs local clock and dual timestamps", () => {
  const sample = new Date("2026-12-31T02:36:00Z");
  const clock = formatServerVsLocalClock(sample);
  assert.equal(clock.utcTime, "02:36 UTC");
  assert.equal(clock.utcDate, "Dec 31");
  assert.ok(clock.offsetLabel.startsWith("UTC"));
  assert.ok(clock.localTime.length > 0);

  const dual = formatDualTimestamp("2026-12-31T02:36:00Z");
  assert.ok(dual);
  assert.ok(dual.utc.includes("Dec 31"));
  assert.ok(dual.utc.endsWith("UTC"));
  assert.equal(formatDualTimestamp("not-a-date"), null);
});

test("smart parallel upload scheduler runs small files concurrently alongside a large file while capping large files at 1", async () => {
  const items = [
    { id: "big-1", size: 200 * 1024 * 1024, delayMs: 45 },
    { id: "big-2", size: 150 * 1024 * 1024, delayMs: 30 },
    { id: "small-1", size: 5 * 1024 * 1024, delayMs: 12 },
    { id: "small-2", size: 8 * 1024 * 1024, delayMs: 12 },
    { id: "small-3", size: 3 * 1024 * 1024, delayMs: 12 },
  ];

  let activeTotal = 0;
  let activeLarge = 0;
  let peakTotal = 0;
  let peakLarge = 0;
  let smallRanDuringLarge = false;
  const finished = [];

  await runSmartConcurrentQueue({
    items,
    getSizeBytes: (x) => x.size,
    maxConcurrent: 3,
    maxLargeConcurrent: 1,
    largeThresholdBytes: LARGE_UPLOAD_THRESHOLD_BYTES,
    worker: async (item) => {
      const isLarge = item.size >= LARGE_UPLOAD_THRESHOLD_BYTES;
      activeTotal += 1;
      if (isLarge) activeLarge += 1;
      if (!isLarge && activeLarge > 0) smallRanDuringLarge = true;
      peakTotal = Math.max(peakTotal, activeTotal);
      peakLarge = Math.max(peakLarge, activeLarge);
      await new Promise((r) => setTimeout(r, item.delayMs));
      finished.push(item.id);
      activeTotal -= 1;
      if (isLarge) activeLarge -= 1;
    },
  });

  assert.equal(finished.length, 5);
  assert.ok(peakTotal >= 2 && peakTotal <= 3);
  assert.equal(peakLarge, 1);
  assert.equal(smallRanDuringLarge, true);

  // Also verify file size appears in slot dropdown labels & series archive auto-matching
  const label = formatSlotOptionLabel({
    id: "s1",
    name: "Stained Glass (Windows)",
    isActive: true,
    versionsCount: 2,
    archivedCount: 1,
    removedCount: 0,
    slotStatus: "active",
    category: "main",
    isPrimary: true,
    latestVersion: "1.1",
    sizeBytes: 14 * 1024 * 1024,
  });
  assert.ok(label.includes("14.0 MB"));

  const matched = matchArchiveToSeriesMod("CharacterEditor_v1.4.zip", [
    { key: "nx:966", name: "Character Editor - Settings Menu" },
    { key: "nx:1071", name: "Honest Playthrough - Settings Menu" },
  ]);
  assert.equal(matched?.key, "nx:966");
});

test("builds individual and merged series changelogs cleanly", () => {
  const targetMods = [
    { key: "nx:939", name: "RSDW Settings Menu" },
    { key: "nx:966", name: "Character Editor" },
  ];
  const perModNotes = {
    "nx:939": "- Added hotkey rebinding",
    "nx:966": "- Fixed hair slider reset\n- Improved lighting preview",
  };

  const indivCore = buildSeriesChangelogForMod({
    mode: "individual",
    sharedNotes: "- Updated for Dragonwilds 1.0.4",
    perModNotes,
    modKey: "nx:939",
    targetMods,
  });
  assert.equal(
    indivCore,
    "- Updated for Dragonwilds 1.0.4\n- Added hotkey rebinding"
  );

  const mergedAll = buildSeriesChangelogForMod({
    mode: "merged",
    sharedNotes: "- Updated for Dragonwilds 1.0.4",
    perModNotes,
    modKey: "nx:939",
    targetMods,
  });
  assert.equal(
    mergedAll,
    [
      "- Updated for Dragonwilds 1.0.4",
      "- [RSDW Settings Menu] Added hotkey rebinding",
      "- [Character Editor] Fixed hair slider reset",
      "- [Character Editor] Improved lighting preview",
    ].join("\n")
  );
});

test("creates, converts from series, updates, and deletes AuthorCollections cleanly", () => {
  const store = makeMemoryStorage();
  const c1 = createAuthorCollection("Essential Overhaul", ["nx:570", "nx:939"], store);
  assert.equal(c1.name, "Essential Overhaul");
  assert.equal(c1.mods.length, 2);

  const fromSeries = createAuthorCollectionFromSeries(
    {
      id: "series-sm",
      name: "Settings Menu",
      modKeys: ["nx:939", "nx:966"],
      iconUrl: "https://example.com/sm.png",
      createdAt: 1,
      updatedAt: 1,
    },
    store
  );
  assert.equal(fromSeries.sourceSeriesId, "series-sm");
  assert.equal(fromSeries.iconUrl, "https://example.com/sm.png");
  assert.equal(fromSeries.mods.length, 2);

  updateAuthorCollection(
    fromSeries.id,
    {
      nexusCollectionId: "ab12cd",
      summary: "All Settings Menu modules",
    },
    store
  );
  const loaded = loadAuthorCollections(store);
  assert.equal(loaded.length, 2);
  assert.equal(loaded.find((c) => c.id === fromSeries.id)?.nexusCollectionId, "ab12cd");

  deleteAuthorCollection(c1.id, store);
  assert.equal(loadAuthorCollections(store).length, 1);
});

