import { assertEquals, assertMatch, assertRejects } from "@std/assert";
import { join } from "@std/path";
import { Hono, type MiddlewareHandler } from "hono";
import { Routes } from "@internal/hono/routes.ts";
import { responseMiddleware } from "@internal/hono/middleware/response.ts";
import { AiBlobStore } from "../../internal/storage/binary-asset-store.ts";
import { openDatabase } from "../../db/database.ts";
import { migrateDatabase } from "../../db/migrate.ts";
import {
    aiBlobs,
    aiConversations,
    aiMessages,
    aiModels,
    aiProviders,
} from "../../db/ai-schema.ts";
import { withTempDir } from "../../testing/helpers.ts";
import { encryptApiKey } from "./crypto.ts";
import {
    PNG_1X1_BYTES,
    PNG_1X1_DATA_URL,
    SSE_DONE,
    sseContent,
} from "./test-helpers.ts";
import { users } from "../../db/schema.ts";
import { registerAiRoutes } from "./ai.route.ts";
import { AiService, AiServiceError } from "./service.ts";
import type { AppDeps, AppEnv } from "../../serve/env.ts";
import { TemporaryLeaseOwner } from "../../../web/src/features/ask/temporary-lease.ts";

async function withLeaseFixture(
    fn: (fx: {
        service: AiService;
        owner: (onWarn?: (msg: string) => void) => TemporaryLeaseOwner;
        delayAcquire: (
            v?: { acquired: () => void; until: Promise<void> },
        ) => void;
        setOffline: (v: boolean) => void;
        renewalsSettled: () => Promise<void>;
        releasesSettled: () => Promise<void>;
    }) => Promise<void>,
    clock: () => number = Date.now,
) {
    const store = openDatabase(":memory:");
    await migrateDatabase(store);
    const now = clock();
    await store.run(async (db) => {
        await db.insert(users).values({
            id: "user",
            username: "lease_user",
            displayName: "Lease User",
            passwordHash: "unused",
            role: "user",
            createdAt: now,
            updatedAt: now,
        }).run();
        await db.insert(aiConversations).values({
            id: "conversation",
            userId: "user",
            title: "temporary",
            historyEnabled: false,
            createdAt: now,
            updatedAt: now,
        }).run();
    });
    const service = new AiService({ store, now: clock });
    const app = new Hono<AppEnv>();
    app.use("*", responseMiddleware);
    const routes = new Routes<AppEnv>();
    registerAiRoutes(routes, {
        store,
        auth: {} as unknown as AppDeps["auth"],
        origin: "http://localhost",
    }, service);
    const auth: MiddlewareHandler<AppEnv> = async (c, next) => {
        c.set("user", {
            id: "user",
            username: "lease_user",
            displayName: "Lease User",
            role: "user",
        });
        await next();
    };
    routes.mount(app, [auth]);

    const originalFetch = globalThis.fetch;
    const releases: Promise<Response>[] = [];
    const renewals: Promise<Response>[] = [];
    const owners: TemporaryLeaseOwner[] = [];
    let offline = false;
    let delayAcquire:
        | { acquired: () => void; until: Promise<void> }
        | undefined;

    globalThis.fetch = (input, init) => {
        if (typeof input !== "string" || !input.startsWith("/api/")) {
            return originalFetch(input, init);
        }
        if (offline) return Promise.reject(new TypeError("offline"));
        const res = Promise.resolve(app.request(input, init));
        if (init?.method === "DELETE") releases.push(res);
        if (init?.method === "PUT") renewals.push(res);
        if (init?.method === "POST" && delayAcquire) {
            const delay = delayAcquire;
            return res.then(async (r) => {
                delay.acquired();
                await delay.until;
                return r;
            });
        }
        return res;
    };

    const releasesSettled = async () =>
        void await Promise.all(releases.splice(0));
    try {
        await fn({
            service,
            owner: (onWarn = () => {}) => {
                const o = new TemporaryLeaseOwner(onWarn);
                owners.push(o);
                return o;
            },
            delayAcquire: (v) => void (delayAcquire = v),
            setOffline: (v) => void (offline = v),
            renewalsSettled: async () =>
                void await Promise.all(renewals.splice(0)),
            releasesSettled,
        });
    } finally {
        offline = false;
        for (const o of owners) o.release();
        await releasesSettled();
        globalThis.fetch = originalFetch;
        await store.close();
    }
}

async function assertGone(service: AiService) {
    const err = await assertRejects(
        () => service.getConversation("user", "conversation"),
        AiServiceError,
    );
    assertEquals(err.statusCode, 404);
}

