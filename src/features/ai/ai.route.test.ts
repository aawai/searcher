import { expect, test, vi } from "vitest";
import { aiWriteGate } from "./rollout.ts";
import { startHttpServer } from "@internal/fs/runtime.ts";
import { assertEquals } from "@std/assert";
import { join } from "node:path";
import { eq } from "drizzle-orm";
import { Hono, type MiddlewareHandler } from "hono";
import { responseMiddleware } from "@internal/hono/middleware/response.ts";
import { Routes } from "@internal/hono/routes.ts";
import {
    AiBlobStore,
    computeSha256Hex,
} from "../../internal/storage/binary-asset-store.ts";
import type { UserDto } from "@shared/contracts.ts";
import { aiBlobs, aiConversations, aiMessages } from "../../db/ai-schema.ts";
import type { DatabaseStore } from "../../db/database.ts";
import { preferences } from "../../db/schema.ts";
import type { AppDeps, AppEnv } from "../../serve/env.ts";
import {
    createTestStore,
    expectOk,
    parseSseEvents,
    withTempDir,
    withTestApp,
} from "../../testing/helpers.ts";
import { WebAppIconService } from "../webapp-icons/service.ts";
import { registerAiRoutes } from "./ai.route.ts";
import { registerTaskRoutes } from "./task.route.ts";
import { registerCapabilityRoutes } from "./capability.route.ts";
import { registerSpaceRoutes } from "./space.route.ts";
import { registerSourceRoutes } from "./source.route.ts";
import { registerImageStudioRoutes } from "./image-studio.route.ts";
import { AiService } from "./service.ts";
import {
    ADMIN_USER,
    createOpenAIMockFetch,
    createTestProvider,
    geminiImageResponse,
    openaiImageResponse,
    PNG_1X1_BASE64,
    PNG_1X1_BYTES,
    PNG_1X1_DATA_URL,
    SECOND_USER,
    SSE_DONE,
    sseContent,
    TEST_KEY,
    TEST_USER,
    withAiTestStore,
    withDeadline,
} from "./test-helpers.ts";

function buildRouteApp(
    store: DatabaseStore,
    currentUser: UserDto | null,
    mockFetch?: typeof fetch,
    icons?: WebAppIconService,
    aiBlobs?: AiBlobStore,
) {
    const service = new AiService({
        store,
        encryptionKey: TEST_KEY,
        fetchFn: mockFetch,
        icons,
        aiBlobs,
    });
    const app = new Hono<AppEnv>();
    app.use("*", responseMiddleware);
    const routes = new Routes<AppEnv>();
    const deps: AppDeps = {
        store,
        auth: {} as unknown as AppDeps["auth"],
        origin: "http://localhost:8000",
        icons,
        aiBlobs,
    };
    registerAiRoutes(routes, deps, service);
    registerTaskRoutes(routes, deps, service);
    registerCapabilityRoutes(routes, deps, service);
    registerSpaceRoutes(routes, deps, service);
    registerSourceRoutes(routes, deps, service);
    registerImageStudioRoutes(routes, deps, service);
    const mockAuth: MiddlewareHandler<AppEnv> = async (c, next) => {
        if (!currentUser) return c.fail(401, "未登录或登录已失效");
        c.set("user", currentUser);
        await next();
    };
    routes.mount(app, [mockAuth, aiWriteGate]);
    return { app, service };
}

function withRouteApp<T>(
    currentUser: UserDto | null,
    mockFetch: typeof fetch | undefined,
    fn: (ctx: {
        app: Hono<AppEnv>;
        service: AiService;
        store: DatabaseStore;
    }) => Promise<T>,
    icons?: WebAppIconService,
): Promise<T> {
    return withAiTestStore((store) =>
        fn({ ...buildRouteApp(store, currentUser, mockFetch, icons), store }),
    );
}

