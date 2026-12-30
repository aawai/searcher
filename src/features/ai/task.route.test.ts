import { mergeTaskEvent, type TaskEvent } from "../../shared/ai/tasks.ts";
import { test, expect } from "vitest";
import { Hono } from "hono";
import { responseMiddleware } from "@internal/hono/middleware/response.ts";
import { Routes } from "@internal/hono/routes.ts";
import type { AppEnv, AppDeps } from "../../serve/env.ts";
import { AuthService, SESSION_COOKIE_NAME } from "../auth/service.ts";
import { createSessionMiddleware } from "../auth/middleware.ts";
import { registerTaskRoutes } from "./task.route.ts";
import { AiService } from "./service.ts";
import { TEST_USER, ADMIN_USER, withAiTestStore } from "./test-helpers.ts";
import type { TaskSnapshot } from "../../shared/ai/tasks.ts";

test("会话通过认证后、解析参数前退出，不允许旧请求入队", () =>
    withAiTestStore(async (store) => {
        const service = new AiService({ store });
        const auth = new AuthService({ store, origin: "http://localhost" });
        const { token } = await auth.createSession(TEST_USER.id, 1);
        const authenticated = Promise.withResolvers<void>();
        const resume = Promise.withResolvers<void>();
        let sent = 0;
        service.tasks.register("race", {
            async authorize() {
                return { providerId: "provider", modelId: "model", authorizationVersion: "1" };
            },
            async execute(ctx) {
                await ctx.dispatch(await ctx.reserve());
                sent++;
                return {};
            },
        });
        const app = new Hono<AppEnv>();
        app.use("*", responseMiddleware);
        const routes = new Routes<AppEnv>();
        registerTaskRoutes(routes, { store } as AppDeps, service);
        routes.mount(app, [createSessionMiddleware(auth), async (_, next) => {
            authenticated.resolve();
            await resume.promise;
            await next();
        }]);
        const pending = app.request("/api/ai/tasks", {
            method: "POST",
            headers: { "Content-Type": "application/json", Cookie: SESSION_COOKIE_NAME + "=" + token },
            body: JSON.stringify({ kind: "race", requestKey: "logout", payload: {}, confirmUnknownCost: true }),
        });
        await authenticated.promise;
        await auth.revokeSession(token);
        await service.tasks.revokeUser(TEST_USER.id);
        resume.resolve();
        expect((await pending).status).toBe(401);
        expect(await service.tasks.recent(TEST_USER.id)).toEqual([]);
        expect(sent).toBe(0);
    }));

test.each(["logout", "demote"])("额度写入前重新验证管理员会话及角色：%s", (action) =>
    withAiTestStore(async (store) => {
        const service = new AiService({ store });
        const auth = new AuthService({ store, origin: "http://localhost" });
        const { token } = await auth.createSession(ADMIN_USER.id, 1);
        const authenticated = Promise.withResolvers<void>();
        const resume = Promise.withResolvers<void>();
        const app = new Hono<AppEnv>();
        app.use("*", responseMiddleware);
        const routes = new Routes<AppEnv>();
        registerTaskRoutes(routes, { store } as AppDeps, service);
        routes.mount(app, [createSessionMiddleware(auth), async (_, next) => {
            authenticated.resolve();
            await resume.promise;
            await next();
        }]);
        const before = await service.tasks.limits("system");
        const pending = app.request("/api/ai/usage/system", {
            method: "PUT",
            headers: { "Content-Type": "application/json", Cookie: SESSION_COOKIE_NAME + "=" + token },
            body: JSON.stringify({ revision: before.revision, limits: { ...before.limits, maxCalls: 0 } }),
        });
        await authenticated.promise;
        if (action === "logout") await auth.revokeSession(token);
        else await store.nativeTransaction((db) => db.prepare(
            "update users set role='user' where id=?",
        ).run(ADMIN_USER.id));
        resume.resolve();
        expect((await pending).status).toBe(action === "logout" ? 401 : 403);
        expect(await service.tasks.limits("system")).toEqual(before);
    }));

