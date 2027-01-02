import assert from "node:assert/strict";
import test from "node:test";
import {
  applyPageTemplate,
  bbcodeToHtml,
  bbcodeToMarkdown,
  bbcodeToVisualHtml,
  buildTemplateVarsFromManifest,
  BUILTIN_PAGE_TEMPLATES,
  cleanNexusLineBreaks,
  cloneModAppearance,
  computePlatformParity,
  formatGallerySnippet,
  formatSingleImageSnippet,
  htmlToBbcode,
  lintModPageMarkup,
  remapGalleryImageUrls,
} from "../src/lib/modPageTemplates.ts";

test("applies mod page templates with gallery and manifest metadata", () => {
  const gallery = [
    {
      id: "1",
      title: "Hearth Room",
      url: "https://staticdelivery.nexusmods.com/mods/7597/images/1234/1.jpg",
      thumbnailUrl: "https://staticdelivery.nexusmods.com/mods/7597/images/thumbnails/1234/1.jpg",
      largeThumbnailUrl: "https://staticdelivery.nexusmods.com/mods/7597/images/thumbnails/1234/1-lg.jpg",
    },
  ];
  const manifest = {
    schema: "Dragonwilds.Sync.Mod.v2",
    mod: {
      id: "NorthrendKit",
      name: "Northrend Building Kit",
      version: "0.4.0",
      author: "Jonesing4Space",
      summary: "Nordic timber pieces and carved floors.",
    },
    requires: [
      { name: "JonesysBuildingCore", minVersion: "1.2.0", url: "https://www.nexusmods.com/runescapedragonwilds/mods/100" },
    ],
    legal: {
      licenseName: "All Rights Reserved",
      permissions: {
        reupload: "denied",
        modify: "ask",
        assetUse: "denied",
        conversions: "denied",
        modpacks: "denied",
        collections: "allowed",
        serverSync: "allowed",
        commercial: "denied",
        creditRequired: true,
      },
      sharingExceptions: ["Private co-op / dedicated servers with friends (non-public)"],
      credits: [{ name: "Jonesing4Space", role: "3D & Textures" }],
    },
  };

  const vars = buildTemplateVarsFromManifest(manifest, gallery, "bbcode");
  const tpl = BUILTIN_PAGE_TEMPLATES[0];
  const rendered = applyPageTemplate(tpl.bodyTemplate, vars);

  assert.match(rendered, /Northrend Building Kit/);
  assert.match(rendered, /0\.4\.0/);
  assert.match(rendered, /\[img\]https:\/\/staticdelivery\.nexusmods\.com\/mods\/7597\/images\/1234\/1\.jpg\[\/img\]/);
  assert.match(rendered, /Hearth Room/);
  assert.match(rendered, /JonesysBuildingCore/);
  assert.match(rendered, /Private co-op \/ dedicated servers/);
  assert.doesNotMatch(rendered, /\{\{MOD_NAME\}\}|\{\{GALLERY\}\}|\{\{PERMISSIONS_TABLE\}\}/);
});

