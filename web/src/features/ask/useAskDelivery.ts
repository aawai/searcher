import { useCommittedRef } from "../../lib/use-committed-ref.ts";
import { useAiAccess } from "./ai-access.tsx";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type {
    AiConversationDto,
    AiMessageDto,
    AiModelDto,
    AttachmentInput,
    ChatStreamRequest,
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
    generation: GenerationConfig;
    context: ContextSelection;
    guard: string | null;
    historyGuard: string | null;
    view: ConversationView;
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
    resolve: (confirmed: boolean) => void;
}
export function useAskDelivery(opts: Options) {
    const can = useCommittedRef(useAiAccess());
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
    const canQueue = !!conversation && !view.side && !view.reviewing;
    const build = (
        text: string,
        attachments?: AttachmentInput[],
        options?: SendChatRequestOptions,
    ): ChatStreamRequest => ({
        ...opts.generation,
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
            ...(options?.editMessageId || options?.regenerateMessageId
                ? undefined
                : context),
            expectedSpaceRevision: space?.revision,
        },
    });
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
    }, [opts.draftIdentity]);
    useEffect(() => {
        setBackground(false);
        preview.current = null;
        decide(false);
    }, [conversation?.id, view.side?.id, spaceId]);
    useEffect(() => {
        preview.current = null;
        decide(false);
    }, [model?.id, model?.configurationId, model?.providerId, model?.modelId]);
    async function send(
        text: string,
        attachments?: AttachmentInput[],
        options?: SendChatRequestOptions,
    ): Promise<boolean> {
        if (sending.current || session.current.draftIdentity !== opts.draftIdentity)
            return false;
        const backgroundDenied = () => background && !can.current("chat", "send")
            ? "后台生成已暂停，请改为即时生成。"
            : null;
        const denied = backgroundDenied();
        if (denied) {
            onError(denied);
            return false;
        }
        const editing = !!(
            options?.regenerateMessageId || options?.editMessageId
        );
        const guard = editing ? opts.historyGuard : opts.guard ||
            (opts.expectsAttachments() && !attachments?.length
                ? "请重选或移除未恢复的附件。"
                : null);
        if (
            guard ||
            !model ||
            (view.reviewing && !editing) ||
            (!background && inQueue)
        ) {
            onError(
                guard ??
                    (!model
                        ? "请选择可用的对话模型。"
                        : view.reviewing
                          ? "请先决定从哪里继续。"
                          : "上轮仍在生成，请明确选择排队续问。"),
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
        setBusy(true);
        onError(null);
        const intent = ++requestId.current;
        const startEpoch = opts.signalEpoch.current;
        const confirmDraft = editing ? undefined : opts.capture();
        const original = editing
            ? opts.messages.find(
                  (m) =>
                      m.id ===
                      (options?.regenerateMessageId ?? options?.editMessageId),
              )
            : undefined;
        const request = build(text, attachments, options);
        if (original?.context) {
            const previous = original.context;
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
            request.context = {
                ...request.context,
                mode: previous.mode,
                reading: previous.reading,
                sources,
                references: previous.references
                    .filter((r) => r.type !== "source" && r.origin !== "tool")
                    .map(({ type, id, version, start, end, policy }) => ({
                        type, id, version, start, end, policy,
                    })),
            };
        }
        const inspected = editing ? null : preview.current;
        const questionChanged =
            inspected && inspected.message !== request.message;
        const reviewRequired =
            questionChanged ||
            request.context?.reading === "analyze" ||
            !!original?.context?.references.length;
        const authorized = () => {
            const latest = session.current;
            if (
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
                const current = session.current.model;
                if (
                    current?.id !== model.id ||
                    current.configurationId !== model.configurationId ||
                    current.providerId !== model.providerId ||
                    current.modelId !== model.modelId
                ) return false;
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
                    onError("发送范围已变化，请重新核对本次使用。");
                    return false;
                }
                const { promise, resolve } = createDeferred<boolean>();
                const next = { preview: proposed, resolve };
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
            request.confirmUnknownCost = true;
            if (background) {
                const next = await tasks.submit({
                    kind: "chat",
                    requestKey: key,
                    payload: request,
                    confirmUnknownCost: true,
                    predecessorId: tasks.active?.taskId,
                });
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
                onComplete() {
                    completed = true;
                },
                onMeta(meta) {
                    if (intent !== requestId.current) return;
                    accepted = meta;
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
            setBusy(false);
            setBackground(false);
            preview.current = null;
            decide(false);
        },
        background,
        setBackground,
        review: review?.preview,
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
            view.reviewing ||
            !!(inQueue && (!background || !canQueue)),
        label: inQueue ? "排队续问" : background ? "后台生成" : "发送（Enter）",
    };
}
export type AskDelivery = ReturnType<typeof useAskDelivery>;
