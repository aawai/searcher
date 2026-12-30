import { expect, test } from "vitest";
import { aiTasks } from "../../db/ai-task-schema.ts";
import { createTestStore, insertTestUser, withTestApp } from "../../testing/helpers.ts";
import { digest } from "../ai/task-state.ts";
import { publishAiChange } from "../ai/ai-events.ts";
import { AiService } from "../ai/service.ts";
import {
    createOpenAIMockFetch,
    confirmTestCharge,
    createTestProvider,
    sseContent,
    TEST_KEY,
    withDeadline,
} from "../ai/test-helpers.ts";
import { SESSION_NORMAL_MAX_AGE_SECONDS } from "./service.ts";

async function open(response: Response) {
    expect(response.headers.get("content-type")).toContain("text/event-stream");
    const reader = response.body!.getReader();
    expect((await withDeadline(reader.read(), "missing first frame")).done).toBe(false);
    return reader;
}

test("revoking a device closes account, task and immediate chat streams without disconnecting another login", async () => {
    const store = await createTestStore();
    const stopped = Promise.withResolvers<void>();
    const ai = new AiService({
        store,
        encryptionKey: TEST_KEY,
        fetchFn: createOpenAIMockFetch({
            models: ["session-model"],
            onChat: ({ signal }) => new Response(new ReadableStream({
                start(controller) {
                    controller.enqueue(new TextEncoder().encode(sseContent("first")));
                    signal?.addEventListener("abort", () => {
                        stopped.resolve();
                        controller.close();
                    }, { once: true });
                },
            }), { headers: { "Content-Type": "text/event-stream" } }),
        }),
    });
    await withTestApp(async ({ seedUser, auth, request }) => {
        const { user, token } = await seedUser("stream_owner");
        const other = await auth.createSession(user.id, 1);
        const provider = await createTestProvider(ai, user.id);
        const chat = await open(await confirmTestCharge((headers) => request("/api/ai/chat/stream", {
            token, headers,
            method: "POST",
            body: { requestKey: "session-stream", providerId: provider.id, modelId: "session-model", message: "stream" },
        })));
        const [task] = await ai.tasks.recent(user.id);
        const progress = await open(await request(`/api/ai/tasks/${task.taskId}/events`, { token }));
        const account = await open(await request("/api/ai/events", { token }));
        const survivor = await open(await request("/api/ai/events", other));
        try {
            await auth.revokeOtherUserSessions(user.id, other.token);
            publishAiChange(user.id, "memory", "private");
            for (const reader of [chat, progress, account]) {
                expect((await withDeadline(reader.read(), "revoked stream remained open")).done).toBe(true);
            }
            let data = "";
            while (!data.includes("private")) {
                const frame = await withDeadline(survivor.read(), "other device was disconnected");
                expect(frame.done).toBe(false);
                data = new TextDecoder().decode(frame.value);
            }
            await withDeadline(stopped.promise, "provider still running");
        } finally {
            await survivor.cancel();
            await ai.tasks.shutdown();
        }
    }, { store, ai });
});

test.each(["disable", "delete", "reset"])("admin %s stops dispatched work; account deletion erases task copies immediately", async (action) => {
    const store = await createTestStore();
    const ai = new AiService({ store, encryptionKey: TEST_KEY });
    const started = Promise.withResolvers<void>();
    const stopped = Promise.withResolvers<void>();
    const job = { kind: "account-test", requestKey: "retained-key", payload: { message: "private prompt" }, confirmUnknownCost: true };
    ai.tasks.register(job.kind, {
        async authorize() { return { providerId: "p", modelId: "m", authorizationVersion: "v1" }; },
        async execute(ctx) {
            const attempt = await ctx.reserve();
            await ctx.dispatch(attempt);
            await ctx.checkpoint({ text: "private answer" });
            ctx.signal.addEventListener("abort", () => stopped.resolve(), { once: true });
            started.resolve();
            await stopped.promise;
            ctx.signal.throwIfAborted();
            return {};
        },
    });
    await withTestApp(async ({ seedUser, auth, request }) => {
        const { user } = await seedUser("task_owner");
        const admin = await insertTestUser(store, { role: "admin" });
        const { token } = await auth.createSession(admin, 1);
        const path = `/api/admin/users/${user.id}`;
        try {
            const task = await ai.tasks.submit(user.id, job);
            await withDeadline(started.promise, "task did not dispatch");
            const response = action === "delete"
                ? await request(`${path}?confirm=true`, { token, method: "DELETE" })
                : action === "disable"
                  ? await request(path, { token, method: "PATCH", body: { disabled: true } })
                  : await request(`${path}/password`, { token, method: "PUT", body: { password: "AnotherPass123!" } });
            expect(response.status).toBe(200);
            await withDeadline(stopped.promise, "provider still running after account revocation");
            if (action === "delete") {
                const row = await store.nativeTransaction(db => db.prepare(
                    `SELECT t.user_id,t.key_hash,t.status,t.payload_json,t.request_hash,t.progress_json,t.terminal_at,a.status AS attempt
                     FROM ai_tasks t JOIN ai_task_attempts a ON a.task_id=t.id WHERE t.id=?`,
                ).get(task.taskId));
                expect(row).toMatchObject({
                    user_id: user.id, key_hash: digest(job.requestKey), status: "cancelled", attempt: "unknown",
                    payload_json: null, request_hash: null, progress_json: null, terminal_at: expect.any(Number),
                });
                await expect(ai.tasks.get(user.id, task.taskId)).rejects.toMatchObject({ statusCode: 404 });
            } else {
                expect((await ai.tasks.wait(user.id, task.taskId)).status).toBe("cancelled");
            }
            if (action !== "reset")
                await expect(ai.tasks.submit(user.id, { ...job, requestKey: "later" })).rejects.toMatchObject({ statusCode: 403 });
        } finally {
            await ai.tasks.shutdown();
        }
    }, { store, ai });
});

test("expired credentials cannot drain account frames queued before expiry", async () => {
    let now = Date.now();
    await withTestApp(async ({ seedUser, request }) => {
        const { user, token } = await seedUser("stream_expiry");
        const reader = await open(await request("/api/ai/events", { token }));
        publishAiChange(user.id, "memory", "private");
        now += SESSION_NORMAL_MAX_AGE_SECONDS * 1000;
        expect((await withDeadline(reader.read(), "expired stream remained open")).done).toBe(true);
    }, { now: () => now });
});

test("default app logout cancels queued AI work and closes the session stream", () =>
    withTestApp(async ({ seedUser, store, request }) => {
        const { user, token } = await seedUser("logout_owner");
        const reader = await open(await request("/api/ai/events", { token }));
        await store.run((db) => db.insert(aiTasks).values({
            id: "waiting", userId: user.id, keyHash: "key", kind: "chat",
            providerId: "p", modelId: "m", budgetJson: "{}", confirmed: true,
            status: "queued", createdAt: Date.now(), updatedAt: Date.now(),
        }).run());
        const response = await request("/api/auth/logout", { token, method: "POST" });
        expect(response.status).toBe(200);
        expect((await withDeadline(reader.read(), "logout did not close account stream")).done).toBe(true);
        expect(await store.read((db) => db.select().from(aiTasks).all())).toMatchObject([{ status: "cancelled" }]);
    }));
