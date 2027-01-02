import type { AiGenerationDefaultsDto } from "@shared/contracts.ts";
import { effectiveCapability } from "@shared/ai/capability.ts";
import { resolveModelSwitchGenerationConfig } from "@shared/ai/reasoning.ts";
import type { AiModelDto } from "@shared/ai/types.ts";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import {
    latestChatReply,
    resolveConversationModelFallback,
    type ConversationModelResolution,
} from "./ask-model-fallback.ts";
import type { ConversationFullData, GenerationConfig } from "../features/ask/types.ts";
import { readConversation } from "../features/ask/useConversationView.ts";
import { errorMessage } from "./state.tsx";

export interface BranchModelState {
    id: string;
    leaf?: string | null;
    resolution: ConversationModelResolution;
}

export interface AskGenerationState {
    selectedModelId: string | null;
    setSelectedModelId: React.Dispatch<React.SetStateAction<string | null>>;
    selectedModel: AiModelDto | null;
    branchModel: BranchModelState | undefined;
    setBranchModel: React.Dispatch<React.SetStateAction<BranchModelState | undefined>>;
    generationConfig: GenerationConfig;
    setGenerationConfig: React.Dispatch<React.SetStateAction<GenerationConfig>>;
    defaultsAppliedRef: React.MutableRefObject<boolean>;
    userEditedConfigRef: React.MutableRefObject<boolean>;
    lastResolvedModelIdRef: React.MutableRefObject<string | null>;
    pendingSwitchNoticeRef: React.MutableRefObject<{ modelId: string; message: string } | null>;
    resetGenerationState: () => void;
    resolveGenerationForModel: (
        targetModel: AiModelDto,
        currentConfig: GenerationConfig | undefined,
        automatic: boolean,
        defaultsOverride?: AiGenerationDefaultsDto,
    ) => GenerationConfig;
    reconcileCurrentModelGeneration: (activeModel: AiModelDto) => void;
    handleSelectModel: (newModelId: string, options?: { automatic?: boolean }) => void;
    applyDefaultModel: (id: string | null) => void;
    updateGenerationConfig: (config: GenerationConfig) => void;
    clearReasoning: () => void;
    resetModelDefaults: (targetModel: AiModelDto, defaults: AiGenerationDefaultsDto) => void;
}

