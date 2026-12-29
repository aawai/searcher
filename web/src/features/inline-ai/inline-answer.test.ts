import { test } from "vitest";
import { assertEquals } from "@std/assert";
import type {
    AskMessageDto,
    ConversationFullData,
    SourceCitation,
} from "../ask/types.ts";
import { makeAiMessage } from "../ask/test-helpers.ts";
import { AiHandoff, type InlineAnswerLiveEvent } from "./ai-handoff.ts";
import {
    canCopyInlineAnswer,
    canExpandInlineAnswer,
    canSaveInlineAnswerToNote,
    deriveInlineAnswer,
    orderSources,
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
    ) =>
        deriveInlineAnswer({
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
    assertEquals(
        [preMessageErr.status, preMessageErr.conversationId],
        ["failed", null],
    );

    const userOnly = derive(conversation(null), true);
    assertEquals(
        [userOnly.status, userOnly.conversationId],
        ["pending", "c-1"],
    );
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

test("only the issuing login and exact route can consume an expanded answer", () => {
    const session = new AiHandoff("u");
    const snapshot = conversation({
        status: "complete",
        content: "不写入历史",
    });
    const ticket = session.offerAnswer(snapshot);
    assertEquals(Object.keys(ticket!), ["aiTicket"]);
    assertEquals(session.peekAnswer("c-1", { conversation: snapshot }), null);
    assertEquals(session.peekAnswer("wrong", ticket), null);
    assertEquals(new AiHandoff("other").peekAnswer("c-1", ticket), null);
    assertEquals(new AiHandoff("u").peekAnswer("c-1", ticket), null);
    assertEquals(session.peekAnswer("c-1", ticket), snapshot);
    assertEquals(session.peekAnswer("c-1", ticket), snapshot);
    session.releaseAnswer(ticket);
    assertEquals(session.peekAnswer("c-1", ticket), null);
});

test("inline streams replay to a late subscriber in this login only and drop completion", () => {
    const session = new AiHandoff("u");
    const other = new AiHandoff("other");
    const seen: InlineAnswerLiveEvent[] = [];
    const foreign: InlineAnswerLiveEvent[] = [];
    const active = {
        conversation: conversation({ status: "streaming", content: "第一句" }),
        isStreaming: true,
    };
    const done = {
        conversation: conversation({
            status: "complete",
            content: "第一句，完整结束。",
        }),
        isStreaming: false,
    };
    session.publish(active);
    const unsubscribe = session.subscribe("c-1", (event) => seen.push(event));
    other.subscribe("c-1", (event) => foreign.push(event));
    assertEquals(seen, [active]);
    assertEquals(other.offerAnswer(active.conversation), null);
    other.publish(active);
    assertEquals(other.getLive("c-1"), null);
    session.publish(done);
    assertEquals(seen, [active, done]);
    assertEquals(foreign, []);
    assertEquals(session.getLive("c-1"), null);
    unsubscribe();
    session.publish(active);
    assertEquals(seen, [active, done]);
});

test("logout invalidates unconsumed answers, aborts streams and rejects late callbacks", () => {
    const session = new AiHandoff("u");
    const snapshot = conversation({ status: "streaming", content: "未结束" });
    const ticket = session.offerAnswer(snapshot);
    let stops = 0;
    const event = {
        conversation: snapshot,
        isStreaming: true,
        stop: () => {
            stops++;
        },
    };
    const received: InlineAnswerLiveEvent[] = [];
    session.publish(event);
    session.subscribe("c-1", (value) => received.push(value));
    session.dispose();
    session.publish(event);
    session.dispose();
    assertEquals(stops, 1);
    assertEquals(received, [event]);
    assertEquals(session.getLive("c-1"), null);
    assertEquals(session.peekAnswer("c-1", ticket), null);
    assertEquals(session.offerAnswer(snapshot), null);
    assertEquals(new AiHandoff("u").getLive("c-1"), null);
});
