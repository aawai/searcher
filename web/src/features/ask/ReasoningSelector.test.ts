import { readFile } from "node:fs/promises";
import { test } from "vitest";
import { assertEquals, assertMatch, assertStringIncludes } from "@std/assert";
import ReactDOMServer from "react-dom/server";
import { createElement } from "react";
import {
    ReasoningSelector,
    resolveEffectiveReasoningLevel,
} from "./ReasoningSelector.tsx";
import type { AiModelDto } from "@shared/ai/types.ts";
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

test("ReasoningSelector: resolves effort with capability, user preference, model default, and deepest-level labels", () => {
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

test("ReasoningSelector: desktop hides popover duplicate while mobile narrow breakpoint keeps it visible", async () => {
    const html = ReactDOMServer.renderToString(
        createElement(ReasoningSelector, {
            model: makeModel(true, ["low", "medium", "high"]),
            value: "medium",
            onChange: () => {},
            className: "ask-composer__popover-reasoning",
        }),
    );
    assertStringIncludes(
        html,
        'class="ask-composer__section ask-composer__popover-reasoning"',
    );
    assertStringIncludes(html, "推理强度");

    const composerSource = await readFile(
        new URL("./SearcherComposer.tsx", import.meta.url), "utf8");
    assertStringIncludes(composerSource, "<ReasoningSelector");
    assertStringIncludes(composerSource, "ask-composer__popover-reasoning");

    const css = await readFile(
        new URL("./ask-workspace.css", import.meta.url), "utf8");
    // Desktop hides duplicate popover ReasoningSelector by default
    assertMatch(
        css,
        /\.ask-composer__section\.ask-composer__popover-reasoning\s*\{[^}]*display:\s*none;/,
    );
    // Same @media (max-width: 520px) breakpoint hides toolbar trigger and shows popover ReasoningSelector
    const narrowBlockMatch = css.match(
        /@media\s*\(max-width:\s*520px\)\s*\{([\s\S]*)\}\s*$/,
    );
    assertEquals(narrowBlockMatch !== null, true);
    const narrowBlock = narrowBlockMatch![1];
    assertMatch(
        narrowBlock,
        /\.ask-composer-surface\s+\.ask-composer__reasoning-trigger\s*\{[^}]*display:\s*none;/,
    );
    assertMatch(
        narrowBlock,
        /\.ask-composer__section\.ask-composer__popover-reasoning\s*\{[^}]*display:\s*flex;/,
    );
});

test("ReasoningSelector: hides control and clears level when effective reasoning capability is false", () => {
    const blocked: AiModelDto = {
        ...makeModel(true, ["low", "high"], "high"),
        capabilityStates: {
            chat: { declared: true, effective: true, automatic: true, status: "passed" },
            reasoning: { declared: true, effective: false, automatic: false, status: "failed" },
            vision: { declared: false, effective: false, automatic: false, status: "unverified" },
            tools: { declared: false, effective: false, automatic: false, status: "unverified" },
            nativeWebSearch: { declared: false, effective: false, automatic: false, status: "unverified" },
            imageGeneration: { declared: false, effective: false, automatic: false, status: "unverified" },
            imageEditing: { declared: false, effective: false, automatic: false, status: "unverified" },
        },
    };
    assertEquals(resolveEffectiveReasoningLevel(blocked, "high", "low"), undefined);
    const html = ReactDOMServer.renderToString(
        createElement(ReasoningSelector, {
            model: blocked,
            value: "high",
            onChange: () => {},
        }),
    );
    assertEquals(html, "");
});
