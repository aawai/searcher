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
    view: Pick<ConversationView, "side" | "leaf" | "accept" | "refresh" | "follow">;
    tasks: ChatTaskState;
    signalEpoch: React.MutableRefObject<number>;
    onError: (value: string | null) => void;
    sendImmediate: UseAskStreamResult["sendChatRequest"];
    capture: () => (accepted?: boolean) => void;
    expectsAttachments: () => boolean;
    restricted: (selection?: ContextSelection) => string | null;
    draftIdentity: string;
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

function previewFingerprint(request: ChatStreamRequest) {
    return JSON.stringify([
        request.message,
        request.context ?? null,
        request.expectedBranchRevision ?? null,
        request.attachments?.map((a) => [
            a.id,
            a.type,
            a.name,
            a.mimeType ?? "",
            a.data?.length ?? 0,
        ]) ?? [],
    ]);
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
    const preview = useRef<{ id: string; fingerprint: string } | null>(null);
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
        preview.current = null;
        scope.current++;
    }, [
        opts.draftIdentity, opts.isCurrent, opts.accountId, opts.historyEnabled,
        opts.systemInstruction, settings, spaceId, space?.revision, context, conversation?.id,
        conversation?.revision, conversation?.branchRevision,
        view.side?.id, view.leaf, model?.id, model?.configurationId, model?.providerId,
        model?.modelId, tasks.active?.taskId, tasks.recovering, canSend,
    ]);
    async function send(
        text: string,
        attachments?: AttachmentInput[],
        options?: SendChatRequestOptions,
    ): Promise<boolean> {
        if (sending.current || session.current.draftIdentity !== opts.draftIdentity)
            return false;
        if (tasks.active || tasks.recovering) {
            onError(tasks.recovering ? "正在核实上轮进度，请稍后再发送。" : "请先停止生成或等待本轮结束。");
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
        sending.current = true;
        opts.holdVision?.(true);
        setBusy(true);
        onError(null);
        const intent = ++requestId.current;
        const startEpoch = opts.signalEpoch.current;
        const startScope = scope.current;
        const confirmDraft = editing ? undefined : opts.capture();
        const request = build(text, attachments, options, route);
        const inspected = editing || switching ? null : preview.current;
        const previewStale = !!inspected && inspected.fingerprint !== previewFingerprint(request);
        if (previewStale || switching) preview.current = null;
        const previewRequired = request.context?.reading === "analyze";
        let switched: AiConversationDto | undefined;
        const authorized = () => {
            const latest = session.current;
            const next = resolveRoute(latest, attachments, options);
            if (
                intent !== requestId.current ||
                scope.current !== startScope ||
                startEpoch !== opts.signalEpoch.current ||
                latest.tasks.active || latest.tasks.recovering ||
                latest.view.leaf !== view.leaf ||
                (latest.conversation?.branchRevision !== conversation?.branchRevision &&
                    (!switched || latest.conversation?.branchRevision !== switched.branchRevision ||
                        latest.conversation?.activeLeafMessageId !== switched.activeLeafMessageId)) ||
                !opts.isCurrent?.() ||
                next.model?.id !== recipient.id ||
                next.model.configurationId !== recipient.configurationId ||
                next.model.providerId !== recipient.providerId ||
                next.model.modelId !== recipient.modelId ||
                latest.draftIdentity !== opts.draftIdentity ||
                latest.accountId !== opts.accountId ||
                (!editing && latest.context !== context)
            ) return false;
            const reason = (editing ? latest.historyGuard : latest.guard) ||
                latest.restricted(request.context);
            if (reason) onError(reason);
            return !reason;
        };
        try {
            if (!authorized()) return false;
            if (switching) {
                switched = await view.accept();
                if (!switched || !authorized()) return false;
                request.expectedActiveLeafMessageId = switched.activeLeafMessageId;
                request.expectedBranchRevision = switched.branchRevision;
                request.expectedRevision = switched.revision;
            }
            if (previewRequired) {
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
                if (proposed.problems.length) {
                    onError(proposed.problems.join(" "));
                    return false;
                }
                if (
                    inspected &&
                    !previewStale &&
                    inspected.id !== proposed.previewId
                ) {
                    onError("发送范围已变化，请重新核对。");
                    return false;
                }
                request.previewId = proposed.previewId;
            } else if (inspected && !previewStale) request.previewId = inspected.id;
            request.requestKey = createRandomId();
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
                    // A receipt owns only the captured revision, even after navigation.
                    confirmDraft?.();
                    if (intent !== requestId.current) return;
                    accepted = meta;
                    if (!conversation) opts.onAdopt?.(meta.conversationId);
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
            preview.current = null;
        },
        busy,
        preview: (value: ContextPreview | null, requestOrMessage: ChatStreamRequest | string) => {
            const request = typeof requestOrMessage === "string"
                ? build(requestOrMessage)
                : requestOrMessage;
            preview.current = value
                ? { id: value.previewId, fingerprint: previewFingerprint(request) }
                : null;
        },
        disabled: busy || !!opts.guard || !!tasks.active || tasks.recovering || !model,
        label: tasks.recovering ? "核实进度中" : "发送（Enter）",
    };
}
export type AskDelivery = ReturnType<typeof useAskDelivery>;
