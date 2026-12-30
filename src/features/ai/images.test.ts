import { expect, test, vi } from "vitest";
import { assertEquals } from "@std/assert";
import sharp from "sharp";
import { buildLogoPrompt, readResponseBytes } from "./images.ts";
import { AiService } from "./service.ts";
import { CostConfirmationRequired, withCostRequest } from "./cost-consent.ts";
import type { GenerateLogoRequest } from "./logo-service.ts";

async function generate(service: AiService, input: GenerateLogoRequest) {
    const request = { requestKey: crypto.randomUUID(), ...input };
    const send = (token?: string) => withCostRequest({ path: "/api/ai/logo-candidates", token }, () =>
        service.generateLogo(user, request));
    try {
        return await send();
    } catch (error) {
        if (!(error instanceof CostConfirmationRequired)) throw error;
        expect(error.data.eachTime).toBe(true);
        expect(error.data.images).toBe(request.count ?? 1);
        return send(error.data.token);
    }
}
import { WebAppIconService } from "../webapp-icons/service.ts";
import { withTempDir } from "../../testing/helpers.ts";
import { preferences } from "../../db/schema.ts";
import {
    geminiImageResponse,
    openaiImageResponse,
    PNG_1X1_BYTES,
    TEST_KEY,
    TEST_USER,
    createOpenAIMockFetch,
    createTestProvider,
    withAiTestStore,
    type OpenAIMockOptions,
} from "./test-helpers.ts";
import { LOGO_STYLES } from "./types.ts";

function makeSolidPng(size: number): Promise<Uint8Array> {
    return sharp({
        create: {
            width: size,
            height: size,
            channels: 4,
            background: { r: 25, g: 110, b: 230, alpha: 1 },
        },
    }).png().toBuffer().then((buf) => new Uint8Array(buf));
}

test("aborting a stalled provider body cancels the reader and never parses a partial response", async () => {
    const controller = new AbortController();
    const cancel = vi.fn();
    const response = new Response(new ReadableStream<Uint8Array>({
        start(stream) { stream.enqueue(new Uint8Array([123])); },
        cancel,
    }));
    const bytes = readResponseBytes(response, controller.signal);
    await Promise.resolve();
    controller.abort();
    await expect(bytes).rejects.toMatchObject({ name: "AbortError" });
    expect(cancel).toHaveBeenCalledOnce();
    expect(response.body?.locked).toBe(false);
});

test("logo prompt renders reference/text templates and omits blank metadata", () => {
    for (const style of LOGO_STYLES) {
        const refPrompt = buildLogoPrompt({
            siteName: "Notion",
            siteDomain: "notion.so",
            description: "Workspace notes",
            style,
            hasReference: true,
        });
        assertEquals(
            refPrompt.includes("Redesign the attached app icon"),
            true,
        );
        assertEquals(refPrompt.includes('"Notion" (notion.so)'), true);
        assertEquals(refPrompt.includes("Workspace notes"), true);
        assertEquals(refPrompt.includes("Candidate "), false);

        const textPrompt = buildLogoPrompt({
            siteName: "Searcher",
            style,
            hasReference: false,
        });
        assertEquals(
            textPrompt.includes(
                "A single production-ready square launcher app icon",
            ),
            true,
        );
        assertEquals(textPrompt.includes('"Searcher"'), true);
        assertEquals(textPrompt.includes("()"), false);
        assertEquals(textPrompt.includes("Product concept:"), false);
    }

    for (const metadata of [{}, { siteDomain: " ", description: "\n\t" }]) {
        const prompt = buildLogoPrompt({
            siteName: " Searcher ",
            style: "brand_soft3d",
            hasReference: false,
            ...metadata,
        });
        assertEquals(prompt.includes('"Searcher"'), true);
        assertEquals(prompt.includes("()"), false);
        assertEquals(prompt.includes("Product concept:"), false);
    }
});

const user = TEST_USER.id;
function withLogos(
    protocol: "gemini" | "openai",
    onRequest: NonNullable<OpenAIMockOptions["onRequest"]>,
    run: (service: AiService, base: { providerId: string; modelId: string; siteName: string }, icons: WebAppIconService) => Promise<void>,
) {
    return withAiTestStore((store) => withTempDir("logo-task-", async (dir) => {
        const icons = new WebAppIconService(dir);
        const modelId = protocol === "gemini" ? "gemini-3.1-flash-image" : "draw";
        const service = new AiService({
            store, encryptionKey: TEST_KEY, icons,
            fetchFn: createOpenAIMockFetch({
                models: ["chat-first", modelId],
                onRequest: (url, init) => url.endsWith("/models") ? null : onRequest(url, init),
            }),
        });
        try {
            const provider = await createTestProvider(service, user, {
                apiKey: "fixture-key",
                baseUrl: protocol === "gemini" ? "https://generativelanguage.googleapis.com/v1beta/openai" : "https://api.example.com/v1",
            });
            const model = (await service.listModels(user)).find((m) => m.modelId === modelId)!;
            await service.updateModel(user, model.id, {
                supportsImageGeneration: true,
                supportsImageEditing: protocol === "openai",
                imageProtocol: protocol,
            });
            if (protocol === "gemini") {
                await store.run((db) => db.insert(preferences).values({
                    userId: user,
                    aiGenerationDefaults: JSON.stringify({ iconGeneration: { defaultProtocol: "openai" } }),
                }).run());
            }
            await run(service, { providerId: provider.id, modelId, siteName: "Searcher" }, icons);
        } finally {
            await service.tasks.shutdown();
        }
    }));
}

