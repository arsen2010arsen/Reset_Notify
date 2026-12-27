import { createExecutionContext, waitOnExecutionContext } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import worker from "../src/index.js";
import { StateStore } from "../src/storage/state.js";
import { handleTelegramUpdate, verifyWebhookSecret } from "../src/telegram/client.js";
import { escapeHtml, formatAlertHtml } from "../src/telegram/formatter.js";

describe("Telegram formatting & webhook security", () => {
  it("formats short Ukrainian alert with HTML escaping and direct link below", () => {
    const html = formatAlertHtml({
      isRelevant: true,
      product: "Antigravity",
      eventType: "unplanned_reset",
      eventKey: "antigravity-holiday-reset-2026-12",
      titleUk: "Святковий скид квот",
      statusUk: "Вже діє",
      summaryUk: "Святковий бонусний скид квот Gemini у додатку (< 2.43 & вище).",
      howToClaimUk: "Іконка у полі вводу Antigravity",
      author: "@antigravity",
      postUrl: "https://x.com/antigravity/status/999",
      publishedAt: "2026-12-24T12:00:00.000Z",
      sourceId: "gemini:search",
    });

    expect(html).toContain("🔄 <b>Antigravity — Святковий скид квот</b>");
    expect(html).toContain("(&lt; 2.43 &amp; вище)");
    expect(html).toContain("<b>Де забрати:</b> Іконка у полі вводу Antigravity");
    expect(html).toContain("<b>Джерело:</b> @antigravity");
    expect(html.endsWith("\n\n🔗 https://x.com/antigravity/status/999")).toBe(true);
  });

  it("escapes HTML special chars safely", () => {
    expect(escapeHtml(`<script>"a&b"</script>`)).toBe(
      "&lt;script&gt;&quot;a&amp;b&quot;&lt;/script&gt;",
    );
  });

  it("verifies Telegram webhook secret using constant-time SHA-256 comparison", async () => {
    expect(await verifyWebhookSecret("my-secret-123", "my-secret-123")).toBe(true);
    expect(await verifyWebhookSecret("wrong-secret", "my-secret-123")).toBe(false);
    expect(await verifyWebhookSecret(null, "my-secret-123")).toBe(false);
    expect(await verifyWebhookSecret("my-secret-123", undefined)).toBe(false);
  });

  it("rejects unauthorized webhook POSTs and serves /health", async () => {
    const ctx1 = createExecutionContext();
    const healthRes = await worker.fetch(
      new Request("https://example.com/health"),
      env,
      ctx1,
    );
    await waitOnExecutionContext(ctx1);
    expect(healthRes.status).toBe(200);
    const healthJson = (await healthRes.json()) as { ok: boolean; service: string };
    expect(healthJson.ok).toBe(true);
    expect(healthJson.service).toBe("reset-notify");

    const ctx2 = createExecutionContext();
    const unauthRes = await worker.fetch(
      new Request("https://example.com/webhook", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ update_id: 1 }),
      }),
      { ...env, TELEGRAM_WEBHOOK_SECRET: "expected-secret" },
      ctx2,
    );
    await waitOnExecutionContext(ctx2);
    expect(unauthRes.status).toBe(401);
  });

  it("handles /start, /status, /sources, /test, /check and blocks unauthorized chats", async () => {
    const sent: Array<{ chat_id: string; text: string }> = [];
    const mockFetch: typeof fetch = async (_input, init) => {
      sent.push(JSON.parse(String(init?.body ?? "{}")) as { chat_id: string; text: string });
      return Response.json({ ok: true, result: { message_id: sent.length } });
    };

    const store = new StateStore(env.STATE_KV);
    const botEnv: Env = {
      ...env,
      TELEGRAM_BOT_TOKEN: "tok",
      TELEGRAM_CHAT_ID: "424242",
    };

    const runCmd = async (chatId: number, text: string, customEnv: Env = botEnv) => {
      const ctx = createExecutionContext();
      const res = await handleTelegramUpdate({
        update: {
          update_id: 1,
          message: { message_id: 1, chat: { id: chatId, type: "private" }, text },
        },
        env: customEnv,
        ctx,
        store,
        triggerCheck: async () => ({
          mode: "all",
          startedAt: "2026-12-26T22:00:00.000Z",
          finishedAt: "2026-12-26T22:00:01.000Z",
          fetchedCount: 10,
          newCount: 2,
          prefilteredCount: 1,
          alertsSent: 0,
          skippedDuplicateEvents: 0,
          errors: [],
          sourceHealth: [],
        }),
        fetchFn: mockFetch,
        skipRateLimit: true,
      });
      await waitOnExecutionContext(ctx);
      return res;
    };

    // Non-admin user can /start, /sources, /recent, /stop — but is blocked from admin commands
    expect((await runCmd(999999, "/status")).handled).toBe(false);
    expect((await runCmd(999999, "/check")).handled).toBe(false);
    expect((await runCmd(999999, "/test")).handled).toBe(false);

    expect((await runCmd(999999, "/start")).handled).toBe(true);
    expect(sent.at(-1)?.text).toContain("підписалися");
    // Both admin (424242) and friend (999999) are subscribed
    expect(await store.loadSubscribers("424242")).toEqual(["424242", "999999"]);

    expect((await runCmd(999999, "/sources")).handled).toBe(true);
    expect(sent.at(-1)?.text).toContain("@antigravity");

    expect((await runCmd(999999, "/recent")).handled).toBe(true);

    // Admin /status shows subscriber count
    expect((await runCmd(424242, "/status")).handled).toBe(true);
    expect(sent.at(-1)?.text).toContain("Підписників:</b> 2");

    // Friend unsubscribes via /stop
    expect((await runCmd(999999, "/stop")).handled).toBe(true);
    expect(sent.at(-1)?.text).toContain("відписалися");
    expect(await store.loadSubscribers("424242")).toEqual(["424242"]);

    // Unconfigured TELEGRAM_CHAT_ID blocks /status but allows /start with Chat ID hint
    expect(
      (
        await runCmd(424242, "/status", {
          ...env,
          TELEGRAM_BOT_TOKEN: "tok",
          TELEGRAM_CHAT_ID: undefined,
        })
      ).handled,
    ).toBe(false);
    expect(
      (
        await runCmd(424242, "/start", {
          ...env,
          TELEGRAM_BOT_TOKEN: "tok",
          TELEGRAM_CHAT_ID: undefined,
        })
      ).handled,
    ).toBe(true);
    expect(sent.at(-1)?.text).toContain("424242");

    // Admin commands work
    expect((await runCmd(424242, "/test")).handled).toBe(true);
    expect(sent.at(-1)?.text).toContain("ТЕСТ");

    expect((await runCmd(424242, "/check")).handled).toBe(true);
    expect(sent.at(-1)?.text).toContain("Перевірку завершено");
  });
});