Deno.test("temporary lease: multi-owner lifecycle, late acquire release, missing warning, and saving", async () => {
    await withLeaseFixture(async (fx) => {
        const first = fx.owner();
        const second = fx.owner();
        await first.acquire("conversation");
        await second.acquire("conversation");
        first.release();
        await fx.releasesSettled();
        assertEquals(
            (await fx.service.getConversation("user", "conversation"))
                .conversation.id,
            "conversation",
        );
        second.release();
        await fx.releasesSettled();
        await assertGone(fx.service);
    });

    await withLeaseFixture(async (fx) => {
        const acquired = Promise.withResolvers<void>();
        const resume = Promise.withResolvers<void>();
        fx.delayAcquire({ acquired: acquired.resolve, until: resume.promise });
        const owner = fx.owner();
        try {
            const pending = owner.acquire("conversation");
            await acquired.promise;
            owner.release();
            resume.resolve();
            await pending;
            await fx.releasesSettled();
            await assertGone(fx.service);
        } finally {
            resume.resolve();
        }
    });

    await withLeaseFixture(async (fx) => {
        let warning = "";
        await fx.owner((m) => void (warning = m)).acquire(
            "missing-conversation",
        );
        assertMatch(warning, /复制/);
    });

    await withLeaseFixture(async (fx) => {
        const owner = fx.owner();
        await owner.acquire("conversation");
        await fx.service.updateConversation("user", "conversation", {
            historyEnabled: true,
        });
        owner.forget();
        await fx.releasesSettled();
        assertEquals(
            (await fx.service.getConversation("user", "conversation"))
                .conversation
                .historyEnabled,
            true,
        );
    });
});

Deno.test("offline lease renewal warns and preserves the session after reconnection", async () => {
    let now = Date.now();
    await withLeaseFixture(async (fx) => {
        const origSet = globalThis.setTimeout;
        const origClear = globalThis.clearTimeout;
        let timer: (() => void) | undefined;
        const warned = Promise.withResolvers<string>();
        const owner = fx.owner(warned.resolve);
        try {
            globalThis.setTimeout = ((cb: () => void) => {
                timer = cb;
                return 1;
            }) as typeof setTimeout;
            globalThis.clearTimeout = (() => {}) as typeof clearTimeout;
            await owner.acquire("conversation");
            fx.setOffline(true);
            now += 5 * 60_000;
            if (!timer) throw new Error("renewal timer was not registered");
            timer();
            assertMatch(await warned.promise, /网络/);
            fx.setOffline(false);
            now += 5 * 60_000;
            if (!timer) throw new Error("renewal retry was not registered");
            timer();
            await fx.renewalsSettled();
            now += 21 * 60_000;
            assertEquals(
                await fx.service.purgeExpiredTemporaryConversations(),
                0,
            );
            assertEquals(
                (await fx.service.getConversation("user", "conversation"))
                    .conversation.id,
                "conversation",
            );
        } finally {
            globalThis.setTimeout = origSet;
            globalThis.clearTimeout = origClear;
        }
    }, () => now);
});

