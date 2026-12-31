import { test } from "vitest";
import { assertEquals, assertNotEquals } from "@std/assert";
import { createElement, useState } from "react";
import { useConversationInteraction } from "./useConversationInteraction.ts";
import { AccountContext } from "../../app/confirmed-account.tsx";
import { aiStage } from "@shared/ai/rollout.ts";
import { withMounted } from "../../testing/react.ts";
import { okEnvelopeResponse, requestPath, withMockFetch } from "../../testing/helpers.ts";
import { conversationEdit, useConversationHistory } from "./useConversationHistory.ts";
import {
    applySseEvent,
    createOptimisticStreamSnapshot,
    createTokenFrameBatcher,
    mergeCanonicalConversation,
    parseSseBlock,
    shouldApplyCanonicalConversation,
    type StreamAccumulator,
    type UseAskStreamOptions,
    type UseAskStreamResult,
    useAskStream,
} from "./useAskStream.ts";
import type { ConversationFullData, StreamMeta } from "./types.ts";
import type { AiMessageDto } from "@shared/ai/types.ts";
import {
    convertAiMessageToThreadMessageLike,
    sanitizeFailureReason,
} from "./assistant-message-adapter.ts";
import { makeAiMessage } from "./test-helpers.ts";
import { useAskDelivery, type AskDelivery } from "./useAskDelivery.ts";
import { useChatTasks } from "./useChatTasks.ts";

function makeConversation(
    messages: AiMessageDto[],
    overrides: Partial<ConversationFullData["conversation"]> = {},
): ConversationFullData {
    return {
        conversation: {
            id: "c-1",
            userId: "u1",
            title: "Original",
            historyEnabled: true,
            systemInstruction: null,
            activeLeafMessageId: messages.at(-1)?.id ?? null,
            createdAt: 100,
            updatedAt: 100,
            ...overrides,
        },
        messages,
    };
}

function makeSnapshot(
    overrides: Partial<
        Omit<Parameters<typeof createOptimisticStreamSnapshot>[0], "meta">
    > & { meta?: Partial<StreamMeta> } = {},
) {
    const { meta: metaOverride, ...rest } = overrides;
    return createOptimisticStreamSnapshot({
        previous: null,
        meta: {
            type: "meta",
            conversationId: "conv-1",
            userMessageId: "u-1",
            assistantMessageId: "a-1",
            ...metaOverride,
        },
        userId: "user-1",
        submittedText: "Question",
        attachments: [],
        liveText: "Answer",
        liveParts: [],
        providerId: "p1",
        modelId: "m1",
        isAborted: false,
        timestamp: 1000,
        effectiveHistoryEnabled: true,
        effectiveSystemInstruction: null,
        ...rest,
    });
}

test("useAskStream: parseSseBlock parses valid SSE events and handles invalid blocks", () => {
    const expectOk = (block: string, event: string, data: unknown) =>
        assertEquals(parseSseBlock(block), { ok: true, event, data });

    expectOk('event: token\ndata: "Hello, world!"', "token", "Hello, world!");
    expectOk(
        'event: meta\ndata: {"conversationId":"c-123","userMessageId":"u-1","assistantMessageId":"a-1","title":"Test Title"}',
        "meta",
        {
            conversationId: "c-123",
            userMessageId: "u-1",
            assistantMessageId: "a-1",
            title: "Test Title",
        },
    );
    expectOk(
        'event: tool-call\ndata: {"callId":"tc_1","toolName":"documents","args":{"query":"search"}}',
        "tool-call",
        { callId: "tc_1", toolName: "documents", args: { query: "search" } },
    );
    expectOk(
        'event: tool-result\ndata: {"callId":"tc_1","toolName":"documents","result":"found 1 item"}',
        "tool-result",
        { callId: "tc_1", toolName: "documents", result: "found 1 item" },
    );
    expectOk(
        'event: sources\ndata: {"sources":[{"title":"Source 1","url":"https://example.com"}]}',
        "sources",
        { sources: [{ title: "Source 1", url: "https://example.com" }] },
    );
    expectOk("event: done\ndata: {}", "done", {});
    expectOk(
        'event: error\ndata: "Upstream failure"',
        "error",
        "Upstream failure",
    );

    for (const empty of ['data: "hello"', "event: token", "   \n\n  "]) {
        assertEquals(parseSseBlock(empty), null);
    }
    assertEquals(parseSseBlock("event: token\ndata: unquoted plain text"), {
        ok: false,
        error: "invalid_json",
    });
});

test("useAskStream: applySseEvent updates accumulator correctly", () => {
    const acc: StreamAccumulator = {
        meta: null,
        liveText: "",
        liveParts: [],
        receivedDone: false,
        streamFailed: false,
    };

    const metaPayload = {
        conversationId: "conv-1",
        userMessageId: "user-1",
        assistantMessageId: "asst-1",
        title: "Hello Title",
    };
    applySseEvent(acc, "meta", metaPayload);
    assertEquals(acc.meta, { type: "meta", ...metaPayload });

    applySseEvent(acc, "token", "Hello");
    applySseEvent(acc, "token", " world!");
    assertEquals(acc.liveText, "Hello world!");

    const events: Array<[string, Record<string, unknown>]> = [
        [
            "tool-call",
            {
                callId: "c_1",
                toolName: "webSearch",
                args: { q: "deno" },
            },
        ],
        [
            "tool-result",
            {
                callId: "c_1",
                toolName: "webSearch",
                result: { hits: 3 },
            },
        ],
        [
            "sources",
            {
                sources: [{ title: "Deno manual", url: "https://deno.land" }],
            },
        ],
        [
            "tool-call",
            {
                callId: "doc-call",
                toolName: "documents",
                args: { query: "release notes" },
            },
        ],
        [
            "tool-result",
            {
                callId: "doc-call",
                toolName: "documents",
                result: [{ id: "doc-1", title: "Release notes" }],
            },
        ],
        [
            "sources",
            {
                sources: [
                    {
                        type: "document",
                        documentId: "doc-1",
                        title: "Release notes",
                        snippet: "Updated product changes",
                    },
                ],
            },
        ],
    ];
    for (const [event, payload] of events) applySseEvent(acc, event, payload);
    assertEquals(
        acc.liveParts,
        events.map(([type, payload]) =>
            type === "tool-result"
                ? { type, ...payload, error: undefined }
                : { type, ...payload },
        ),
    );

    assertEquals(acc.receivedDone, false);
    applySseEvent(acc, "done", {});
    assertEquals(acc.receivedDone, true);

    for (const [payload, expected] of [
        ["Rate limit exceeded", "Rate limit exceeded"],
        [{ message: "Upstream gateway error" }, "Upstream gateway error"],
        [{ error: "Custom provider failure" }, "Custom provider failure"],
    ] as const) {
        applySseEvent(acc, "error", payload);
        assertEquals(acc.streamFailed, true);
        assertEquals(acc.errorMessage, expected);
    }
});

