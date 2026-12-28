import {
  BLUESKY_MIRROR_SOURCES,
  GOOGLE_NEWS_RSS_SOURCES,
  OFFICIAL_ACCOUNTS_BY_PRODUCT,
  STATUS_RSS_SOURCES,
} from "../config/sources.js";
import type {
  BotStateMeta,
  ClassifiedAlert,
  EventType,
  MonitorCycleSummary,
} from "../types.js";

export const SILENT_MS = 7 * 24 * 3600_000;

export function escapeHtml(input: string): string {
  return input
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

const EVENT_ICONS: Record<EventType, string> = {
  unplanned_reset: "🔄",
  upcoming_special_reset: "📅",
  banked_reset: "🎁",
  usage_boost: "⚡",
};

export function formatAlertHtml(alert: ClassifiedAlert): string {
  const icon = EVENT_ICONS[alert.eventType] ?? "🔄";
  const lines = [
    `${icon} <b>${escapeHtml(alert.product)} — ${escapeHtml(alert.titleUk)}</b>`,
    `<b>Статус:</b> ${escapeHtml(alert.statusUk)}`,
    `<b>Суть:</b> ${escapeHtml(alert.summaryUk)}`,
  ];

  if (alert.howToClaimUk) {
    lines.push(`<b>Де забрати:</b> ${escapeHtml(alert.howToClaimUk)}`);
  }

  lines.push(`<b>Джерело:</b> ${escapeHtml(alert.author)}`);
  lines.push("");
  lines.push(`🔗 ${escapeHtml(alert.postUrl)}`);

  return lines.join("\n");
}

export function formatSampleAlertHtml(): string {
  return formatAlertHtml({
    isRelevant: true,
    product: "Claude",
    eventType: "unplanned_reset",
    eventKey: "sample-test-alert",
    titleUk: "Позаплановий скид лімітів (ТЕСТ)",
    statusUk: "Вже діє (потрібно активувати вручну)",
    summaryUk:
      "Тестове сповіщення. Одноразовий безкоштовний скид 5-годинного й тижневого ліміту для Pro/Max/Team.",
    howToClaimUk: "Settings → Usage",
    author: "@ClaudeDevs",
    postUrl: "https://x.com/ClaudeDevs",
    publishedAt: new Date().toISOString(),
    sourceId: "test",
  });
}

export function formatStatusHtml(
  meta: BotStateMeta,
  subscriberCount?: number,
): string {
  const sources = Object.values(meta.sources);
  const okCount = sources.filter((s) => s.ok).length;
  const failed = sources.filter((s) => !s.ok);

  const lines = [
    "📊 <b>Reset_Notify — Статус бота</b>",
    `<b>Останній запуск:</b> ${meta.lastRunAt ? escapeHtml(meta.lastRunAt) : "ще не запускався"}`,
    `<b>Режим:</b> ${meta.lastMode ? escapeHtml(meta.lastMode) : "—"}`,
    `<b>Усього надіслано сповіщень:</b> ${meta.totalAlertsSent}`,
    `<b>Джерела:</b> ${okCount}/${sources.length} OK`,
  ];

  if (typeof subscriberCount === "number") {
    lines.push(`<b>Підписників:</b> ${subscriberCount}`);
  }

  if (failed.length > 0) {
    lines.push("");
    lines.push("⚠️ <b>Проблемні джерела:</b>");
    for (const s of failed.slice(0, 6)) {
      lines.push(
        `• <code>${escapeHtml(s.sourceId)}</code>: ${escapeHtml(s.error ?? "unknown error")}`,
      );
    }
  }

  const silent = sources.filter(
    (s) =>
      // Trackers post only when a reset happens, so silence is normal for them
      !s.sourceId.startsWith("tracker:") &&
      s.latestPostAt &&
      Date.now() - Date.parse(s.latestPostAt) > SILENT_MS,
  );
  if (silent.length > 0) {
    lines.push("");
    lines.push("💤 <b>Дзеркала без нових постів понад 7 днів:</b>");
    for (const s of silent) {
      lines.push(`• <code>${escapeHtml(s.sourceId)}</code>`);
    }
  }

  return lines.join("\n");
}

export function formatSourcesHtml(): string {
  const mirrors = BLUESKY_MIRROR_SOURCES.filter((s) => !s.tracker);
  const trackers = BLUESKY_MIRROR_SOURCES.filter((s) => s.tracker);
  const mirrored = new Set(mirrors.map((s) => s.xHandle));
  const lines = ["📡 <b>Офіційні акаунти та джерела</b>"];
  for (const [product, accounts] of Object.entries(OFFICIAL_ACCOUNTS_BY_PRODUCT)) {
    const direct = accounts.filter((a) => mirrored.has(a));
    const indirect = accounts.filter((a) => !mirrored.has(a));
    lines.push("", `<b>${escapeHtml(product)}</b>`);
    if (direct.length > 0) {
      lines.push(`Напряму: ${direct.map(escapeHtml).join(", ")}`);
    }
    if (indirect.length > 0) {
      const covering = trackers.filter((t) => !t.product || t.product === product);
      const via =
        covering.length > 0
          ? `Через трекери ${covering.map((t) => t.handle).join(", ")} і новини`
          : "Лише через новини";
      lines.push(`${via}: ${indirect.map(escapeHtml).join(", ")}`);
    }
  }
  lines.push(
    "",
    `<b>Bluesky X-дзеркала (кожні 10 хв):</b> ${mirrors.length}`,
    `<b>Трекери скидів (кожні 10 хв):</b> ${trackers.length}`,
    `<b>Офіційні Status RSS (кожні 10 хв):</b> ${STATUS_RSS_SOURCES.length}`,
    `<b>Новинні RSS (Bing News, 9to5Google, TestingCatalog, TechCrunch, XDA — кожні 30 хв):</b> ${GOOGLE_NEWS_RSS_SOURCES.length}`,
    "<b>AI-фільтр і переказ:</b> Gemini 3.5 Flash-Lite (Free Tier)",
  );
  return lines.join("\n");
}

export function formatRecentHtml(meta: BotStateMeta): string {
  if (meta.recentAlerts.length === 0) {
    return "📭 Поки що не було зафіксовано жодного позапланового скиду лімітів.";
  }

  const lines = ["🕘 <b>Останні сповіщення:</b>", ""];
  for (const item of meta.recentAlerts.slice(0, 5)) {
    const icon = EVENT_ICONS[item.eventType] ?? "🔄";
    lines.push(
      `${icon} <b>${escapeHtml(item.product)}</b> — ${escapeHtml(item.titleUk)} (${escapeHtml(item.author)})`,
    );
    lines.push(escapeHtml(item.summaryUk));
    lines.push(`🔗 ${escapeHtml(item.postUrl)}`);
    lines.push("");
  }

  return lines.join("\n").trim();
}

export function formatCheckSummaryHtml(summary: MonitorCycleSummary): string {
  const lines = [
    "✅ <b>Перевірку завершено</b>",
    `Отримано записів: ${summary.fetchedCount}`,
    `Нових записів: ${summary.newCount}`,
    `Пройшли префільтр: ${summary.prefilteredCount}`,
    `Надіслано сповіщень: ${summary.alertsSent}`,
  ];
  if (summary.skippedDuplicateEvents > 0) {
    lines.push(`Пропущено дублікатів подій: ${summary.skippedDuplicateEvents}`);
  }
  if (summary.errors.length > 0) {
    lines.push(`Помилки джерел: ${summary.errors.length}`);
  }
  return lines.join("\n");
}
