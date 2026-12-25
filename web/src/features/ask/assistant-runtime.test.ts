import { test } from "vitest";
import { assertEquals, assertNotStrictEquals, assertStrictEquals } from "@std/assert";
import { MessageConversionCache } from "./assistant-runtime.tsx";
import { convertAiMessageToThreadMessageLike } from "./assistant-message-adapter.ts";
import { makeAiMessage } from "./test-helpers.ts";
import type { AskMessageDto } from "./types.ts";

test("MessageConversionCache reuses completed messages during streaming and prunes removed entries", () => {
    let convertCalls = 0;
    const cache = new MessageConversionCache((msg) => {
        convertCalls += 1;
        return convertAiMessageToThreadMessageLike(msg);
    });

    const m1 = makeAiMessage({ id: "u-1", role: "user", content: "你好" });
    const m2 = makeAiMessage({
        id: "a-1",
        role: "assistant",
        parentMessageId: "u-1",
        content: "你好，有什么可以帮你？",
    });
    const m3Streaming1: AskMessageDto = makeAiMessage({
        id: "a-2",
        role: "assistant",
        parentMessageId: "u-1",
        content: "正在",
        status: "streaming",
    });

    const first = cache.mapMessages([m1, m2, m3Streaming1]);
    assertEquals(convertCalls, 3);
    assertEquals(cache.size, 3);

    // Streaming appends only to m3 -> m1 and m2 must reuse cached references.
    const m3Streaming2: AskMessageDto = {
        ...m3Streaming1,
        content: "正在生成回答",
    };
    const second = cache.mapMessages([{ ...m1 }, { ...m2 }, m3Streaming2]);
    assertEquals(convertCalls, 4);
    assertStrictEquals(second[0], first[0]);
    assertStrictEquals(second[1], first[1]);
    assertNotStrictEquals(second[2], first[2]);
    assertEquals(second[2].message.content, "正在生成回答");

    // Status change invalidates only that entry.
    const m3Complete: AskMessageDto = {
        ...m3Streaming2,
        status: "complete",
    };
    const third = cache.mapMessages([m1, m2, m3Complete]);
    assertEquals(convertCalls, 5);
    assertStrictEquals(third[0], first[0]);
    assertStrictEquals(third[1], first[1]);
    assertNotStrictEquals(third[2], second[2]);

    // updatedAt change invalidates entry even when content/status match.
    const m2WithUpdatedAt = { ...m2, updatedAt: 2000 } as AskMessageDto;
    const fourth = cache.mapMessages([m1, m2WithUpdatedAt, m3Complete]);
    assertEquals(convertCalls, 6);
    assertStrictEquals(fourth[0], first[0]);
    assertNotStrictEquals(fourth[1], first[1]);
    assertStrictEquals(fourth[2], third[2]);

    // Removing messages prunes stale cache entries.
    const fifth = cache.mapMessages([m1]);
    assertEquals(convertCalls, 6);
    assertStrictEquals(fifth[0], first[0]);
    assertEquals(cache.size, 1);
});
