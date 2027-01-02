import test from "node:test";
import assert from "node:assert/strict";
import {
  decodeHtmlEntities,
  parseRichMarkup,
  sanitizeColor,
  sanitizeUrl,
  stripRichMarkup,
} from "../src/lib/richMarkup.ts";

test("parses Nexus BBCode [heading], [list][*]...[/*], inline styles, and auto-links without leaking tags", () => {
  const raw = [
    "[heading]Change Log[/heading]",
    "[b]V1 (December 29):[/b] initial release",
    "",
    "[heading]Features[/heading]",
    "[list]",
    "[*]Allows the player to cancel animations by dodging, jumping, or switching weapons.[/*]",
    "[*]Opens the door to potential DPS exploits (https://www.youtube.com/watch?v=UCBI8NRBZ9A&t=33s).[/*]",
    "[/list]",
  ].join("\n");

  const ast = parseRichMarkup(raw);
  const headings = ast.filter((n) => n.type === "heading");
  assert.equal(headings.length, 2);
  assert.equal(headings[0].children[0].type, "text");
  assert.equal(headings[0].children[0].text, "Change Log");

  const lists = ast.filter((n) => n.type === "list");
  assert.equal(lists.length, 1);
  assert.equal(lists[0].ordered, false);
  assert.equal(lists[0].items.length, 2);

  // Verify no raw [heading] or [/*] leaked into plain text or AST
  const plain = stripRichMarkup(raw);
  assert.ok(!plain.includes("[heading]"));
  assert.ok(!plain.includes("[/heading]"));
  assert.ok(!plain.includes("[/*]"));
  assert.ok(!plain.includes("[*]"));
  assert.ok(plain.includes("Change Log"));
  assert.ok(plain.includes("Allows the player to cancel animations"));

  // Verify trailing punctuation `).` was NOT absorbed into the auto-linked YouTube URL
  const secondItem = lists[0].items[1];
  const linkNode = secondItem.find((n) => n.type === "link");
  assert.ok(linkNode && linkNode.type === "link");
  assert.equal(linkNode.href, "https://www.youtube.com/watch?v=UCBI8NRBZ9A&t=33s");
});

test("parses CurseForge HTML descriptions with headings, lists, links, images, spoilers, tables, and YouTube embeds", () => {
  const html = `
    <h2>Installation</h2>
    <p>Install <strong>RuneSchema</strong> &amp; drop into <code>RuneSchema/mods/</code>.</p>
    <ol>
      <li>Download from <a href="https://www.curseforge.com/runescape-dragonwilds">CurseForge</a></li>
      <li>Launch game</li>
    </ol>
    <details><summary>Changelog</summary><p>Fixed <em>textures</em> &mdash; v1.2</p></details>
    <table><thead><tr><th>Tier</th><th>Required</th></tr></thead><tbody><tr><td>Oak</td><td>Yes</td></tr></tbody></table>
    <iframe src="https://www.youtube.com/embed/UCBI8NRBZ9A"></iframe>
  `;

  const ast = parseRichMarkup(html);
  assert.ok(ast.some((n) => n.type === "heading" && n.level === 2));
  const ol = ast.find((n) => n.type === "list");
  assert.ok(ol && ol.type === "list" && ol.ordered === true && ol.items.length === 2);
  const spoiler = ast.find((n) => n.type === "spoiler");
  assert.ok(spoiler && spoiler.type === "spoiler" && spoiler.title === "Changelog");
  const table = ast.find((n) => n.type === "table");
  assert.ok(table && table.type === "table" && table.rows.length === 2);
  const yt = ast.find((n) => n.type === "youtube");
  assert.ok(yt && yt.type === "youtube" && yt.videoId === "UCBI8NRBZ9A");
});

