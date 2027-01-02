import { useLayoutEffect } from "react";
import type { AiGenerationDefaultsDto } from "@shared/contracts.ts";
import type { AiModelDto } from "@shared/ai/types.ts";
import { expect, test, vi } from "vitest";
import type { ConversationFullData } from "../features/ask/types.ts";
import { makeAiMessage } from "../features/ask/test-helpers.ts";
import { createDeferred } from "../lib/deferred.ts";
import { withMounted } from "../testing/react.ts";
import {
    useAskBranchModelSync,
    useAskGenerationState,
    type AskGenerationState,
} from "./use-ask-generation-state.ts";

function model(id: string, overrides: Partial<AiModelDto> = {}): AiModelDto {
    return {
        id,
        modelId: id,
        displayName: id,
        providerId: "p1",
        isDefault: false,
        enabled: true,
        visibleToUsers: true,
        supportsText: true,
        supportsStreaming: true,
        supportsVision: false,
        supportsTools: false,
        supportsReasoning: true,
        reasoningEfforts: ["low", "medium", "high"],
        defaultReasoningEffort: null,
        reasoningCapabilitySource: "inferred",
        isReasoningStrict: false,
        nativeWebSearchMode: "disabled",
        updatedAt: 1,
        ...overrides,
    };
}

function conversationOf(id: string, modelId: string, replyId = `${id}-a1`): ConversationFullData {
    const userMsg = makeAiMessage({ id: `${id}-u1`, role: "user", content: "hi" });
    const assistantMsg = makeAiMessage({
        id: replyId,
        role: "assistant",
        parentMessageId: userMsg.id,
        content: "hello",
        providerId: "p1",
        modelId,
        unloaded: true,
    });
    return {
        conversation: {
            id,
            title: id,
            historyEnabled: true,
            activeLeafMessageId: replyId,
            updatedAt: 1,
        },
        messages: [userMsg, assistantMsg],
    } as ConversationFullData;
}

interface Props {
    models: readonly AiModelDto[];
    userDefaults?: AiGenerationDefaultsDto;
    fixed?: string | null;
    routeId?: string;
    conversation: ConversationFullData | null;
    receiving?: boolean;
    readingLeaf?: string | null;
    readMessages: (conversationId: string, anchor: string) => Promise<ConversationFullData["messages"]>;
}

function mountHarness() {
    let state!: AskGenerationState;
    const setModelNotice = vi.fn();
    const reportModelError = vi.fn();
    function Harness(props: Props) {
        const shownConversationId = props.conversation?.conversation.id;
        state = useAskGenerationState({
            initialSelectedModelId: props.models[0]?.id ?? null,
            models: props.models,
            modelsLoaded: true,
            baseLoaded: true,
            userDefaults: props.userDefaults ?? {},
            fixed: props.fixed,
            routeId: props.routeId,
            shownConversationId,
            draftKey: 0,
            setModelNotice,
        });
        useAskBranchModelSync({
            state,
            loaded: true,
            receiving: Boolean(props.receiving),
            routeId: props.routeId,
            shownConversationId,
            conversation: props.conversation,
            readingLeaf: props.readingLeaf ?? props.conversation?.conversation.activeLeafMessageId ?? null,
            fixed: props.fixed,
            choiceError: null,
            models: props.models,
            setModelNotice,
            reportModelError,
            readMessages: props.readMessages,
        });
        useLayoutEffect(() => {});
        return null;
    }
    return { Harness, getState: () => state, setModelNotice, reportModelError };
}

test("流式生成结束后自动模式重新解析同一模型时保留用户临时参数", () =>
    withMounted(async ({ render, actFlush }) => {
        const m1 = model("m1");
        const conv = conversationOf("c1", "m1");
        const readMessages = vi.fn(async () => conv.messages.map((m) => ({ ...m, unloaded: false })));
        const h = mountHarness();

        await render(<h.Harness models={[m1]} conversation={conv} receiving={true} readMessages={readMessages} />);
        expect(h.getState().selectedModelId).toBe("m1");

        await actFlush(() => {
            h.getState().updateGenerationConfig({ temperature: 0.9, topP: 0.8, maxTokens: 2048 });
        });
        // Stream ends -> triggers async latestChatReply + transient selectedModelId = null.
        await render(<h.Harness models={[m1]} conversation={conv} receiving={false} readMessages={readMessages} />);
        await actFlush(async () => { await Promise.resolve(); });

        expect(h.getState().selectedModelId).toBe("m1");
        expect(h.getState().generationConfig).toEqual({ temperature: 0.9, topP: 0.8, maxTokens: 2048 });
    }));

test("模型目录刷新引发异步 latestChatReply 重叠时仍保留同一模型的用户临时参数", () =>
    withMounted(async ({ render, actFlush }) => {
        const m1 = model("m1");
        const conv = conversationOf("c1", "m1");
        const first = createDeferred<ConversationFullData["messages"]>();
        const second = createDeferred<ConversationFullData["messages"]>();
        let call = 0;
        const readMessages = vi.fn(() => (++call === 1 ? first.promise : second.promise));
        const h = mountHarness();

        await render(<h.Harness models={[m1]} userDefaults={{ default: { temperature: 0.2, reasoningEffort: "high" } }} conversation={conv} receiving={true} readMessages={readMessages} />);
        await actFlush(() => {
            h.getState().updateGenerationConfig({ temperature: 0.88, topP: 0.72, maxTokens: 1024 });
        });

        // First async resolution starts and transiently clears selectedModelId to null.
        await render(<h.Harness models={[m1]} userDefaults={{ default: { temperature: 0.2, reasoningEffort: "high" } }} conversation={conv} receiving={false} readMessages={readMessages} />);
        expect(h.getState().selectedModelId).toBeNull();
        expect(readMessages).toHaveBeenCalledTimes(1);

        // Catalog refreshes with cloned model object while first read is still in flight.
        const refreshedModels = [model("m1")];
        await render(<h.Harness models={refreshedModels} userDefaults={{ default: { temperature: 0.2, reasoningEffort: "high" } }} conversation={conv} receiving={false} readMessages={readMessages} />);
        expect(readMessages).toHaveBeenCalledTimes(2);

        await actFlush(async () => {
            first.resolve(conv.messages.map((m) => ({ ...m, unloaded: false })));
            second.resolve(conv.messages.map((m) => ({ ...m, unloaded: false })));
            await Promise.resolve();
        });

        expect(h.getState().selectedModelId).toBe("m1");
        expect(h.getState().generationConfig).toEqual({ temperature: 0.88, topP: 0.72, maxTokens: 1024 });
    }));

