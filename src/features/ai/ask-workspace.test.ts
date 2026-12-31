import { test } from "vitest";
import { startHttpServer } from "@internal/fs/runtime.ts";
import { assert, assertEquals, assertExists, assertRejects } from "@std/assert";
import { aiBlobs, aiConversations, aiMessages } from "../../db/ai-schema.ts";
import type { AiStreamTimingDto } from "../../shared/contracts.ts";
import { jsonResponse } from "../../testing/helpers.ts";
import { DocumentsService } from "../documents/service.ts";
import {
    collectChatStream,
    type OpenAIMockOptions,
    PNG_1X1_DATA_URL,
    SSE_DONE,
    sseChunk,
    sseContent,
    sseResponse,
    sseUsage,
    withAiService,
    withAiTestStore,
} from "./test-helpers.ts";
import { executeToolCall } from "./tools.ts";

const U1 = [{ id: "u1", username: "testuser", displayName: "Test User" }];
const runWorkspace = <T>(
    mock: OpenAIMockOptions,
    fn: Parameters<typeof withAiService<T>>[1],
) => withAiService({ mock, userId: "u1", seedUsers: U1 }, fn);

function twoRoundToolMock(
    modelId: string,
    callId: string,
    query: string,
    finalText: string,
    usages: {
        round1?: { prompt: number; completion: number };
        round2: { prompt: number; completion: number };
    },
): OpenAIMockOptions {
    return {
        models: [{ id: modelId, supports_text: true, supports_tools: true }],
        onChat: ({ callIndex }) =>
            callIndex === 1
                ? sseResponse([
                      sseChunk(
                          {
                              tool_calls: [
                                  {
                                      index: 0,
                                      id: callId,
                                      function: {
                                          name: "lookup_documents",
                                          arguments: JSON.stringify({ query }),
                                      },
                                  },
                              ],
                          },
                          usages.round1
                              ? {
                                    usage: {
                                        prompt_tokens: usages.round1.prompt,
                                        completion_tokens:
                                            usages.round1.completion,
                                    },
                                }
                              : undefined,
                      ),
                      SSE_DONE,
                  ])
                : sseResponse([
                      sseContent(finalText),
                      sseUsage(usages.round2.prompt, usages.round2.completion),
                      SSE_DONE,
                  ]),
    };
}

