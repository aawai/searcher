import { test } from "vitest";
import { assertEquals, assertExists, assertRejects } from "@std/assert";
import { and, eq } from "drizzle-orm";
import {
    aiBlobs,
    aiConversations,
    aiMessages,
    aiModels,
    aiProviders,
} from "../../db/ai-schema.ts";
import { createTestClock, jsonResponse } from "../../testing/helpers.ts";
import {
    decryptApiKey,
    encryptApiKey,
    getCryptoVault,
    maskApiKey,
} from "./crypto.ts";
import { AiService, AiServiceError } from "./service.ts";
import {
    type ChatStreamMeta,
    collectChatStream,
    createOpenAIMockFetch,
    createTestProvider,
    parseUrl,
    SSE_DONE,
    sseContent,
    sseResponse,
    TEST_KEY,
    withAiService,
    withAiTestStore,
    withDeadline,
} from "./test-helpers.ts";

function messageText(content: unknown): string {
    if (typeof content === "string") return content;
    if (!Array.isArray(content)) return "";
    return content.map((part: { text?: string }) => part.text ?? "").join("");
}

function echoMockFetch(
    modelId: string,
    onMessages?: (msgs: Array<{ role: string; content: string }>) => void,
): typeof fetch {
    return createOpenAIMockFetch({
        models: [modelId],
        onChat: ({ body }) => {
            const rawMsgs = body.messages as Array<
                { role: string; content: unknown }
            >;
            onMessages?.(
                rawMsgs.map((m) => ({
                    role: m.role,
                    content: messageText(m.content),
                })),
            );
            const last = rawMsgs[rawMsgs.length - 1]?.content;
            return sseResponse([sseContent(`Echo: ${last}`), SSE_DONE]);
        },
    });
}

test("AI Crypto: encryptApiKey & decryptApiKey works with mask", async () => {
    const rawKey = "sk-test-secret-1234567890";
    const cipher = await encryptApiKey(rawKey, TEST_KEY);
    assertEquals(typeof cipher, "string");
    assertEquals(await decryptApiKey(cipher, TEST_KEY), rawKey);

    const masked = maskApiKey(rawKey);
    assertEquals(masked.startsWith("sk-"), true);
    assertEquals(masked.endsWith("7890"), true);
    assertEquals(masked.includes("..."), true);

    // Bounded LRU vault cache reuses instances per key and evicts past 16.
    const first = getCryptoVault("vault-cache-key-0");
    assertEquals(getCryptoVault("vault-cache-key-0") === first, true);
    for (let i = 1; i <= 16; i++) {
        getCryptoVault(`vault-cache-key-${i}`);
    }
    assertEquals(getCryptoVault("vault-cache-key-0") === first, false);
});

test("AI Service: Provider creation requires /models discovery & sets default model", async () => {
    await withAiService(
        {
            mock: { models: [{ id: "mock-model-1" }, { id: "mock-model-2", supports_text: true }] },
            withProvider: false,
        },
        async ({ service }) => {
            await assertRejects(
                () =>
                    createTestProvider(service, "user-1", {
                        name: "Sys Provider",
                        apiKey: "sk-sys",
                        scope: "system",
                        isAdmin: false,
                    }),
                Error,
                "只有管理员可以创建系统级 AI 服务商",
            );

            const sysProvider = await createTestProvider(service, "admin-1", {
                name: "Sys Provider",
                apiKey: "sk-sys-1234567890",
                scope: "system",
            });
            assertEquals(sysProvider.scope, "system");
            assertEquals(sysProvider.apiKeyMasked.includes("sk-"), true);

            const models = await service.listModels(
                "user-1",
                sysProvider.id,
                false,
            );
            assertEquals(
                models.map((m) => [m.modelId, m.isDefault]),
                [["mock-model-1", false], ["mock-model-2", true]],
            );
        },
    );
});

test("AI Service: Streaming chat sends prior conversation history upstream", async () => {
    const upstreamMessages: Array<Array<{ role: string; content: string }>> =
        [];
    await withAiService(
        {
            fetchFn: echoMockFetch(
                "model-stream",
                (msgs) => upstreamMessages.push(msgs),
            ),
        },
        async ({ service, providerId }) => {
            const turn1 = await collectChatStream(service.streamChat("user-1", {
                providerId,
                modelId: "model-stream",
                message: "Hello world!",
            }));
            const convId = turn1.meta!.conversationId;
            assertEquals(turn1.tokens, "Echo: Hello world!");
            assertEquals(upstreamMessages[0], [
                { role: "user", content: "Hello world!" },
            ]);

            const conv1 = await service.getConversation("user-1", convId);
            assertEquals(conv1.conversation.title, "Hello world!");
            assertEquals(conv1.messages.length, 2);
            assertEquals(
                [conv1.messages[1].content, conv1.messages[1].status],
                ["Echo: Hello world!", "complete"],
            );

            const turn2 = await collectChatStream(service.streamChat("user-1", {
                conversationId: convId,
                providerId,
                modelId: "model-stream",
                message: "Second message",
            }));
            assertEquals(turn2.tokens, "Echo: Second message");
            assertEquals(upstreamMessages[1], [
                { role: "user", content: "Hello world!" },
                { role: "assistant", content: "Echo: Hello world!" },
                { role: "user", content: "Second message" },
            ]);

            const conv2 = await service.getConversation("user-1", convId);
            assertEquals(conv2.messages.length, 4);
            assertEquals(
                [conv2.messages[2].content, conv2.messages[3].content],
                ["Second message", "Echo: Second message"],
            );
        },
    );
});

