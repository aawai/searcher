import { useEffect, useState } from "react";
import type { AiModelDto } from "@shared/ai/types.ts";
import { api } from "../../lib/api.ts";

/** A model the signed-in user can actually ask: enabled, visible, text-capable, and from an enabled provider. */
function isUsableModel(model: AiModelDto): boolean {
    return model.enabled &&
        model.visibleToUsers &&
        model.supportsText &&
        model.providerEnabled !== false;
}

export function usableModels(models: readonly AiModelDto[]): AiModelDto[] {
    return models.filter(isUsableModel);
}

export function hasUsableModel(models: readonly AiModelDto[]): boolean {
    return models.some(isUsableModel);
}

const NO_MODELS: AiModelDto[] = [];
const AI_MODELS_CHANGED_EVENT = "searcher:ai-models-changed";
const AI_CAPABILITIES_CHANGED_EVENT = "searcher:ai-capabilities-changed";

/** Signals that AI providers or models were modified and subscribers should reload. */
export function notifyAiModelsChanged(): void {
    globalThis.dispatchEvent(new CustomEvent(AI_MODELS_CHANGED_EVENT));
}

/** Signals that AI runtime capabilities (e.g. web search settings) changed. */
export function notifyAiCapabilitiesChanged(): void {
    globalThis.dispatchEvent(new CustomEvent(AI_CAPABILITIES_CHANGED_EVENT));
}

/** Subscribes to AI runtime capabilities change notifications. */
export function subscribeAiCapabilitiesChanged(
    listener: () => void,
): () => void {
    globalThis.addEventListener(AI_CAPABILITIES_CHANGED_EVENT, listener);
    return () =>
        globalThis.removeEventListener(AI_CAPABILITIES_CHANGED_EVENT, listener);
}

export interface AiModelsState {
    models: AiModelDto[];
    loaded: boolean;
}

/**
 * The models behind every AI entry point (问 AI row, Alt+Enter, /ai, the home
 * answer card, the top-bar link). Guests and accounts without a usable model
 * get none, so none of those entry points exist; a failed lookup hides them.
 * Refreshes only when auth/account changes or `notifyAiModelsChanged()` fires.
 */
export function useAiModelsState(
    signedIn: boolean,
    accountKey?: string,
): AiModelsState {
    const [models, setModels] = useState<AiModelDto[]>(NO_MODELS);
    const [loaded, setLoaded] = useState<boolean>(!signedIn);
    const [revision, setRevision] = useState(0);

    useEffect(() => {
        if (!signedIn) return;
        const onChanged = () => setRevision((v) => v + 1);
        globalThis.addEventListener(AI_MODELS_CHANGED_EVENT, onChanged);
        return () =>
            globalThis.removeEventListener(AI_MODELS_CHANGED_EVENT, onChanged);
    }, [signedIn]);

    useEffect(() => {
        if (!signedIn) {
            setModels(NO_MODELS);
            setLoaded(true);
            return;
        }
        let alive = true;
        api<AiModelDto[]>("/api/ai/models")
            .then((all) => {
                if (alive) {
                    setModels(usableModels(all));
                    setLoaded(true);
                }
            })
            .catch(() => {
                if (alive) {
                    setModels(NO_MODELS);
                    setLoaded(true);
                }
            });
        return () => {
            alive = false;
        };
    }, [signedIn, accountKey, revision]);

    return { models, loaded };
}

export function useAiModels(
    signedIn: boolean,
    accountKey?: string,
): AiModelDto[] {
    return useAiModelsState(signedIn, accountKey).models;
}
