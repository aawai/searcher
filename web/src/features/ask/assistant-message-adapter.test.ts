import { test } from "vitest";
import { assertEquals, assertThrows } from "@std/assert";
import { ExportedMessageRepository } from "@assistant-ui/react";
import { MessageRepository } from "@assistant-ui/core/internal";
import { convertAiMessageToThreadMessageLike } from "./assistant-message-adapter.ts";
import type { AiMessageDto } from "./types.ts";
import { makeAiMessage } from "./test-helpers.ts";

function importIntoRepo(
    dtos: AiMessageDto[],
    headId: string,
    overrideParents?: (dto: AiMessageDto) => string | null,
): MessageRepository {
    const repo = new MessageRepository();
    repo.import(
        ExportedMessageRepository.fromBranchableArray(
            dtos.map((m) => ({
                message: convertAiMessageToThreadMessageLike(m),
                parentId: overrideParents
                    ? overrideParents(m)
                    : m.parentMessageId,
            })),
            { headId },
        ),
    );
    return repo;
}

test("assistant-message-adapter: ExportedMessageRepository accepts converted user and system messages without blank-UI status rejection", () => {
    const sysMsg = makeAiMessage({
        id: "s-1",
        role: "system",
        content: "You are an expert physicist.",
        parts: undefined,
        createdAt: 500,
    });
    const userMsg = makeAiMessage({
        id: "u-1",
        role: "user",
        content: "Explain quantum teleportation",
        parts: undefined,
        createdAt: 1000,
    });

    const repo = importIntoRepo(
        [sysMsg, userMsg],
        "u-1",
        (m) => (m.id === "u-1" ? "s-1" : null),
    );
    const activeMessages = repo.getMessages();
    assertEquals(activeMessages.map((m) => m.id), ["s-1", "u-1"]);
    assertEquals(
        activeMessages.map((m) => [m.role, m.status]),
        [["system", undefined], ["user", undefined]],
    );

    assertThrows(
        () => {
            ExportedMessageRepository.fromBranchableArray([{
                message: {
                    id: "u-unadapted",
                    role: "user",
                    content: "Hello",
                    createdAt: new Date(),
                    status: {
                        type: "complete",
                        reason: "stop",
                    } as unknown as never,
                },
                parentId: null,
            }], { headId: "u-unadapted" });
        },
        Error,
        "status is only supported for assistant messages",
    );
});

test("assistant-message-adapter: ExportedMessageRepository preserves assistant streaming, complete, interrupted, and failed status snapshots", () => {
    const asst = (
        id: string,
        status: AiMessageDto["status"],
        content: string,
        parentMessageId: string | null = null,
    ) => makeAiMessage({
        id,
        parentMessageId,
        role: "assistant",
        content,
        parts: undefined,
        status,
        providerId: "p-gemini",
        modelId: "gemini-2.5-flash",
        inputTokens: 120,
        outputTokens: 80,
        createdAt: 2000,
    });

    const repo = importIntoRepo(
        [
            asst("m-stream", "streaming", "streaming token snapshot..."),
            asst(
                "m-interrupted",
                "interrupted",
                "cancelled midway",
                "m-stream",
            ),
            asst("m-failed", "failed", "", "m-interrupted"),
            asst(
                "m-complete",
                "complete",
                "fully finished response",
                "m-failed",
            ),
        ],
        "m-complete",
    );

    const cases: Array<[string, unknown, unknown?]> = [
        [
            "m-stream",
            { type: "running" },
            [{ type: "text", text: "streaming token snapshot..." }],
        ],
        [
            "m-interrupted",
            { type: "incomplete", reason: "cancelled" },
            [{ type: "text", text: "cancelled midway" }],
        ],
        [
            "m-failed",
            {
                type: "incomplete",
                reason: "error",
                error: "未能获取回答，请稍后重试。",
            },
        ],
        [
            "m-complete",
            { type: "complete", reason: "stop" },
            [{ type: "text", text: "fully finished response" }],
        ],
    ];
    for (const [id, status, content] of cases) {
        const msg = repo.getMessage(id)?.message;
        assertEquals(msg?.status, status);
        if (content !== undefined) assertEquals(msg?.content, content);
    }
});

test("assistant-message-adapter: converted messages keep their DTO ids so sibling branches resolve", () => {
    const dtos = [
        makeAiMessage({
            id: "u1",
            role: "user",
            content: "Q",
            parts: undefined,
            createdAt: 100,
        }),
        makeAiMessage({
            id: "a1",
            parentMessageId: "u1",
            role: "assistant",
            content: "A",
            parts: undefined,
            providerId: "p1",
            modelId: "m1",
            createdAt: 200,
        }),
        makeAiMessage({
            id: "u2a",
            parentMessageId: "a1",
            role: "user",
            content: "QA",
            parts: undefined,
            createdAt: 300,
        }),
        makeAiMessage({
            id: "u2b",
            parentMessageId: "a1",
            role: "user",
            content: "QB",
            parts: undefined,
            createdAt: 400,
        }),
    ];

    for (const dto of dtos) {
        assertEquals(convertAiMessageToThreadMessageLike(dto).id, dto.id);
    }
    const repo = importIntoRepo(dtos, "u2a");
    assertEquals(repo.getBranches("u2a"), ["u2a", "u2b"]);
});