export function useAskGenerationState(params: {
    initialSelectedModelId: string | null;
    models: readonly AiModelDto[];
    modelsLoaded: boolean;
    baseLoaded: boolean;
    userDefaults: AiGenerationDefaultsDto;
    fixed: string | null | undefined;
    routeId?: string;
    shownConversationId?: string;
    draftKey: number;
    setModelNotice: (message: string | null) => void;
}): AskGenerationState {
    const {
        initialSelectedModelId,
        models,
        modelsLoaded,
        baseLoaded,
        userDefaults,
        fixed,
        routeId,
        shownConversationId,
        draftKey,
        setModelNotice,
    } = params;

    const [selectedModelId, setSelectedModelId] = useState<string | null>(
        initialSelectedModelId,
    );
    // Automatic matching inside a conversation must stay with the last chat provider.
    const [branchModel, setBranchModel] = useState<BranchModelState | undefined>();
    const [generationConfig, setGenerationConfig] = useState<GenerationConfig>({});
    const defaultsAppliedRef = useRef(false);
    const userEditedConfigRef = useRef(false);
    // Tracks the last concrete resolved model across transient loading clears (setSelectedModelId(null)).
    const lastResolvedModelIdRef = useRef<string | null>(initialSelectedModelId);
    const pendingSwitchNoticeRef = useRef<{ modelId: string; message: string } | null>(null);

    const selectedModel = models.find((m) => m.id === selectedModelId) ?? null;

    function resetGenerationState() {
        userEditedConfigRef.current = false;
        defaultsAppliedRef.current = false;
        lastResolvedModelIdRef.current = null;
        pendingSwitchNoticeRef.current = null;
        setGenerationConfig({});
    }

    function resolveGenerationForModel(
        targetModel: AiModelDto,
        currentConfig: GenerationConfig | undefined,
        automatic: boolean,
        defaultsOverride: AiGenerationDefaultsDto = userDefaults,
    ): GenerationConfig {
        const next = resolveModelSwitchGenerationConfig({
            targetModel,
            currentConfig,
            userDefaults: defaultsOverride,
        });
        if (automatic) {
            const currentEffort = currentConfig?.reasoningEffort;
            next.reasoningEffort =
                currentEffort &&
                effectiveCapability(targetModel, "reasoning") &&
                targetModel.reasoningEfforts.includes(currentEffort)
                    ? currentEffort
                    : undefined;
        }
        return next;
    }

    function reconcileCurrentModelGeneration(activeModel: AiModelDto) {
        setGenerationConfig((previous) => {
            let next = previous;
            if (
                previous.reasoningEffort &&
                (!effectiveCapability(activeModel, "reasoning") ||
                    !activeModel.reasoningEfforts.includes(previous.reasoningEffort))
            ) {
                next = { ...next, reasoningEffort: undefined };
            }
            if (
                activeModel.isReasoningStrict &&
                (next.temperature !== undefined || next.topP !== undefined)
            ) {
                next = { ...next, temperature: undefined, topP: undefined };
            }
            return next;
        });
    }

    function handleSelectModel(
        newModelId: string,
        options?: { automatic?: boolean },
    ) {
        lastResolvedModelIdRef.current = newModelId;
        setSelectedModelId(newModelId);
        if (!options?.automatic && pendingSwitchNoticeRef.current?.modelId === newModelId) {
            setModelNotice(pendingSwitchNoticeRef.current.message);
            pendingSwitchNoticeRef.current = null;
        } else {
            if (!options?.automatic) pendingSwitchNoticeRef.current = null;
            setModelNotice(null);
        }
        const newModel = models.find((m) => m.id === newModelId);
        if (!newModel) return;
        if (baseLoaded) defaultsAppliedRef.current = true;
        setGenerationConfig((currentConfig) =>
            resolveGenerationForModel(newModel, currentConfig, Boolean(options?.automatic)),
        );
    }

    function applyDefaultModel(id: string | null) {
        if (!id) {
            lastResolvedModelIdRef.current = null;
            setSelectedModelId(null);
            if (models.length) setModelNotice("默认模型不可用，请重新选择。");
            return;
        }
        if (id === lastResolvedModelIdRef.current && defaultsAppliedRef.current) {
            setSelectedModelId(id);
            setModelNotice(null);
            const activeModel = models.find((m) => m.id === id);
            if (activeModel) reconcileCurrentModelGeneration(activeModel);
            return;
        }
        handleSelectModel(id, { automatic: true });
    }

    function updateGenerationConfig(config: GenerationConfig) {
        userEditedConfigRef.current = true;
        setGenerationConfig(config);
    }

    function clearReasoning() {
        userEditedConfigRef.current = true;
        setGenerationConfig(({ reasoningEffort: _reasoningEffort, ...rest }) => rest);
    }

    function resetModelDefaults(targetModel: AiModelDto, defaults: AiGenerationDefaultsDto) {
        setGenerationConfig(
            resolveGenerationForModel(targetModel, undefined, fixed == null, defaults),
        );
    }

    // Revocation never implicitly authorizes a new recipient.
    useEffect(() => {
        if (
            !modelsLoaded ||
            !selectedModelId ||
            models.some((m) => m.id === selectedModelId)
        )
            return;
        lastResolvedModelIdRef.current = null;
        setSelectedModelId(null);
        setModelNotice("所选模型不可用，请重新选择。");
    }, [modelsLoaded, models, selectedModelId, setModelNotice]);

    // Apply saved generation defaults once preferences finish loading.
    useEffect(() => {
        if (
            !baseLoaded ||
            !modelsLoaded ||
            defaultsAppliedRef.current ||
            (routeId && routeId !== shownConversationId)
        ) return;
        const activeModel = models.find((item) => item.id === selectedModelId);
        if (!activeModel) return;
        lastResolvedModelIdRef.current = activeModel.id;
        defaultsAppliedRef.current = true;
        if (userEditedConfigRef.current) return;
        const nextConfig = resolveGenerationForModel(activeModel, undefined, fixed == null);
        setGenerationConfig((previous) =>
            previous.temperature === nextConfig.temperature &&
            previous.topP === nextConfig.topP &&
            previous.maxTokens === nextConfig.maxTokens &&
            previous.reasoningEffort === nextConfig.reasoningEffort
                ? previous
                : nextConfig,
        );
    }, [baseLoaded, modelsLoaded, models, selectedModelId, userDefaults, fixed, draftKey, routeId, shownConversationId]);

    return {
        selectedModelId,
        setSelectedModelId,
        selectedModel,
        branchModel,
        setBranchModel,
        generationConfig,
        setGenerationConfig,
        defaultsAppliedRef,
        userEditedConfigRef,
        lastResolvedModelIdRef,
        pendingSwitchNoticeRef,
        resetGenerationState,
        resolveGenerationForModel,
        reconcileCurrentModelGeneration,
        handleSelectModel,
        applyDefaultModel,
        updateGenerationConfig,
        clearReasoning,
        resetModelDefaults,
    };
}