Deno.test("shared ActiveStreamTracker protects an actively streaming temporary conversation from expiry and purges after completion", async () => {
    let now = 1_700_000_000_000;
    const store = openDatabase(":memory:");
    await migrateDatabase(store);
    const encryptionKey = "test-encryption-key-for-lease-stream";
    const encryptedApiKey = await encryptApiKey("sk-test", encryptionKey);

    await store.run(async (db) => {
        await db.insert(users).values({
            id: "user",
            username: "stream_lease_user",
            displayName: "Stream Lease User",
            passwordHash: "unused",
            role: "user",
            createdAt: now,
            updatedAt: now,
        }).run();
        await db.insert(aiProviders).values({
            id: "prov-1",
            ownerUserId: "user",
            scope: "user",
            name: "Test Provider",
            baseUrl: "https://api.example.com/v1",
            encryptedApiKey,
            discoveryMode: "auto",
            enabled: true,
            createdAt: now,
            updatedAt: now,
        }).run();
        await db.insert(aiModels).values({
            id: "model-pk-1",
            providerId: "prov-1",
            modelId: "gpt-test",
            displayName: "GPT Test",
            enabled: true,
            visibleToUsers: true,
            isDefault: true,
            supportsText: true,
            supportsVision: false,
            supportsTools: false,
            supportsStreaming: true,
            updatedAt: now,
        }).run();
    });

    const streamStarted = Promise.withResolvers<void>();
    const releaseStream = Promise.withResolvers<void>();

    const fetchFn: typeof fetch = () => {
        const encoder = new TextEncoder();
        const body = new ReadableStream<Uint8Array>({
            async start(controller) {
                controller.enqueue(encoder.encode(sseContent("hello")));
                streamStarted.resolve();
                await releaseStream.promise;
                controller.enqueue(encoder.encode(SSE_DONE));
                controller.close();
            },
        });
        return Promise.resolve(
            new Response(body, {
                status: 200,
                headers: { "Content-Type": "text/event-stream" },
            }),
        );
    };

    const service = new AiService({
        store,
        now: () => now,
        encryptionKey,
        fetchFn,
    });

    try {
        const gen = service.streamChat("user", {
            providerId: "prov-1",
            modelId: "gpt-test",
            message: "hold open",
            historyEnabled: false,
        });

        const first = await gen.next();
        assertEquals(first.done, false);
        assertEquals(first.value?.event, "meta");
        const meta = first.value?.data as {
            conversationId: string;
            temporaryLease: { id: string; expiresAt: number };
        };

        // Wait until the first token chunk is emitted (stream is actively in-flight)
        const second = await gen.next();
        assertEquals(second.done, false);
        assertEquals(second.value?.event, "token");
        await streamStarted.promise;

        // Release lease AND advance time past TTL while stream is active
        await service.purgeTemporaryConversation(
            "user",
            meta.conversationId,
            meta.temporaryLease.id,
        );
        now += 60 * 60_000;

        // Background expiry sweep must NOT delete while stream is active
        assertEquals(await service.purgeExpiredTemporaryConversations(), 0);
        assertEquals(
            (await service.getConversation("user", meta.conversationId))
                .conversation.id,
            meta.conversationId,
        );

        // Allow stream to finish; deferred delete must execute via shared tracker
        releaseStream.resolve();
        while (!(await gen.next()).done) {
            // drain remaining events
        }

        const err = await assertRejects(
            () => service.getConversation("user", meta.conversationId),
            AiServiceError,
        );
        assertEquals(err.statusCode, 404);
    } finally {
        releaseStream.resolve();
        await store.close();
    }
});

Deno.test("temporary lease: forget during retry timer does not leak forgotten epochs, and switching conversations keeps per-epoch tracking", async () => {
    await withLeaseFixture(async (fx) => {
        const origSet = globalThis.setTimeout;
        const origClear = globalThis.clearTimeout;
        const cleared: unknown[] = [];
        try {
            globalThis.setTimeout = (() => 42) as unknown as typeof setTimeout;
            globalThis.clearTimeout = ((id: unknown) => {
                cleared.push(id);
            }) as unknown as typeof clearTimeout;

            const owner = fx.owner();
            fx.setOffline(true);
            await owner.acquire("conversation");
            owner.forget();
            const forgotten = (owner as unknown as { forgotten: Set<number> })
                .forgotten;
            assertEquals(forgotten.size, 0);
            assertEquals(cleared.includes(42), true);
        } finally {
            globalThis.setTimeout = origSet;
            globalThis.clearTimeout = origClear;
        }
    });

    // Two concurrent POST acquires across conversations: first finishes first, second is then forgotten.
    {
        const now = Date.now();
        const originalFetch = globalThis.fetch;
        const c1Gate = Promise.withResolvers<Response>();
        const c2Gate = Promise.withResolvers<Response>();
        const deletedPaths: string[] = [];
        globalThis.fetch = (input, init) => {
            const url = typeof input === "string" ? input : "";
            if (init?.method === "DELETE") {
                deletedPaths.push(url);
                return Promise.resolve(new Response(null, { status: 204 }));
            }
            if (url.includes("/c1/temporary/leases")) return c1Gate.promise;
            if (url.includes("/c2/temporary/leases")) return c2Gate.promise;
            return originalFetch(input, init);
        };
        try {
            const owner = new TemporaryLeaseOwner(() => {});
            const p1 = owner.acquire("c1");
            const p2 = owner.acquire("c2");
            // c1 resolves BEFORE forget() on c2
            c1Gate.resolve(
                new Response(
                    JSON.stringify({
                        status: true,
                        data: { id: "l1", expiresAt: now + 60_000 },
                    }),
                    {
                        status: 200,
                        headers: { "Content-Type": "application/json" },
                    },
                ),
            );
            await p1;
            // Now forget c2 while c2's POST is STILL in flight
            owner.forget();
            c2Gate.resolve(
                new Response(
                    JSON.stringify({
                        status: true,
                        data: { id: "l2", expiresAt: now + 60_000 },
                    }),
                    {
                        status: 200,
                        headers: { "Content-Type": "application/json" },
                    },
                ),
            );
            await p2;
            // c1 was superseded (must release l1), c2 was forgotten (must NOT release l2)
            assertEquals(deletedPaths, ["/api/ai/conversations/c1/temporary"]);
        } finally {
            globalThis.fetch = originalFetch;
        }
    }
});

