export type Product = "Antigravity" | "Claude" | "Codex";

export type EventType =
  | "unplanned_reset"
  | "upcoming_special_reset"
  | "banked_reset"
  | "usage_boost";

export type SourceKind = "bluesky" | "rss" | "status_rss" | "gemini_search";

export type MonitorMode = "fast" | "search" | "all";

export interface RawItem {
  id: string;
  sourceId: string;
  sourceKind: SourceKind;
  productHint?: Product;
  author: string;
  title?: string;
  text: string;
  url: string;
  publishedAt: string;
  highTrustOfficial: boolean;
  classifyAll?: boolean;
  /** Text of the post this one answers: context for the classifier only. */
  replyTo?: string;
}

export interface ClassifiedAlert {
  isRelevant: boolean;
  product: Product;
  eventType: EventType;
  eventKey: string;
  titleUk: string;
  statusUk: string;
  summaryUk: string;
  howToClaimUk?: string | null;
  author: string;
  postUrl: string;
  publishedAt: string;
  sourceId: string;
}

export interface SourceHealth {
  sourceId: string;
  kind: SourceKind;
  ok: boolean;
  fetched: number;
  error?: string;
  checkedAt: string;
  latestPostAt?: string;
  /** Start of the current outage, and whether the admin was told about it. */
  failingSince?: string;
  failureReported?: boolean;
  silenceReported?: boolean;
}

export interface SentAlertRecord {
  product: Product;
  eventType: EventType;
  eventKey: string;
  titleUk: string;
  summaryUk: string;
  postUrl: string;
  author: string;
  sentAt: string;
}

export interface BotStateMeta {
  lastRunAt?: string;
  lastMode?: MonitorMode;
  totalAlertsSent: number;
  sources: Record<string, SourceHealth>;
  recentAlerts: SentAlertRecord[];
}

export interface MonitorCycleSummary {
  mode: MonitorMode;
  startedAt: string;
  finishedAt: string;
  fetchedCount: number;
  newCount: number;
  prefilteredCount: number;
  alertsSent: number;
  skippedDuplicateEvents: number;
  errors: string[];
  sourceHealth: SourceHealth[];
}
