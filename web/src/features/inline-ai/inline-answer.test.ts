import { assertEquals } from "@std/assert";
import type {
    AskMessageDto,
    ConversationFullData,
    SourceCitation,
} from "../ask/types.ts";
import { makeAiMessage } from "../ask/test-helpers.ts";
import { deriveInlineAnswer, orderSources } from "./inline-answer.ts";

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

Deno.test("orderSources puts personal notes before web sources and deduplicates first-win", () => {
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

Deno.test("deriveInlineAnswer maps pending, streaming, terminal, interrupted, and error states", () => {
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
