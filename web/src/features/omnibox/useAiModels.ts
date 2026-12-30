import { useEffect, useState, useSyncExternalStore } from "react";
import { effectiveCapability } from "@shared/ai/capability.ts";
import type { AiModelDto } from "@shared/ai/types.ts";
import { api } from "../../lib/api.ts";

/** A model the signed-in user can actually ask: enabled, visible, text-capable, and from an enabled provider. */
function isUsableModel(model: AiModelDto): boolean {
    return effectiveCapability(model, "chat");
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

// Model arrays travel through outlet and editor props. Keep them visible while
// refreshing, but never pair an old default flag with a new runtime policy.
const modelRevisions = new WeakMap<readonly AiModelDto[], number>();
let modelRevision = 0;
const getModelRevision = () => modelRevision;

function subscribeModels(listener: () => void) {
    globalThis.addEventListener(AI_MODELS_CHANGED_EVENT, listener);
    return () => globalThis.removeEventListener(AI_MODELS_CHANGED_EVENT, listener);
}

export function useModelsRefreshing(models: readonly AiModelDto[]): boolean {
    const revision = useSyncExternalStore(subscribeModels, getModelRevision, getModelRevision);
    const loadedRevision = modelRevisions.get(models);
    return loadedRevision !== undefined && loadedRevision !== revision;
}

/** Signals that AI providers or models were modified and subscribers should reload. */
export function notifyAiModelsChanged(): void {
    modelRevision++;
    globalThis.dispatchEvent(new CustomEvent(AI_MODELS_CHANGED_EVENT));
    notifyAiCapabilitiesChanged();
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
    workspaceAvailable: boolean;
    loaded: boolean;
}

/**
 * Search and writing require a chat model; the workspace also accepts image-only accounts.
 * A failed lookup or account change must not expose the previous account’s choices.
 * Refreshes only when auth/account changes or `notifyAiModelsChanged()` fires.
 */
export function useAiModelsState(
    signedIn: boolean,
    accountKey?: string,
): AiModelsState {
    const [snapshot, setSnapshot] = useState<{
        owner?: string;
        models: AiModelDto[];
        workspaceAvailable: boolean;
    }>();
    const revision = useSyncExternalStore(subscribeModels, getModelRevision, getModelRevision);

    useEffect(() => {
        if (!signedIn) {
            setSnapshot(undefined);
            return;
        }
        let alive = true;
        api<AiModelDto[]>("/api/ai/models")
            .then((all) => {
                if (alive) {
                    const models = usableModels(all);
                    modelRevisions.set(models, revision);
                    setSnapshot({
                        owner: accountKey,
                        models,
                        workspaceAvailable: models.length > 0 || all.some((model) =>
                            effectiveCapability(model, "imageGeneration") || effectiveCapability(model, "imageEditing")),
                    });
                }
            })
            .catch(() => {
                if (alive) {
                    setSnapshot({ owner: accountKey, models: NO_MODELS, workspaceAvailable: false });
                }
            });
        return () => {
            alive = false;
        };
    }, [signedIn, accountKey, revision]);

    const current = signedIn && snapshot?.owner === accountKey ? snapshot : undefined;
    return {
        models: current?.models ?? NO_MODELS,
        workspaceAvailable: current?.workspaceAvailable ?? false,
        loaded: !signedIn || !!current,
    };
}

export function useAiModels(
    signedIn: boolean,
    accountKey?: string,
): AiModelDto[] {
    return useAiModelsState(signedIn, accountKey).models;
}
