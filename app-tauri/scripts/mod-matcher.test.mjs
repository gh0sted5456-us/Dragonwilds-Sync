import test from "node:test";
import assert from "node:assert/strict";
import {
  authorsMatch,
  extractMatchClues,
  rankMatches,
} from "../src/lib/modMatcher.ts";

test("matches author aliases like J4S and Jonesing4Space", () => {
  assert.equal(authorsMatch("J4S", "Jonesing4Space"), true);
  assert.equal(authorsMatch("JonesysBuildingCore", "Jonesing4Space"), true);
  assert.equal(authorsMatch("Alice", "Bob"), false);
});

test("infers author from filename prefix and load-order siblings", () => {
  const fromPrefix = extractMatchClues({
    name: "J4S_BiggerInventory",
    folderName: "J4S_BiggerInventory",
    lane: "runeschema_mod",
  });
  assert.equal(fromPrefix.inferredAuthor, "Jonesing4Space");

  const fromSibling = extractMatchClues(
    {
      name: "Dye - Bronze Trim Armor",
      lane: "runeschema_mod",
    },
    [
      {
        origin: {
          project: 500,
          page: "https://www.nexusmods.com/runescapedragonwilds/mods/500",
        },
        title: "Dye - Core Stations & Armor Dyes",
        author: "Jonesing4Space",
        fromLoadOrder: true,
      },
    ]
  );
  assert.equal(fromSibling.inferredAuthor, "Jonesing4Space");
});

test("ranks author-matched and shared load-order candidates above generic title hits", () => {
  const clues = extractMatchClues({
    name: "Bigger Inventory",
    lane: "runeschema_mod",
    identity: { author: "Jonesing4Space" },
  });
  const ranked = rankMatches(
    [
      {
        origin: {
          project: 101,
          page: "https://www.nexusmods.com/runescapedragonwilds/mods/101",
        },
        title: "Bigger Inventory",
        author: "SomeoneElse",
      },
      {
        origin: {
          project: 643,
          page: "https://www.nexusmods.com/runescapedragonwilds/mods/643",
        },
        title: "Bigger Inventory - RuneSchema",
        author: "Jonesing4Space",
        fromAuthorCatalog: true,
      },
    ],
    "Bigger Inventory",
    clues
  );
  assert.equal(ranked[0].origin.project, 643);
  assert.equal(ranked[0].confidence, "high");
  assert.ok(ranked[0].reasons.includes("Author match"));
});
