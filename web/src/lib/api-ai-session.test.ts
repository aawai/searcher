import { expect, test } from "vitest";
import { api, bindApiAccount, chatStream, json, sessionConfirmGate } from "./api.ts";
import { okEnvelopeResponse, withMockFetch } from "../testing/helpers.ts";

const submit = json("POST", { requestKey: "request-1", payload: { message: "first" } });

test.each([
    "/api/ai/tasks",
    "/api/ai/chat/stream",
    "/api/ai/logo-candidates",
    "/api/ai/research/task-1/control",
])("%s: executes directly without 428 confirmation resend", async (path) => {
    const calls: RequestInit[] = [];
    const stream = path.endsWith("/stream");
    bindApiAccount("owner");
    await withMockFetch(async (url, init) => {
        expect(url).toBe(path);
        calls.push(init!);
        return stream ? new Response("event: done\n\n") : okEnvelopeResponse("done");
    }, async () => {
        const result = stream ? await chatStream(submit).then((r) => r.text()) : await api<string>(path, submit);
        expect(result).toContain("done");
        expect(calls).toHaveLength(1);
        expect(new Headers(calls[0]!.headers).get("X-Expected-User-Id")).toBe("owner");
        expect(new Headers(calls[0]!.headers).has("X-AI-Confirmation")).toBe(false);
        expect(calls[0]!.redirect).toBe("error");
    }).finally(() => bindApiAccount(null));
});

test.each([
    "/api/ai/tasks",
    "/api/ai/chat/stream",
    "/api/ai/images/references",
    "/api/ai/logo-candidates",
    "/api/ai/capability-checks",
    "/api/ai/research/task-1/control",
])("%s: reconnecting the same account cannot release a deferred AI submission", async (path) => {
    bindApiAccount("owner");
    let calls = 0;
    await withMockFetch(async () => {
        calls++;
        return okEnvelopeResponse("started");
    }, async () => {
        sessionConfirmGate.hold();
        const pending = api(path, submit);
        bindApiAccount("owner");
        sessionConfirmGate.resolve(true);
        await expect(pending).rejects.toMatchObject({ code: 401 });
        expect(calls).toBe(0);
    }).finally(() => {
        sessionConfirmGate.resolve(false);
        bindApiAccount(null);
    });
});

test("switching accounts during an in-flight AI request rejects stale responses", async () => {
    bindApiAccount("owner");
    await withMockFetch(async () => {
        bindApiAccount("other");
        return okEnvelopeResponse("stale");
    }, async () => {
        await expect(api("/api/ai/tasks", submit)).rejects.toMatchObject({ code: 401 });
    }).finally(() => bindApiAccount(null));
});