test("AI Provider update and refresh leave database available during model discovery", async () => {
    let discovered = [{ id: "first" }];
    let blockDiscovery = false;
    let discoveryStarted = Promise.withResolvers<void>();
    let releaseDiscovery = Promise.withResolvers<void>();
    const fetchFn: typeof fetch = async () => {
        if (blockDiscovery) {
            discoveryStarted.resolve();
            await releaseDiscovery.promise;
        }
        return Response.json({ data: discovered });
    };

    await withAiService(
        { fetchFn, withProvider: false },
        async ({ service }) => {
            const provider = await createTestProvider(service, "user-1", {
                name: "First",
                apiKey: "key-first",
            });
            blockDiscovery = true;

            const runWhileBlocked = async <T>(
                action: Promise<T>,
                label: string,
                checkDuring: () => Promise<void>,
            ): Promise<T> => {
                discoveryStarted = Promise.withResolvers<void>();
                releaseDiscovery = Promise.withResolvers<void>();
                try {
                    await withDeadline(
                        discoveryStarted.promise,
                        `${label} discovery never started`,
                    );
                    await withDeadline(
                        checkDuring(),
                        `database blocked during ${label} discovery`,
                    );
                } finally {
                    releaseDiscovery.resolve();
                }
                return await action;
            };

            const updated = await runWhileBlocked(
                service.updateProvider("user-1", provider.id, {
                    name: "Updated",
                    apiKey: "key-next",
                }),
                "provider update",
                async () => {
                    assertEquals(
                        (await service.listProviders("user-1"))[0].name,
                        "First",
                    );
                },
            );
            assertEquals(updated.name, "Updated");

            const refreshed = await runWhileBlocked(
                service.refreshProviderModels("user-1", provider.id),
                "provider refresh",
                async () => {
                    await service.listProviders("user-1");
                },
            );
            assertEquals(refreshed.map(m => m.modelId), ["first"]);
            blockDiscovery = false;
            discovered = [{ id: "first" }, { id: "second" }];
            const preview = await service.providers.previewExisting("user-1", provider.id, (await service.listProviders("user-1"))[0].updatedAt);
            await service.providers.applyExisting("user-1", provider.id, { previewId: preview.previewId, selected: ["second"] });
            assertEquals(
                (await service.listModels("user-1", provider.id)).map((m) => m.modelId).sort(),
                ["first", "second"],
            );
        },
    );
});

test("AI Service: History disabled (spec 7.4) maintains current context but excluded from history list", async () => {
    await withAiService(
        { fetchFn: echoMockFetch("model-history-off") },
        async ({ service, providerId }) => {
            const turn1 = await collectChatStream(service.streamChat("user-1", {
                providerId,
                modelId: "model-history-off",
                message: "Secret conversation 1",
                historyEnabled: false,
            }));
            const convId = turn1.meta!.conversationId;
            const conv1 = await service.getConversation("user-1", convId);
            assertEquals(conv1.conversation.historyEnabled, false);
            assertEquals(conv1.messages.length, 2);

            await collectChatStream(service.streamChat("user-1", {
                conversationId: convId,
                providerId,
                modelId: "model-history-off",
                message: "Secret conversation 2",
            }));
            assertEquals(
                (await service.getConversation("user-1", convId)).messages
                    .length,
                4,
            );
            assertEquals(
                (await service.listConversations("user-1")).some((item) =>
                    item.id === convId
                ),
                false,
            );
        },
    );
});

