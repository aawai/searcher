import { expect, test } from "vitest";
import { ToolLoopGuard } from "./tool-loop-guard.ts";

test("stops repeated identical calls producing no new evidence", () => {
    const guard = new ToolLoopGuard();
    const first = guard.recordToolCall({
        toolName: "webSearch",
        args: { query: "abc", page: 1 },
        result: { results: [{ url: "https://example.com" }] },
    });
    expect(first).toEqual({ stop: false, reason: null, hasNewEvidence: true });
    expect(guard.finishRound(first.hasNewEvidence)).toEqual({ stop: false, reason: null });

    const repeat = guard.recordToolCall({
        toolName: "webSearch",
        args: { page: 1, query: "abc" },
        result: { results: [{ url: "https://example.com" }] },
    });
    expect(repeat).toEqual({ stop: true, reason: "loop_detected", hasNewEvidence: false });
    expect(guard.stats().stopReason).toBe("loop_detected");
});

test("stops on repeated identical errors without aborting on first transient error", () => {
    const guard = new ToolLoopGuard();
    const first = guard.recordToolCall({
        toolName: "webSearch",
        args: { query: "x" },
        error: "timeout",
    });
    expect(first.stop).toBe(false);

    const second = guard.recordToolCall({
        toolName: "webSearch",
        args: { query: "x" },
        error: "timeout",
    });
    expect(second).toEqual({ stop: true, reason: "same_error", hasNewEvidence: false });
});

test("P2-05: duplicates stop the next round, not independent batch siblings", () => {
    const guard = new ToolLoopGuard();
    guard.recordToolCall({ toolName: "webSearch", args: { query: "a", page: 1 }, result: "one" });
    expect(guard.shouldSkip("webSearch", { page: 1, query: "a" })).toBe(true);
    expect(guard.shouldSkip("webSearch", { page: 2, query: "a" })).toBe(false);
    expect(guard.finishRound(true)).toEqual({ stop: true, reason: "loop_detected" });
});

test("P2-05: failed calls can retry once in a later round, never within the batch", () => {
    const guard = new ToolLoopGuard();
    const failure = { toolName: "webSearch", args: { query: "a" }, error: "timeout" };
    guard.recordToolCall(failure);
    expect(guard.finishRound(false).stop).toBe(false);
    expect(guard.shouldSkip(failure.toolName, failure.args)).toBe(false);
    guard.recordToolCall(failure);
    expect(guard.shouldSkip(failure.toolName, failure.args)).toBe(true);
    expect(guard.shouldSkip("webSearch", { query: "b" })).toBe(false);
    expect(guard.finishRound(true)).toEqual({ stop: true, reason: "same_error" });
});

test("stops on three consecutive identical errors across different args", () => {
    const guard = new ToolLoopGuard();
    expect(guard.recordToolCall({ toolName: "webSearch", args: { q: "1" }, error: "503" }).stop).toBe(false);
    expect(guard.recordToolCall({ toolName: "webSearch", args: { q: "2" }, error: "503" }).stop).toBe(false);
    const third = guard.recordToolCall({ toolName: "webSearch", args: { q: "3" }, error: "503" });
    expect(third).toEqual({ stop: true, reason: "same_error", hasNewEvidence: false });
});

test("allows valid pagination and distinct follow-up searches over 13+ calls", () => {
    const guard = new ToolLoopGuard();
    for (let page = 1; page <= 15; page++) {
        guard.recordModelCall();
        guard.recordSearchCall();
        const decision = guard.recordToolCall({
            toolName: "webSearch",
            args: { query: "searcher", page },
            result: { results: [{ url: `https://example.com/item/${page}` }] },
        });
        expect(decision).toEqual({ stop: false, reason: null, hasNewEvidence: true });
        expect(guard.finishRound(true)).toEqual({ stop: false, reason: null });
    }
    expect(guard.stats()).toEqual({
        modelCalls: 15,
        searchCalls: 15,
        webpageCalls: 0,
        stopReason: null,
    });
});

test("P2-06: distinguishes equal-length pagination sharing an identical >512 char header", () => {
    const guard = new ToolLoopGuard();
    const sharedPrefix = "HEADER_".repeat(90); // 630 chars
    const r1 = guard.recordToolCall({
        toolName: "webSearch",
        args: { query: "docs", page: 1 },
        result: { body: sharedPrefix + "PAGE_ONE_CONTENT" },
    });
    const r2 = guard.recordToolCall({
        toolName: "webSearch",
        args: { query: "docs", page: 2 },
        result: { body: sharedPrefix + "PAGE_TWO_CONTENT" },
    });
    expect(r1).toEqual({ stop: false, reason: null, hasNewEvidence: true });
    expect(r2).toEqual({ stop: false, reason: null, hasNewEvidence: true });
});
