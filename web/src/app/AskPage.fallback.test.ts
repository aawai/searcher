import { test } from "vitest";
import { assertEquals, assertStringIncludes } from "@std/assert";
import type { AiModelDto } from "@shared/ai/types.ts";
import { makeAiMessage } from "../features/ask/test-helpers.ts";
import { latestChatReply, planUserModelSwitch, resolveConversationModelFallback } from "./ask-model-fallback.ts";

const MODELS = [
    {
        id: "m-1",
        providerId: "p-1",
        modelId: "alpha",
        displayName: "Alpha",
        isDefault: false,
    },
    {
        id: "m-2",
        providerId: "p-2",
        modelId: "beta-default",
        displayName: "Beta Default",
        isDefault: true,
    },
];

test("resolveConversationModelFallback keeps saved model when still available", () => {
    const result = resolveConversationModelFallback({
        models: MODELS,
        activeMessage: { providerId: "p-1", modelId: "alpha" },
    });
    assertEquals(result, {
        modelId: "m-1",
        modelPinned: false,
        lockedProviderId: "p-1",
        fallbackNotice: null,
    });
});

test("resolveConversationModelFallback does not send to the default provider when saved model is offline", () => {
    const result = resolveConversationModelFallback({
        models: MODELS,
        activeMessage: { providerId: "p-old", modelId: "offline-model" },
    });
    assertEquals(result.modelId, null);
    assertStringIncludes(result.fallbackNotice ?? "", "请选择");
});

test("resolveConversationModelFallback does not select the only remaining model", () => {
    const result = resolveConversationModelFallback({
        models: [
            {
                id: "m-only",
                providerId: "p-1",
                modelId: "solo",
                displayName: "Solo Model",
                isDefault: false,
            },
        ],
        activeMessage: { providerId: "p-old", modelId: "offline-model" },
    });
    assertEquals(result.modelId, null);
    assertStringIncludes(result.fallbackNotice ?? "", "请选择");
});

test("resolveConversationModelFallback returns null without notice when zero models exist or message has no saved model", () => {
    assertEquals(
        resolveConversationModelFallback({
            models: [],
            activeMessage: { providerId: "p-old", modelId: "offline-model" },
        }),
        { modelId: null, modelPinned: true, lockedProviderId: null, fallbackNotice: null },
    );
    assertEquals(
        resolveConversationModelFallback({
            models: MODELS,
            activeMessage: { providerId: null, modelId: null },
        }),
        { modelId: null, modelPinned: false, lockedProviderId: null, fallbackNotice: null },
    );
});

for (const unloaded of [false, true]) {
    test("restores the chat ancestor of an image, not another branch (paged=" + unloaded + ")", async () => {
        const chat = makeAiMessage({ id: "chat", role: "assistant", providerId: "p-1", modelId: "alpha" });
        const image = makeAiMessage({
            id: "image", role: "assistant", parentMessageId: chat.id,
            providerId: "p-image", modelId: "paint",
            parts: [{ type: "image-result", imageId: "image", sourceId: null,
                prompt: "paint", modelPk: "image", modelId: "paint", providerName: "Paint",
                size: "1x1", assetId: "asset", mimeType: "image/png", position: 0,
                taskId: "task", bytes: 1 }],
        });
        const messages = [chat, image,
            makeAiMessage({ id: "question", role: "user", parentMessageId: image.id }),
            makeAiMessage({ id: "other", role: "assistant", providerId: "p-2", modelId: "beta-default" }),
        ];
        const anchors: string[] = [];
        const activeMessage = await latestChatReply(
            unloaded ? messages.map(m => ({ ...m, unloaded, parts: undefined })) : messages,
            "question", async anchor => { anchors.push(anchor); return messages; },
        );
        assertEquals(anchors, unloaded ? ["image"] : []);
        assertEquals(resolveConversationModelFallback({ models: MODELS, activeMessage }).modelId, "m-1");
        for (const type of ["image-pending", "image-failed"] as const) {
            const staged = { ...image, parts: [{ type, taskId: "task", position: 1, prompt: "画", size: "auto" }] };
            assertEquals(await latestChatReply([chat, staged], staged.id, async () => []), chat);
        }
        const deleted = { ...image, parts: [{ type: "image-deleted" as const }] };
        assertEquals(await latestChatReply([chat, deleted], deleted.id, async () => []), chat);
        const text = { ...image, content: "图片已删除", parts: [] };
        assertEquals(await latestChatReply([chat, text], text.id, async () => []), text);
        assertEquals(await latestChatReply([{ ...image, parentMessageId: null }], "image", async () => []), undefined);
    });
}

function makeSwitchModel(overrides: Partial<AiModelDto>): AiModelDto {
    return {
        id: "m",
        providerId: "p",
        modelId: "model",
        displayName: "Model",
        enabled: true,
        visibleToUsers: true,
        isDefault: false,
        supportsText: true,
        supportsVision: false,
        supportsTools: false,
        supportsStreaming: true,
        supportsReasoning: false,
        reasoningEfforts: [],
        defaultReasoningEffort: null,
        reasoningCapabilitySource: "unknown",
        isReasoningStrict: false,
        nativeWebSearchMode: "disabled",
        updatedAt: 1,
        ...overrides,
    };
}

test("planUserModelSwitch reconciles incompatible tools, preserves external webSearch, and reports notice", () => {
    const plain = makeSwitchModel({ id: "plain", displayName: "Plain" });
    const withExt = planUserModelSwitch({
        targetModel: plain,
        currentInteraction: { modelPk: "prev", tools: { documents: true, webSearch: true } },
        currentTools: { documents: true, webSearch: true },
        currentGenerationConfig: { reasoningEffort: "high" },
        externalWebSearch: true,
    });
    assertEquals(withExt.nextInteraction, { modelPk: "plain", tools: { webSearch: true } });
    assertStringIncludes(withExt.switchNotice ?? "", "文档检索、推理");

    const withoutExt = planUserModelSwitch({
        targetModel: plain,
        currentInteraction: { modelPk: "prev", tools: { documents: true, webSearch: true } },
        currentTools: { documents: true, webSearch: true },
        currentGenerationConfig: {},
        externalWebSearch: false,
    });
    assertEquals(withoutExt.nextInteraction, { modelPk: "plain" });
    assertStringIncludes(withoutExt.switchNotice ?? "", "文档检索、联网搜索");

    const gemini = makeSwitchModel({
        id: "gem",
        displayName: "Gemini",
        supportsTools: true,
        nativeWebSearchMode: "gemini_native",
    });
    const gemPlan = planUserModelSwitch({
        targetModel: gemini,
        currentInteraction: { modelPk: "prev", tools: { documents: true, webSearch: true } },
        currentTools: { documents: true, webSearch: true },
        currentGenerationConfig: {},
        externalWebSearch: false,
    });
    assertEquals(gemPlan.nextInteraction, { modelPk: "gem", tools: { documents: true } });
    assertStringIncludes(gemPlan.switchNotice ?? "", "联网搜索");

    const compatible = planUserModelSwitch({
        targetModel: makeSwitchModel({ id: "full", displayName: "Full", supportsTools: true, supportsReasoning: true, reasoningEfforts: ["high"] }),
        currentInteraction: { modelPk: "prev", tools: { documents: true } },
        currentTools: { documents: true },
        currentGenerationConfig: { reasoningEffort: "high" },
        externalWebSearch: true,
    });
    assertEquals(compatible.nextInteraction, { modelPk: "full", tools: { documents: true } });
    assertEquals(compatible.switchNotice, null);
});