test("观察关闭不取消任务，重连只返回权威快照，管理员不可代读", () =>
    withAiTestStore(async (store) => {
        const service = new AiService({ store });
        const app = new Hono<AppEnv>();
        app.use("*", responseMiddleware);
        const routes = new Routes<AppEnv>();
        const advance = Promise.withResolvers<void>();
        const gate = Promise.withResolvers<void>();
        const started = Promise.withResolvers<void>();
        let sent = 0;
        service.tasks.register("observe", {
            async authorize() {
                return {
                    providerId: "one",
                    modelId: "one",
                    authorizationVersion: "1",
                };
            },
            async execute(ctx) {
                const id = await ctx.reserve();
                await ctx.dispatch(id);
                sent++;
                await ctx.checkpoint({ text: "partial" });
                started.resolve();
                await advance.promise;
                await ctx.checkpoint({ text: "partial answer" });
                await gate.promise;
                return {
                    resultId: "answer",
                    finalAttempt: { attemptId: id, usage: {} },
                };
            },
        });
        registerTaskRoutes(routes, { store } as AppDeps, service);
        routes.mount(app, [
            async (c, next) => {
                c.set(
                    "user",
                    c.req.header("x-as-admin") ? ADMIN_USER : TEST_USER,
                );
                await next();
            },
        ]);
        const submit = (token?: string) => app.request("/api/ai/tasks", {
            method: "POST",
            headers: { "Content-Type": "application/json", ...(token && { "X-AI-Confirmation": token }) },
            body: JSON.stringify({ kind: "observe", payload: {}, requestKey: "reconnect" }),
        });
        const challenge = await submit();
        expect(challenge.status).toBe(428);
        expect(sent).toBe(0);
        const response = await submit((await challenge.json()).data.token);
        expect(response.status).toBe(200);
        const { data } = (await response.json()) as { data: TaskSnapshot };
        await started.promise;
        const url = `/api/ai/tasks/${data.taskId}/events`;
        const stream = await app.request(url + "?delta=1");
        const reader = stream.body!.getReader();
        const first = new TextDecoder().decode((await reader.read()).value);
        expect(first).toContain("partial");
        const parse = (frame: string): TaskEvent =>
            JSON.parse(frame.split("data: ")[1]);
        const base = mergeTaskEvent(undefined, parse(first));
        advance.resolve();
        const delta = parse(
            new TextDecoder().decode((await reader.read()).value),
        );
        expect(delta).toMatchObject({ textDelta: " answer" });
        const updated = mergeTaskEvent(base, delta);
        expect(updated.progress).toEqual({ text: "partial answer" });
        expect(mergeTaskEvent(updated, delta)).toBe(updated);
        expect(() => mergeTaskEvent(undefined, delta)).toThrow("快照");
        await reader.cancel();
        expect(
            (await app.request(url, { headers: { "x-as-admin": "1" } })).status,
        ).toBe(404);
        gate.resolve();
        const result = await service.tasks.wait(TEST_USER.id, data.taskId);
        const resumed = await (await app.request(url)).text();
        expect(resumed).toContain(`id: ${result.seq}\n`);
        expect(resumed).toContain('"status":"succeeded"');
        expect(sent).toBe(1);
        const detail = await app.request(`/api/ai/tasks/${data.taskId}`);
        expect(detail.headers.get("Cache-Control")).toContain("no-store");
        const usage = await app.request("/api/ai/usage?period=month&timeZone=Asia%2FShanghai");
        expect((await usage.json()).data).toMatchObject({ period: "month", timeZone: "Asia/Shanghai", unknown: 1 });
        expect((await app.request("/api/ai/usage?period=invalid")).status).toBe(400);
        expect((await app.request("/api/ai/usage/system")).status).toBe(403);
        const admin = { headers: { "x-as-admin": "1" } };
        const system = await app.request("/api/ai/usage/system", admin);
        expect((await system.json()).data.exposure).toEqual({
            outstanding: 1, holds: [], reason: null, affectedModels: [],
        });
        expect((await app.request("/api/ai/usage/provider:one", admin)).status).toBe(404);
        const declare = (admin: boolean) =>
            app.request(`/api/ai/tasks/${data.taskId}/reconcile`, {
                method: "POST",
                headers: {
                    "Content-Type": "application/json",
                    ...(admin ? { "x-as-admin": "1" } : {}),
                },
                body: JSON.stringify({
                    attemptId: result.attempts[0].attemptId,
                    evidence: "账单",
                    costMicros: 0,
                }),
            });
        expect((await declare(true)).status).toBe(404);
        expect((await declare(false)).status).toBe(404);
        const task = await service.tasks.get(TEST_USER.id, data.taskId);
        expect(task.attempts[0]).toMatchObject({
            costMicros: null,
        });
        expect(task.attempts[0]).not.toHaveProperty("personalCostMicros");
    }));
