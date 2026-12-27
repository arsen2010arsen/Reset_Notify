import { runMonitorCycle } from "./pipeline/runner.js";
import { jsonResponse, readBoundedRequestJson } from "./security/guard.js";
import { StateStore } from "./storage/state.js";
import {
  handleTelegramUpdate,
  type TelegramUpdate,
  verifyWebhookSecret,
} from "./telegram/client.js";
import type { MonitorMode } from "./types.js";

const MAX_WEBHOOK_BYTES = 32 * 1024; // 32 KB ceiling for Telegram updates

function modeFromCron(cron: string): MonitorMode {
  if (cron.startsWith("5,35") || cron.startsWith("*/30")) return "search";
  if (cron.startsWith("*/10")) return "fast";
  return "all";
}

export default {
  async fetch(
    request: Request,
    env: Env,
    ctx: ExecutionContext,
  ): Promise<Response> {
    try {
      const url = new URL(request.url);

      if (url.pathname === "/health") {
        if (request.method !== "GET") {
          return jsonResponse({ error: "Method Not Allowed" }, 405, {
            Allow: "GET",
          });
        }
        // Lightweight public healthcheck: zero KV reads, no internal counters exposed
        return jsonResponse({
          ok: true,
          service: "reset-notify",
        });
      }

      if (url.pathname === "/webhook") {
        if (request.method !== "POST") {
          return jsonResponse({ error: "Method Not Allowed" }, 405, {
            Allow: "POST",
          });
        }

        const providedSecret = request.headers.get(
          "X-Telegram-Bot-Api-Secret-Token",
        );
        const authorized = await verifyWebhookSecret(
          providedSecret,
          env.TELEGRAM_WEBHOOK_SECRET,
        );
        if (!authorized) {
          console.error(
            JSON.stringify({ message: "unauthorized telegram webhook request" }),
          );
          return jsonResponse({ error: "Unauthorized" }, 401);
        }

        const parsed = await readBoundedRequestJson<TelegramUpdate>(
          request,
          MAX_WEBHOOK_BYTES,
        );
        if (!parsed.ok) {
          return jsonResponse({ error: parsed.error }, parsed.status);
        }

        const store = new StateStore(env.STATE_KV);
        const result = await handleTelegramUpdate({
          update: parsed.data,
          env,
          ctx,
          store,
          triggerCheck: () => runMonitorCycle(env, "all"),
        });

        return jsonResponse({ ok: true, ...result });
      }

      return jsonResponse({ error: "Not Found" }, 404);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.error(
        JSON.stringify({
          message: "unhandled fetch error",
          error: message,
          path: new URL(request.url).pathname,
        }),
      );
      return jsonResponse({ error: "Internal Server Error" }, 500);
    }
  },

  async scheduled(
    controller: ScheduledController,
    env: Env,
    ctx: ExecutionContext,
  ): Promise<void> {
    const mode = modeFromCron(controller.cron);
    ctx.waitUntil(
      runMonitorCycle(env, mode).catch((error) => {
        console.error(
          JSON.stringify({
            message: "scheduled run failed",
            cron: controller.cron,
            mode,
            error: error instanceof Error ? error.message : String(error),
          }),
        );
      }),
    );
  },
} satisfies ExportedHandler<Env>;
