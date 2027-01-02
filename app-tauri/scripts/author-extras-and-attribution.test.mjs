import test from "node:test";
import assert from "node:assert/strict";
import {
  computeLineDiff,
  formatVideoSnippet,
  mapNexusCategoryToCurseForge,
  parseVideoUrl,
  upsertAiDisclosureBlock,
} from "../src/lib/authorExtras.ts";
import { analyzeCrashAttribution } from "../src/lib/crashAttribution.ts";
import { buildModCommentsUrl, buildModPageSectionLinks } from "../src/lib/modBoards.ts";

test("buildModCommentsUrl maps Nexus, CurseForge, and GitHub boards cleanly", () => {
  const nx = buildModCommentsUrl({ nexusModId: 1078 });
  assert.equal(nx?.id, "nexus:1078");
  assert.equal(nx?.postsUrl, "https://www.nexusmods.com/runescapedragonwilds/mods/1078?tab=posts");
  assert.equal(nx?.bugsUrl, "https://www.nexusmods.com/runescapedragonwilds/mods/1078?tab=bugs");

  const gh = buildModCommentsUrl({ githubRepo: "gh0sted5456-us/Dragonwilds-Sync" });
  assert.equal(gh?.provider, "github");
  assert.equal(gh?.postsUrl, "https://github.com/gh0sted5456-us/Dragonwilds-Sync/issues");

  const cf = buildModCommentsUrl({ curseforgeUrl: "https://www.curseforge.com/runescape-dragonwilds/mods/northrend-kit" });
  assert.equal(cf?.provider, "curseforge");
  assert.equal(cf?.postsUrl, "https://www.curseforge.com/runescape-dragonwilds/mods/northrend-kit#comments");

  const nxSections = buildModPageSectionLinks({ nexusModId: 1092 });
  assert.ok(nxSections.some((s) => s.kind === "posts" && s.url.endsWith("mods/1092?tab=forum")));
  assert.ok(nxSections.some((s) => s.kind === "bugs" && s.url.endsWith("mods/1092?tab=bugs")));
  const nxOther = buildModPageSectionLinks({ nexusModId: 570 });
  assert.ok(nxOther.some((s) => s.kind === "posts" && s.url.endsWith("mods/570?tab=posts")));
  assert.ok(nxSections.some((s) => s.kind === "images" && s.url.endsWith("mods/1092?tab=images")));
  assert.ok(nxSections.some((s) => s.kind === "videos" && s.url.endsWith("mods/1092?tab=videos")));
  assert.ok(nxSections.some((s) => s.kind === "changelogs" && s.url.endsWith("mods/1092?tab=logs")));

  const cfSections = buildModPageSectionLinks({
    curseforgeUrl: "https://www.curseforge.com/runescape-dragonwilds/mods/northrend-kit",
  });
  assert.ok(cfSections.some((s) => s.id === "cf-comments" && s.url.endsWith("/comments")));
  assert.ok(cfSections.some((s) => s.id === "cf-gallery" && s.url.endsWith("/gallery")));
  assert.ok(cfSections.some((s) => s.id === "cf-files" && s.url.endsWith("/files/all")));
  assert.ok(cfSections.some((s) => s.id === "cf-relations" && s.url.endsWith("/relations/dependencies")));
});

test("parseVideoUrl extracts YouTube IDs, timestamps, Streamable and Vimeo cleanly", () => {
  const yt = parseVideoUrl("https://www.youtube.com/watch?v=UCBI8NRBZ9A&t=33s", "Showcase");
  assert.ok(yt);
  assert.equal(yt.provider, "youtube");
  assert.equal(yt.videoId, "UCBI8NRBZ9A");
  assert.equal(yt.timestampSec, 33);
  assert.equal(yt.thumbnailUrl, "https://i.ytimg.com/vi/UCBI8NRBZ9A/hqdefault.jpg");

  const bb = formatVideoSnippet(yt, "bbcode");
  assert.ok(bb.includes("[youtube]UCBI8NRBZ9A[/youtube]"));
  const html = formatVideoSnippet(yt, "html");
  assert.ok(html.includes("i.ytimg.com/vi/UCBI8NRBZ9A/hqdefault.jpg"));

  const shortYt = parseVideoUrl("https://youtu.be/dQw4w9WgXcQ");
  assert.equal(shortYt?.videoId, "dQw4w9WgXcQ");

  const st = parseVideoUrl("https://streamable.com/abc123");
  assert.equal(st?.provider, "streamable");
  assert.equal(st?.videoId, "abc123");
});