test("AI Service: Partial token Abort persists interrupted content", async () => {
    await withAiService(
        {
            mock: {
                models: ["model-abort"],
                chatChunks: [
                    sseContent("First partial token; "),
                    sseContent("second partial token; "),
                    sseContent("third partial token that should be discarded"),
                    SSE_DONE,
                ],
            },
        },
        async ({ service, providerId }) => {
            const abortController = new AbortController();
            const stream = service.streamChat("user-1", {
                providerId,
                modelId: "model-abort",
                message: "Start streaming",
            }, abortController.signal);

            let convId = "";
            let assistantMsgId = "";
            let receivedTokens = "";
            for await (const chunk of stream) {
                if (chunk.event === "meta") {
                    const meta = chunk.data as ChatStreamMeta;
                    convId = meta.conversationId;
                    assistantMsgId = meta.messageId;
                } else if (chunk.event === "token") {
                    receivedTokens += chunk.data as string;
                    if (receivedTokens.includes("second partial token;")) {
                        abortController.abort();
                    }
                }
            }

            const expectedPartial =
                "First partial token; second partial token; ";
            assertEquals(receivedTokens, expectedPartial);
            const conv = await service.getConversation("user-1", convId);
            assertEquals(conv.messages.length, 2);
            const [userMsg, assistantMsg] = conv.messages;
            assertEquals(
                [userMsg.role, userMsg.content, userMsg.status],
                ["user", "Start streaming", "complete"],
            );
            assertEquals(
                [
                    assistantMsg.id,
                    assistantMsg.role,
                    assistantMsg.status,
                    assistantMsg.content,
                ],
                [assistantMsgId, "assistant", "interrupted", expectedPartial],
            );
        },
    );
});

test("AI Service: 4xx and 5xx responses preserve failed status and error", async () => {
    let returnStatus = 500;
    let errorMessage = "";
    await withAiService(
        {
            mock: {
                models: ["model-err"],
                onChat: () =>
                    jsonResponse(
                        { error: { message: errorMessage, type: "api_error" } },
                        returnStatus,
                    ),
            },
        },
        async ({ service, providerId }) => {
            for (
                const [status, msg] of [
                    [500, "Internal server error: capacity limit"],
                    [429, "Rate limit exceeded: too many requests"],
                ] as const
            ) {
                returnStatus = status;
                errorMessage = msg;
                const { meta, error } = await collectChatStream(
                    service.streamChat("user-1", {
                        providerId,
                        modelId: "model-err",
                        message: `Test ${status} error`,
                    }),
                );
                assertExists(meta);
                assertEquals(typeof error, "string");
                assertEquals((error as string).includes(String(status)), true);

                const conv = await service.getConversation(
                    "user-1",
                    meta.conversationId,
                );
                assertEquals(conv.messages.length, 2);
                assertEquals(conv.messages[0].status, "complete");
                assertEquals(
                    [
                        conv.messages[1].id,
                        conv.messages[1].status,
                        conv.messages[1].content,
                    ],
                    [meta.messageId, "failed", ""],
                );
            }
        },
    );
});

test("AI Service: No silent provider failover when selected provider fails", async () => {
    let providerACalls = 0;
    let providerBCalls = 0;
    const mockFetch: typeof fetch = (input) => {
        const url = parseUrl(input);
        if (url.includes("provider-a.example")) {
            if (url.endsWith("/models")) {
                return Promise.resolve(
                    jsonResponse({ data: [{ id: "model-a" }] }),
                );
            }
            if (url.endsWith("/chat/completions")) {
                providerACalls++;
                return Promise.resolve(jsonResponse({
                    error: {
                        message: "Provider A backend crash",
                        type: "server_error",
                    },
                }, 500));
            }
        }
        if (url.includes("provider-b.example")) {
            if (url.endsWith("/models")) {
                return Promise.resolve(
                    jsonResponse({ data: [{ id: "model-b" }] }),
                );
            }
            if (url.endsWith("/chat/completions")) {
                providerBCalls++;
                return Promise.resolve(
                    sseResponse([sseContent("Provider B response"), SSE_DONE]),
                );
            }
        }
        return Promise.resolve(new Response("Not Found", { status: 404 }));
    };

    await withAiService(
        { fetchFn: mockFetch, withProvider: false },
        async ({ service }) => {
            const providerA = await createTestProvider(service, "user-1", {
                name: "Provider A",
                baseUrl: "https://provider-a.example/v1",
            });
            await createTestProvider(service, "admin-1", {
                name: "Provider B Backup",
                baseUrl: "https://provider-b.example/v1",
                scope: "system",
            });

            const { meta, error } = await collectChatStream(
                service.streamChat("user-1", {
                    providerId: providerA.id,
                    modelId: "model-a",
                    message: "Failover check message",
                }),
            );
            assertExists(meta);
            assertEquals([providerACalls, providerBCalls], [1, 0]);
            assertEquals(typeof error, "string");
            assertEquals((error as string).includes("500"), true);

            const conv = await service.getConversation(
                "user-1",
                meta.conversationId,
            );
            assertEquals(conv.messages.length, 2);
            const asst = conv.messages[1];
            assertEquals(
                [asst.id, asst.providerId, asst.modelId, asst.status],
                [meta.messageId, providerA.id, "model-a", "failed"],
            );
        },
    );
});

