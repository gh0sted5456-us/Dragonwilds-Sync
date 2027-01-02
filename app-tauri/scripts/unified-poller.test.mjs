import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  formatPollAge,
  getPollChannelsSnapshot,
  registerPollHandler,
  runPollChannel,
  updatePollChannel,
} from "../src/lib/unifiedPoller.ts";

describe("unifiedPoller", () => {
  it("tracks channel state, cooldown on HTTP 429, and minimum intervals", async () => {
    let calls = 0;
    const unreg = registerPollHandler("youtube", async () => {
      calls++;
      updatePollChannel("youtube", { summary: `Run #${calls}` });
    });

    const first = await runPollChannel("youtube", false);
    assert.equal(first, true);
    assert.equal(calls, 1);
    assert.equal(getPollChannelsSnapshot().youtube.status, "ok");

    // Non-forced call immediately after should respect minimum interval
    const skipped = await runPollChannel("youtube", false);
    assert.equal(skipped, false);
    assert.equal(calls, 1);

    // Forced call runs immediately
    const forced = await runPollChannel("youtube", true);
    assert.equal(forced, true);
    assert.equal(calls, 2);
    unreg();

    // Rate-limit 429 error sets status to cooldown
    const unregErr = registerPollHandler("boards", async () => {
      throw new Error("HTTP 429 Too Many Requests");
    });
    const ok = await runPollChannel("boards", true);
    assert.equal(ok, false);
    assert.equal(getPollChannelsSnapshot().boards.status, "cooldown");
    unregErr();
  });

  it("formats poll ages cleanly", () => {
    assert.equal(formatPollAge(null), "Not checked");
    assert.equal(formatPollAge(Date.now() - 5_000), "Just now");
    assert.equal(formatPollAge(Date.now() - 5 * 60_000), "5m ago");
    assert.equal(formatPollAge(Date.now() - 2 * 60 * 60_000), "2h ago");
  });
});
