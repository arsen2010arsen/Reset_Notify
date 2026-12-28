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
import {
  classifyItemWithGemini,
  ClassifierUnavailableError,
} from "./classifier.js";
import { trackSourceHealth } from "./health.js";
import { classifyRank, prefilterItem } from "./prefilter.js";

const MAX_CLASSIFY_PER_CYCLE = 5;
const MAX_ALERTS_PER_CYCLE = 3;
// Free tier allows 50 external subrequests; sources and Gemini take about 20
const MAX_SENDS_PER_CYCLE = 30;
const CONTEXT_MS = 72 * 3600_000;

export interface RunCycleOptions {
  dryRun?: boolean;
  fetchFn?: typeof fetch;
  nowMs?: number;
}

function parsePositiveInt(val: string | undefined, fallback: number): number {
  const n = Number.parseInt(val ?? "", 10);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

/** Same tweet from two mirrors: same author, minute and opening words. */
function mirrorFingerprint(item: RawItem): string | null {
  if (item.sourceKind !== "bluesky") return null;
  const head = item.text
    .toLowerCase()
    .replace(/https?:\/\/\S+/g, "")
    .replace(/[^\p{L}\p{N}]+/gu, "")
    .slice(0, 40);
  return `fp:${item.author}:${item.publishedAt.slice(0, 16)}:${head}`;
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
            let latestPostAt: string | undefined;
            const items = await fetchBlueskyMirror(
              cfg,
              maxAgeHours,
              fetchFn,
              nowMs,
              (iso) => {
                latestPostAt = iso;
              },
            );
            allItems.push(...items);
            sourceHealth.push({
              latestPostAt,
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
            const items = await fetchRssFeed(cfg, maxAgeHours, fetchFn, nowMs);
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
    const bingSources = GOOGLE_NEWS_RSS_SOURCES.filter((c) =>
      c.id.startsWith("bing:"),
    );
    const otherRssSources = GOOGLE_NEWS_RSS_SOURCES.filter(
      (c) => !c.id.startsWith("bing:"),
    );

    // Fetch Bing News RSS sequentially with brief pacing
    tasks.push(
      (async () => {
        for (let i = 0; i < bingSources.length; i++) {
          const cfg = bingSources[i];
          if (i > 0 && fetchFn === fetch) {
            await new Promise((resolve) => setTimeout(resolve, 400));
          }
          const checkedAt = new Date().toISOString();
          try {
            const items = await fetchRssFeed(cfg, maxAgeHours, fetchFn, nowMs);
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
            const items = await fetchRssFeed(cfg, maxAgeHours, fetchFn, nowMs);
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

  // Only a few posts are classified per cycle, so likely announcements go first.
  // Official posts still beat news articles in cross-source deduplication.
  allItems.sort(
    (a, b) =>
      classifyRank(a) - classifyRank(b) ||
      Number(b.highTrustOfficial) - Number(a.highTrustOfficial) ||
      Date.parse(b.publishedAt) - Date.parse(a.publishedAt),
  );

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
  // What was already promised lets the model read a riddle like "it's done"
  let recentContext: string[] | undefined;
  const loadRecentContext = async () =>
    (recentContext ??= (await store.loadMeta()).recentAlerts
      .filter((a) => nowMs - Date.parse(a.sentAt) < CONTEXT_MS)
      .slice(0, 5)
      .map((a) => `- ${a.sentAt} ${a.product} ${a.eventType}: ${a.summaryUk.slice(0, 200)}`));
  const maxAlerts = Math.max(
    1,
    Math.min(
      MAX_ALERTS_PER_CYCLE,
      Math.floor(MAX_SENDS_PER_CYCLE / Math.max(1, initialSubscribers.length)),
    ),
  );

  // Only items with a final outcome are remembered; the rest are retried next cycle
  const markSeen = (...ids: Array<string | null>) => {
    for (const id of ids) {
      if (!id || seenSet.has(id)) continue;
      seenSet.add(id);
      seenList.push(id);
      seenItemsDirty = true;
    }
  };

  for (const item of allItems) {
    if (seenSet.has(item.id)) continue;

    const fingerprint = mirrorFingerprint(item);
    if (fingerprint && seenSet.has(fingerprint)) {
      markSeen(item.id);
      continue;
    }

    // Respect Workers Free Tier 50-subrequest budget & Gemini RPM limits
    if (
      classifiedCount >= MAX_CLASSIFY_PER_CYCLE ||
      sentAlerts.length >= maxAlerts
    ) {
      break;
    }

    newCount++;

    const pre = prefilterItem(item);
    if (!pre.passed) {
      markSeen(item.id);
      continue;
    }

    prefilteredCount++;
    classifiedCount++;

    let classified;
    try {
      classified = await classifyItemWithGemini(
        item,
        env.GEMINI_API_KEY,
        geminiModel,
        fetchFn,
        await loadRecentContext(),
      );
    } catch (error) {
      if (!(error instanceof ClassifierUnavailableError)) throw error;
      errors.push(`classifier(${item.sourceId}): ${error.message}`);
      continue;
    }
    if (!classified || !classified.isRelevant) {
      markSeen(item.id, fingerprint);
      continue;
    }

    if (
      store.isDuplicateEvent(
        seenEvents,
        classified,
        item.highTrustOfficial,
        nowMs,
      )
    ) {
      skippedDuplicateEvents++;
      markSeen(item.id, fingerprint);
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

    markSeen(item.id, fingerprint);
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
    const previous = (await store.loadMeta()).sources;
    const health = trackSourceHealth(previous, sourceHealth, nowMs);
    let checked = health.sources;
    if (health.notice && env.TELEGRAM_BOT_TOKEN && env.TELEGRAM_CHAT_ID) {
      try {
        await sendTelegramMessage(env.TELEGRAM_BOT_TOKEN, env.TELEGRAM_CHAT_ID, health.notice, fetchFn);
      } catch (error) {
        console.error(
          JSON.stringify({
            message: "failed to send source health notice",
            error: error instanceof Error ? error.message : String(error),
          }),
        );
        // Not delivered: forget the "reported" marks so the next cycle tries again
        checked = checked.map((s) => ({
          ...s,
          failureReported: previous[s.sourceId]?.failureReported,
          silenceReported: previous[s.sourceId]?.silenceReported,
        }));
      }
    }
    await store.updateMeta({
      mode,
      runAt: startedAt,
      sourceHealth: checked,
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
      // Without the text a bad cycle cannot be diagnosed later
      errors: errors.slice(0, 8).map((e) => e.slice(0, 160)),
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