test("AI Service: Target unavailable rejects without silent failover", async () => {
    let systemChatCalls = 0;
    await withAiService(
        {
            mock: {
                models: ["sys-default", "model-active", "model-inactive"],
                onChat: () => {
                    systemChatCalls++;
                    return sseResponse([sseContent("Sys response"), SSE_DONE]);
                },
            },
            withProvider: false,
        },
        async ({ store, service }) => {
            await createTestProvider(service, "admin-1", {
                name: "System Fallback Provider",
                baseUrl: "https://sys.example.com/v1",
                scope: "system",
            });
            const userProvider = await createTestProvider(service, "user-1", {
                name: "User Provider",
                baseUrl: "https://user.example.com/v1",
            });
            const otherUserProvider = await createTestProvider(
                service,
                "admin-1",
                {
                    name: "Admin Private Provider",
                    baseUrl: "https://admin.example.com/v1",
                    scope: "user",
                    isAdmin: true,
                },
            );

            const assertChat404 = async (
                providerId: string,
                modelId: string,
            ) => {
                assertEquals(
                    (await assertRejects(
                        () =>
                            collectChatStream(service.streamChat("user-1", {
                                providerId,
                                modelId,
                                message: "Should not execute",
                            })),
                        AiServiceError,
                    )).statusCode,
                    404,
                );
            };

            await assertChat404("non-existent-provider-id", "sys-default");

            await store.run((db) =>
                db.update(aiProviders).set({ enabled: false }).where(
                    eq(aiProviders.id, userProvider.id),
                ).run()
            );
            await assertChat404(userProvider.id, "model-active");
            await store.run((db) =>
                db.update(aiProviders).set({ enabled: true }).where(
                    eq(aiProviders.id, userProvider.id),
                ).run()
            );

            const inactiveWhere = and(
                eq(aiModels.providerId, userProvider.id),
                eq(aiModels.modelId, "model-inactive"),
            );
            await store.run((db) =>
                db.update(aiModels).set({ enabled: false }).where(inactiveWhere)
                    .run()
            );
            await assertChat404(userProvider.id, "model-inactive");

            await store.run((db) =>
                db.update(aiModels).set({
                    enabled: true,
                    visibleToUsers: false,
                }).where(inactiveWhere).run()
            );
            await assertChat404(userProvider.id, "model-inactive");

            await assertChat404(otherUserProvider.id, "sys-default");

            assertEquals(systemChatCalls, 0);
            await store.run(async (db) => {
                assertEquals(
                    (await db.select().from(aiConversations).all()).length,
                    0,
                );
                assertEquals(
                    (await db.select().from(aiMessages).all()).length,
                    0,
                );
            });
        },
    );
});

test("temporary leases isolate holders, survive service restart and cascade attachments", async () => {
    await withAiTestStore(async (store) => {
        const clock = createTestClock(1_000_000);
        await store.run(async (db) => {
            await db.insert(aiConversations).values({
                id: "temporary",
                userId: "user-1",
                title: "temporary",
                historyEnabled: false,
                createdAt: clock.now(),
                updatedAt: clock.now(),
            }).run();
            await db.insert(aiBlobs).values({
                id: "attachment",
                userId: "user-1",
                conversationId: "temporary",
                mimeType: "image/png",
                data: "data",
                size: 4,
                createdAt: clock.now(),
            }).run();
        });

        const service = new AiService({ store, now: clock.now });
        const first = await service.acquireTemporaryLease(
            "user-1",
            "temporary",
        );
        const second = await service.acquireTemporaryLease(
            "user-1",
            "temporary",
        );
        await assertRejects(
            () => service.renewTemporaryLease("admin-1", "temporary", first.id),
            AiServiceError,
        );
        await assertRejects(
            () =>
                service.purgeTemporaryConversation(
                    "user-1",
                    "temporary",
                    "foreign",
                ),
            AiServiceError,
        );

        clock.advance(25 * 60_000);
        assertEquals(
            (await service.renewTemporaryLease(
                "user-1",
                "temporary",
                second.id,
            )).expiresAt,
            clock.now() + 30 * 60_000,
        );
        await service.purgeTemporaryConversation(
            "user-1",
            "temporary",
            first.id,
        );
        await service.purgeTemporaryConversation("user-1", "temporary");

        const restarted = new AiService({ store, now: clock.now });
        clock.advance(10 * 60_000);
        assertEquals(await restarted.purgeExpiredTemporaryConversations(), 0);
        await restarted.getConversation("user-1", "temporary");
        await restarted.purgeTemporaryConversation(
            "user-1",
            "temporary",
            second.id,
        );
        assertEquals(
            await store.run((db) => db.select().from(aiBlobs).all()),
            [],
        );
        await assertRejects(
            () => restarted.getConversation("user-1", "temporary"),
            AiServiceError,
        );
    });
});

