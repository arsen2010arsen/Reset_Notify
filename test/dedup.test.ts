import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { StateStore } from "../src/storage/state.js";
import type { ClassifiedAlert } from "../src/types.js";

function sampleAlert(overrides: Partial<ClassifiedAlert> = {}): ClassifiedAlert {
  return {
    isRelevant: true,
    product: "Claude",
    eventType: "unplanned_reset",
    eventKey: "claude-holiday-reset-2026-12",
    titleUk: "Святковий скид лімітів",
    statusUk: "Вже діє",
    summaryUk: "Одноразовий скид лімітів для всіх платних тарифів.",
    howToClaimUk: "Settings → Usage",
    author: "@ClaudeDevs",
    postUrl: "https://x.com/ClaudeDevs/status/12345",
    publishedAt: "2026-12-26T18:00:00.000Z",
    sourceId: "bsky:claudedevs",
    ...overrides,
  };
}

describe("StateStore (Cloudflare KV)", () => {
  it("persists seen items and deduplicates cross-source events within cooldown window", async () => {
    const store = new StateStore(env.STATE_KV);
    const nowMs = Date.parse("2026-12-26T20:00:00.000Z");

    expect(await store.loadSeenItems()).toEqual([]);
    await store.saveSeenItems(["id:1", "id:2"]);
    expect(await store.loadSeenItems()).toEqual(["id:1", "id:2"]);

    const events = await store.loadSeenEvents(nowMs);
    const officialAlert = sampleAlert();

    expect(store.isDuplicateEvent(events, officialAlert, true, nowMs)).toBe(false);
    store.recordSentEvent(events, officialAlert, 48, nowMs);
    await store.saveSeenEvents(events);

    const reloaded = await store.loadSeenEvents(nowMs + 3600_000);
    // Exact eventKey is deduplicated
    expect(store.isDuplicateEvent(reloaded, officialAlert, true, nowMs + 3600_000)).toBe(
      true,
    );

    // Secondary news outlet with slightly different slug on same day is also deduplicated
    const newsVariant = sampleAlert({
      eventKey: "claude-christmas-free-reset-2026-12",
      sourceId: "gnews:claude",
      author: "MakeUseOf",
    });
    expect(
      store.isDuplicateEvent(reloaded, newsVariant, false, nowMs + 3600_000),
    ).toBe(true);

    // After 49 hours, event expires and is no longer considered duplicate
    const afterCooldown = await store.loadSeenEvents(nowMs + 49 * 3600_000);
    expect(
      store.isDuplicateEvent(afterCooldown, officialAlert, true, nowMs + 49 * 3600_000),
    ).toBe(false);
  });
});
