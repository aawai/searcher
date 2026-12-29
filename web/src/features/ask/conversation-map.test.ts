import { test } from "vitest";
import { assertEquals } from "@std/assert";
import type { AiMessageDto } from "./types.ts";
import { readingWindow } from "./tree-utils.ts";
import {
    buildConversationMapTurns,
    CONVERSATION_MAP_MIN_TURNS,
    resolveActiveTurnId,
} from "./conversation-map.ts";
import { buildReferencedNotesMessage } from "@shared/ai/referenced-notes.ts";

function makeMsg(
    id: string,
    role: "user" | "assistant",
    content: string,
    overrides: Partial<AiMessageDto> = {},
): AiMessageDto {
    return {
        id,
        conversationId: "c-1",
        parentMessageId: null,
        role,
        content,
        parts: undefined,
        providerId: null,
        modelId: null,
        status: "complete",
        variantGroupId: null,
        inputTokens: null,
        outputTokens: null,
        createdAt: 1000,
        ...overrides,
    };
}

test("buildConversationMapTurns: pairs user turns with assistant status and strips referenced note blocks", () => {
    const refContent = buildReferencedNotesMessage(
        [{ title: "架构笔记", body: "长正文内容", rawBody: "长正文内容" }],
        "请总结这份架构方案\n第二行细节",
    );
    const branch: AiMessageDto[] = [
        makeMsg("u1", "user", refContent, { createdAt: 100 }),
        makeMsg("a1", "assistant", "<think>内部</think>回答 1\n其他细节", {
            favoriteAt: 102,
            parentMessageId: "u1",
            createdAt: 101,
        }),
        makeMsg("u2", "user", "", {
            parentMessageId: "a1",
            createdAt: 200,
            parts: [
                {
                    type: "attachment",
                    id: "att-1",
                    name: "diagram.png",
                    mimeType: "image/png",
                },
            ],
        }),
        makeMsg("a2", "assistant", "失败回答", {
            parentMessageId: "u2",
            status: "failed",
            createdAt: 201,
        }),
        makeMsg("u3", "user", "   第三轮   提问  ", {
            parentMessageId: "a2",
            createdAt: 300,
        }),
    ];

    const turns = buildConversationMapTurns(branch, branch);
    assertEquals(CONVERSATION_MAP_MIN_TURNS, 2);
    assertEquals(turns.length, 3);
    assertEquals(turns[0], {
        index: 1,
        userMessageId: "u1",
        assistantMessageId: "a1",
        preview: "请总结这份架构方案",
        conclusion: "回答 1",
        favorite: true,
        branchCount: 1,
        branchIndex: 1,
        status: "complete",
    });
    assertEquals(turns[1].preview, "附件提问");
    assertEquals(turns[1].status, "failed");
    assertEquals(turns[2].preview, "第三轮 提问");
    assertEquals(turns[2].assistantMessageId, null);
    assertEquals(turns[2].status, null);
});

test("buildConversationMapTurns: reports branch count and active index from sibling messages", () => {
    const u1 = makeMsg("u1", "user", "问题一", { createdAt: 100 });
    const a1v1 = makeMsg("a1-v1", "assistant", "回答一 v1", {
        parentMessageId: "u1",
        createdAt: 101,
    });
    const a1v2 = makeMsg("a1-v2", "assistant", "回答一 v2", {
        parentMessageId: "u1",
        createdAt: 102,
    });
    const branch = [u1, a1v2];
    const all = [u1, a1v1, a1v2];

    const turns = buildConversationMapTurns(branch, all);
    assertEquals(turns.length, 1);
    assertEquals(turns[0].branchCount, 2);
    assertEquals(turns[0].branchIndex, 2);
});

test("resolveActiveTurnId: attributes multi-screen answers to the last turn above baseline", () => {
    const positions = [
        { id: "u1", top: -1800 },
        { id: "u2", top: -640 },
        { id: "u3", top: 420 },
    ];
    // Reading deep inside u2's assistant answer: u2 is above baseline, u3 is below
    assertEquals(resolveActiveTurnId(positions, 80), "u2");

    // Scrolled all the way to the top: all turns below baseline -> falls back to first turn
    assertEquals(
        resolveActiveTurnId(
            [
                { id: "u1", top: 120 },
                { id: "u2", top: 540 },
            ],
            80,
        ),
        "u1",
    );

    assertEquals(resolveActiveTurnId([]), null);
});

test("没有 Map.groupBy 的浏览器仍可显示地图和分段正文", () => {
    const original = Object.getOwnPropertyDescriptor(Map, "groupBy");
    Reflect.deleteProperty(Map, "groupBy");
    try {
        const q = makeMsg("q", "user", "问题");
        const a = makeMsg("a", "assistant", "答", { parentMessageId: "q" });
        const alt = makeMsg("b", "assistant", "另答", { parentMessageId: "q" });
        const next = makeMsg("n", "user", "", { parentMessageId: "a", unloaded: true });
        const all = [q, a, alt, next];
        assertEquals(buildConversationMapTurns([q, a], all)[0].branchCount, 2);
        assertEquals(readingWindow(all, [q, a, next], "q").head, "a");
    } finally {
        if (original) Object.defineProperty(Map, "groupBy", original);
    }
});

test("会话地图预览尊重持久化摘录和空投影", () => {
    const [turn] = buildConversationMapTurns([
        makeMsg("u", "user", "敏感提问", { projection: "公开问题" }),
        makeMsg("a", "assistant", "敏感回答", { projection: "", parentMessageId: "u" }),
    ]);
    assertEquals(turn.preview, "公开问题");
    assertEquals(turn.conclusion, "");
});