test("temporary cleanup respects old data, updates, and list has no cleanup side effect", async () => {
    await withAiTestStore(async (store) => {
        const clock = createTestClock(4_000_000);
        await store.run((db) =>
            db.insert(aiConversations).values([
                {
                    id: "old",
                    userId: "user-1",
                    title: "old",
                    historyEnabled: false,
                    createdAt: 1,
                    updatedAt: 1,
                },
                {
                    id: "recent",
                    userId: "user-1",
                    title: "recent",
                    historyEnabled: false,
                    createdAt: 1,
                    updatedAt: clock.now(),
                },
            ]).run()
        );
        const service = new AiService({ store, now: clock.now });
        await service.listConversations("admin-1");
        await service.getConversation("user-1", "old");
        assertEquals(await service.purgeExpiredTemporaryConversations(), 1);
        await service.getConversation("user-1", "recent");
        clock.advance(30 * 60_000);
        assertEquals(await service.purgeExpiredTemporaryConversations(), 1);
    });
});

test("legacy temporary conversation remains available after continued activity without lease renewal", async () => {
    const clock = createTestClock(1_000_000);
    await withAiService(
        {
            now: clock.now,
            mock: { models: ["legacy-model"], chatText: "answer" },
        },
        async ({ service, providerId }) => {
            const { meta } = await collectChatStream(
                service.streamChat("user-1", {
                    providerId,
                    modelId: "legacy-model",
                    message: "first",
                    historyEnabled: false,
                }),
            );
            const convId = meta!.conversationId;

            clock.advance(25 * 60_000);
            await collectChatStream(service.streamChat("user-1", {
                conversationId: convId,
                providerId,
                modelId: "legacy-model",
                message: "continue without lease renewal",
            }));

            clock.advance(10 * 60_000);
            assertEquals(await service.purgeExpiredTemporaryConversations(), 0);
            assertEquals(
                (await service.getConversation("user-1", convId)).messages
                    .length,
                4,
            );

            clock.advance(21 * 60_000);
            assertEquals(await service.purgeExpiredTemporaryConversations(), 1);
            await assertRejects(
                () => service.getConversation("user-1", convId),
                AiServiceError,
            );
        },
    );
});

test("temporary release and expiry wait for every stream, including return at meta", async () => {
    const clock = createTestClock(1_000_000);
    await withAiService(
        { now: clock.now, mock: { models: ["lease-model"], chatText: "ok" } },
        async ({ service, providerId }) => {
            const first = service.streamChat("user-1", {
                providerId,
                modelId: "lease-model",
                message: "one",
                historyEnabled: false,
            });
            const meta = (await first.next()).value!.data as ChatStreamMeta;
            const leaseId = meta.temporaryLease!.id;
            await service.renewTemporaryLease(
                "user-1",
                meta.conversationId,
                leaseId,
            );

            const second = service.streamChat("user-1", {
                providerId,
                modelId: "lease-model",
                message: "two",
                conversationId: meta.conversationId,
            });
            await second.next();

            clock.advance(31 * 60_000);
            assertEquals(await service.purgeExpiredTemporaryConversations(), 0);
            await service.getConversation("user-1", meta.conversationId);
            await service.purgeTemporaryConversation(
                "user-1",
                meta.conversationId,
                leaseId,
            );
            await first.return(undefined);
            await service.getConversation("user-1", meta.conversationId);
            await second.return(undefined);
            await assertRejects(
                () => service.getConversation("user-1", meta.conversationId),
                AiServiceError,
            );
        },
    );
});

test("switching history mode invalidates old leases without deleting the conversation", async () => {
    await withAiTestStore(async (store) => {
        await store.run((db) =>
            db.insert(aiConversations).values({
                id: "switch",
                userId: "user-1",
                title: "switch",
                historyEnabled: false,
                createdAt: 1,
                updatedAt: 1,
            }).run()
        );
        const service = new AiService({ store });
        const lease = await service.acquireTemporaryLease("user-1", "switch");
        await service.updateConversation("user-1", "switch", {
            historyEnabled: true,
            expectedRevision: 0,
        });
        await assertRejects(
            () => service.renewTemporaryLease("user-1", "switch", lease.id),
            AiServiceError,
        );
        await service.purgeTemporaryConversation("user-1", "switch");
        const switched = await service.updateConversation("user-1", "switch", {
            historyEnabled: false,
            confirmTemporary: true,
            expectedRevision: 1,
        });
        const next = switched.temporaryLease!;
        await service.purgeTemporaryConversation("user-1", "switch", next.id);
        await assertRejects(
            () => service.getConversation("user-1", "switch"),
            AiServiceError,
        );
    });
});