test("parses nested BBCode tags (url wrapping bold/img, spoiler, quote, code, color, size)", () => {
  const raw = [
    '[url=https://example.com/mod][b]Download Here[/b][/url]',
    '[quote="Jonesing4Space"]Use [color=#22c55e]green[/color] & [size=5]big[/size] text[/quote]',
    '[spoiler=Load Order]Put [b]Core[/b] first[/spoiler]',
    '[code][b]not bold inside code[/b][/code]',
    '[img width=400]https://example.com/pic.png[/img]',
  ].join("\n");

  const ast = parseRichMarkup(raw);
  const p0 = ast[0];
  assert.equal(p0.type, "paragraph");
  const link = p0.children.find((n) => n.type === "link");
  assert.ok(link && link.type === "link" && link.href === "https://example.com/mod");
  assert.equal(link.children[0].type, "bold");

  const quote = ast.find((n) => n.type === "quote");
  assert.ok(quote && quote.type === "quote" && quote.author === "Jonesing4Space");

  const spoiler = ast.find((n) => n.type === "spoiler");
  assert.ok(spoiler && spoiler.type === "spoiler" && spoiler.title === "Load Order");

  const code = ast.find((n) => n.type === "codeBlock");
  assert.ok(code && code.type === "codeBlock" && code.text === "[b]not bold inside code[/b]");

  const imgP = ast.find(
    (n) => n.type === "paragraph" && n.children.some((c) => c.type === "image")
  );
  assert.ok(imgP);
});

test("blocks XSS payloads, javascript: links, script/style bodies, and unreadable black text", () => {
  const hostile = `
    <script>alert('xss')</script>
    <style>body { display: none; }</style>
    <a href="javascript:alert(1)">Click me</a>
    [url=javascript:evil()]Bad BBCode[/url]
    <img src="javascript:alert(2)" onerror="alert(3)" />
    <p>Safe text &#8212; &ldquo;kept&rdquo;</p>
  `;
  const ast = parseRichMarkup(hostile);
  const plain = stripRichMarkup(hostile);
  assert.ok(!plain.includes("alert("));
  assert.ok(!plain.includes("display: none"));
  assert.ok(plain.includes("Safe text — “kept”"));
  assert.equal(sanitizeUrl("javascript:alert(1)"), null);
  assert.equal(sanitizeUrl("data:text/html,<script>"), null);
  assert.equal(sanitizeUrl("https://www.nexusmods.com/runescapedragonwilds/mods/1"), "https://www.nexusmods.com/runescapedragonwilds/mods/1");
  assert.equal(sanitizeColor("#000000"), null);
  assert.equal(sanitizeColor("#f59e0b"), "#f59e0b");
  assert.equal(decodeHtmlEntities("A &amp; B &#x27;C&#39;"), "A & B 'C'");
});

test("does not emit blank bullets for Nexus <br /> separators or empty list items", () => {
  const nexusList = [
    "[b]What changes in 1.0.1[/b]<br />",
    "[list]<br />",
    "[*]Ash, Oak, Willow and Yew plots can be placed and tended indoors.[/*]<br />",
    "[*]Plots no longer need positive stability from a nearby wall.[/*]<br />",
    "[*]You can adjust height and rotation.[/*]<br />",
    "[*]Recipes, unlocks, models and plot names stay the same.[/*]<br />",
    "[/list]",
  ].join("\n");

  const ast = parseRichMarkup(nexusList);
  const lists = ast.filter((n) => n.type === "list");
  assert.equal(lists.length, 1);
  assert.equal(lists[0].items.length, 4);

  // Also test HTML <ul> with <br /> separators and empty <li> tags
  const messyHtml = `<ul><br /><li>First</li><br /><li> </li><li><br /></li><li>&nbsp;</li><li>Second</li><br /></ul>`;
  const htmlAst = parseRichMarkup(messyHtml);
  const htmlLists = htmlAst.filter((n) => n.type === "list");
  assert.equal(htmlLists.length, 1);
  assert.equal(htmlLists[0].items.length, 2);

  // Empty list produces zero list blocks
  const emptyListAst = parseRichMarkup("[list]<br />\n[*][/*]<br />\n[/list]");
  assert.equal(emptyListAst.filter((n) => n.type === "list").length, 0);

  // Single <br />\n stays a single break inside one paragraph; double <br />\n<br />\n splits paragraphs
  const breaksAst = parseRichMarkup("Line A<br />\nLine B<br />\n<br />\nParagraph 2");
  const paras = breaksAst.filter((n) => n.type === "paragraph");
  assert.equal(paras.length, 2);
  assert.equal(paras[0].children.filter((c) => c.type === "br").length, 1);
});