test("Gemini protocol and editing are independent; conflicts and unsupported references never dispatch", async () => {
    const refBytes = await makeSolidPng(8);
    let callCount = 0;
    let capturedParts: Array<Record<string, unknown>> = [];
    const fetchFn: typeof fetch = (input, init) => {
        callCount++;
        const headers = new Headers(init?.headers);
        if (
            String(input) !==
                "https://generativelanguage.googleapis.com/v1beta/models/gemini-3.1-flash-image:generateContent" ||
            headers.get("x-goog-api-key") !== "fixture-key" ||
            headers.has("Authorization")
        ) {
            return Promise.resolve(
                new Response("Unsupported endpoint or credentials", {
                    status: 401,
                }),
            );
        }
        capturedParts = JSON.parse(String(init?.body)).contents[0].parts;
        return Promise.resolve(geminiImageResponse());
    };

    await withLogos("gemini", fetchFn, async (service, base, icons) => {
        const referenceIconAssetId = (await icons.saveIcon(user, refBytes)).id;
        const request = { ...base, style: "brand_soft3d", referenceIconAssetId, imageProtocol: "gemini" as const, reviewedProtocol: true };
        await expect(generate(service, request)).rejects.toMatchObject({ statusCode: 400 });
        const model = (await service.listModels(user)).find((m) => m.modelId === base.modelId)!;
        await service.updateModel(user, model.id, { supportsImageEditing: true });
        await expect(generate(service, { ...request, imageProtocol: "openai" })).rejects.toMatchObject({ statusCode: 409 });
        await expect(generate(service, { ...request, reviewedProtocol: false })).rejects.toMatchObject({ statusCode: 409 });
        expect(callCount).toBe(0);
        const result = await generate(service, request);
    assertEquals(callCount, 1);
    assertEquals(result.usedReference, true);
    assertEquals(result.images.length, 1);
    assertEquals(result.images[0].style, "brand_soft3d");
    assertEquals(
        result.images[0].dataUrl.startsWith("data:image/webp;base64,"),
        true,
    );
    assertEquals(capturedParts.length, 2);
    assertEquals("inlineData" in capturedParts[0], true);
    assertEquals("text" in capturedParts[1], true);
    });
});

test("large 1024x1024 PNG candidate is compressed to <=256px WebP", async () => {
    const largePng = await makeSolidPng(1024);
    await withLogos("openai", (url) => {
        expect(url).toBe("https://api.example.com/v1/images/generations");
        return openaiImageResponse(1, largePng.toBase64());
    }, async (service, base) => {
        const result = await generate(service, base);
    const dataUrl = result.images[0].dataUrl;
    assertEquals(dataUrl.startsWith("data:image/webp;base64,"), true);
    const meta = await sharp(Uint8Array.fromBase64(dataUrl.split(",")[1]))
        .metadata();
    assertEquals([meta.format, meta.width, meta.height], ["webp", 256, 256]);
    });
});

test("OpenAI protocol uses /images/edits with FormData when reference provided, and customPrompt passes verbatim", async () => {
    let calledUrl = "";
    let sawImageField = false;
    let sentPrompt = "";
    let calls = 0;
    await withLogos("openai", (input, init) => {
            calls++;
            calledUrl = String(input);
            const form = init?.body as FormData;
            sawImageField = form.get("image") instanceof Blob;
            sentPrompt = String(form.get("prompt"));
            return Promise.resolve(openaiImageResponse(1));
    }, async (service, base, icons) => {
        const referenceIconAssetId = (await icons.saveIcon(user, PNG_1X1_BYTES)).id;
        const request = { ...base, requestKey: "three", referenceIconAssetId, style: "crisp_flat", customPrompt: "EXACT CUSTOM PROMPT ONLY", count: 3 };
        const [result, concurrent] = await Promise.all([generate(service, request), generate(service, request)]);
        expect(concurrent).toEqual(result);
        expect(await generate(service, request)).toEqual(result);
        await expect(generate(service, { ...request, count: 2 })).rejects.toMatchObject({ statusCode: 409 });
        expect(calls).toBe(3);
        const [recent] = await service.tasks.recent(user);
        if ("redacted" in recent) throw new Error("应返回图片任务的用量");
        expect(recent.attempts.map((a) => [a.status, a.images])).toEqual([
            ["settled", 1], ["settled", 1], ["settled", 1],
        ]);
    assertEquals(calledUrl, "https://api.example.com/v1/images/edits");
    assertEquals(sawImageField, true);
    assertEquals(sentPrompt, "EXACT CUSTOM PROMPT ONLY");
    assertEquals(result.promptUsed, "EXACT CUSTOM PROMPT ONLY");
    assertEquals(result.images.length, 3);
    });
});