test("failure or abort before meta leaves an unclaimed lease that expires after restart", async () => {
    for (const mode of ["db-failure", "abort"] as const) {
        const clock = createTestClock(1_000_000);
        await withAiService(
            { now: clock.now, mock: { models: ["lease-model"] } },
            async ({ store, service, providerId }) => {
                if (mode === "db-failure") {
                    await store.nativeTransaction((db) =>
                        db.exec(
                            "CREATE TRIGGER reject_ai_message BEFORE INSERT ON ai_messages BEGIN SELECT RAISE(FAIL, 'failure'); END",
                        )
                    );
                    const stream = service.streamChat("user-1", {
                        providerId,
                        modelId: "lease-model",
                        message: "one",
                        historyEnabled: false,
                    });
                    await assertRejects(() => stream.next());
                } else {
                    const abort = new AbortController();
                    const stream = service.streamChat("user-1", {
                        providerId,
                        modelId: "lease-model",
                        message: "one",
                        historyEnabled: false,
                    }, abort.signal);
                    const pending = stream.next();
                    abort.abort();
                    await pending;
                    await stream.return(undefined);
                }

                assertEquals(
                    (await store.run((db) =>
                        db.select().from(aiConversations).all()
                    )).length,
                    1,
                );
                clock.advance(30 * 60_000);
                assertEquals(
                    await new AiService({ store, now: clock.now })
                        .purgeExpiredTemporaryConversations(),
                    1,
                );
            },
        );
    }
});

test("temporary cleanup retries after a database failure", async () => {
    await withAiTestStore(async (store) => {
        const origSet = globalThis.setInterval;
        const origClear = globalThis.clearInterval;
        let tick: (() => void) | undefined;
        try {
            await store.run((db) =>
                db.insert(aiConversations).values({
                    id: "expired",
                    userId: "user-1",
                    title: "expired",
                    historyEnabled: false,
                    createdAt: 1,
                    updatedAt: 1,
                }).run()
            );
            await store.nativeTransaction((db) =>
                db.exec(
                    "CREATE TRIGGER reject_cleanup BEFORE DELETE ON ai_conversations BEGIN SELECT RAISE(FAIL, 'cleanup failed'); END",
                )
            );
            globalThis.setInterval = ((cb: () => void) => {
                tick = cb;
                return 1;
            }) as typeof setInterval;
            globalThis.clearInterval = (() => {}) as typeof clearInterval;

            const service = new AiService({ store, now: () => 4_000_000 });
            service.startTemporaryCleanup();
            assertExists(tick);
            tick();
            await service.getConversation("user-1", "expired");
            await store.nativeTransaction((db) =>
                db.exec("DROP TRIGGER reject_cleanup")
            );
            tick();
            await service.stopTemporaryCleanup();
            assertEquals(
                (await assertRejects(
                    () => service.getConversation("user-1", "expired"),
                    AiServiceError,
                )).statusCode,
                404,
            );
        } finally {
            globalThis.setInterval = origSet;
            globalThis.clearInterval = origClear;
        }
    });
});

test("pending releases survive restart, while a new holder or history conversion cancels them", async () => {
    const clock = createTestClock(1_000_000);
    await withAiService(
        { now: clock.now, mock: { models: ["lease-model"], chatText: "ok" } },
        async ({ store, service, providerId }) => {
            const start = (conversationId?: string) =>
                service.streamChat("user-1", {
                    providerId,
                    modelId: "lease-model",
                    message: "one",
                    ...(conversationId
                        ? { conversationId }
                        : { historyEnabled: false }),
                });
            const restarted = new AiService({ store, now: clock.now });

            // 1. Leased pending release survives restart
            const first = start();
            const firstMeta = (await first.next()).value!
                .data as ChatStreamMeta;
            await service.renewTemporaryLease(
                "user-1",
                firstMeta.conversationId,
                firstMeta.temporaryLease!.id,
            );
            await service.purgeTemporaryConversation(
                "user-1",
                firstMeta.conversationId,
                firstMeta.temporaryLease!.id,
            );
            assertEquals(
                await restarted.purgeExpiredTemporaryConversations(),
                1,
            );
            await first.return(undefined);

            // 2. Legacy pending release survives restart
            await store.run((db) =>
                db.insert(aiConversations).values({
                    id: "legacy-pending",
                    userId: "user-1",
                    title: "legacy",
                    historyEnabled: false,
                    createdAt: clock.now(),
                    updatedAt: clock.now(),
                }).run()
            );
            const legacy = start("legacy-pending");
            await legacy.next();
            await service.purgeTemporaryConversation(
                "user-1",
                "legacy-pending",
            );
            assertEquals(
                await restarted.purgeExpiredTemporaryConversations(),
                1,
            );
            await legacy.return(undefined);

            // 3. New holder cancels pending release
            const protectedStream = start();
            const protectedMeta = (await protectedStream.next()).value!
                .data as ChatStreamMeta;
            await service.purgeTemporaryConversation(
                "user-1",
                protectedMeta.conversationId,
            );
            const holder = await restarted.acquireTemporaryLease(
                "user-1",
                protectedMeta.conversationId,
            );
            await protectedStream.return(undefined);
            assertEquals(
                await restarted.purgeExpiredTemporaryConversations(),
                0,
            );
            clock.advance(30 * 60_000);
            await restarted.updateConversation(
                "user-1",
                protectedMeta.conversationId,
                { title: "still active" },
            );
            assertEquals(
                await restarted.purgeExpiredTemporaryConversations(),
                0,
            );
            await restarted.getConversation(
                "user-1",
                protectedMeta.conversationId,
            );

            // A conversion cannot silently outlive an in-flight request.
            const historyStream = start(protectedMeta.conversationId);
            await historyStream.next();
            await service.purgeTemporaryConversation(
                "user-1",
                protectedMeta.conversationId,
                holder.id,
            );
            await assertRejects(() => service.updateConversation(
                "user-1", protectedMeta.conversationId,
                { historyEnabled: true, expectedRevision: 0 },
            ), AiServiceError, "正在生成");
            const replacement = await service.acquireTemporaryLease("user-1",protectedMeta.conversationId);
            await historyStream.return(undefined);
            await service.updateConversation("user-1",protectedMeta.conversationId,{historyEnabled:true,expectedRevision:0});
            await assertRejects(() => service.renewTemporaryLease("user-1",protectedMeta.conversationId,replacement.id),AiServiceError);
            assertEquals(
                await restarted.purgeExpiredTemporaryConversations(),
                0,
            );
            assertEquals(
                (await restarted.getConversation(
                    "user-1",
                    protectedMeta.conversationId,
                )).conversation.historyEnabled,
                true,
            );
        },
    );
});

