import { useCommittedRef } from "../../lib/use-committed-ref.ts";
import { useAiAccess } from "./ai-access.tsx";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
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
import { createDeferred } from "../../lib/deferred.ts";
import { createRandomId } from "../../lib/random-id.ts";
import { api, json } from "../../lib/api.ts";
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
    view: Pick<ConversationView, "side" | "leaf" | "reviewing" | "refresh" | "follow">;
    tasks: ChatTaskState;
    signalEpoch: React.MutableRefObject<number>;
    onError: (value: string | null) => void;
    onPendingTask: (id: string) => void;
    sendImmediate: UseAskStreamResult["sendChatRequest"];
    capture: () => (accepted?: boolean) => void;
    expectsAttachments: () => boolean;
    restricted: (selection?: ContextSelection) => string | null;
    draftIdentity: string;
}
interface Review {
    preview: ContextPreview;
    reason?: string;
    resolve: (confirmed: boolean) => void;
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
    const [background, setBackground] = useState(false);
    const [review, setReview] = useState<Review>();
    const [busy, setBusy] = useState(false);
    const session = useCommittedRef(opts);
    const sending = useRef(false);
    const pendingReview = useRef<Review | undefined>(undefined);
    const preview = useRef<{ id: string; message: string } | null>(null);
    const requestId = useRef(0);
    const inQueue = tasks.active !== null;
    const canQueue = !!conversation && !tasks.recovering && !view.side && !view.reviewing &&
        access("chat", "send") && tasks.active?.status !== "cancel_requested" &&
        tasks.running?.status !== "cancel_requested";
    const asTask = background || inQueue;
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
                    : ((view.side
                          ? view.leaf
                          : conversation?.activeLeafMessageId) ?? undefined),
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
    function decide(approved: boolean) {
        const pending = pendingReview.current;
        pendingReview.current = undefined;
        setReview(undefined);
        pending?.resolve(approved);
    }
    useLayoutEffect(
        () => () => {
            requestId.current++;
            pendingReview.current?.resolve(false);
            pendingReview.current = undefined;
        },
        [],
    );
    useLayoutEffect(() => {
        preview.current = null;
        decide(false);
        scope.current++;
    }, [
        opts.draftIdentity, opts.isCurrent, opts.accountId, opts.historyEnabled,
        opts.systemInstruction, settings, spaceId, space?.revision, conversation?.id,
        conversation?.revision, conversation?.branchRevision, conversation?.activeLeafMessageId,
        view.side?.id, view.leaf, model?.id, model?.configurationId, model?.providerId,
        model?.modelId, tasks.active?.taskId, canQueue,
    ]);
    useEffect(() => {
        setBackground(false);
    }, [conversation?.id, view.side?.id, spaceId]);
    async function send(
        text: string,
        attachments?: AttachmentInput[],
        options?: SendChatRequestOptions,
    ): Promise<boolean> {
        if (sending.current || session.current.draftIdentity !== opts.draftIdentity)
            return false;
        const backgroundDenied = () => asTask && !can.current("chat", "send")
            ? "后台生成已暂停，请等待当前任务结束或改为即时生成。"
            : null;
        const denied = tasks.recovering
            ? "正在核实上轮进度，请稍后再发送。"
            : backgroundDenied();
        if (denied) {
            onError(denied);
            return false;
        }
        const editing = !!(
            options?.regenerateMessageId || options?.editMessageId
        );
        const route = resolveRoute(opts, attachments, options);
        const { original, model: recipient } = route;
        const guard = editing ? opts.historyGuard ||
            (opts.routeHistory && (!original || original.unloaded) ? "请先加载原消息后再试。" : null) : opts.guard ||
            (opts.draftVision !== undefined && opts.draftVision !== !!attachments?.some(a => a.type === "image")
                ? "图片输入已变化，请核对本次接收方后重试。" : null) ||
            (opts.expectsAttachments() && !attachments?.length
                ? "请重选或移除未恢复的附件。"
                : null);
        if (
            guard ||
            !recipient ||
            (view.reviewing && !editing)
        ) {
            onError(
                guard ??
                    (!recipient
                        ? "请选择可用的对话模型。"
                        : "请先决定从哪里继续。"),
            );
            return false;
        }
        if (
            inQueue &&
            (!canQueue ||
                options?.editMessageId ||
                options?.regenerateMessageId)
        ) {
            onError("请等待上一轮结束后再编辑或切换分支。");
            return false;
        }
        sending.current = true;
        opts.holdVision?.(true);
        setBusy(true);
        onError(null);
        const intent = ++requestId.current;
        const startEpoch = opts.signalEpoch.current;
        const startScope = scope.current;
        const confirmDraft = editing ? undefined : opts.capture();
        const request = build(text, attachments, options, route);
        const inspected = editing ? null : preview.current;
        const questionChanged =
            inspected && inspected.message !== request.message;
        const reviewRequired =
            (editing && (recipient.id !== model?.id ||
                Object.entries(route.tools).some(([key, enabled]) => enabled && !tools[key as keyof ToolsConfig]))) ||
            questionChanged ||
            request.context?.reading === "analyze" ||
            !!original?.context?.references.length ||
            !!original?.context?.excerptMessageIds?.length;
        const authorized = () => {
            const latest = session.current;
            const next = resolveRoute(latest, attachments, options);
            if (
                intent !== requestId.current ||
                scope.current !== startScope ||
                !opts.isCurrent?.() ||
                next.model?.id !== recipient.id ||
                next.model.configurationId !== recipient.configurationId ||
                next.model.providerId !== recipient.providerId ||
                next.model.modelId !== recipient.modelId ||
                latest.draftIdentity !== opts.draftIdentity ||
                latest.accountId !== opts.accountId ||
                (!editing && latest.context !== context)
            ) return false;
            const reason = backgroundDenied() ||
                (editing ? latest.historyGuard : latest.guard) ||
                latest.restricted(request.context);
            if (reason) onError(reason);
            return !reason;
        };
        try {
            if (!authorized()) return false;
            if (reviewRequired) {
                const proposed = await api<ContextPreview>(
                    "/api/ai/context/preview",
                    {
                        ...json("POST", request),
                        expectedUserId: opts.accountId ?? undefined,
                    },
                );
                if (
                    intent !== requestId.current ||
                    startEpoch !== opts.signalEpoch.current
                )
                    return false;
                if (!authorized()) return false;
                if (inQueue && (proposed.batchInputTokens ?? 0) > 0) {
                    onError("分批分析不能排队，请等待上一轮结束后重新预览。");
                    return false;
                }
                if (proposed.problems.length) {
                    onError(proposed.problems.join(" "));
                    return false;
                }
                if (
                    inspected &&
                    !questionChanged &&
                    inspected.id !== proposed.previewId
                ) {
                    onError("发送范围已变化，请重新核对。");
                    return false;
                }
                const { promise, resolve } = createDeferred<boolean>();
                const next = {
                    preview: proposed,
                    reason: questionChanged
                        ? "问题已修改，可能会用到不同的资料。请重新核对发送范围。"
                        : undefined,
                    resolve,
                };
                pendingReview.current = next;
                setReview(next);
                const approved = await promise;
                if (
                    !approved ||
                    intent !== requestId.current ||
                    startEpoch !== opts.signalEpoch.current
                )
                    return false;
                if (!authorized()) return false;
                request.previewId = proposed.previewId;
            } else if (inspected) request.previewId = inspected.id;
            const key = createRandomId();
            if (asTask) {
                const next = await tasks.submit({
                    kind: "chat",
                    requestKey: key,
                    payload: request,
                    predecessorId: tasks.active?.taskId,
                }, async () => startEpoch === opts.signalEpoch.current && authorized());
                confirmDraft?.();
                if (
                    intent === requestId.current &&
                    startEpoch === opts.signalEpoch.current &&
                    opts.draftIdentity === session.current.draftIdentity
                ) {
                    opts.onPendingTask(next.taskId);
                    setBackground(false);
                    preview.current = null;
                }
                return true;
            }
            request.requestKey = key;
            let accepted: StreamMeta | undefined;
            let completed = false;
            const ok = await opts.sendImmediate(text, attachments, {
                ...options,
                request,
                parentMessageId: request.parentMessageId,
                verifyAiPermission: async () =>
                    opts.signalEpoch.current === startEpoch + 1 && authorized(),
                onComplete() {
                    completed = true;
                },
                onMeta(meta) {
                    if (intent !== requestId.current) return;
                    accepted = meta;
                    if (!conversation) opts.onAdopt?.(meta.conversationId);
                    confirmDraft?.();
                    preview.current = null;
                    if (meta.assistantMessageId)
                        view.follow(
                            meta.conversationId,
                            meta.assistantMessageId,
                        );
                },
            });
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
            if (intent === requestId.current) onError(errorMessage(error));
            return false;
        } finally {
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
            setBackground(false);
            preview.current = null;
            decide(false);
        },
        background,
        setBackground,
        review: review?.preview,
        reviewReason: review?.reason,
        decide,
        busy,
        canQueue,
        inQueue,
        preview: (value: ContextPreview | null, message: string) => {
            preview.current = value
                ? { id: value.previewId, message: message.trim() }
                : null;
        },
        disabled:
            busy ||
            !!opts.guard ||
            tasks.recovering ||
            view.reviewing ||
            !model ||
            (background && !access("chat", "send")) ||
            (inQueue && !canQueue),
        label: tasks.recovering ? "核实任务中" : inQueue ? "加入队列" : background ? "后台生成" : "发送（Enter）",
    };
}
export type AskDelivery = ReturnType<typeof useAskDelivery>;
