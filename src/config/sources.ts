import type { Product } from "../types.js";

export interface BlueskyMirrorConfig {
  id: string;
  handle: string;
  xHandle: string;
  /** Left out for a feed that covers several products. */
  product?: Product;
  /** Keep only posts matching this, for feeds that also publish articles. */
  only?: RegExp;
  highTrustOfficial: boolean;
  /** Announces resets in riddles: every post goes to the classifier. */
  classifyAll?: boolean;
  /** Independent reset tracker that quotes X accounts which have no mirror. */
  tracker?: boolean;
}

export interface RssFeedConfig {
  id: string;
  url: string;
  label: string;
  kind: "rss" | "status_rss";
  product?: Product;
  highTrustOfficial: boolean;
}

export const BLUESKY_MIRROR_SOURCES: readonly BlueskyMirrorConfig[] = [
  // Claude / Claude Code
  {
    id: "bsky:claudedevs",
    handle: "claudedevs-mirr.selfhosted.social",
    xHandle: "@ClaudeDevs",
    product: "Claude",
    highTrustOfficial: true,
    classifyAll: true,
  },
  {
    id: "bsky:bcherny",
    handle: "bcherny-mirr.selfhosted.social",
    xHandle: "@bcherny",
    product: "Claude",
    highTrustOfficial: true,
    classifyAll: true,
  },
  {
    id: "bsky:trq212",
    handle: "trq212-mirr.selfhosted.social",
    xHandle: "@trq212",
    product: "Claude",
    highTrustOfficial: true,
    classifyAll: true,
  },
  {
    id: "bsky:anthropicai",
    handle: "anthropicai.xmirror.bot",
    xHandle: "@AnthropicAI",
    product: "Claude",
    highTrustOfficial: true,
  },
  // OpenAI / Codex
  {
    id: "bsky:thsottiaux",
    handle: "thsottiaux-mirr.selfhosted.social",
    xHandle: "@thsottiaux",
    product: "Codex",
    highTrustOfficial: true,
    classifyAll: true,
  },
  {
    id: "bsky:thsottiaux-eurosky",
    handle: "thsottiaux-bot.eurosky.social",
    xHandle: "@thsottiaux",
    product: "Codex",
    highTrustOfficial: true,
    classifyAll: true,
  },
  {
    id: "bsky:openai",
    handle: "openai.xmirror.bot",
    xHandle: "@OpenAI",
    product: "Codex",
    highTrustOfficial: true,
  },
  {
    id: "bsky:sama",
    handle: "sama-mirr.selfhosted.social",
    xHandle: "@sama",
    product: "Codex",
    highTrustOfficial: true,
  },
  // Trackers: @_mohansolo and @claudeai have no mirror of their own
  {
    id: "tracker:gemini-resets",
    handle: "gemini-resets.com",
    xHandle: "gemini-resets.com",
    product: "Antigravity",
    highTrustOfficial: false,
    tracker: true,
  },
  {
    id: "tracker:claude-reset",
    handle: "claude-reset.com",
    xHandle: "claude-reset.com",
    product: "Claude",
    highTrustOfficial: false,
    tracker: true,
  },
  // Second, independent operator in case a tracker above stops
  {
    id: "tracker:limitdigest",
    handle: "limitdigest.bsky.social",
    xHandle: "limitdigest.com",
    only: /^(claude|codex|gemini|antigravity)\b[^\n(]{0,30}(limits reset|banked reset)/i,
    highTrustOfficial: false,
    tracker: true,
  },
];

export const STATUS_RSS_SOURCES: readonly RssFeedConfig[] = [
  {
    id: "status:claude",
    url: "https://status.claude.com/history.rss",
    label: "Claude Status",
    kind: "status_rss",
    product: "Claude",
    highTrustOfficial: true,
  },
  {
    id: "status:openai",
    url: "https://status.openai.com/history.rss",
    label: "OpenAI Status",
    kind: "status_rss",
    product: "Codex",
    highTrustOfficial: true,
  },
];

export const GOOGLE_NEWS_RSS_SOURCES: readonly RssFeedConfig[] = [
  {
    id: "bing:antigravity",
    url: "https://www.bing.com/news/search?q=Antigravity+(reset+OR+quota+OR+limit+OR+holiday+OR+surprise)&format=rss&mkt=en-US&qft=sortbydate%3d%221%22",
    label: "Bing News — Antigravity",
    kind: "rss",
    product: "Antigravity",
    highTrustOfficial: false,
  },
  {
    id: "bing:claude",
    url: "https://www.bing.com/news/search?q=Claude+(reset+OR+%222x+usage%22+OR+%22usage+limit%22+OR+%22rate+limit%22)&format=rss&mkt=en-US&qft=sortbydate%3d%221%22",
    label: "Bing News — Claude",
    kind: "rss",
    product: "Claude",
    highTrustOfficial: false,
  },
  {
    id: "bing:codex",
    url: "https://www.bing.com/news/search?q=Codex+(reset+OR+%22usage+limit%22+OR+%22rate+limit%22+OR+banked)&format=rss&mkt=en-US&qft=sortbydate%3d%221%22",
    label: "Bing News — Codex",
    kind: "rss",
    product: "Codex",
    highTrustOfficial: false,
  },
  {
    id: "rss:9to5google",
    url: "https://9to5google.com/feed/",
    label: "9to5Google",
    kind: "rss",
    highTrustOfficial: false,
  },
  {
    id: "rss:testingcatalog",
    url: "https://www.testingcatalog.com/rss/",
    label: "TestingCatalog",
    kind: "rss",
    highTrustOfficial: false,
  },
  {
    id: "rss:techcrunch-ai",
    url: "https://techcrunch.com/category/artificial-intelligence/feed/",
    label: "TechCrunch AI",
    kind: "rss",
    highTrustOfficial: false,
  },
  {
    id: "rss:xda",
    url: "https://www.xda-developers.com/feed/",
    label: "XDA Developers",
    kind: "rss",
    highTrustOfficial: false,
  },
];

export const OFFICIAL_ACCOUNTS_BY_PRODUCT: Record<Product, readonly string[]> = {
  Antigravity: ["@antigravity", "@_mohansolo", "@GoogleDeepMind"],
  Claude: ["@ClaudeDevs", "@claudeai", "@AnthropicAI", "@bcherny", "@trq212"],
  Codex: ["@thsottiaux", "@OpenAIDevs", "@OpenAI", "@sama"],
};
