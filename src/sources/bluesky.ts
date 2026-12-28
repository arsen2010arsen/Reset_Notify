import type { BlueskyMirrorConfig } from "../config/sources.js";
import { readBoundedText, sanitizeUrl } from "../security/guard.js";
import type { RawItem } from "../types.js";

const MAX_BSKY_RESPONSE_BYTES = 256 * 1024;
// Mirrors can lag by a day or two; older originals are history, not news
const MAX_ORIGINAL_AGE_HOURS = 72;

interface BskyFacet {
  features?: Array<{
    $type?: string;
    uri?: string;
  }>;
}

interface BskyRecord {
  text?: string;
  createdAt?: string;
  facets?: BskyFacet[];
  embed?: {
    external?: {
      uri?: string;
      title?: string;
      description?: string;
    };
    record?: {
      value?: {
        text?: string;
      };
    };
  };
}

interface BskyFeedItem {
  post?: {
    uri?: string;
    indexedAt?: string;
    record?: BskyRecord;
    embed?: {
      external?: {
        uri?: string;
        title?: string;
        description?: string;
      };
      record?: {
        value?: {
          text?: string;
        };
      };
    };
  };
}

interface BskyAuthorFeedResponse {
  feed?: BskyFeedItem[];
}

const X_STATUS_URL_RE =
  /https?:\/\/(?:x\.com|twitter\.com)\/[A-Za-z0-9_]+\/status\/\d+/i;

function extractXStatusUrl(record: BskyRecord, postEmbed?: BskyFeedItem["post"]): string | null {
  if (record.facets) {
    for (const facet of record.facets) {
      for (const feature of facet.features ?? []) {
        if (feature.uri && X_STATUS_URL_RE.test(feature.uri)) {
          return feature.uri;
        }
      }
    }
  }

  const externalUri =
    record.embed?.external?.uri ?? postEmbed?.embed?.external?.uri;
  if (externalUri && X_STATUS_URL_RE.test(externalUri)) {
    return externalUri;
  }

  if (record.text) {
    const match = record.text.match(X_STATUS_URL_RE);
    if (match) return match[0];
  }

  return null;
}

function extractRkey(atUri: string): string | null {
  const parts = atUri.split("/");
  const last = parts[parts.length - 1];
  return last && last.length > 0 ? last : null;
}

export function parseBlueskyFeed(
  data: BskyAuthorFeedResponse,
  config: BlueskyMirrorConfig,
  maxAgeHours: number,
  nowMs: number = Date.now(),
): RawItem[] {
  const cutoffMs = nowMs - maxAgeHours * 3600_000;
  const originalCutoffMs =
    nowMs - Math.max(maxAgeHours, MAX_ORIGINAL_AGE_HOURS) * 3600_000;
  const items: RawItem[] = [];

  for (const entry of data.feed ?? []) {
    const post = entry.post;
    const record = post?.record;
    if (!post?.uri || !record) continue;

    const publishedAt = record.createdAt ?? post.indexedAt;
    if (!publishedAt) continue;

    const publishedMs = Date.parse(publishedAt);
    if (Number.isNaN(publishedMs) || publishedMs < originalCutoffMs) continue;
    const indexedMs = Date.parse(post.indexedAt ?? "") || publishedMs;
    if (Math.max(publishedMs, indexedMs) < cutoffMs) continue;

    const rkey = extractRkey(post.uri);
    if (!rkey) continue;

    const parts: string[] = [];
    if (record.text?.trim()) parts.push(record.text.trim());

    const ext = record.embed?.external ?? post.embed?.external;
    if (ext?.title?.trim()) parts.push(ext.title.trim());
    if (ext?.description?.trim()) parts.push(ext.description.trim());

    const quotedText =
      record.embed?.record?.value?.text ?? post.embed?.record?.value?.text;
    if (quotedText?.trim()) parts.push(`Quoted: ${quotedText.trim()}`);

    const text = parts.join("\n");
    if (!text) continue;

    const xUrl = extractXStatusUrl(record, post);
    const url =
      sanitizeUrl(xUrl) ??
      `https://bsky.app/profile/${config.handle}/post/${rkey}`;

    items.push({
      id: `${config.id}:${rkey}`,
      sourceId: config.id,
      sourceKind: "bluesky",
      productHint: config.product,
      author: config.xHandle,
      text,
      url,
      publishedAt: new Date(publishedMs).toISOString(),
      highTrustOfficial: config.highTrustOfficial,
      classifyAll: config.classifyAll,
    });
  }

  return items;
}

export async function fetchBlueskyMirror(
  config: BlueskyMirrorConfig,
  maxAgeHours: number,
  fetchFn: typeof fetch = fetch,
  nowMs: number = Date.now(),
  onLatestPost?: (iso: string) => void,
): Promise<RawItem[]> {
  const endpoint = `https://public.api.bsky.app/xrpc/app.bsky.feed.getAuthorFeed?actor=${encodeURIComponent(config.handle)}&limit=25`;
  const response = await fetchFn(endpoint, {
    headers: {
      Accept: "application/json",
      "User-Agent": "ResetNotifyBot/1.0",
    },
    signal: AbortSignal.timeout(8_000),
  });

  if (!response.ok) {
    throw new Error(`Bluesky HTTP ${response.status} for ${config.handle}`);
  }

  const rawText = await readBoundedText(response, MAX_BSKY_RESPONSE_BYTES);
  const data = JSON.parse(rawText) as BskyAuthorFeedResponse;
  const latest = Math.max(
    0,
    ...(data.feed ?? []).map((e) => Date.parse(e.post?.indexedAt ?? "") || 0),
  );
  if (latest > 0) onLatestPost?.(new Date(latest).toISOString());
  return parseBlueskyFeed(data, config, maxAgeHours, nowMs);
}
