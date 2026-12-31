import { expect, test } from "vitest";
import { saveBackground } from "./context-references.ts";
import { AiSpaceService } from "./space-service.ts";
import {
    TEST_USER,
    withAiService,
    collectChatStream,
    sseResponse,
    sseContent,
    SSE_DONE,
} from "./test-helpers.ts";

const user = TEST_USER.id;

test("本次不用的固定对话不占用空间历史名额，派发时仍可使用其他对话", async () => {
    const sent: string[] = [];
    const answers = ["lookup ALLOWED", "lookup privateword HIDDEN", "准备好了", "完成"];
    await withAiService({ mock: {
        models: ["gpt-4o"],
        onChat: ({ body }) => {
            sent.push(JSON.stringify(body));
            return sseResponse([sseContent(answers[sent.length - 1]), SSE_DONE]);
        },
    } }, async ({ store, service }) => {
        const spaces = new AiSpaceService(store);
        const space = await spaces.create(user, { name: "项目" });
        await spaces.update(user, space.id, 1, { historySearch: true });
        const start = async (message: string) => (await collectChatStream(service.streamChat(user, {
            spaceId: space.id, message, context: { expectedSpaceRevision: 2 },
        }))).meta!;
        await start("alpha");
        const pin = await start("beta");
        const current = await start("gamma");
        await store.nativeTransaction((db) => {
            const insert = db.prepare(`INSERT INTO ai_messages(id,conversation_id,role,content,projection,created_at)
                VALUES(?,?,'user','lookup privateword HIDDEN','lookup privateword HIDDEN',1)`);
            for (let i = 0; i < 5; i++) insert.run(`private-${i}`, pin.conversationId);
            saveBackground(db, user, current.conversationId, {
                expectedRevision: 0, expectedBranchRevision: 1,
                references: [{ type: "conversation", id: pin.conversationId }],
            }, Date.now());
        });
        await collectChatStream(service.streamChat(user, {
            conversationId: current.conversationId, message: "lookup privateword",
            context: { expectedSpaceRevision: 2, omittedIds: [pin.conversationId] },
        }));
        expect(sent[3]).toContain("ALLOWED");
        expect(sent[3]).not.toContain("HIDDEN");
    });
});

test("选段移除来源记忆后，依赖该记忆的历史回答不会阻断合法派发", async () => {
    const sent: string[] = [];
    const answers = ["选中内容 HIDDEN", "lookup DERIVED", "完成"];
    await withAiService({ mock: {
        models: ["gpt-4o"],
        onChat: ({ body }) => {
            sent.push(JSON.stringify(body));
            return sseResponse([sseContent(answers[sent.length - 1]), SSE_DONE]);
        },
    } }, async ({ store, service }) => {
        const spaces = new AiSpaceService(store);
        const space = await spaces.create(user, { name: "项目" });
        await spaces.update(user, space.id, 1, { historySearch: true });
        const spaceId = space.id;
        const context = { expectedSpaceRevision: 2 };
        const source = (await collectChatStream(service.streamChat(user, {
            spaceId, message: "alpha", context,
        }))).meta!;
        await spaces.remember(user, {
            scope: "space", spaceId, topic: "约定", content: "HIDDEN", sourceMessageId: source.messageId,
        });
        await collectChatStream(service.streamChat(user, { spaceId, message: "beta", context }));
        expect(sent[1]).toContain("HIDDEN");
        await collectChatStream(service.streamChat(user, {
            spaceId, message: "lookup",
            context: { ...context, references: [{ type: "message", id: source.messageId, start: 0, end: 4 }] },
        }));
        expect(sent[2]).toContain("选中内容");
        expect(sent[2]).not.toMatch(/HIDDEN|DERIVED/);
    });
});
