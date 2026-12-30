import { expect, test } from "vitest";
import { parseChatRequest } from "./chat-request.ts";
import {
    collectChatStream,
    SSE_DONE,
    sseContent,
    sseResponse,
    TEST_USER,
    withAiService,
} from "./test-helpers.ts";

for (const excerptBackground of ["选中内容", undefined]) {
    test(`${excerptBackground ? "跨排版选段" : "仅排除原回答"}在编辑与重答时不重发临时背景`, async () => {
        const user = TEST_USER.id;
        const sent: string[] = [];
        await withAiService({ mock: {
            models: ["gpt-4o"],
            onChat: ({ body }) => {
                sent.push(JSON.stringify(body));
                return sseResponse([sseContent(sent.length === 1 ? "**选中**内容 PRIVATE-5829" : "完成"), SSE_DONE]);
            },
        } }, async ({ service }) => {
            const { conversationId, messageId } = (await collectChatStream(
                service.streamChat(user, { message: "原问题" }),
            )).meta!;
            const request = parseChatRequest({
                conversationId,
                message: "解释一下",
                context: { excerptMessageIds: [messageId], excerptBackground, background: "ONCE-938" },
            });
            const follow = (await collectChatStream(service.streamChat(user, request))).meta!;
            expect(sent[1]).toContain("ONCE-938");
            expect(sent[1]).not.toContain("PRIVATE-5829");
            expect(sent[1].includes("选中内容")).toBe(!!excerptBackground);
            const { messages } = await service.getConversation(user, conversationId);
            expect(JSON.stringify(messages)).not.toContain("ONCE-938");
            for (const options of [{ regenerateMessageId: follow.messageId }, { editMessageId: follow.userMessageId }]) {
                const id = options.regenerateMessageId ?? options.editMessageId;
                const saved = messages.find((m) => m.id === id)!.context!;
                expect(saved.excerptBackground).toBe(excerptBackground);
                expect(saved.excerptMessageIds).toEqual([messageId]);
                const replay = { conversationId, message: "再解释", ...options };
                await expect(service.chat.preview(user, replay)).rejects.toThrow(/重新选择/);
                await collectChatStream(service.streamChat(user, { ...replay, context: {
                    excerptMessageIds: saved.excerptMessageIds, excerptBackground: saved.excerptBackground,
                } }));
                expect(sent.at(-1)).not.toContain("ONCE-938");
                expect(sent.at(-1)).not.toContain("PRIVATE-5829");
                expect(sent.at(-1)!.includes("选中内容")).toBe(!!excerptBackground);
            }
            expect(sent).toHaveLength(4);
            await expect(service.chat.preview(user, {
                conversationId, message: "缺少来源", context: { excerptBackground: "选中内容" },
            })).rejects.toMatchObject({ statusCode: 400 });
        });
    });
}
