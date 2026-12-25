import { test } from "vitest";
import { assertEquals } from "@std/assert";
import {
    getActiveBranchMessages,
    resolveLeafForSibling,
} from "./tree-utils.ts";
import { makeAiMessage } from "./test-helpers.ts";

const msg = (
    id: string,
    parentMessageId: string | null,
    role: "user" | "assistant",
    createdAt: number,
) => makeAiMessage({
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
    assertEquals(getActiveBranchMessages(linear).map((m) => m.id), [
        "m1",
        "m2",
        "m3",
    ]);

    const branched = [
        msg("u1", null, "user", 100),
        msg("a1", "u1", "assistant", 200),
        msg("u2", "a1", "user", 300),
        msg("a2", "u2", "assistant", 400),
        msg("u3", "a1", "user", 500),
        msg("a3", "u3", "assistant", 600),
    ];
    assertEquals(getActiveBranchMessages(branched, "a2").map((m) => m.id), [
        "u1",
        "a1",
        "u2",
        "a2",
    ]);
    assertEquals(getActiveBranchMessages(branched, "a3").map((m) => m.id), [
        "u1",
        "a1",
        "u3",
        "a3",
    ]);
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
