import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { BLUESKY_MIRROR_SOURCES, STATUS_RSS_SOURCES } from "../src/config/sources.js";
import { buildEventKey, classifyItemWithGemini } from "../src/pipeline/classifier.js";
import { prefilterItem } from "../src/pipeline/prefilter.js";
import { runMonitorCycle } from "../src/pipeline/runner.js";
import { parseBlueskyFeed } from "../src/sources/bluesky.js";
import { parseRssXml } from "../src/sources/rss.js";
import { StateStore } from "../src/storage/state.js";
import type { ClassifiedAlert, RawItem } from "../src/types.js";

const nowMs = Date.parse("2026-12-27T02:00:00.000Z");

function post(rkey: string, text: string, createdAt: string, indexedAt = createdAt) {
  return {
    post: {
      uri: `at://did:plc:1/app.bsky.feed.post/${rkey}`,
      indexedAt,
      record: { createdAt, text },
    },
  };
}

function geminiReply(body: unknown): Response {
  return Response.json({
    candidates: [{ content: { parts: [{ text: JSON.stringify(body) }] } }],
  });
}

describe("no lost announcements", () => {
  it("retries a post on the next cycle when Gemini is down, then sends it once for both mirrors", async () => {
    let geminiUp = false;
    let sent = 0;
    const text = "Plus reset got a bit stuck, but done now. Tomorrow there is another one.";
    const mockFetch: typeof fetch = async (input) => {
      const url = String(input);
      if (url.includes("thsottiaux-mirr") || url.includes("thsottiaux-bot")) {
        return Response.json({ feed: [post("lost-1", text, "2026-12-27T01:21:00.000Z")] });
      }
      if (url.includes("public.api.bsky.app")) return Response.json({ feed: [] });
      if (url.includes("status.")) return new Response("<rss></rss>");
      if (url.includes("generativelanguage")) {
        if (!geminiUp) return new Response("model not found", { status: 404 });
        return geminiReply({
          isRelevant: true,
          product: "Codex",
          eventType: "upcoming_special_reset",
          eventDate: "2026-12-28",
        });
      }
      sent++;
      return Response.json({ ok: true });
    };
    const testEnv: Env = {
      ...env,
      GEMINI_API_KEY: "k",
      TELEGRAM_BOT_TOKEN: "t",
      TELEGRAM_CHAT_ID: "1",
    };

    const down = await runMonitorCycle(testEnv, "fast", { fetchFn: mockFetch, nowMs });
    expect(down.alertsSent).toBe(0);
    expect(down.errors.join()).toContain("classifier");

    geminiUp = true;
    const up = await runMonitorCycle(testEnv, "fast", { fetchFn: mockFetch, nowMs: nowMs + 600_000 });
    expect(up.alertsSent).toBe(1);

    const again = await runMonitorCycle(testEnv, "fast", { fetchFn: mockFetch, nowMs: nowMs + 1200_000 });
    expect(again.newCount).toBe(0);
    expect(sent).toBe(1);
  });

  it("keeps resets on different days apart and merges the same one", () => {
    const published = "2026-12-27T01:21:00.000Z";
    const a = buildEventKey("Codex", "upcoming_special_reset", "2026-12-27", published);
    const b = buildEventKey("Codex", "upcoming_special_reset", "2026-12-28", published);
    expect(a).not.toBe(b);
    expect(buildEventKey("Codex", "upcoming_special_reset", "2026-12-28", published)).toBe(b);
    // Unusable dates fall back to the Kyiv publication date
    expect(buildEventKey("Codex", "unplanned_reset", "soon", "2026-12-26T23:30:00.000Z")).toBe(
      "codex-unplanned-reset-2026-12-27",
    );
  });

  it("keeps a promo deduplicated until it ends", () => {
    const store = new StateStore(env.STATE_KV);
    const events: Record<string, number> = {};
    const alert = {
      product: "Claude",
      eventType: "usage_boost",
      eventKey: "claude-usage-boost-2027-01-04",
      publishedAt: "2026-12-27T01:00:00.000Z",
    } as ClassifiedAlert;
    store.recordSentEvent(events, alert, 48, nowMs);
    expect(store.isDuplicateEvent(events, alert, true, Date.parse("2027-01-03T12:00:00Z"))).toBe(true);
  });

  it("accepts a post the mirror published late, but not ancient history", () => {
    const items = parseBlueskyFeed(
      {
        feed: [
          post("late", "Reset done", "2026-12-25T05:00:00.000Z", "2026-12-27T01:00:00.000Z"),
          post("old", "Reset done", "2026-12-20T05:00:00.000Z", "2026-12-27T01:00:00.000Z"),
        ],
      },
      BLUESKY_MIRROR_SOURCES[0],
      24,
      nowMs,
    );
    expect(items.map((i) => i.id)).toEqual(["bsky:claudedevs:late"]);
  });

  it("lets casual official wording reach the classifier", () => {
    const phrases = [
      "We've restored everyone's limits to 100%.",
      "Your limits are back to full. Enjoy!",
      "We've zeroed out all usage meters for Pro and Max.",
      "Limits are 50% higher for the next two weeks.",
      "We're 2x'ing limits for all paid ChatGPT plans this weekend",
      "we reset everyone, have fun",
      "Fresh tank for everyone. Go build.",
      "Pressed the button. Enjoy.",
    ];
    for (const text of phrases) {
      const item: RawItem = {
        id: "x",
        sourceId: "bsky:sama",
        sourceKind: "bluesky",
        productHint: "Codex",
        author: "@sama",
        text,
        url: "https://x.com/sama",
        publishedAt: "2026-12-27T01:00:00.000Z",
        highTrustOfficial: true,
      };
      expect(prefilterItem(item).passed, text).toBe(true);
    }
  });

  it("re-reads a status incident when its text is updated", () => {
    const xml = (body: string) =>
      `<rss><channel><item><title>Incident</title><link>https://status.claude.com/i/1</link><guid>g1</guid><pubDate>Sun, 27 Dec 2026 01:00:00 GMT</pubDate><description>${body}</description></item></channel></rss>`;
    const id = (body: string) => parseRssXml(xml(body), STATUS_RSS_SOURCES[0], 24, nowMs)[0].id;
    expect(id("Investigating")).not.toBe(id("Resolved. We have reset usage limits."));
  });
});

