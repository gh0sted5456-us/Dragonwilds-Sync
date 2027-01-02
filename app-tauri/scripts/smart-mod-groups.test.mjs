import test from "node:test";
import assert from "node:assert/strict";
import {
  buildSmartModGroups,
  findBundleCompanions,
} from "../src/lib/smartModGroups.ts";
import {
  areAuthorsSameOwner,
  isVerifiedSelfAuthor,
  registerApiAuthorMapping,
  resolveApiAuthorOwner,
  setVerifiedAuthorIdentityForTest,
} from "../src/lib/verifiedAuthor.ts";

test("merges hybrid UE4SS + RuneSchema mods into one group and finds companions for clean uninstall", () => {
  const items = [
    {
      id: "C:/Game/ue4ss/Mods/ProximityLoot",
      key: "k-ue-prox",
      name: "ProximityLoot",
      folderName: "ProximityLoot",
      lane: "UE4SS",
      path: "C:/Game/ue4ss/Mods/ProximityLoot",
      enabled: true,
      bundleId: "bundle-prox-1",
      bundleName: "Proximity Loot",
      raw: "ue-prox",
    },
    {
      id: "C:/Game/ue4ss/Mods/RuneSchema/mods/ProximityLoot",
      key: "k-rs-prox",
      name: "ProximityLoot",
      folderName: "ProximityLoot",
      lane: "RuneSchema",
      path: "C:/Game/ue4ss/Mods/RuneSchema/mods/ProximityLoot",
      enabled: true,
      bundleId: "bundle-prox-1",
      bundleName: "Proximity Loot",
      raw: "rs-prox",
    },
    // Legacy hybrid mod installed BEFORE bundleId existed (same folder across UE4SS + RuneSchema)
    {
      id: "C:/Game/ue4ss/Mods/WeaponHolster",
      key: "k-ue-wh",
      name: "WeaponHolster",
      folderName: "WeaponHolster",
      lane: "UE4SS",
      path: "C:/Game/ue4ss/Mods/WeaponHolster",
      enabled: true,
      raw: "ue-wh",
    },
    {
      id: "C:/Game/ue4ss/Mods/RuneSchema/mods/WeaponHolster",
      key: "k-rs-wh",
      name: "WeaponHolster",
      folderName: "WeaponHolster",
      lane: "RuneSchema",
      path: "C:/Game/ue4ss/Mods/RuneSchema/mods/WeaponHolster",
      enabled: false,
      raw: "rs-wh",
    },
    {
      id: "C:/Game/ue4ss/Mods/RuneSchema/mods/BiggerInventory",
      key: "k-big",
      name: "Bigger Inventory",
      folderName: "BiggerInventory",
      lane: "RuneSchema",
      path: "C:/Game/ue4ss/Mods/RuneSchema/mods/BiggerInventory",
      enabled: true,
      raw: "big",
    },
  ];

  // Clean uninstall companion lookup finds both manifest-linked and legacy cross-loader parts
  const proxPeers = findBundleCompanions(items[0], items);
  assert.equal(proxPeers.length, 1);
  assert.equal(proxPeers[0].raw, "rs-prox");

  const whPeers = findBundleCompanions(items[3], items);
  assert.equal(whPeers.length, 1);
  assert.equal(whPeers[0].raw, "ue-wh");

  const bigPeers = findBundleCompanions(items[4], items);
  assert.equal(bigPeers.length, 0);

  // Smart consolidated grouping merges both hybrids and leaves Bigger Inventory standalone
  const groups = buildSmartModGroups(items);
  assert.equal(groups.length, 3);
  assert.equal(groups[0].kind, "hybrid");
  assert.equal(groups[0].title, "Proximity Loot");
  assert.deepEqual(groups[0].lanes.sort(), ["RuneSchema", "UE4SS"]);
  assert.equal(groups[0].enabledCount, 2);

  assert.equal(groups[1].kind, "hybrid");
  assert.equal(groups[1].totalCount, 2);
  assert.equal(groups[1].enabledCount, 1);

  assert.equal(groups[2].kind, "single");
  assert.equal(groups[2].title, "Bigger Inventory");
});

