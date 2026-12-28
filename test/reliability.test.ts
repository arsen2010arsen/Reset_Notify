import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { BLUESKY_MIRROR_SOURCES, STATUS_RSS_SOURCES } from "../src/config/sources.js";
import { buildEventKey, classifyItemWithGemini } from "../src/pipeline/classifier.js";
import { trackSourceHealth } from "../src/pipeline/health.js";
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

describe("mirror feed edge cases", () => {
  const lead = BLUESKY_MIRROR_SOURCES.find((s) => s.id === "bsky:claudedevs")!;
  const entry = (rkey: string, record: object, extra: object = {}, postExtra: object = {}) => ({
    ...extra,
    post: {
      uri: `at://did:plc:x/app.bsky.feed.post/${rkey}`,
      indexedAt: "2026-12-27T01:00:00.000Z",
      record: { createdAt: "2026-12-27T01:00:00.000Z", ...record },
      ...postExtra,
    },
  });
  const parse = (e: object) => parseBlueskyFeed({ feed: [e] }, lead, 24, nowMs)[0];

  it("does not trust a repost of someone else", () => {
    const item = parse(entry("a", { text: "I reset my limits" }, { reason: {} }, { author: { handle: "random.bsky.social" } }));
    expect(item.highTrustOfficial).toBe(false);
    expect(item.classifyAll).toBeFalsy();
    expect(item.text.startsWith("Repost of @random.bsky.social:")).toBe(true);
  });

  it("keeps the parent of a reply apart from the post text", () => {
    const item = parse(entry("b", { text: "Done." }, { reply: { parent: { record: { text: "Reset us please" } } } }));
    expect(item.text).toBe("Done.");
    expect(item.replyTo).toBe("Reset us please");
  });

  it("reads a quote that comes with media", () => {
    const item = parse(entry("c", { text: "This." }, {}, { embed: { record: { record: { value: { text: "Limits reset" } } } } }));
    expect(item.text).toContain("Quoted: Limits reset");
  });

  it("links to the mirror post when the only tweet link is someone else's", () => {
    const item = parse(entry("d", { text: "look https://x.com/other/status/1" }));
    expect(item.url).toBe(`https://bsky.app/profile/${lead.handle}/post/d`);
  });

  it("ignores a non-tweet link and clips long fields from the model", async () => {
    const answer = {
      isRelevant: true, product: "Claude", eventType: "unplanned_reset", titleUk: "Скид лімітів",
      statusUk: "Вже діє", summaryUk: "а".repeat(5000), originalPostUrl: "https://evil.example/claim",
    };
    const alert = await classifyItemWithGemini(
      { id: "n", sourceId: "bing:claude", sourceKind: "rss", author: "News", text: "Claude reset", url: "https://news.example/a", publishedAt: "2026-12-27T01:00:00.000Z", highTrustOfficial: false },
      "k",
      "m",
      async () => new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: JSON.stringify(answer) }] } }] })),
    );
    expect(alert?.postUrl).toBe("https://news.example/a");
    expect(alert?.summaryUk.length).toBe(400);
  });
});

describe("broken source notices", () => {
  const failing = { sourceId: "bsky:claudedevs", kind: "bluesky" as const, ok: false, fetched: 0, error: "HTTP 502", checkedAt: "" };
  const working = { ...failing, ok: true, error: undefined, latestPostAt: "2026-12-27T01:00:00.000Z" };
  const step = (prev: ReturnType<typeof trackSourceHealth> | null, current: typeof failing | typeof working, minutes: number) =>
    trackSourceHealth(
      Object.fromEntries((prev?.sources ?? []).map((s) => [s.sourceId, s])),
      [current],
      nowMs + minutes * 60_000,
    );

  it("speaks once after an hour of failures and again on recovery", () => {
    const start = step(null, failing, 0);
    const half = step(start, failing, 30);
    const hour = step(half, failing, 60);
    const later = step(hour, failing, 70);
    const back = step(later, working, 80);
    expect([start.notice, half.notice, later.notice]).toEqual([null, null, null]);
    expect(hour.notice).toContain("bsky:claudedevs");
    expect(back.notice).toContain("Знову працюють");
    expect(step(back, working, 90).notice).toBeNull();
  });

  it("stays quiet about a short glitch", () => {
    const glitch = step(null, failing, 0);
    expect(step(glitch, working, 10).notice).toBeNull();
  });

  it("reports a mirror that stopped copying, but not a quiet tracker", () => {
    const old = { ...working, latestPostAt: "2026-12-10T00:00:00.000Z" };
    const first = step(null, old, 0);
    expect(first.notice).toContain("7 днів");
    expect(step(first, old, 10).notice).toBeNull();
    expect(step(null, { ...old, sourceId: "tracker:claude-reset" }, 0).notice).toBeNull();
  });

  it("sends the notice to the admin only, and retries if Telegram refuses", async () => {
    await env.STATE_KV.put("meta:status", JSON.stringify({ totalAlertsSent: 0, recentAlerts: [], sources: {} }));
    let telegramUp = false;
    const messages: Array<{ chat_id: string; text: string }> = [];
    const mockFetch: typeof fetch = async (input, init) => {
      const url = String(input);
      if (url.includes("claudedevs")) return new Response("boom", { status: 502 });
      if (url.includes("public.api.bsky.app")) return Response.json({ feed: [] });
      if (url.includes("status.")) return new Response("<rss></rss>");
      if (!telegramUp) return new Response("oops", { status: 500 });
      messages.push(JSON.parse(String(init?.body)));
      return Response.json({ ok: true });
    };
    const testEnv: Env = { ...env, TELEGRAM_BOT_TOKEN: "t", TELEGRAM_CHAT_ID: "42" };
    const run = (minutes: number) =>
      runMonitorCycle(testEnv, "fast", { fetchFn: mockFetch, nowMs: nowMs + minutes * 60_000 });

    await run(0);
    await run(60);
    expect(messages).toHaveLength(0);
    telegramUp = true;
    await run(70);
    await run(80);
    expect(messages).toHaveLength(1);
    expect(messages[0].chat_id).toBe("42");
    expect(messages[0].text).toContain("bsky:claudedevs");
  });
});

describe("backup tracker", () => {
  it("takes reset notices for the three products and nothing else", () => {
    const cfg = BLUESKY_MIRROR_SOURCES.find((s) => s.id === "tracker:limitdigest")!;
    const at = "2026-12-27T01:00:00.000Z";
    const texts = [
      "Gemini limits reset (Dec 28, 4:11 PM EST) Source: @_mohansolo on X",
      "Codex and ChatGPT limits reset (Dec 27, 7:04 PM EST) Source: @thsottiaux on X",
      "windsurf limits reset (Dec 25, 12:03 PM EST) Christmas usage reset",
      "Claude banked reset granted (Nov 10, 4:59 PM EST)",
      "Holding both Claude resets? The Nov 10 full reset refills every model",
      "Claude Opus 5.6 is half the API price of GPT-6.3 Astra",
    ];
    const items = parseBlueskyFeed({ feed: texts.map((t, i) => post(`l${i}`, t, at)) }, cfg, 24, nowMs);
    expect(items.map((i) => i.text.slice(0, 6))).toEqual(["Gemini", "Codex ", "Claude"]);
  });
});
