import { createExecutionContext, waitOnExecutionContext } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import worker from "../src/index.js";
import {
  checkRateLimit,
  readBoundedText,
  sanitizeUrl,
} from "../src/security/guard.js";
import { StateStore } from "../src/storage/state.js";
import { handleTelegramUpdate } from "../src/telegram/client.js";

describe("Security hardening & anti-DoS guards", () => {
  it("enforces HTTP methods, Content-Type, body size cap (32 KB), malformed JSON, and security headers", async () => {
    const testEnv: Env = {
      ...env,
      TELEGRAM_WEBHOOK_SECRET: "strong-secret-token",
    };

    // GET /health has security headers and does not leak internal counters
    const ctxHealth = createExecutionContext();
    const health = await worker.fetch(
      new Request("https://example.com/health"),
      testEnv,
      ctxHealth,
    );
    await waitOnExecutionContext(ctxHealth);
    expect(health.status).toBe(200);
    expect(health.headers.get("X-Content-Type-Options")).toBe("nosniff");
    expect(health.headers.get("X-Frame-Options")).toBe("DENY");
    expect(health.headers.get("Cache-Control")).toBe("no-store");
    const healthBody = (await health.json()) as Record<string, unknown>;
    expect(healthBody).toEqual({ ok: true, service: "reset-notify" });

    // Wrong HTTP methods -> 405
    const ctx405a = createExecutionContext();
    const m1 = await worker.fetch(
      new Request("https://example.com/health", { method: "POST" }),
      testEnv,
      ctx405a,
    );
    await waitOnExecutionContext(ctx405a);
    expect(m1.status).toBe(405);

    const ctx405b = createExecutionContext();
    const m2 = await worker.fetch(
      new Request("https://example.com/webhook", { method: "GET" }),
      testEnv,
      ctx405b,
    );
    await waitOnExecutionContext(ctx405b);
    expect(m2.status).toBe(405);

    // Wrong Content-Type -> 415
    const ctx415 = createExecutionContext();
    const r415 = await worker.fetch(
      new Request("https://example.com/webhook", {
        method: "POST",
        headers: {
          "X-Telegram-Bot-Api-Secret-Token": "strong-secret-token",
          "Content-Type": "text/plain",
        },
        body: "hello",
      }),
      testEnv,
      ctx415,
    );
    await waitOnExecutionContext(ctx415);
    expect(r415.status).toBe(415);

    // Oversized body (> 32 KB) -> 413
    const ctx413 = createExecutionContext();
    const oversized = JSON.stringify({ update_id: 1, pad: "x".repeat(40_000) });
    const r413 = await worker.fetch(
      new Request("https://example.com/webhook", {
        method: "POST",
        headers: {
          "X-Telegram-Bot-Api-Secret-Token": "strong-secret-token",
          "Content-Type": "application/json",
        },
        body: oversized,
      }),
      testEnv,
      ctx413,
    );
    await waitOnExecutionContext(ctx413);
    expect(r413.status).toBe(413);

    // Malformed JSON -> 400
    const ctx400 = createExecutionContext();
    const r400 = await worker.fetch(
      new Request("https://example.com/webhook", {
        method: "POST",
        headers: {
          "X-Telegram-Bot-Api-Secret-Token": "strong-secret-token",
          "Content-Type": "application/json",
        },
        body: "{bad json",
      }),
      testEnv,
      ctx400,
    );
    await waitOnExecutionContext(ctx400);
    expect(r400.status).toBe(400);
  });

  it("rate limits abusive requests using Cloudflare Cache API", async () => {
    const bucket = `test-rl-${crypto.randomUUID()}`;
    const now = Date.now();
    const r1 = await checkRateLimit(bucket, 2, 60, now);
    const r2 = await checkRateLimit(bucket, 2, 60, now + 100);
    const r3 = await checkRateLimit(bucket, 2, 60, now + 200);

    expect(r1.allowed).toBe(true);
    expect(r2.allowed).toBe(true);
    expect(r3.allowed).toBe(false);
    expect(r3.retryAfterSec).toBeGreaterThan(0);
  });

  it("truncates oversized upstream bodies safely with readBoundedText", async () => {
    const big = "A".repeat(10_000);
    const resp = new Response(big);
    const bounded = await readBoundedText(resp, 512);
    expect(bounded.length).toBe(512);
  });

  it("sanitizes URLs and rejects unsafe schemes or control chars", () => {
    expect(sanitizeUrl("https://x.com/ClaudeDevs/status/123")).toBe(
      "https://x.com/ClaudeDevs/status/123",
    );
    expect(sanitizeUrl("javascript:alert(1)")).toBeNull();
    expect(sanitizeUrl("file:///etc/passwd")).toBeNull();
    expect(sanitizeUrl("https://x.com/a\r\nInjected")).toBeNull();
    expect(sanitizeUrl(`https://x.com/${"a".repeat(600)}`)).toBeNull();
  });

  it("ignores group chats, non-command spam, enforces MAX_SUBSCRIBERS, and handles my_chat_member kicked", async () => {
    const sent: Array<{ chat_id: string; text: string }> = [];
    const mockFetch: typeof fetch = async (_input, init) => {
      sent.push(JSON.parse(String(init?.body ?? "{}")) as { chat_id: string; text: string });
      return Response.json({ ok: true, result: { message_id: sent.length } });
    };

    const store = new StateStore(env.STATE_KV);
    const botEnv: Env = {
      ...env,
      TELEGRAM_BOT_TOKEN: "tok",
      TELEGRAM_CHAT_ID: "100",
    };

    const dummyTrigger = async () => ({
      mode: "all" as const,
      startedAt: "",
      finishedAt: "",
      fetchedCount: 0,
      newCount: 0,
      prefilteredCount: 0,
      alertsSent: 0,
      skippedDuplicateEvents: 0,
      errors: [],
      sourceHealth: [],
    });

    // Non-command message -> ignored with zero Telegram sends
    const ctx1 = createExecutionContext();
    const nonCmd = await handleTelegramUpdate({
      update: {
        update_id: 1,
        message: { message_id: 1, chat: { id: 500, type: "private" }, text: "hello spam" },
      },
      env: botEnv,
      ctx: ctx1,
      store,
      triggerCheck: dummyTrigger,
      fetchFn: mockFetch,
    });
    await waitOnExecutionContext(ctx1);
    expect(nonCmd.handled).toBe(false);
    expect(sent).toHaveLength(0);

    // Public group chat -> ignored
    const ctx2 = createExecutionContext();
    const grp = await handleTelegramUpdate({
      update: {
        update_id: 2,
        message: { message_id: 2, chat: { id: -100123, type: "supergroup" }, text: "/start" },
      },
      env: botEnv,
      ctx: ctx2,
      store,
      triggerCheck: dummyTrigger,
      fetchFn: mockFetch,
    });
    await waitOnExecutionContext(ctx2);
    expect(grp.handled).toBe(false);
    expect(sent).toHaveLength(0);

    // Subscriber cap (admin=100 + user=200 = 2; user=300 rejected by MAX_SUBSCRIBERS=2)
    const ctx3 = createExecutionContext();
    await handleTelegramUpdate({
      update: {
        update_id: 3,
        message: { message_id: 3, chat: { id: 200, type: "private" }, text: "/start" },
      },
      env: botEnv,
      ctx: ctx3,
      store,
      triggerCheck: dummyTrigger,
      fetchFn: mockFetch,
      skipRateLimit: true,
      maxSubscribers: 2,
    });
    await waitOnExecutionContext(ctx3);

    const ctx4 = createExecutionContext();
    await handleTelegramUpdate({
      update: {
        update_id: 4,
        message: { message_id: 4, chat: { id: 300, type: "private" }, text: "/start" },
      },
      env: botEnv,
      ctx: ctx4,
      store,
      triggerCheck: dummyTrigger,
      fetchFn: mockFetch,
      skipRateLimit: true,
      maxSubscribers: 2,
    });
    await waitOnExecutionContext(ctx4);
    expect(sent.at(-1)?.text).toContain("максимальну кількість підписників");
    expect(await store.loadSubscribers("100")).toEqual(["100", "200"]);

    // User 200 blocks bot -> my_chat_member kicked auto-unsubscribes them
    const ctx5 = createExecutionContext();
    const kicked = await handleTelegramUpdate({
      update: {
        update_id: 5,
        my_chat_member: {
          chat: { id: 200, type: "private" },
          new_chat_member: { status: "kicked" },
        },
      },
      env: botEnv,
      ctx: ctx5,
      store,
      triggerCheck: dummyTrigger,
      fetchFn: mockFetch,
    });
    await waitOnExecutionContext(ctx5);
    expect(kicked.handled).toBe(true);
    expect(await store.loadSubscribers("100")).toEqual(["100"]);
  });
});
