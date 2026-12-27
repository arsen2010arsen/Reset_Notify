import { checkRateLimit } from "../security/guard.js";
import type { StateStore } from "../storage/state.js";
import type { MonitorCycleSummary } from "../types.js";
import {
  escapeHtml,
  formatCheckSummaryHtml,
  formatRecentHtml,
  formatSampleAlertHtml,
  formatSourcesHtml,
  formatStatusHtml,
} from "./formatter.js";

export interface TelegramUpdate {
  update_id: number;
  message?: {
    message_id: number;
    chat: {
      id: number;
      type: string;
    };
    text?: string;
  };
  my_chat_member?: {
    chat: {
      id: number;
      type: string;
    };
    new_chat_member?: {
      status?: string;
    };
  };
}

function parseMaxSubscribers(val: string | undefined): number {
  const n = Number.parseInt(val ?? "", 10);
  return Number.isFinite(n) && n > 0 ? Math.min(n, 200) : 35;
}

export async function verifyWebhookSecret(
  provided: string | null,
  expected: string | undefined,
): Promise<boolean> {
  if (!provided || !expected) return false;
  const encoder = new TextEncoder();
  const [a, b] = await Promise.all([
    crypto.subtle.digest("SHA-256", encoder.encode(provided)),
    crypto.subtle.digest("SHA-256", encoder.encode(expected)),
  ]);
  return crypto.subtle.timingSafeEqual(a, b);
}

export class TelegramDeliveryError extends Error {
  constructor(
    public readonly status: number,
    public readonly body: string,
  ) {
    super(`Telegram sendMessage HTTP ${status}: ${body.slice(0, 200)}`);
    this.name = "TelegramDeliveryError";
  }

  get isPermanentUnreachable(): boolean {
    if (this.status === 403) return true;
    if (
      this.status === 400 &&
      /chat not found|user is deactivated|bot was blocked/i.test(this.body)
    ) {
      return true;
    }
    return false;
  }
}

export async function sendTelegramMessage(
  botToken: string,
  chatId: string | number,
  htmlText: string,
  fetchFn: typeof fetch = fetch,
): Promise<void> {
  const endpoint = `https://api.telegram.org/bot${botToken}/sendMessage`;
  const response = await fetchFn(endpoint, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      chat_id: chatId,
      text: htmlText,
      parse_mode: "HTML",
      link_preview_options: { is_disabled: false },
    }),
    signal: AbortSignal.timeout(10_000),
  });

  if (!response.ok) {
    const body = await response.text().catch(() => "");
    throw new TelegramDeliveryError(response.status, body);
  }
}

