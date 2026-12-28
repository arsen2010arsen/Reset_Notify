import type { Product, RawItem } from "../types.js";

const STRONG_SPECIAL_PHRASES = [
  /\bholiday\s+(reset|surprise|gift|bonus)\b/i,
  /\bchristmas\s+reset\b/i,
  /\bbanked\s+resets?\b/i,
  /\b(free|bonus|global|emergency|one-time|manual|complimentary|extra)\s+(usage\s+|rate\s+|quota\s+)?(limit\s+)?resets?\b/i,
  /\breset\s+(everyone'?s|all|your)\s+(5-?hour|weekly|usage|rate|gemini|claude|codex)?\s*(limits?|quotas?)\b/i,
  /\b(reset|resets|resetting|refill|refilled|replenish|replenished)\s+.{0,40}\b(quota|quotas|rate\s+limits?|usage\s+limits?|limits?)\b/i,
  /\b(quota|quotas|rate\s+limits?|usage\s+limits?)\s+.{0,30}\b(reset|resets|resetting|refill|refilled|replenish|replenished|doubled|cleared|wiped)\b/i,
  /\b(2x|double|doubled|doubling|3x|boosted|extra)\s+(claude\s+|codex\s+|antigravity\s+|gemini\s+)?(usage|limits?|quotas?)\b/i,
  /\b(usage|limit|quota)\s+(boost|bonus|promo|promotion|refill)\b/i,
  /\bredeem\s+reset\b/i,
  /\breset\s+for\s+free\b/i,
  /\breset,\s*on\s+us\b/i,
];

const WEAK_RESET_ACTION =
  /\b(reset|resets|resetting|refill|refilled|replenish|replenished|refresh|refreshed|refreshing|fresh|clear|cleared|clearing|wipe|wiped|wiping|lift|lifted|lifting|extra|increase|increased|raise|raising|top-?up|2x|3x|double|doubled|doubling|boost|bonus|banked)\b/i;

const LIMIT_DOMAIN_WORD =
  /\b(quota|quotas|rate\s*limit|usage\s*limit|usage\s*cap|usage\s*window|usage\s*windows|weekly\s*limit|5-?hour|limit|limits|usage)\b/i;

const PRODUCT_KEYWORDS: Record<Product, RegExp> = {
  Antigravity: /\b(antigravity|_mohansolo|mohansolo|varun\s+mohan)\b/i,
  Claude: /\b(claude|anthropic|claudedevs|bcherny|trq212)\b/i,
  Codex: /\b(codex|thsottiaux|openaidevs)\b/i,
};

const GENERAL_OPENAI_LIMIT_RE =
  /\b(codex|chatgpt|openai)\b/i;

// Reject evergreen explainers / personal default schedule articles unless a strong special phrase is present
const EXPLAINER_NOISE_PATTERNS = [
  /\bwhen\s+(they|do|does)\s+.*reset\b/i,
  /\bhow\s+.*(rate|usage)\s+limits?\s+work\b/i,
  /\b(rate|usage)\s+limits?\s+explained\b/i,
  /\bpricing\s+guide\b/i,
  /\breset\s+schedule\s+on\s+each\s+plan\b/i,
  /\bwhen\s+limits?\s+reset\s+on\s+each\s+plan\b/i,
  /\bmy\s+(5-?hour|weekly)\s+limit\s+resets?\b/i,
  /\brolling\s+5-?hour\s+window\s+explained\b/i,
];

export function detectProductHint(item: RawItem): Product | undefined {
  const haystack = `${item.title ?? ""}\n${item.text}\n${item.author}`;
  if (PRODUCT_KEYWORDS.Antigravity.test(haystack)) return "Antigravity";
  if (PRODUCT_KEYWORDS.Claude.test(haystack)) return "Claude";
  if (PRODUCT_KEYWORDS.Codex.test(haystack)) return "Codex";
  return item.productHint;
}

export interface PrefilterResult {
  passed: boolean;
  reason: string;
}

// Official accounts announce casually; let Gemini judge anything limit-shaped
const OFFICIAL_SIGNAL_RE =
  /\b(reset\w*|refill\w*|replenish\w*|restor\w+|limits?|usage|quotas?|\d+x(?:ing|ed)?|doubl\w+|banked|surprise|tank|meters?|button)\b|\bback\s+to\s+(full|100)/i;

const NON_LIMIT_RESET_NOISE =
  /\b(git\s+reset|hard\s+reset|soft\s+reset|password\s+reset|factory\s+reset|reset\s+your\s+password|reset\s+the\s+context|context\s+reset)\b/i;

/** Lead posts and trackers that talk about limits go to the classifier first. */
export function classifyRank(item: RawItem): number {
  const signal = OFFICIAL_SIGNAL_RE.test(item.text);
  if (item.sourceId.startsWith("tracker:") || (item.highTrustOfficial && signal)) return 0;
  return item.highTrustOfficial ? 1 : 2;
}

export function prefilterItem(item: RawItem): PrefilterResult {
  const haystack = `${item.title ?? ""}\n${item.text}`.trim();
  if (!haystack) {
    return { passed: false, reason: "empty_text" };
  }

  // No word list can predict "something was pressed": let Gemini read everything
  if (item.classifyAll) {
    return { passed: true, reason: "lead_account" };
  }

  // Gemini search items already come from a targeted search prompt; still guard against explainers
  const hasStrongPhrase = STRONG_SPECIAL_PHRASES.some((re) =>
    re.test(haystack),
  );

  // Reject explainer noise unless a strong promo/unplanned reset phrase is also explicitly present
  if (!hasStrongPhrase) {
    for (const noiseRe of EXPLAINER_NOISE_PATTERNS) {
      if (noiseRe.test(haystack)) {
        return { passed: false, reason: "explainer_noise" };
      }
    }
  }

  // Require product relevance for non-official or multi-product sources
  const detectedProduct = detectProductHint(item);
  if (!detectedProduct) {
    if (!GENERAL_OPENAI_LIMIT_RE.test(haystack)) {
      return { passed: false, reason: "no_target_product" };
    }
  }

  if (
    item.highTrustOfficial &&
    item.sourceKind === "bluesky" &&
    OFFICIAL_SIGNAL_RE.test(haystack) &&
    !NON_LIMIT_RESET_NOISE.test(haystack)
  ) {
    return { passed: true, reason: "official_signal" };
  }

  // For OpenAI/sama general mirrors, avoid non-Codex noise unless Codex or explicit limit reset is mentioned
  if (
    (item.sourceId === "bsky:openai" || item.sourceId === "bsky:sama") &&
    !PRODUCT_KEYWORDS.Codex.test(haystack) &&
    !hasStrongPhrase
  ) {
    return { passed: false, reason: "general_openai_no_codex_or_reset" };
  }

  if (hasStrongPhrase) {
    return { passed: true, reason: "strong_phrase" };
  }

  if (WEAK_RESET_ACTION.test(haystack) && LIMIT_DOMAIN_WORD.test(haystack)) {
    return { passed: true, reason: "weak_action_plus_limit" };
  }

  return { passed: false, reason: "no_reset_signal" };
}
