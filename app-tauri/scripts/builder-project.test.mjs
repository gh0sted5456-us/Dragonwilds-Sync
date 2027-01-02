import test from "node:test";
import assert from "node:assert/strict";
import {
  addChoicesToGroup,
  analyzeProjectReadiness,
  applyTemplate,
  computeMappingDestination,
  duplicateChoice,
  duplicatePage,
  newProject,
} from "../src/lib/builderProject.ts";

test("applyTemplate scaffolds Dragonwilds FOMOD presets cleanly", () => {
  const p = newProject();
  applyTemplate(p, "variants", "Jonesing4Space");
  assert.equal(p.Author, "Jonesing4Space");
  assert.equal(p.Pages.length, 1);
  assert.equal(p.Pages[0].Groups[0].Mode, "SelectExactlyOne");
  assert.equal(p.Choices.length, 3); // Always + Standard + Alternate

  const bk = newProject();
  applyTemplate(bk, "building-kit", "Jonesing4Space");
  assert.equal(bk.Preset, 0);
  assert.equal(bk.Requirements.length, 1);
  assert.equal(bk.Requirements[0].Name, "RuneSchema");
  assert.equal(bk.Pages.length, 1);
});

test("duplicateChoice and duplicatePage clone cleanly with fresh IDs", () => {
  const p = newProject();
  applyTemplate(p, "variants");
  const origChoice = p.Choices[1];
  const dup = duplicateChoice(p, origChoice.Id);
  assert.ok(dup);
  assert.notEqual(dup.Id, origChoice.Id);
  assert.equal(dup.Group, origChoice.Group);
  assert.match(dup.Name, /\(Copy\)$/);

  const beforeChoices = p.Choices.length;
  const nextPageIdx = duplicatePage(p, 0);
  assert.equal(nextPageIdx, 1);
  assert.equal(p.Pages.length, 2);
  assert.notEqual(p.Pages[1].Groups[0].Id, p.Pages[0].Groups[0].Id);
  assert.equal(p.Choices.length, beforeChoices + 3);
});

test("addChoicesToGroup maps multiple detected mods into a target group", () => {
  const p = newProject();
  applyTemplate(p, "core-addons");
  const groupId = p.Pages[0].Groups[0].Id;
  const added = addChoicesToGroup(p, groupId, [
    {
      name: "Dye - Armor",
      folder: "DyeArmor",
      preset: 0,
      description: "Armor dyes",
      author: "Jonesing4Space",
      version: "1.2.0",
      website: "",
      cf: 0,
      loader: false,
      maps: [
        {
          Source: "F:\\Mods\\DyeArmor",
          Inside: null,
          Destination: "",
          Excludes: [],
          Priority: 0,
          Single: false,
        },
      ],
      requirements: [],
    },
  ]);
  assert.equal(added.length, 1);
  assert.equal(added[0].Group, groupId);
  assert.equal(p.Mod, "DyeArmor");
  const dest = computeMappingDestination(p, added[0], added[0].Maps[0]);
  assert.equal(
    dest,
    "RSDragonwilds\\Binaries\\{platform}\\ue4ss\\Mods\\RuneSchema\\mods\\DyeArmor"
  );
});

test("analyzeProjectReadiness flags missing metadata, empty maps, and broken conditions", () => {
  const p = newProject();
  const emptyReport = analyzeProjectReadiness(p);
  assert.equal(emptyReport.ready, false);
  assert.ok(emptyReport.errors >= 3);

  p.Name = "Valley Lights";
  p.Author = "Jonesing4Space";
  p.Mod = "ValleyLights";
  p.Choices[0].Maps.push({
    Source: "F:\\Mods\\ValleyLights",
    Inside: null,
    Destination: "",
    Excludes: [],
    Priority: 0,
    Single: false,
  });
  const readyReport = analyzeProjectReadiness(p);
  assert.equal(readyReport.ready, true);
  assert.equal(readyReport.errors, 0);
});
