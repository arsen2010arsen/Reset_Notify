import { describe, expect, it } from "vitest";
import { detectProductHint, prefilterItem } from "../src/pipeline/prefilter.js";
import type { RawItem } from "../src/types.js";

function makeItem(overrides: Partial<RawItem>): RawItem {
  return {
    id: "test:1",
    sourceId: "bsky:claudedevs",
    sourceKind: "bluesky",
    productHint: "Claude",
    author: "@ClaudeDevs",
    text: "",
    url: "https://x.com/ClaudeDevs/status/123",
    publishedAt: "2026-12-26T20:00:00.000Z",
    highTrustOfficial: true,
    ...overrides,
  };
}

describe("prefilterItem", () => {
  it("passes real unplanned and holiday limit reset announcements", () => {
    const cases: RawItem[] = [
      makeItem({
        text: "Happy Friday! We've reset everyone's 5-hour and weekly rate limits.",
      }),
      makeItem({
        sourceId: "gnews:antigravity",
        productHint: "Antigravity",
        highTrustOfficial: false,
        title: "Google Antigravity resets Gemini quota as holiday surprise - 9to5Google",
        text: "Holiday reset, on us.",
      }),
      makeItem({
        text: "Happy holidays! We're giving you up to 2x usage until Jan 3, 4pm PT plus a one-time free reset.",
      }),
      makeItem({
        sourceId: "bsky:thsottiaux",
        productHint: "Codex",
        author: "@thsottiaux",
        text: "We rolled out banked resets for Codex Plus and Pro users. Run /usage and select Redeem reset.",
      }),
      makeItem({
        sourceId: "gnews:claude",
        productHint: "Claude",
        highTrustOfficial: false,
        title:
          "Some Claude users just got a free Christmas reset, here's how to check if you're eligible - MakeUseOf",
        text: "Anthropic added a free Christmas reset to eligible paid accounts.",
      }),
      makeItem({
        sourceId: "bsky:thsottiaux",
        productHint: "Codex",
        author: "@thsottiaux",
        text: "Reset lands before 1pm PST today. Hope you have a fabulous day.",
      }),
      makeItem({
        sourceId: "bsky:thsottiaux",
        productHint: "Codex",
        author: "@thsottiaux",
        text: "Mostly propagated. Second reset landing tomorrow by 4pm PST. Enjoy the holidays.",
      }),
      makeItem({
        sourceId: "bsky:thsottiaux",
        productHint: "Codex",
        author: "@thsottiaux",
        text: "How about I reset every single day for a few days. Also, merry Christmas.",
      }),
      makeItem({
        sourceId: "bsky:trq212",
        productHint: "Claude",
        author: "@trq212",
        text: "Just refreshed everyone's weekly quota for Claude Code.",
      }),
      makeItem({
        sourceId: "bsky:thsottiaux",
        productHint: "Codex",
        author: "@thsottiaux",
        text: "We're clearing everyone's Codex usage windows on Dec 28 at 10am PT.",
      }),
      makeItem({
        sourceId: "bsky:thsottiaux",
        productHint: "Codex",
        author: "@thsottiaux",
        text: "Just gave all Plus and Pro users a fresh quota!",
      }),
    ];

    for (const item of cases) {
      const res = prefilterItem(item);
      expect(res.passed, `Expected pass for: ${item.title ?? item.text}`).toBe(true);
    }
  });

  it("rejects evergreen explainers and default personal reset schedules", () => {
    const noiseCases: RawItem[] = [
      makeItem({
        sourceId: "bsky:bcherny",
        text: "Tip: if you mess up a branch, just run git reset --hard HEAD~1.",
      }),
      makeItem({
        sourceId: "gnews:claude",
        highTrustOfficial: false,
        title: "Claude Usage Limits: When They Reset on Each Plan - Digital Boom",
        text: "Learn when limits reset on each plan including the 5-hour rolling cycle.",
      }),
      makeItem({
        sourceId: "gnews:codex",
        productHint: "Codex",
        highTrustOfficial: false,
        title: "OpenAI Codex Rate Limits Explained",
        text: "A pricing guide on how usage limits work for subscribers.",
      }),
      makeItem({
        sourceId: "bsky:bcherny",
        text: "It has never been easier to build things with Claude Code.",
      }),
      makeItem({
        sourceId: "bsky:openai",
        productHint: "Codex",
        text: "Sound generation is available on desktop and web for all paid ChatGPT users.",
      }),
    ];

    for (const item of noiseCases) {
      const res = prefilterItem(item);
      expect(res.passed, `Expected reject for: ${item.title ?? item.text}`).toBe(false);
    }
  });

  it("detects product hints from text and author", () => {
    expect(
      detectProductHint(
        makeItem({ productHint: undefined, author: "@_mohansolo", text: "Antigravity update" }),
      ),
    ).toBe("Antigravity");
    expect(
      detectProductHint(
        makeItem({ productHint: undefined, author: "@thsottiaux", text: "Resetting limits" }),
      ),
    ).toBe("Codex");
  });
});
