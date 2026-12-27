import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { runMonitorCycle } from "../src/pipeline/runner.js";
import { StateStore } from "../src/storage/state.js";

describe("runMonitorCycle integration", () => {
  it("fetches, filters, classifies via Gemini, deduplicates across sources, and sends one Telegram alert", async () => {
    const sentMessages: Array<{ chat_id: string; text: string }> = [];
    const nowIso = "2026-12-26T22:00:00.000Z";
    const nowMs = Date.parse(nowIso);

    const mockFetch: typeof fetch = async (input, init) => {
      const url = typeof input === "string" ? input : input.toString();

      // Bluesky mirrors
      if (url.includes("public.api.bsky.app")) {
        if (url.includes("claudedevs-mirr.selfhosted.social")) {
          return Response.json({
            feed: [
              {
                post: {
                  uri: "at://did:plc:1/app.bsky.feed.post/holiday1",
                  record: {
                    createdAt: "2026-12-26T21:00:00.000Z",
                    text: "Happy holidays! We've reset everyone's 5-hour and weekly rate limits + 2x usage until Jan 3. https://x.com/ClaudeDevs/status/777777",
                  },
                },
              },
            ],
          });
        }
        return Response.json({ feed: [] });
      }

      // Status & general tech RSS
      if (
        url.includes("status.claude.com") ||
        url.includes("status.openai.com") ||
        url.includes("9to5google.com") ||
        url.includes("testingcatalog.com") ||
        url.includes("techcrunch.com") ||
        url.includes("xda-developers.com")
      ) {
        return new Response("<rss><channel></channel></rss>", { status: 200 });
      }

      // Bing News RSS (reports the exact same Claude holiday reset!)
      if (url.includes("bing.com/news/search")) {
        if (url.includes("Claude")) {
          return new Response(
            `<rss><channel><item>
              <title>Anthropic gives Claude users a free holiday limit reset and 2x usage</title>
              <link>https://www.bing.com/news/apiclick.aspx?ref=FexRss&amp;url=https%3A%2F%2Fnotebookcheck.net%2Fclaude-reset</link>
              <pubDate>Sat, 26 Dec 2026 21:30:00 GMT</pubDate>
              <News:Source>Notebookcheck</News:Source>
            </item></channel></rss>`,
            { status: 200 },
          );
        }
        return new Response("<rss><channel></channel></rss>", { status: 200 });
      }

      // Gemini Search & Classifier
      if (url.includes("generativelanguage.googleapis.com")) {
        const body = JSON.parse(String(init?.body ?? "{}")) as {
          tools?: unknown[];
        };
        if (body.tools) {
          // Search grounding call returns empty
          return Response.json({
            candidates: [{ content: { parts: [{ text: "[]" }] } }],
          });
        }
        // Classifier call
        return Response.json({
          candidates: [
            {
              content: {
                parts: [
                  {
                    text: JSON.stringify({
                      isRelevant: true,
                      product: "Claude",
                      eventType: "unplanned_reset",
                      eventKey: "claude-holiday-reset-2026-12",
                      titleUk: "Святковий скид лімітів + 2x",
                      statusUk: "Вже діє до 3 січ",
                      summaryUk:
                        "Скинуто 5-годинні й тижневі ліміти та увімкнено 2x ліміт використання.",
                      howToClaimUk: "Settings → Usage",
                      author: "@ClaudeDevs",
                      originalPostUrl: "https://x.com/ClaudeDevs/status/777777",
                    }),
                  },
                ],
              },
            },
          ],
        });
      }

      // Telegram sendMessage
      if (url.includes("api.telegram.org")) {
        const body = JSON.parse(String(init?.body ?? "{}")) as {
          chat_id: string;
          text: string;
        };
        sentMessages.push(body);
        return Response.json({ ok: true, result: { message_id: 1 } });
      }

      return new Response("Not Found", { status: 404 });
    };

    const testEnv: Env = {
      ...env,
      GEMINI_API_KEY: "test-gemini-key",
      TELEGRAM_BOT_TOKEN: "test-bot-token",
      TELEGRAM_CHAT_ID: "123456789",
    };

    const summary = await runMonitorCycle(testEnv, "all", {
      fetchFn: mockFetch,
      nowMs,
    });

    expect(summary.errors).toEqual([]);
    expect(summary.fetchedCount).toBe(2);
    expect(summary.alertsSent).toBe(1);
    expect(summary.skippedDuplicateEvents).toBe(1);

    expect(sentMessages).toHaveLength(1);
    expect(sentMessages[0].chat_id).toBe("123456789");
    expect(sentMessages[0].text).toContain("Claude — Святковий скид лімітів + 2x");
    expect(sentMessages[0].text).toContain("https://x.com/ClaudeDevs/status/777777");

    // Second run with same inputs should skip all seen items and send 0 messages
    const secondRun = await runMonitorCycle(testEnv, "all", {
      fetchFn: mockFetch,
      nowMs: nowMs + 60_000,
    });
    expect(secondRun.newCount).toBe(0);
    expect(secondRun.alertsSent).toBe(0);
    expect(sentMessages).toHaveLength(1);
  });

  it("retries alert on next cycle if Telegram sendMessage fails transiently", async () => {
    let telegramAttempts = 0;
    const nowMs = Date.parse("2026-12-26T23:00:00.000Z");

    const mockFetch: typeof fetch = async (input) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.includes("claudedevs-mirr.selfhosted.social")) {
        return Response.json({
          feed: [
            {
              post: {
                uri: "at://did:plc:1/app.bsky.feed.post/retry-case-1",
                record: {
                  createdAt: "2026-12-26T22:30:00.000Z",
                  text: "We've reset everyone's rate limits! https://x.com/ClaudeDevs/status/888888",
                },
              },
            },
          ],
        });
      }
      if (url.includes("public.api.bsky.app")) {
        return Response.json({ feed: [] });
      }
      if (url.includes("status.claude.com") || url.includes("status.openai.com")) {
        return new Response("<rss><channel></channel></rss>", { status: 200 });
      }
      if (url.includes("api.telegram.org")) {
        telegramAttempts++;
        if (telegramAttempts === 1) {
          return new Response("Bad Gateway", { status: 502 });
        }
        return Response.json({ ok: true, result: { message_id: 2 } });
      }
      return new Response("Not Found", { status: 404 });
    };

    const testEnv: Env = {
      ...env,
      GEMINI_API_KEY: undefined,
      TELEGRAM_BOT_TOKEN: "test-bot-token",
      TELEGRAM_CHAT_ID: "123456789",
    };

    // First attempt: Telegram 502 -> alert NOT marked sent
    const first = await runMonitorCycle(testEnv, "fast", { fetchFn: mockFetch, nowMs });
    expect(first.alertsSent).toBe(0);
    expect(first.errors.length).toBeGreaterThan(0);

    // Second attempt: Telegram 200 -> alert retried and delivered!
    const second = await runMonitorCycle(testEnv, "fast", {
      fetchFn: mockFetch,
      nowMs: nowMs + 60_000,
    });
    expect(second.alertsSent).toBe(1);
    expect(telegramAttempts).toBe(2);
  });

  it("broadcasts to multiple subscribers and auto-removes blocked chats on HTTP 403", async () => {
    const store = new StateStore(env.STATE_KV);
    await store.addSubscriber("111", "111");
    await store.addSubscriber("222", "111");
    await store.addSubscriber("333", "111");

    const deliveredTo: string[] = [];
    const nowMs = Date.parse("2026-12-26T23:30:00.000Z");

    const mockFetch: typeof fetch = async (input, init) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.includes("thsottiaux-mirr.selfhosted.social")) {
        return Response.json({
          feed: [
            {
              post: {
                uri: "at://did:plc:2/app.bsky.feed.post/broadcast-1",
                record: {
                  createdAt: "2026-12-26T23:00:00.000Z",
                  text: "Global reset for Codex usage limits is live! https://x.com/thsottiaux/status/999000",
                },
              },
            },
          ],
        });
      }
      if (url.includes("public.api.bsky.app")) {
        return Response.json({ feed: [] });
      }
      if (url.includes("status.claude.com") || url.includes("status.openai.com")) {
        return new Response("<rss><channel></channel></rss>", { status: 200 });
      }
      if (url.includes("api.telegram.org")) {
        const body = JSON.parse(String(init?.body ?? "{}")) as { chat_id: string };
        if (body.chat_id === "222") {
          return new Response("Forbidden: bot was blocked by the user", { status: 403 });
        }
        deliveredTo.push(body.chat_id);
        return Response.json({ ok: true, result: { message_id: 1 } });
      }
      return new Response("Not Found", { status: 404 });
    };

    const testEnv: Env = {
      ...env,
      GEMINI_API_KEY: undefined,
      TELEGRAM_BOT_TOKEN: "test-bot-token",
      TELEGRAM_CHAT_ID: "111",
    };

    const summary = await runMonitorCycle(testEnv, "fast", {
      fetchFn: mockFetch,
      nowMs,
    });

    expect(summary.alertsSent).toBe(1);
    expect(deliveredTo).toEqual(["111", "333"]);
    // Blocked user "222" automatically unsubscribed
    expect(await store.loadSubscribers("111")).toEqual(["111", "333"]);
  });
});
