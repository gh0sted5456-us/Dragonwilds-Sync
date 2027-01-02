import test from "node:test";
import assert from "node:assert/strict";
import { analyzeAndSortLoadOrder } from "../src/lib/loadOrderSorter.ts";

test("sorts primary/main files before dependent mods and builds bidirectional dependency graph", () => {
  // Deliberately inverted load order: dependent add-ons and patch placed BEFORE Building Kit & Settings Menu!
  const nodes = [
    {
      id: "rs-patch",
      name: "Building Compatibility Patch",
      folderName: "BuildingCompatPatch",
      lane: "RuneSchema",
      enabled: true,
      movable: true,
      localRequires: ["Greenhouse", "JonesysBuildingCore"],
    },
    {
      id: "rs-greenhouse",
      name: "Greenhouse (Building Kit)",
      folderName: "GreenhouseKit",
      lane: "RuneSchema",
      enabled: true,
      movable: true,
      localRequires: ["RuneSchema", "JonesysBuildingCore"],
    },
    {
      id: "rs-standalone",
      name: "Bigger Inventory",
      folderName: "BiggerInventory",
      lane: "RuneSchema",
      enabled: true,
      movable: true,
      localRequires: ["RuneSchema"],
    },
    {
      id: "rs-core",
      name: "Building Kit",
      folderName: "BuildingKit",
      modId: "JonesysBuildingCore",
      lane: "RuneSchema",
      enabled: true,
      movable: true,
      project: 1078,
    },
    // UE4SS lane: ProxChat placed BEFORE Settings Menu
    {
      id: "ue-prox",
      name: "ProxChat",
      folderName: "ProxChat",
      lane: "UE4SS",
      enabled: true,
      movable: true,
      localRequires: ["Settings Menu"],
    },
    {
      id: "ue-sm",
      name: "RSDW Settings Menu",
      folderName: "SettingsMenu",
      lane: "UE4SS",
      enabled: true,
      movable: true,
      project: 939,
    },
  ];

  const analysis = analyzeAndSortLoadOrder(nodes);

  // Bidirectional checks: Building Kit is Primary and required by 2 mods
  const coreInfo = analysis.byId.get("rs-core");
  assert.ok(coreInfo?.isPrimary);
  assert.equal(coreInfo?.dependents.length, 2);

  // Greenhouse currently loads BEFORE Building Kit -> flagged out_of_order!
  const ghInfo = analysis.byId.get("rs-greenhouse");
  assert.equal(ghInfo?.outOfOrderCount, 1);
  assert.equal(ghInfo?.fulfilledCount, 1); // RuneSchema runtime is fulfilled

  // Settings Menu is Framework / Primary and required by ProxChat
  const smInfo = analysis.byId.get("ue-sm");
  assert.equal(smInfo?.tier, "framework");
  assert.equal(smInfo?.dependents.length, 1);
  assert.equal(smInfo?.dependents[0].id, "ue-prox");

  // Sorted RuneSchema order:
  //   1) rs-core (Primary · 2 dependents)
  //   2) rs-greenhouse (Primary · 1 dependent: rs-patch, loads after rs-core)
  //   3) rs-standalone (Standard standalone mod)
  //   4) rs-patch (Patch · loads last after both rs-core & rs-greenhouse)
  const rsPlan = analysis.lanePlans.find((p) => p.lane === "RuneSchema");
  assert.ok(rsPlan?.changed);
  assert.deepEqual(rsPlan?.afterIds, [
    "rs-core",
    "rs-greenhouse",
    "rs-standalone",
    "rs-patch",
  ]);

  // Sorted UE4SS order: Settings Menu -> ProxChat
  const uePlan = analysis.lanePlans.find((p) => p.lane === "UE4SS");
  assert.ok(uePlan?.changed);
  assert.deepEqual(uePlan?.afterIds, ["ue-sm", "ue-prox"]);
});

