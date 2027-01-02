import test from "node:test";
import assert from "node:assert/strict";
import {
  buildOriginForPageFile,
  findBundledCompanionFolders,
  findFamilyMasterOrigin,
  matchFilesToLoadOrder,
  matchSingleModToMasterFiles,
} from "../src/lib/modFamilyMatcher.ts";

test("matches Dye core and optional/misc submods in load order automatically", () => {
  const files = [
    { fileId: 1001, name: "Dye - Core - Stations and Supplies", version: "1.4.0", categoryName: "MAIN", fileName: "DyeCore-888-1-4-0.zip" },
    { fileId: 1002, name: "Dyed Armor", version: "1.4.0", categoryName: "OPTIONAL", fileName: "DyeArmor-888-1-4-0.zip" },
    { fileId: 1003, name: "Bronze Trim Armor", version: "1.3.0", categoryName: "OPTIONAL", fileName: "DyeBronzeTrimArmor-888-1-3-0.zip" },
    { fileId: 1004, name: "Bronze Trim Weapons", version: "1.3.0", categoryName: "OPTIONAL", fileName: "DyeBronzeTrimWeapons-888-1-3-0.zip" },
    { fileId: 1005, name: "Skillcapes", version: "1.2.0", categoryName: "MISCELLANEOUS", fileName: "DyeSkillcapes-888-1-2-0.zip" },
    { fileId: 1006, name: "Dyed Capes & Cloaks", version: "1.0.0", categoryName: "OPTIONAL", fileName: "DyeCloaks-888-1-0-0.zip" },
  ];

  const localMods = [
    { key: "k-core", name: "Dye - Core - Stations and Supplies", folderName: "DyeCore", author: "Jonesing4Space", linkedProject: 888, linkedFileId: 1001 },
    { key: "k-armor", name: "Dye - Dyed Armor", folderName: "DyeArmor", author: "Jonesing4Space" },
    { key: "k-bta", name: "Dye - Bronze Trim Armor", folderName: "DyeBronzeTrimArmor", author: "Jonesing4Space" },
    { key: "k-btw", name: "Dye - Bronze Trim Weapons", folderName: "DyeBronzeTrimWeapons", author: "Jonesing4Space" },
    { key: "k-capes", name: "Dye - Skillcapes", folderName: "DyeSkillcapes", author: "J4S" },
    { key: "k-other", name: "Bigger Inventory", folderName: "BiggerInventory", author: "RuneSchema Community" },
  ];

  const analysis = matchFilesToLoadOrder({
    project: 888,
    pageTitle: "Dye - Armor, Weapons & Skillcapes",
    pageAuthor: "Jonesing4Space",
    files,
    localMods,
    currentModKey: "k-core",
    currentFileId: 1001,
  });

  assert.equal(analysis.inLoadOrderCount, 5);
  assert.equal(analysis.unlinkedMatches.length, 4);
  assert.equal(analysis.missingFiles.length, 1);
  assert.equal(analysis.missingFiles[0].file.fileId, 1006);

  const byFile = new Map(analysis.matches.map((m) => [m.file.fileId, m]));
  assert.equal(byFile.get(1001)?.status, "current");
  assert.equal(byFile.get(1002)?.localMod?.key, "k-armor");
  assert.equal(byFile.get(1003)?.localMod?.key, "k-bta");
  assert.equal(byFile.get(1004)?.localMod?.key, "k-btw");
  assert.equal(byFile.get(1005)?.localMod?.key, "k-capes");
  assert.ok(!analysis.matches.some((m) => m.localMod?.key === "k-other"));

  const origin = buildOriginForPageFile({
    project: 888,
    basePageUrl: "https://www.nexusmods.com/runescapedragonwilds/mods/888",
    file: files[4],
  });
  assert.equal(origin.file, 1005);
  assert.equal(origin.page, "https://www.nexusmods.com/runescapedragonwilds/mods/888?tab=files&file_id=1005");
});