describe("lead accounts", () => {
  it("sends a riddle without any limit word to the classifier", () => {
    const items = parseBlueskyFeed(
      { feed: [post("r1", "At 4pm PST today, something was pressed.", "2026-12-27T01:00:00.000Z")] },
      BLUESKY_MIRROR_SOURCES.find((s) => s.id === "bsky:thsottiaux-eurosky")!,
      24,
      nowMs,
    );
    expect(prefilterItem(items[0]).passed).toBe(true);
  });
});

describe("malformed model answers", () => {
  const item = {
    id: "m1",
    sourceId: "bsky:thsottiaux",
    sourceKind: "bluesky" as const,
    productHint: "Codex" as const,
    author: "@thsottiaux",
    text: "At 4pm PST today, something was pressed.",
    url: "https://x.com/thsottiaux",
    publishedAt: "2026-12-28T00:04:00.000Z",
    highTrustOfficial: true,
  };
  const reply = (answer: object) =>
    new Response(
      JSON.stringify({ candidates: [{ content: { parts: [{ text: JSON.stringify(answer) }] } }] }),
    );
  const broken = { isRelevant: true, product: "Codex", eventType: "unplanned_reset", titleUk: "x".repeat(140) };

  it("asks again and uses the well-formed second answer", async () => {
    const answers = [broken, { ...broken, titleUk: "Скид лімітів Codex", statusUk: "Вже діє", summaryUk: "Кнопку натиснуто." }];
    let calls = 0;
    const alert = await classifyItemWithGemini(item, "k", "m", async () => reply(answers[calls++]));
    expect(calls).toBe(2);
    expect(alert?.summaryUk).toBe("Кнопку натиснуто.");
  });

  it("replaces an overlong title when both answers are broken", async () => {
    const alert = await classifyItemWithGemini(item, "k", "m", async () => reply(broken));
    expect(alert?.titleUk).toBe("Позаплановий скид лімітів");
    expect(alert?.statusUk).toBe("Вже діє");
  });
});
