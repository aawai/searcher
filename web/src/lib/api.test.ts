import { test } from "vitest";
import { assertEquals, assertRejects } from "@std/assert";
import { api, ApiError, bindApiAccount, json, sessionConfirmGate } from "./api.ts";
import { okEnvelopeResponse, withMockFetch } from "../testing/helpers.ts";

test("SessionConfirmGate: resolves immediately by default and gates non-GET /api/* mutations while held", async () => {
    const calls: string[] = [];
    const fetchMock: typeof fetch = (input, init) => {
        calls.push(`${init?.method ?? "GET"} ${String(input)}`);
        return Promise.resolve(okEnvelopeResponse({ ok: true }));
    };

    await withMockFetch(fetchMock, async () => {
        // Default: no hold, passes through immediately.
        assertEquals(await sessionConfirmGate.wait(), true);
        await api("/api/documents/1", json("PATCH", { title: "a" }));
        assertEquals(calls, ["PATCH /api/documents/1"]);

        // Hold gate: GET and /api/auth/* bypass; non-GET /api/* waits.
        calls.length = 0;
        sessionConfirmGate.hold();
        await api("/api/webapps");
        await api("/api/auth/logout", { method: "POST" });
        assertEquals(calls, [
            "GET /api/webapps",
            "POST /api/auth/logout",
        ]);

        let settled = false;
        const mutation = api("/api/documents/2", json("PATCH", { title: "b" }))
            .then(() => {
                settled = true;
            });
        await Promise.resolve();
        await Promise.resolve();
        assertEquals(settled, false);
        assertEquals(calls.length, 2);

        sessionConfirmGate.resolve(true);
        await mutation;
        assertEquals(settled, true);
        assertEquals(calls, [
            "GET /api/webapps",
            "POST /api/auth/logout",
            "PATCH /api/documents/2",
        ]);
    });
});

test("SessionConfirmGate: resolve(false) rejects queued mutations with 401 without calling fetch and respects AbortSignal", async () => {
    const calls: string[] = [];
    const fetchMock: typeof fetch = (input, init) => {
        calls.push(`${init?.method ?? "GET"} ${String(input)}`);
        return Promise.resolve(okEnvelopeResponse({ ok: true }));
    };

    await withMockFetch(fetchMock, async () => {
        sessionConfirmGate.hold();
        const rejected = assertRejects(
            () => api("/api/documents/3", { method: "DELETE" }),
            ApiError,
            "未登录",
        );
        sessionConfirmGate.resolve(false);
        const err = await rejected;
        assertEquals(err.code, 401);
        assertEquals(calls.length, 0);

        const controller = new AbortController();
        sessionConfirmGate.hold();
        const aborted = assertRejects(
            () =>
                api("/api/documents/4", {
                    method: "POST",
                    signal: controller.signal,
                }),
            DOMException,
        );
        controller.abort(new DOMException("Cancelled", "AbortError"));
        sessionConfirmGate.resolve(true);
        await aborted;
        assertEquals(calls.length, 0);
    });
});

test("本地参考图上传绑定发起账户，禁止重定向并丢弃切号后返回的资源", async () => {
    const uploaded = Promise.withResolvers<Response>();
    const observed: RequestInit[] = [];
    bindApiAccount("owner");
    try {
        await withMockFetch((_url, init) => {
            observed.push(init!);
            return uploaded.promise;
        }, async () => {
            const result = api("/api/ai/images/references", { method: "POST", body: new FormData() });
            assertEquals(new Headers(observed[0].headers).get("X-Expected-User-Id"), "owner");
            assertEquals(observed[0].redirect, "error");
            bindApiAccount("other");
            uploaded.resolve(okEnvelopeResponse({ sourceId: "private" }));
            assertEquals((await assertRejects(() => result, ApiError)).code, 401);
        });
    } finally {
        bindApiAccount(null);
    }
});
