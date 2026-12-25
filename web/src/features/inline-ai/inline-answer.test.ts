import { test } from "vitest";
import { assertEquals } from "@std/assert";
import type {
    AskMessageDto,
    ConversationFullData,
    SourceCitation,
} from "../ask/types.ts";
import { makeAiMessage } from "../ask/test-helpers.ts";
import {
    canCopyInlineAnswer,
    canExpandInlineAnswer,
    canSaveInlineAnswerToNote,
    clearInlineAnswerLive,
    deriveInlineAnswer,
    getInlineAnswerLive,
    type InlineAnswerLiveEvent,
    orderSources,
    publishInlineAnswerLive,
    subscribeInlineAnswerLive,
} from "./inline-answer.ts";

const web = (url: string, title = url): SourceCitation => ({ url, title });
const doc = (documentId: string, title = documentId): SourceCitation => ({
    type: "document",
    documentId,
    title,
});

function conversation(
    assistant: Partial<AskMessageDto> | null,
): ConversationFullData {
    const messages: AskMessageDto[] = [
        makeAiMessage({
            id: "u-1",
            role: "user",
            content: "我的计划是什么",
            parts: undefined,
            createdAt: 1,
        }),
    ];
    if (assistant) {
        messages.push(
            makeAiMessage({
                id: "a-1",
                role: "assistant",
                parentMessageId: "u-1",
                content: "",
                parts: undefined,
                createdAt: 2,
                ...assistant,
            }),
        );
    }
    return {
        conversation: {
            id: "c-1",
            userId: "u",
            title: "t",
            historyEnabled: true,
            activeLeafMessageId: assistant ? "a-1" : "u-1",
            systemInstruction: null,
            createdAt: 1,
            updatedAt: 1,
        },
        messages,
    };
}

test("orderSources puts personal notes before web sources and deduplicates first-win", () => {
    assertEquals(
        orderSources([
            web("https://a.example"),
            doc("d1"),
            web("https://b.example"),
            doc("d2"),
        ]),
        [
            doc("d1"),
            doc("d2"),
            web("https://a.example"),
            web("https://b.example"),
        ],
    );
    assertEquals(
        orderSources([
            web("https://a.example", "first"),
            doc("d1", "笔记"),
            web("https://a.example", "second"),
            doc("d1", "笔记 重复"),
        ]),
        [doc("d1", "笔记"), web("https://a.example", "first")],
    );
});

test("deriveInlineAnswer maps pending, streaming, terminal, interrupted, and error states", () => {
    assertEquals(
        deriveInlineAnswer({
            question: "我的计划",
            conversation: null,
            isStreaming: true,
            error: null,
        }),
        {
            status: "pending",
            question: "我的计划",
            answer: "",
            sources: [],
            conversationId: null,
            failureReason: undefined,
        },
    );

    const streaming = deriveInlineAnswer({
        question: "我的计划是什么",
        conversation: conversation({
            status: "streaming",
            content: "根据你的笔记",
            parts: [
                { type: "text", text: "根据你的笔记" },
                { type: "sources", sources: [web("https://w.example")] },
                { type: "sources", sources: [doc("d1")] },
            ],
        }),
        isStreaming: true,
        error: null,
    });
    assertEquals(
        [streaming.status, streaming.answer, streaming.conversationId],
        ["streaming", "根据你的笔记", "c-1"],
    );
    assertEquals(streaming.sources, [doc("d1"), web("https://w.example")]);

    const derive = (
        conv: ConversationFullData | null,
        isStreaming = false,
        error: string | null = null,
    ) => deriveInlineAnswer({
        question: "q",
        conversation: conv,
        isStreaming,
        error,
    });

    assertEquals(
        derive(conversation({ status: "complete", content: "好" })).status,
        "done",
    );
    assertEquals(
        derive(conversation({ status: "interrupted" })).status,
        "interrupted",
    );
    assertEquals(
        derive(conversation({ status: "streaming", content: "半" })).status,
        "interrupted",
    );

    const failed = derive(
        conversation({ status: "failed", failureReason: "boom" }),
    );
    assertEquals(failed.status, "failed");
    assertEquals(typeof failed.failureReason, "string");

    const preMessageErr = derive(null, false, "请求失败 (HTTP 500)");
    assertEquals([preMessageErr.status, preMessageErr.conversationId], [
        "failed",
        null,
    ]);

    const userOnly = derive(conversation(null), true);
    assertEquals([userOnly.status, userOnly.conversationId], [
        "pending",
        "c-1",
    ]);
});

