import type { RssFeedConfig } from "../config/sources.js";
import { readBoundedText, sanitizeUrl } from "../security/guard.js";
import type { RawItem } from "../types.js";

const MAX_RSS_ITEMS = 12;
const MAX_RSS_RESPONSE_BYTES = 256 * 1024;

export function decodeXmlEntities(input: string): string {
  return input
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex: string) =>
      String.fromCodePoint(Number.parseInt(hex, 16)),
    )
    .replace(/&#(\d+);/g, (_, dec: string) =>
      String.fromCodePoint(Number.parseInt(dec, 10)),
    )
    .replace(/&apos;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");
}

function shortHash(input: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    h = Math.imul(h ^ input.charCodeAt(i), 0x01000193);
  }
  return (h >>> 0).toString(36);
}

function stripHtml(input: string): string {
  return input
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function extractTag(block: string, tagName: string): string | undefined {
  const re = new RegExp(
    `<${tagName}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${tagName}>`,
    "i",
  );
  const match = block.match(re);
  return match ? decodeXmlEntities(match[1]).trim() : undefined;
}

function extractAtomLink(block: string): string | undefined {
  const hrefMatch = block.match(/<link[^>]*\shref=["']([^"']+)["'][^>]*\/?>/i);
  if (hrefMatch) return decodeXmlEntities(hrefMatch[1]).trim();
  return extractTag(block, "link");
}

function unwrapBingNewsUrl(url: string): string {
  try {
    const parsed = new URL(url);
    if (
      parsed.hostname.endsWith("bing.com") &&
      parsed.pathname.includes("apiclick")
    ) {
      const target = parsed.searchParams.get("url");
      const safeTarget = sanitizeUrl(target);
      if (safeTarget) return safeTarget;
    }
  } catch {
    // Keep original URL
  }
  return url;
}

export function parseRssXml(
  xml: string,
  config: RssFeedConfig,
  maxAgeHours: number,
  nowMs: number = Date.now(),
): RawItem[] {
  const cutoffMs = nowMs - maxAgeHours * 3600_000;
  const items: RawItem[] = [];

  const isAtom = !/<item[\s>]/i.test(xml) && /<entry[\s>]/i.test(xml);
  const blockRe = isAtom
    ? /<entry[\s>][\s\S]*?<\/entry>/gi
    : /<item[\s>][\s\S]*?<\/item>/gi;

  const blocks = xml.match(blockRe) ?? [];

  for (const block of blocks.slice(0, MAX_RSS_ITEMS)) {
    const rawTitle = extractTag(block, "title");
    const rawLink = isAtom ? extractAtomLink(block) : extractTag(block, "link");
    const rawGuid = extractTag(block, isAtom ? "id" : "guid");
    const rawDate =
      extractTag(block, "pubDate") ??
      extractTag(block, "updated") ??
      extractTag(block, "published");
    const rawDesc =
      extractTag(block, "description") ??
      extractTag(block, "summary") ??
      extractTag(block, "content");
    const rawSource =
      extractTag(block, "source") ?? extractTag(block, "News:Source");

    const rawSafeUrl = sanitizeUrl(rawLink);
    if (!rawTitle || !rawSafeUrl) continue;
    const safeUrl = unwrapBingNewsUrl(rawSafeUrl);

    const publishedMs = rawDate ? Date.parse(rawDate) : nowMs;
    if (Number.isNaN(publishedMs) || publishedMs < cutoffMs) continue;

    const title = stripHtml(rawTitle);
    const description = rawDesc ? stripHtml(rawDesc) : "";
    const text =
      description && description !== title
        ? `${title}\n${description}`
        : title;

    const itemKey = (rawGuid || safeUrl).slice(0, 180);

    items.push({
      // A status incident keeps its guid while updates are appended to it
      id:
        config.kind === "status_rss"
          ? `${config.id}:${itemKey}:${shortHash(text)}`
          : `${config.id}:${itemKey}`,
      sourceId: config.id,
      sourceKind: config.kind,
      productHint: config.product,
      author: rawSource ? stripHtml(rawSource) : config.label,
      title,
      text,
      url: safeUrl,
      publishedAt: new Date(publishedMs).toISOString(),
      highTrustOfficial: config.highTrustOfficial,
    });
  }

  return items;
}

export async function fetchRssFeed(
  config: RssFeedConfig,
  maxAgeHours: number,
  fetchFn: typeof fetch = fetch,
  nowMs: number = Date.now(),
): Promise<RawItem[]> {
  const response = await fetchFn(config.url, {
    headers: {
      Accept: "application/rss+xml, application/xml, text/xml;q=0.9, */*;q=0.8",
      "User-Agent":
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
    },
    signal: AbortSignal.timeout(8_000),
  });

  if (!response.ok) {
    throw new Error(`RSS HTTP ${response.status} for ${config.id}`);
  }

  const xml = await readBoundedText(response, MAX_RSS_RESPONSE_BYTES);
  return parseRssXml(xml, config, maxAgeHours, nowMs);
}
