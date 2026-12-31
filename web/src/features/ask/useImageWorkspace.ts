import { useLayoutEffect, useMemo, useSyncExternalStore } from "react";
import type { ImageRecoveryScope, ImageRequest } from "@shared/ai/image-studio.ts";
import type { StudioDraft } from "./ImageMessage.tsx";
import { useAiScope } from "./ai-access.tsx";

export interface CreativeDraft {
    initial: StudioDraft;
    prompt: string;
    edit: boolean;
    model: string;
    sizes?: string[];
    source?: string | null;
    sourceLabel?: string;
    sourceTaskId?: string;
    file?: File;
    scope: ImageRecoveryScope;
}
export function creativeDraft(initial: StudioDraft, scope: ImageRecoveryScope): CreativeDraft {
    return {
        initial, scope, prompt: initial.prompt, edit: initial.edit, model: initial.modelPk ?? "",
        sizes: initial.items?.map(item => item.size) ?? (initial.size ? Array<string>(initial.count).fill(initial.size) : undefined),
        source: initial.sourceId, sourceLabel: initial.sourceLabel, sourceTaskId: initial.sourceTaskId,
    };
}
export interface ImageIntent {
    requestKey: string;
    payload: ImageRequest;
    created: number;
    draft: CreativeDraft;
    taskId?: string;
    blocked?: boolean;
}
interface StudioState {
    draft?: CreativeDraft;
    binding?: { file: File; scope: ImageRecoveryScope; configurationId: string; modelPk: string; sourceId: string; conversationId: string };
    preview?: string;
    pending?: ImageIntent;
    phase?: "authorizing" | "uploading" | "submitting" | "verifying";
    error?: string;
    lost?: { file: boolean; pending: boolean };
    editing: boolean;
    submitted: ReadonlySet<string>;
    dismissed: ReadonlySet<string>;
}

let nextWorkspace = 0;
interface WorkspaceStore {
    id: number;
    generation: number;
    snapshot(): StudioState;
    subscribe(notify: () => void): () => void;
    update(changes: Partial<StudioState>): void;
    handled?: string;
    opened: boolean;
    selection?: [number, number, "forward" | "backward" | "none"];
    trigger: HTMLElement | null;
    modify(patch: Partial<CreativeDraft>): void;
    replace(draft?: CreativeDraft): void;
}
function createWorkspace(): WorkspaceStore {
    let state: StudioState = { editing: false, submitted: new Set(), dismissed: new Set() };
    const listeners = new Set<() => void>();
    function update(changes: Partial<StudioState>) {
        state = { ...state, ...changes };
        listeners.forEach(notify => notify());
    }
    return {
        id: ++nextWorkspace,
        generation: 0,
        snapshot: () => state,
        subscribe(notify: () => void) {
            listeners.add(notify);
            return () => { listeners.delete(notify); };
        },
        update,
        opened: false,
        trigger: null,
        modify(patch: Partial<CreativeDraft>) {
            if (!state.draft) return;
            const draft = { ...state.draft, ...patch };
            update({ draft, binding: draft.file === state.binding?.file ? state.binding : undefined,
                error: patch.model !== undefined && state.error === draft.initial.recoveryReason ? undefined : state.error });
        },
        replace(draft?: CreativeDraft) {
            this.generation++;
            this.selection = undefined;
            update({ draft, binding: undefined, editing: !!draft, error: draft?.initial.recoveryReason });
        },
    };
}

// A single committed workspace survives changes to the composer host, including
// the first conversation URL handoff. Async completions retain only their own store.
export function useImageWorkspace(identity: string) {
    const account = useAiScope();
    const store = useMemo(createWorkspace, [account, identity]);
    const state = useSyncExternalStore(store.subscribe, store.snapshot, store.snapshot);
    const draft = state.draft;
    const file = draft?.file;
    useLayoutEffect(() => {
        if (!file) return;
        const preview = URL.createObjectURL(file);
        store.update({ preview });
        return () => {
            URL.revokeObjectURL(preview);
            store.update({ preview: undefined });
        };
    }, [file, store]);
    const dirty = !!(state.lost || state.pending || state.phase || (draft && (
        draft.prompt.trim() || file || draft.source || draft.model || draft.sizes || draft.initial.proposalId ||
        draft.initial.count !== 1 || draft.edit !== draft.initial.edit
    )));
    return useMemo(() => ({ ...state, store, dirty }), [state, store, dirty]);
}
export interface ImageWorkspace extends StudioState {
    store: WorkspaceStore;
    dirty: boolean;
}
