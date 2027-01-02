import test from "node:test";
import assert from "node:assert/strict";
import {
  createRevisionState,
  pushRevision,
  undoRevision,
  redoRevision,
} from "../src/lib/editorHistory.ts";

test("coalesces rapid typing bursts and supports full undo/redo cycles", () => {
  let hist = createRevisionState();
  // User starts typing from "" -> "H" -> "He" -> "Hel" within 200ms
  hist = pushRevision(hist, { bb: "" }, "Typing", { coalesce: true, now: 1000 });
  hist = pushRevision(hist, { bb: "H" }, "Typing", { coalesce: true, now: 1100 });
  hist = pushRevision(hist, { bb: "He" }, "Typing", { coalesce: true, now: 1200 });
  assert.equal(hist.past.length, 1);
  assert.equal(hist.past[0].snapshot.bb, "");

  // Pause > 650ms then apply Bold formatting (non-coalesced)
  hist = pushRevision(hist, { bb: "Hello" }, "Bold", { coalesce: false, now: 2200 });
  assert.equal(hist.past.length, 2);

  // Ctrl+Z undoes Bold -> back to "Hello"
  const u1 = undoRevision(hist, { bb: "[b]Hello[/b]" }, 2500);
  hist = u1.state;
  assert.equal(u1.restored?.snapshot.bb, "Hello");
  assert.equal(hist.future.length, 1);

  // Second Ctrl+Z undoes typing -> back to ""
  const u2 = undoRevision(hist, { bb: "Hello" }, 2600);
  hist = u2.state;
  assert.equal(u2.restored?.snapshot.bb, "");
  assert.equal(hist.future.length, 2);

  // Ctrl+Y redoes typing -> "Hello"
  const r1 = redoRevision(hist, { bb: "" }, 2700);
  hist = r1.state;
  assert.equal(r1.restored?.snapshot.bb, "Hello");

  // Ctrl+Y redoes Bold -> "[b]Hello[/b]"
  const r2 = redoRevision(hist, { bb: "Hello" }, 2800);
  hist = r2.state;
  assert.equal(r2.restored?.snapshot.bb, "[b]Hello[/b]");
  assert.equal(hist.future.length, 0);

  // New edit after undo clears redo stack
  const u3 = undoRevision(hist, { bb: "[b]Hello[/b]" }, 2900);
  hist = pushRevision(u3.state, { bb: "Hello" }, "Insert image", { now: 3000 });
  assert.equal(hist.future.length, 0);
});
