import { test } from "vitest";
import { assertEquals } from "@std/assert";
import {
    computeTokensPerSecond,
    extractMessageMetrics,
    formatDurationMs,
    formatLiveElapsedMs,
    formatTimingSummary,
} from "./timing.ts";

test("timing: formatDurationMs and formatLiveElapsedMs format sub-second, seconds, and minutes cleanly", () => {
    assertEquals(formatDurationMs(0), "1ms");
    assertEquals(formatDurationMs(420), "420ms");
    assertEquals(formatDurationMs(1000), "1.0s");
    assertEquals(formatDurationMs(4840), "4.8s");
    assertEquals(formatDurationMs(72_000), "1m 12s");

    assertEquals(formatLiveElapsedMs(0), "0.1s");
    assertEquals(formatLiveElapsedMs(3240), "3.2s");
    assertEquals(formatLiveElapsedMs(65_000), "1m 5s");
});

test("timing: extractMessageMetrics, formatTimingSummary, and computeTokensPerSecond", () => {
    const metrics = extractMessageMetrics([
        { type: "text", text: "Hello" },
        {
            type: "metrics",
            durationMs: 8400,
            firstTokenMs: 4100,
            toolDurationMs: 3600,
        },
    ]);
    assertEquals(metrics?.durationMs, 8400);
    assertEquals(
        formatTimingSummary(metrics!),
        "总耗时 8.4s · 检索 3.6s · 首字 4.1s",
    );
    assertEquals(
        formatTimingSummary({
            type: "metrics",
            durationMs: 2400,
            firstTokenMs: 600,
            toolDurationMs: 0,
        }),
        "总耗时 2.4s · 首字 600ms",
    );

    // 100 tokens over (8400 - 4100) = 4.3s -> ~23.3 tok/s
    assertEquals(computeTokensPerSecond(100, metrics), 23.3);
    assertEquals(computeTokensPerSecond(null, metrics), null);
});