test("detects multi-folder single-download companions like StainedGlassWalls + StainedGlassWindows", () => {
  const walls = {
    key: "k-walls",
    name: "Stained Glass | Walls",
    folderName: "StainedGlassWalls",
    author: "Jonesing4Space",
    receiptArchive: "StainedGlassWalls-950-1-0.zip",
    linkedProject: 950,
    linkedFileId: 5001,
  };
  const windows = {
    key: "k-windows",
    name: "Stained Glass | Windows",
    folderName: "StainedGlassWindows",
    author: "Jonesing4Space",
  };
  const sameArchiveOther = {
    key: "k-trim",
    name: "Glass Trim Addon",
    folderName: "GlassTrim",
    receiptArchive: "StainedGlassWalls-950-1-0.zip",
  };
  const unrelated = {
    key: "k-unrelated",
    name: "Castle Keep",
    folderName: "CastleKeep",
    author: "DotingDavid",
    linkedProject: 321,
  };

  const companions = findBundledCompanionFolders({
    currentMod: walls,
    localMods: [walls, windows, sameArchiveOther, unrelated],
    project: 950,
    fileId: 5001,
    pageAuthor: "Jonesing4Space",
  });

  assert.equal(companions.length, 2);
  assert.ok(companions.some((c) => c.mod.key === "k-windows" && c.status === "candidate"));
  assert.ok(companions.some((c) => c.mod.key === "k-trim" && c.reason.includes("same archive")));
  assert.ok(!companions.some((c) => c.mod.key === "k-unrelated"));
});

test("resolves master mod page for unlinked Dye_Quests and Dye submods and identifies their exact files", () => {
  const dyeCore = {
    key: "k-dye",
    name: "Dye",
    folderName: "Dye",
    author: "Jonesing4Space",
    linkedProject: 888,
    linkedFileId: 1001,
  };
  const dyeQuests = {
    key: "k-dye-quests",
    name: "Dye_Quests",
    folderName: "Dye_Quests",
  };
  const dyeArmor = {
    key: "k-dye-armor",
    name: "Dye - Dyed Armor",
    folderName: "DyeArmor",
  };
  const dyeBronze = {
    key: "k-dye-bronze",
    name: "Dye - Bronze Trim Armor",
    folderName: "DyeBronzeTrimArmor",
  };
  const unrelated = {
    key: "k-bigger",
    name: "Bigger Inventory",
    folderName: "BiggerInventory",
  };

  const localMods = [dyeCore, dyeQuests, dyeArmor, dyeBronze, unrelated];

  const questsMaster = findFamilyMasterOrigin({ currentMod: dyeQuests, localMods });
  assert.ok(questsMaster, "Dye_Quests should inherit master mod from linked Dye");
  assert.equal(questsMaster.project, 888);
  assert.equal(questsMaster.masterMod.key, "k-dye");

  const armorMaster = findFamilyMasterOrigin({ currentMod: dyeArmor, localMods });
  assert.ok(armorMaster, "Dye - Dyed Armor should inherit master mod from linked Dye");
  assert.equal(armorMaster.project, 888);

  const unrelatedMaster = findFamilyMasterOrigin({ currentMod: unrelated, localMods });
  assert.equal(unrelatedMaster, null, "Unrelated mod must not inherit Dye master");

  // Also ensure generic prefixes like "Better" do not falsely inherit across unrelated mods
  const betterInv = { key: "k-bi", name: "Better Inventory", folderName: "BetterInventory", linkedProject: 400 };
  const betterLight = { key: "k-bl", name: "Better Lighting", folderName: "BetterLighting" };
  assert.equal(
    findFamilyMasterOrigin({ currentMod: betterLight, localMods: [betterInv, betterLight] }),
    null,
    "Generic leading words like Better must not falsely link unrelated mods"
  );

  // Now verify exact download identification inside the master Dye mod
  const masterFiles = [
    { fileId: 1001, name: "Dye - Core - Stations and Supplies", version: "1.4.0", categoryName: "MAIN", fileName: "DyeCore-888-1-4-0.zip" },
    { fileId: 1002, name: "Dye - Quests", version: "1.1.0", categoryName: "OPTIONAL", fileName: "Dye_Quests-888-1-1-0.zip" },
    { fileId: 1003, name: "Dyed Armor", version: "1.4.0", categoryName: "OPTIONAL", fileName: "DyeArmor-888-1-4-0.zip" },
    { fileId: 1004, name: "Bronze Trim Armor", version: "1.3.0", categoryName: "OPTIONAL", fileName: "DyeBronzeTrimArmor-888-1-3-0.zip" },
  ];

  const matchQuests = matchSingleModToMasterFiles({
    mod: dyeQuests,
    project: 888,
    pageTitle: "Dye - Armor, Weapons & Skillcapes",
    pageAuthor: "Jonesing4Space",
    files: masterFiles,
    localMods,
  });
  assert.ok(matchQuests);
  assert.equal(matchQuests.file.fileId, 1002);

  const matchArmor = matchSingleModToMasterFiles({
    mod: dyeArmor,
    project: 888,
    pageTitle: "Dye - Armor, Weapons & Skillcapes",
    pageAuthor: "Jonesing4Space",
    files: masterFiles,
    localMods,
  });
  assert.ok(matchArmor);
  assert.equal(matchArmor.file.fileId, 1003);

  const matchBronze = matchSingleModToMasterFiles({
    mod: dyeBronze,
    project: 888,
    pageTitle: "Dye - Armor, Weapons & Skillcapes",
    pageAuthor: "Jonesing4Space",
    files: masterFiles,
    localMods,
  });
  assert.ok(matchBronze);
  assert.equal(matchBronze.file.fileId, 1004);

  // Also test root "Dye" folder (without "Core" in its name) matching the MAIN file when unbound
  const unlinkedRootDye = { key: "k-dye-root", name: "Dye", folderName: "Dye" };
  const matchRoot = matchSingleModToMasterFiles({
    mod: unlinkedRootDye,
    project: 888,
    pageTitle: "Dye - Armor, Weapons & Skillcapes",
    pageAuthor: "Jonesing4Space",
    files: masterFiles,
    localMods: [unlinkedRootDye, dyeQuests, dyeArmor, dyeBronze],
  });
  assert.ok(matchRoot);
  assert.equal(matchRoot.file.fileId, 1001);
});