test("useAskStream: createOptimisticStreamSnapshot builds new, aborted, and failed snapshots", () => {
    const fresh = makeSnapshot({
        meta: {
            conversationId: "conv-new",
            userMessageId: "u-msg-1",
            assistantMessageId: "a-msg-1",
            title: "How to use Deno?",
        },
        userId: "user-42",
        submittedText: "How to use Deno?",
        attachments: [
            {
                id: "att-1",
                name: "code.ts",
                type: "text",
                mimeType: "text/plain",
                data: "console.log('hi')",
            },
        ],
        liveText: "Deno is a secure runtime for JavaScript and TypeScript.",
        providerId: "prov-openai",
        modelId: "gpt-4o",
        effectiveSystemInstruction: "Be concise",
    });
    const c = fresh.conversation;
    assertEquals(
        [
            c.id,
            c.userId,
            c.title,
            c.activeLeafMessageId,
            c.historyEnabled,
            c.systemInstruction,
        ],
        [
            "conv-new",
            "user-42",
            "How to use Deno?",
            "a-msg-1",
            true,
            "Be concise",
        ],
    );
    assertEquals(fresh.messages.length, 2);
    const [u, a] = fresh.messages;
    assertEquals(
        [u.id, u.role, u.content, u.status],
        ["u-msg-1", "user", "How to use Deno?", "complete"],
    );
    assertEquals(u.parts, [
        { type: "text", text: "How to use Deno?" },
        {
            type: "attachment",
            id: "att-1",
            name: "code.ts",
            mimeType: "text/plain",
            data: "console.log('hi')",
        },
    ]);
    assertEquals(
        [
            a.id,
            a.role,
            a.content,
            a.parentMessageId,
            a.status,
            a.providerId,
            a.modelId,
        ],
        [
            "a-msg-1",
            "assistant",
            "Deno is a secure runtime for JavaScript and TypeScript.",
            "u-msg-1",
            "streaming",
            "prov-openai",
            "gpt-4o",
        ],
    );

    const aborted = makeSnapshot({
        submittedText: "Write a long story",
        liveText: "Once upon a time in a faraway galaxy...",
        isAborted: true,
        timestamp: 5000,
        effectiveHistoryEnabled: false,
    }).messages.find((m) => m.id === "a-1");
    assertEquals(
        [aborted?.status, aborted?.content],
        ["interrupted", "Once upon a time in a faraway galaxy..."],
    );

    const failed = makeSnapshot({
        meta: {
            conversationId: "conv-failed",
            userMessageId: "user-failed",
            assistantMessageId: "assistant-failed",
        },
        submittedText: "Explain this",
        liveText: "Partial answer",
        providerId: "provider-1",
        modelId: "model-1",
        isFailed: true,
        failureReason: "Provider failed\u0000\nPlease retry",
    }).messages.find((m) => m.id === "assistant-failed");
    assertEquals(
        [failed?.status, failed?.failureReason],
        ["failed", "Provider failed Please retry"],
    );
});

test("useAskStream: createOptimisticStreamSnapshot handles editMessageId and regenerateMessageId branching", () => {
    const existingEdit = makeConversation(
        [
            makeAiMessage({
                id: "u-1",
                role: "user",
                content: "First question",
                createdAt: 100,
            }),
            makeAiMessage({
                id: "a-1",
                parentMessageId: "u-1",
                role: "assistant",
                content: "First answer",
                createdAt: 200,
                providerId: "p1",
                modelId: "m1",
            }),
            makeAiMessage({
                id: "u-2",
                parentMessageId: "a-1",
                role: "user",
                content: "Old question",
                createdAt: 300,
            }),
        ],
        { title: "Original Title", activeLeafMessageId: "a-1" },
    );

    const edited = makeSnapshot({
        previous: existingEdit,
        meta: {
            conversationId: "c-1",
            userMessageId: "u-2-edited",
            assistantMessageId: "a-2-new",
        },
        userId: "u1",
        submittedText: "Edited question",
        liveText: "New answer",
        timestamp: 400,
        options: { editMessageId: "u-2", parentMessageId: "a-1" },
    });
    const editedUser = edited.messages.find((m) => m.id === "u-2-edited");
    const newAsst = edited.messages.find((m) => m.id === "a-2-new");
    assertNotEquals(editedUser, undefined);
    assertNotEquals(newAsst, undefined);
    assertEquals(
        [editedUser?.parentMessageId, editedUser?.content],
        ["a-1", "Edited question"],
    );
    assertEquals(
        [newAsst?.parentMessageId, newAsst?.content],
        ["u-2-edited", "New answer"],
    );
    assertEquals(edited.conversation.activeLeafMessageId, "a-2-new");

    const existingRegen = makeConversation([
        makeAiMessage({
            id: "u-1",
            role: "user",
            content: "Tell me a joke",
            createdAt: 100,
        }),
        makeAiMessage({
            id: "a-1",
            parentMessageId: "u-1",
            role: "assistant",
            content: "Why did the chicken cross the road?",
            createdAt: 200,
            providerId: "p1",
            modelId: "m1",
        }),
    ]);
    const regenAsst = makeSnapshot({
        previous: existingRegen,
        meta: {
            conversationId: "c-1",
            userMessageId: "u-1",
            assistantMessageId: "a-2",
        },
        userId: "u1",
        submittedText: "Tell me a joke",
        liveText: "A programmer walks into a bar...",
        timestamp: 300,
        options: { regenerateMessageId: "a-1", parentMessageId: "u-1" },
    }).messages.find((m) => m.id === "a-2");
    assertNotEquals(regenAsst, undefined);
    assertEquals(
        [
            regenAsst?.variantGroupId,
            regenAsst?.parentMessageId,
            regenAsst?.content,
        ],
        ["a-1", "u-1", "A programmer walks into a bar..."],
    );
});

