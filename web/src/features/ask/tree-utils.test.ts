import { test } from "vitest";
import { assertEquals } from "@std/assert";
import { getActiveBranchMessages } from "./tree-utils.ts";
import { readingWindow, resolveLeafForSibling } from "./reading-window.ts";
import { makeAiMessage } from "./test-helpers.ts";

const msg = (
    id: string,
    parentMessageId: string | null,
    role: "user" | "assistant",
    createdAt: number,
) =>
    makeAiMessage({
        id,
        conversationId: "conv-1",
        parentMessageId,
        role,
        providerId: "prov-1",
        modelId: "gpt-5.6-sol",
        inputTokens: 10,
        outputTokens: 20,
        createdAt,
    });

test("tree-utils: getActiveBranchMessages handles legacy linear lists and branched trees", () => {
    const linear = [
        msg("m1", null, "user", 100),
        msg("m2", null, "assistant", 200),
        msg("m3", null, "user", 300),
    ];
    assertEquals(
        getActiveBranchMessages(linear).map((m) => m.id),
        ["m1", "m2", "m3"],
    );

    const branched = [
        msg("u1", null, "user", 100),
        msg("a1", "u1", "assistant", 200),
        msg("u2", "a1", "user", 300),
        msg("a2", "u2", "assistant", 400),
        msg("u3", "a1", "user", 500),
        msg("a3", "u3", "assistant", 600),
    ];
    assertEquals(
        getActiveBranchMessages(branched, "a2").map((m) => m.id),
        ["u1", "a1", "u2", "a2"],
    );
    assertEquals(
        getActiveBranchMessages(branched, "a3").map((m) => m.id),
        ["u1", "a1", "u3", "a3"],
    );
});

test("tree-utils: resolveLeafForSibling navigates down subtree to latest leaf", () => {
    const messages = [
        msg("u1", null, "user", 100),
        msg("a1", "u1", "assistant", 200),
        msg("u2", "a1", "user", 300),
        msg("a2", "u2", "assistant", 400),
        msg("u3", "a1", "user", 500),
        msg("a3", "u3", "assistant", 600),
        msg("u4", "a3", "user", 700),
        msg("a4", "u4", "assistant", 800),
    ];
    assertEquals(resolveLeafForSibling(messages, "u3"), "a4");
});

test("reading window: a map jump can cross an unloaded gap and return without a fake branch or modified parents", () => {
    const items = [
        msg("u1", null, "user", 1),
        msg("a1", "u1", "assistant", 2),
        msg("b1", "u1", "assistant", 3),
        { ...msg("u2", "a1", "user", 4), unloaded: true },
        { ...msg("a2", "u2", "assistant", 5), unloaded: true },
        msg("u3", "a2", "user", 6),
        msg("a3", "u3", "assistant", 7),
    ];
    const path = getActiveBranchMessages(items, "a3");
    const older = readingWindow(items, path, "u1");
    assertEquals(older.head, "a1");
    assertEquals(
        older.messages.map((m) => m.id),
        ["u1", "a1", "b1"],
    );
    assertEquals(older.next, "u2");
    const latest = readingWindow(items, path, "u3");
    assertEquals(latest.head, "a3");
    assertEquals(latest.previous, "a2");
    assertEquals(
        latest.messages.map((m) => [m.id, m.parentMessageId]),
        [
            ["u3", null],
            ["a3", "u3"],
        ],
    );
    assertEquals(items[5].parentMessageId, "a2");
});

test("版本切换沿未加载主线寻找叶子，不进入更新的旁支", () => {
    const messages = [
        msg("a", "u", "assistant", 1),
        { ...msg("q", "a", "user", 2), unloaded: true },
        { ...msg("end", "q", "assistant", 3), unloaded: true },
        { ...msg("side", "a", "user", 4), sideThreadId: "s" },
        { ...msg("answer", "side", "assistant", 5), sideThreadId: "s" },
    ];
    assertEquals(resolveLeafForSibling(messages, "a"), "end");
    assertEquals(resolveLeafForSibling(messages, "side"), "answer");
});
