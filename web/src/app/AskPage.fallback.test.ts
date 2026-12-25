import { test } from "vitest";
import { assertEquals, assertStringIncludes } from "@std/assert";
import { resolveConversationModelFallback } from "./ask-model-fallback.ts";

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
        fallbackNotice: null,
    });
});

test("resolveConversationModelFallback falls back to default model with non-blocking notice when saved model is offline", () => {
    const result = resolveConversationModelFallback({
        models: MODELS,
        activeMessage: { providerId: "p-old", modelId: "offline-model" },
    });
    assertEquals(result.modelId, "m-2");
    assertStringIncludes(result.fallbackNotice ?? "", "Beta Default");
});

test("resolveConversationModelFallback falls back to first available model when no model is marked default", () => {
    const result = resolveConversationModelFallback({
        models: [{
            id: "m-only",
            providerId: "p-1",
            modelId: "solo",
            displayName: "Solo Model",
            isDefault: false,
        }],
        activeMessage: { providerId: "p-old", modelId: "offline-model" },
    });
    assertEquals(result.modelId, "m-only");
    assertStringIncludes(result.fallbackNotice ?? "", "Solo Model");
});

test("resolveConversationModelFallback returns null without notice when zero models exist or message has no saved model", () => {
    assertEquals(
        resolveConversationModelFallback({
            models: [],
            activeMessage: { providerId: "p-old", modelId: "offline-model" },
        }),
        { modelId: null, fallbackNotice: null },
    );
    assertEquals(
        resolveConversationModelFallback({
            models: MODELS,
            activeMessage: { providerId: null, modelId: null },
        }),
        { modelId: null, fallbackNotice: null },
    );
});