test("同模型恢复保留用户选择的模型默认推理档位，真正切换模型时才应用目标默认参数", () =>
    withMounted(async ({ render, actFlush }) => {
        const m1 = model("m1");
        const m2 = model("m2");
        const userDefaults: AiGenerationDefaultsDto = {
            default: {
                reasoningEffort: "high",
                temperature: 0.3,
            },
            models: {
                m2: { temperature: 0.6, reasoningEffort: "medium" },
            },
        };
        const conv1 = conversationOf("c1", "m1");
        const conv2 = conversationOf("c1", "m2", "c1-a2");
        const readMessages = vi.fn(async (_id: string, anchor: string) =>
            (anchor === "c1-a2" ? conv2 : conv1).messages.map((m) => ({ ...m, unloaded: false })),
        );
        const h = mountHarness();

        await render(<h.Harness models={[m1, m2]} userDefaults={userDefaults} conversation={conv1} receiving={true} readMessages={readMessages} />);
        await actFlush(() => {
            h.getState().updateGenerationConfig({ temperature: 0.77 });
            h.getState().clearReasoning();
        });
        expect(h.getState().generationConfig.reasoningEffort).toBeUndefined();

        // Same-model restore via automatic branch resolution
        await render(<h.Harness models={[m1, m2]} userDefaults={userDefaults} conversation={conv1} receiving={false} readMessages={readMessages} />);
        await actFlush(async () => { await Promise.resolve(); });
        expect(h.getState().selectedModelId).toBe("m1");
        expect(h.getState().generationConfig).toEqual({ temperature: 0.77 });

        // Same-model restore via applyDefaultModel("m1")
        await actFlush(() => { h.getState().applyDefaultModel("m1"); });
        expect(h.getState().generationConfig).toEqual({ temperature: 0.77 });

        // Genuine model switch to m2 applies m2 defaults (automatic mode keeps reasoningEffort undefined when user chose model default)
        await render(<h.Harness models={[m1, m2]} userDefaults={userDefaults} conversation={conv2} receiving={false} readMessages={readMessages} />);
        await actFlush(async () => { await Promise.resolve(); });
        expect(h.getState().selectedModelId).toBe("m2");
        expect(h.getState().generationConfig.temperature).toBe(0.6);
        expect(h.getState().generationConfig.reasoningEffort).toBeUndefined();

        // Fixed switch to m2 applies m2's saved reasoningEffort default too
        await render(<h.Harness models={[m1, m2]} userDefaults={userDefaults} fixed="m2" conversation={conv2} receiving={false} readMessages={readMessages} />);
        await actFlush(() => { h.getState().handleSelectModel("m2"); });
        expect(h.getState().generationConfig).toEqual({ temperature: 0.6, reasoningEffort: "medium" });
    }));

test("跨对话切换不继承旧对话的临时参数，路由与已加载对话不一致时不提前应用默认值", () =>
    withMounted(async ({ render, actFlush }) => {
        const m1 = model("m1");
        const m2 = model("m2");
        const userDefaults: AiGenerationDefaultsDto = {
            default: { temperature: 0.25 },
            models: {
                m1: { temperature: 0.35 },
                m2: { temperature: 0.65 },
            },
        };
        const convA = conversationOf("cA", "m1");
        const convB = conversationOf("cB", "m1");
        const readMessages = vi.fn(async (id: string) =>
            (id === "cA" ? convA : convB).messages.map((m) => ({ ...m, unloaded: false })),
        );
        const h = mountHarness();

        await render(<h.Harness models={[m1, m2]} userDefaults={userDefaults} routeId="cA" conversation={convA} receiving={false} readMessages={readMessages} />);
        await actFlush(async () => { await Promise.resolve(); });
        await actFlush(() => {
            h.getState().updateGenerationConfig({ temperature: 0.95, maxTokens: 512 });
        });
        expect(h.getState().generationConfig).toEqual({ temperature: 0.95, maxTokens: 512 });

        // Route switched to cB while convA is still mounted: must not overwrite or prematurely apply defaults.
        await actFlush(() => { h.getState().resetGenerationState(); });
        await render(<h.Harness models={[m1, m2]} userDefaults={userDefaults} routeId="cB" conversation={convA} receiving={false} readMessages={readMessages} />);
        expect(h.getState().generationConfig).toEqual({});

        // Once cB finishes loading (even on the same model m1), it applies fresh defaults instead of convA's temp params.
        await render(<h.Harness models={[m1, m2]} userDefaults={userDefaults} routeId="cB" conversation={convB} receiving={false} readMessages={readMessages} />);
        await actFlush(async () => { await Promise.resolve(); });
        expect(h.getState().selectedModelId).toBe("m1");
        expect(h.getState().generationConfig).toEqual({ temperature: 0.35 });
    }));