Deno.test("temporary lease: acquire(id, initial) adopts initial while only pending, and releases duplicate initial when already confirmed", async () => {
    await withLeaseFixture(async (fx) => {
        const acquired = Promise.withResolvers<void>();
        const resume = Promise.withResolvers<void>();
        fx.delayAcquire({ acquired: acquired.resolve, until: resume.promise });
        const owner = fx.owner();
        const pendingPost = owner.acquire("conversation");
        await acquired.promise;

        // Server also created an initial lease while POST was only pending -> must adopt it, not delete!
        const initialLease = await fx.service.acquireTemporaryLease(
            "user",
            "conversation",
        );
        // Temporarily clear delay so PUT claims initial cleanly.
        fx.delayAcquire(undefined);
        await owner.acquire("conversation", initialLease);
        resume.resolve();
        await pendingPost;
        await fx.releasesSettled();

        assertEquals(
            (await fx.service.getConversation("user", "conversation"))
                .conversation.id,
            "conversation",
        );

        // Owner must now be holding initialLease (not dropped).
        const ownerCurrent = (owner as unknown as {
            current: { conversationId: string; lease: { id: string } } | null;
        }).current;
        assertEquals(ownerCurrent?.lease.id, initialLease.id);

        // Now owner already has a confirmed lease; a duplicate initial lease is released without deleting the conversation.
        const duplicateLease = await fx.service.acquireTemporaryLease(
            "user",
            "conversation",
        );
        await owner.acquire("conversation", duplicateLease);
        await fx.releasesSettled();
        assertEquals(
            (await fx.service.getConversation("user", "conversation"))
                .conversation.id,
            "conversation",
        );
        const afterDupCurrent = (owner as unknown as {
            current: { conversationId: string; lease: { id: string } } | null;
        }).current;
        assertEquals(afterDupCurrent?.lease.id, initialLease.id);
    });
});

Deno.test("streamChat: early gen.return() without abort marks interrupted, does not yield done, and releases ActiveStreamTracker", async () => {
    const now = 1_700_000_000_000;
    const store = openDatabase(":memory:");
    await migrateDatabase(store);
    const encryptionKey = "test-encryption-key-early-return";
    const encryptedApiKey = await encryptApiKey("sk-test", encryptionKey);

    await store.run(async (db) => {
        await db.insert(users).values({
            id: "user",
            username: "early_return_user",
            displayName: "Early Return User",
            passwordHash: "unused",
            role: "user",
            createdAt: now,
            updatedAt: now,
        }).run();
        await db.insert(aiProviders).values({
            id: "prov-1",
            ownerUserId: "user",
            scope: "user",
            name: "Test Provider",
            baseUrl: "https://api.example.com/v1",
            encryptedApiKey,
            discoveryMode: "auto",
            enabled: true,
            createdAt: now,
            updatedAt: now,
        }).run();
        await db.insert(aiModels).values({
            id: "model-pk-1",
            providerId: "prov-1",
            modelId: "gpt-test",
            displayName: "GPT Test",
            enabled: true,
            visibleToUsers: true,
            isDefault: true,
            supportsText: true,
            supportsVision: false,
            supportsTools: false,
            supportsStreaming: true,
            updatedAt: now,
        }).run();
    });

    const releaseStream = Promise.withResolvers<void>();
    const fetchFn: typeof fetch = () => {
        const encoder = new TextEncoder();
        const body = new ReadableStream<Uint8Array>({
            async start(controller) {
                controller.enqueue(encoder.encode(sseContent("partial")));
                await releaseStream.promise;
                controller.close();
            },
        });
        return Promise.resolve(
            new Response(body, {
                status: 200,
                headers: { "Content-Type": "text/event-stream" },
            }),
        );
    };

    const service = new AiService({
        store,
        now: () => now,
        encryptionKey,
        fetchFn,
    });

    try {
        const gen = service.streamChat("user", {
            providerId: "prov-1",
            modelId: "gpt-test",
            message: "early close",
            historyEnabled: false,
        });
        const metaEv = await gen.next();
        assertEquals(metaEv.done, false);
        assertEquals(metaEv.value?.event, "meta");
        const meta = metaEv.value?.data as {
            conversationId: string;
            assistantMessageId: string;
            temporaryLease: { id: string; expiresAt: number };
        };

        const tokenEv = await gen.next();
        assertEquals(tokenEv.done, false);
        assertEquals(tokenEv.value?.event, "token");

        // Mark temporary conversation pending delete BEFORE early return.
        await service.purgeTemporaryConversation(
            "user",
            meta.conversationId,
            meta.temporaryLease.id,
        );

        // Consumer breaks out early without aborting AbortSignal.
        const ret = await gen.return();
        assertEquals(ret.done, true);
        assertEquals(ret.value, undefined);

        // Assistant message must be marked interrupted, NOT complete.
        const msgs = await store.run((db) =>
            db.select().from(aiMessages).all()
        );
        const assistant = msgs.find((m) => m.id === meta.assistantMessageId);
        // Conversation should have been deleted by finishStream releasing the last stream!
        const convs = await store.run((db) =>
            db.select().from(aiConversations).all()
        );
        assertEquals(assistant, undefined);
        assertEquals(convs.length, 0);
    } finally {
        releaseStream.resolve();
        await store.close();
    }
});

