# Reset_Notify Bot

Повністю безкоштовний (**$0/міс**) Telegram-бот на **Cloudflare Workers**, який 24/7 відстежує офіційні анонси про **позапланові скиди лімітів**, **анонсовані майбутні спец-скиди** (святкові, компенсаційні, banked resets) і **тимчасові 2x / бонуси квот** для:

- **Antigravity** (лише через новинні стрічки)
- **Claude / Claude Code** (`@ClaudeDevs`, `@AnthropicAI`, `@bcherny`, `@trq212` напряму)
- **Codex** (`@thsottiaux`, `@OpenAI`, `@sama` напряму)

Для `@antigravity`, `@_mohansolo`, `@GoogleDeepMind`, `@claudeai` та `@OpenAIDevs` дзеркал немає, тому їхні анонси бот бачить лише в новинах.

Бот ігнорує звичайні дефолтні цикли (5-годинне вікно, регулярні тижневі скиди, гайди) і дедуплікує однакові події з різних джерел.

## Джерела даних (100% безкоштовні)

1. **Bluesky X-дзеркала (`*/10 * * * *`)** — миттєві дзеркала офіційних акаунтів (`@ClaudeDevs`, `@bcherny`, `@trq212`, `@AnthropicAI`, `@thsottiaux`, `@OpenAI`, `@sama`).
   **Трекери скидів** — `gemini-resets.com`, `claude-reset.com` і запасний `limitdigest` у Bluesky: незалежні сторінки, що цитують `@_mohansolo` та оголошення Claude, для яких прямих дзеркал немає.
   Якщо джерело не відповідає понад годину або дзеркало 7 днів не дає нових постів, адмін отримує повідомлення в Telegram.
2. **Офіційні Status RSS (`*/10 * * * *`)** — `status.claude.com`, `status.openai.com`.
3. **Новинні RSS (`5,35 * * * *`)** — Bing News RSS + 9to5Google + TestingCatalog + TechCrunch AI + XDA для Antigravity, Claude і Codex.
4. **AI-класифікатор і короткий переказ (`Gemini 3.5 Flash-Lite`, Free Tier)** — відсіює шум і формує стислі звіти українською з точними датами та київським часом. *(Опціональний `gemini:search` grounding можна увімкнути через `ENABLE_GEMINI_SEARCH: "true"` для платних Gemini-проєктів.)*

## Команди Telegram-бота

**Для всіх користувачів (достатньо скинути посилання на бота):**
- `/start` — підписатися на сповіщення
- `/stop` — відписатися від сповіщень
- `/recent` — останні 5 надісланих сповіщень
- `/sources` — список відстежуваних акаунтів і фідів

**Лише для адміна (`TELEGRAM_CHAT_ID`):**
- `/status` — час останньої перевірки, стан усіх джерел, кількість алертів і підписників
- `/check` — позачергова перевірка всіх джерел прямо зараз
- `/test` — надіслати тестовий приклад звіту

## Швидкий деплой на Cloudflare Workers

### 1. Створіть Telegram-бота та безкоштовний Gemini ключ
1. У Telegram відкрийте `@BotFather` → `/newbot` → збережіть `TELEGRAM_BOT_TOKEN`.
2. У [Google AI Studio](https://aistudio.google.com/apikey) створіть безкоштовний `GEMINI_API_KEY` (картка не потрібна).
3. Згенеруйте випадковий `TELEGRAM_WEBHOOK_SECRET` (наприклад, 32 випадкові символи).

### 2. Створіть KV namespace і прив'яжіть у `wrangler.jsonc`
```powershell
npx wrangler login
npx wrangler kv namespace create STATE_KV
```
Вставте отриманий `id` у `wrangler.jsonc` замість `REPLACE_WITH_YOUR_KV_NAMESPACE_ID`.

### 3. Додайте секрети та задеплойте Worker
```powershell
npx wrangler secret put TELEGRAM_BOT_TOKEN
npx wrangler secret put TELEGRAM_WEBHOOK_SECRET
npx wrangler secret put GEMINI_API_KEY
npm run deploy
```

### 4. Зареєструйте Telegram webhook та дізнайтеся `TELEGRAM_CHAT_ID`
```powershell
$BOT_TOKEN = "<ваш_TELEGRAM_BOT_TOKEN>"
$WORKER_URL = "https://reset-notify.<ваш-subdomain>.workers.dev/webhook"
$SECRET = "<ваш_TELEGRAM_WEBHOOK_SECRET>"

Invoke-RestMethod -Method Post -Uri "https://api.telegram.org/bot$BOT_TOKEN/setWebhook" -Body @{
  url = $WORKER_URL
  secret_token = $SECRET
}
```
Напишіть `/start` своєму боту — він відповість вашим `Chat ID`. Додайте його в секрет:
```powershell
npx wrangler secret put TELEGRAM_CHAT_ID
```
Перевірте роботу командами `/test`, `/status` та `/check`.

## Локальна розробка та тести

```powershell
npm install
npm run cf-typegen
npm run typecheck
npm test
```

## Безпека

Детальніше — у [SECURITY.md](SECURITY.md):
- Constant-time перевірка `X-Telegram-Bot-Api-Secret-Token` (`SHA-256` + `crypto.subtle.timingSafeEqual`).
- Rate limiting per-chat через Cloudflare Cache API (без витрат KV-записів), обмеження розміру запитів (32 KB) і потокових відповідей джерел (64–256 KB).
- Лише приватні чати для публічних підписок, ліміт `MAX_SUBSCRIBERS` (30 на Free Tier) та авто-відписка заблокованих користувачів (`403` / `my_chat_member`).
- Захист від prompt injection (`<untrusted_post>`) і строга перевірка URL.
- Секрети ніколи не зберігаються в репозиторії (`.dev.vars` та `wrangler.production.jsonc` у `.gitignore`).

