import test from "node:test";
import assert from "node:assert/strict";
import {
  buildQueueItemFilePageUrl,
  classifyQueueAutoInstall,
  clearCompletedQueueItems,
  enqueueModCard,
  enqueueSpecificFiles,
  isCardQueued,
  isPremiumRequiredError,
  loadDownloadQueue,
  resetRetryableQueueItems,
  toggleModCardInQueue,
  updateQueueItem,
} from "../src/lib/downloadQueue.ts";

function makeStore() {
  const map = new Map();
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
  };
}

const sampleCard = {
  modId: 939,
  name: "RSDW Settings Menu",
  summary: "Unified settings menu",
  author: "Jonesing4Space",
  authorUrl: "",
  version: "1.14",
  category: "User Interface",
  endorsements: 50,
  downloads: 2000,
  pageUrl: "https://www.nexusmods.com/runescapedragonwilds/mods/939",
  sources: ["nexus"],
  requirements: [],
};

test("enqueues, toggles, deduplicates, and persists download queue items across reloads", () => {
  const store = makeStore();
  const keys = { nexusConfigured: true, curseforgeConfigured: false };

  const added = enqueueModCard(sampleCard, keys, store);
  assert.equal(added.added, true);
  assert.equal(added.list.length, 1);
  assert.equal(isCardQueued(added.list, sampleCard), true);

  // Deduplicates repeat enqueue
  const dup = enqueueModCard(sampleCard, keys, store);
  assert.equal(dup.added, false);
  assert.equal(dup.list.length, 1);

  // Specific files replace the placeholder mod entry cleanly
  const spec = enqueueSpecificFiles(
    sampleCard,
    939,
    [
      {
        fileId: 4001,
        name: "Settings Menu Main",
        version: "1.14",
        categoryName: "MAIN",
        fileName: "SettingsMenu.zip",
        sizeKb: 1600,
        description: "",
      },
      {
        fileId: 4002,
        name: "Settings Menu Addon",
        version: "1.14",
        categoryName: "OPTIONAL",
        fileName: "SettingsMenuAddon.zip",
        sizeKb: 250,
        description: "",
      },
    ],
    store
  );
  assert.equal(spec.addedCount, 2);
  assert.equal(spec.list.length, 2);

  // In-flight items reset cleanly to queued on reload
  updateQueueItem("file:939:4001", { status: "downloading" }, store);
  updateQueueItem("file:939:4002", { status: "installed" }, store);
  const reloaded = loadDownloadQueue(store);
  assert.equal(reloaded.find((q) => q.id === "file:939:4001")?.status, "queued");
  assert.equal(reloaded.find((q) => q.id === "file:939:4002")?.status, "installed");

  clearCompletedQueueItems(store);
  assert.equal(loadDownloadQueue(store).length, 1);

  // Toggling removes active queued entries for that mod
  const toggled = toggleModCardInQueue(sampleCard, keys, store);
  assert.equal(toggled.queued, false);
  assert.equal(toggled.list.length, 0);
});

test("classifies clean single-payload mods for hands-free auto-install and pauses FOMOD/multi-payload/UE4SS", () => {
  const basePayload = {
    contentRoot: "/tmp/extract/SettingsMenu",
    suggestedFolderName: "SettingsMenu",
    suggestedLane: "runeschema_mod",
    suggestMaster: false,
    reason: "RuneSchema mod",
    relativePath: "SettingsMenu",
    needsConfirmation: false,
    detectedFilesPreview: ["mod.json"],
    detectedStoreVariant: null,
    hasUe4ssSignatures: false,
    isSignaturesPack: false,
    identity: null,
    saveManifest: null,
  };
  const cleanInspection = {
    sessionId: "s1",
    archiveName: "SettingsMenu.zip",
    tempExtractDir: "/tmp/extract",
    suggestedName: "RSDW Settings Menu",
    suggestedFolderName: "SettingsMenu",
    suggestedLane: "runeschema_mod",
    suggestMaster: false,
    contentRoot: basePayload.contentRoot,
    detectedFilesPreview: ["mod.json"],
    hasFomod: false,
    fomod: null,
    needsConfirmation: false,
    nexusModId: 939,
    nexusFileId: 4001,
    version: "1.14",
    author: "J4S",
    detectedStoreVariant: null,
    hasUe4ssSignatures: false,
    isSignaturesPack: false,
    payloads: [basePayload],
  };

  // Fresh auto-install
  const c1 = classifyQueueAutoInstall(cleanInspection, [], false);
  assert.equal(c1.autoInstall, true);
  assert.equal(c1.existingProfileMod, undefined);

  // Recognizes existing installed mod in profile for clean in-place update
  const existingMod = {
    id: "mod-abc",
    name: "RSDW Settings Menu",
    folderName: "SettingsMenu",
    lane: "runeschema_mod",
    nexusModId: 939,
    installedAt: "2026-12-01T00:00:00Z",
  };
  const c2 = classifyQueueAutoInstall(cleanInspection, [existingMod], false);
  assert.equal(c2.autoInstall, true);
  assert.equal(c2.existingProfileMod?.id, "mod-abc");

  // FOMOD pauses for interactive review
  const cFomod = classifyQueueAutoInstall(
    { ...cleanInspection, hasFomod: true, fomod: { moduleName: "Test", fomodRoot: "", requiredFiles: [], steps: [], conditionalInstalls: [] } },
    [],
    false
  );
  assert.equal(cFomod.autoInstall, false);

  // Multi-payload pauses for review
  const cMulti = classifyQueueAutoInstall(
    { ...cleanInspection, payloads: [basePayload, { ...basePayload, suggestedFolderName: "Extra" }] },
    [],
    false
  );
  assert.equal(cMulti.autoInstall, false);

  // UE4SS core pauses for platform confirmation
  const cUe4ss = classifyQueueAutoInstall(
    { ...cleanInspection, payloads: [{ ...basePayload, suggestedLane: "ue4ss_core" }] },
    [],
    false
  );
  assert.equal(cUe4ss.autoInstall, false);
});

test("detects Nexus Premium errors and builds exact file page fallback URLs", () => {
  assert.equal(isPremiumRequiredError("HTTP 403: Not eligible for API download links"), true);
  assert.equal(isPremiumRequiredError("Network timeout"), false);

  assert.equal(
    buildQueueItemFilePageUrl({
      id: "file:939:4001",
      project: 939,
      provider: "nexus",
      modName: "Settings Menu",
      pageUrl: "https://www.nexusmods.com/runescapedragonwilds/mods/939",
      fileId: 4001,
      status: "needs_manual",
      addedAt: 1,
    }),
    "https://www.nexusmods.com/runescapedragonwilds/mods/939?tab=files&file_id=4001"
  );

  const store = makeStore();
  enqueueModCard(sampleCard, { nexusConfigured: true, curseforgeConfigured: false }, store);
  updateQueueItem("mod:939", { status: "error", detail: "Timeout" }, store);
  const retried = resetRetryableQueueItems(store);
  assert.equal(retried[0].status, "queued");
});
