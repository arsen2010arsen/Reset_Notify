import { describe, expect, it } from "vitest";
import { BLUESKY_MIRROR_SOURCES, GOOGLE_NEWS_RSS_SOURCES } from "../src/config/sources.js";
import { parseBlueskyFeed } from "../src/sources/bluesky.js";
import { parseGeminiSearchResponse } from "../src/sources/geminiSearch.js";
import { decodeXmlEntities, parseRssXml } from "../src/sources/rss.js";

describe("parseBlueskyFeed", () => {
  const nowMs = Date.parse("2026-12-27T00:00:00.000Z");
  const claudeMirror = BLUESKY_MIRROR_SOURCES[0];

  it("extracts direct x.com URL when present in text or facets and falls back to bsky.app", () => {
    const items = parseBlueskyFeed(
      {
        feed: [
          {
            post: {
              uri: "at://did:plc:abc/app.bsky.feed.post/rkey1",
              record: {
                createdAt: "2026-12-26T22:00:00.000Z",
                text: "We reset everyone's rate limits! https://x.com/ClaudeDevs/status/199999999",
              },
            },
          },
          {
            post: {
              uri: "at://did:plc:abc/app.bsky.feed.post/rkey2",
              record: {
                createdAt: "2026-12-26T21:00:00.000Z",
                text: "Holiday 2x usage is live until Jan 3!",
              },
            },
          },
          {
            post: {
              uri: "at://did:plc:abc/app.bsky.feed.post/oldpost",
              record: {
                createdAt: "2026-12-20T00:00:00.000Z",
                text: "Too old post",
              },
            },
          },
        ],
      },
      claudeMirror,
      24,
      nowMs,
    );

    expect(items).toHaveLength(2);
    expect(items[0].url).toBe("https://x.com/ClaudeDevs/status/199999999");
    expect(items[1].url).toBe(
      `https://bsky.app/profile/${claudeMirror.handle}/post/rkey2`,
    );
    expect(items[0].author).toBe("@ClaudeDevs");
  });
});

describe("parseRssXml", () => {
  const nowMs = Date.parse("2026-12-27T00:00:00.000Z");
  const antigravityNews = GOOGLE_NEWS_RSS_SOURCES[0];

  it("parses RSS items, decodes CDATA and entities, and filters by age", () => {
    const xml = `<?xml version="1.0" encoding="UTF-8"?>
    <rss version="2.0"><channel>
      <item>
        <title><![CDATA[Google Antigravity resets Gemini quota &amp; adds holiday surprise]]></title>
        <link>https://news.google.com/rss/articles/abc123</link>
        <guid>guid-1</guid>
        <pubDate>Sat, 26 Dec 2026 18:00:00 GMT</pubDate>
        <description>&lt;a href="https://example.com"&gt;Holiday reset, on us.&lt;/a&gt;</description>
        <source url="https://9to5google.com">9to5Google</source>
      </item>
      <item>
        <title>Old article from last week</title>
        <link>https://news.google.com/rss/articles/old</link>
        <pubDate>Sun, 20 Dec 2026 10:00:00 GMT</pubDate>
      </item>
    </channel></rss>`;

    const items = parseRssXml(xml, antigravityNews, 24, nowMs);
    expect(items).toHaveLength(1);
    expect(items[0].title).toBe(
      "Google Antigravity resets Gemini quota & adds holiday surprise",
    );
    expect(items[0].author).toBe("9to5Google");
    expect(items[0].text).toContain("Holiday reset, on us.");
  });

  it("decodes numeric and named XML entities", () => {
    expect(decodeXmlEntities("It&#39;s 2x &amp; &quot;free&quot;")).toBe(
      'It\'s 2x & "free"',
    );
  });
});

describe("parseGeminiSearchResponse", () => {
  it("parses fenced JSON hits and uses grounding URL fallback", () => {
    const items = parseGeminiSearchResponse(
      {
        candidates: [
          {
            content: {
              parts: [
                {
                  text: '```json\n[{"product":"Antigravity","author":"@antigravity","summary":"Holiday quota reset in app","url":"invalid-url","publishedAt":"2026-12-26T20:00:00Z"}]\n```',
                },
              ],
            },
            groundingMetadata: {
              groundingChunks: [
                { web: { uri: "https://x.com/antigravity/status/555" } },
              ],
            },
          },
        ],
      },
      "2026-12-27T00:00:00.000Z",
    );

    expect(items).toHaveLength(1);
    expect(items[0].productHint).toBe("Antigravity");
    expect(items[0].url).toBe("https://x.com/antigravity/status/555");
    expect(items[0].highTrustOfficial).toBe(true);
  });
});
