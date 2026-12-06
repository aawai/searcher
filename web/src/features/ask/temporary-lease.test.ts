import { assertEquals, assertMatch, assertRejects } from "@std/assert";
import { Hono, type MiddlewareHandler } from "hono";
import { Routes } from "@internal/hono/routes.ts";
import { responseMiddleware } from "@internal/hono/middleware/response.ts";
import { openDatabase } from "../../../../src/db/database.ts";
import { migrateDatabase } from "../../../../src/db/migrate.ts";
import { aiConversations } from "../../../../src/db/ai-schema.ts";
import { users } from "../../../../src/db/schema.ts";
import { registerAiRoutes } from "../../../../src/features/ai/ai.route.ts";
import {
    AiService,
    AiServiceError,
} from "../../../../src/features/ai/service.ts";
import type { AppDeps, AppEnv } from "../../../../src/serve/env.ts";
import { TemporaryLeaseOwner } from "./temporary-lease.ts";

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