test("upsertAiDisclosureBlock inserts and replaces AI disclosure cleanly without duplicating", () => {
  const doc = "[heading]Overview[/heading]\nGreat building kit.";
  const first = upsertAiDisclosureBlock(
    doc,
    {
      tier: "assisted",
      tools: "Gemini Nano Banana",
      details: "Tileable wood albedo upscaling",
      includesMediaTag: true,
    },
    "bbcode"
  );
  assert.ok(first.includes("[heading]AI Usage Disclosure[/heading]"));
  assert.ok(first.includes("AI-Assisted, AI Media"));
  assert.ok(first.includes("Gemini Nano Banana"));

  const updated = upsertAiDisclosureBlock(
    first,
    { tier: "none", tools: "", details: "", includesMediaTag: false },
    "bbcode"
  );
  assert.equal((updated.match(/\[heading\]AI Usage Disclosure\[\/heading\]/g) || []).length, 1);
  assert.ok(updated.includes("No generative AI"));

  assert.equal(mapNexusCategoryToCurseForge("Buildings"), "Building & Decoration");
  assert.equal(mapNexusCategoryToCurseForge("Visuals and Graphics"), "Visuals & Cosmetics");
});

test("computeLineDiff reports added and removed lines accurately", () => {
  const diff = computeLineDiff("Line A\nLine B\nLine C", "Line A\nLine B2\nLine C\nLine D");
  assert.equal(diff.added, 2);
  assert.equal(diff.removed, 1);
  assert.ok(diff.lines.some((l) => l.kind === "del" && l.text === "Line B"));
  assert.ok(diff.lines.some((l) => l.kind === "add" && l.text === "Line D"));
});

test("analyzeCrashAttribution parses Unreal game assets and computes ranked certainty bars", () => {
  const fakeReport = {
    sourcePath: "C:/crashes/crash.dmp",
    severity: "critical",
    category: "Unreal Asset Serialization",
    headline: "ObjectSerializationError in DA_Mount_Farmstead_CowZombie",
    whatWentWrong: "Asset failed to deserialize.",
    whereItHappened: "AsyncLoading2.cpp:2665",
    serialization: {
      package: "/Game/Mods/Mounts/Gameplay/Mounts/Farmstead/FarmsteadVariants/DA_Mount_Farmstead_CowZombie",
      className: "BP_Mount_Farmstead_CowZombie_C",
      expected: 214,
      actual: 173,
      message: "ObjectSerializationError: /Game/Mods/Mounts/Gameplay/Mounts/Farmstead/FarmsteadVariants/DA_Mount_Farmstead_CowZombie",
    },
    brief: {
      dumpFile: "crash.dmp",
      threadId: 125392,
      threadRole: "async loader",
      exceptionHex: "0x00004000",
      modDllFrames: "zero frames in JBM main.dll",
      fatalErrorBlock: "ObjectSerializationError: /Game/Mods/Mounts/Gameplay/Mounts/Farmstead/FarmsteadVariants/DA_Mount_Farmstead_CowZombie - /Game/Content/Actors/BP_BaseMount",
      relatedPaks: {
        modName: "Mounts",
        folderDisplay: "RuneSchema\\mods\\Mounts\\paks\\",
        primaryPak: "Mounts_Farmstead_P",
        paks: ["Mounts_Farmstead_P"],
      },
    },
    matches: [],
    suspectMods: [],
    evidenceSources: [],
    suggestedFixes: [],
    callStackFrames: [],
    crashTimeline: [],
    loadedModDlls: [],
    rawExcerpt: "",
    redactedShareText: "",
    modlistAtCrash: [],
    isArchived: false,
  };

  const res = analyzeCrashAttribution(fakeReport);
  assert.ok(res.assets.length >= 2);
  assert.equal(res.assets[0].isPrimary, true);
  assert.equal(res.assets[0].assetName, "DA_Mount_Farmstead_CowZombie");
  assert.equal(res.assets[0].origin, "mod");
  assert.equal(res.assets[0].modNamespace, "Mounts");
  assert.equal(res.assets[0].ownerHint, "Mounts_Farmstead_P");

  assert.ok(res.sources.length >= 1);
  assert.equal(res.sources[0].name, "Mounts");
  assert.ok(res.sources[0].certainty >= 85);
  assert.equal(res.sources[0].confidenceLabel, "Very High");
});
