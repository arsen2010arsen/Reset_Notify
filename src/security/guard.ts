export const SECURITY_HEADERS: Record<string, string> = {
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
  "Referrer-Policy": "no-referrer",
  "Cache-Control": "no-store",
};

export function jsonResponse(
  body: unknown,
  status: number = 200,
  extraHeaders: Record<string, string> = {},
): Response {
  return Response.json(body, {
    status,
    headers: {
      ...SECURITY_HEADERS,
      ...extraHeaders,
    },
  });
}

export function sanitizeUrl(url: string | null | undefined): string | null {
  if (!url) return null;
  const trimmed = url.trim();
  if (!trimmed || trimmed.length > 500) return null;
  if (/[\r\n\t\0]/.test(trimmed)) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
      return null;
    }
    return parsed.toString();
  } catch {
    return null;
  }
}

/**
 * Streams a Response body up to `maxBytes` so a huge/malicious upstream feed
 * cannot exhaust the 128 MB Cloudflare Workers memory limit.
 */
export async function readBoundedText(
  response: Response,
  maxBytes: number,
): Promise<string> {
  if (!response.body) {
    return "";
  }

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;

      if (total + value.byteLength > maxBytes) {
        const remaining = maxBytes - total;
        if (remaining > 0) {
          chunks.push(value.subarray(0, remaining));
          total += remaining;
        }
        await reader.cancel();
        break;
      }

      chunks.push(value);
      total += value.byteLength;
    }
  } finally {
    reader.releaseLock();
  }

  const combined = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder("utf-8", { fatal: false }).decode(combined);
}

export async function readBoundedRequestJson<T>(
  request: Request,
  maxBytes: number,
): Promise<{ ok: true; data: T } | { ok: false; status: number; error: string }> {
  const contentType = request.headers.get("content-type") ?? "";
  if (!contentType.toLowerCase().includes("application/json")) {
    return { ok: false, status: 415, error: "Unsupported Media Type" };
  }

  const contentLength = request.headers.get("content-length");
  if (contentLength) {
    const declared = Number.parseInt(contentLength, 10);
    if (Number.isFinite(declared) && declared > maxBytes) {
      return { ok: false, status: 413, error: "Payload Too Large" };
    }
  }

  if (!request.body) {
    return { ok: false, status: 400, error: "Empty request body" };
  }

  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;

      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel();
        return { ok: false, status: 413, error: "Payload Too Large" };
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  const combined = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }

  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(combined);
    const data = JSON.parse(text) as T;
    if (!data || typeof data !== "object") {
      return { ok: false, status: 400, error: "Invalid JSON object" };
    }
    return { ok: true, data };
  } catch {
    return { ok: false, status: 400, error: "Malformed JSON" };
  }
}

export interface RateLimitResult {
  allowed: boolean;
  remaining: number;
  retryAfterSec: number;
}

interface CacheRateLimitEntry {
  count: number;
  resetAtMs: number;
}

/**
 * Per-bucket sliding/fixed window rate limiter backed by Cloudflare Cache API
 * (`caches.default`), using ZERO KV writes and ZERO module-level mutable state.
 */
export async function checkRateLimit(
  bucketKey: string,
  limit: number,
  windowSec: number,
  nowMs: number = Date.now(),
): Promise<RateLimitResult> {
  try {
    const cache = caches.default;
    const cacheReq = new Request(
      `https://ratelimit.reset-notify.internal/${encodeURIComponent(bucketKey)}`,
    );

    const existing = await cache.match(cacheReq);
    let count = 0;
    let resetAtMs = nowMs + windowSec * 1000;

    if (existing) {
      const parsed = (await existing.json().catch(() => null)) as
        | CacheRateLimitEntry
        | null;
      if (parsed && typeof parsed.resetAtMs === "number" && parsed.resetAtMs > nowMs) {
        count = typeof parsed.count === "number" ? parsed.count : 0;
        resetAtMs = parsed.resetAtMs;
      }
    }

    if (count >= limit) {
      const retryAfterSec = Math.max(1, Math.ceil((resetAtMs - nowMs) / 1000));
      return { allowed: false, remaining: 0, retryAfterSec };
    }

    const nextCount = count + 1;
    const ttlSec = Math.max(1, Math.ceil((resetAtMs - nowMs) / 1000));
    const entry: CacheRateLimitEntry = { count: nextCount, resetAtMs };

    await cache.put(
      cacheReq,
      new Response(JSON.stringify(entry), {
        headers: {
          "Content-Type": "application/json",
          "Cache-Control": `public, max-age=${ttlSec}`,
        },
      }),
    );

    return {
      allowed: true,
      remaining: Math.max(0, limit - nextCount),
      retryAfterSec: 0,
    };
  } catch {
    // Do not break the bot if Cache API is unavailable in an exotic test environment
    return { allowed: true, remaining: limit, retryAfterSec: 0 };
  }
}