test("formats single gallery images and converts BBCode to Markdown and HTML", () => {
  const img = {
    id: "9",
    title: "Night Lighting",
    url: "https://staticdelivery.nexusmods.com/mods/7597/images/99/night.png",
    thumbnailUrl: "https://staticdelivery.nexusmods.com/mods/7597/images/thumbnails/99/night.png",
    largeThumbnailUrl: "https://staticdelivery.nexusmods.com/mods/7597/images/thumbnails/99/night-lg.png",
  };
  assert.equal(
    formatSingleImageSnippet(img, "bbcode", "full"),
    "[img]https://staticdelivery.nexusmods.com/mods/7597/images/99/night.png[/img]"
  );
  assert.equal(
    formatSingleImageSnippet(img, "bbcode", "thumbLink"),
    "[url=https://staticdelivery.nexusmods.com/mods/7597/images/99/night.png][img]https://staticdelivery.nexusmods.com/mods/7597/images/thumbnails/99/night-lg.png[/img][/url]"
  );
  assert.equal(
    formatGallerySnippet([img], "markdown"),
    "![Night Lighting](https://staticdelivery.nexusmods.com/mods/7597/images/99/night.png)"
  );

  const bb = "[heading]Features[/heading]\n[list]\n[*][b]Fast[/b] and [i]clean[/i]\n[*][url=https://example.com]Docs[/url]\n[/list]\n[img]https://staticdelivery.nexusmods.com/a.jpg[/img]";
  const md = bbcodeToMarkdown(bb);
  assert.match(md, /## Features/);
  assert.match(md, /- \*\*Fast\*\* and \*clean\*/);
  assert.match(md, /\[Docs\]\(https:\/\/example\.com\)/);
  assert.match(md, /!\[Screenshot\]\(https:\/\/staticdelivery\.nexusmods\.com\/a\.jpg\)/);

  const html = bbcodeToHtml(bb);
  assert.match(html, /<h2>Features<\/h2>/);
  assert.match(html, /<strong>Fast<\/strong>/);
  assert.match(html, /<a href="https:\/\/example\.com">Docs<\/a>/);
  assert.match(html, /<img src="https:\/\/staticdelivery\.nexusmods\.com\/a\.jpg"/);
});

test("converts CurseForge HTML cleanly back into Nexus BBCode", () => {
  const cfHtml = `
    <h2>Overview</h2>
    <p><strong>Northrend Kit</strong> adds <em>carved timber</em> pieces.</p>
    <ul>
      <li>Full snapping</li>
      <li><a href="https://example.com/docs">Docs</a></li>
    </ul>
    <p><img src="https://media.forgecdn.net/attachments/1.png" alt="Hall" /></p>
    <script>alert('bad')</script>
  `;
  const bb = htmlToBbcode(cfHtml);
  assert.match(bb, /\[heading\]Overview\[\/heading\]/);
  assert.match(bb, /\[b\]Northrend Kit\[\/b\] adds \[i\]carved timber\[\/i\]/);
  assert.match(bb, /\[list\]/);
  assert.match(bb, /\[\*\]Full snapping/);
  assert.match(bb, /\[url=https:\/\/example\.com\/docs\]Docs\[\/url\]/);
  assert.match(bb, /\[img\]https:\/\/media\.forgecdn\.net\/attachments\/1\.png\[\/img\]/);
  assert.doesNotMatch(bb, /alert\('bad'\)/);
});

test("computes platform parity and remaps gallery image URLs between Nexus and CurseForge", () => {
  const nxBb = "[heading]Overview[/heading]\n[b]Hello[/b]\n[img]https://staticdelivery.nexusmods.com/1.jpg[/img]";
  const cfFromNx = bbcodeToHtml(nxBb);

  const synced = computePlatformParity({
    hasNexus: true,
    hasCurseForge: false,
    nexusSummary: "A cool building kit",
    nexusBbcode: nxBb,
    cfHtml: cfFromNx,
    nexusImagesCount: 1,
    cfImagesCount: 0,
  });
  assert.equal(synced.descriptionStatus, "synced");
  assert.equal(synced.nexusUrlsInCfHtml, 1);

  const { updated, replacedCount } = remapGalleryImageUrls(
    cfFromNx,
    [{ id: "1", title: "Shot 1", url: "https://staticdelivery.nexusmods.com/1.jpg", thumbnailUrl: "", largeThumbnailUrl: "" }],
    [{ id: "cf1", title: "Shot 1", url: "https://media.forgecdn.net/1.jpg", thumbnailUrl: "", largeThumbnailUrl: "" }]
  );
  assert.equal(replacedCount, 1);
  assert.match(updated, /https:\/\/media\.forgecdn\.net\/1\.jpg/);
  assert.doesNotMatch(updated, /nexusmods\.com/);

  const fullParity = computePlatformParity({
    hasNexus: true,
    hasCurseForge: true,
    nexusSummary: "A cool building kit",
    nexusBbcode: nxBb,
    cfHtml: updated,
    nexusImagesCount: 1,
    cfImagesCount: 1,
  });
  assert.equal(fullParity.scorePct, 100);
  assert.equal(fullParity.nexusUrlsInCfHtml, 0);
});

test("lints Nexus BBCode and CurseForge HTML for unclosed tags and leftover placeholders", () => {
  const badBb = "[heading]Overview[/heading]\n[b]Unclosed bold\n{{GALLERY}}";
  const bbLint = lintModPageMarkup(badBb, "bbcode");
  assert.equal(bbLint.headings, 1);
  assert.ok(bbLint.issues.some((i) => /Unbalanced \[b\]/i.test(i.message)));
  assert.ok(bbLint.issues.some((i) => /Unfilled template placeholder/i.test(i.message)));

  const goodHtml = '<h2>Overview</h2><p><strong>Clean</strong></p><img src="https://media.forgecdn.net/1.png" />';
  const htmlLint = lintModPageMarkup(goodHtml, "html");
  assert.equal(htmlLint.headings, 1);
  assert.equal(htmlLint.images, 1);
  assert.equal(htmlLint.issues.length, 0);
});

test("cleans Nexus <br /> artifacts and round-trips [color] and [size] for 2-way editing", () => {
  const dirty = "[size=4][b]Description[/b][/size]\n<br />[size=3][color=#D4D4D8]Hello[/color][/size]\n<br />\n<br />";
  const cleaned = cleanNexusLineBreaks(dirty);
  assert.doesNotMatch(cleaned, /<br/i);
  assert.match(cleaned, /\[size=4\]\[b\]Description\[\/b\]\[\/size\]/);

  const visualHtml = bbcodeToVisualHtml(cleaned);
  assert.match(visualHtml, /color:#D4D4D8/i);
  assert.match(visualHtml, /font-size:18px/i);

  const backToBb = htmlToBbcode(visualHtml);
  assert.match(backToBb, /\[color=#D4D4D8\]Hello\[\/color\]/i);
  assert.match(backToBb, /\[b\]Description\[\/b\]/i);
});

test("clones page appearance between mods while swapping titles and optionally stripping source screenshots", () => {
  const src = `[center][size=5][color=#e2c18a][b]Northrend Kit[/b][/color][/size][/center]
[img]https://staticdelivery.nexusmods.com/mods/7597/images/1/banner.png[/img]
[heading]Features[/heading]
Northrend Kit includes snap-aligned walls.`;

  const layoutOnly = cloneModAppearance(src, "Northrend Kit", "Wintumber Decor", {
    stripImages: true,
  });
  assert.match(layoutOnly, /\[b\]Wintumber Decor\[\/b\]/);
  assert.match(layoutOnly, /Wintumber Decor includes snap-aligned walls/);
  assert.doesNotMatch(layoutOnly, /Northrend Kit/i);
  assert.doesNotMatch(layoutOnly, /\[img\]/);

  const withImages = cloneModAppearance(src, "Northrend Kit", "Wintumber Decor", {
    stripImages: false,
  });
  assert.match(withImages, /\[img\]https:\/\/staticdelivery\.nexusmods\.com\/mods\/7597\/images\/1\/banner\.png\[\/img\]/);
});
