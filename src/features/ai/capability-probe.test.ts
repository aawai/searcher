import sharp from "sharp";
import { expect, test } from "vitest";
import type { DatabaseStore } from "../../db/database.ts";
import { AiProviderService } from "./provider-service.ts";
import { AiTaskService } from "./task-service.ts";
import {
    createOpenAIMockFetch,
    openaiImageResponse,
    sseContent,
    SSE_DONE,
    sseResponse,
    TEST_KEY,
    TEST_USER,
    withAiTestStore,
    type OpenAIMockOptions,
} from "./test-helpers.ts";

async function setup(
    store: DatabaseStore,
    onRequest: OpenAIMockOptions["onRequest"],
    nativeWebSearchMode?: "openai_responses",
    reasoning = false,
) {
    const user = TEST_USER.id;
    const providers = new AiProviderService({
        store, now: Date.now, encryptionKey: TEST_KEY,
        fetchFn: createOpenAIMockFetch({
            models: ["model"],
            onRequest: (url, init) => url.endsWith("/models") ? null : onRequest!(url, init),
        }),
    });
    await providers.createProvider(user, {
        name: "Probe", baseUrl: "https://example.com/v1", apiKey: "fake-test-only-key",
    });
    const [model] = await providers.listModels(user);
    const configured = await providers.updateModel(user, model.id, {
        supportsImageGeneration: true,
        nativeWebSearchMode,
        reasoningOverride: reasoning ? { enabled: true, levels: ["high"] } : undefined,
    });
    const tasks = new AiTaskService({ store });
    tasks.register("capability.probe", providers.capabilityExecutor());
    return async (purpose: string, requestKey: string) => {
        const task = await tasks.submit(user, {
            kind: "capability.probe", requestKey, confirmUnknownCost: true,
            payload: { purpose, modelPk: model.id, configurationId: configured.configurationId, confirmCall: true },
        });
        return tasks.wait(user, task.taskId);
    };
}

test("reasoning probe checks trailing tokens even after long whitespace", () =>
    withAiTestStore(async (store) => {
        let suffix = "0";
        const run = await setup(store, () => sseResponse([
            sseContent(" ".repeat(508) + "1507"), sseContent(suffix), SSE_DONE,
        ]), undefined, true);
        expect((await run("reasoning", "extra-digit")).status).toBe("failed");
        suffix = " ".repeat(1024) + "0";
        expect((await run("reasoning", "late-digit")).status).toBe("failed");
        suffix = " ".repeat(1024);
        expect((await run("reasoning", "only-space")).status).toBe("succeeded");
    }));

test("reasoning probe requires the complete numeric answer", () =>
    withAiTestStore(async (store) => {
        let answer = "";
        const run = await setup(store, () => sseResponse([sseContent(answer), SSE_DONE]), undefined, true);
        for (answer of ["15070", "11507", "-1507", "1507.1", "1507"]) {
            const result = await run("reasoning", "answer-" + answer);
            expect(result.status).toBe(answer === "1507" ? "succeeded" : "failed");
        }
    }));


test("incomplete Responses probe charges reported tokens without passing validation", () =>
    withAiTestStore(async (store) => {
        const run = await setup(store, () => sseResponse([
            'data: {"type":"response.incomplete","response":{"usage":{"input_tokens":18,"output_tokens":7}}}\n\n',
        ]), "openai_responses");
        const result = await run("nativeWebSearch", "partial");
        expect(result.status).toBe("failed");
        expect(result.reason).toContain("不完整");
        expect(result.attempts[0]).toMatchObject({ inputTokens: 18, outputTokens: 7 });
    }));

test("probe keeps truncated SSE and gateway failures unresolved without replay", () =>
    withAiTestStore(async (store) => {
        let calls = 0;
        const run = await setup(store, () => {
            calls++;
            if (calls === 1) return sseResponse([sseContent("OK")]);
            if (calls === 2) return new Response(new ReadableStream({
                start(controller) { controller.enqueue(new TextEncoder().encode(sseContent("OK"))); },
                pull(controller) { controller.error(new Error("lost connection")); },
            }), { headers: { "content-type": "text/event-stream" } });
            return new Response(null, { status: 502 });
        });
        for (const key of ["eof", "disconnect", "gateway"]) {
            const result = await run("chat", key);
            expect(result.status).toBe("unknown");
            expect(result.attempts[0].status).toBe("unknown");
            expect((await run("chat", key)).taskId).toBe(result.taskId);
        }
        expect(calls).toBe(3);
    }));

test("image probes use studio sizes and original limits, and only settle definitive refusals", () =>
    withAiTestStore(async (store) => {
        const png = await sharp({
            create: { width: 1024, height: 1024, channels: 3, background: "#2379ab" },
        }).png({ compressionLevel: 0 }).toBuffer();
        let status: number | "declined" = 200;
        let request: unknown;
        const run = await setup(store, (_url, init) => {
            if (typeof init?.body !== "string") throw new Error("expected JSON image request");
            request = JSON.parse(init.body);
            if (status === 200) return openaiImageResponse(1, png.toString("base64"));
            if (status === 202) return Response.json({ task_id: "queued", status: "pending" });
            if (status === "declined") return Response.json({
                status: "failed", jobId: "declined", usageMetadata: { promptTokenCount: 18, candidatesTokenCount: 7 },
            });
            return new Response(null, { status });
        });
        const success = await run("imageGeneration", "original");
        expect(request).toMatchObject({ size: "1024x1024", n: 1 });
        expect(success.status).toBe("succeeded");
        for (status of [401, 403, 429]) {
            const result = await run("imageGeneration", "reject-" + status);
            expect(result.status).toBe("failed");
            expect(result.attempts[0]).toMatchObject({ status: "settled", images: 0 });
        }
        status = "declined";
        const declined = await run("imageGeneration", "declined");
        expect(declined.attempts[0]).toMatchObject({
            status: "settled", images: 0, inputTokens: 18, outputTokens: 7,
        });
        status = 202;
        const pending = await run("imageGeneration", "pending");
        expect(pending.attempts[0]).toMatchObject({ status: "unknown", upstreamId: "queued" });
    }));
