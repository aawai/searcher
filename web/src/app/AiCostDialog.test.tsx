import { expect, test } from "vitest";
import { EscapeLayerProvider } from "../components/ui/escape-layer-stack.tsx";
import { api, bindApiAccount, chatStream, json, sessionConfirmGate } from "../lib/api.ts";
import { createFakeTimers, flushMicrotasks, okEnvelopeResponse, withMockFetch } from "../testing/helpers.ts";
import { withMounted, type MountedDomContext } from "../testing/react.ts";

// Import dialog primitives only after withMounted installs the SDK's DOM globals.
async function mountConsent(ctx: MountedDomContext) {
    const { AiCostDialog } = await import("./AiCostDialog.tsx");
    await ctx.render(<EscapeLayerProvider><AiCostDialog /></EscapeLayerProvider>);
}

function challenge(key = "request-1") {
    return Response.json({ status: false, message: "需确认", data: {
        kind: "ai-cost-confirmation", token: "single-use", requestKey: key,
        recipients: [{ provider: "甲", model: "A", price: "每张 2 元" }, { provider: "乙", model: "B" }],
        scope: "发送选定资料", maximumCalls: 3, images: 2, eachTime: true,
    } }, { status: 428 });
}

const submit = json("POST", { requestKey: "request-1", payload: { message: "first" } });
const approve = '[data-ask-action="approve-cost"]';

test.each(["/api/ai/tasks", "/api/ai/chat/stream", "/api/ai/logo-candidates", "/api/ai/research/task-1/control"])(
    "%s: only approval resends exactly the reviewed request, once", async (path) => {
        const calls: RequestInit[] = [];
        const stream = path.endsWith("/stream");
        bindApiAccount("owner");
        await withMockFetch(async (url, init) => {
            expect(url).toBe(path);
            calls.push(init!);
            if (calls.length === 1) return challenge();
            return stream ? new Response("event: done\n\n") : okEnvelopeResponse("done");
        }, () => withMounted(async (ctx) => {
            await mountConsent(ctx);
            const init = { ...submit };
            let result!: Promise<string>;
            await ctx.actFlush(() => {
                result = stream ? chatStream(init).then(r => r.text()) : api<string>(path, init);
            });
            expect(calls).toHaveLength(1);
            const alert = ctx.mustQuery('[role="alertdialog"]');
            for (const text of ["发送选定资料", "甲", "乙", "每张 2 元", "价格未提供", "3 次", "2 张图片", "以服务商账单为准"])
                expect(alert.textContent).toContain(text);
            expect(alert.textContent).not.toContain("single-use");
            expect(ctx.mustQuery(approve).hasAttribute("data-agent-confirm")).toBe(true);
            init.body = "changed";
            await ctx.actFlush(() => {
                const button = ctx.mustQuery(approve);
                button.click();
                button.click();
            });
            await expect(result).resolves.toContain("done");
            expect(calls).toHaveLength(2);
            for (const call of calls) {
                expect(call.body).toBe(submit.body);
                expect(new Headers(call.headers).get("X-Expected-User-Id")).toBe("owner");
            }
            expect(new Headers(calls[0]!.headers).has("X-AI-Confirmation")).toBe(false);
            expect(new Headers(calls[1]!.headers).get("X-AI-Confirmation")).toBe("single-use");
        })).finally(() => bindApiAccount(null));
    },
);

test("remembered ordinary consent does not prompt, a changed risk cannot reuse approval", async () => {
    bindApiAccount("owner");
    let calls = 0;
    await withMockFetch(async () => {
        calls++;
        return calls === 1 ? okEnvelopeResponse("started") : challenge();
    }, () => withMounted(async (ctx) => {
        await mountConsent(ctx);
        await expect(api("/api/ai/tasks", json("POST", { requestKey: "request-0" }))).resolves.toBe("started");
        expect(ctx.query(approve)).toBeNull();
        let result!: Promise<unknown>;
        await ctx.actFlush(() => {
            result = api("/api/ai/tasks", submit).catch(error => error);
        });
        await ctx.actFlush(() => ctx.mustQuery(approve).click());
        expect(await result).toMatchObject({ code: 428 });
        expect(calls).toBe(3);
        expect(ctx.query(approve)).toBeNull();
    })).finally(() => bindApiAccount(null));
});