test("canExpandInlineAnswer allows expanding as soon as conversationId arrives, including mid-stream", () => {
    const preMeta = deriveInlineAnswer({
        question: "q",
        conversation: null,
        isStreaming: true,
        error: null,
    });
    assertEquals(
        canExpandInlineAnswer({ view: preMeta, conversation: null }),
        false,
    );

    const streamingConv = conversation({
        status: "streaming",
        content: "正在输出",
    });
    const streamingView = deriveInlineAnswer({
        question: "q",
        conversation: streamingConv,
        isStreaming: true,
        error: null,
    });
    assertEquals(streamingView.status, "streaming");
    assertEquals(
        canExpandInlineAnswer({
            view: streamingView,
            conversation: streamingConv,
        }),
        true,
    );
    assertEquals(
        canExpandInlineAnswer({
            view: streamingView,
            conversation: streamingConv,
            expanding: true,
        }),
        false,
    );

    const doneConv = conversation({ status: "complete", content: "完成" });
    const doneView = deriveInlineAnswer({
        question: "q",
        conversation: doneConv,
        isStreaming: false,
        error: null,
    });
    assertEquals(
        canExpandInlineAnswer({ view: doneView, conversation: doneConv }),
        true,
    );
});

test("canCopyInlineAnswer and canSaveInlineAnswerToNote enable whenever non-empty answer text exists", () => {
    assertEquals(canCopyInlineAnswer({ answer: "" }), false);
    assertEquals(canCopyInlineAnswer({ answer: "   \n " }), false);
    assertEquals(canCopyInlineAnswer({ answer: "第一段回答" }), true);
    assertEquals(canSaveInlineAnswerToNote({ answer: "" }), false);
    assertEquals(canSaveInlineAnswerToNote({ answer: "第一段回答" }), true);
});

test("inline answer live handoff bus delivers active streaming snapshot, updates, and completion", () => {
    const convId = "c-live-handoff";
    const received: InlineAnswerLiveEvent[] = [];
    const streamingSnap = {
        ...conversation({ status: "streaming", content: "第一句" }),
        conversation: {
            ...conversation(null).conversation,
            id: convId,
        },
    };
    const doneSnap = {
        ...conversation({ status: "complete", content: "第一句，完整结束。" }),
        conversation: {
            ...conversation(null).conversation,
            id: convId,
        },
    };

    try {
        publishInlineAnswerLive({
            conversationId: convId,
            conversation: streamingSnap,
            isStreaming: true,
        });
        assertEquals(getInlineAnswerLive(convId)?.isStreaming, true);

        // Late subscriber (AskPage mounted after click) receives active snapshot immediately.
        const unsub = subscribeInlineAnswerLive(convId, (event) => {
            received.push(event);
        });
        assertEquals(received.length, 1);
        assertEquals(received[0].conversation, streamingSnap);
        assertEquals(received[0].isStreaming, true);

        // Completion clears active slot and delivers final snapshot.
        publishInlineAnswerLive({
            conversationId: convId,
            conversation: doneSnap,
            isStreaming: false,
        });
        assertEquals(getInlineAnswerLive(convId), null);
        assertEquals(received.length, 2);
        assertEquals(received[1].conversation, doneSnap);
        assertEquals(received[1].isStreaming, false);

        unsub();
    } finally {
        clearInlineAnswerLive(convId);
    }
});
