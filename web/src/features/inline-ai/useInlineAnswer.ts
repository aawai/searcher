import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type {
    AiGenerationDefaultsDto,
    PreferencesDto,
} from "@shared/contracts.ts";
import { chatPurposes, effectiveCapability, pickDefaultAiModel, preferredChatModel, type ModelPurpose } from "@shared/ai/capability.ts";
import type { resolveModelSwitchGenerationConfig } from "@shared/ai/reasoning.ts";
import { api } from "../../lib/api.ts";
import { errorMessage } from "../../app/state.tsx";
import { useEscapeLayer } from "../../components/ui/escape-layer-stack.tsx";
import { useAskStream } from "../ask/useAskStream.ts";
import type {
    AiCapabilitiesDto,
    AiModelDto,
    ConversationFullData,
    GenerationConfig,
    ToolsConfig,
} from "../ask/types.ts";
import {
    deriveInlineAnswer,
    type InlineAnswerView,
} from "./inline-answer.ts";
import type { AiHandoff } from "./ai-handoff.ts";
import { emitBotanicalResonance } from "../../components/wallpaper/botanical-resonance.ts";
import { subscribeAiCapabilitiesChanged, usableModels, useModelsRefreshing } from "../omnibox/useAiModels.ts";

interface AnswerSettings {
    preferred?: string;
    required?: ModelPurpose;
    models?: AiModelDto[];
    tools: AiCapabilitiesDto["tools"];
    defaults: AiGenerationDefaultsDto;
    resolveGeneration: typeof resolveModelSwitchGenerationConfig;
}

const NO_TOOLS: ToolsConfig = {
    documents: false,
    apps: false,
    webSearch: false,
};

/** The card's state and actions, shared by the home layout and the card. */
export interface InlineAnswer {
    open: boolean;
    /** null while closed. */
    view: InlineAnswerView | null;
    conversation: ConversationFullData | null;
    ask: (text: string) => Promise<void>;
    /** Stops a running answer and closes the card. */
    close: () => void;
}

/**
 * The home answer card: one question, one streamed answer. Streaming, the
 * conversation snapshot and persistence are the Ask feature's own
 * (`useAskStream`, `/api/ai/chat/stream`); the answer is an ordinary
 * conversation the expanded view opens at `/ask/:id`. Personal notes are
 * searched first through the `documents` tool.
 */