test("useAskStream: shouldApplyCanonicalConversation guards aborted/failed snapshots while backend persists", () => {
    const userMsg = makeAiMessage({
        id: "u-1",
        role: "user",
        content: "Question",
        createdAt: 100,
    });
    const asst = (status: AiMessageDto["status"]) =>
        makeAiMessage({
            id: "a-1",
            parentMessageId: "u-1",
            role: "assistant",
            content: "Partial answer",
            createdAt: 200,
            status,
        });
    const check = (
        isAborted: boolean,
        canonicalMessages: AiMessageDto[],
        expected: boolean,
        isFailed?: boolean,
    ) =>
        assertEquals(
            shouldApplyCanonicalConversation({
                isAborted,
                isFailed,
                canonicalMessages,
                assistantMessageId: "a-1",
            }),
            expected,
        );

    check(true, [userMsg, asst("streaming")], false);
    check(true, [userMsg, asst("interrupted")], true);
    check(false, [userMsg, asst("interrupted")], true);
    check(false, [asst("streaming")], false, true);
    check(true, [], false);
    check(false, [asst("failed")], true, true);
});

test("useAskStream: failure reasons remove controls, stay bounded, and survive later turns", () => {
    assertEquals(
        sanitizeFailureReason("  provider\u0000 error\ntry again  "),
        "provider error try again",
    );
    assertEquals(
        sanitizeFailureReason("\u0000 \n"),
        "未能获取回答，请稍后重试。",
    );
    assertEquals(
        Array.from(sanitizeFailureReason("x".repeat(200))).length,
        180,
    );

    const originalUser = makeAiMessage({
        id: "u-1",
        role: "user",
        content: "Explain this",
        createdAt: 100,
    });
    const failedAssistant = makeAiMessage({
        id: "assistant-failed",
        parentMessageId: "u-1",
        role: "assistant",
        content: "Partial answer",
        createdAt: 200,
        status: "failed",
    });
    const convOpts = {
        userId: "u-1",
        title: "Follow-up",
        createdAt: 1,
        updatedAt: 1,
    };
    const localFailure = mergeCanonicalConversation({
        canonical: makeConversation([originalUser, failedAssistant], convOpts),
        previous: null,
        currentFailure: {
            assistantMessageId: "assistant-failed",
            reason: "Provider failure\u0000\nPlease retry",
        },
    });
    const afterSuccessfulTurn = mergeCanonicalConversation({
        canonical: makeConversation(
            [
                originalUser,
                failedAssistant,
                makeAiMessage({
                    id: "u-2",
                    parentMessageId: "assistant-failed",
                    role: "user",
                    content: "Try another explanation",
                    createdAt: 300,
                }),
                makeAiMessage({
                    id: "assistant-success",
                    parentMessageId: "u-2",
                    role: "assistant",
                    content: "Here is another explanation",
                    createdAt: 400,
                }),
            ],
            convOpts,
        ),
        previous: localFailure,
    });
    const retained = afterSuccessfulTurn.messages.find(
        (m) => m.id === "assistant-failed",
    )!;
    assertEquals(retained.failureReason, "Provider failure Please retry");
    assertEquals(convertAiMessageToThreadMessageLike(retained).status, {
        type: "incomplete",
        reason: "error",
        error: "Provider failure Please retry",
    });
});

test("useAskStream: completed snapshots preserve zero and missing usage independently", () => {
    for (const [inputTokens, outputTokens] of [
        [9, 0], [0, 7], [0, 0], [9, null], [null, 7], [null, null],
    ]) {
        const acc: StreamAccumulator = {
            meta: null, liveText: "", liveParts: [], receivedDone: false, streamFailed: false,
        };
        applySseEvent(acc, "done", { usage: { inputTokens, outputTokens } });
        const snapshot = makeSnapshot({
            isDone: acc.receivedDone,
            inputTokens: acc.donePayload?.inputTokens,
            outputTokens: acc.donePayload?.outputTokens,
        });
        const assistant = snapshot.messages.find((message) => message.id === "a-1")!;
        assertEquals(assistant.inputTokens, inputTokens);
        assertEquals(assistant.outputTokens, outputTokens);
    }
});

test("useAskStream: M4.4 done payload populates terminal complete status and usage without abort misreporting", () => {
    const acc: StreamAccumulator = {
        meta: null,
        liveText: "",
        liveParts: [],
        receivedDone: false,
        streamFailed: false,
    };

    applySseEvent(acc, "meta", {
        conversationId: "conv-done",
        userMessageId: "u-done",
        assistantMessageId: "a-done",
        title: "Done test",
    });
    applySseEvent(acc, "token", "Final answer");
    applySseEvent(acc, "done", {
        conversationId: "conv-done",
        assistantMessageId: "a-done",
        status: "complete",
        providerId: "p-final",
        modelId: "m-final",
        variantGroupId: "vg-1",
        inputTokens: 120,
        outputTokens: 45,
        usage: { inputTokens: 120, outputTokens: 45 },
        updatedAt: 9999,
        activeLeafMessageId: "a-done",
    });

    assertEquals(acc.receivedDone, true);
    assertEquals(acc.donePayload, {
        assistantMessageId: "a-done",
        providerId: "p-final",
        modelId: "m-final",
        variantGroupId: "vg-1",
        inputTokens: 120,
        outputTokens: 45,
        updatedAt: 9999,
        activeLeafMessageId: "a-done",
    });

    const completed = makeSnapshot({
        meta: acc.meta!,
        liveText: acc.liveText,
        isAborted: false,
        isFailed: false,
        isDone: true,
        inputTokens: acc.donePayload?.inputTokens,
        outputTokens: acc.donePayload?.outputTokens,
        updatedAt: acc.donePayload?.updatedAt,
        variantGroupId: acc.donePayload?.variantGroupId,
    });
    const asst = completed.messages.find((m) => m.id === "a-done")!;
    assertEquals(asst.status, "complete");
    assertEquals(asst.inputTokens, 120);
    assertEquals(asst.outputTokens, 45);
    assertEquals(asst.variantGroupId, "vg-1");
    assertEquals(completed.conversation.updatedAt, 9999);
    assertEquals(convertAiMessageToThreadMessageLike(asst).status, {
        type: "complete",
        reason: "stop",
    });

    // If aborted or failed even after isDone=true, terminal status must never be overridden to complete
    const abortedAfterDone = makeSnapshot({
        isAborted: true,
        isDone: true,
        inputTokens: 10,
        outputTokens: 20,
    }).messages.find((m) => m.id === "a-1")!;
    assertEquals(abortedAfterDone.status, "interrupted");
    assertEquals(abortedAfterDone.inputTokens, null);

    const failedAfterDone = makeSnapshot({
        isAborted: false,
        isFailed: true,
        isDone: true,
        failureReason: "boom",
    }).messages.find((m) => m.id === "a-1")!;
    assertEquals(failedAfterDone.status, "failed");

    // Nested usage-only payload also works
    const nestedAcc: StreamAccumulator = {
        meta: null,
        liveText: "",
        liveParts: [],
        receivedDone: false,
        streamFailed: false,
    };
    applySseEvent(nestedAcc, "done", {
        usage: { inputTokens: 11, outputTokens: 22 },
    });
    assertEquals(nestedAcc.donePayload, {
        inputTokens: 11,
        outputTokens: 22,
    });
});

