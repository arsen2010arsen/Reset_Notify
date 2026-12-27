import {
  BLUESKY_MIRROR_SOURCES,
  GOOGLE_NEWS_RSS_SOURCES,
  STATUS_RSS_SOURCES,
} from "../config/sources.js";
import { fetchBlueskyMirror } from "../sources/bluesky.js";
import { fetchGeminiSearchAnnouncements } from "../sources/geminiSearch.js";
import { fetchRssFeed } from "../sources/rss.js";
import { StateStore } from "../storage/state.js";
import {
  sendTelegramMessage,
  TelegramDeliveryError,
} from "../telegram/client.js";
import { formatAlertHtml } from "../telegram/formatter.js";
import type {
  MonitorCycleSummary,
  MonitorMode,
  RawItem,
  SentAlertRecord,
  SourceHealth,
} from "../types.js";
import { classifyItemWithGemini } from "./classifier.js";
import { prefilterItem } from "./prefilter.js";

const MAX_CLASSIFY_PER_CYCLE = 5;
const MAX_ALERTS_PER_CYCLE = 3;

export interface RunCycleOptions {
  dryRun?: boolean;
  fetchFn?: typeof fetch;
  nowMs?: number;
}

function parsePositiveInt(val: string | undefined, fallback: number): number {
  const n = Number.parseInt(val ?? "", 10);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

export async function runMonitorCycle(
  env: Env,
  mode: MonitorMode,
  options: RunCycleOptions = {},
): Promise<MonitorCycleSummary> {
  const fetchFn = options.fetchFn ?? fetch;
  const nowMs = options.nowMs ?? Date.now();
  const startedAt = new Date(nowMs).toISOString();

  const maxAgeHours = parsePositiveInt(env.MAX_POST_AGE_HOURS, 24);
  const cooldownHours = parsePositiveInt(env.EVENT_COOLDOWN_HOURS, 48);
  const geminiModel = env.GEMINI_MODEL || "gemini-3.5-flash-lite";
  const enableGeminiSearch = String(env.ENABLE_GEMINI_SEARCH) === "true";

  const sourceHealth: SourceHealth[] = [];
  const errors: string[] = [];
  const allItems: RawItem[] = [];

  const tasks: Array<Promise<void>> = [];

  if (mode === "fast" || mode === "all") {
    for (const cfg of BLUESKY_MIRROR_SOURCES) {
      tasks.push(
        (async () => {
          const checkedAt = new Date().toISOString();
          try {
            const items = await fetchBlueskyMirror(cfg, maxAgeHours, fetchFn);
            allItems.push(...items);
            sourceHealth.push({
              sourceId: cfg.id,
              kind: "bluesky",
              ok: true,
              fetched: items.length,
              checkedAt,
            });
          } catch (error) {
            const msg = error instanceof Error ? error.message : String(error);
            errors.push(`${cfg.id}: ${msg}`);
            sourceHealth.push({
              sourceId: cfg.id,
              kind: "bluesky",
              ok: false,
              fetched: 0,
              error: msg,
              checkedAt,
            });
          }
        })(),
      );
    }

    for (const cfg of STATUS_RSS_SOURCES) {
      tasks.push(
        (async () => {
          const checkedAt = new Date().toISOString();
          try {
            const items = await fetchRssFeed(cfg, maxAgeHours, fetchFn);
            allItems.push(...items);
            sourceHealth.push({
              sourceId: cfg.id,
              kind: cfg.kind,
              ok: true,
              fetched: items.length,
              checkedAt,
            });
          } catch (error) {
            const msg = error instanceof Error ? error.message : String(error);
            errors.push(`${cfg.id}: ${msg}`);
            sourceHealth.push({
              sourceId: cfg.id,
              kind: cfg.kind,
              ok: false,
              fetched: 0,
              error: msg,
              checkedAt,
            });
          }
        })(),
      );
    }
  }

  if (mode === "search" || mode === "all") {
    const gnewsSources = GOOGLE_NEWS_RSS_SOURCES.filter((c) =>
      c.id.startsWith("gnews:"),
    );
    const otherRssSources = GOOGLE_NEWS_RSS_SOURCES.filter(
      (c) => !c.id.startsWith("gnews:"),
    );

    // Fetch Google News RSS sequentially with brief pacing to avoid HTTP 429 burst limits
    tasks.push(
      (async () => {
        for (let i = 0; i < gnewsSources.length; i++) {
          const cfg = gnewsSources[i];
          if (i > 0 && fetchFn === fetch) {
            await new Promise((resolve) => setTimeout(resolve, 600));
          }
          const checkedAt = new Date().toISOString();
          try {
            const items = await fetchRssFeed(cfg, maxAgeHours, fetchFn);
            allItems.push(...items);
            sourceHealth.push({
              sourceId: cfg.id,
              kind: cfg.kind,
              ok: true,
              fetched: items.length,
              checkedAt,
            });
          } catch (error) {
            const msg = error instanceof Error ? error.message : String(error);
            errors.push(`${cfg.id}: ${msg}`);
            sourceHealth.push({
              sourceId: cfg.id,
              kind: cfg.kind,
              ok: false,
              fetched: 0,
              error: msg,
              checkedAt,
            });
          }
        }
      })(),
    );

    for (const cfg of otherRssSources) {
      tasks.push(
        (async () => {
          const checkedAt = new Date().toISOString();
          try {
            const items = await fetchRssFeed(cfg, maxAgeHours, fetchFn);
            allItems.push(...items);
            sourceHealth.push({
              sourceId: cfg.id,
              kind: cfg.kind,
              ok: true,
              fetched: items.length,
              checkedAt,
            });
          } catch (error) {
            const msg = error instanceof Error ? error.message : String(error);
            errors.push(`${cfg.id}: ${msg}`);
            sourceHealth.push({
              sourceId: cfg.id,
              kind: cfg.kind,
              ok: false,
              fetched: 0,
              error: msg,
              checkedAt,
            });
          }
        })(),
      );
    }

    if (enableGeminiSearch && env.GEMINI_API_KEY) {
      const apiKey = env.GEMINI_API_KEY;
      tasks.push(
        (async () => {
          const checkedAt = new Date().toISOString();
          try {
            const items = await fetchGeminiSearchAnnouncements(
              apiKey,
              geminiModel,
              startedAt,
              fetchFn,
            );
            allItems.push(...items);
            sourceHealth.push({
              sourceId: "gemini:search",
              kind: "gemini_search",
              ok: true,
              fetched: items.length,
              checkedAt,
            });
          } catch (error) {
            const msg = error instanceof Error ? error.message : String(error);
            errors.push(`gemini:search: ${msg}`);
            sourceHealth.push({
              sourceId: "gemini:search",
              kind: "gemini_search",
              ok: false,
              fetched: 0,
              error: msg,
              checkedAt,
            });
          }
        })(),
      );
    }
  }

  await Promise.all(tasks);

  // Process high-trust official posts first so they win cross-source event deduplication over news articles
  allItems.sort((a, b) => {
    if (a.highTrustOfficial !== b.highTrustOfficial) {
      return a.highTrustOfficial ? -1 : 1;
    }
    return Date.parse(b.publishedAt) - Date.parse(a.publishedAt);
  });

  const store = new StateStore(env.STATE_KV);
  const [seenList, seenEvents, initialSubscribers] = await Promise.all([
    store.loadSeenItems(),
    store.loadSeenEvents(nowMs),
    store.loadSubscribers(env.TELEGRAM_CHAT_ID),
  ]);
  const seenSet = new Set(seenList);
  const deadSubscribers = new Set<string>();

  let newCount = 0;
  let prefilteredCount = 0;
  let classifiedCount = 0;
  let skippedDuplicateEvents = 0;
  let seenItemsDirty = false;
  let seenEventsDirty = false;
  const sentAlerts: SentAlertRecord[] = [];

  for (const item of allItems) {
    if (seenSet.has(item.id)) continue;

    // Respect Workers Free Tier 50-subrequest budget & Gemini RPM limits
    if (
      classifiedCount >= MAX_CLASSIFY_PER_CYCLE ||
      sentAlerts.length >= MAX_ALERTS_PER_CYCLE
    ) {
      break;
    }

    newCount++;
    seenSet.add(item.id);
    seenList.push(item.id);
    seenItemsDirty = true;

    const pre = prefilterItem(item);
    if (!pre.passed) continue;

    prefilteredCount++;
    classifiedCount++;

    const classified = await classifyItemWithGemini(
      item,
      env.GEMINI_API_KEY,
      geminiModel,
      fetchFn,
    );
    if (!classified || !classified.isRelevant) continue;

    if (
      store.isDuplicateEvent(
        seenEvents,
        classified,
        item.highTrustOfficial,
        nowMs,
      )
    ) {
      skippedDuplicateEvents++;
      continue;
    }

    const html = formatAlertHtml(classified);

    if (!options.dryRun) {
      const activeRecipients = initialSubscribers.filter(
        (id) => !deadSubscribers.has(id),
      );
      if (env.TELEGRAM_BOT_TOKEN && activeRecipients.length > 0) {
        let deliveredCount = 0;
        let transientFailureCount = 0;

        for (const recipientId of activeRecipients) {
          try {
            await sendTelegramMessage(
              env.TELEGRAM_BOT_TOKEN,
              recipientId,
              html,
              fetchFn,
            );
            deliveredCount++;
          } catch (error) {
            if (
              error instanceof TelegramDeliveryError &&
              error.isPermanentUnreachable
            ) {
              deadSubscribers.add(recipientId);
              console.log(
                JSON.stringify({
                  message: "auto-unsubscribed unreachable chat",
                  chatId: recipientId,
                  status: error.status,
                }),
              );
            } else {
              transientFailureCount++;
              const msg = error instanceof Error ? error.message : String(error);
              errors.push(`telegram(${recipientId}): ${msg}`);
              console.error(
                JSON.stringify({
                  message: "failed to deliver telegram alert",
                  chatId: recipientId,
                  eventKey: classified.eventKey,
                  error: msg,
                }),
              );
            }
          }
        }

        // Only retry on next cron if ZERO recipients succeeded and there was a transient error
        if (deliveredCount === 0 && transientFailureCount > 0) {
          seenSet.delete(item.id);
          const idx = seenList.lastIndexOf(item.id);
          if (idx !== -1) seenList.splice(idx, 1);
          continue;
        }
      } else {
        console.log(
          JSON.stringify({
            message: "telegram credentials or subscribers missing; alert logged only",
            eventKey: classified.eventKey,
            product: classified.product,
          }),
        );
      }
    }

    store.recordSentEvent(seenEvents, classified, cooldownHours, nowMs);
    seenEventsDirty = true;

    sentAlerts.push({
      product: classified.product,
      eventType: classified.eventType,
      eventKey: classified.eventKey,
      titleUk: classified.titleUk,
      summaryUk: classified.summaryUk,
      postUrl: classified.postUrl,
      author: classified.author,
      sentAt: new Date().toISOString(),
    });
  }

  if (!options.dryRun) {
    if (deadSubscribers.size > 0) {
      await store.removeSubscribers([...deadSubscribers], env.TELEGRAM_CHAT_ID);
    }
    if (seenItemsDirty) {
      await store.saveSeenItems(seenList);
    }
    if (seenEventsDirty) {
      await store.saveSeenEvents(seenEvents);
    }
    const activeSourceIds = new Set<string>([
      ...BLUESKY_MIRROR_SOURCES.map((s) => s.id),
      ...STATUS_RSS_SOURCES.map((s) => s.id),
      ...GOOGLE_NEWS_RSS_SOURCES.map((s) => s.id),
      ...(enableGeminiSearch ? ["gemini:search"] : []),
    ]);
    await store.updateMeta({
      mode,
      runAt: startedAt,
      sourceHealth,
      newAlerts: sentAlerts,
      activeSourceIds,
    });
  }

  const finishedAt = new Date().toISOString();

  console.log(
    JSON.stringify({
      message: "monitor cycle complete",
      mode,
      fetchedCount: allItems.length,
      newCount,
      prefilteredCount,
      alertsSent: sentAlerts.length,
      skippedDuplicateEvents,
      errorCount: errors.length,
    }),
  );

  return {
    mode,
    startedAt,
    finishedAt,
    fetchedCount: allItems.length,
    newCount,
    prefilteredCount,
    alertsSent: sentAlerts.length,
    skippedDuplicateEvents,
    errors,
    sourceHealth,
  };
}