test("AskWorkspace Phase 2: Reasoning effort validation rejects unsupported models without DB mutation", async () => {
    await runWorkspace(
        { models: ["standard-model"] },
        async ({ store, service, providerId }) => {
            await assertRejects(
                () =>
                    collectChatStream(
                        service.streamChat("u1", {
                            providerId,
                            modelId: "standard-model",
                            message: "Hello reasoning",
                            reasoningEffort: "high",
                        }),
                    ),
                Error,
                "未配置可用的推理强度",
            );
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

test("AskWorkspace Phase 2: Manual reasoning override is preserved across provider refresh", async () => {
    await runWorkspace(
        { models: ["custom-oss-model"] },
        async ({ service, providerId }) => {
            const [model] = await service.listModels("u1", providerId);
            const updated = await service.updateModel(
                "u1",
                model.id,
                {
                    reasoningOverride: {
                        enabled: true,
                        levels: ["low", "medium", "high"],
                        defaultLevel: "medium",
                    },
                },
                false,
            );
            const [refreshed] = await service.refreshProviderModels(
                "u1",
                providerId,
                false,
            );
            for (const candidate of [updated, refreshed]) {
                assertEquals(candidate.supportsReasoning, true);
                assertEquals(candidate.reasoningEfforts, [
                    "low",
                    "medium",
                    "high",
                ]);
                assertEquals(candidate.defaultReasoningEffort, "medium");
                assertEquals(candidate.reasoningCapabilitySource, "manual");
            }
        },
    );
});

test("AskWorkspace Phase 3: True parent chain, edit sibling branch, and regenerate variant", async () => {
    await runWorkspace(
        {
            models: ["chat-model"],
            chatText: "Answer",
            usage: { prompt: 10, completion: 5 },
        },
        async ({ service, providerId }) => {
            const turn1 = await collectChatStream(
                service.streamChat("u1", {
                    providerId,
                    modelId: "chat-model",
                    message: "Question 1",
                }),
            );
            const {
                conversationId: convId,
                userMessageId: user1Id,
                assistantMessageId: assistant1Id,
            } = turn1.meta!;

            const conv1 = await service.getConversation("u1", convId);
            assertEquals(conv1.messages.length, 2);
            assertEquals(conv1.conversation.activeLeafMessageId, assistant1Id);
            assertEquals(conv1.messages[0].parentMessageId, null);
            assertEquals(conv1.messages[1].parentMessageId, user1Id);

            const turn2 = await collectChatStream(
                service.streamChat("u1", {
                    conversationId: convId,
                    providerId,
                    modelId: "chat-model",
                    message: "Question 2",
                }),
            );
            const { userMessageId: user2Id, assistantMessageId: assistant2Id } =
                turn2.meta!;

            const conv2 = await service.getConversation("u1", convId);
            assertEquals(conv2.messages.length, 4);
            assertEquals(conv2.conversation.activeLeafMessageId, assistant2Id);
            assertEquals(conv2.messages[2].parentMessageId, assistant1Id);
            assertEquals(conv2.messages[3].parentMessageId, user2Id);

            const turn3 = await collectChatStream(
                service.streamChat("u1", {
                    conversationId: convId,
                    providerId,
                    modelId: "chat-model",
                    editMessageId: user1Id,
                    message: "Edited Question 1",
                }),
            );
            const conv3 = await service.getConversation("u1", convId);
            assertEquals(conv3.messages.length, 6);
            const editUserMsg = conv3.messages.find(
                (m) => m.id === turn3.meta!.userMessageId,
            );
            assertExists(editUserMsg);
            assertEquals(editUserMsg.parentMessageId, null);
            assertEquals(
                conv3.conversation.activeLeafMessageId,
                turn3.meta!.assistantMessageId,
            );

            const switched = await service.updateConversation("u1", convId, {
                activeLeafMessageId: assistant2Id,
                expectedBranchRevision: conv3.conversation.branchRevision,
            });
            assertEquals(switched.activeLeafMessageId, assistant2Id);
        },
    );
});

test("AskWorkspace Phase 4: Token usage, system instruction, search and export persist cleanly", async () => {
    await runWorkspace(
        {
            models: ["m1"],
            chatText: "Here is your plan",
            usage: { prompt: 42, completion: 18 },
        },
        async ({ service, providerId }) => {
            const { meta, done } = await collectChatStream(
                service.streamChat("u1", {
                    providerId,
                    modelId: "m1",
                    message: "I need a workout plan",
                    systemInstruction: "You are a fitness expert",
                }),
            );
            assertExists(meta);
            assertExists(done);
            assertEquals(
                [done.inputTokens, done.outputTokens, done.assistantMessageId],
                [42, 18, meta.assistantMessageId],
            );

            const conv = await service.getConversation(
                "u1",
                meta.conversationId,
            );
            assertEquals(
                conv.conversation.systemInstruction,
                "You are a fitness expert",
            );
            const asst = conv.messages.find(
                (m) => m.id === meta.assistantMessageId,
            );
            assertExists(asst);
            assertEquals([asst.inputTokens, asst.outputTokens], [42, 18]);

            const searchRes = await service.searchConversationMessages(
                "u1",
                meta.conversationId,
                "workout",
            );
            assertEquals(
                searchRes.map((m) => m.content),
                ["I need a workout plan"],
            );

            const mdExport = await service.exportConversation(
                "u1",
                meta.conversationId,
                "markdown",
            );
            assertEquals(mdExport.mimeType, "text/markdown; charset=utf-8");
            for (const marker of [
                "### User",
                "workout plan",
                "### Assistant",
            ]) {
                assertEquals(mdExport.content.includes(marker), true);
            }

            const jsonExport = await service.exportConversation(
                "u1",
                meta.conversationId,
                "json",
            );
            assertEquals(
                jsonExport.mimeType,
                "application/json; charset=utf-8",
            );
            const parsed = JSON.parse(jsonExport.content);
            assertEquals(parsed.conversation.id, meta.conversationId);
            assertEquals(parsed.messages.length, 2);
        },
    );
});

test("AskWorkspace Phase 5: Multi-round tools execution and sources persistence", async () => {
    await runWorkspace(
        twoRoundToolMock(
            "tool-model",
            "call_documents_1",
            "Apollo",
            "Based on your notes, here is the answer.",
            {
                round1: { prompt: 30, completion: 10 },
                round2: { prompt: 25, completion: 15 },
            },
        ),
        async ({ store, service, providerId }) => {
            await new DocumentsService(store).create("u1", {
                title: null,
                body: "Project Apollo plans",
                isHomeFixed: true,
            });
            const { events, meta, done } = await collectChatStream(
                service.streamChat("u1", {
                    providerId,
                    modelId: "tool-model",
                    message: "What is my secret project?",
                    tools: { documents: true },
                }),
            );
            assertExists(meta);
            assertExists(done);
            assertEquals(
                (
                    events.find((e) => e.event === "tool-call")?.data as {
                        toolName: string;
                    }
                )?.toolName,
                "documents",
            );
            const toolResultEvent = events.find(
                (e) => e.event === "tool-result",
            )?.data as {
                toolName: string;
                durationMs?: number;
            };
            assertEquals(toolResultEvent?.toolName, "documents");
            assert(
                typeof toolResultEvent?.durationMs === "number" &&
                    toolResultEvent.durationMs >= 0,
            );
            assertEquals([done.inputTokens, done.outputTokens], [55, 25]);
            const timing = done.timing as AiStreamTimingDto | undefined;
            assertExists(timing);
            assert(
                typeof timing.durationMs === "number" && timing.durationMs >= 0,
            );
            assert(
                typeof timing.firstTokenMs === "number" &&
                    timing.firstTokenMs >= 0,
            );
            assert(
                typeof timing.toolDurationMs === "number" &&
                    timing.toolDurationMs >= 0,
            );

            const conv = await service.getConversation(
                "u1",
                meta.conversationId,
            );
            const asst = conv.messages.find(
                (m) => m.id === meta.assistantMessageId,
            );
            assertExists(asst?.parts);
            assertEquals(
                asst.parts.some((p) => p.type === "tool-call"),
                true,
            );
            const persistedToolResult = asst.parts.find(
                (p) => p.type === "tool-result",
            );
            assertExists(persistedToolResult);
            assert(
                persistedToolResult.type === "tool-result" &&
                    typeof persistedToolResult.durationMs === "number" &&
                    persistedToolResult.durationMs >= 0,
            );
            const persistedMetrics = asst.parts.find(
                (p) => p.type === "metrics",
            );
            assertExists(persistedMetrics);
            assert(
                persistedMetrics.type === "metrics" &&
                    persistedMetrics.durationMs === timing.durationMs &&
                    persistedMetrics.firstTokenMs === timing.firstTokenMs &&
                    persistedMetrics.toolDurationMs === timing.toolDurationMs,
            );
            assertEquals(
                asst.content,
                "Based on your notes, here is the answer.",
            );
        },
    );
});

test("AskWorkspace: Document source citations stream and persist with document identity", async () => {
    await runWorkspace(
        twoRoundToolMock(
            "document-model",
            "call_document_1",
            "quartz",
            "The document describes quartz.",
            { round2: { prompt: 15, completion: 6 } },
        ),
        async ({ store, service, providerId }) => {
            const document = await new DocumentsService(store).create("u1", {
                title: "Quartz Field Manual",
                body: "Long-form field notes about quartz formations.",
            });
            const { events, meta } = await collectChatStream(
                service.streamChat("u1", {
                    providerId,
                    modelId: "document-model",
                    message: "Find my quartz field manual",
                    tools: { documents: true },
                }),
            );
            assertExists(meta);
            assertEquals(
                (
                    events.find((e) => e.event === "tool-call")?.data as {
                        toolName: string;
                    }
                )?.toolName,
                "documents",
            );

            const sourceEvent = events.find((e) => e.event === "sources");
            assertExists(sourceEvent);
            const streamedSource = (
                sourceEvent.data as {
                    sources: Array<Record<string, unknown>>;
                }
            ).sources[0];
            assertEquals(
                [
                    streamedSource.type,
                    streamedSource.documentId,
                    streamedSource.title,
                ],
                ["document", document.id, document.displayTitle],
            );

            const conv = await service.getConversation(
                "u1",
                meta.conversationId,
            );
            const assistant = conv.messages.find(
                (m) => m.id === meta.assistantMessageId,
            );
            const sourcesPart = assistant?.parts?.find(
                (p) => p.type === "sources",
            );
            assertExists(sourcesPart);
            const persistedSource = sourcesPart.sources[0];
            assert(persistedSource.type === "document");
            assertEquals(
                [persistedSource.documentId, persistedSource.title],
                [document.id, document.displayTitle],
            );
            assertEquals(persistedSource.version, document.version);
            assertEquals(persistedSource.snippet, undefined);
            assert(
                !JSON.stringify(assistant!.parts).includes(
                    "Long-form field notes",
                ),
            );
            assertEquals(assistant!.content, "The document describes quartz.");
        },
    );
});

test("AskWorkspace: Empty message allowed on regenerate", async () => {
    await runWorkspace(
        { models: ["m1"], chatText: "Regenerated" },
        async ({ service, providerId }) => {
            const first = await collectChatStream(
                service.streamChat("u1", {
                    providerId,
                    modelId: "m1",
                    message: "First prompt",
                }),
            );
            const regen = await collectChatStream(
                service.streamChat("u1", {
                    conversationId: first.meta!.conversationId,
                    providerId,
                    modelId: "m1",
                    regenerateMessageId: first.meta!.assistantMessageId,
                    message: "",
                }),
            );
            assertEquals(regen.tokens, "Regenerated");
        },
    );
});

test("AskWorkspace: Non-vision model rejects image attachments before DB mutations, while vision DTO strips base64", async () => {
    await runWorkspace(
        {
            models: [
                { id: "text-only-model", supports_vision: false },
                { id: "vision-model", supports_text: true, supports_vision: true },
            ],
            chatText: "I see the image!",
        },
        async ({ store, service, providerId }) => {
            const imageAttachment = {
                id: "img1",
                name: "pic.png",
                type: "image" as const,
                mimeType: "image/png",
                data: PNG_1X1_DATA_URL,
            };

            await assertRejects(
                () =>
                    collectChatStream(
                        service.streamChat("u1", {
                            providerId,
                            modelId: "text-only-model",
                            message: "Look at this image",
                            attachments: [imageAttachment],
                        }),
                    ),
                Error,
                "当前模型不支持识别图片",
            );
            await store.run(async (db) => {
                assertEquals((await db.select().from(aiBlobs).all()).length, 0);
                assertEquals(
                    (await db.select().from(aiConversations).all()).length,
                    0,
                );
            });

            const { meta } = await collectChatStream(
                service.streamChat("u1", {
                    providerId,
                    modelId: "vision-model",
                    message: "Describe this",
                    attachments: [imageAttachment],
                }),
            );
            const conv = await service.getConversation(
                "u1",
                meta!.conversationId,
            );
            const imgPart = conv.messages[0].parts?.find(
                (p) => p.type === "attachment",
            ) as { type: string; url?: string; data?: string } | undefined;
            assertExists(imgPart?.url);
            assertEquals(imgPart.data, undefined);
        },
    );
});

test("AskWorkspace: Tool call security, invalid SearXNG URL, and live SearXNG smoke test", async () => {
    await withAiTestStore(async (store) => {
        const unkRes = await executeToolCall(
            "evil_code_exec",
            {},
            {
                userId: "u1",
                store,
            },
        );
        assertEquals(unkRes.error?.includes("不支持的工具调用"), true);

        const invalidRes = await executeToolCall(
            "web_search",
            { query: "test" },
            {
                userId: "u1",
                store,
                searxngUrl: "invalid-url",
                allowedTools: { webSearch: true },
            },
        );
        assertEquals(
            invalidRes.error?.includes("未配置或未启用联网搜索服务"),
            true,
        );

        let requestedQuery = "";
        const searxngServer = await startHttpServer(
            (req) => {
                const u = new URL(req.url);
                if (u.pathname !== "/search") {
                    return new Response("Not found", { status: 404 });
                }
                requestedQuery = u.searchParams.get("q") ?? "";
                return jsonResponse({
                    results: [
                        {
                            title: "Searcher Documentation",
                            url: "https://searcher.internal/docs",
                            content:
                                "Complete guide to Ask workspace and Searcher architecture.",
                        },
                    ],
                });
            },
            { port: 0 },
        );
        try {
            const port = searxngServer.port;
            const res = await executeToolCall(
                "web_search",
                { query: "searcher workspace" },
                {
                    userId: "u1",
                    store,
                    searxngUrl: `http://127.0.0.1:${port}`,
                    allowedTools: { webSearch: true },
                },
            );
            assertEquals(res.toolName, "webSearch");
            assertEquals(requestedQuery, "searcher workspace");
            assertExists(res.sources);
            assertEquals(res.sources.length, 1);
            assertEquals(res.sources[0].title, "Searcher Documentation");
            assert(res.sources[0].type !== "document");
            assertEquals(res.sources[0].url, "https://searcher.internal/docs");
        } finally {
            await searxngServer.shutdown();
        }
    }, U1);
});
