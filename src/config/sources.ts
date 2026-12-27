import type { Product } from "../types.js";

export interface BlueskyMirrorConfig {
  id: string;
  handle: string;
  xHandle: string;
  product: Product;
  highTrustOfficial: boolean;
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
  },
  {
    id: "bsky:bcherny",
    handle: "bcherny-mirr.selfhosted.social",
    xHandle: "@bcherny",
    product: "Claude",
    highTrustOfficial: true,
  },
  {
    id: "bsky:trq212",
    handle: "trq212-mirr.selfhosted.social",
    xHandle: "@trq212",
    product: "Claude",
    highTrustOfficial: true,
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
  },
  {
    id: "bsky:thsottiaux-eurosky",
    handle: "thsottiaux-bot.eurosky.social",
    xHandle: "@thsottiaux",
    product: "Codex",
    highTrustOfficial: true,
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
    id: "gnews:antigravity",
    url: "https://news.google.com/rss/search?q=(%22Google+Antigravity%22+OR+Antigravity)+(quota+OR+limit+OR+reset+OR+holiday+OR+2x)+when:1d&hl=en-US&gl=US&ceid=US:en",
    label: "Google News — Antigravity",
    kind: "rss",
    product: "Antigravity",
    highTrustOfficial: false,
  },
  {
    id: "gnews:antigravity-devs",
    url: "https://news.google.com/rss/search?q=(%22antigravity%22+OR+%22Varun+Mohan%22)+(reset+OR+quota+OR+limit+OR+surprise+OR+bonus)+when:1d&hl=en-US&gl=US&ceid=US:en",
    label: "Google News — Antigravity Devs",
    kind: "rss",
    product: "Antigravity",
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
    id: "gnews:claude",
    url: "https://news.google.com/rss/search?q=(Claude+OR+%22Claude+Code%22+OR+Anthropic)+(reset+OR+%222x+usage%22+OR+%22usage+limit%22+OR+%22rate+limit%22)+when:1d&hl=en-US&gl=US&ceid=US:en",
    label: "Google News — Claude",
    kind: "rss",
    product: "Claude",
    highTrustOfficial: false,
  },
  {
    id: "gnews:codex",
    url: "https://news.google.com/rss/search?q=(%22OpenAI+Codex%22+OR+Codex)+(reset+OR+%22usage+limit%22+OR+%22rate+limit%22+OR+banked+OR+2x)+when:1d&hl=en-US&gl=US&ceid=US:en",
    label: "Google News — Codex",
    kind: "rss",
    product: "Codex",
    highTrustOfficial: false,
  },
];

export const OFFICIAL_ACCOUNTS_BY_PRODUCT: Record<Product, readonly string[]> = {
  Antigravity: ["@antigravity", "@_mohansolo", "@GoogleDeepMind"],
  Claude: ["@ClaudeDevs", "@claudeai", "@AnthropicAI", "@bcherny", "@trq212"],
  Codex: ["@thsottiaux", "@OpenAIDevs", "@OpenAI", "@sama"],
};