export function useInlineAnswer(
    { aiHandoff, models, active = true }: {
        aiHandoff: AiHandoff | null;
        /** Models the user can ask; the default one answers. */
        models: AiModelDto[];
        active?: boolean;
    },
): InlineAnswer {
    const [open, setOpen] = useState(false);
    const [question, setQuestion] = useState("");
    const [conversation, setConversation] = useState<
        ConversationFullData | null
    >(null);
    const [error, setError] = useState<string | null>(null);
    const [settings, setSettings] = useState<AnswerSettings | null>(null);
    const [pending, setPending] = useState<{ text: string } | null>(null);
    const generationEpochRef = useRef(0);
    const askRef = useRef<{ text: string } | null>(null);

    const preferred = settings?.preferred;
    const refreshing = useModelsRefreshing(models);
    const recipients = settings?.models ?? models;
    const model = refreshing ? null : preferred !== undefined
        ? recipients.find((candidate) => candidate.id === preferred) ?? null
        : pickDefaultAiModel(recipients);
    const hasNativeWebSearch = !!model && effectiveCapability(model, "nativeWebSearch");
    const hasTools = !!model && effectiveCapability(model, "tools");
    const toolsConfig = useMemo<ToolsConfig>(
        () =>
            settings
                ? {
                    documents: Boolean(
                        hasTools && settings.defaults.tools?.documents !== false &&
                            settings.tools.documents,
                    ),
                    apps: false,
                    webSearch: Boolean(
                        settings.defaults.tools?.webSearch &&
                            ((hasTools && settings.tools.webSearch) || hasNativeWebSearch),
                    ),
                }
                : NO_TOOLS,
        [hasTools, hasNativeWebSearch, settings],
    );
    const generationConfig = useMemo<GenerationConfig>(
        () =>
            model && settings
                ? settings.resolveGeneration({
                    targetModel: model,
                    userDefaults: settings.defaults,
                })
                : {},
        [model, settings],
    );

    const { isStreaming, stop, reset, sendChatRequest } =
        useAskStream({
            user: aiHandoff ? { id: aiHandoff.owner } : null,
            models: recipients,
            selectedModelId: model?.id ?? null,
            conversation,
            setConversation,
            setError,
            newConvHistoryEnabled: true,
            newConvSystemInstruction: null,
            toolsConfig,
            generationConfig,
            generationEpochRef,
        });

    // Share live streaming snapshots with `/ask/:id` when expanded mid-stream
    // without aborting the background request.
    const liveConversationIdRef = useRef<string | null>(null);
    const streamingNow = isStreaming || pending !== null;
    useEffect(() => {
        const currentId = conversation?.conversation.id ?? null;
        if (
            liveConversationIdRef.current &&
            liveConversationIdRef.current !== currentId
        ) {
            aiHandoff?.clearLive(liveConversationIdRef.current);
            liveConversationIdRef.current = null;
        }
        if (!aiHandoff || !conversation || !currentId) return;
        if (streamingNow) {
            liveConversationIdRef.current = currentId;
            aiHandoff.publish({
                conversation,
                isStreaming: true,
                stop,
            });
        } else if (liveConversationIdRef.current === currentId) {
            liveConversationIdRef.current = null;
            aiHandoff.publish({
                conversation,
                isStreaming: false,
            });
        }
    }, [aiHandoff, conversation, streamingNow, stop]);

    useEffect(() => () => {
        if (liveConversationIdRef.current) {
            aiHandoff?.clearLive(liveConversationIdRef.current);
            liveConversationIdRef.current = null;
        }
    }, [aiHandoff]);

    const wasStreamingRef = useRef(false);
    useEffect(() => {
        if (isStreaming && !wasStreamingRef.current) {
            emitBotanicalResonance("ai-thinking");
        } else if (!isStreaming && wasStreamingRef.current) {
            const hasAnswer = Boolean(
                conversation?.messages.some((m) => m.role === "assistant"),
            );
            if (open && !error && hasAnswer) {
                emitBotanicalResonance("ai-complete");
            }
        }
        wasStreamingRef.current = isStreaming;
    }, [isStreaming, open, error, conversation]);

    // Send once the render that applied the settings and the cleared
    // conversation has committed: the stream hook reads both through refs.
    useEffect(() => {
        if (refreshing || pending === null || pending !== askRef.current || !settings) return;
        askRef.current = null;
        setPending(null);
        if (!model || (settings.required && !effectiveCapability(model, settings.required)) ||
            (settings.defaults.tools?.webSearch && !toolsConfig.webSearch) ||
            (settings.defaults.tools?.documents && !toolsConfig.documents))
            setError("请在 AI 问答中选择支持本次请求的模型，或调整工具设置。");
        else if (aiHandoff) void sendChatRequest(pending.text, undefined, { entry: "inline" });
    }, [aiHandoff, model, pending, refreshing, settings, toolsConfig, sendChatRequest]);

    async function ask(text: string) {
        if (!aiHandoff || !models.length) return;
        const run = { text };
        askRef.current = run;
        generationEpochRef.current += 1;
        reset();
        setOpen(true);
        setQuestion(text);
        setConversation(null);
        setError(null);
        // Refresh both the intended recipient and the tool permissions per question.
        // Either can change in another window or on another device.
        setSettings(null);
        setPending(run);
        try {
            const [capabilities, preferences, { resolveModelSwitchGenerationConfig }] = await Promise.all([
                api<AiCapabilitiesDto>("/api/ai/capabilities"),
                api<PreferencesDto>("/api/preferences"),
                import("@shared/ai/reasoning.ts"),
            ]);
            if (run !== askRef.current) return;
            const defaults = preferences.aiGenerationDefaults ?? {};
            const purposes = chatPurposes({
                tools: {
                    documents: capabilities.tools.documents && defaults.tools?.documents !== false,
                    webSearch: defaults.tools?.webSearch,
                },
                reasoningEffort: defaults.default?.reasoningEffort,
            });
            setSettings({
                preferred: preferredChatModel(purposes, undefined, capabilities.defaults),
                required: purposes.find(purpose => capabilities.defaults?.[purpose] !== undefined),
                models: capabilities.models && usableModels(capabilities.models),
                tools: capabilities.tools,
                defaults,
                resolveGeneration: resolveModelSwitchGenerationConfig,
            });
        } catch (cause) {
            if (run === askRef.current) {
                askRef.current = null;
                setPending(null);
                setError(errorMessage(cause));
            }
        }
    }

    /** Closing stops a running answer; what was already written stays in Ask history. */
    function close() {
        askRef.current = null;
        generationEpochRef.current += 1;
        reset();
        setPending(null);
        setOpen(false);
    }

    // Another account, or no usable model any more: no card, no request.
    const hasModel = models.length > 0;
    useLayoutEffect(() => {
        close();
        setQuestion("");
        setConversation(null);
        setSettings(null);
        setError(null);
    }, [aiHandoff, hasModel]);

    useLayoutEffect(() => subscribeAiCapabilitiesChanged(() => {
        setSettings(null);
        if (askRef.current !== null) {
            askRef.current = null;
            setPending(null);
            setError("模型设置已变化，请重新提问。");
        }
    }), []);

    // Escape closes the card (and aborts the request) only once nothing above
    // it consumed the key: the suggestion list closes first and open menus or
    // dialogs outrank it in the shared Escape stack.
    useEscapeLayer(open && active, close);

    const view: InlineAnswerView | null = useMemo(
        () =>
            open
                ? deriveInlineAnswer({
                    question,
                    conversation,
                    isStreaming: isStreaming || pending !== null,
                    error,
                })
                : null,
        [open, question, conversation, isStreaming, pending, error],
    );

    return { open, view, conversation, ask, close };
}
