import { useCommittedRef } from "../../lib/use-committed-ref.ts";
import { useAiAccess } from "./ai-access.tsx";
import { useLayoutEffect, useRef, useState } from "react";
import type {
    AiConversationDto,
    AiMessageDto,
    AiModelDto,
    AttachmentInput,
    ChatStreamRequest,
    ConversationInteraction,
    GenerationConfig,
    ToolsConfig,
} from "@shared/ai/types.ts";
import type { ContextPreview, ContextSelection } from "@shared/ai/context.ts";
import type { SpaceSummary } from "@shared/ai/spaces.ts";
import { createRandomId } from "../../lib/random-id.ts";
import { api, ApiError, json } from "../../lib/api.ts";
import { matchesDraft, matchesInspection, previewFingerprint } from "./context-fingerprint.ts";
import { errorMessage } from "../../app/state.tsx";
import type {
    UseAskStreamResult,
    SendChatRequestOptions,
} from "./useAskStream.ts";
import type { ChatTaskState } from "./useChatTasks.ts";
import type { ConversationView } from "./useConversationView.ts";
import type { StreamMeta } from "./types.ts";

interface Options {
    accountId: string | null;
    conversation: AiConversationDto | null;
    messages: AiMessageDto[];
    model: AiModelDto | null;
    spaceId: string | null;
    space?: SpaceSummary;
    historyEnabled: boolean;
    systemInstruction: string | null;
    tools: ToolsConfig;
    interaction?: ConversationInteraction;
    automaticModel?: boolean;
    draftVision?: boolean;
    routeHistory?: (original: AiMessageDto, selection: ContextSelection, attachments?: AttachmentInput[]) => {
        model: AiModelDto | null;
        tools: ToolsConfig;
    };
    onAdopt?: (id: string) => void;
    inheritedTools?: ChatStreamRequest["inheritedTools"];
    holdVision?: (hold: boolean) => void;
    generation: GenerationConfig;
    context: ContextSelection;
    isCurrent?: () => boolean;
    guard: string | null;
    historyGuard: string | null;
    view: Pick<ConversationView, "side" | "leaf" | "locatingLeaf" | "retryLeaf" | "navigationCurrent" | "accept" | "refresh" | "follow">;
    tasks: ChatTaskState;
    signalEpoch: React.MutableRefObject<number>;
    onError: (value: string | null) => void;
    sendImmediate: UseAskStreamResult["sendChatRequest"];
    capture: (ownsComposer?: () => boolean) => (accepted?: boolean) => void;
    expectsAttachments: () => boolean;
    restricted: (selection?: ContextSelection) => string | null;
    draftIdentity: string;
    getDraftVersion: () => unknown;
    resourceEpoch: number;
}

function replayContext(previous: AiMessageDto["context"]): ContextSelection {
    if (!previous) return {};
    const sources = previous.references.flatMap((r) =>
        r.type === "source" && r.versionId && r.revision !== undefined
            ? [
                  {
                      sourceId: r.id,
                      versionId: r.versionId,
                      revision: r.revision,
                  },
              ]
            : [],
    );
    return {
        mode: previous.mode,
        reading: previous.reading,
        omittedIds: previous.omittedIds,
        excludeMemoryIds: previous.excludeMemoryIds,
        excludeHistoricalImages: previous.excludeHistoricalImages,
        excerptMessageIds: previous.excerptMessageIds,
        excerptBackground: previous.excerptBackground,
        sources,
        references: previous.references
            .filter((r) => r.type !== "source" && r.origin !== "tool")
            .map(({ type, id, version, start, end, policy }) => ({
                type, id, version, start, end, policy,
            })),
    };
}

interface Inspection {
    preview: ContextPreview;
    request: ChatStreamRequest;
    provider?: string;
    model?: string;
    resourceEpoch: number;
    fingerprint: string;
    attachments?: AttachmentInput[];
}

// The preview id does not cover every disclosed field (e.g. the provider's display name).
function scopeChange(a: ContextPreview, b: ContextPreview) {
    if (a.recipient !== b.recipient || a.model !== b.model) return "接收方或模型已变化。";
    if (a.previewId === b.previewId && JSON.stringify(a) === JSON.stringify(b)) return;
    if (JSON.stringify(a.references) !== JSON.stringify(b.references)) return "资料版本或访问权限已变化。";
    if (a.expectedCalls !== b.expectedCalls || a.price !== b.price) return "预计调用次数或价格已变化。";
    return "发送范围已变化。";
}

