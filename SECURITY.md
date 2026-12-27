# Security Policy

## Architecture Safeguards

Reset_Notify is hardened for public use on Cloudflare Workers Free Tier:

- **Webhook Authentication**: `POST /webhook` verifies `X-Telegram-Bot-Api-Secret-Token` using SHA-256 + constant-time comparison (`crypto.subtle.timingSafeEqual`).
- **Payload & Memory Caps**: Webhook requests are restricted to `application/json` and max **32 KB**. External RSS/Bluesky/Gemini responses are streamed with strict byte caps (64–256 KB) to prevent Worker OOM.
- **Anti-Abuse Rate Limiting**: Per-chat command limits (`5/min`), subscription toggle cooldowns (`2/5 min` for `/start` & `/stop`), and admin `/check` cooldowns (`1/min`) run on Cloudflare's Cache API (`caches.default`) with **zero KV writes**, preventing Cloudflare KV free-tier exhaustion.
- **Private Chat & Subscriber Caps**: Public subscriptions accept private chats only and enforce `MAX_SUBSCRIBERS` (default `30`) to stay safely within Cloudflare Workers Free Tier's 50 subrequest/invocation ceiling. Blocked/unreachable chats (`HTTP 403` or `my_chat_member: kicked`) are auto-unsubscribed.
- **Admin Isolation**: Expensive or diagnostic commands (`/check`, `/status`, `/test`) are strictly restricted to `TELEGRAM_CHAT_ID`.
- **Prompt Injection Defense**: Untrusted external posts are isolated inside `<untrusted_post>` tags with explicit data-only instructions, and all output URLs are scheme- and length-validated (`http:`/`https:`, max 500 chars, no control characters).
- **Zero Secrets in Repo**: Secrets live exclusively in Cloudflare Workers Secrets (and gitignored `.dev.vars` locally). Production KV IDs live in gitignored `wrangler.production.jsonc`.

## Reporting a Vulnerability

Please do not open a public GitHub issue for security vulnerabilities. Report them privately via GitHub Security Advisories or direct contact with the repository maintainer.