test("Smart view consolidates Dye family including unlinked submods under one master group", () => {
  const items = [
    {
      id: "p-dye",
      key: "k-dye",
      name: "Dye - Core - Stations and Supplies",
      folderName: "DyeCore",
      lane: "RuneSchema",
      enabled: true,
      author: "Jonesing4Space",
      project: 888,
      fileId: 1001,
      masterTitle: "Dye - Armor, Weapons & Skillcapes",
      raw: "dye-core",
    },
    {
      id: "p-quests",
      key: "k-quests",
      name: "Dye_Quests",
      folderName: "Dye_Quests",
      lane: "RuneSchema",
      enabled: true,
      raw: "dye-quests",
    },
    {
      id: "p-armor",
      key: "k-armor",
      name: "Dye - Dyed Armor",
      folderName: "DyeArmor",
      lane: "RuneSchema",
      enabled: false,
      raw: "dye-armor",
    },
    {
      id: "p-other",
      key: "k-other",
      name: "Castle Pack",
      folderName: "CastlePack",
      lane: "RuneSchema",
      enabled: true,
      raw: "castle",
    },
  ];

  const groups = buildSmartModGroups(items);
  assert.equal(groups.length, 2);
  assert.equal(groups[0].kind, "family");
  assert.equal(groups[0].title, "Dye - Armor, Weapons & Skillcapes");
  assert.equal(groups[0].totalCount, 3);
  assert.equal(groups[0].enabledCount, 2);
  assert.equal(groups[0].unlinkedCount, 2);
  assert.equal(groups[0].project, 888);

  assert.equal(groups[1].kind, "single");
  assert.equal(groups[1].title, "Castle Pack");
});

test("API author identity associates alternate modder display names with the actual owner", () => {
  setVerifiedAuthorIdentityForTest({
    verified: true,
    username: "RealNexusHandle",
    userId: 424242,
    provider: "nexus",
    isPremium: true,
    ownedModIds: [1107, 1078],
    authorAliases: ["The Goblin Forge", "RealNexusHandle"],
  });

  // 1. Owned mod ID matches even if local mod.json has an unrelated or blank author
  assert.equal(
    isVerifiedSelfAuthor("CompletelyDifferentCredit", "RealNexusHandle", {
      nexusModId: 1107,
    }),
    true
  );
  assert.equal(
    isVerifiedSelfAuthor(null, "RealNexusHandle", {
      nexusModId: 1078,
    }),
    true
  );

  // 2. API-learned author alias matches even without a mod ID
  assert.equal(
    isVerifiedSelfAuthor("The Goblin Forge", "RealNexusHandle"),
    true
  );

  // 3. Immutable Nexus uploaderMemberId matches even when strings differ
  assert.equal(
    isVerifiedSelfAuthor("BrandNewPenName", "RealNexusHandle", {
      uploaderMemberId: 424242,
    }),
    true
  );

  // 4. Other modders' alternate names learned from API associate to the same canonical owner
  registerApiAuthorMapping({
    author: "ShadowSmith",
    uploaderName: "AlexMods99",
    uploaderMemberId: 77777,
    modId: 555,
  });
  registerApiAuthorMapping({
    author: "A. Smith Collective",
    uploaderName: "AlexMods99",
    uploaderMemberId: 77777,
    modId: 556,
  });
  assert.equal(resolveApiAuthorOwner("ShadowSmith")?.owner, "AlexMods99");
  assert.equal(areAuthorsSameOwner("ShadowSmith", "A. Smith Collective"), true);
  assert.equal(areAuthorsSameOwner("ShadowSmith", "AlexMods99"), true);
  assert.equal(isVerifiedSelfAuthor("ShadowSmith", "RealNexusHandle"), false);

  setVerifiedAuthorIdentityForTest(null);
});