export function useAskBranchModelSync(params: {
    state: AskGenerationState;
    loaded: boolean;
    receiving: boolean;
    routeId?: string;
    shownConversationId?: string;
    conversation: ConversationFullData | null;
    readingLeaf: string | null | undefined;
    fixed: string | null | undefined;
    choiceError: string | null;
    models: readonly AiModelDto[];
    setModelNotice: (message: string | null) => void;
    reportModelError: (message: string | null) => void;
    readMessages?: (conversationId: string, anchor: string) => Promise<ConversationFullData["messages"]>;
}) {
    const {
        state,
        loaded,
        receiving,
        routeId,
        shownConversationId,
        conversation,
        readingLeaf,
        fixed,
        choiceError,
        models,
        setModelNotice,
        reportModelError,
        readMessages = async (conversationId, anchor) => (await readConversation(conversationId, anchor)).messages,
    } = params;

    useEffect(() => {
        if (choiceError) state.pendingSwitchNoticeRef.current = null;
    }, [choiceError, state.pendingSwitchNoticeRef]);

    // The displayed window may be anchored far from the sending branch.
    // Resolve only on a branch change, never on each streamed text update.
    useLayoutEffect(() => {
        if (!loaded || receiving || (routeId && routeId !== shownConversationId)) return;
        state.setBranchModel(undefined);
        reportModelError(null);
        if (fixed != null) {
            const fixedModel = models.find((item) => item.id === fixed);
            if (fixedModel) {
                if (
                    fixed !== state.lastResolvedModelIdRef.current ||
                    !state.defaultsAppliedRef.current ||
                    state.pendingSwitchNoticeRef.current?.modelId === fixed
                ) {
                    state.handleSelectModel(fixed);
                } else {
                    state.setSelectedModelId(fixed);
                    state.reconcileCurrentModelGeneration(fixedModel);
                }
            } else {
                state.lastResolvedModelIdRef.current = null;
                state.setSelectedModelId(null);
                setModelNotice("固定的模型不可用，请重新选择或恢复自动。");
            }
            return;
        }
        state.pendingSwitchNoticeRef.current = null;
        if (!conversation || !shownConversationId) return;
        let current = true;
        // Clear only the displayed selection while loading; keep lastResolvedModelIdRef intact
        // so overlapping re-runs (e.g. model catalog refresh) still recognize the same model.
        state.setSelectedModelId(null);
        void latestChatReply(
            conversation.messages,
            readingLeaf,
            (anchor) => readMessages(shownConversationId, anchor),
        ).then((activeMessage) => {
            if (!current) return;
            const resolution = resolveConversationModelFallback({ models, activeMessage });
            state.setBranchModel({ id: shownConversationId, leaf: readingLeaf, resolution });
            const resolvedModel = resolution.modelId
                ? models.find((item) => item.id === resolution.modelId)
                : undefined;
            const modelChanged = resolution.modelId !== state.lastResolvedModelIdRef.current;
            if (resolution.modelId) {
                if (modelChanged || !state.defaultsAppliedRef.current) {
                    state.handleSelectModel(resolution.modelId, { automatic: true });
                } else {
                    state.setSelectedModelId(resolution.modelId);
                    if (resolvedModel) state.reconcileCurrentModelGeneration(resolvedModel);
                }
            } else if (resolution.modelPinned) {
                state.lastResolvedModelIdRef.current = null;
            }
            if (resolution.fallbackNotice !== null || modelChanged) {
                setModelNotice(resolution.fallbackNotice);
            }
        }, (error) => {
            if (current) reportModelError(errorMessage(error));
        });
        return () => { current = false; };
    }, [loaded, shownConversationId, readingLeaf, receiving, routeId, fixed, models]);
}