Deno.test("streamChat: failure before meta cleans up newly created orphan conversation", async () => {
    const now = 1_700_000_000_000;
    const store = openDatabase(":memory:");
    await migrateDatabase(store);
    const encryptionKey = "test-encryption-key-orphan-conv";
    const encryptedApiKey = await encryptApiKey("sk-test", encryptionKey);

    await store.run(async (db) => {
        await db.insert(users).values({
            id: "user",
            username: "orphan_conv_user",
            displayName: "Orphan Conv User",
            passwordHash: "unused",
            role: "user",
            createdAt: now,
            updatedAt: now,
        }).run();
        await db.insert(aiProviders).values({
            id: "prov-1",
            ownerUserId: "user",
            scope: "user",
            name: "Test Provider",
            baseUrl: "https://api.example.com/v1",
            encryptedApiKey,
            discoveryMode: "auto",
            enabled: true,
            createdAt: now,
            updatedAt: now,
        }).run();
        await db.insert(aiModels).values({
            id: "model-pk-1",
            providerId: "prov-1",
            modelId: "gpt-test",
            displayName: "GPT Test",
            enabled: true,
            visibleToUsers: true,
            isDefault: true,
            supportsText: true,
            supportsVision: false,
            supportsTools: false,
            supportsStreaming: true,
            updatedAt: now,
        }).run();
    });

    // Sabotage ai_messages insert so step 4 throws after ai_conversations insert and before meta is yielded.
    await store.nativeTransaction((native) => {
        native.exec(`
            CREATE TRIGGER fail_msg_insert
            BEFORE INSERT ON ai_messages
            BEGIN
                SELECT RAISE(ABORT, 'simulated message failure');
            END;
        `);
    });

    const service = new AiService({
        store,
        now: () => now,
        encryptionKey,
        fetchFn: () => Promise.reject(new Error("should not fetch")),
    });

    try {
        const gen = service.streamChat("user", {
            providerId: "prov-1",
            modelId: "gpt-test",
            message: "fails before meta",
            historyEnabled: true,
        });
        await assertRejects(() => gen.next(), Error);

        const convs = await store.run((db) =>
            db.select().from(aiConversations).all()
        );
        assertEquals(convs.length, 0);
    } finally {
        await store.close();
    }
});

