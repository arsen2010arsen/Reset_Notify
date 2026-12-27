import type {
  BotStateMeta,
  ClassifiedAlert,
  MonitorMode,
  SentAlertRecord,
  SourceHealth,
} from "../types.js";

const KEY_SEEN_ITEMS = "seen:items";
const KEY_SEEN_EVENTS = "seen:events";
const KEY_META_STATUS = "meta:status";
const KEY_SUBSCRIBERS = "subscribers:chats";

const MAX_SEEN_ITEMS = 1000;
const MAX_RECENT_ALERTS = 10;

export interface SeenEventsMap {
  [eventKey: string]: number; // expiresAtMs
}

export class StateStore {
  constructor(private readonly kv: KVNamespace) {}

  async loadSeenItems(): Promise<string[]> {
    const raw = await this.kv.get<string[]>(KEY_SEEN_ITEMS, "json");
    return Array.isArray(raw) ? raw : [];
  }

  async saveSeenItems(ids: string[]): Promise<void> {
    const bounded = ids.slice(-MAX_SEEN_ITEMS);
    await this.kv.put(KEY_SEEN_ITEMS, JSON.stringify(bounded));
  }

  async loadSeenEvents(nowMs: number = Date.now()): Promise<SeenEventsMap> {
    const raw = await this.kv.get<SeenEventsMap>(KEY_SEEN_EVENTS, "json");
    if (!raw || typeof raw !== "object") return {};

    const active: SeenEventsMap = {};
    for (const [k, expiresAt] of Object.entries(raw)) {
      if (typeof expiresAt === "number" && expiresAt > nowMs) {
        active[k] = expiresAt;
      }
    }
    return active;
  }

  async saveSeenEvents(events: SeenEventsMap): Promise<void> {
    await this.kv.put(KEY_SEEN_EVENTS, JSON.stringify(events));
  }

  isDuplicateEvent(
    events: SeenEventsMap,
    alert: ClassifiedAlert,
    highTrustOfficial: boolean,
    nowMs: number = Date.now(),
  ): boolean {
    const exactExpiry = events[alert.eventKey];
    if (typeof exactExpiry === "number" && exactExpiry > nowMs) {
      return true;
    }

    // For secondary news/search items, also deduplicate against same product+eventType on the same day
    // so multiple news outlets covering the exact same tweet do not spam Telegram.
    if (!highTrustOfficial) {
      const dayBucketKey = `bucket:${alert.product.toLowerCase()}:${alert.eventType}:${alert.publishedAt.slice(0, 10)}`;
      const bucketExpiry = events[dayBucketKey];
      if (typeof bucketExpiry === "number" && bucketExpiry > nowMs) {
        return true;
      }
    }

    return false;
  }

  recordSentEvent(
    events: SeenEventsMap,
    alert: ClassifiedAlert,
    cooldownHours: number,
    nowMs: number = Date.now(),
  ): void {
    let expiresAt = nowMs + cooldownHours * 3600_000;
    // A promo that ends next week must stay deduplicated until it ends
    const eventMs = Date.parse(alert.eventKey.match(/\d{4}-\d{2}-\d{2}$/)?.[0] ?? "");
    if (!Number.isNaN(eventMs)) {
      expiresAt = Math.max(
        expiresAt,
        Math.min(eventMs + 48 * 3600_000, nowMs + 30 * 24 * 3600_000),
      );
    }
    events[alert.eventKey] = expiresAt;

    const dayBucketKey = `bucket:${alert.product.toLowerCase()}:${alert.eventType}:${alert.publishedAt.slice(0, 10)}`;
    events[dayBucketKey] = Math.max(
      events[dayBucketKey] ?? 0,
      nowMs + 24 * 3600_000,
    );
  }

  async loadSubscribers(adminChatId?: string): Promise<string[]> {
    const raw = await this.kv.get<string[]>(KEY_SUBSCRIBERS, "json");
    if (!Array.isArray(raw)) {
      return adminChatId ? [adminChatId] : [];
    }
    return raw.filter((id): id is string => typeof id === "string" && id.length > 0);
  }

  async addSubscriber(
    chatId: string,
    adminChatId?: string,
    maxSubscribers: number = 35,
  ): Promise<{ added: boolean; count: number; limitReached: boolean }> {
    const current = await this.loadSubscribers(adminChatId);
    const set = new Set(current);
    const had = set.has(chatId);

    if (!had && set.size >= maxSubscribers && chatId !== adminChatId) {
      return { added: false, count: set.size, limitReached: true };
    }

    set.add(chatId);
    // Persist when adding a new subscriber OR initializing the KV key for the first time
    const rawExists = (await this.kv.get(KEY_SUBSCRIBERS)) !== null;
    if (!had || !rawExists) {
      await this.kv.put(KEY_SUBSCRIBERS, JSON.stringify([...set]));
    }
    return { added: !had, count: set.size, limitReached: false };
  }

  async removeSubscriber(
    chatId: string,
    adminChatId?: string,
  ): Promise<{ removed: boolean; count: number }> {
    const current = await this.loadSubscribers(adminChatId);
    const set = new Set(current);
    const removed = set.delete(chatId);
    if (removed) {
      await this.kv.put(KEY_SUBSCRIBERS, JSON.stringify([...set]));
    }
    return { removed, count: set.size };
  }

  async removeSubscribers(
    chatIds: string[],
    adminChatId?: string,
  ): Promise<void> {
    if (chatIds.length === 0) return;
    const current = await this.loadSubscribers(adminChatId);
    const set = new Set(current);
    let changed = false;
    for (const id of chatIds) {
      if (set.delete(id)) changed = true;
    }
    if (changed) {
      await this.kv.put(KEY_SUBSCRIBERS, JSON.stringify([...set]));
    }
  }

  async loadMeta(): Promise<BotStateMeta> {
    const raw = await this.kv.get<BotStateMeta>(KEY_META_STATUS, "json");
    if (!raw || typeof raw !== "object") {
      return {
        totalAlertsSent: 0,
        sources: {},
        recentAlerts: [],
      };
    }
    return {
      lastRunAt: raw.lastRunAt,
      lastMode: raw.lastMode,
      totalAlertsSent: typeof raw.totalAlertsSent === "number" ? raw.totalAlertsSent : 0,
      sources: raw.sources ?? {},
      recentAlerts: Array.isArray(raw.recentAlerts) ? raw.recentAlerts : [],
    };
  }

  async updateMeta(params: {
    mode: MonitorMode;
    runAt: string;
    sourceHealth: SourceHealth[];
    newAlerts: SentAlertRecord[];
    activeSourceIds?: Set<string>;
  }): Promise<BotStateMeta> {
    const meta = await this.loadMeta();
    meta.lastRunAt = params.runAt;
    meta.lastMode = params.mode;
    meta.totalAlertsSent += params.newAlerts.length;

    if (params.activeSourceIds) {
      for (const existingId of Object.keys(meta.sources)) {
        if (!params.activeSourceIds.has(existingId)) {
          delete meta.sources[existingId];
        }
      }
    }

    for (const sh of params.sourceHealth) {
      meta.sources[sh.sourceId] = sh;
    }

    if (params.newAlerts.length > 0) {
      meta.recentAlerts = [
        ...params.newAlerts,
        ...meta.recentAlerts,
      ].slice(0, MAX_RECENT_ALERTS);
    }

    await this.kv.put(KEY_META_STATUS, JSON.stringify(meta));
    return meta;
  }
}