test("useAskStream: tool-result durationMs and done timing propagate to optimistic metrics part", () => {
    const acc: StreamAccumulator = {
        meta: null,
        liveText: "",
        liveParts: [],
        receivedDone: false,
        streamFailed: false,
    };

    applySseEvent(acc, "meta", {
        conversationId: "conv-timing",
        userMessageId: "u-timing",
        assistantMessageId: "a-timing",
    });
    applySseEvent(acc, "tool-call", {
        callId: "tc-1",
        toolName: "webSearch",
        args: { query: "deno" },
    });
    applySseEvent(acc, "tool-result", {
        callId: "tc-1",
        toolName: "webSearch",
        result: { hits: 2 },
        durationMs: 640,
    });
    applySseEvent(acc, "token", "Here are the results.");
    applySseEvent(acc, "done", {
        assistantMessageId: "a-timing",
        inputTokens: 50,
        outputTokens: 20,
        timing: {
            durationMs: 2450,
            firstTokenMs: 920,
            toolDurationMs: 640,
        },
    });

    assertEquals(acc.liveParts[1], {
        type: "tool-result",
        callId: "tc-1",
        toolName: "webSearch",
        result: { hits: 2 },
        error: undefined,
        durationMs: 640,
    });
    assertEquals(acc.donePayload?.timing, {
        durationMs: 2450,
        firstTokenMs: 920,
        toolDurationMs: 640,
    });

    const completed = makeSnapshot({
        meta: acc.meta!,
        liveText: acc.liveText,
        liveParts: acc.liveParts,
        isDone: true,
        inputTokens: acc.donePayload?.inputTokens,
        outputTokens: acc.donePayload?.outputTokens,
        timing: acc.donePayload?.timing,
    });
    const asst = completed.messages.find((m) => m.id === "a-timing")!;
    const metricsPart = asst.parts?.find((p) => p.type === "metrics");
    assertEquals(metricsPart, {
        type: "metrics",
        durationMs: 2450,
        firstTokenMs: 920,
        toolDurationMs: 640,
    });
});

test("useAskStream: M4.4 createTokenFrameBatcher batches rAF tokens, cancels on control frames, and degrades synchronously when hidden or without rAF", () => {
    // 1. Visible browser with rAF: coalesces multiple read batches into 1 animation frame
    let flushes = 0;
    let nextId = 1;
    const queued = new Map<number, FrameRequestCallback>();
    const cancelled: number[] = [];

    let visibility: DocumentVisibilityState = "visible";
    const batcher = createTokenFrameBatcher(
        () => {
            flushes += 1;
        },
        {
            requestAnimationFrame: (cb) => {
                const id = nextId++;
                queued.set(id, cb);
                return id;
            },
            cancelAnimationFrame: (id) => {
                cancelled.push(id);
                queued.delete(id);
            },
            getVisibilityState: () => visibility,
        },
    );

    batcher.markDirty();
    batcher.commitReadBatch();
    batcher.markDirty();
    batcher.commitReadBatch();
    assertEquals(flushes, 0);
    assertEquals(queued.size, 1);
    assertEquals(batcher.hasPending(), true);

    // Fire the scheduled animation frame
    const [[firstId, firstCb]] = [...queued.entries()];
    queued.delete(firstId);
    firstCb(16.7);
    assertEquals(flushes, 1);
    assertEquals(batcher.hasPending(), false);

    // 2. Control frame cancels queued rAF without double flush
    batcher.markDirty();
    batcher.commitReadBatch();
    assertEquals(queued.size, 1);
    batcher.cancel();
    assertEquals(queued.size, 0);
    assertEquals(cancelled.length, 1);
    assertEquals(batcher.hasPending(), false);
    assertEquals(flushes, 1);

    // 3. Loop-exit flush() cancels queued rAF and flushes synchronously
    batcher.markDirty();
    batcher.commitReadBatch();
    assertEquals(queued.size, 1);
    batcher.flush();
    assertEquals(queued.size, 0);
    assertEquals(flushes, 2);
    assertEquals(batcher.hasPending(), false);

    // 4. Hidden tab degrades to synchronous flush per read batch
    visibility = "hidden";
    batcher.markDirty();
    batcher.commitReadBatch();
    assertEquals(queued.size, 0);
    assertEquals(flushes, 3);
    assertEquals(batcher.hasPending(), false);

    // 5. No-rAF environment (Deno tests) degrades to synchronous flush per read batch
    let noRafFlushes = 0;
    const noRafBatcher = createTokenFrameBatcher(
        () => {
            noRafFlushes += 1;
        },
        {
            requestAnimationFrame: undefined,
            cancelAnimationFrame: undefined,
            getVisibilityState: () => "visible",
        },
    );
    noRafBatcher.markDirty();
    noRafBatcher.commitReadBatch();
    assertEquals(noRafFlushes, 1);
    assertEquals(noRafBatcher.hasPending(), false);
});

