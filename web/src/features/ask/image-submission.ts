import { useContext } from "react";
import { errorMessage } from "../../app/state.tsx";
import { AccountContext } from "../../app/confirmed-account.tsx";
import { useAiSubmission } from "../../lib/use-ai-submission.ts";
import { uncertainOutcome } from "./GenerationStatus.tsx";
import type { CreativeDraft, ImageIntent, ImageWorkspace } from "./useImageWorkspace.ts";
import type { ImageRecoveryScope } from "@shared/ai/image-studio.ts";
import type { AiConversationDto } from "@shared/ai/types.ts";
import { isCustomImageSize, type ImageRequest, type ImageTarget } from "@shared/ai/image-studio.ts";
import type { TaskSnapshot } from "@shared/ai/tasks.ts";
import { api, ApiError, json } from "../../lib/api.ts";
import { createRandomId } from "../../lib/random-id.ts";
import { useAiPolicy } from "./ai-access.tsx";

export function imageScope({ conversation, spaceId, historyEnabled }: {
    conversation: AiConversationDto | null;
    spaceId?: string | null;
    historyEnabled: boolean;
}) {
    return {
        conversationId: conversation?.id ?? null,
        spaceId: (conversation ? conversation.spaceId : spaceId) ?? null,
        historyEnabled: conversation?.historyEnabled ?? historyEnabled,
        expectedRevision: conversation?.revision ?? 0,
        expectedBranchRevision: conversation?.branchRevision ?? 0,
        expectedActiveLeafMessageId: conversation?.activeLeafMessageId ?? null,
    };
}

export function targetLabel(target: ImageTarget) {
    return `${target.modelId} · ${target.providerName}`;
}
export function targetOwner(target: ImageTarget) {
    return target.scope === "system" ? "共享" : "个人";
}
export function selectTarget(targets: ImageTarget[] | undefined, editing: boolean, model = "") {
    if (!targets || (!model && targets.some((item) => item.invalidDefault))) return;
    return targets.find((item) => item.edit === editing &&
        (model ? item.modelPk === model : item.preferred || targets.length === 1));
}
export function supportsSize(target: ImageTarget, size: string) {
    return target.sizes.includes(size) || (target.supportsCustomSize && isCustomImageSize(size));
}

export function useAuthorizeImage() {
    const { refresh } = useAiPolicy();
    return async (payload: ImageRequest) => {
        const next = await refresh();
        if (next.state !== "ready" || next.policy.images !== "send" ||
            (Boolean(payload.spaceId) && next.policy.spaces !== "send") ||
            (payload.sourceId?.startsWith("source:") && next.policy.knowledge !== "send"))
            throw new Error("当前不能发送此图片请求。");
    };
}

export function targetsUrl(edit: boolean, space: string | null) {
    return "/api/ai/images/targets?edit=" + edit + (space ? "&spaceId=" + encodeURIComponent(space) : "");
}

export function sameScope(a: ImageRecoveryScope, b: ImageRecoveryScope, revisions = true) {
    return a.historyEnabled === b.historyEnabled && a.spaceId === b.spaceId && a.conversationId === b.conversationId &&
        (!revisions || (a.expectedRevision === b.expectedRevision && a.expectedBranchRevision === b.expectedBranchRevision &&
            a.expectedActiveLeafMessageId === b.expectedActiveLeafMessageId));
}

export function imageItems(draft: CreativeDraft, target?: ImageTarget) {
    const initial = draft.initial;
    const fallback = target?.sizes.includes("auto") ? "auto" : target?.sizes[0] ?? "auto";
    const sizes = draft.sizes ?? Array<string>(initial.count).fill(fallback);
    const items = sizes.map((size, index) => {
        if (!initial.items || draft.prompt !== initial.prompt) return { size };
        let occurrence = 0;
        for (let i = 0; i < index; i++) if (sizes[i] === size) occurrence++;
        const item = initial.items.find(entry => entry.size === size && occurrence-- === 0);
        return item?.prompt && item.prompt !== initial.prompt ? { size, prompt: item.prompt } : { size };
    });
    const valid = !!target && sizes.length > 0 && sizes.length <= 4 &&
        sizes.every(size => supportsSize(target, size) && (size === "auto") === (sizes[0] === "auto"));
    return { sizes, items, valid };
}