async function reqJson(
    app: Hono<AppEnv>,
    method: string,
    path: string,
    body?: unknown,
    headers?: Record<string, string>,
): Promise<Response> {
    return await app.request(path, {
        method,
        headers: {
            ...(body !== undefined
                ? { "Content-Type": "application/json" }
                : {}),
            ...headers,
        },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
}

const postLogo = (app: Hono<AppEnv>, body: Record<string, unknown>) =>
    reqJson(app, "POST", "/api/ai/logo-candidates", body);

test("AI Route: HTTP POST /api/ai/providers creates provider & /models endpoint lists them", async () => {
    await withRouteApp(
        ADMIN_USER,
        createOpenAIMockFetch({ models: ["model-route-1", "model-route-2"] }),
        async ({ app }) => {
            const postRes = await reqJson(app, "POST", "/api/ai/providers", {
                name: "OpenAI Official",
                baseUrl: "https://api.openai.com/v1",
                apiKey: "sk-real-secret-1234567890",
                scope: "system",
            });
            const postBody = await postRes.json();
            assertEquals([postRes.status, postBody.status], [200, true]);
            assertEquals(postBody.data.name, "OpenAI Official");
            assertEquals(postBody.data.apiKeyMasked.includes("sk-"), true);
            assertEquals(
                JSON.stringify(postBody).includes("sk-real-secret-1234567890"),
                false,
            );

            const models = await expectOk<
                Array<{ modelId: string; isDefault: boolean }>
            >(await app.request("/api/ai/models"));
            assertEquals(
                models.map((m) => [m.modelId, m.isDefault]),
                [
                    ["model-route-1", true],
                    ["model-route-2", false],
                ],
            );
        },
    );
});

test("AI Route: HTTP POST /api/ai/chat/stream returns SSE stream without leaking browser key", async () => {
    await withRouteApp(
        TEST_USER,
        createOpenAIMockFetch({
            models: ["sse-model"],
            chatChunks: [
                sseContent("Streaming "),
                sseContent("response!"),
                SSE_DONE,
            ],
        }),
        async ({ app, service }) => {
            await createTestProvider(service, "user-1", {
                apiKey: "sk-user-secret-99999",
            });
            const chatRes = await reqJson(app, "POST", "/api/ai/chat/stream", {
                message: "Hello from SSE test",
            });
            assertEquals(chatRes.status, 200);
            assertEquals(
                chatRes.headers
                    .get("Content-Type")
                    ?.includes("text/event-stream"),
                true,
            );

            const text = await chatRes.text();
            const events = parseSseEvents(text);
            assertEquals(
                events.map((e) => e.event),
                ["meta", "token", "token", "done"],
            );
            const meta = events[0].data as {
                conversationId: string;
                messageId: string;
                modelId: string;
            };
            assertEquals(
                [
                    typeof meta.conversationId,
                    typeof meta.messageId,
                    meta.modelId,
                ],
                ["string", "string", "sse-model"],
            );
            assertEquals(
                events
                    .filter((e) => e.event === "token")
                    .map((e) => e.data as string)
                    .join(""),
                "Streaming response!",
            );
            const donePayload = events[3].data as {
                conversationId: string;
                assistantMessageId: string;
                status: string;
                modelId: string;
                inputTokens: number | null;
                outputTokens: number | null;
                usage: {
                    inputTokens: number | null;
                    outputTokens: number | null;
                };
                updatedAt: number;
                activeLeafMessageId: string;
            };
            assertEquals(donePayload.status, "complete");
            assertEquals(donePayload.conversationId, meta.conversationId);
            assertEquals(donePayload.assistantMessageId, meta.messageId);
            assertEquals(donePayload.activeLeafMessageId, meta.messageId);
            assertEquals(donePayload.modelId, "sse-model");
            assertEquals(donePayload.usage, {
                inputTokens: donePayload.inputTokens,
                outputTokens: donePayload.outputTokens,
            });
            assertEquals(typeof donePayload.updatedAt, "number");
            assertEquals(text.includes("sk-user-secret-99999"), false);

            const conv = await expectOk<{
                messages: Array<{
                    id: string;
                    status: string;
                    content: string;
                }>;
            }>(
                await app.request(
                    `/api/ai/conversations/${meta.conversationId}`,
                ),
            );
            const asst = conv.messages.find((m) => m.id === meta.messageId);
            assertEquals(
                [asst?.status, asst?.content],
                ["complete", "Streaming response!"],
            );
        },
    );
});

test("AI Route: HTTP POST /api/ai/chat/stream emits meta, token, and error events on provider stream failure", async () => {
    let pulls = 0;
    const mockFetch = createOpenAIMockFetch({
        models: ["fail-stream-model"],
        onChat: () =>
            new Response(
                new ReadableStream({
                    pull(controller) {
                        if (pulls++ === 0) {
                            controller.enqueue(
                                new TextEncoder().encode(
                                    sseContent("Partial stream token "),
                                ),
                            );
                        } else {
                            controller.error(
                                new Error("upstream provider socket hang up"),
                            );
                        }
                    },
                }),
                { headers: { "Content-Type": "text/event-stream" } },
            ),
    });

    await withRouteApp(TEST_USER, mockFetch, async ({ app, service }) => {
        const provider = await createTestProvider(service, "user-1", {
            apiKey: "sk-fail-secret-99999",
        });
        const chatRes = await reqJson(app, "POST", "/api/ai/chat/stream", {
            providerId: provider.id,
            modelId: "fail-stream-model",
            message: "Test message for stream failure",
        });
        assertEquals(chatRes.status, 200);
        assertEquals(
            chatRes.headers.get("Content-Type")?.includes("text/event-stream"),
            true,
        );

        const text = await chatRes.text();
        const events = parseSseEvents(text);
        assertEquals(
            events.map((e) => e.event),
            ["meta", "token", "error"],
        );
        const meta = events[0].data as {
            conversationId: string;
            messageId: string;
            modelId: string;
        };
        assertEquals(
            [typeof meta.conversationId, typeof meta.messageId, meta.modelId],
            ["string", "string", "fail-stream-model"],
        );
        assertEquals(events[1].data, "Partial stream token ");
        assertEquals(text.includes("sk-fail-secret-99999"), false);

        const conv = await expectOk<{
            messages: Array<{ id: string; status: string; content: string }>;
        }>(await app.request(`/api/ai/conversations/${meta.conversationId}`));
        const asst = conv.messages.find((m) => m.id === meta.messageId);
        assertEquals(
            [asst?.status, asst?.content],
            ["interrupted", "Partial stream token "],
        );
        assertEquals(
            (await service.tasks.recent(TEST_USER.id))[0].status,
            "unknown",
        );
    });
});

test("AI Route: real HTTP client disconnect stops /api/ai/chat/stream provider generation", async () => {
    let providerSignal: AbortSignal | undefined;
    let providerAborted = false;
    let providerStreamStopped = false;
    let streamController:
        | ReadableStreamDefaultController<Uint8Array>
        | undefined;
    let releasePull: (() => void) | undefined;
    const abortObserved = Promise.withResolvers<void>();
    const streamStoppedObserved = Promise.withResolvers<void>();
    const markStopped = () => {
        if (providerStreamStopped) return;
        providerStreamStopped = true;
        streamStoppedObserved.resolve();
        releasePull?.();
        try {
            streamController?.close();
        } catch {
            /* closed */
        }
    };

    const mockFetch = createOpenAIMockFetch({
        models: ["tcp-disconnect-model"],
        onChat: ({ signal }) => {
            providerSignal = signal;
            if (providerSignal?.aborted) {
                providerAborted = true;
                abortObserved.resolve();
            } else {
                providerSignal?.addEventListener(
                    "abort",
                    () => {
                        providerAborted = true;
                        abortObserved.resolve();
                        markStopped();
                    },
                    { once: true },
                );
            }
            return new Response(
                new ReadableStream<Uint8Array>({
                    start(controller) {
                        streamController = controller;
                        controller.enqueue(
                            new TextEncoder().encode(
                                sseContent("first TCP delta"),
                            ),
                        );
                    },
                    pull() {
                        if (providerStreamStopped) return;
                        return new Promise<void>((r) => {
                            releasePull = r;
                        });
                    },
                    cancel: markStopped,
                }),
                { headers: { "Content-Type": "text/event-stream" } },
            );
        },
    });

    await withRouteApp(TEST_USER, mockFetch, async ({ app, service }) => {
        const provider = await createTestProvider(service, "user-1", {
            apiKey: "sk-tcp-disconnect-secret",
        });
        const server = await startHttpServer((request) => app.fetch(request), {
            hostname: "127.0.0.1",
            port: 0,
        });
        const clientAbort = new AbortController();
        let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;

        try {
            const response = await withDeadline(
                fetch(`http://127.0.0.1:${server.port}/api/ai/chat/stream`, {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({
                        providerId: provider.id,
                        modelId: "tcp-disconnect-model",
                        message: "Disconnect after the first token",
                    }),
                    signal: clientAbort.signal,
                }),
                "AI chat HTTP response",
                5_000,
            );
            assertEquals(response.status, 200);
            if (!response.body) throw new Error("Missing streaming body");
            reader = response.body.getReader();

            const decoder = new TextDecoder();
            let receivedText = "";
            let receivedToken = false;
            while (!receivedToken) {
                const { done, value } = await withDeadline(
                    reader.read(),
                    "first AI token over TCP",
                    5_000,
                );
                if (done) throw new Error("Stream ended before first token");
                receivedText += decoder.decode(value, { stream: true });
                receivedToken = receivedText.includes(
                    'event: token\ndata: "first TCP delta"',
                );
            }

            clientAbort.abort();
            await withDeadline(
                abortObserved.promise,
                "provider AbortSignal",
                5_000,
            );
            await withDeadline(
                streamStoppedObserved.promise,
                "provider stream termination",
                5_000,
            );
            assertEquals(
                [
                    receivedToken,
                    providerSignal?.aborted,
                    providerAborted,
                    providerStreamStopped,
                ],
                [true, true, true, true],
            );

            const meta = parseSseEvents(receivedText).find(
                (e) => e.event === "meta",
            )?.data as { conversationId: string; messageId: string };
            await withDeadline(
                (async () => {
                    const deadline = Date.now() + 3000;
                    while (true) {
                        const conv = await expectOk<{
                            messages: Array<{
                                id: string;
                                status: string;
                                content: string;
                            }>;
                        }>(
                            await app.request(
                                `/api/ai/conversations/${meta.conversationId}`,
                            ),
                        );
                        const msg = conv.messages.find(
                            (m) => m.id === meta.messageId,
                        );
                        if (msg?.status === "interrupted") {
                            assertEquals(msg.content, "first TCP delta");
                            return;
                        }
                        if (Date.now() >= deadline) {
                            throw new Error(
                                "Interrupted content not persisted",
                            );
                        }
                        await new Promise((r) => setTimeout(r, 10));
                    }
                })(),
                "interrupted assistant persistence",
                5_000,
            );
        } finally {
            clientAbort.abort();
            releasePull?.();
            try {
                streamController?.close();
            } catch {
                /* closed */
            }
            if (reader) {
                try {
                    await reader.cancel();
                } catch {
                    /* errored */
                }
            }
            await server.shutdown();
        }
    });
});

test("AI Route: HTTP POST /api/ai/conversations/:id/restore restores deleted conversation", async () => {
    await withRouteApp(
        TEST_USER,
        createOpenAIMockFetch({
            models: ["model-route-restore"],
            chatText: "ok",
        }),
        async ({ app, service }) => {
            const provider = await createTestProvider(service, "user-1");
            const chatRes = await reqJson(app, "POST", "/api/ai/chat/stream", {
                providerId: provider.id,
                modelId: "model-route-restore",
                message: "Hello to restore",
                historyEnabled: true,
            });
            assertEquals(chatRes.status, 200);
            await chatRes.text();

            const list1 = await expectOk<Array<{ id: string }>>(
                await app.request("/api/ai/conversations"),
            );
            assertEquals(list1.length, 1);
            const convId = list1[0].id;

            assertEquals(
                (
                    await reqJson(
                        app,
                        "DELETE",
                        `/api/ai/conversations/${convId}`,
                    )
                ).status,
                200,
            );
            assertEquals(
                (
                    await expectOk<unknown[]>(
                        await app.request("/api/ai/conversations"),
                    )
                ).length,
                0,
            );

            const restored = await expectOk<{ id: string; deletedAt: null }>(
                await reqJson(
                    app,
                    "POST",
                    `/api/ai/conversations/${convId}/restore`,
                ),
            );
            assertEquals([restored.id, restored.deletedAt], [convId, null]);
            assertEquals(
                (
                    await expectOk<Array<{ id: string }>>(
                        await app.request("/api/ai/conversations"),
                    )
                ).map((c) => c.id),
                [convId],
            );
        },
    );
});

test("AI Route: HTTP DELETE /api/ai/conversations/:id/temporary deletes temporary conversation, messages and blobs (private, no-cache + ETag/304)", async () => {
    const mockFetch = createOpenAIMockFetch({
        models: [{ id: "model-vision-temp", supports_vision: true }],
        chatText: "temp",
    });
    await withRouteApp(
        TEST_USER,
        mockFetch,
        async ({ app, service, store }) => {
            const provider = await createTestProvider(service, "user-1");
            const chatRes = await reqJson(app, "POST", "/api/ai/chat/stream", {
                providerId: provider.id,
                modelId: "model-vision-temp",
                message: "Temporary chat with image",
                historyEnabled: false,
                attachments: [
                    {
                        id: "blob-temp-1",
                        name: "pixel.png",
                        type: "image",
                        mimeType: "image/png",
                        data: PNG_1X1_DATA_URL,
                    },
                ],
            });
            assertEquals(chatRes.status, 200);
            const convId = (
                parseSseEvents(await chatRes.text())[0].data as {
                    conversationId: string;
                }
            ).conversationId;

            assertEquals(
                (await app.request(`/api/ai/conversations/${convId}`)).status,
                200,
            );
            const [storedBlob] = await store.run((db) =>
                db
                    .select()
                    .from(aiBlobs)
                    .where(eq(aiBlobs.conversationId, convId))
                    .all(),
            );
            assertEquals(Boolean(storedBlob), true);

            const blobRes = await app.request(`/api/ai/blobs/${storedBlob.id}`);
            const blobEtag = blobRes.headers.get("etag");
            assertEquals(
                [
                    blobRes.status,
                    blobRes.headers.get("content-type"),
                    blobRes.headers.get("cache-control"),
                    Boolean(
                        blobEtag &&
                        blobEtag.startsWith('"') &&
                        blobEtag.endsWith('"'),
                    ),
                ],
                [200, "image/png", "private, no-cache", true],
            );
            await blobRes.arrayBuffer();

            const notModified = await app.request(
                `/api/ai/blobs/${storedBlob.id}`,
                { headers: { "if-none-match": blobEtag! } },
            );
            assertEquals(notModified.status, 304);
            assertEquals(
                notModified.headers.get("cache-control"),
                "private, no-cache",
            );
            assertEquals(notModified.headers.get("etag"), blobEtag);
            assertEquals((await notModified.arrayBuffer()).byteLength, 0);

            for (const headers of [undefined, { "if-none-match": blobEtag! }]) {
                const denied = await buildRouteApp(
                    store,
                    ADMIN_USER,
                    mockFetch,
                ).app.request(`/api/ai/blobs/${storedBlob.id}`, { headers });
                assertEquals(
                    [denied.status, denied.headers.get("etag")],
                    [404, null],
                );
            }
            assertEquals(
                (
                    await buildRouteApp(
                        store,
                        SECOND_USER,
                        mockFetch,
                    ).app.request(`/api/ai/blobs/${storedBlob.id}`, {
                        headers: { "if-none-match": blobEtag! },
                    })
                ).status,
                404,
            );
            assertEquals(
                (
                    await buildRouteApp(
                        store,
                        SECOND_USER,
                        mockFetch,
                    ).app.request(`/api/ai/blobs/${storedBlob.id}`)
                ).status,
                404,
            );
            assertEquals(
                (
                    await buildRouteApp(store, null, mockFetch).app.request(
                        `/api/ai/blobs/${storedBlob.id}`,
                    )
                ).status,
                401,
            );

            assertEquals(
                (
                    await reqJson(
                        app,
                        "DELETE",
                        `/api/ai/conversations/${convId}/temporary`,
                    )
                ).status,
                200,
            );
            assertEquals(
                (await app.request(`/api/ai/conversations/${convId}`)).status,
                404,
            );
            assertEquals(
                (await app.request(`/api/ai/blobs/${storedBlob.id}`)).status,
                404,
            );
            assertEquals(
                (
                    await app.request(`/api/ai/blobs/${storedBlob.id}`, {
                        headers: { "if-none-match": blobEtag! },
                    })
                ).status,
                404,
            );
            assertEquals(
                (
                    await store.run((db) =>
                        db
                            .select()
                            .from(aiBlobs)
                            .where(eq(aiBlobs.id, storedBlob.id))
                            .all(),
                    )
                ).length,
                0,
            );
        },
    );
});

test("AI Route: chat/stream strips persisted image data from parts_json while sending image to LLM and serving blob", async () => {
    const capturedBodies: Array<Record<string, unknown>> = [];
    const mockFetch = createOpenAIMockFetch({
        models: [{ id: "model-vision-strip", supports_vision: true }],
        onChat: ({ body }) => {
            capturedBodies.push(body);
            return new Response(`${sseContent("vision ok")}${SSE_DONE}`, {
                status: 200,
                headers: { "Content-Type": "text/event-stream" },
            });
        },
    });
    await withRouteApp(
        TEST_USER,
        mockFetch,
        async ({ app, service, store }) => {
            const provider = await createTestProvider(service, "user-1");
            const res = await reqJson(app, "POST", "/api/ai/chat/stream", {
                providerId: provider.id,
                modelId: "model-vision-strip",
                message: "Describe image and notes",
                historyEnabled: true,
                attachments: [
                    {
                        id: "img-input-1",
                        name: "pixel.png",
                        type: "image",
                        mimeType: "image/png",
                        data: PNG_1X1_DATA_URL,
                    },
                    {
                        id: "txt-input-1",
                        name: "notes.txt",
                        type: "text",
                        mimeType: "text/plain",
                        data: "hello attachment",
                    },
                ],
            });
            assertEquals(res.status, 200);
            const meta = parseSseEvents(await res.text())[0].data as {
                conversationId: string;
                userMessageId: string;
                assistantMessageId: string;
            };

            const [storedBlob] = await store.run((db) =>
                db
                    .select()
                    .from(aiBlobs)
                    .where(eq(aiBlobs.conversationId, meta.conversationId))
                    .limit(1)
                    .all(),
            );
            assertEquals(Boolean(storedBlob), true);

            const [userMsg] = await store.run((db) =>
                db
                    .select()
                    .from(aiMessages)
                    .where(eq(aiMessages.id, meta.userMessageId))
                    .limit(1)
                    .all(),
            );
            const parts = JSON.parse(userMsg.partsJson!) as Array<
                Record<string, unknown>
            >;
            const imagePart = parts.find(
                (p) =>
                    p.type === "attachment" &&
                    typeof p.mimeType === "string" &&
                    p.mimeType.startsWith("image/"),
            )!;
            const textPart = parts.find(
                (p) => p.type === "attachment" && p.mimeType === "text/plain",
            )!;

            assertEquals("data" in imagePart, false);
            assertEquals(imagePart, {
                type: "attachment",
                id: storedBlob.id,
                name: "pixel.png",
                mimeType: "image/png",
                size: storedBlob.size,
                url: `/api/ai/blobs/${storedBlob.id}`,
            });
            assertEquals(textPart.data, "hello attachment");

            // Immediate LLM request still received the full image data URL.
            assertEquals(capturedBodies.length, 1);
            const firstTurnMessages = capturedBodies[0].messages as Array<{
                role: string;
                content: unknown;
            }>;
            const firstUserContent = firstTurnMessages.find(
                (m) => m.role === "user",
            )?.content as Array<{
                type: string;
                image_url?: { url: string };
            }>;
            assertEquals(
                firstUserContent.some(
                    (b) =>
                        b.type === "image_url" &&
                        b.image_url?.url === PNG_1X1_DATA_URL,
                ),
                true,
            );

            // Blob endpoint serves the persisted image cleanly.
            const blobRes = await app.request(`/api/ai/blobs/${storedBlob.id}`);
            assertEquals(blobRes.status, 200);
            assertEquals(blobRes.headers.get("content-type"), "image/png");
            const bytes = new Uint8Array(await blobRes.arrayBuffer());
            assertEquals(bytes, PNG_1X1_BYTES);

            // Second turn replays historical image payload from ai_blobs.
            const followUp = await reqJson(app, "POST", "/api/ai/chat/stream", {
                conversationId: meta.conversationId,
                expectedRevision: 0,
                expectedBranchRevision: 1,
                expectedActiveLeafMessageId: meta.assistantMessageId,
                providerId: provider.id,
                modelId: "model-vision-strip",
                message: "Follow-up question",
                historyEnabled: true,
            });
            assertEquals(followUp.status, 200);
            await followUp.text();
            assertEquals(capturedBodies.length, 2);
            const secondTurnMessages = capturedBodies[1].messages as Array<{
                role: string;
                content: unknown;
            }>;
            const replayedUserContent = secondTurnMessages.find(
                (m) => m.role === "user",
            )?.content as Array<{
                type: string;
                image_url?: { url: string };
            }>;
            assertEquals(
                replayedUserContent.some(
                    (b) =>
                        b.type === "image_url" &&
                        b.image_url?.url === PNG_1X1_DATA_URL,
                ),
                true,
            );
        },
    );
});

test("AI Route: disk-backed blobs stream with zero atob(), skip disk read on 304, support legacy inline fallback, and clean up disk on temp delete", async () => {
    await withTempDir("ai_blob_route_", async (tempDir) => {
        const blobStore = new AiBlobStore(join(tempDir, "ai-blobs"));
        let streamOpens = 0;
        const origOpenStream = blobStore.openStream.bind(blobStore);
        blobStore.openStream = async (ref: string) => {
            streamOpens++;
            return await origOpenStream(ref);
        };
        const capturedBodies: Array<Record<string, unknown>> = [];
        const mockFetch = createOpenAIMockFetch({
            models: [{ id: "model-vision-disk", supports_vision: true }],
            onChat: ({ body }) => {
                capturedBodies.push(body);
                return new Response(`${sseContent("disk ok")}${SSE_DONE}`, {
                    status: 200,
                    headers: { "Content-Type": "text/event-stream" },
                });
            },
        });

        await withAiTestStore(async (store) => {
            const { app, service } = buildRouteApp(
                store,
                TEST_USER,
                mockFetch,
                undefined,
                blobStore,
            );
            const provider = await createTestProvider(service, "user-1");
            const chatRes = await reqJson(app, "POST", "/api/ai/chat/stream", {
                providerId: provider.id,
                modelId: "model-vision-disk",
                message: "Disk temp image",
                historyEnabled: false,
                attachments: [
                    {
                        id: "disk-img-1",
                        name: "pixel.png",
                        type: "image",
                        mimeType: "image/png",
                        data: PNG_1X1_DATA_URL,
                    },
                ],
            });
            assertEquals(chatRes.status, 200);
            const convId = (
                parseSseEvents(await chatRes.text())[0].data as {
                    conversationId: string;
                }
            ).conversationId;

            const [storedBlob] = await store.read((db) =>
                db
                    .select()
                    .from(aiBlobs)
                    .where(eq(aiBlobs.conversationId, convId))
                    .limit(1)
                    .all(),
            );
            const expectedSha = await computeSha256Hex(PNG_1X1_BYTES);
            assertEquals(storedBlob.data, null);
            assertEquals(storedBlob.storageRef, `fs:${storedBlob.id}.bin`);
            assertEquals(storedBlob.sha256, expectedSha);
            assertEquals(storedBlob.size, PNG_1X1_BYTES.byteLength);
            assertEquals(await blobStore.listFiles(), [`${storedBlob.id}.bin`]);

            // GET /api/ai/blobs/:id streams raw bytes with zero atob() calls.
            const origAtob = globalThis.atob;
            let atobCalls = 0;
            globalThis.atob = (input: string) => {
                atobCalls++;
                return origAtob(input);
            };
            try {
                streamOpens = 0;
                const blob200 = await app.request(
                    `/api/ai/blobs/${storedBlob.id}`,
                );
                assertEquals(blob200.status, 200);
                assertEquals(blob200.headers.get("etag"), `"${expectedSha}"`);
                assertEquals(
                    blob200.headers.get("cache-control"),
                    "private, no-cache",
                );
                assertEquals(
                    new Uint8Array(await blob200.arrayBuffer()),
                    PNG_1X1_BYTES,
                );
                assertEquals(atobCalls, 0);
                assertEquals(streamOpens, 1);

                // 304 skips openStream and does zero atob().
                streamOpens = 0;
                const blob304 = await app.request(
                    `/api/ai/blobs/${storedBlob.id}`,
                    { headers: { "if-none-match": `"${expectedSha}"` } },
                );
                assertEquals(blob304.status, 304);
                assertEquals(blob304.headers.get("etag"), `"${expectedSha}"`);
                assertEquals((await blob304.arrayBuffer()).byteLength, 0);
                assertEquals(atobCalls, 0);
                assertEquals(streamOpens, 0);
            } finally {
                globalThis.atob = origAtob;
            }

            // Deleting temporary conversation removes disk blob file (zero orphans).
            assertEquals(
                (
                    await reqJson(
                        app,
                        "DELETE",
                        `/api/ai/conversations/${convId}/temporary`,
                    )
                ).status,
                200,
            );
            assertEquals(await blobStore.listFiles(), []);

            // Legacy inline fallback (storage_ref = NULL) serves 200, 304, and LLM replay.
            const legacyConvId = "legacy-conv-1";
            const legacyMsgId = "legacy-msg-1";
            const legacyBlobId = "legacy-blob-1";
            await store.run(async (db) => {
                await db
                    .insert(aiConversations)
                    .values({
                        id: legacyConvId,
                        userId: "user-1",
                        title: "Legacy",
                        historyEnabled: true,
                        activeLeafMessageId: legacyMsgId,
                        createdAt: 1,
                        updatedAt: 1,
                    })
                    .run();
                await db
                    .insert(aiBlobs)
                    .values({
                        id: legacyBlobId,
                        userId: "user-1",
                        conversationId: legacyConvId,
                        mimeType: "image/png",
                        storageRef: null,
                        sha256: null,
                        data: PNG_1X1_DATA_URL,
                        size: PNG_1X1_BYTES.byteLength,
                        createdAt: 1,
                    })
                    .run();
                await db
                    .insert(aiMessages)
                    .values({
                        id: legacyMsgId,
                        conversationId: legacyConvId,
                        parentMessageId: null,
                        role: "user",
                        content: "old image",
                        partsJson: JSON.stringify([
                            {
                                type: "attachment",
                                id: legacyBlobId,
                                name: "old.png",
                                mimeType: "image/png",
                                size: PNG_1X1_BYTES.byteLength,
                                url: `/api/ai/blobs/${legacyBlobId}`,
                            },
                        ]),
                        status: "complete",
                        createdAt: 1,
                    })
                    .run();
            });
            const legacy200 = await app.request(
                `/api/ai/blobs/${legacyBlobId}`,
            );
            assertEquals(legacy200.status, 200);
            assertEquals(legacy200.headers.get("etag"), `"${legacyBlobId}"`);
            assertEquals(
                new Uint8Array(await legacy200.arrayBuffer()),
                PNG_1X1_BYTES,
            );
            const legacy304 = await app.request(
                `/api/ai/blobs/${legacyBlobId}`,
                { headers: { "if-none-match": `"${legacyBlobId}"` } },
            );
            assertEquals(legacy304.status, 304);
            assertEquals((await legacy304.arrayBuffer()).byteLength, 0);

            const replayRes = await reqJson(
                app,
                "POST",
                "/api/ai/chat/stream",
                {
                    conversationId: legacyConvId,
                    expectedRevision: 0,
                    expectedBranchRevision: 0,
                    expectedActiveLeafMessageId: legacyMsgId,
                    providerId: provider.id,
                    modelId: "model-vision-disk",
                    message: "Replay legacy",
                    historyEnabled: true,
                },
            );
            assertEquals(replayRes.status, 200);
            await replayRes.text();
            const replayMsgs = capturedBodies[1].messages as Array<{
                role: string;
                content: unknown;
            }>;
            const replayBlocks = replayMsgs.find((m) => m.role === "user")
                ?.content as Array<{
                type: string;
                image_url?: { url: string };
            }>;
            assertEquals(
                replayBlocks.some(
                    (b) =>
                        b.type === "image_url" &&
                        b.image_url?.url === PNG_1X1_DATA_URL,
                ),
                true,
            );
        });
    });
});

test("AI Logo candidates route validates model, styles, metadata lengths, auth, ownership, and image format", async () => {
    let providerCalls = 0;
    let returnCorruptImage = false;
    const mockFetch = createOpenAIMockFetch({
        models: [{ id: "image-model", supports_text: false, supports_image_generation: true }],
        onRequest: (url) => {
            if (!url.endsWith("/images/generations")) return null;
            providerCalls++;
            return openaiImageResponse(
                3,
                returnCorruptImage
                    ? btoa("definitely-not-a-valid-image-format-bytes")
                    : PNG_1X1_BASE64,
            );
        },
    });

    await withRouteApp(
        TEST_USER,
        mockFetch,
        async ({ app, service, store }) => {
            const provider = await createTestProvider(service, TEST_USER.id, {
                name: "Images",
                baseUrl: "https://images.example/v1",
            });
            const base = {
                providerId: provider.id,
                modelId: "image-model",
                siteName: "Search",
            };

            const okData = await expectOk<{
                images: Array<{ dataUrl: string; style: string }>;
            }>(await postLogo(app, { ...base, style: "crisp_flat" }));
            assertEquals(okData.images.length, 1);
            assertEquals(
                okData.images[0].dataUrl.startsWith("data:image/webp;base64,"),
                true,
            );
            assertEquals(okData.images[0].style, "crisp_flat");

            assertEquals(
                (
                    await postLogo(app, {
                        ...base,
                        modelId: "not-discovered",
                        style: "brand_soft3d",
                    })
                ).status,
                404,
            );

            providerCalls = 0;
            for (const style of [
                "cyberpunk",
                "vintage",
                "minimalist",
                "3d",
                "",
                12345,
            ]) {
                const res = await postLogo(app, { ...base, style });
                assertEquals(res.status, 400);
                assertEquals((await res.json()).status, false);
                assertEquals(providerCalls, 0);
            }

            for (const extra of [
                { style: "minimal", siteDomain: "a".repeat(254) },
                { style: "minimal", description: "d".repeat(301) },
            ]) {
                assertEquals(
                    (
                        await postLogo(app, {
                            ...base,
                            siteName: "Searcher",
                            ...extra,
                        })
                    ).status,
                    400,
                );
                assertEquals(providerCalls, 0);
            }
            assertEquals(
                (
                    await postLogo(app, {
                        ...base,
                        siteName: "Searcher",
                        style: "brand_soft3d",
                        siteDomain: "d".repeat(253),
                        description: "c".repeat(300),
                    })
                ).status,
                200,
            );

            providerCalls = 0;
            const minimal = { ...base, style: "minimal" };
            assertEquals(
                (
                    await postLogo(
                        buildRouteApp(store, null, mockFetch).app,
                        minimal,
                    )
                ).status,
                401,
            );
            assertEquals(
                (
                    await postLogo(
                        buildRouteApp(store, SECOND_USER, mockFetch).app,
                        minimal,
                    )
                ).status,
                404,
            );
            await service.updateProvider(TEST_USER.id, provider.id, {
                enabled: false,
            });
            assertEquals((await postLogo(app, minimal)).status, 404);
            assertEquals(providerCalls, 0);

            await service.updateProvider(TEST_USER.id, provider.id, {
                enabled: true,
            });
            returnCorruptImage = true;
            assertEquals((await postLogo(app, minimal)).status, 400);
        },
    );
});

test("AI Logo errors never disclose system credentials to ordinary users", async () => {
    const secret = 'sk-review-secret-with-"quote';
    let mode: "json" | "text" | "transport" = "json";
    const mockFetch = createOpenAIMockFetch({
        models: [{ id: "image-model", supports_image_generation: true }],
        onRequest: (url) => {
            if (url.endsWith("/models")) return null;
            const msg =
                "Invalid credential: Bearer " +
                secret +
                "; check provider authentication";
            if (mode === "transport") return Promise.reject(new Error(msg));
            return mode === "json"
                ? Response.json({ error: { message: msg } }, { status: 401 })
                : new Response(msg, { status: 401 });
        },
    });

    await withRouteApp(TEST_USER, mockFetch, async ({ app, service }) => {
        const provider = await createTestProvider(service, "admin-1", {
            name: "System images",
            baseUrl: "https://images.example/v1",
            apiKey: secret,
            scope: "system",
        });

        for (const failure of ["json", "text", "transport"] as const) {
            mode = failure;
            const res = await postLogo(app, {
                providerId: provider.id,
                modelId: "image-model",
                siteName: "Searcher",
                style: "minimal",
            });
            assertEquals(res.status, 400);
            const result = await res.json();
            assertEquals(result.message.includes(secret), false);
            assertEquals(
                JSON.stringify(result).includes(
                    JSON.stringify(secret).slice(1, -1),
                ),
                false,
            );
            assertEquals(
                result.message.includes("check provider authentication"),
                false,
            );
        }
    });
});

test("AI image protocol selection preserves model aliases and text chat", async () => {
    const baseUrl = "https://provider.example/tenant/v1beta/openai";
    const mockFetch: typeof fetch = (input, init) => {
        const path = new URL(String(input)).pathname;
        const body =
            typeof init?.body === "string"
                ? (JSON.parse(init.body) as Record<string, unknown>)
                : null;
        if (path === "/tenant/v1beta/openai/models") {
            return Promise.resolve(
                Response.json({
                    data: [
                        { id: "text-model" },
                        { id: "google/gemini-3.1-flash-image", supports_image_generation: true },
                        { id: "models/gemini-3.1-flash-image", supports_image_generation: true },
                    ],
                }),
            );
        }
        if (path === "/tenant/v1beta/openai/chat/completions") {
            if (body?.model !== "text-model") {
                return Promise.resolve(new Response(null, { status: 400 }));
            }
            return Promise.resolve(
                new Response(sseContent("text unaffected") + SSE_DONE, {
                    headers: { "Content-Type": "text/event-stream" },
                }),
            );
        }
        if (path === "/tenant/v1beta/openai/images/generations") {
            if (body?.model !== "google/gemini-3.1-flash-image") {
                return Promise.resolve(new Response(null, { status: 400 }));
            }
            return Promise.resolve(openaiImageResponse(1));
        }
        if (
            path ===
            "/tenant/v1beta/models/gemini-3.1-flash-image:generateContent"
        ) {
            return Promise.resolve(geminiImageResponse());
        }
        return Promise.resolve(new Response(null, { status: 404 }));
    };

    await withRouteApp(TEST_USER, mockFetch, async ({ app, service }) => {
        const provider = await createTestProvider(service, TEST_USER.id, {
            name: "Mixed",
            baseUrl,
        });
        const undeclared = await postLogo(app, {
            providerId: provider.id,
            modelId: "text-model",
            siteName: "Searcher",
        });
        assertEquals(undeclared.status, 400);
        assertEquals((await undeclared.json()).message.includes("不支持"), true);
        for (const [imageProtocol, modelId] of [
            ["openai", "google/gemini-3.1-flash-image"],
            ["gemini", "models/gemini-3.1-flash-image"],
        ] as const) {
            const { images } = await expectOk<{
                images: Array<{ dataUrl: string }>;
            }>(
                await postLogo(app, {
                    providerId: provider.id,
                    modelId,
                    imageProtocol,
                    siteName: "Searcher",
                    style: "brand_soft3d",
                }),
            );
            assertEquals(images.length, 1);
            assertEquals(
                images[0].dataUrl.startsWith("data:image/webp;base64,"),
                true,
            );

            const chat = await reqJson(app, "POST", "/api/ai/chat/stream", {
                message: "Hello",
            });
            assertEquals(chat.status, 200);
            const events = parseSseEvents(await chat.text());
            assertEquals(
                events.filter((e) => e.event === "token").map((e) => e.data),
                ["text unaffected"],
            );
            assertEquals(
                events.some((e) => e.event === "done"),
                true,
            );
            assertEquals(
                events.some((e) => e.event === "error"),
                false,
            );
        }
    });
});

test("temporary lease routes enforce ownership and protect another holder from legacy DELETE", async () => {
    await withRouteApp(TEST_USER, undefined, async ({ app, store }) => {
        await store.run((db) =>
            db
                .insert(aiConversations)
                .values({
                    id: "route-temp",
                    userId: TEST_USER.id,
                    title: "temporary",
                    historyEnabled: false,
                    createdAt: 1,
                    updatedAt: 1,
                })
                .run(),
        );
        const path = "/api/ai/conversations/route-temp/temporary";
        const lease = await expectOk<{ id: string; expiresAt: number }>(
            await reqJson(app, "POST", `${path}/leases`),
        );
        assertEquals(typeof lease.expiresAt, "number");

        const otherApp = buildRouteApp(store, SECOND_USER).app;
        assertEquals(
            (await reqJson(otherApp, "PUT", `${path}/leases/${lease.id}`))
                .status,
            404,
        );
        assertEquals(
            (await reqJson(app, "PUT", `${path}/leases/${lease.id}`)).status,
            200,
        );
        assertEquals((await reqJson(app, "DELETE", path)).status, 200);
        assertEquals(
            (await app.request("/api/ai/conversations/route-temp")).status,
            200,
        );
        assertEquals(
            (
                await reqJson(app, "DELETE", path, undefined, {
                    "X-Searcher-Temporary-Lease": lease.id,
                })
            ).status,
            200,
        );
        assertEquals(
            (await app.request("/api/ai/conversations/route-temp")).status,
            404,
        );
    });
});

test("AI Route: PUT /api/ai/providers/:id toggles enabled and PATCH /api/ai/models/:id enforces default & personal visibility", async () => {
    await withRouteApp(
        TEST_USER,
        createOpenAIMockFetch({ models: ["u-model-1", "u-model-2"] }),
        async ({ app }) => {
            const { id: providerId } = await expectOk<{ id: string }>(
                await reqJson(app, "POST", "/api/ai/providers", {
                    name: "User Provider",
                    baseUrl: "https://user.example.com/v1",
                    apiKey: "sk-user-route-key",
                    scope: "user",
                }),
            );

            assertEquals(
                (
                    await expectOk<{ enabled: boolean }>(
                        await reqJson(
                            app,
                            "PUT",
                            `/api/ai/providers/${providerId}`,
                            {
                                enabled: false,
                            },
                        ),
                    )
                ).enabled,
                false,
            );
            const disabledModels = await expectOk<
                Array<{ id: string; providerEnabled?: boolean }>
            >(await app.request("/api/ai/models"));
            assertEquals(disabledModels.length, 2);
            assertEquals(disabledModels[0].providerEnabled, false);

            assertEquals(
                (
                    await expectOk<{ enabled: boolean }>(
                        await reqJson(
                            app,
                            "PUT",
                            `/api/ai/providers/${providerId}`,
                            {
                                enabled: true,
                            },
                        ),
                    )
                ).enabled,
                true,
            );

            const firstModelId = disabledModels[0].id;
            const disabledModel = await expectOk<{
                enabled: boolean;
                visibleToUsers: boolean;
                isDefault: boolean;
            }>(
                await reqJson(app, "PATCH", `/api/ai/models/${firstModelId}`, {
                    enabled: false,
                }),
            );
            assertEquals(
                [
                    disabledModel.enabled,
                    disabledModel.visibleToUsers,
                    disabledModel.isDefault,
                ],
                [false, false, false],
            );
            assertEquals(
                (await expectOk<unknown[]>(await app.request("/api/ai/models")))
                    .length,
                2,
            );
            assertEquals(
                (
                    await reqJson(
                        app,
                        "PATCH",
                        `/api/ai/models/${firstModelId}`,
                        {
                            isDefault: true,
                        },
                    )
                ).status,
                400,
            );
        },
    );
});

test("AI Logo candidates route supports referenceIconAssetId, customPrompt, custom styles, count, and ownership isolation", async () => {
    await withTempDir("ai_logo_ref_test_", async (iconDir) => {
        const icons = new WebAppIconService(iconDir);
        const user1Asset = await icons.saveIcon(TEST_USER.id, PNG_1X1_BYTES);

        const capturedUrls: string[] = [];
        const capturedPrompts: string[] = [];
        const mockFetch = createOpenAIMockFetch({
            models: [
                { id: "gpt-image-1", supports_text: false, supports_image_editing: true },
                { id: "gemini-3.1-flash-image", supports_text: false, supports_image_editing: true },
            ],
            onRequest: (url, init) => {
                if (url.endsWith("/images/edits")) {
                    capturedUrls.push(url);
                    capturedPrompts.push(
                        String(
                            (init?.body as FormData | undefined)?.get("prompt"),
                        ),
                    );
                    return openaiImageResponse(1);
                }
                if (url.includes(":generateContent")) {
                    capturedUrls.push(url);
                    capturedPrompts.push(
                        String(
                            JSON.parse(String(init?.body)).contents[0].parts[1]
                                .text,
                        ),
                    );
                    return geminiImageResponse();
                }
                if (url.endsWith("/images/generations")) {
                    capturedUrls.push(url);
                    capturedPrompts.push(
                        String(JSON.parse(String(init?.body)).prompt),
                    );
                    return openaiImageResponse(1);
                }
                return null;
            },
        });

        await withRouteApp(
            TEST_USER,
            mockFetch,
            async ({ app, service, store }) => {
                const provider = await createTestProvider(
                    service,
                    TEST_USER.id,
                    { name: "Images", baseUrl: "https://images.example/v1" },
                );
                await store.run((db) =>
                    db
                        .insert(preferences)
                        .values({
                            userId: TEST_USER.id,
                            aiGenerationDefaults: JSON.stringify({
                                models: {},
                                iconGeneration: {
                                    customStyles: [
                                        {
                                            id: "my-custom",
                                            name: "我的玻璃风",
                                            prompt: "Frosted glass custom icon style",
                                        },
                                    ],
                                },
                            }),
                        })
                        .run(),
                );

                const geminiData = await expectOk<{
                    usedReference: boolean;
                    images: unknown[];
                    promptUsed: string;
                }>(
                    await postLogo(app, {
                        providerId: provider.id,
                        modelId: "gemini-3.1-flash-image",
                        imageProtocol: "gemini",
                        siteName: "Notion",
                        style: "my-custom",
                        referenceIconAssetId: user1Asset.id,
                    }),
                );
                assertEquals(
                    [geminiData.usedReference, geminiData.images.length],
                    [true, 1],
                );
                assertEquals(
                    geminiData.promptUsed.includes(
                        "Frosted glass custom icon style",
                    ),
                    true,
                );

                const openaiData = await expectOk<{
                    usedReference: boolean;
                    images: unknown[];
                    promptUsed: string;
                }>(
                    await postLogo(app, {
                        providerId: provider.id,
                        modelId: "gpt-image-1",
                        imageProtocol: "openai",
                        siteName: "Notion",
                        style: "brand_soft3d",
                        count: 2,
                        referenceIconAssetId: user1Asset.id,
                        customPrompt: "Verbatim custom prompt",
                    }),
                );
                assertEquals(
                    [
                        openaiData.usedReference,
                        openaiData.images.length,
                        openaiData.promptUsed,
                    ],
                    [true, 2, "Verbatim custom prompt"],
                );
                assertEquals(
                    capturedUrls.some((u) => u.endsWith("/images/edits")),
                    true,
                );
                assertEquals(
                    capturedPrompts.includes("Verbatim custom prompt"),
                    true,
                );

                const app2 = buildRouteApp(
                    store,
                    SECOND_USER,
                    mockFetch,
                    icons,
                ).app;
                const provider2 = await createTestProvider(
                    service,
                    SECOND_USER.id,
                    {
                        name: "User2 Images",
                        baseUrl: "https://images.example/v1",
                    },
                );
                assertEquals(
                    (
                        await postLogo(app2, {
                            providerId: provider2.id,
                            modelId: "gpt-image-1",
                            siteName: "Notion",
                            style: "brand_soft3d",
                            referenceIconAssetId: user1Asset.id,
                        })
                    ).status,
                    404,
                );

                assertEquals(
                    (
                        await postLogo(app, {
                            providerId: provider.id,
                            modelId: "gpt-image-1",
                            siteName: "Notion",
                            count: 4,
                        })
                    ).status,
                    400,
                );
            },
            icons,
        );
    });
});

test("createApp wires shared icons into pre-created AiService when icons was omitted", async () => {
    await withTempDir("ai_wire_icons_", async (iconDir) => {
        const icons = new WebAppIconService(iconDir);
        const mockFetch = createOpenAIMockFetch({
            models: [{ id: "gpt-image-1", supports_text: false, supports_image_editing: true }],
            onRequest: (url) =>
                url.endsWith("/images/edits") ? openaiImageResponse(1) : null,
        });

        const store = await createTestStore();
        const ai = new AiService({
            store,
            encryptionKey: TEST_KEY,
            fetchFn: mockFetch,
        });
        await withTestApp(
            async (ctx) => {
                const session = await ctx.seedUser("wire_test_user");
                const provider = await createTestProvider(ai, session.user.id, {
                    name: "Images",
                    baseUrl: "https://images.example/v1",
                });
                const asset = await icons.saveIcon(
                    session.user.id,
                    PNG_1X1_BYTES,
                );

                const payload = await ctx.ok<{
                    usedReference: boolean;
                    images: unknown[];
                }>("/api/ai/logo-candidates", {
                    method: "POST",
                    cookie: session.cookie,
                    body: {
                        providerId: provider.id,
                        modelId: "gpt-image-1",
                        siteName: "Example",
                        style: "brand_soft3d",
                        referenceIconAssetId: asset.id,
                    },
                });
                assertEquals(
                    [payload.usedReference, payload.images.length],
                    [true, 1],
                );
            },
            { store, ai, icons },
        );
    });
});

test("AI Route: web search config admin-only routes, capabilities sync, and model native web search test", async () => {
    const prevSearxng = process.env["SEARXNG_URL"];
    delete process.env["SEARXNG_URL"];
    try {
        const mockFetch: typeof fetch = (input) => {
            const url = String(input);
            if (url.endsWith("/models")) {
                return Promise.resolve(
                    new Response(JSON.stringify({ data: [{ id: "gpt-5" }] }), {
                        status: 200,
                    }),
                );
            }
            if (url.includes("google.serper.dev")) {
                return Promise.resolve(
                    new Response(
                        JSON.stringify({
                            organic: [
                                {
                                    title: "Example",
                                    link: "https://example.com",
                                    snippet: "Test",
                                },
                            ],
                        }),
                        { status: 200 },
                    ),
                );
            }
            if (url.includes("/v1/responses")) {
                const body =
                    [
                        `event: response.output_text.delta\ndata: ${JSON.stringify(
                            {
                                type: "response.output_text.delta",
                                delta: "Example.com is a reserved domain.",
                            },
                        )}`,
                        `event: response.output_text.annotation.added\ndata: ${JSON.stringify(
                            {
                                type: "response.output_text.annotation.added",
                                annotation: {
                                    type: "url_citation",
                                    title: "Example Domain",
                                    url: "https://example.com",
                                },
                            },
                        )}`,
                        `event: response.completed\ndata: ${JSON.stringify({
                            type: "response.completed",
                            response: {
                                usage: { input_tokens: 8, output_tokens: 6 },
                            },
                        })}`,
                    ].join("\n\n") + "\n\n";
                return Promise.resolve(
                    new Response(body, {
                        status: 200,
                        headers: { "Content-Type": "text/event-stream" },
                    }),
                );
            }
            return Promise.resolve(new Response("{}", { status: 404 }));
        };

        await withAiTestStore(async (store) => {
            const { app: adminApp } = buildRouteApp(
                store,
                ADMIN_USER,
                mockFetch,
            );
            const { app: userApp } = buildRouteApp(store, TEST_USER, mockFetch);

            // Non-admin blocked on /api/ai/web-search
            const forbidden = await reqJson(
                userApp,
                "GET",
                "/api/ai/web-search",
            );
            assertEquals(forbidden.status, 403);

            // Capabilities starts unconfigured
            const cap0 = await (
                await reqJson(userApp, "GET", "/api/ai/capabilities")
            ).json();
            assertEquals(cap0.data.tools.webSearch, false);

            // Admin saves Serper config
            const putRes = await reqJson(
                adminApp,
                "PUT",
                "/api/ai/web-search",
                {
                    providerType: "serper",
                    enabled: true,
                    apiKey: "serper-key-9999",
                    preferNative: true,
                },
            );
            assertEquals(putRes.status, 200);
            const putJson = await putRes.json();
            assertEquals(putJson.data.providerType, "serper");
            assertEquals(putJson.data.hasApiKey, true);

            // Capabilities reflects DB config
            const cap1 = await (
                await reqJson(userApp, "GET", "/api/ai/capabilities")
            ).json();
            assertEquals(cap1.data.tools.webSearch, true);
            assertEquals(cap1.data.webSearch.externalProvider, "serper");

            // Admin tests external search
            const testExt = await (
                await reqJson(adminApp, "POST", "/api/ai/web-search/test", {})
            ).json();
            assertEquals(testExt.data.ok, true);
            assertEquals(testExt.data.resultCount, 1);

            // Create provider & model, update reasoning + nativeWebSearchMode without clobbering
            const provRes = await (
                await reqJson(adminApp, "POST", "/api/ai/providers", {
                    name: "CLIProxy",
                    baseUrl: "https://proxy.example.com/v1",
                    apiKey: "proxy-key",
                    scope: "system",
                })
            ).json();
            const modelsRes = await (
                await reqJson(
                    adminApp,
                    "GET",
                    `/api/ai/models?providerId=${provRes.data.id}`,
                )
            ).json();
            const modelId = modelsRes.data[0].id;

            const patch1 = await (
                await reqJson(adminApp, "PATCH", `/api/ai/models/${modelId}`, {
                    reasoningOverride: {
                        enabled: true,
                        levels: ["low", "high"],
                        defaultLevel: "high",
                    },
                    nativeWebSearchMode: "openai_responses",
                })
            ).json();
            assertEquals(patch1.data.nativeWebSearchMode, "openai_responses");
            assertEquals(patch1.data.supportsReasoning, true);

            // Non-admin cannot test system model native web search
            const userTestDenied = await reqJson(
                userApp,
                "POST",
                "/api/ai/capability-checks",
                {
                    modelPk: modelId,
                    purpose: "nativeWebSearch",
                    configurationId: patch1.data.configurationId,
                    confirmCall: true,
                    requestKey: crypto.randomUUID(),
                },
            );
            assertEquals(userTestDenied.status, 403);

            // Admin tests native web search on model
            const nativeTest = await (
                await reqJson(adminApp, "POST", "/api/ai/capability-checks", {
                    modelPk: modelId,
                    purpose: "nativeWebSearch",
                    configurationId: patch1.data.configurationId,
                    confirmCall: true,
                    requestKey: crypto.randomUUID(),
                })
            ).json();
            assertEquals(nativeTest.data.status, "succeeded");
        });
    } finally {
        if (prevSearxng === undefined) delete process.env["SEARXNG_URL"];
        else process.env["SEARXNG_URL"] = prevSearxng;
    }
});

test("AI Route: PATCH /api/ai/models/:id persists manual supportsVision override across provider refresh", async () => {
    await withRouteApp(
        TEST_USER,
        createOpenAIMockFetch({ models: ["deepseek-chat"] }),
        async ({ app }) => {
            const { id: providerId } = await expectOk<{ id: string }>(
                await reqJson(app, "POST", "/api/ai/providers", {
                    name: "Vision Override Provider",
                    baseUrl: "https://vision-override.example.com/v1",
                    apiKey: "sk-vision-test-key",
                    scope: "user",
                }),
            );

            const initialModels = await expectOk<
                Array<{ id: string; modelId: string; supportsVision: boolean }>
            >(await app.request("/api/ai/models"));
            assertEquals(initialModels.length, 1);
            assertEquals(initialModels[0].supportsVision, false);

            const modelId = initialModels[0].id;
            const enabled = await expectOk<{
                supportsVision: boolean;
                metadataJson: string | null;
            }>(
                await reqJson(app, "PATCH", `/api/ai/models/${modelId}`, {
                    supportsVision: true,
                }),
            );
            assertEquals(enabled.supportsVision, true);
            assertEquals(
                JSON.parse(enabled.metadataJson ?? "{}")?.capabilities
                    ?.overrides?.vision,
                true,
            );

            // Refresh models from provider (still reports deepseek-chat without vision)
            const refreshRes = await reqJson(
                app,
                "POST",
                `/api/ai/providers/${providerId}/refresh`,
            );
            assertEquals(refreshRes.status, 200);

            const afterRefresh = await expectOk<
                Array<{ id: string; supportsVision: boolean }>
            >(await app.request("/api/ai/models"));
            assertEquals(afterRefresh[0].supportsVision, true);

            // Toggle off again
            const disabled = await expectOk<{ supportsVision: boolean }>(
                await reqJson(app, "PATCH", `/api/ai/models/${modelId}`, {
                    supportsVision: false,
                }),
            );
            assertEquals(disabled.supportsVision, false);
        },
    );
});

test("AI Route: PUT /api/ai/providers/:id allows admin scope switching and rejects non-admin escalation", async () => {
    await withRouteApp(
        ADMIN_USER,
        createOpenAIMockFetch({ models: ["scope-m1"] }),
        async ({ app }) => {
            const created = await expectOk<{
                id: string;
                scope: string;
                ownerUserId: string | null;
            }>(
                await reqJson(app, "POST", "/api/ai/providers", {
                    name: "Switchable Provider",
                    baseUrl: "https://switchable.example.com/v1",
                    apiKey: "sk-switch-route",
                    scope: "user",
                }),
            );
            assertEquals(created.scope, "user");
            assertEquals(created.ownerUserId, ADMIN_USER.id);

            const toSystem = await expectOk<{
                scope: string;
                ownerUserId: string | null;
            }>(
                await reqJson(app, "PUT", `/api/ai/providers/${created.id}`, {
                    scope: "system",
                }),
            );
            assertEquals(toSystem.scope, "system");
            assertEquals(toSystem.ownerUserId, null);

            const toUser = await expectOk<{
                scope: string;
                ownerUserId: string | null;
            }>(
                await reqJson(app, "PUT", `/api/ai/providers/${created.id}`, {
                    scope: "user",
                }),
            );
            assertEquals(toUser.scope, "user");
            assertEquals(toUser.ownerUserId, ADMIN_USER.id);
        },
    );

    await withRouteApp(
        TEST_USER,
        createOpenAIMockFetch({ models: ["user-m1"] }),
        async ({ app }) => {
            const created = await expectOk<{ id: string }>(
                await reqJson(app, "POST", "/api/ai/providers", {
                    name: "Normal User Provider",
                    baseUrl: "https://normal.example.com/v1",
                    apiKey: "sk-normal-route",
                    scope: "user",
                }),
            );

            const res = await reqJson(
                app,
                "PUT",
                `/api/ai/providers/${created.id}`,
                { scope: "system" },
            );
            assertEquals(res.status, 403);
        },
    );
});

test("按账户分阶段启用：只读可回看和原路对话，可逆写入不能外发，回退不重放", async () => {
    const owner = TEST_USER.id;
    let calls = 0;
    const mock = createOpenAIMockFetch({
        models: ["gpt-4o"],
        onChat: () => {
            calls++;
            return new Response(sseContent("明确回答") + SSE_DONE, {
                headers: { "content-type": "text/event-stream" },
            });
        },
    });
    try {
        vi.stubEnv("AI_ROLLOUT_USERS", owner);
        vi.stubEnv("AI_ROLLOUT", "*=read,spaces=write,knowledge=read");
        await withRouteApp(TEST_USER, mock, async ({ service, app, store }) => {
            await createTestProvider(service, owner);
            const api = (method: string, path: string, body?: unknown) =>
                reqJson(app, method, "/api/ai/" + path, body);
            const other = buildRouteApp(store, SECOND_USER, mock).app;
            const policy = await (await api("GET", "rollout")).json();
            expect(policy.data).toMatchObject({
                spaces: "write",
                images: "read",
                knowledge: "read",
            });
            expect(
                (
                    await reqJson(other, "POST", "/api/ai/spaces", {
                        name: "未授权",
                    })
                ).status,
            ).toBe(403);
            const space = await (
                await api("POST", "spaces", { name: "内部验证" })
            ).json();
            expect(space.data.name).toBe("内部验证");
            const id = space.data.id;
            expect(
                (
                    await api("POST", "spaces/" + id + "/sources", {
                        kind: "text",
                        text: "资料",
                        title: "报价",
                    })
                ).status,
            ).toBe(403);
            expect((await api("POST", "images/one/source", {})).status).toBe(
                403,
            );
            expect((await api("POST", "images/references", {})).status).toBe(
                403,
            );
            const plain = await api("POST", "chat/stream", {
                message: "普通问题",
            });
            expect(plain.status).toBe(200);
            expect(await plain.text()).toContain("明确回答");
            const [conversation] = await service.listConversations(owner);
            const path = "conversations/" + conversation.id;
            expect((await api("PATCH", path, { pinned: true })).status).toBe(
                403,
            );
            expect(
                (await api("PATCH", path, { title: "仍可重命名" })).status,
            ).toBe(200);
            const task = {
                kind: "chat",
                requestKey: "queued",
                payload: {
                    message: "后台生成",
                    spaceId: id,
                    interactiveChat: true,
                },
                confirmUnknownCost: true,
            };
            expect((await api("POST", "tasks", task)).status).toBe(403);
            expect(
                (
                    await api("POST", "chat/stream", {
                        spaceId: id,
                        message: "空间提问",
                        confirmUnknownCost: true,
                    })
                ).status,
            ).toBe(403);
            expect(calls).toBe(1);
            vi.stubEnv("AI_ROLLOUT", "chat=send,spaces=send");
            const submit = await (await api("POST", "tasks", task)).json();
            const done = await service.tasks.wait(owner, submit.data.taskId);
            expect(done.status).toBe("succeeded");
            expect(calls).toBe(2);
            vi.stubEnv("AI_ROLLOUT", "*=read");
            expect((await api("GET", path)).status).toBe(200);
            expect((await api("GET", "spaces")).status).toBe(200);
            expect((await api("GET", "images")).status).toBe(200);
            expect((await api("GET", "tasks/" + done.taskId)).status).toBe(200);
            expect(
                (await (await api("POST", "tasks", task)).json()).data.taskId,
            ).toBe(done.taskId);
            expect(
                (await api("POST", "tasks", { ...task, requestKey: "again" }))
                    .status,
            ).toBe(403);
            expect(calls).toBe(2);
        });
    } finally {
        vi.unstubAllEnvs();
    }
});