for (const existing of [false, true]) {
    test(existing ? "rejects a changed branch during preview" : "rejects changed tools during preview", async () => {
        const requests: string[] = [];
        const preview = Promise.withResolvers<Response>();
        await withMockFetch(async (input, init) => {
            if (requestPath(input) === "/api/ai/rollout") return okEnvelopeResponse(aiStage(existing ? "send" : "write"));
            if (init?.method !== "POST") return okEnvelopeResponse([]);
            requests.push(requestPath(input));
            if (requestPath(input) === "/api/ai/context/preview") return preview.promise;
            throw new Error("A stale request reached submission");
        }, () => withMounted(async (ctx) => {
            const options = streamOptions();
            const signalEpoch = { current: 0 };
            const context = { reading: "analyze" as const };
            const account = { owner: "u1" };
            const isCurrent = () => true;
            let delivery!: AskDelivery;
            let changed = false;
            function Harness() {
                const stream = useAskStream({ ...options, generationEpochRef: signalEpoch });
                const tasks = useChatTasks({ accountId: "u1", conversationId: null, epoch: 0,
                    onSettled: () => {}, onLease: () => {} });
                const conversation = existing ? makeConversation([], { branchRevision: changed ? 3 : 1 }).conversation : null;
                delivery = useAskDelivery({
                    accountId: "u1", conversation, messages: [], model: options.models[0]!,
                    spaceId: null, historyEnabled: true, systemInstruction: null,
                    tools: { documents: !existing && changed }, generation: {}, context, isCurrent,
                    interaction: { modelPk: "m1" }, guard: null, historyGuard: null,
                    view: {
                        side: undefined, leaf: null, locatingLeaf: false, retryLeaf: undefined, navigationCurrent: () => true, accept: async () => undefined,
                        refresh: async () => {}, follow: () => {},
                    },
                    tasks,
                    signalEpoch, onError: () => {},
                    sendImmediate: stream.sendChatRequest, capture: () => () => {},
                    expectsAttachments: () => false, restricted: () => null, draftIdentity: "draft", getDraftVersion: () => null, resourceEpoch: 0,
                });
                return null;
            }
            const tree = () => createElement(AccountContext.Provider, { value: account }, createElement(Harness));
            await ctx.render(tree());
            assertEquals(delivery.build("question").interaction, existing ? undefined : { modelPk: "m1" });
            assertEquals(delivery.disabled, false);
            let pending!: Promise<boolean>;
            await ctx.actFlush(() => { pending = delivery.send("question"); });
            assertEquals(requests, ["/api/ai/context/preview"]);
            changed = true;
            await ctx.render(tree());
            await ctx.actFlush(async () => {
                preview.resolve(okEnvelopeResponse({ problems: [], previewId: "previous" }));
                assertEquals(await pending, false);
            });
            assertEquals(requests, ["/api/ai/context/preview"]);
        }));
    });
}

for (const mode of ["临时", "请求禁用历史", "inline", "editor", "只读"] as const) {
    test(mode + "在响应头返回前停止会立即中止连接", async () => {
        const gate = Promise.withResolvers<Response>();
        let signal: AbortSignal | null | undefined;
        await withMockFetch(async (_input, init) => {
            signal = init?.signal;
            return gate.promise;
        }, () => withMounted(async (ctx) => {
            let stream!: UseAskStreamResult;
            function Harness() {
                stream = useAskStream({
                    ...streamOptions(),
                    newConvHistoryEnabled: mode !== "临时",
                    canDetach: mode !== "只读",
                });
                return null;
            }
            const tree = createElement(Harness);
            await ctx.render(mode === "只读"
                ? createElement(AccountContext.Provider, { value: { owner: "u1" } }, tree)
                : tree);
            let sent!: Promise<boolean>;
            await ctx.actFlush(() => {
                sent = stream.sendChatRequest("早停", undefined,
                    mode === "inline" ? { entry: mode } :
                    mode === "editor" ? { request: { message: "早停", entry: mode } } :
                    mode === "请求禁用历史" ? { request: { message: "早停", historyEnabled: false } } : {});
            });
            await ctx.actFlush(async () => {
                stream.stop();
                assertEquals(signal?.aborted, true);
                gate.reject(new DOMException("aborted", "AbortError"));
                assertEquals(await sent, true);
            });
            assertEquals(stream.isStreaming, false);
        }));
    });
}

for (const idSource of ["header", "meta"]) {
    test("stop before the " + idSource + " cancels exactly once, even when leaving first", async () => {
        const gate = Promise.withResolvers<Response>();
        const requests: string[] = [];
        await withMockFetch(async (input, init) => {
            const path = requestPath(input);
            requests.push(path);
            if (path === "/api/ai/chat/stream") return gate.promise;
            assertEquals(init?.method, "POST");
            assertEquals(new Headers(init?.headers).get("X-Expected-User-Id"), "u1");
            return okEnvelopeResponse({ taskId: "early", status: "cancel_requested" });
        }, () => withMounted(async (ctx) => {
            const updates: string[] = [];
            let stream!: ReturnType<typeof useAskStream>;
            function Harness() {
                stream = useAskStream({
                    ...streamOptions(),
                    setConversation: () => { updates.push("conversation"); },
                    setError: (value) => { if (value) updates.push(value); },
                });
                return null;
            }
            await ctx.render(createElement(Harness));
            let sent!: Promise<boolean>;
            await ctx.actFlush(() => {
                sent = stream.sendChatRequest("early", undefined, {
                    onMeta: () => { updates.push("meta"); },
                });
            });
            await ctx.actFlush(() => {
                stream.stop();
                stream.stop();
                stream.reset();
            });
            await ctx.actFlush(async () => {
                gate.resolve(new Response('event: meta\ndata: {"taskId":"early","conversationId":"c","assistantMessageId":"a","userMessageId":"u"}\n\n', {
                    headers: idSource === "header" ? { "X-Ai-Task-Id": "early" } : {},
                }));
                await sent;
            });
            assertEquals(requests, ["/api/ai/chat/stream", "/api/ai/tasks/early/cancel"]);
            assertEquals(updates, []);
            assertEquals(stream.isStreaming, false);
        }));
    });
}