function message(error: unknown) {
    return error instanceof Error && !(error instanceof TypeError) ? error.message : errorMessage(error);
}

function denied(error: unknown) {
    return error instanceof ApiError && [401, 403, 404, 409, 410].includes(error.code);
}

interface SubmissionOptions {
    workspace: ImageWorkspace;
    scope: ImageRecoveryScope;
    allowed: boolean;
    epoch: number;
    catalogRevision: React.RefObject<number>;
    onVerify?: (id: string, kind: "image") => Promise<TaskSnapshot>;
    onSubmitted?: (task: TaskSnapshot, payload: ImageRequest, sourceTaskId?: string) => void;
    returned: () => void;
}

export function useImageSubmission({ workspace, scope, allowed, epoch, catalogRevision, onVerify, onSubmitted, returned }: SubmissionOptions) {
    const owner = useContext(AccountContext)?.owner;
    const authorize = useAuthorizeImage();
    const { store } = workspace;
    const signalFor = useAiSubmission(allowed ? JSON.stringify([store.id, owner, scope, epoch]) : false);

    function guard(signal: AbortSignal) {
        signal.throwIfAborted();
        if (catalogRevision.current !== epoch) throw new Error("图片模型已变化，请重新核对。");
    }

    function accept(intent: ImageIntent, task: TaskSnapshot) {
        const state = store.snapshot();
        const { draft, payload } = intent;
        const proposalId = draft.initial.proposalId;
        if (!task.taskId) throw new Error("未收到任务编号");
        const expired = task.expiresAt !== undefined && task.expiresAt <= Date.now();
        function notify() {
            if (intent.taskId || expired) return;
            if (draft.edit && draft.sourceTaskId) onSubmitted?.(task, payload, draft.sourceTaskId);
            else onSubmitted?.(task, payload);
        }
        if (expired || uncertainOutcome(task)) {
            store.update({ pending: { ...intent, taskId: task.taskId, blocked: expired },
                error: expired ? "原任务已过期。" : intent.taskId ? "已核实，仍无法确认结果。" : undefined });
            notify();
            return;
        }
        store.update({ pending: undefined, error: undefined, phase: undefined,
            submitted: proposalId ? new Set(state.submitted).add(proposalId) : state.submitted });
        if (state.draft === draft) {
            store.replace();
            if (state.editing) returned();
        }
        notify();
    }

    // Save before dispatch: even a transport abort cannot prove the server never received it.
    async function dispatch(intent: ImageIntent, signal: AbortSignal) {
        guard(signal);
        store.update({ pending: intent, phase: "submitting" });
        const { requestKey, payload } = intent;
        const task = await api<TaskSnapshot>("/api/ai/tasks", {
            ...json("POST", { requestKey, kind: payload.edit ? "image-editing" : "image-generation", payload }),
            expectedUserId: owner, signal,
        });
        signal.throwIfAborted();
        accept(intent, task);
    }

    async function submit(draft: CreativeDraft, target: ImageTarget) {
        const state = store.snapshot();
        const { items, valid } = imageItems(draft, target);
        if (!allowed || state.lost || state.phase || state.pending || !valid || target.edit !== draft.edit ||
            !sameScope(draft.scope, scope) || !draft.prompt.trim() || (draft.edit && !draft.file && !draft.source)) return;
        const signal = signalFor();
        const { file, edit } = draft;
        const payload: ImageRequest = {
            ...scope, prompt: draft.prompt.trim(), edit, count: items.length, size: items[0].size, items,
            modelPk: target.modelPk, configurationId: target.configurationId,
            sourceId: edit ? (file ? "upload" : draft.source ?? null) : null,
        };
        store.update({ draft, phase: "authorizing", error: undefined });
        try {
            await authorize(payload);
            guard(signal);
            if (state.editing && !store.snapshot().editing) return;
            if (edit && file) {
                let binding = state.binding;
                if (!binding || binding.file !== file || !sameScope(binding.scope, scope) ||
                    binding.configurationId !== target.configurationId || binding.modelPk !== target.modelPk) {
                    store.update({ phase: "uploading" });
                    const body = new FormData();
                    body.append("file", file);
                    body.append("confirmed", "true");
                    body.append("payload", JSON.stringify(payload));
                    const result = await api<{ sourceId: string; conversationId: string }>("/api/ai/images/references", {
                        method: "POST", expectedUserId: owner, signal, body,
                    });
                    signal.throwIfAborted();
                    if (!result.sourceId || !result.conversationId || (scope.conversationId && result.conversationId !== scope.conversationId))
                        throw new Error("没有收到有效的参考图绑定。");
                    binding = { ...result, file, scope, modelPk: target.modelPk, configurationId: target.configurationId };
                    store.update({ binding, phase: "authorizing" });
                    if (!store.snapshot().editing) return;
                    await authorize(payload);
                    signal.throwIfAborted();
                }
                payload.sourceId = binding.sourceId;
                payload.conversationId = binding.conversationId;
            }
            if (state.editing && !store.snapshot().editing) return;
            await dispatch({ requestKey: createRandomId(), payload, draft, created: Date.now() }, signal);
        } catch (error) {
            const { pending, phase } = store.snapshot();
            const reason = signal.aborted ? "发送条件已变化，请重新核对。" : message(error);
            if (pending) {
                const rejected = error instanceof ApiError && [400, 422, 429].includes(error.code);
                store.update({ error: error instanceof TypeError ? undefined : reason, pending: rejected ? undefined : denied(error) ? { ...pending, blocked: true } : pending });
            } else {
                store.update({ error: phase === "uploading" ? "参考图上传失败，尚未提交任务。" + reason : reason });
            }
        } finally {
            store.update({ phase: undefined });
        }
    }

    async function verify() {
        const { pending, phase } = store.snapshot();
        if (!pending || !allowed || phase) return;
        const signal = signalFor();
        store.update({ phase: "verifying", error: undefined });
        try {
            const { payload, taskId } = pending;
            if (taskId) {
                if (pending.blocked) throw new Error("无法核实原任务，请确认访问权限。");
                const task = await (onVerify ? onVerify(taskId, "image") : api<TaskSnapshot>("/api/ai/tasks/" + encodeURIComponent(taskId), { expectedUserId: owner, signal }));
                signal.throwIfAborted();
                if (task.taskId !== taskId) throw new Error("无法核实原任务。");
                accept(pending, task);
                return;
            }
            const check = () => {
                guard(signal);
                if (!store.snapshot().editing) throw new Error("已退出核实，请重新确认。");
                if (pending.blocked || Date.now() >= pending.created + 7 * 86400000 || !sameScope(scope, pending.draft.scope, false))
                    throw new Error("原请求已过期、冲突或范围已变化，无法继续核实。");
            };
            check();
            await authorize(payload);
            check();
            const targets = await api<ImageTarget[]>(targetsUrl(payload.edit, payload.spaceId), { expectedUserId: owner, signal });
            check();
            const target = selectTarget(targets, payload.edit, payload.modelPk);
            if (!target || target.configurationId !== payload.configurationId || !payload.items?.every(item => supportsSize(target, item.size)))
                throw new Error("原图片模型或授权已变化，无法核实原提交。");
            await dispatch(pending, signal);
        } catch (error) {
            store.update({ error: signal.aborted ? "核实条件已变化。" : message(error),
                pending: !pending.taskId && denied(error) ? { ...pending, blocked: true } : store.snapshot().pending });
        } finally {
            store.update({ phase: undefined });
        }
    }
    return { submit, verify, accept };
}