export function useAskDelivery(opts: Options) {
    const access = useAiAccess();
    const can = useCommittedRef(access);
    const {
        conversation,
        model,
        context,
        tools,
        space,
        spaceId,
        tasks,
        view,
        onError,
    } = opts;
    const [busy, setBusy] = useState(false);
    const session = useCommittedRef(opts);
    const sending = useRef(false);
    const preview = useRef<Inspection | null>(null);
    const [reviewRequired, setReviewRequired] = useState(false);
    function requireReview(reason: string) {
        preview.current = null;
        setReviewRequired(true);
        onError(reason);
    }
    const requestId = useRef(0);
    const canSend = access("chat", "send");
    const scope = useRef(0);
    const settings = JSON.stringify([tools, opts.generation, opts.interaction, opts.inheritedTools, opts.automaticModel]);
    function resolveRoute(current: Options, attachments?: AttachmentInput[], options?: SendChatRequestOptions) {
        const id = options?.regenerateMessageId ?? options?.editMessageId;
        const original = id ? current.messages.find(m => m.id === id) : undefined;
        const selection = id ? replayContext(original?.context) : current.context;
        const route = original && current.routeHistory ? current.routeHistory(original, selection, attachments) : current;
        return { original, model: route.model, tools: route.tools, selection };
    }
    const build = (
        text: string,
        attachments?: AttachmentInput[],
        options?: SendChatRequestOptions,
        route = resolveRoute(opts, attachments, options),
    ): ChatStreamRequest => {
        const { model, tools } = route;
        const inherited = opts.inheritedTools?.filter(key => tools[key]);
        const request: ChatStreamRequest = {
            ...opts.generation,
            ...(!conversation && !options?.editMessageId && !options?.regenerateMessageId &&
                opts.interaction && access("chat", "write") ? { interaction: opts.interaction } : {}),
            ...(inherited?.length ? { inheritedTools: inherited } : {}),
            ...(opts.automaticModel ? { automaticModel: true } : {}),
            conversationId: conversation?.id,
            providerId: model?.providerId,
            modelId: model?.modelId,
            configurationId: model?.configurationId,
            message: text.trim(),
            attachments: attachments?.length ? attachments : undefined,
            parentMessageId:
                options?.editMessageId || options?.regenerateMessageId
                    ? undefined
                    : (view.leaf ?? undefined),
            editMessageId: options?.editMessageId,
            regenerateMessageId: options?.regenerateMessageId,
            expectedActiveLeafMessageId: conversation
                ? (conversation.activeLeafMessageId ?? null)
                : undefined,
            expectedRevision: conversation?.revision,
            expectedBranchRevision: conversation?.branchRevision,
            historyEnabled: opts.historyEnabled,
            systemInstruction: opts.systemInstruction ?? undefined,
            tools,
            spaceId,
            sideThreadId: view.side?.id,
            context: {
                ...route.selection,
                expectedSpaceRevision: space?.revision,
            },
        };
        return request;
    };
    useLayoutEffect(
        () => () => {
            requestId.current++;
        },
        [],
    );
    useLayoutEffect(() => {
        scope.current++;
    }, [
        opts.draftIdentity, opts.isCurrent, opts.accountId, opts.historyEnabled,
        opts.systemInstruction, settings, spaceId, space?.revision, context, conversation?.id,
        conversation?.revision, opts.resourceEpoch, model?.providerName,
        view.side?.id, view.leaf, view.locatingLeaf, model?.id, model?.configurationId, model?.providerId,
        model?.modelId, tasks.active?.taskId, tasks.recovering, canSend,
    ]);
    // Keep the last review across external updates, not across different drafts.
    useLayoutEffect(() => {
        preview.current = null;
    }, [opts.accountId, opts.draftIdentity, view.leaf, view.side?.id]);
    useLayoutEffect(() => {
        if (reviewRequired) {
            setReviewRequired(false);
            onError(null);
        }
    }, [opts.accountId, opts.draftIdentity, view.leaf]);
    async function send(
        text: string,
        attachments?: AttachmentInput[],
        options?: SendChatRequestOptions & { ownsComposer?: () => boolean },
    ): Promise<boolean> {
        const blockedSelection = () => {
            const latest = session.current.view;
            return latest.locatingLeaf && !(latest.retryLeaf && latest.retryLeaf === options?.regenerateMessageId);
        };
        if (sending.current || blockedSelection() || session.current.draftIdentity !== opts.draftIdentity)
            return false;
        if (tasks.active || tasks.recovering) {
            onError(tasks.recovering ? "正在核实上轮进度，请稍后再发送。" : "请先停止生成或等待本轮结束。");
            return false;
        }
        const editing = !!(
            options?.regenerateMessageId || options?.editMessageId
        );
        if (reviewRequired && !editing) return false;
        const route = resolveRoute(opts, attachments, options);
        const { original, model: recipient } = route;
        const guard = editing ? opts.historyGuard ||
            (opts.routeHistory && (!original || original.unloaded) ? "请先加载原消息后再试。" : null) : opts.guard ||
            (opts.draftVision !== undefined && opts.draftVision !== !!attachments?.some(a => a.type === "image")
                ? "图片输入已变化，请核对本次接收方后重试。" : null) ||
            (opts.expectsAttachments() && !attachments?.length
                ? "请重选或移除未恢复的附件。"
                : null);
        if (guard || !recipient) {
            onError(guard ?? "请选择可用的对话模型。");
            return false;
        }
        const switching = !editing && !view.side && !!conversation && !!view.leaf &&
            view.leaf !== conversation.activeLeafMessageId;
        if (switching && !can.current("chat", "write")) {
            onError("当前仅可浏览其他版本，请回到原分支发送。");
            return false;
        }
        const request = build(text, attachments, options, route);
        const reviewed = editing ? null : preview.current;
        const inspected = reviewed && matchesInspection(reviewed, request) &&
            reviewed.provider === recipient.providerName && reviewed.model === recipient.displayName ? reviewed : undefined;
        if (reviewed && !inspected) {
            if (matchesDraft(reviewed.request, request)) {
                requireReview("对话、接收方或发送范围已变化，请重新核对。");
                return false;
            }
            preview.current = null;
        }
        sending.current = true;
        opts.holdVision?.(true);
        setBusy(true);
        onError(null);
        const intent = ++requestId.current;
        const startEpoch = opts.signalEpoch.current;
        const startScope = scope.current;
        const version = opts.getDraftVersion();
        const confirmDraft = editing ? undefined : opts.capture(options?.ownsComposer);
        const refreshInspection = inspected && (inspected.resourceEpoch !== opts.resourceEpoch ||
            inspected.preview.references?.some(ref => ref.type === "conversation" || ref.type === "message" || ref.policy === "follow") ||
            !!inspected.preview.historyIds?.length);
        const previewRequired = request.context?.reading === "analyze";
        let switched: AiConversationDto | undefined;
        const ownsDraft = () => {
            const latest = session.current;
            return (editing || (opts.getDraftVersion() === version && options?.ownsComposer?.() !== false)) &&
                intent === requestId.current && latest.draftIdentity === opts.draftIdentity &&
                latest.accountId === opts.accountId && latest.conversation?.id === conversation?.id &&
                latest.view.leaf === view.leaf && latest.view.side?.id === view.side?.id;
        };
        const current = () => ownsDraft() && view.navigationCurrent() &&
            startEpoch === opts.signalEpoch.current && !blockedSelection();
        function conflict(reason: string) {
            if (!current()) return;
            requireReview(switched ? "已切换分支，未发送。" + reason : reason);
        }
        const preflight = () => api<ContextPreview>("/api/ai/context/preview", {
            ...json("POST", request),
            expectedUserId: opts.accountId ?? undefined,
        });
        const authorized = () => {
            if (!current()) return false;
            const latest = session.current;
            const next = resolveRoute(latest, attachments, options);
            const sameBranch = (row: AiConversationDto | null) =>
                latest.conversation?.branchRevision === row?.branchRevision &&
                latest.conversation?.activeLeafMessageId === row?.activeLeafMessageId;
            if (
                scope.current !== startScope || latest.tasks.active || latest.tasks.recovering ||
                (!sameBranch(conversation) && (!switched || !sameBranch(switched))) ||
                !opts.isCurrent?.() || (switching && !can.current("chat", "write")) ||
                next.model?.id !== recipient.id || next.model.configurationId !== recipient.configurationId ||
                next.model.providerId !== recipient.providerId || next.model.modelId !== recipient.modelId ||
                (!editing && latest.context !== context)
            ) {
                if (switching || inspected) conflict("问题、接收方或发送范围已变化，请重新核对。");
                return false;
            }
            const reason = (editing ? latest.historyGuard : latest.guard) || latest.restricted(request.context);
            if (reason) {
                if (switching || inspected) conflict(reason);
                else onError(reason);
            }
            return !reason;
        };
        let accepted: StreamMeta | undefined;
        let dispatching = false;
        try {
            if (!authorized()) return false;
            let expected = inspected?.preview;
            if (switching) {
                // A history search with no matches can acquire one after review; a
                // followed document can change without a conversation event. Neither
                // can be inferred from the old manifest before a destructive PATCH.
                const target = await preflight();
                if (!authorized()) return false;
                const change = target.problems.join(" ") || (expected && scopeChange(expected, target));
                if (change) {
                    conflict(change);
                    return false;
                }
                expected = target;
                switched = await view.accept(conflict);
                if (!switched) return false;
                if (switched.id !== conversation.id || switched.activeLeafMessageId !== view.leaf ||
                    switched.branchRevision !== (conversation.branchRevision ?? 0) + 1 ||
                    switched.revision !== conversation.revision) {
                    conflict("分支或资料已再次变化，请重新核对。");
                    if (current()) void view.refresh({ replaceWindow: true });
                    return false;
                }
                if (!authorized()) return false;
                request.expectedActiveLeafMessageId = switched.activeLeafMessageId;
                request.expectedBranchRevision = switched.branchRevision;
                request.expectedRevision = switched.revision;
            }
            if (switching || previewRequired || refreshInspection) {
                const proposed = await preflight();
                if (!authorized()) return false;
                const changed = proposed.problems.join(" ") || (expected && scopeChange(expected, proposed));
                if (changed) {
                    conflict(changed);
                    if (switching) void view.refresh({ replaceWindow: true });
                    return false;
                }
                request.previewId = proposed.previewId;
            } else if (expected) request.previewId = expected.previewId;
            request.requestKey = createRandomId();
            let completed = false;
            dispatching = true;
            let rejection: string | undefined;
            const ok = await opts.sendImmediate(text, attachments, {
                ...options,
                request,
                onScopeRejected(reason) { rejection = reason; },
                parentMessageId: request.parentMessageId,
                onComplete() {
                    completed = true;
                },
                onMeta(meta) {
                    // A receipt owns only the captured revision, even after navigation.
                    confirmDraft?.();
                    if (intent !== requestId.current) return;
                    accepted = meta;
                    if (!conversation) opts.onAdopt?.(meta.conversationId);
                    if (!view.navigationCurrent()) return;
                    preview.current = null;
                    if (meta.assistantMessageId)
                        view.follow(
                            meta.conversationId,
                            meta.assistantMessageId,
                        );
                },
            });
            if (!accepted && view.navigationCurrent() && ownsDraft() && opts.signalEpoch.current === startEpoch + 1) {
                if (rejection) {
                    requireReview((switched ? "已切换分支，未发送。" : "") + rejection);
                    void session.current.view.refresh({ replaceWindow: true });
                } else if (!ok && request.previewId) {
                    // Restoring a detached file can assign a new attachment ID. Keep the
                    // stream error, but never silently downgrade the retry to an unreviewed send.
                    setReviewRequired(true);
                }
            }
            if (
                completed &&
                accepted &&
                intent === requestId.current &&
                opts.signalEpoch.current === startEpoch + 1
            ) {
                const meta: StreamMeta = accepted;
                await session.current.view.refresh({
                    conversationId: meta.conversationId,
                    afterTask: true,
                });
            }
            // Once accepted the question has a server ID; a new retry must be an explicit action.
            return ok || !!accepted;
        } catch (error) {
            const stale = switching || error instanceof ApiError && [403, 404, 409].includes(error.code);
            if (!dispatching && (inspected || stale)) {
                conflict(errorMessage(error));
                if (stale && current()) void view.refresh({ replaceWindow: true });
            } else if (intent === requestId.current) onError(errorMessage(error));
            return false;
        } finally {
            // Returning to the same leaf aborts the send, not the user's review.
            // The runtime may restore files one by one with different local IDs.
            if (!accepted && (inspected || switching) && !view.navigationCurrent() && ownsDraft()) {
                requireReview("已中断发送，草稿已保留。请重新核对发送范围。");
            }
            confirmDraft?.(false);
            if (intent === requestId.current) {
                sending.current = false;
                opts.holdVision?.(false);
                setBusy(false);
            }
        }
    }
    return {
        send,
        build,
        detach() {
            requestId.current++;
            sending.current = false;
            opts.holdVision?.(false);
            setBusy(false);
            preview.current = null;
            setReviewRequired(false);
        },
        busy,
        reviewRequired,
        requireReview,
        preview: (value: ContextPreview | null, requestOrMessage: ChatStreamRequest | string) => {
            const request = typeof requestOrMessage === "string"
                ? build(requestOrMessage)
                : requestOrMessage;
            if (value?.problems.length) {
                requireReview(value.problems.join(" "));
                return;
            }
            preview.current = value ? {
                preview: value, request, provider: model?.providerName, model: model?.displayName,
                resourceEpoch: opts.resourceEpoch,
                fingerprint: previewFingerprint(request), attachments: request.attachments,
            } : null;
            if (value && reviewRequired) {
                setReviewRequired(false);
                onError(null);
            }
        },
        disabled: busy || view.locatingLeaf || reviewRequired || !!opts.guard || !!tasks.active || tasks.recovering || !model,
        label: view.locatingLeaf ? "等待选定回答" : tasks.recovering ? "核实进度中" : "发送（Enter）",
    };
}
export type AskDelivery = ReturnType<typeof useAskDelivery>;