test("stop before meta without reset skips onMeta and suppresses errors on HTTP failure", async () => {
    const gate = Promise.withResolvers<Response>();
    const requests: string[] = [];
    const updates: string[] = [];
    await withMockFetch(async (input) => {
        const path = requestPath(input);
        requests.push(path);
        if (path === "/api/ai/chat/stream") return gate.promise;
        return okEnvelopeResponse({ taskId: "early-meta", status: "cancel_requested" });
    }, () => withMounted(async (ctx) => {
        let stream!: ReturnType<typeof useAskStream>;
        function Harness() {
            stream = useAskStream({
                ...streamOptions(),
                setConversation: () => { updates.push("conversation"); },
                setError: (value) => { if (value) updates.push("error:" + value); },
            });
            return null;
        }
        await ctx.render(createElement(Harness));
        let sent!: Promise<boolean>;
        await ctx.actFlush(() => {
            sent = stream.sendChatRequest("early-meta", undefined, {
                onMeta: () => { updates.push("meta"); },
            });
        });
        await ctx.actFlush(() => {
            stream.stop();
        });
        await ctx.actFlush(async () => {
            gate.resolve(new Response('event: meta\ndata: {"taskId":"early-meta","conversationId":"c","assistantMessageId":"a","userMessageId":"u"}\n\n'));
            await sent;
        });
        assertEquals(requests, ["/api/ai/chat/stream", "/api/ai/tasks/early-meta/cancel"]);
        assertEquals(updates, []);
        assertEquals(stream.isStreaming, false);
    }));

    const errorGate = Promise.withResolvers<Response>();
    const errors: string[] = [];
    await withMockFetch(() => errorGate.promise, () => withMounted(async (ctx) => {
        let stream!: ReturnType<typeof useAskStream>;
        function Harness() {
            stream = useAskStream({
                ...streamOptions(),
                setError: (value) => { if (value) errors.push(value); },
            });
            return null;
        }
        await ctx.render(createElement(Harness));
        let sent!: Promise<boolean>;
        await ctx.actFlush(() => {
            sent = stream.sendChatRequest("early-500");
        });
        await ctx.actFlush(() => {
            stream.stop();
        });
        await ctx.actFlush(async () => {
            errorGate.resolve(new Response(JSON.stringify({ message: "boom" }), { status: 500 }));
            await sent;
        });
        assertEquals(errors, []);
        assertEquals(stream.isStreaming, false);
    }));
});

test("a lost stream is never replayed as a paid background submission", async () => {
    const paths: string[] = [];
    await withMockFetch(async (input) => {
        paths.push(requestPath(input));
        throw new TypeError("offline");
    }, () => withMounted(async (ctx) => {
        let stream!: ReturnType<typeof useAskStream>;
        function Harness() {
            stream = useAskStream(streamOptions());
            return null;
        }
        await ctx.render(createElement(Harness));
        await ctx.actFlush(async () => { assertEquals(await stream.sendChatRequest("one"), false); });
        assertEquals(paths, ["/api/ai/chat/stream"]);
    }));
});

function streamOptions(): UseAskStreamOptions {
    return {
        user: { id: "u1" },
        models: [{
            id: "m1",
            providerId: "p1",
            modelId: "gpt-test",
            displayName: "Test",
            enabled: true,
            visibleToUsers: true,
            isDefault: true,
            supportsText: true,
            supportsVision: false,
            supportsTools: false,
            supportsStreaming: true,
            supportsReasoning: false,
            reasoningEfforts: [],
            defaultReasoningEffort: null,
            reasoningCapabilitySource: "manual",
            updatedAt: 0,
        }],
        selectedModelId: "m1",
        conversation: null,
        setConversation: () => {},
        setError: () => {},
        newConvHistoryEnabled: true,
        canDetach: true,
        newConvSystemInstruction: null,
        toolsConfig: {
            documents: false,
            apps: false,
            webSearch: false,
        },
        generationConfig: {},
    };
}

test("只读即时对话命名后继续使用手选模型和关闭联网的覆盖，不写入个人或会话偏好", async () => {
    const requests: { modelId: string; tools: { webSearch: boolean }; interaction?: unknown; conversationId?: string }[] = [];
    const writes: string[] = [];
    await withMockFetch(async (input, init) => {
        const path = requestPath(input);
        if (path === "/api/ai/rollout") return okEnvelopeResponse(aiStage("read"));
        if (path !== "/api/ai/chat/stream") {
            if (init?.method && init.method !== "GET") writes.push(path);
            return okEnvelopeResponse([]);
        }
        requests.push(JSON.parse(String(init?.body)));
        const meta = { conversationId: "c-1", userMessageId: "u" + requests.length, assistantMessageId: "a" + requests.length };
        return new Response("event: meta\ndata: " + JSON.stringify(meta) + "\n\nevent: done\ndata: {}\n\n");
    }, () => withMounted(async (ctx) => {
        const options = streamOptions();
        const manual = { ...options.models[0]!, id: "m2", modelId: "manual", isDefault: false, supportsTools: true };
        const models = [...options.models, manual];
        const signalEpoch = { current: 0 };
        const context = {};
        const isCurrent = () => true;
        let choice!: ReturnType<typeof useConversationInteraction>;
        let delivery!: AskDelivery;
        function Harness() {
            const [data, setData] = useState<ConversationFullData | null>(null);
            choice = useConversationInteraction(data?.conversation, setData, { webSearch: true }, false, "u1");
            const model = models.find(m => m.id === choice.value.modelPk) ?? models[0]!;
            const stream = useAskStream({ ...options, models, selectedModelId: model.id, conversation: data,
                setConversation: setData, generationEpochRef: signalEpoch });
            const tasks = useChatTasks({ accountId: "u1", conversationId: null, epoch: 0,
                onSettled: () => {}, onLease: () => {} });
            delivery = useAskDelivery({
                accountId: "u1", conversation: data?.conversation ?? null, messages: data?.messages ?? [], model,
                spaceId: null, historyEnabled: true, systemInstruction: null, onAdopt: choice.adopt,
                tools: choice.tools, generation: {}, context, isCurrent, guard: null, historyGuard: null,
                view: { side: undefined, leaf: null, locatingLeaf: false, retryLeaf: undefined, navigationCurrent: () => true, accept: async () => undefined, refresh: async () => {}, follow: () => {} },
                tasks, signalEpoch, onError: () => {},
                sendImmediate: stream.sendChatRequest, capture: () => () => {},
                expectsAttachments: () => false, restricted: () => null, draftIdentity: "draft", getDraftVersion: () => null, resourceEpoch: 0,
            });
            return null;
        }
        await ctx.render(createElement(AccountContext.Provider, { value: { owner: "u1" } }, createElement(Harness)));
        await ctx.actFlush(() => choice.change({ modelPk: manual.id }));
        await ctx.actFlush(() => choice.changeTools({ webSearch: false }));
        for (const text of ["first", "second"]) {
            await ctx.actFlush(async () => { assertEquals(await delivery.send(text), true); });
        }
        assertEquals(requests.map(r => [r.conversationId, r.modelId, r.tools.webSearch, r.interaction]), [
            [undefined, "manual", false, undefined], ["c-1", "manual", false, undefined],
        ]);
        assertEquals(writes, []);
    }));
});

