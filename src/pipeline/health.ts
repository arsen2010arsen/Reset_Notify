import type { SourceHealth } from "../types.js";
import { escapeHtml, SILENT_MS } from "../telegram/formatter.js";

/** A source has to stay broken this long before the admin hears about it. */
const DOWN_MS = 3600_000;

export interface HealthReport {
  /** This cycle's results with the outage history carried over. */
  sources: SourceHealth[];
  /** Text for the admin, or null when nothing changed. */
  notice: string | null;
}

export function trackSourceHealth(
  previous: Record<string, SourceHealth>,
  checked: SourceHealth[],
  nowMs: number,
): HealthReport {
  const down: string[] = [];
  const silent: string[] = [];
  const recovered: string[] = [];

  const sources = checked.map((current) => {
    const before = previous[current.sourceId];
    const next: SourceHealth = { ...current };

    if (!current.ok) {
      next.failingSince = before?.failingSince ?? new Date(nowMs).toISOString();
      next.failureReported = before?.failureReported;
      next.silenceReported = before?.silenceReported;
      next.latestPostAt = before?.latestPostAt;
      if (!next.failureReported && nowMs - Date.parse(next.failingSince) >= DOWN_MS) {
        next.failureReported = true;
        down.push(`• <code>${escapeHtml(current.sourceId)}</code>: ${escapeHtml((current.error ?? "").slice(0, 120))}`);
      }
      return next;
    }

    if (before?.failureReported) {
      recovered.push(`• <code>${escapeHtml(current.sourceId)}</code>`);
    }

    // A mirror that stopped copying still answers 200; trackers are quiet by design
    if (
      current.kind === "bluesky" &&
      !current.sourceId.startsWith("tracker:") &&
      current.latestPostAt &&
      nowMs - Date.parse(current.latestPostAt) > SILENT_MS
    ) {
      next.silenceReported = true;
      if (!before?.silenceReported) {
        silent.push(`• <code>${escapeHtml(current.sourceId)}</code>`);
      }
    }
    return next;
  });

  const blocks: string[] = [];
  if (down.length > 0) {
    blocks.push(["⚠️ <b>Джерела не відповідають понад годину:</b>", ...down].join("\n"));
  }
  if (silent.length > 0) {
    blocks.push(
      ["💤 <b>Понад 7 днів без нових постів (можливо, дзеркало зламалося):</b>", ...silent].join("\n"),
    );
  }
  if (recovered.length > 0) {
    blocks.push(["✅ <b>Знову працюють:</b>", ...recovered].join("\n"));
  }

  return { sources, notice: blocks.length > 0 ? blocks.join("\n\n") : null };
}
