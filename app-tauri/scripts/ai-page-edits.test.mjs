import assert from "node:assert/strict";
import test from "node:test";
import { extractAiPageEdits, hasAnyAiPageEdits } from "../src/lib/aiPageEdits.ts";

test("extracts summary, Nexus BBCode, and CurseForge HTML direct-edit fences cleanly", () => {
  const reply = `Here is a cleaner layout for your mod page:

\`\`\`nexus-summary
Adds 39 snap-aligned timber building pieces, ladders, and fireplaces to RuneScape: Dragonwilds.
\`\`\`

\`\`\`bbcode
[center][size=5][b]Building Kit[/b][/size][/center]
[heading]Features[/heading]
[list]
[*]39 buildable pieces
[/list]
\`\`\`

\`\`\`html
<h2>Features</h2>
<ul><li>39 buildable pieces</li></ul>
\`\`\`
`;

  const edits = extractAiPageEdits(reply);
  assert.equal(hasAnyAiPageEdits(edits), true);
  assert.equal(
    edits.summary,
    "Adds 39 snap-aligned timber building pieces, ladders, and fireplaces to RuneScape: Dragonwilds."
  );
  assert.match(edits.nexusBbcode || "", /\[heading\]Features\[\/heading\]/);
  assert.match(edits.cfHtml || "", /<h2>Features<\/h2>/);
});

test("detects untagged BBCode or HTML blocks and ignores normal prose", () => {
  const plain = "Looks great! Consider adding a section about UE4SS requirements.";
  assert.equal(hasAnyAiPageEdits(extractAiPageEdits(plain)), false);

  const untagged = "Here you go:\n```\n[heading]Installation[/heading]\n[b]Drop ZIP into Sync.[/b]\n```";
  const parsed = extractAiPageEdits(untagged);
  assert.equal(hasAnyAiPageEdits(parsed), true);
  assert.match(parsed.nexusBbcode || "", /\[heading\]Installation\[\/heading\]/);
  assert.equal(parsed.cfHtml, null);
});
