import { useAiAccess } from "./ai-access.tsx";
import {
    useCallback,
    useEffect,
    useLayoutEffect,
    useMemo,
    useRef,
    useState,
} from "react";
import type {
    AiConversationDto,
    AiModelDto,
    ConversationFullData,
    GenerationConfig,
    ToolsConfig,
} from "./types.ts";
import type { ContextSelection } from "@shared/ai/context.ts";
import {
    chatPurposes,
    effectiveCapability,
    matchModelsForRequirements,
    preferredChatModel,
    type ModelPurpose,
    type PurposePolicy,
} from "@shared/ai/capability.ts";
import { isTaskActive } from "@shared/ai/tasks.ts";
import { api, json } from "../../lib/api.ts";
import { createRandomId } from "../../lib/random-id.ts";
import { errorMessage, useOptionalAppState } from "../../app/state.tsx";
import { validDocumentRange } from "./draft-store.ts";
import { routes } from "../../app/routes.ts";
import type { PageHost } from "../../app/page-host.tsx";
import type { WorkbenchDraft } from "../omnibox/workbench.ts";
import type { AiHandoff, NewDraft } from "../inline-ai/ai-handoff.ts";
import type { TemporaryLeaseOwner } from "./temporary-lease.ts";
import type { UseAskStreamResult } from "./useAskStream.ts";
import { chatProgress, useChatTasks } from "./useChatTasks.ts";
import { conversationUrl, useConversationView } from "./useConversationView.ts";
import { conversationRevision } from "./useConversationHistory.ts";
import { useAskDraft } from "./useAskDraft.ts";
import type { useAskCapabilities } from "./useAskCapabilities.ts";
import { useAskDelivery } from "./useAskDelivery.ts";
import { useSpaces } from "./SpaceNavigator.tsx";
import { useSpaceResource } from "./space-resource.ts";
import { pickDefaultModelId } from "./ask-ui-helpers.ts";

function mergeScope(data: ConversationFullData | null, result: AiConversationDto) {
    if (!data || data.conversation.id !== result.id) return data;
    const row = data.conversation;
    if ((row.revision ?? 0) > (result.revision ?? 0)) return data;
    return {
        ...data,
        conversation: {
            ...row,
            ...conversationRevision(row, result),
            spaceId: result.spaceId,
            historyEnabled: result.historyEnabled,
            temporaryLease: result.temporaryLease,
            // Converting to temporary explicitly removes all history marks.
            ...(!result.historyEnabled && {
                closedAt: null, favoriteAt: null, archivedAt: null, pinnedAt: null,
            }),
        },
    };
}