test.each(["cancel", "abort", "switch", "login", "escape"])("%s cancels streaming consent without dispatch", async (action) => {
    bindApiAccount("owner");
    const controller = new AbortController();
    let calls = 0;
    await withMockFetch(async () => { calls++; return challenge(); }, () => withMounted(async (ctx) => {
        await mountConsent(ctx);
        let failure!: Promise<unknown>;
        await ctx.actFlush(() => {
            failure = chatStream({ ...submit, signal: controller.signal }).catch(e => e);
        });
        const cancel = ctx.mustQuery('[data-ask-action="decline-cost"]');
        await ctx.actFlush(() => {
            if (action === "cancel") cancel.click();
            if (action === "escape") ctx.keyDown(cancel, "Escape");
            if (action === "abort") controller.abort();
            if (action === "switch") bindApiAccount("other");
            if (action === "login") bindApiAccount("owner");
        });
        expect(await failure).toMatchObject(action === "abort" ? { name: "AbortError" } : {
            code: action === "switch" || action === "login" ? 401 : 428,
        });
        expect(calls).toBe(1);
    })).finally(() => bindApiAccount(null));
});

test.each(["/api/ai/tasks", "/api/ai/chat/stream", "/api/ai/images/references", "/api/ai/logo-candidates", "/api/ai/capability-checks", "/api/ai/research/task-1/control"])(
    "%s: reconnecting the same account cannot release a deferred AI submission", async (path) => {
        bindApiAccount("owner");
        let calls = 0;
        await withMockFetch(async () => { calls++; return okEnvelopeResponse("started"); }, async () => {
            sessionConfirmGate.hold();
            const pending = api(path, submit);
            bindApiAccount("owner");
            sessionConfirmGate.resolve(true);
            await expect(pending).rejects.toMatchObject({ code: 401 });
            expect(calls).toBe(0);
        }).finally(() => bindApiAccount(null));
    },
);

test("a queued stream cannot cross account boundaries or approve a mismatched key", async () => {
    bindApiAccount("owner");
    let calls = 0;
    await withMockFetch(async () => { calls++; return challenge("different"); }, () => withMounted(async (ctx) => {
        await mountConsent(ctx);
        sessionConfirmGate.hold();
        const pending = chatStream(submit);
        bindApiAccount("other");
        sessionConfirmGate.resolve(true);
        await expect(pending).rejects.toMatchObject({ code: 401 });
        expect(calls).toBe(0);
        await expect(chatStream(submit)).rejects.toThrow("无法核对");
        expect(ctx.query(approve)).toBeNull();
        expect(calls).toBe(1);
    })).finally(() => bindApiAccount(null));
});

test.each(["expiry", "offline", "reauth", "permission", "mismatch"])("inline %s prevents stale dispatch and keeps the global coordinator exclusive", async (reason) => {
    bindApiAccount("owner");
    let calls = 0;
    await withMockFetch(async () => {
        calls++;
        return challenge();
    }, () => withMounted(async (ctx) => {
        await mountConsent(ctx);
        const timers = createFakeTimers();
        timers.install();
        try {
            let decide: ((ok: boolean) => void) | undefined;
            const result = api("/api/ai/tasks", {
                ...json("POST", { requestKey: "request-1", kind: "image-generation", payload: { count: reason === "mismatch" ? 1 : 2 } }),
                presentAiConfirmation: (next) => { decide = next?.decide; },
                verifyAiPermission: async () => reason !== "permission",
            }).catch(e => e);
            await flushMicrotasks(12);
            expect(ctx.query(approve)).toBeNull();
            if (reason === "mismatch") {
                expect(decide).toBeUndefined();
                expect(await result).toMatchObject({ code: 409 });
                expect(calls).toBe(1);
                return;
            }
            expect(decide).toBeTypeOf("function");
            const oldDecision = decide!;
            await expect(api("/api/ai/tasks", submit)).rejects.toThrow("请先完成");
            if (reason === "expiry") await timers.tick(300_000);
            if (reason === "offline") window.dispatchEvent(new Event("offline"));
            if (reason === "reauth") sessionConfirmGate.hold();
            oldDecision(true);
            expect(decide).toBeUndefined();
            expect(await result).toMatchObject({ code: reason === "reauth" ? 401 : reason === "permission" ? 403 : 428 });
            expect(calls).toBe(2);
        } finally {
            timers.restore();
            sessionConfirmGate.resolve(false);
        }
    })).finally(() => bindApiAccount(null));
});