test("late stream history cannot replace a newer answer or resurrect a deleted conversation", async () => {
    const first = Promise.withResolvers<Response>();
    const last = Promise.withResolvers<Response>();
    const row = makeConversation([]).conversation;
    let requests = 0;
    await withMockFetch(async (input) => {
        if (requestPath(input) === "/api/ai/chat/stream") {
            return new Response(
                'event: meta\ndata: {"conversationId":"c-1","userMessageId":"u1","assistantMessageId":"a1"}\n\n' +
                'event: done\ndata: {}\n\n',
            );
        }
        requests++;
        if (requests === 1) return first.promise;
        if (requests === 2) return okEnvelopeResponse([{ ...row, title: "latest" }]);
        return last.promise;
    }, () => withMounted(async (ctx) => {
        let stream!: ReturnType<typeof useAskStream>;
        let sidebar!: ReturnType<typeof useConversationHistory>;
        function Harness() {
            sidebar = useConversationHistory("u1");
            stream = useAskStream({ ...streamOptions(), loadHistory: sidebar.loadHistory });
            return null;
        }
        await ctx.render(createElement(Harness));
        for (const question of ["first", "second"]) {
            await ctx.actFlush(async () => {
                assertEquals(await stream.sendChatRequest(question), true);
            });
        }
        assertEquals(sidebar.history[0]?.title, "latest");
        await ctx.actFlush(() => first.resolve(okEnvelopeResponse([row])));
        assertEquals(sidebar.history[0]?.title, "latest");
        await ctx.actFlush(async () => {
            const loading = sidebar.loadHistory();
            sidebar.updateHistory((items) => items.filter((item) => item.id !== row.id));
            last.resolve(okEnvelopeResponse([row]));
            await loading;
        });
        assertEquals(sidebar.history, []);
    }));
});

test("late reopen and rename acknowledgements preserve a concurrent pin and newer content", async () => {
    const read = Promise.withResolvers<Response>();
    const old = makeConversation([], { closedAt: 101 }).conversation;
    const reopened = { ...old, closedAt: null };
    const newer = { ...reopened, pinnedAt: 120, updatedAt: 130, activeLeafMessageId: "new", branchRevision: 3 };
    await withMockFetch(() => read.promise, () => withMounted(async (ctx) => {
        let sidebar!: ReturnType<typeof useConversationHistory>;
        function Harness() {
            sidebar = useConversationHistory("u1");
            return null;
        }
        await ctx.render(createElement(Harness));
        await ctx.actFlush(async () => {
            const loading = sidebar.loadHistory();
            const reopen = conversationEdit({ closed: false }, reopened, old);
            sidebar.updateHistory((rows) => rows.map(reopen));
            read.resolve(okEnvelopeResponse([newer]));
            await loading;
        });
        assertEquals(sidebar.history, [newer]);
        await ctx.actFlush(() => {
            const rename = conversationEdit({ title: " Local " }, {
                ...old, title: "Local", titleManual: true, updatedAt: 110,
            }, old);
            sidebar.updateHistory((rows) => rows.map(rename));
        });
        assertEquals(sidebar.history, [{ ...newer, title: "Local", titleManual: true }]);
    }));
});

test("an instruction receipt carries an earlier manual rename without rolling back a later title", () => {
    const original = makeConversation([], { titleManual: true, revision: 1 }).conversation;
    const renamed = { ...original, title: "Renamed", updatedAt: 110 };
    const instructed = { ...renamed, systemInstruction: "New instruction", updatedAt: 120, revision: 2 };
    const rename = conversationEdit({ title: "Renamed" }, renamed, original);
    const instruct = conversationEdit({ systemInstruction: "New instruction", expectedRevision: 1 }, instructed, original);
    assertEquals(rename(instruct(original)), instructed);
    assertEquals(instruct(rename(original)), instructed);
    for (const updatedAt of [120, 130]) {
        const later = { ...original, title: "Later", updatedAt };
        assertEquals(rename(instruct(later)), { ...instructed, title: "Later", updatedAt });
    }
});

test("a pending SSE snapshot keeps a later manual rename and closure over delayed PATCH receipts", async () => {
    const original = makeConversation([], { titleManual: true, closedAt: 101 }).conversation;
    const renamed = { ...original, title: "A", updatedAt: 110, closedAt: null };
    const remote = { ...renamed, title: "B", updatedAt: 120, closedAt: 121, favoriteAt: 122 };
    const read = Promise.withResolvers<Response>();
    await withMockFetch(() => read.promise, () => withMounted(async (ctx) => {
        let sidebar!: ReturnType<typeof useConversationHistory>;
        function Harness() {
            sidebar = useConversationHistory("u1");
            return null;
        }
        await ctx.render(createElement(Harness));
        const reopen = conversationEdit({ closed: false }, { ...original, closedAt: null }, original);
        const rename = conversationEdit({ title: "A" }, renamed, original);
        assertEquals(rename(reopen(original)), renamed);
        assertEquals(rename(reopen(remote)), remote);
        const reverted = { ...remote, title: original.title };
        assertEquals(rename(reverted), reverted);
        const tied = { ...remote, updatedAt: renamed.updatedAt };
        assertEquals(rename(tied), tied);
        await ctx.actFlush(async () => {
            const loading = sidebar.loadHistory();
            sidebar.updateHistory((rows) => rows.map(reopen));
            sidebar.updateHistory((rows) => rows.map(rename));
            read.resolve(okEnvelopeResponse([remote]));
            await loading;
        });
        assertEquals(sidebar.history, [remote]);
    }));
});
test("startup history survives a pending, failed refresh and merges local edits with remote changes", async () => {
    const startup = Promise.withResolvers<Response>();
    const reset = Promise.withResolvers<Response>();
    const refresh = Promise.withResolvers<Response>();
    const row = makeConversation([]).conversation;
    const other = { ...row, id: "c-2", title: "old" };
    const requests = [startup, reset, refresh];
    await withMockFetch(() => requests.shift()!.promise, () => withMounted(async (ctx) => {
        let sidebar!: ReturnType<typeof useConversationHistory>;
        function Harness() {
            sidebar = useConversationHistory("u1");
            return null;
        }
        await ctx.render(createElement(Harness));
        const initial = sidebar.loadHistory();
        const second = sidebar.loadHistory().catch((error: unknown) => error);
        await ctx.actFlush(async () => {
            startup.resolve(okEnvelopeResponse([row, other]));
            await initial;
        });
        assertEquals(sidebar.history, [row, other]);
        const failure = new Error("offline");
        reset.reject(failure);
        assertEquals(await second, failure);
        assertEquals(sidebar.history, [row, other]);
        await ctx.actFlush(async () => {
            const pending = sidebar.loadHistory();
            sidebar.updateHistory((rows) => rows.map((item) =>
                item.id === row.id ? { ...item, title: "local" } : item,
            ));
            refresh.resolve(okEnvelopeResponse([row, { ...other, title: "remote" }]));
            await pending;
        });
        assertEquals(sidebar.history.map((item) => item.title), ["local", "remote"]);
    }));
});