test("AI Service: personal owner retains disabled models, visibility stays synced, and default invariants hold", async () => {
    await withAiService(
        { mock: { models: [{ id: "m1", supports_text: true }, "m2"], chatText: "ok" }, withProvider: false },
        async ({ service }) => {
            const userProvider = await createTestProvider(service, "user-1", {
                name: "My Personal AI",
                baseUrl: "https://personal.example.com/v1",
            });
            const [m1, m2] = await service.listModels(
                "user-1",
                userProvider.id,
                false,
            );
            assertEquals([m1.isDefault, m1.providerEnabled], [true, true]);

            const disabledM1 = await service.updateModel("user-1", m1.id, {
                enabled: false,
            }, false);
            assertEquals(
                [
                    disabledM1.enabled,
                    disabledM1.visibleToUsers,
                    disabledM1.isDefault,
                ],
                [false, false, false],
            );

            const afterDisable = await service.listModels(
                "user-1",
                userProvider.id,
                false,
            );
            assertEquals(afterDisable.length, 2);
            assertEquals(
                afterDisable.find((m) => m.id === m1.id)?.enabled,
                false,
            );
            assertEquals(
                (await assertRejects(
                    () =>
                        service.updateModel("user-1", m1.id, {
                            isDefault: true,
                        }, false),
                    AiServiceError,
                )).statusCode,
                400,
            );

            const reEnabledM1 = await service.updateModel("user-1", m1.id, {
                enabled: true,
            }, false);
            assertEquals(
                [reEnabledM1.enabled, reEnabledM1.visibleToUsers],
                [true, true],
            );
            assertEquals(
                (await service.resolveTargetModel(
                    "user-1",
                    userProvider.id,
                    "m1",
                )).model.id,
                m1.id,
            );

            const sysProvider = await createTestProvider(service, "admin-1", {
                name: "Shared System AI",
                baseUrl: "https://system.example.com/v1",
                scope: "system",
            });
            const [sysM1, sysM2] = await service.listModels(
                "admin-1",
                sysProvider.id,
                true,
            );
            assertEquals(sysM1.isDefault, true);

            const hiddenSysM1 = await service.updateModel("admin-1", sysM1.id, {
                visibleToUsers: false,
            }, true);
            assertEquals(
                [
                    hiddenSysM1.enabled,
                    hiddenSysM1.visibleToUsers,
                    hiddenSysM1.isDefault,
                ],
                [true, false, false],
            );
            assertEquals(
                (await assertRejects(
                    () =>
                        service.updateModel("admin-1", sysM1.id, {
                            isDefault: true,
                        }, true),
                    AiServiceError,
                )).statusCode,
                400,
            );
            assertEquals(
                (await service.listModels("user-1", sysProvider.id, false))
                    .map((m) => m.id),
                [sysM2.id],
            );

            await service.updateProvider("admin-1", sysProvider.id, {
                enabled: false,
            }, true);
            assertEquals(
                await service.listModels("user-1", sysProvider.id, false),
                [],
            );
            const adminDisabled = await service.listModels(
                "admin-1",
                sysProvider.id,
                true,
            );
            assertEquals(adminDisabled.length, 2);
            assertEquals(adminDisabled[0].providerEnabled, false);
            assertEquals(m2.enabled, true);
        },
    );
});