interface Options {
    accountId: string | null;
    aiHandoff: AiHandoff | null;
    host: PageHost;
    routeId?: string;
    ready: boolean;
    data: ConversationFullData | null;
    setData: React.Dispatch<React.SetStateAction<ConversationFullData | null>>;
    loadHistory: () => Promise<void>;
    leaseOwner: TemporaryLeaseOwner;
    streaming: boolean;
    epoch: React.MutableRefObject<number>;
    inputRef: React.MutableRefObject<string>;
    attachments: React.MutableRefObject<number>;
    replaceDraft: (text: string) => void;
    closeDrawer: () => void;
    onError: (text: string | null) => void;
    sendImmediate: UseAskStreamResult["sendChatRequest"];
    historyEnabled: boolean;
    setHistoryEnabled: (v: boolean) => void;
    instruction: string | null;
    onDraftSwitch: () => void;
    retryOpen: (id: string) => Promise<void>;
    tools: ToolsConfig;
    setTools: React.Dispatch<React.SetStateAction<ToolsConfig>>;
    generation: GenerationConfig;
    models: AiModelDto[];
    model: AiModelDto | null;
    modelPinned: boolean;
    /** P1-03: restricts automatic capability matching strictly to this provider (e.g. historical conversation's billing owner). */
    lockedProviderId?: string | null;
    runtime: ReturnType<typeof useAskCapabilities>;
    clearReasoning: () => void;
    onDefault: (id: string | null) => void;
    onSelectModel?: (id: string, opts?: { automatic?: boolean }) => void;
}
const emptyMessages: ConversationFullData["messages"] = [];
export function useAskSession(options: Options) {
    const can = useAiAccess();
    const authSession = useOptionalAppState()?.authSession;
    const {
        data,
        setData,
        streaming,
        epoch,
        host,
        accountId,
        aiHandoff,
        inputRef,
        attachments,
        routeId,
        leaseOwner,
        model,
        onError,
        ready,
    } = options;
    const { location, navigate } = host;
    const conversation = data?.conversation ?? null;
    const id = conversation?.id ?? null;
    const messages = data?.messages ?? emptyMessages;
    const [newSpace, setNewSpace] = useState<string | null>(null);
    const spaceId = conversation ? (conversation.spaceId ?? null) : newSpace;
    const historyEnabled =
        conversation?.historyEnabled ?? options.historyEnabled;
    const [home, setHome] = useState<string | null>(null);
    const [moving, setMoving] = useState<AiConversationDto>();
    const [image, setImage] = useState<{ id: string; prompt: string }>();
    const [waiting, setWaiting] = useState<string>();
    const [pending, setPending] = useState<
        Omit<NewDraft, "notes"> & Partial<Pick<NewDraft, "notes">>
    >();
    const [bring, setBring] = useState<string[]>();
    const [sideDraft, setSideDraft] = useState<{
        selection: ContextSelection;
        text: string;
    }>();
    const routeMessage =
        new URLSearchParams(location.search).get("message") ?? undefined;
    const view = useConversationView({
        data,
        setData,
        onError,
        routeId,
        routeMessage,
        isStreaming: streaming,
        hasUnsent: () =>
            !!(
                inputRef.current.trim() ||
                attachments.current ||
                editor.draft.current?.refs.length ||
                editor.draft.current?.limits
            ),
    });
    const branchId = view.side ? `side:${view.side.id}` : view.leaf;
    const { loadHistory } = options;
    const refreshHistory = useCallback(() => {
        void loadHistory().catch((error) => onError(errorMessage(error)));
    }, [loadHistory, onError]);
    const spaces = useSpaces(accountId, (event) => {
        if (event.kind === "task") {
            tasks.invalidateTask(event.id);
            return;
        }
        if (
            event.kind === "reset" ||
            event.kind === "conversation" ||
            event.kind === "space"
        ) {
            refreshHistory();
            if (
                id &&
                !streaming &&
                (event.kind === "reset" ||
                    event.id === id ||
                    event.id === spaceId)
            )
                void view.refresh();
        }
    });
    const space = spaces.spaces.find((s) => s.id === spaceId);
    const names = useMemo(
        () => new Map(spaces.spaces.map((s) => [s.id, s.name])),
        [spaces.spaces],
    );
    const editor = useAskDraft({
        accountId,
        conversationId: id,
        branchId,
        spaceId,
        availableSpaces: spaces.loading || spaces.error ? undefined : names,
        temporary: !historyEnabled,
        inputRef,
        replaceDraft: options.replaceDraft,
        onNewDraft() {
            detach();
            options.onDraftSwitch();
            setImage(undefined);
            onError(null);
        },
    });
    const { draft } = editor;
    const tasks = useChatTasks({
        accountId,
        conversationId: id,
        epoch: spaces.epoch,
        onSettled(task) {
            refreshHistory();
            if (!streaming && id && task.conversationId === id)
                void view.refresh();
        },
        onLease(current, lease) {
            if (current === id && !historyEnabled && !leaseOwner.owns(current))
                void leaseOwner.acquire(current, lease);
        },
    });
    const tracked = waiting
        ? tasks.tasks.find((t) => t.taskId === waiting)
        : undefined;
    const binding = useRef<string | null>(null);
    useEffect(() => {
        if (!tracked) return;
        const meta = chatProgress(tracked)?.meta;
        if (id || routeId) {
            setWaiting(undefined);
            return;
        }
        if (
            meta?.conversationId &&
            tracked.conversationId === meta.conversationId
        ) {
            if (binding.current === tracked.taskId) return;
            binding.current = tracked.taskId;
            if (meta.temporaryLease)
                void leaseOwner.acquire(
                    meta.conversationId,
                    meta.temporaryLease,
                );
            void view
                .refresh({
                    conversationId: meta.conversationId,
                    anchor: meta.assistantMessageId,
                })
                .finally(() => {
                    if (binding.current === tracked.taskId) {
                        binding.current = null;
                        setWaiting(undefined);
                    }
                });
        } else if (!isTaskActive(tracked.status)) {
            setWaiting(undefined);
            if (tracked.reason) onError(tracked.reason);
        }
    }, [tracked, id, routeId]);
    const policy = useSpaceResource<PurposePolicy>(
        accountId && spaceId && !options.modelPinned
            ? "/api/ai/model-defaults?spaceId=" + encodeURIComponent(spaceId)
            : null,
        spaces.epoch,
        accountId ?? "",
    );
    const [vision, setVision] = useState(false);
    const tools = space?.toolPreference === "off" ? {} : options.tools;
    const { data: capabilities, status, isCurrent } = options.runtime;
    const defaults = capabilities?.defaults;
    const purposes = chatPurposes({
        vision,
        tools,
        reasoningEffort: options.generation.reasoningEffort,
    });
    const preferred = preferredChatModel(purposes, policy.data?.defaults, defaults)
        ?? pickDefaultModelId(options.models);
    const target = options.models.find((m) => m.id === preferred);
    const automatic = !options.modelPinned;
    function recipientFor(purpose: ModelPurpose) {
        if (!automatic || options.lockedProviderId) return model;
        const id = preferredChatModel([purpose], policy.data?.defaults, defaults);
        return id !== undefined ? options.models.find((m) => m.id === id) : model;
    }
    const capable = (purpose: ModelPurpose) => {
        const recipient = recipientFor(purpose);
        return !!recipient && effectiveCapability(recipient, purpose);
    };
    const reasoningModel = recipientFor("reasoning");
    const effort = options.generation.reasoningEffort;
    const externalWebSearch = Boolean(capabilities?.webSearch?.externalConfigured ?? capabilities?.tools.webSearch);
    const lockedProviderId = options.lockedProviderId ?? null;
    const autoPool = useMemo(
        () =>
            lockedProviderId
                ? options.models.filter((m) => m.providerId === lockedProviderId)
                : options.models,
        [options.models, lockedProviderId],
    );
    // History can adapt to attachments only within the original provider.
    const baseAutoTarget = useMemo(() => {
        if (lockedProviderId) {
            if (model && model.providerId === lockedProviderId) return model;
            return null;
        }
        return target ?? null;
    }, [lockedProviderId, model, target]);
    const autoMatch = useMemo(
        () =>
            matchModelsForRequirements({
                models: autoPool,
                currentModel: baseAutoTarget,
                required: purposes,
                externalWebSearch,
                reasoningEffort: effort,
            }),
        [autoPool, baseAutoTarget, purposes, externalWebSearch, effort],
    );
    const autoTarget = useMemo(() => {
        if (!baseAutoTarget) return null;
        if (autoMatch.compatible) return baseAutoTarget;
        return autoMatch.sameProviderCandidate ?? baseAutoTarget;
    }, [baseAutoTarget, autoMatch]);
    const activeForGap = automatic && autoTarget ? autoTarget : model;
    const match = useMemo(
        () =>
            matchModelsForRequirements({
                models: options.models,
                currentModel: activeForGap,
                manualSuggestion: true,
                required: purposes,
                externalWebSearch,
                reasoningEffort: effort,
            }),
        [options.models, activeForGap, purposes, externalWebSearch, effort],
    );
    const capabilityLabels: Record<ModelPurpose, string> = {
        chat: "对话",
        vision: "识别图片",
        tools: "调用工具",
        reasoning: "推理",
        nativeWebSearch: "联网搜索",
        imageGeneration: "生成图片",
        imageEditing: "编辑图片",
    };
    const missingForDraft = match.missing;
    const invalidEffort = effort && missingForDraft.includes("reasoning");
    const suggestedModel = match.sameProviderCandidate ?? match.anyCandidate;
    const capabilityGap =
        !match.compatible && activeForGap && missingForDraft.length > 0
            ? {
                  reason: `当前模型不支持${missingForDraft.map((p) => capabilityLabels[p]).join("、")}`,
                  suggestedModel,
                  switchToSuggested: suggestedModel
                      ? () => options.onSelectModel?.(suggestedModel.id)
                      : undefined,
              }
            : null;
    const unsupported = "当前模型不支持本次请求，请更换模型或调整附件、工具和推理设置。";
    const scopeError =
        spaceId && !space
            ? spaces.loading
                ? "正在读取空间…"
                : (spaces.error ?? "空间不可用，请移出或重新选择。")
            : policy.error;
    const restricted = (selection?: ContextSelection) =>
        authSession && !authSession.isCurrent()
            ? "重新登录后才能发送。"
            : selection?.references?.some((ref) =>
                ref.type === "document" && !validDocumentRange(ref))
              ? "文档选区已失效，请重新选择。"
              : spaceId && !can("spaces", "send")
            ? "空间外发已暂停，可查看历史或新建独立对话。"
            : (selection?.sources?.length ||
                    selection?.references?.some(
                        (r) => r.type === "source",
                    )) &&
                !can("knowledge", "send")
              ? "资料外发已暂停，请移除资料后发送。"
              : !can("chat", "send") &&
                  (view.side ||
                      selection?.background ||
                      selection?.references?.some(
                          (r) =>
                              r.type === "conversation" || r.type === "message",
                      ))
                ? "引用对话和旁支已暂停，请移除引用或返回主线。"
                : null;
    const historyGuard = !accountId || draft.revoked
        ? "重新登录后才能发送。"
        : status === "failed"
          ? "请重试读取模型设置。"
          : status !== "ready" || (automatic && autoTarget && autoTarget.id !== model?.id) || !ready || policy.loading || !!(routeId && routeId !== id)
          ? "正在读取对话设置…"
          : scopeError ||
            (model && missingForDraft.some((purpose) => purpose !== "vision") ? unsupported : null) ||
            (view.side && !can("chat", "send")
                ? "旁支已暂停，请返回主线。"
                : waiting
                  ? "后台任务正在建立对话…"
                  : !model || !effectiveCapability(model, "chat")
                    ? "请选择可用的对话模型。"
                    : null);
    const guard =
        historyGuard ||
        (draft.superseded ? "草稿已在其他窗口更新，请先选择保留的版本。" : null) ||
        (vision && !match.compatible ? unsupported : null) ||
        restricted(editor.selection) ||
        editor.referenceError ||
        (editor.missingBackground
            ? "补充背景未保存，请重新填写或明确忽略。"
            : null) ||
        (editor.checking
            ? "正在确认引用权限…"
            : draft.missing
              ? "请重选或移除未恢复的附件。"
              : draft.invalid
                ? "请移除或重新选择失效引用。"
                : null);
    const delivery = useAskDelivery({
        accountId,
        conversation,
        messages,
        model,
        spaceId,
        space,
        historyEnabled,
        systemInstruction: conversation
            ? (conversation.systemInstruction ?? null)
            : options.instruction,
        tools,
        generation: options.generation,
        context: editor.selection,
        isCurrent,
        guard: guard ?? null,
        historyGuard: historyGuard ?? null,
        restricted,
        draftIdentity: draft.superseded ? draft.identity + ":conflict" : draft.identity,
        view,
        tasks,
        signalEpoch: epoch,
        onError,
        onPendingTask: (taskId) => {
            if (!id) setWaiting(taskId);
        },
        sendImmediate: options.sendImmediate,
        capture: draft.capture,
        expectsAttachments: () => !!draft.current?.attachments,
    });
    useLayoutEffect(() => {
        if (status !== "ready" || !automatic || !ready || !accountId || policy.loading || policy.error ||
            (routeId && routeId !== id) || delivery.busy || streaming) return;
        if (lockedProviderId && !autoTarget) return;
        if (autoTarget?.id !== model?.id) options.onDefault(autoTarget?.id ?? null);
    }, [status, automatic, ready, accountId, policy.loading, policy.error, routeId, id,
        delivery.busy, streaming, lockedProviderId, autoTarget?.id, model?.id]);
    const open = (conversationId: string, messageId?: string) => {
        setHome(null);
        options.closeDrawer();
        if (id === conversationId) {
            if (messageId) view.locate(messageId);
            else {
                view.back();
                void view.refresh();
            }
        } else if (routeId === conversationId && !messageId) {
            void options.retryOpen(conversationId);
        } else
            void navigate(
                routes.askConversation(conversationId) +
                    (messageId
                        ? "?message=" + encodeURIComponent(messageId)
                        : ""),
            );
    };
    const openDocument = (documentId: string) =>
        navigate(routes.home, { state: { openDocumentId: documentId } });
    function detach() {
        delivery.detach();
        binding.current = null;
        setWaiting(undefined);
        view.reset();
    }
    function reset() {
        detach();
        setHome(null);
        setImage(undefined);
        setMoving(undefined);
        setBring(undefined);
        setSideDraft(undefined);
        setPending(undefined);
        setNewSpace(null);
        setVision(false);
    }
    function prepare(value: NewDraft, replaceNotes = false) {
        draft.newDraft();
        setHome(null);
        options.closeDrawer();
        setNewSpace(value.temporary ? null : (value.spaceId ?? null));
        options.setHistoryEnabled(!value.temporary);
        // A carried selection owns its references. Workbench edits, including
        // removing the final document, explicitly replace that list.
        setPending({
            ...value,
            notes: replaceNotes || value.notes.length ? value.notes : undefined,
        });
    }
    function create(value: NewDraft) {
        if (id || routeId) {
            const state = aiHandoff?.offerDraft(value);
            if (!state) {
                onError("请先确认登录状态。");
                return;
            }
            void navigate(routes.ask, { state });
        } else prepare(value);
    }
    function apply(value: WorkbenchDraft) {
        if (!conversation) {
            if (value.spaceId && !historyEnabled) {
                onError("请先切换为保留历史的对话。");
                return;
            }
            if ((value.spaceId ?? null) !== spaceId) {
                prepare({ ...value, selection: editor.selection }, true);
                return;
            }
        }
        editor.replace(value.draft, editor.selection, value.notes);
        if (value.image)
            setImage({ id: createRandomId(), prompt: value.draft });
        if (value.tool)
            options.setTools((old) => ({ ...old, [value.tool!]: true }));
    }
    useEffect(() => {
        if (routeId || id || !accountId || !ready) return;
        const value = aiHandoff?.takeDraft(location.state);
        if (value) prepare(value);
    }, [routeId, id, accountId, ready, aiHandoff, location.state]);
    useLayoutEffect(() => {
        if (!pending || id || routeId) return;
        setPending(undefined);
        editor.replace(
            pending.draft,
            pending.selection ?? {},
            pending.notes,
            true,
        );
        if (pending.image)
            setImage({ id: createRandomId(), prompt: pending.draft });
        if (pending.tool)
            options.setTools((old) => ({ ...old, [pending.tool!]: true }));
    }, [pending, id, routeId]);
    useLayoutEffect(() => {
        if (!view.side || !sideDraft) return;
        setSideDraft(undefined);
        editor.replace(sideDraft.text, sideDraft.selection);
    }, [view.side, sideDraft]);
    useLayoutEffect(() => {
        if (!bring || view.side) return;
        setBring(undefined);
        const current = editor.getSelection();
        editor.update({
            ...current,
            references: [
                ...(current.references ?? []),
                ...bring.map((messageId) => ({
                    type: "message" as const,
                    id: messageId,
                    policy: "once" as const,
                })),
            ],
        });
    }, [bring, view.side]);
    async function applyHistoryMode(row: AiConversationDto, historyEnabled: boolean) {
        const start = epoch.current;
        try {
            const result = await api<AiConversationDto>(conversationUrl(row.id), json("PATCH", {
                historyEnabled,
                confirmTemporary: !historyEnabled,
                expectedRevision: row.revision ?? 0,
            }));
            // Storage belongs to the original account even if its view is gone.
            if (!result.historyEnabled) draft.forget(row.id);
            if (start !== epoch.current) return;
            if (result.historyEnabled) leaseOwner.forget();
            else void leaseOwner.acquire(result.id, result.temporaryLease);
            setData((data) => mergeScope(data, result));
            refreshHistory();
        } catch (error) {
            if (start === epoch.current) onError(errorMessage(error));
        }
    }
    const move = (row: AiConversationDto) => {
        options.closeDrawer();
        setMoving(row);
    };
    const moved = (row: AiConversationDto) => {
        if (id === row.id) {
            if (row.historyEnabled) leaseOwner.forget();
            setData((data) => mergeScope(data, row));
        }
        refreshHistory();
    };
    return {
        can,
        conversation,
        messages,
        space,
        spaceId,
        names,
        spaces,
        historyEnabled,
        view,
        tasks,
        editor,
        delivery,
        guard,
        capabilityGap,
        clearReasoning: invalidEffort && status === "ready" ? options.clearReasoning : undefined,
        home,
        setHome,
        moving,
        setMoving,
        move,
        moved,
        applyHistoryMode,
        image,
        branchId,
        waiting,
        refreshHistory,
        routeMessage,
        open,
        openDocument,
        reset,
        apply,
        create,
        setNewSpace,
        makeIndependent() {
            draft.makeIndependent();
            setNewSpace(null);
        },
        setBring,
        setSideDraft,
        carry: (selection: ContextSelection, temporary: boolean) =>
            create({
                selection,
                temporary,
                draft: "",
                notes: [],
                spaceId: temporary ? undefined : (spaceId ?? undefined),
            }),
        onError,
        models: options.models,
        setVision,
        supportsVision: capable("vision"),
        supportsTools: capable("tools"),
        supportsNativeSearch: capable("nativeWebSearch"),
        reasoningModel: reasoningModel && effectiveCapability(reasoningModel, "reasoning")
            ? reasoningModel : null,
        model,
        streaming,
        owner: accountId,
    };
}
export type AskSession = ReturnType<typeof useAskSession>;