for (const scenario of ["offline", "server error", "stop"] as const) {
    test(`useAskStream: ${scenario} while reading a response survives a failed refresh`, async () => {
        const originalFetch = globalThis.fetch;
        let reader!: ReadableStreamDefaultController<Uint8Array>;
        const body = new ReadableStream<Uint8Array>({
            start(controller) {
                reader = controller;
                controller.enqueue(new TextEncoder().encode(
                    'event: meta\ndata: {"conversationId":"c-1","userMessageId":"u1","assistantMessageId":"a1"}\n\n' +
                    'event: token\ndata: "部分回答"\n\n' +
                    (scenario === "stop" ? 'event: token\ndata: "未结束' : ""),
                ));
            },
        });
        globalThis.fetch = (input) => input === "/api/ai/chat/stream"
            ? Promise.resolve(new Response(body))
            : Promise.reject(new TypeError("Failed to fetch"));

        try {
            await withMounted(async (ctx) => {
                let hook!: ReturnType<typeof useAskStream>;
                let conversation: ConversationFullData | null = null;
                let error: string | null = null;
                let draft = "中途断网";
                const options = streamOptions();
                options.setInput = (value) => { draft = value; };
                options.setError = (value) => { error = value; };
                let replayMeta: (() => ConversationFullData | null) | undefined;
                options.setConversation = (next) => {
                    if (typeof next === "function") replayMeta ??= () => next(null);
                    conversation = typeof next === "function" ? next(conversation) : next;
                };
                const answer = () => conversation?.messages.at(-1);
                function Harness() {
                    hook = useAskStream(options);
                    return null;
                }
                await ctx.render(createElement(Harness));
                let pending!: Promise<boolean>;
                await ctx.actFlush(() => {
                    pending = hook.sendChatRequest(draft);
                });
                assertEquals(answer()?.status, "streaming");
                assertEquals(draft, "");
                if (scenario === "server error") {
                    await ctx.actFlush(() => {
                        reader.enqueue(new TextEncoder().encode(
                            'event: error\ndata: {"message":"模型暂不可用"}\n\n',
                        ));
                    });
                }
                const stopped = scenario === "stop";
                await ctx.actFlush(async () => {
                    if (stopped) hook.stop();
                    reader.error(new TypeError("network error"));
                    assertEquals(await pending, stopped);
                });
                const expected = stopped ? null : scenario === "server error"
                    ? "模型暂不可用"
                    : "AI 请求失败，请检查网络后重试。";
                assertEquals(error, expected);
                assertEquals(draft, stopped ? "" : "中途断网");
                const initialAnswer = replayMeta?.()?.messages.at(-1);
                assertEquals(initialAnswer?.status, "streaming");
                assertEquals(initialAnswer?.content, "");
                assertEquals(answer()?.content, "部分回答");
                assertEquals(answer()?.status, stopped ? "interrupted" : "failed");
                assertEquals(answer()?.failureReason, expected ?? undefined);
                assertEquals(hook.isStreaming, false);
            });
        } finally {
            globalThis.fetch = originalFetch;
        }
    });
}

test("useAskStream: reset() immediately releases abortRef without mutating external generationEpochRef", async () => {
    const originalFetch = globalThis.fetch;
    const firstFetchGate = Promise.withResolvers<Response>();
    let fetchCalls = 0;
    globalThis.fetch = (input) => {
        if (typeof input === "string" && input === "/api/ai/chat/stream") {
            fetchCalls += 1;
            if (fetchCalls === 1) return firstFetchGate.promise;
            const body = new ReadableStream<Uint8Array>({
                start(controller) {
                    const enc = new TextEncoder();
                    controller.enqueue(
                        enc.encode(
                            'event: meta\ndata: {"conversationId":"c-2","userMessageId":"u2","assistantMessageId":"a2"}\n\n',
                        ),
                    );
                    controller.enqueue(enc.encode("event: done\ndata: {}\n\n"));
                    controller.close();
                },
            });
            return Promise.resolve(
                new Response(body, {
                    status: 200,
                    headers: { "Content-Type": "text/event-stream" },
                }),
            );
        }
        return Promise.resolve(
            new Response(JSON.stringify([]), {
                status: 200,
                headers: { "Content-Type": "application/json" },
            }),
        );
    };

    try {
        await withMounted(async (ctx) => {
            const epochRef = { current: 5 };
            let hook!: ReturnType<typeof useAskStream>;
            function Harness() {
                hook = useAskStream({ ...streamOptions(), generationEpochRef: epochRef });
                return null;
            }

            await ctx.render(createElement(Harness));
            let firstSend!: Promise<boolean>;
            await ctx.actFlush(() => {
                firstSend = hook.sendChatRequest("first");
            });
            assertEquals(fetchCalls, 1);

            // Simulate AskPage advancing epoch and calling reset() before old fetch settles.
            epochRef.current += 1;
            const epochBeforeReset = epochRef.current;
            await ctx.actFlush(() => {
                hook.reset();
            });
            assertEquals(epochRef.current, epochBeforeReset);
            assertEquals(hook.isStreaming, false);

            // Second send must start immediately even while first fetch is still pending.
            let secondResult = false;
            await ctx.actFlush(async () => {
                secondResult = await hook.sendChatRequest("second");
            });
            assertEquals(secondResult, true);
            assertEquals(fetchCalls, 2);

            // Settle first fetch afterwards — must not clobber anything or throw.
            firstFetchGate.reject(new DOMException("aborted", "AbortError"));
            await firstSend;
        });
    } finally {
        globalThis.fetch = originalFetch;
    }
});
