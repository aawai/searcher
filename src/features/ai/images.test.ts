import { test } from "vitest";
import { assertEquals } from "@std/assert";
import sharp from "sharp";
import { buildLogoPrompt, generateLogoCandidates } from "./images.ts";
import {
    geminiImageResponse,
    openaiImageResponse,
    PNG_1X1_BYTES,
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

test("official Gemini API accepts native endpoint, defaults to 1 image, and sends inlineData when reference provided", async () => {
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

    const result = await generateLogoCandidates({
        baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
        apiKey: "fixture-key",
        modelId: "models/gemini-3.1-flash-image",
        siteName: "Searcher",
        style: "brand_soft3d",
        imageProtocol: "gemini",
        referenceImage: { bytes: refBytes, mimeType: "image/png" },
        fetchFn,
    });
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

test("large 1024x1024 PNG candidate is compressed to <=256px WebP", async () => {
    const largePng = await makeSolidPng(1024);
    const result = await generateLogoCandidates({
        baseUrl: "https://api.example.com/v1",
        apiKey: "sk-test",
        modelId: "gpt-image-1",
        siteName: "Searcher",
        style: "brand_soft3d",
        imageProtocol: "openai",
        fetchFn: () =>
            Promise.resolve(openaiImageResponse(1, largePng.toBase64())),
    });

    const dataUrl = result.images[0].dataUrl;
    assertEquals(dataUrl.startsWith("data:image/webp;base64,"), true);
    const meta = await sharp(Uint8Array.fromBase64(dataUrl.split(",")[1]))
        .metadata();
    assertEquals([meta.format, meta.width, meta.height], ["webp", 256, 256]);
});

test("OpenAI protocol uses /images/edits with FormData when reference provided, and customPrompt passes verbatim", async () => {
    let calledUrl = "";
    let sawImageField = false;
    let sentPrompt = "";
    const result = await generateLogoCandidates({
        baseUrl: "https://api.example.com/v1",
        apiKey: "sk-test",
        modelId: "gpt-image-1",
        siteName: "Searcher",
        style: "crisp_flat",
        customPrompt: "EXACT CUSTOM PROMPT ONLY",
        count: 3,
        imageProtocol: "openai",
        referenceImage: { bytes: PNG_1X1_BYTES, mimeType: "image/png" },
        fetchFn: (input, init) => {
            calledUrl = String(input);
            const form = init?.body as FormData;
            sawImageField = form.get("image") instanceof Blob;
            sentPrompt = String(form.get("prompt"));
            return Promise.resolve(openaiImageResponse(1));
        },
    });

    assertEquals(calledUrl, "https://api.example.com/v1/images/edits");
    assertEquals(sawImageField, true);
    assertEquals(sentPrompt, "EXACT CUSTOM PROMPT ONLY");
    assertEquals(result.promptUsed, "EXACT CUSTOM PROMPT ONLY");
    assertEquals(result.images.length, 3);
});
