import { test } from "vitest";
import { assertEquals } from "@std/assert";
import type { HomeContinueDto } from "@shared/contracts.ts";
import { documents } from "../../db/schema.ts";
import { aiConversations, aiMessages } from "../../db/ai-schema.ts";
import { withTestApp } from "../../testing/helpers.ts";

test("首页继续：鉴权、隔离、最近编辑和未完成对话", async () => {
    await withTestApp(async ({ store, request, ok, registerUser }) => {
        assertEquals((await request("/api/home/continue")).status, 401);
        const owner = await registerUser("home_owner");
        const other = await registerUser("home_other");
        const read = () =>
            ok<HomeContinueDto>("/api/home/continue", { token: owner.token });

        assertEquals(await read(), { document: null, conversation: null });

        await store.run(async (db) => {
            await db.insert(documents).values([
                {
                    id: "older",
                    userId: owner.user.id,
                    title: "Older",
                    currentBody: "- [ ] 非首页",
                    createdAt: 1,
                    updatedAt: 10,
                },
                {
                    id: "latest",
                    userId: owner.user.id,
                    title: null,
                    currentBody: "# **派生标题**",
                    createdAt: 1,
                    updatedAt: 50,
                },
                {
                    id: "inbox-latest",
                    userId: owner.user.id,
                    title: "待办",
                    kind: "inbox",
                    currentBody: "- [ ] 独立待办",
                    createdAt: 1,
                    updatedAt: 90,
                },
                {
                    id: "deleted",
                    userId: owner.user.id,
                    title: "Deleted",
                    currentBody: "- [ ] 删除",
                    isHomeFixed: true,
                    deletedAt: 1,
                    createdAt: 1,
                    updatedAt: 100,
                },
                {
                    id: "foreign",
                    userId: other.user.id,
                    title: "Foreign",
                    currentBody: "- [ ] 他人",
                    isHomeFixed: true,
                    createdAt: 1,
                    updatedAt: 200,
                },
            ]).run();
        });
        assertEquals(await read(), {
            document: { id: "latest", displayTitle: "派生标题", updatedAt: 50 },
            conversation: null,
        });

        const seedConversation = async (
            id: string,
            role: "user" | "assistant",
            status: "complete" | "streaming" | "interrupted" | "failed",
            updatedAt: number,
            extra: {
                userId?: string;
                deletedAt?: number;
                historyEnabled?: boolean;
                noLeaf?: boolean;
            } = {},
        ) => {
            await store.run(async (db) => {
                await db.insert(aiConversations).values({
                    id,
                    userId: extra.userId ?? owner.user.id,
                    title: id,
                    updatedAt,
                    createdAt: 1,
                    deletedAt: extra.deletedAt,
                    historyEnabled: extra.historyEnabled,
                    activeLeafMessageId: extra.noLeaf ? null : `${id}-leaf`,
                }).run();
                await db.insert(aiMessages).values({
                    id: `${id}-leaf`,
                    conversationId: id,
                    role,
                    status,
                    content: "内容",
                    createdAt: 1,
                }).run();
            });
        };

        await seedConversation("complete", "assistant", "complete", 100);
        await seedConversation("deleted-chat", "assistant", "failed", 200, {
            deletedAt: 1,
        });
        await seedConversation("temporary", "assistant", "interrupted", 300, {
            historyEnabled: false,
        });
        await seedConversation("foreign-chat", "user", "complete", 400, {
            userId: other.user.id,
        });
        await seedConversation("no-leaf", "assistant", "failed", 500, {
            noLeaf: true,
        });
        assertEquals((await read()).conversation, null);

        for (
            const [id, role, status, time] of [
                ["interrupted", "assistant", "interrupted", 10],
                ["failed", "assistant", "failed", 20],
                ["streaming", "assistant", "streaming", 30],
                ["waiting", "user", "complete", 40],
            ] as const
        ) {
            await seedConversation(id, role, status, time);
            assertEquals((await read()).conversation, {
                id,
                title: id,
                updatedAt: time,
            });
        }
    });
});