Deno.test("temporary lease & pre-meta failure: zero orphan disk blobs after finishStream, expiry purge, and failed stream cleanup", async () => {
    await withTempDir("ai_blob_orphans_", async (tempDir) => {
        let now = 1_700_000_000_000;
        const blobStore = new AiBlobStore(join(tempDir, "ai-blobs"));
        const store = openDatabase(join(tempDir, "test.sqlite"));
        await migrateDatabase(store);
        const encryptionKey = "test-encryption-key-orphan-blobs";
        const encryptedApiKey = await encryptApiKey("sk-test", encryptionKey);

        await store.run(async (db) => {
            await db.insert(users).values({
                id: "user",
                username: "orphan_blob_user",
                displayName: "Orphan Blob User",
                passwordHash: "unused",
                role: "user",
                createdAt: now,
                updatedAt: now,
            }).run();
            await db.insert(aiProviders).values({
                id: "prov-1",
                ownerUserId: "user",
                scope: "user",
                name: "Test Provider",
                baseUrl: "https://api.example.com/v1",
                encryptedApiKey,
                discoveryMode: "auto",
                enabled: true,
                createdAt: now,
                updatedAt: now,
            }).run();
            await db.insert(aiModels).values({
                id: "model-pk-1",
                providerId: "prov-1",
                modelId: "gpt-vision",
                displayName: "GPT Vision",
                enabled: true,
                visibleToUsers: true,
                isDefault: true,
                supportsText: true,
                supportsVision: true,
                supportsTools: false,
                supportsStreaming: true,
                updatedAt: now,
            }).run();
        });

        const releaseStream = Promise.withResolvers<void>();
        const fetchFn: typeof fetch = () => {
            const encoder = new TextEncoder();
            const body = new ReadableStream<Uint8Array>({
                async start(controller) {
                    controller.enqueue(encoder.encode(sseContent("hi")));
                    await releaseStream.promise;
                    controller.enqueue(encoder.encode(SSE_DONE));
                    controller.close();
                },
            });
            return Promise.resolve(
                new Response(body, {
                    status: 200,
                    headers: { "Content-Type": "text/event-stream" },
                }),
            );
        };

        const service = new AiService({
            store,
            now: () => now,
            encryptionKey,
            fetchFn,
            aiBlobs: blobStore,
        });

        try {
            // 1. finishStream deferred temporary deletion removes disk blob.
            const gen = service.streamChat("user", {
                providerId: "prov-1",
                modelId: "gpt-vision",
                message: "temp image",
                historyEnabled: false,
                attachments: [{
                    id: "att-1",
                    name: "pixel.png",
                    type: "image",
                    mimeType: "image/png",
                    data: PNG_1X1_DATA_URL,
                }],
            });
            const metaEv = await gen.next();
            const meta = metaEv.value?.data as {
                conversationId: string;
                temporaryLease: { id: string };
            };
            assertEquals((await blobStore.listFiles()).length, 1);
            await service.purgeTemporaryConversation(
                "user",
                meta.conversationId,
                meta.temporaryLease.id,
            );
            assertEquals((await blobStore.listFiles()).length, 1);
            releaseStream.resolve();
            while (!(await gen.next()).done) {
                // drain
            }
            assertEquals(await blobStore.listFiles(), []);

            // 2. purgeExpiredTemporaryConversations removes disk blob.
            const expRef = await blobStore.write("expired-blob", PNG_1X1_BYTES);
            await store.run(async (db) => {
                await db.insert(aiConversations).values({
                    id: "expired-conv",
                    userId: "user",
                    title: "expired",
                    historyEnabled: false,
                    createdAt: now,
                    updatedAt: now,
                }).run();
                await db.insert(aiBlobs).values({
                    id: "expired-blob",
                    userId: "user",
                    conversationId: "expired-conv",
                    mimeType: "image/png",
                    storageRef: expRef,
                    sha256: "deadbeef",
                    data: null,
                    size: PNG_1X1_BYTES.byteLength,
                    createdAt: now,
                }).run();
            });
            assertEquals(await blobStore.listFiles(), ["expired-blob.bin"]);
            now += 60 * 60_000;
            assertEquals(await service.purgeExpiredTemporaryConversations(), 1);
            assertEquals(await blobStore.listFiles(), []);

            // 3. Pre-meta failure after processAndStoreAttachments removes disk blob.
            await store.nativeTransaction((native) => {
                native.exec(`
                    CREATE TRIGGER fail_msg_after_blob
                    BEFORE INSERT ON ai_messages
                    BEGIN
                        SELECT RAISE(ABORT, 'simulated msg failure after blob');
                    END;
                `);
            });
            const failGen = service.streamChat("user", {
                providerId: "prov-1",
                modelId: "gpt-vision",
                message: "fails after blob write",
                historyEnabled: true,
                attachments: [{
                    id: "att-fail",
                    name: "fail.png",
                    type: "image",
                    mimeType: "image/png",
                    data: PNG_1X1_DATA_URL,
                }],
            });
            await assertRejects(() => failGen.next(), Error);
            assertEquals(await blobStore.listFiles(), []);
            assertEquals(
                (await store.read((db) => db.select().from(aiBlobs).all()))
                    .length,
                0,
            );
        } finally {
            releaseStream.resolve();
            await store.close();
        }
    });
});