test("AI Service: updateProvider toggles enabled and blocks enabling imported provider with empty API key", async () => {
    await withAiService(
        { mock: { models: ["imported-model"] }, withProvider: false },
        async ({ store, service }) => {
            const importedId = "imported-provider-1";
            await store.run(async (db) => {
                await db.insert(aiProviders).values({
                    id: importedId,
                    ownerUserId: null,
                    scope: "system",
                    name: "Imported Provider",
                    baseUrl: "https://imported.example.com/v1",
                    encryptedApiKey: await encryptApiKey("", TEST_KEY),
                    discoveryMode: "auto",
                    enabled: false,
                    createdAt: 1000,
                    updatedAt: 1000,
                }).run();
            });

            assertEquals(
                (await assertRejects(
                    () =>
                        service.updateProvider(
                            "admin-1",
                            importedId,
                            { enabled: true },
                            true,
                        ),
                    AiServiceError,
                )).statusCode,
                400,
            );

            for (
                const [patch, expected] of [
                    [{ apiKey: "sk-real-imported-key", enabled: true }, true],
                    [{ enabled: false }, false],
                    [{ enabled: true }, true],
                ] as const
            ) {
                assertEquals(
                    (await service.updateProvider(
                        "admin-1",
                        importedId,
                        patch,
                        true,
                    )).enabled,
                    expected,
                );
            }
            assertEquals(await service.listModels("admin-1", importedId), []);
        },
    );
});

test("AI Service: admin can switch provider scope between user and system while non-admin is rejected", async () => {
    await withAiService(
        { mock: { models: ["m-alpha", "m-beta"] }, withProvider: false },
        async ({ service }) => {
            const adminProvider = await service.createProvider(
                "admin-1",
                {
                    name: "Admin Personal",
                    baseUrl: "https://switch.example.com/v1",
                    apiKey: "sk-switch-key",
                    scope: "user",
                },
                true,
            );
            assertEquals(adminProvider.scope, "user");
            assertEquals(adminProvider.ownerUserId, "admin-1");

            const initialModels = await service.listModels(
                "admin-1",
                adminProvider.id,
                true,
            );
            const alpha = initialModels.find((m) => m.modelId === "m-alpha")!;
            const beta = initialModels.find((m) => m.modelId === "m-beta")!;

            // Disable m-beta before promoting to system
            await service.updateModel(
                "admin-1",
                beta.id,
                { enabled: false },
                true,
            );

            // Normal user cannot see personal provider models
            assertEquals(
                (await service.listModels("user-2", undefined, false)).length,
                0,
            );

            // Promote user -> system
            const promoted = await service.updateProvider(
                "admin-1",
                adminProvider.id,
                { scope: "system" },
                true,
            );
            assertEquals(promoted.scope, "system");
            assertEquals(promoted.ownerUserId, null);

            // Promotion does not publish even an enabled personal model.
            assertEquals(await service.listModels("user-2", undefined, false), []);
            await service.updateModel("admin-1", alpha.id, { visibleToUsers: true }, true);
            const userModels = await service.listModels(
                "user-2",
                undefined,
                false,
            );
            assertEquals(userModels.map((m) => m.modelId), ["m-alpha"]);

            // Hide m-alpha from normal users while still system, then demote system -> user
            await service.updateModel(
                "admin-1",
                alpha.id,
                { visibleToUsers: false },
                true,
            );
            assertEquals(
                (await service.listModels("user-2", undefined, false)).length,
                0,
            );

            const demoted = await service.updateProvider(
                "admin-1",
                adminProvider.id,
                { scope: "user" },
                true,
            );
            assertEquals(demoted.scope, "user");
            assertEquals(demoted.ownerUserId, "admin-1");

            // Normal user still cannot see any models
            assertEquals(
                (await service.listModels("user-2", undefined, false)).length,
                0,
            );

            // m-alpha (enabled: true) was synced to visibleToUsers: true so admin owner can use it
            const afterDemote = await service.listModels(
                "admin-1",
                adminProvider.id,
                true,
            );
            assertEquals(
                afterDemote.find((m) => m.id === alpha.id)?.visibleToUsers,
                true,
            );
            assertEquals(
                afterDemote.find((m) => m.id === beta.id)?.visibleToUsers,
                false,
            );

            // Non-admin cannot escalate own provider to system
            const userProvider = await service.createProvider(
                "user-2",
                {
                    name: "User Own",
                    baseUrl: "https://user-own.example.com/v1",
                    apiKey: "sk-user-own",
                    scope: "user",
                },
                false,
            );
            assertEquals(
                (await assertRejects(
                    () =>
                        service.updateProvider(
                            "user-2",
                            userProvider.id,
                            { scope: "system" },
                            false,
                        ),
                    AiServiceError,
                )).statusCode,
                403,
            );
        },
    );
});