test("logo rejects stale templates and unreviewed variations before dispatch", async () => {
    const sent: string[] = [];
    await withLogos("openai", (_, init) => {
        sent.push(JSON.parse(String(init?.body)).prompt);
        return openaiImageResponse();
    }, async (service, base) => {
        const request = { ...base, style: "crisp_flat", count: 2 };
        const reviewedPrompts = [1, 2].map((candidateIndex) =>
            buildLogoPrompt({ ...request, candidateIndex, candidateCount: 2 }));
        for (const stale of [["old template", reviewedPrompts[1]], [reviewedPrompts[0]], [reviewedPrompts[0], "old variation"]]) {
            await expect(generate(service, { ...request, reviewedPrompts: stale })).rejects.toMatchObject({ statusCode: 409 });
        }
        expect(sent).toEqual([]);
        await generate(service, { ...request, reviewedPrompts });
        expect(sent).toEqual(reviewedPrompts);
        expect(sent[1]).toContain("Candidate 2 of 2");
    });
});

test("logo requires new consent for changed parameters and stops at the image cap", async () => {
    let calls = 0;
    await withLogos("openai", () => {
        calls++;
        return openaiImageResponse();
    }, async (service, base) => {
        const scope = "user:" + user;
        const { limits, revision } = await service.tasks.limits(scope);
        await service.tasks.setLimits(scope, { ...limits, maxImages: 1 }, revision);
        const path = "/api/ai/logo-candidates";
        const request = { ...base, count: 2, requestKey: "capped" };
        const approval = await withCostRequest({ path }, () => service.generateLogo(user, request))
            .catch((error: unknown) => {
                if (!(error instanceof CostConfirmationRequired)) throw error;
                return error.data;
            });
        if (!("token" in approval)) throw new Error("未要求逐次确认");
        expect(approval).toMatchObject({ eachTime: true, maximumCalls: 2, images: 2 });
        await expect(withCostRequest({ path, token: approval.token }, () =>
            service.generateLogo(user, { ...request, count: 1 }))).rejects.toMatchObject({ statusCode: 409 });
        expect(calls).toBe(0);
        await expect(generate(service, request)).rejects.toThrow();
        expect(calls).toBe(1);
        expect(await service.tasks.usage(user)).toMatchObject({ calls: 1, images: 1 });
    });
});

test("a corrupt logo does not count as output or release its reserved image", async () => {
    let calls = 0;
    await withLogos("openai", () => {
        calls++;
        return Response.json({ data: [{ b64_json: "AA==" }] });
    }, async (service, base) => {
        const request = { ...base, requestKey: "corrupt", count: 2 };
        await expect(generate(service, request)).rejects.toThrow();
        await expect(generate(service, request)).rejects.toThrow();
        expect(calls).toBe(1);
        expect(await service.tasks.usage(user)).toMatchObject({ images: 0, pendingImages: 1 });
    });
});

test("logo rechecks image access before each dispatch and never retries a lost response", async () => {
    let calls = 0;
    await withLogos("openai", () => {
        calls++;
        if (calls === 1) {
            vi.stubEnv("AI_ROLLOUT", "images=read");
            return openaiImageResponse();
        }
        throw new Error("lost response");
    }, async (service, base) => {
        try {
            await expect(generate(service, { ...base, count: 3 })).rejects.toThrow();
            await expect(generate(service, base)).rejects.toMatchObject({ statusCode: 403 });
            expect(calls).toBe(1);
            vi.stubEnv("AI_ROLLOUT", "images=send");
            const request = { ...base, requestKey: "lost", count: 2 };
            await expect(generate(service, request)).rejects.toThrow();
            await expect(generate(service, request)).rejects.toThrow();
            expect(calls).toBe(2);
            expect((await service.tasks.recent(user)).some((t) => t.status === "unknown")).toBe(true);
        } finally {
            vi.unstubAllEnvs();
        }
    });
});
