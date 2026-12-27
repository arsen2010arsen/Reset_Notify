// Supplements Wrangler-generated `Env` in worker-configuration.d.ts
// with runtime secrets set via `wrangler secret put` (or `.dev.vars` locally).
interface Env {
  TELEGRAM_BOT_TOKEN?: string;
  TELEGRAM_CHAT_ID?: string;
  TELEGRAM_WEBHOOK_SECRET?: string;
  GEMINI_API_KEY?: string;
}
