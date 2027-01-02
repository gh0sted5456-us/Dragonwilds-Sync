import assert from "node:assert/strict";
import test from "node:test";
import {
  createAckRecord,
  groupBugsByMod,
  hasNewActivitySinceAck,
  isBugAcknowledged,
} from "../src/lib/bugTriage.ts";

test("acknowledging a bug hides it until a new reply or newer activity arrives", () => {
  const bug = {
    id: "bug-101",
    modV3Id: "mod-v3-643",
    modId: 643,
    modName: "Bigger Inventory - RuneSchema",
    title: "player does not lose items when dieing",
    description: "Items stay in inventory on death.",
    status: "new",
    priority: "medium",
    isPrivate: false,
    isLocked: false,
    reporter: "zolantris",
    replyCount: 2,
    createdAt: "2026-12-30T10:00:00Z",
    lastActivityAt: "2026-12-31T12:00:00Z",
  };

  const ackMap = { [bug.id]: createAckRecord(bug, 1735660000000) };

  // Unchanged bug stays acknowledged
  assert.equal(isBugAcknowledged(bug, ackMap), true);
  assert.equal(hasNewActivitySinceAck(bug, ackMap), false);

  // New reply resurfaces the bug immediately!
  const withReply = { ...bug, replyCount: 3, lastActivityAt: "2026-12-31T14:00:00Z" };
  assert.equal(isBugAcknowledged(withReply, ackMap), false);
  assert.equal(hasNewActivitySinceAck(withReply, ackMap), true);

  // Newer activity timestamp alone also resurfaces the bug
  const withNewerActivity = { ...bug, lastActivityAt: "2026-12-31T13:30:00Z" };
  assert.equal(isBugAcknowledged(withNewerActivity, ackMap), false);
  assert.equal(hasNewActivitySinceAck(withNewerActivity, ackMap), true);

  // A brand-new bug on the same mod is never acknowledged
  const brandNewBug = { ...bug, id: "bug-102", title: "new crash", replyCount: 0 };
  assert.equal(isBugAcknowledged(brandNewBug, ackMap), false);
  assert.equal(hasNewActivitySinceAck(brandNewBug, ackMap), false);
});

test("groupBugsByMod consolidates bugs per mod and sorts resurfaced/unacknowledged groups first", () => {
  const bugs = [
    {
      id: "b-dye-1",
      modV3Id: "v3-dye",
      modId: 702,
      modName: "Colorful Dye",
      title: "KNOWN BUGS",
      description: "",
      status: "new",
      priority: "low",
      isPrivate: false,
      isLocked: false,
      reporter: "jonesing4space",
      replyCount: 0,
      createdAt: "2026-12-20T10:00:00Z",
      lastActivityAt: "2026-12-20T10:00:00Z",
    },
    {
      id: "b-dye-2",
      modV3Id: "v3-dye",
      modId: 702,
      modName: "Colorful Dye",
      title: "KNOWN BUGS 2",
      description: "",
      status: "new",
      priority: "low",
      isPrivate: false,
      isLocked: false,
      reporter: "jonesing4space",
      replyCount: 0,
      createdAt: "2026-12-21T10:00:00Z",
      lastActivityAt: "2026-12-21T10:00:00Z",
    },
    {
      id: "b-res-1",
      modV3Id: "v3-res",
      modId: 900,
      modName: "More Extended Resources",
      title: "Not working",
      description: "",
      status: "needs_more_info",
      priority: "medium",
      isPrivate: false,
      isLocked: false,
      reporter: "0artenos0",
      replyCount: 4,
      createdAt: "2026-12-28T10:00:00Z",
      lastActivityAt: "2026-12-31T15:00:00Z",
    },
  ];

  // Acknowledge both Colorful Dye bugs, and acknowledge More Extended Resources at replyCount 3 (so reply 4 resurfaces it!)
  const ackMap = {
    "b-dye-1": createAckRecord(bugs[0]),
    "b-dye-2": createAckRecord(bugs[1]),
    "b-res-1": createAckRecord({
      ...bugs[2],
      replyCount: 3,
      lastActivityAt: "2026-12-30T10:00:00Z",
    }),
  };

  const groups = groupBugsByMod(bugs, ackMap);
  assert.equal(groups.length, 2);
  // Resurfaced group sorts first
  assert.equal(groups[0].modName, "More Extended Resources");
  assert.equal(groups[0].unacknowledgedBugs.length, 1);
  assert.equal(groups[0].newReplyCount, 1);
  // Fully acknowledged Colorful Dye group consolidates 2 bugs and sorts second
  assert.equal(groups[1].modName, "Colorful Dye");
  assert.equal(groups[1].bugs.length, 2);
  assert.equal(groups[1].unacknowledgedBugs.length, 0);
  assert.equal(groups[1].acknowledgedBugs.length, 2);
});