test("detects missing and disabled dependencies and sorts implicit family Core before submods", () => {
  const nodes = [
    {
      id: "dye-armor",
      name: "Dye - Dyed Armor",
      folderName: "DyeArmor",
      lane: "RuneSchema",
      enabled: true,
      movable: true,
      project: 888,
    },
    {
      id: "dye-core",
      name: "Dye - Core - Stations and Supplies",
      folderName: "DyeCore",
      lane: "RuneSchema",
      enabled: false,
      movable: true,
      project: 888,
    },
    {
      id: "missing-dep-mod",
      name: "Holiday Addon",
      folderName: "HolidayAddon",
      lane: "RuneSchema",
      enabled: true,
      movable: true,
      localRequires: ["NonExistentFramework"],
    },
  ];

  const analysis = analyzeAndSortLoadOrder(nodes);

  // Dye - Core should be detected as Primary via implicit family core edge & flagged disabled for Dye - Dyed Armor
  const armorInfo = analysis.byId.get("dye-armor");
  assert.equal(armorInfo?.disabledCount, 1);
  assert.equal(analysis.disabledDeps.length, 1);
  assert.equal(analysis.disabledDeps[0].depId, "dye-core");

  // Missing dependency flagged clearly
  const holInfo = analysis.byId.get("missing-dep-mod");
  assert.equal(holInfo?.missingCount, 1);
  assert.equal(analysis.missingDeps.length, 1);
  assert.equal(analysis.missingDeps[0].reqName, "NonExistentFramework");

  // Sort still puts Dye - Core ahead of Dye - Dyed Armor
  const rsPlan = analysis.lanePlans.find((p) => p.lane === "RuneSchema");
  assert.ok(rsPlan);
  assert.ok(
    rsPlan.afterIds.indexOf("dye-core") < rsPlan.afterIds.indexOf("dye-armor")
  );
});

test("handles cyclic dependencies gracefully without dropping any mod", () => {
  const nodes = [
    { id: "a", name: "Mod A", folderName: "ModA", lane: "RuneSchema", enabled: true, movable: true, localRequires: ["Mod B"] },
    { id: "b", name: "Mod B", folderName: "ModB", lane: "RuneSchema", enabled: true, movable: true, localRequires: ["Mod A"] },
    { id: "c", name: "Downstream C", folderName: "DownstreamC", lane: "RuneSchema", enabled: true, movable: true, localRequires: ["Mod B"] },
  ];
  const analysis = analyzeAndSortLoadOrder(nodes);
  assert.equal(analysis.cycles.length, 1);
  // Minimal cycle extraction must NOT include unrelated downstream Mod C
  assert.deepEqual(analysis.cycles[0].slice().sort(), ["Mod A", "Mod B"]);
  const rsPlan = analysis.lanePlans.find((p) => p.lane === "RuneSchema");
  assert.equal(rsPlan?.afterIds.length, 3);
});

test("never mistakes a RuneSchema submod like 'Dye - RuneSchema Cape' for the RuneSchema core framework", () => {
  const nodes = [
    {
      id: "dye-cape",
      name: "Dye - RuneSchema Cape",
      folderName: "Dye_RuneSchemaCape",
      lane: "RuneSchema",
      enabled: true,
      movable: true,
      project: 777,
      onlineRequires: [{ name: "RuneSchema", url: "https://www.nexusmods.com/runescapedragonwilds/mods/570" }],
    },
    {
      id: "dye-core",
      name: "Dye - Core - Stations and Supplies",
      folderName: "Dye_Core",
      lane: "RuneSchema",
      enabled: true,
      movable: true,
      project: 777,
      onlineRequires: [{ name: "RuneSchema", url: "https://www.nexusmods.com/runescapedragonwilds/mods/570" }],
    },
    {
      id: "other-mod",
      name: "ForgottenSkills",
      folderName: "ForgottenSkills",
      lane: "RuneSchema",
      enabled: true,
      movable: true,
      onlineRequires: [{ name: "RuneSchema" }],
    },
  ];
  const analysis = analyzeAndSortLoadOrder(nodes, { hasUe4ssFramework: true, hasRuneSchemaFramework: true });
  assert.equal(analysis.cycles.length, 0);
  assert.equal(analysis.missingDeps.length, 0);
  assert.ok(analysis.primaryMods.some((p) => p.id === "dye-core"));
  assert.ok(analysis.allDeps.length >= 3);
});