test("matches multi-file Stained Glass Building Kit slots individually", () => {
  const files = [
    { fileId: 2001, name: "Stained Glass (Windows)", version: "1.1", categoryName: "MAIN", fileName: "StainedGlassWindows-1107-1-1.zip" },
    { fileId: 2002, name: "Stained Glass (Doors)", version: "1.2", categoryName: "MAIN", fileName: "StainedGlassDoors-1107-1-2.zip" },
    { fileId: 2003, name: "Stained Glass (Curved Walls)", version: "1.2", categoryName: "MAIN", fileName: "StainedGlassCurvedWalls-1107-1-2.zip" },
    { fileId: 2004, name: "Stained Glass (Roofs)", version: "1.1", categoryName: "MAIN", fileName: "StainedGlassRoofs-1107-1-1.zip" },
  ];
  const localMods = [
    { key: "sg-win", name: "StainedGlassWindows", folderName: "StainedGlassWindows", linkedProject: 1107, linkedFileId: 2001 },
    { key: "sg-door", name: "StainedGlassDoors", folderName: "StainedGlassDoors" },
    { key: "sg-curved", name: "StainedGlassCurvedWalls", folderName: "StainedGlassCurvedWalls" },
    { key: "sg-roof", name: "StainedGlassRoofs", folderName: "StainedGlassRoofs" },
  ];

  const doorMaster = findFamilyMasterOrigin({ currentMod: localMods[1], localMods });
  assert.ok(doorMaster);
  assert.equal(doorMaster.project, 1107);

  const doorFile = matchSingleModToMasterFiles({
    mod: localMods[1],
    project: 1107,
    pageTitle: "Stained Glass (Building Kit)",
    pageAuthor: "Jonesing4Space",
    files,
    localMods,
  });
  assert.ok(doorFile);
  assert.equal(doorFile.file.fileId, 2002);

  const curvedFile = matchSingleModToMasterFiles({
    mod: localMods[2],
    project: 1107,
    pageTitle: "Stained Glass (Building Kit)",
    pageAuthor: "Jonesing4Space",
    files,
    localMods,
  });
  assert.ok(curvedFile);
  assert.equal(curvedFile.file.fileId, 2003);
});
