import { assertEquals } from "@std/assert";
import { resolveEffectiveReasoningLevel } from "./ReasoningSelector.tsx";
import type { AiModelDto } from "../../../../src/features/ai/types.ts";
import { REASONING_EFFORT_LABELS } from "./types.ts";

type Effort = "none" | "auto" | "low" | "medium" | "high" | "xhigh" | "max";

function makeModel(
    supportsReasoning: boolean,
    reasoningEfforts: Effort[] = [],
    defaultReasoningEffort: Effort | null = null,
): AiModelDto {
    return {
        id: "m-1",
        providerId: "p-1",
        modelId: "test-model",
        displayName: "Test Model",
        enabled: true,
        visibleToUsers: true,
        isDefault: false,
        supportsText: true,
        supportsVision: false,
        supportsTools: false,
        supportsStreaming: true,
        metadataJson: null,
        updatedAt: 1000,
        supportsReasoning,
        reasoningEfforts,
        defaultReasoningEffort,
        reasoningCapabilitySource: "provider",
    };
}

Deno.test("ReasoningSelector: resolves effort with capability, user preference, model default, and deepest-level labels", () => {
    const cases: Array<
        [AiModelDto, Effort, Effort | undefined, Effort | undefined]
    > = [
        [makeModel(false), "high", "medium", undefined],
        [makeModel(true, ["low", "medium", "high"]), "high", "low", "high"],
        [makeModel(true, ["low", "medium"]), "xhigh", "medium", "medium"],
        [makeModel(true, ["low", "medium"], "low"), "xhigh", "high", "low"],
        [makeModel(true, ["low"], null), "xhigh", "high", undefined],
        [makeModel(true, ["xhigh", "max"]), "xhigh", undefined, "xhigh"],
        [makeModel(true, ["xhigh", "max"]), "max", undefined, "max"],
    ];
    for (const [model, choice, pref, expected] of cases) {
        assertEquals(
            resolveEffectiveReasoningLevel(model, choice, pref),
            expected,
        );
    }
    assertEquals(REASONING_EFFORT_LABELS.xhigh, "极高");
    assertEquals(REASONING_EFFORT_LABELS.max, "最高");
});
