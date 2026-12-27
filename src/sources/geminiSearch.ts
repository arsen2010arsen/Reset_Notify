import { readBoundedText, sanitizeUrl } from "../security/guard.js";
import type { Product, RawItem } from "../types.js";

const MAX_GEMINI_RESPONSE_BYTES = 128 * 1024;

interface GeminiSearchCandidate {
  content?: {
    parts?: Array<{ text?: string }>;
  };
  groundingMetadata?: {
    groundingChunks?: Array<{
      web?: {
        uri?: string;
        title?: string;
      };
    }>;
  };
}

interface GeminiResponse {
  candidates?: GeminiSearchCandidate[];
}

interface SearchHitJson {
  product?: string;
  author?: string;
  summary?: string;
  url?: string;
  publishedAt?: string;
}

const VALID_PRODUCTS = new Set<Product>(["Antigravity", "Claude", "Codex"]);

function extractJsonArray(text: string): SearchHitJson[] {
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1].trim() : text.trim();

  const start = candidate.indexOf("[");
  const end = candidate.lastIndexOf("]");
  if (start === -1 || end === -1 || end <= start) return [];

  try {
    const parsed: unknown = JSON.parse(candidate.slice(start, end + 1));
    return Array.isArray(parsed) ? (parsed as SearchHitJson[]) : [];
  } catch {
    return [];
  }
}

function isSafeHttpUrl(url: string | null | undefined): url is string {
  return sanitizeUrl(url) !== null;
}

export function parseGeminiSearchResponse(
  data: GeminiResponse,
  nowIso: string = new Date().toISOString(),
): RawItem[] {
  const candidate = data.candidates?.[0];
  const rawText = (candidate?.content?.parts ?? [])
    .map((p) => p.text ?? "")
    .join("\n")
    .trim();

  if (!rawText) return [];

  const groundingUrls = (candidate?.groundingMetadata?.groundingChunks ?? [])
    .map((c) => c.web?.uri)
    .filter(isSafeHttpUrl);

  const hits = extractJsonArray(rawText);
  const items: RawItem[] = [];

  for (let i = 0; i < hits.length; i++) {
    const hit = hits[i];
    if (!hit || typeof hit.summary !== "string" || !hit.summary.trim()) continue;

    const product = VALID_PRODUCTS.has(hit.product as Product)
      ? (hit.product as Product)
      : undefined;

    const url = isSafeHttpUrl(hit.url)
      ? hit.url
      : groundingUrls[i] ?? groundingUrls[0];
    if (!url) continue;

    const parsedDate = hit.publishedAt ? Date.parse(hit.publishedAt) : Number.NaN;
    const publishedAt = Number.isNaN(parsedDate)
      ? nowIso
      : new Date(parsedDate).toISOString();

    const author =
      typeof hit.author === "string" && hit.author.trim()
        ? hit.author.trim()
        : "Gemini Search";

    const idSlug = `${product ?? "unknown"}:${url.slice(0, 140)}`;

    items.push({
      id: `gemini_search:${idSlug}`,
      sourceId: "gemini:search",
      sourceKind: "gemini_search",
      productHint: product,
      author,
      text: hit.summary.trim(),
      url,
      publishedAt,
      highTrustOfficial: author.startsWith("@"),
    });
  }

  return items;
}

const GROUNDING_REDIRECT_HOST = "vertexaisearch.cloud.google.com";

async function resolveGroundingRedirect(
  url: string,
  fetchFn: typeof fetch,
): Promise<string> {
  try {
    const parsed = new URL(url);
    if (parsed.hostname !== GROUNDING_REDIRECT_HOST) return url;

    const resp = await fetchFn(url, {
      method: "HEAD",
      redirect: "manual",
      signal: AbortSignal.timeout(4_000),
    });
    const location = resp.headers.get("location");
    if (isSafeHttpUrl(location)) return location;
  } catch {
    // Keep original URL on timeout/network failure
  }
  return url;
}

export async function fetchGeminiSearchAnnouncements(
  apiKey: string,
  model: string,
  nowIso: string = new Date().toISOString(),
  fetchFn: typeof fetch = fetch,
): Promise<RawItem[]> {
  const todayUtc = nowIso.slice(0, 10);
  const prompt = [
    `Current UTC date: ${todayUtc}.`,
    "Search the web and X/Twitter posts from the LAST 24 HOURS ONLY for OFFICIAL announcements about:",
    "1. Google Antigravity (@antigravity, @_mohansolo, @GoogleDeepMind) — unplanned quota reset, holiday reset, bonus refill, or temporary usage boost.",
    "2. Claude / Claude Code (@ClaudeDevs, @claudeai, @AnthropicAI, @bcherny, @trq212) — unplanned rate limit reset, global reset, banked reset, or temporary 2x usage promotion.",
    "3. OpenAI Codex (@thsottiaux, @OpenAIDevs, @OpenAI, @sama) — unplanned usage limit reset, global reset, banked reset, or temporary 2x/bonus usage promotion.",
    "",
    "STRICT EXCLUSIONS:",
    "- Do NOT include regular default personal 5-hour or weekly reset schedules or 'how limits work' explainers.",
    "- Do NOT include announcements older than 24 hours.",
    "- If there are NO new official announcements in the last 24 hours, return an empty JSON array: [].",
    "",
    "Return ONLY a JSON array (no extra prose) where each element has:",
    '{"product": "Antigravity" | "Claude" | "Codex", "author": "@handle or official source", "summary": "exact facts of the announcement including how to claim and dates", "url": "direct x.com post URL or official announcement URL", "publishedAt": "ISO-8601 date"}',
  ].join("\n");

  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;

  // Note: Do NOT pass responseMimeType alongside google_search on Gemini 2.5 models
  const response = await fetchFn(endpoint, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      contents: [{ role: "user", parts: [{ text: prompt }] }],
      tools: [{ google_search: {} }],
      generationConfig: {
        temperature: 0.1,
      },
    }),
    signal: AbortSignal.timeout(15_000),
  });

  if (!response.ok) {
    const errText = await response.text().catch(() => "");
    throw new Error(
      `Gemini Search HTTP ${response.status}: ${errText.slice(0, 200)}`,
    );
  }

  const rawBody = await readBoundedText(response, MAX_GEMINI_RESPONSE_BYTES);
  const data = JSON.parse(rawBody) as GeminiResponse;
  const items = parseGeminiSearchResponse(data, nowIso);

  // Resolve ephemeral Google grounding redirect URLs to stable final URLs
  await Promise.all(
    items.map(async (item) => {
      const resolved = await resolveGroundingRedirect(item.url, fetchFn);
      if (resolved !== item.url) {
        item.url = resolved;
        item.id = `gemini_search:${item.productHint ?? "unknown"}:${resolved.slice(0, 140)}`;
      }
    }),
  );

  return items;
}