export async function handleTelegramUpdate(params: {
  update: TelegramUpdate;
  env: Env;
  ctx: ExecutionContext;
  store: StateStore;
  triggerCheck: () => Promise<MonitorCycleSummary>;
  fetchFn?: typeof fetch;
  skipRateLimit?: boolean;
  maxSubscribers?: number;
}): Promise<{ handled: boolean; command?: string; rateLimited?: boolean }> {
  const {
    update,
    env,
    ctx,
    store,
    triggerCheck,
    fetchFn = fetch,
    skipRateLimit = false,
    maxSubscribers,
  } = params;

  // Handle user blocking/removing the bot cleanly without wasting Telegram API calls
  if (update.my_chat_member?.chat?.id !== undefined) {
    const status = update.my_chat_member.new_chat_member?.status;
    if (status === "kicked" || status === "left") {
      const chatId = String(update.my_chat_member.chat.id);
      await store.removeSubscriber(chatId, env.TELEGRAM_CHAT_ID);
      return { handled: true, command: "my_chat_member:removed" };
    }
    return { handled: false };
  }

  const msg = update.message;
  if (!msg?.text || !env.TELEGRAM_BOT_TOKEN) {
    return { handled: false };
  }

  // Fast-path ignore non-command chat text (zero KV reads, zero Telegram calls)
  const trimmed = msg.text.trim();
  if (!trimmed.startsWith("/")) {
    return { handled: false };
  }

  const chatId = String(msg.chat.id);
  const isAdmin = Boolean(env.TELEGRAM_CHAT_ID && chatId === env.TELEGRAM_CHAT_ID);

  // Only allow private chats for public users (prevents random noisy group flooding)
  if (msg.chat.type !== "private" && !isAdmin) {
    return { handled: false };
  }

  const rawCommand = trimmed.split(/\s+/)[0]?.split("@")[0]?.toLowerCase();

  // Per-chat rate limit (5 commands / 60s) via Cloudflare Cache API (zero KV writes!)
  if (!skipRateLimit && !isAdmin) {
    const rl = await checkRateLimit(`cmd:${chatId}`, 5, 60);
    if (!rl.allowed) {
      return { handled: false, rateLimited: true };
    }
  }

  // Public commands available to any user
  if (rawCommand === "/start") {
    if (!skipRateLimit && !isAdmin) {
      // Prevent /start + /stop toggle spam from burning Cloudflare KV free-tier write quota
      const subRl = await checkRateLimit(`sub:${chatId}`, 2, 300);
      if (!subRl.allowed) {
        await sendTelegramMessage(
          env.TELEGRAM_BOT_TOKEN,
          chatId,
          `⏳ Забагато запитів. Спробуйте через ${subRl.retryAfterSec} с.`,
          fetchFn,
        );
        return { handled: true, command: "/start", rateLimited: true };
      }
    }

    const maxSubs = maxSubscribers ?? parseMaxSubscribers(env.MAX_SUBSCRIBERS);
    const { added, limitReached } = await store.addSubscriber(
      chatId,
      env.TELEGRAM_CHAT_ID,
      maxSubs,
    );

    if (limitReached) {
      await sendTelegramMessage(
        env.TELEGRAM_BOT_TOKEN,
        chatId,
        "⚠️ Досягнуто максимальну кількість підписників на безкоштовному тарифі. Спробуйте пізніше або розгорніть власну копію бота з GitHub.",
        fetchFn,
      );
      return { handled: true, command: "/start" };
    }

    const subStatus = added
      ? "✅ Ви підписалися на сповіщення про позапланові скиди лімітів та бонуси квот."
      : "✅ Ви вже підписані на сповіщення.";

    const lines = [
      "👋 <b>Reset_Notify Bot</b>",
      "Надсилаю короткі сповіщення про позапланові скиди лімітів і тимчасові бонуси квот (2x) для <b>Antigravity</b>, <b>Claude</b> та <b>Codex</b>.",
      "",
      subStatus,
    ];

    if (!env.TELEGRAM_CHAT_ID) {
      lines.push(
        `Ваш Chat ID: <code>${escapeHtml(chatId)}</code> (додайте в <code>TELEGRAM_CHAT_ID</code> для прав адміна).`,
      );
    }

    lines.push(
      "",
      "<b>Команди:</b>",
      "/recent — останні 5 сповіщень",
      "/sources — список акаунтів і джерел",
      "/stop — відписатися від сповіщень",
    );

    if (isAdmin) {
      lines.push(
        "",
        "<b>Адмін-команди:</b>",
        "/status — стан бота, джерел і кількість підписників",
        "/check — перевірити джерела зараз",
        "/test — тестовий приклад звіту",
      );
    }

    await sendTelegramMessage(
      env.TELEGRAM_BOT_TOKEN,
      chatId,
      lines.join("\n"),
      fetchFn,
    );
    return { handled: true, command: "/start" };
  }

  if (rawCommand === "/stop") {
    if (!skipRateLimit && !isAdmin) {
      const subRl = await checkRateLimit(`sub:${chatId}`, 2, 300);
      if (!subRl.allowed) {
        await sendTelegramMessage(
          env.TELEGRAM_BOT_TOKEN,
          chatId,
          `⏳ Забагато запитів. Спробуйте через ${subRl.retryAfterSec} с.`,
          fetchFn,
        );
        return { handled: true, command: "/stop", rateLimited: true };
      }
    }

    const { removed } = await store.removeSubscriber(chatId, env.TELEGRAM_CHAT_ID);
    const reply = removed
      ? "🔕 Ви відписалися від сповіщень. Щоб повернутися, надішліть /start."
      : "ℹ️ Ви не були підписані. Щоб підписатися, надішліть /start.";
    await sendTelegramMessage(env.TELEGRAM_BOT_TOKEN, chatId, reply, fetchFn);
    return { handled: true, command: "/stop" };
  }

  if (rawCommand === "/sources") {
    await sendTelegramMessage(
      env.TELEGRAM_BOT_TOKEN,
      chatId,
      formatSourcesHtml(),
      fetchFn,
    );
    return { handled: true, command: "/sources" };
  }

  if (rawCommand === "/recent") {
    const meta = await store.loadMeta();
    await sendTelegramMessage(
      env.TELEGRAM_BOT_TOKEN,
      chatId,
      formatRecentHtml(meta),
      fetchFn,
    );
    return { handled: true, command: "/recent" };
  }

  // Admin-only commands (strictly restricted to configured TELEGRAM_CHAT_ID)
  if (!isAdmin) {
    return { handled: false };
  }

  switch (rawCommand) {
    case "/status": {
      const [meta, subscribers] = await Promise.all([
        store.loadMeta(),
        store.loadSubscribers(env.TELEGRAM_CHAT_ID),
      ]);
      await sendTelegramMessage(
        env.TELEGRAM_BOT_TOKEN,
        chatId,
        formatStatusHtml(meta, subscribers.length),
        fetchFn,
      );
      return { handled: true, command: "/status" };
    }
    case "/test": {
      await sendTelegramMessage(
        env.TELEGRAM_BOT_TOKEN,
        chatId,
        formatSampleAlertHtml(),
        fetchFn,
      );
      return { handled: true, command: "/test" };
    }
    case "/check": {
      if (!skipRateLimit) {
        const checkRl = await checkRateLimit(`admin-check:${chatId}`, 1, 60);
        if (!checkRl.allowed) {
          await sendTelegramMessage(
            env.TELEGRAM_BOT_TOKEN,
            chatId,
            `⏳ Перевірка вже запускалася щойно. Спробуйте через ${checkRl.retryAfterSec} с.`,
            fetchFn,
          );
          return { handled: true, command: "/check", rateLimited: true };
        }
      }

      await sendTelegramMessage(
        env.TELEGRAM_BOT_TOKEN,
        chatId,
        "🔎 Запускаю перевірку всіх джерел...",
        fetchFn,
      );
      const token = env.TELEGRAM_BOT_TOKEN;
      ctx.waitUntil(
        (async () => {
          try {
            const summary = await triggerCheck();
            await sendTelegramMessage(
              token,
              chatId,
              formatCheckSummaryHtml(summary),
              fetchFn,
            );
          } catch (error) {
            const message =
              error instanceof Error ? error.message : String(error);
            console.error(
              JSON.stringify({ message: "manual check failed", error: message }),
            );
            await sendTelegramMessage(
              token,
              chatId,
              `❌ Помилка перевірки: <code>${escapeHtml(message.slice(0, 200))}</code>`,
              fetchFn,
            );
          }
        })(),
      );
      return { handled: true, command: "/check" };
    }
    default:
      return { handled: false };
  }
}
