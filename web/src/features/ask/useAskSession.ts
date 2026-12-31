import { useAiAccess } from "./ai-access.tsx";
import type { AskFeedback } from "./useAskFeedback.ts";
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
import { selectContextReferences, type ContextSelection } from "@shared/ai/context.ts";
import {
    automaticCapability,
    chatPurposes,
    effectiveCapability,
    incompatibleToolsForModel,
    matchModelsForRequirements,
    preferredChatModel,
    pickDefaultAiModel,
    type ModelPurpose,
    type PurposePolicy,
    type ReconcilableToolKey,
} from "@shared/ai/capability.ts";
import { isTaskActive, type TaskSnapshot } from "@shared/ai/tasks.ts";
import type { ImageRequest } from "@shared/ai/image-studio.ts";
import type { StudioDraft } from "./ImageMessage.tsx";
import { useImageWorkspace } from "./useImageWorkspace.ts";
import { uncertainOutcome } from "./GenerationStatus.tsx";
import { sanitizeFailureReason } from "./assistant-message-adapter.ts";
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
import { chatProgress, isDiscardedImageTask, useChatTasks } from "./useChatTasks.ts";
import { conversationUrl, useConversationView } from "./useConversationView.ts";
import { conversationRevision } from "./useConversationHistory.ts";
import { useAskDraft } from "./useAskDraft.ts";
import type { useAskCapabilities } from "./useAskCapabilities.ts";
import { useAskDelivery } from "./useAskDelivery.ts";
import { useSpaces } from "./SpaceNavigator.tsx";
import { useSpaceResource } from "./space-resource.ts";
import type { useConversationInteraction } from "./useConversationInteraction.ts";

function mergeScope(data: ConversationFullData | null, result: AiConversationDto) {
    if (!data || data.conversation.id !== result.id) return data;
    const row = data.conversation;
    if ((row.revision ?? 0) > (result.revision ?? 0)) return data;
    return {
        ...data,
        conversation: {
            ...row,
            ...conversationRevision(row, result),
            // Moving or converting clears the persisted background in the same transaction.
            ...((row.spaceId ?? null) !== (result.spaceId ?? null) || row.historyEnabled !== result.historyEnabled
                ? { pinnedReferences: undefined, summaryThroughId: undefined } : {}),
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
    navigationPending: () => boolean;
    data: ConversationFullData | null;
    setData: React.Dispatch<React.SetStateAction<ConversationFullData | null>>;
    loadHistory: () => Promise<void>;
    leaseOwner: TemporaryLeaseOwner;
    streaming: boolean;
    localTaskId?: string;
    epoch: React.MutableRefObject<number>;
    inputRef: React.MutableRefObject<string>;
    attachments: React.MutableRefObject<number>;
    replaceDraft: (text: string) => void;
    closeDrawer: () => void;
    feedback: AskFeedback;
    sendImmediate: UseAskStreamResult["sendChatRequest"];
    historyEnabled: boolean;
    setHistoryEnabled: (v: boolean) => void;
    instruction: string | null;
    requestDraftSwitch: (proceed: () => void) => void;
    onDraftSwitch: () => void;
    retryOpen: (id: string) => Promise<void>;
    onImageReturn?: () => void;
    tools: ToolsConfig;
    userToolDefaults?: ToolsConfig;
    choice: ReturnType<typeof useConversationInteraction>;
    saveDefaults: () => Promise<void>;
    manageModels?: () => void;
    generation: GenerationConfig;
    models: AiModelDto[];
    recipient: (leaf: string | null) => {
        model: AiModelDto | null;
        modelPinned: boolean;
        lockedProviderId?: string | null;
    } | undefined;
    runtime: ReturnType<typeof useAskCapabilities>;
    clearReasoning: () => void;
    onDefault: (id: string | null) => void;
}
const capabilityLabels: Record<ModelPurpose, string> = {
    chat: "对话",
    vision: "识别图片",
    tools: "调用工具",
    reasoning: "推理",
    nativeWebSearch: "联网搜索",
    imageGeneration: "生成图片",
    imageEditing: "编辑图片",
};
const emptyMessages: ConversationFullData["messages"] = [];
const imageBindingGuard = "正在读取图片任务所属对话，请稍后再发送。";

const imagePendingGuard = "图片任务尚未确认，请先在图片创作中核实。";
type LocalImageRequest = ImageRequest & { sourceTaskId?: string };

function unstartedImage(task: TaskSnapshot) {
    return task.progress === null && !task.attempts.length && !uncertainOutcome(task) &&
        (isTaskActive(task.status) || task.status === "failed" || task.status === "cancelled");
}

function turnScope(
    context: ContextSelection,
    pins: AiConversationDto["pinnedReferences"],
    tools: ToolsConfig,
) {
    const { excerpts, references } = selectContextReferences(context, pins);
    // An explicit reading scope replaces broad document search, not the user's preference.
    const scoped = tools.documents && (context.sources?.length || references.length);
    return { excerpts, tools: scoped ? { ...tools, documents: false } : tools };
}

function replaysImage(
    nodes: ReadonlyMap<string, ConversationFullData["messages"][number]>,
    leaf: string | null | undefined,
    context: ContextSelection,
    excerpts: ReadonlySet<string>,
    summaryThroughId?: string,
) {
    if (context.mode === "strict" || context.excludeHistoricalImages) return false;
    const boundary = !context.skipSummary && !context.omittedIds?.length && !context.excludeMemoryIds?.length &&
        !excerpts.size
        ? summaryThroughId : undefined;
    let cursor = leaf;
    for (let remaining = nodes.size; cursor && cursor !== boundary && remaining; remaining--) {
        const message = nodes.get(cursor);
        if (!message) break;
        if (message.role === "user" && !message.excluded && message.status !== "failed" && message.status !== "streaming" &&
            !excerpts.has(cursor) &&
            (message.hasImageInput || message.parts?.some(p => p.type === "attachment" && p.mimeType.startsWith("image/"))))
            return true;
        cursor = message.parentMessageId;
    }
    return false;
}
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
        feedback,
        ready,
    } = options;
    const { action: onError, history: historyError, report } = feedback.channel;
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
    const imageDraft = useRef(false);
    const [imageVisit, setImageVisit] = useState(0);
    const submissions = useRef(new Map<string, LocalImageRequest>());
    const [adoptingImage, setAdoptingImage] = useState<string>();
    const [returningImage, setReturningImage] = useState<{ aiTicket: string }>();
    const [imageSurface, setImageSurface] = useState<"inline" | "generate" | "edit">();
    const [image, setImage] = useState<{
        id: string; kind: "generate" | "gallery"; prompt?: string; draft?: StudioDraft;
    }>();
    function openImage(kind: "generate" | "gallery", prompt?: string) {
        if (kind === "generate" && view.side) {
            onError("请返回主线后生成图片，单独讨论不会写入主线。");
            return;
        }
        setImage({ id: createRandomId(), kind, prompt });
    }
    const firstImage = useRef<{ owner: string; taskId: string; payload: LocalImageRequest } | null>(null);
    function abandonImageReturn() {
        imageTarget.current = null;
        firstImage.current = null;
        setReturningImage(undefined);
    }
    function resetImages() {
        abandonImageReturn();
        submissions.current.clear();
        setImageVisit((visit) => visit + 1);
        setImageSurface(undefined);
        setAdoptingImage(undefined);
        imageDraft.current = false;
        setImage(undefined);
    }
    const autoSend = useRef<{
        owner: string;
        spaceId: string;
        text: string;
        epoch: number;
        version: unknown;
        selection: ContextSelection;
    } | null>(null);
    const [researchId, setResearchId] = useState<string>();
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
        onRead: feedback.channel.read,
        onMissing(requested) {
            // A queued first image can lose its empty conversation before we
            // receive the terminal task. Only the initiating editor follows it.
            const first = firstImage.current;
            if (!first || first.owner !== accountId || first.taskId !== requested ||
                id !== requested || !submissions.current.has(requested)) return;
            const { payload } = first;
            draft.followImage(null, payload.spaceId ? "space:" + payload.spaceId : null);
            setNewSpace(payload.spaceId);
            options.setHistoryEnabled(payload.historyEnabled);
            setAdoptingImage(requested);
        },
        routeId,
        routeMessage,
        isStreaming: streaming,
        hasUnsent: () =>
            !!(
                inputRef.current.trim() ||
                attachments.current ||
                imageDraft.current ||
                editor.draft.current?.refs.length ||
                editor.draft.current?.limits
            ),
    });
    const branchId = view.side ? `side:${view.side.id}` : view.leaf;
    const { loadHistory } = options;
    const refreshHistory = useCallback(() => {
        void loadHistory().catch((error) => historyError(errorMessage(error)));
    }, [loadHistory, historyError]);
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
        resourceEpoch: spaces.catalogEpoch,
        temporary: !historyEnabled,
        inputRef,
        replaceDraft: options.replaceDraft,
        requestDraftSwitch: options.requestDraftSwitch,
        onNewDraft() {
            detach();
            options.onDraftSwitch();
            resetImages();
            if (!routeId) feedback.channel.newDraft();
        },
    });
    const { draft } = editor;
    const studio = useImageWorkspace(draft.imageDraftIdentity + ":" + imageVisit);
    // A receipt can arrive before React commits the adoption guard, or after
    // a different draft has replaced the initiating editor.
    const imageTarget = useRef<{ store: typeof studio.store; id: string | null; adopting?: string } | null>(null);
    useLayoutEffect(() => {
        imageTarget.current = { store: studio.store, id, adopting: id ? undefined : adoptingImage };
        return () => { imageTarget.current = null; };
    }, [studio.store, id, adoptingImage]);
    const interactionError = options.choice.error;
    useEffect(() => {
        if (interactionError) void view.refresh();
    }, [interactionError]);
    const tasks = useChatTasks({
        accountId,
        historyEnabled,
        conversationId: id,
        epoch: spaces.catalogEpoch,
        onSettled(task) {
            refreshHistory();
            if (!streaming && id && task.conversationId === id)
                void view.refresh();
            else if (!id && adoptingImage && imageTarget.current?.adopting === adoptingImage &&
                task.conversationId === adoptingImage)
                void view.refresh({ conversationId: adoptingImage });
        },
        onLease(current, lease) {
            if (current === id && !historyEnabled && !leaseOwner.owns(current))
                void leaseOwner.acquire(current, lease);
        },
    });
    useEffect(() => {
        if (options.localTaskId) tasks.invalidateTask(options.localTaskId);
    }, [options.localTaskId, tasks.invalidateTask]);
    function currentTask(kind: "chat" | "research") {
        if (!id) return;
        if (tasks.running?.kind === kind) return tasks.running;
        return tasks.tasks.find((task) => task.kind === kind && task.conversationId === id && isTaskActive(task.status));
    }
    const chatTask = currentTask("chat");
    const researchTask = currentTask("research");
    const remoteAnswer = !streaming && chatTask ? chatProgress(chatTask)?.meta?.assistantMessageId : undefined;
    useEffect(() => {
        if (remoteAnswer && !data?.messages.some((m) => m.id === remoteAnswer && !m.unloaded))
            void view.refresh();
    }, [remoteAnswer, id]);
    const activeConversationIds = useMemo(() => {
        if (!id || !streaming || tasks.activeConversationIds.has(id)) return tasks.activeConversationIds;
        return new Set(tasks.activeConversationIds).add(id);
    }, [streaming, id, tasks.activeConversationIds]);
    const recipient = options.recipient(view.recipientLeaf);
    const model = recipient?.model ?? null;
    const automatic = recipient?.modelPinned === false;
    const lockedProviderId = recipient?.lockedProviderId;
    const policy = useSpaceResource<PurposePolicy>(
        accountId && spaceId && automatic
            ? "/api/ai/model-defaults?spaceId=" + encodeURIComponent(spaceId)
            : null,
        spaces.catalogEpoch,
        accountId ?? "",
    );
    const [draftVision, setVision] = useState(false);
    // The composer clears attachments while submission is pending. A new
    // draft must not change the recipient of the already submitted request.
    const [heldVision, setHeldVision] = useState<boolean>();
    const nodes = useMemo(() => new Map(messages.map(m => [m.id, m])), [messages]);
    const leaf = view.leaf;
    const summary = view.side || leaf !== conversation?.activeLeafMessageId ? undefined : conversation?.summaryThroughId;
    const toolsBlocked = space?.toolPreference === "off"
        ? "此空间已关闭工具"
        : editor.selection.mode === "strict" ? "仅依据资料时不使用其他工具" : null;
    const rawTools = toolsBlocked ? {} : options.tools;
    const pins = conversation?.pinnedReferences;
    const routingTurn = useMemo(
        () => turnScope(editor.selection, pins, rawTools),
        [editor.selection, pins, rawTools],
    );
    const historyVision = useMemo(
        () => replaysImage(nodes, leaf, editor.selection, routingTurn.excerpts, summary),
        [nodes, leaf, editor.selection, routingTurn.excerpts, summary],
    );
    const vision = heldVision ?? (draftVision || historyVision);
    const { data: capabilities, status, isCurrent } = options.runtime;
    const defaults = capabilities?.defaults;
    const effort = options.generation.reasoningEffort;
    const {
        documents: routingDocs,
        apps: routingApps,
        images: routingImages,
        webSearch: routingWebSearch,
    } = routingTurn.tools;
    const routingPurposes = useMemo(
        () =>
            chatPurposes({
                vision,
                tools: {
                    documents: routingDocs,
                    apps: routingApps,
                    images: routingImages,
                    webSearch: routingWebSearch,
                },
                reasoningEffort: effort,
            }),
        [vision, routingDocs, routingApps, routingImages, routingWebSearch, effort],
    );
    const scoped = policy.data?.defaults;
    function defaultFor(requested: ModelPurpose[]) {
        const preferred = preferredChatModel(requested, scoped, defaults);
        return preferred === undefined ? pickDefaultAiModel(options.models, capabilities?.withdrawnDefault)
            : options.models.find(m => m.id === preferred) ?? null;
    }
    const target = defaultFor(routingPurposes);
    const choice = options.choice;
    const externalWebSearch = Boolean(capabilities?.webSearch?.externalConfigured ?? capabilities?.tools.webSearch);
    function nativeProblem(candidate: AiModelDto, required: ModelPurpose[]) {
        return automatic && required.includes("nativeWebSearch") &&
            (scoped?.nativeWebSearch ?? defaults?.nativeWebSearch) === candidate.id &&
            !effectiveCapability(candidate, "nativeWebSearch")
            ? "默认模型的原生联网不可用，请重新选择模型或关闭联网搜索。" : null;
    }
    const automaticTarget = useCallback((preferred: AiModelDto | null, required: ModelPurpose[]) => {
        // Historical recipients may adapt only within the original provider.
        const base = lockedProviderId ? model?.providerId === lockedProviderId ? model : null : preferred;
        if (!base) return null;
        if (!lockedProviderId && preferredChatModel(required, scoped, defaults) !== undefined && !automaticCapability(base, "chat")) {
            return base;
        }
        const candidate = matchModelsForRequirements({
            models: options.models, currentModel: base, required, externalWebSearch, reasoningEffort: effort,
        }).sameProviderCandidate;
        return candidate ?? base;
    }, [lockedProviderId, model, options.models, externalWebSearch, effort, scoped, defaults]);
    const autoTarget = useMemo(() => automatic ? automaticTarget(target, routingPurposes) : null,
        [automatic, automaticTarget, target, routingPurposes]);
    const activeForGap = automatic && autoTarget ? autoTarget : model;
    const adaptInheritedTools = useCallback(
        (
            candidate: AiModelDto | null,
            baseTools: ToolsConfig,
            scopedTools: ToolsConfig,
            required: ModelPurpose[],
        ): ToolsConfig => {
            if (!candidate || !options.userToolDefaults) return baseTools;
            const inheritedKeys = (["documents", "apps", "webSearch"] as const).filter(
                (key) =>
                    Boolean(options.userToolDefaults?.[key]) &&
                    choice.value.tools?.[key] === undefined,
            );
            if (!inheritedKeys.length) return baseTools;
            const eligibleKeys: ReconcilableToolKey[] = nativeProblem(candidate, required)
                ? inheritedKeys.filter((key) => key !== "webSearch")
                : [...inheritedKeys];
            if (!eligibleKeys.length) return baseTools;
            const adaptedOff = incompatibleToolsForModel({
                model: candidate,
                tools: scopedTools,
                externalWebSearch,
                eligibleKeys,
            });
            // Keep UI switches/chips consistent when turnScope hid documents on a non-tool model.
            if (
                !effectiveCapability(candidate, "tools") &&
                baseTools.documents &&
                eligibleKeys.includes("documents") &&
                !adaptedOff.includes("documents")
            ) {
                adaptedOff.push("documents");
            }
            if (!adaptedOff.length) return baseTools;
            const next: ToolsConfig = { ...baseTools };
            for (const key of adaptedOff) next[key] = false;
            return next;
        },
        [
            options.userToolDefaults,
            choice.value.tools,
            externalWebSearch,
            automatic,
            scoped?.nativeWebSearch,
            defaults?.nativeWebSearch,
        ],
    );
    const adaptedTools = useMemo<ToolsConfig>(
        () => adaptInheritedTools(activeForGap, rawTools, routingTurn.tools, routingPurposes),
        [adaptInheritedTools, activeForGap, rawTools, routingTurn.tools, routingPurposes],
    );
    const tools = adaptedTools;
    const turn = useMemo(
        () => turnScope(editor.selection, pins, adaptedTools),
        [editor.selection, pins, adaptedTools],
    );
    const { documents, apps, images, webSearch } = turn.tools;
    const purposes = useMemo(
        () =>
            chatPurposes({
                vision,
                tools: { documents, apps, images, webSearch },
                reasoningEffort: effort,
            }),
        [vision, documents, apps, images, webSearch, effort],
    );
    const spacePurpose = purposes.find((key) => scoped?.[key] !== undefined);
    const userPurpose = purposes.find((key) => defaults?.[key] !== undefined);
    const source = lockedProviderId
        ? choice.value.modelPk === undefined ? "沿用上次模型" : "自动 · 原服务商"
        : !automatic
        ? choice.value.modelPk === undefined ? "沿用上次模型" : "固定在此对话"
        : spacePurpose ? "自动 · 空间专项"
          : userPurpose ? "自动 · 个人专项"
          : scoped?.chat !== undefined ? "自动 · 空间对话默认"
          : defaults?.chat !== undefined ? "自动 · 个人对话默认"
          : target?.isDefault ? "自动 · 服务商默认对话"
          : capabilities?.withdrawnDefault ? "默认对话模型已下架"
          : "自动 · 可用对话模型";
    function recipientFor(purpose: ModelPurpose) {
        if (!automatic || lockedProviderId) return model;
        const id = preferredChatModel([purpose], policy.data?.defaults, defaults);
        return id !== undefined ? options.models.find((m) => m.id === id) : model;
    }
    const capable = (purpose: ModelPurpose) => {
        const recipient = recipientFor(purpose);
        return !!recipient && effectiveCapability(recipient, purpose);
    };
    const reasoningModel = recipientFor("reasoning");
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
    const isHistoryOnlyVision = historyVision && !draftVision;
    const incompatibility = useCallback((candidate: AiModelDto) => {
        const { missing } = matchModelsForRequirements({
            models: [], currentModel: candidate, required: purposes, externalWebSearch, reasoningEffort: effort,
        });
        if (!missing.length) return;
        const blocking = missing.filter((p) => p === "chat" || p === "vision");
        const adjustable = missing.filter((p) => p !== "chat" && p !== "vision");
        const parts: string[] = [];
        if (blocking.length) {
            parts.push(
                "不支持" +
                    blocking
                        .map((p) =>
                            p === "vision" && isHistoryOnlyVision ? "历史图片" : capabilityLabels[p],
                        )
                        .join("、"),
            );
        }
        if (adjustable.length) {
            const prefix =
                !adjustable.includes("reasoning") || !effectiveCapability(candidate, "reasoning")
                    ? "切换后关闭"
                    : "切换后调整";
            parts.push(prefix + adjustable.map((p) => capabilityLabels[p]).join("、"));
        }
        return parts.join(" · ");
    }, [purposes, externalWebSearch, effort, isHistoryOnlyVision]);
    const missingForDraft = match.missing;
    const invalidEffort = effort && missingForDraft.includes("reasoning");
    const suggestedModel = match.sameProviderCandidate ?? match.anyCandidate;
    const explicitIncompatibleTools = activeForGap
        ? incompatibleToolsForModel({ model: activeForGap, tools: adaptedTools, externalWebSearch })
        : [];
    const disableToolsLabel =
        explicitIncompatibleTools.length === 1 && explicitIncompatibleTools[0] === "webSearch"
            ? "关闭联网搜索"
            : "关闭不兼容工具";
    const missingLabels = missingForDraft
        .map((p) =>
            p === "vision" && isHistoryOnlyVision ? "历史图片" : capabilityLabels[p],
        )
        .join("、");
    const pendingChatVerification = Boolean(
        activeForGap?.capabilityStates?.chat?.availability === "tentative" &&
            missingForDraft.some(
                (p) => p !== "chat" && activeForGap.capabilityStates?.[p]?.declared,
            ),
    );
    const capabilityReason = pendingChatVerification
        ? `当前模型尚未核实对话能力，暂无法使用${missingLabels}，请先在模型设置中验证对话能力`
        : missingForDraft.length === 1 && missingForDraft[0] === "vision" && isHistoryOnlyVision
          ? "当前模型不支持对话中的历史图片"
          : `当前模型不支持${missingLabels}`;
    const unsupported = "当前模型不支持本次请求，请更换模型或调整附件、工具和推理设置。";
    const scopeError =
        spaceId && !space
            ? spaces.loading
                ? "正在读取空间…"
                : (spaces.error ?? "空间不可用，请移出或重新选择。")
            : policy.error;
    function imageGuard() {
        if (id) return null;
        if (adoptingImage || imageTarget.current?.adopting) return imageBindingGuard;
        const { phase, pending } = studio.store.snapshot();
        return phase || pending ? imagePendingGuard : null;
    }
    const restricted = (selection?: ContextSelection) =>
        authSession && !authSession.isCurrent()
            ? "重新登录后才能发送。"
            : imageGuard() ?? (selection?.references?.some((ref) =>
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
                      selection?.excerptMessageIds?.length ||
                      selection?.references?.some(
                          (r) =>
                              r.type === "conversation" || r.type === "message",
                      ))
                ? "引用对话和旁支已暂停，请移除引用或返回主线。"
                : null);
    const historyGuard = !accountId || draft.revoked
        ? "重新登录后才能发送。"
        : imageGuard() ?? (choice.saving ? "正在保存对话设置…"
        : choice.error ? "对话设置未保存，请核对最新设置后重试。"
        : status === "failed"
          ? "请重试读取模型设置。"
          : !recipient || status !== "ready" || (automatic && autoTarget && autoTarget.id !== model?.id) || !ready || policy.loading || !!(routeId && routeId !== id)
          ? "正在读取对话设置…"
          : scopeError ||
            (view.side && !can("chat", "send")
                ? "旁支已暂停，请返回主线。"
                : !automatic && (!model || !effectiveCapability(model, "chat"))
                    ? "请选择可用的对话模型。"
                    : null));
    const guard =
        historyGuard ||
        (draft.superseded ? "草稿已在其他窗口更新，请先选择保留的版本。" : null) ||
        (!model || !(automatic ? automaticCapability(model, "chat") : effectiveCapability(model, "chat")) ? "请选择可用的对话模型。"
            : nativeProblem(model, purposes) ?? (!match.compatible ? unsupported : null)) ||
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
        tools: turn.tools,
        interaction: historyEnabled && can("chat", "write") ? choice.value : undefined,
        // A historical branch binds the provider. Asking the server to route
        // by account defaults instead would reject a non-default recipient.
        automaticModel: automatic && !lockedProviderId,
        draftVision,
        routeHistory(original, previous, attachments) {
            const baseTools =
                space?.toolPreference === "off" || previous.mode === "strict" ? {} : rawTools;
            const { tools: rawHistoryTools, excerpts } = turnScope(previous, pins, baseTools);
            const hasVision =
                attachments?.some(a => a.type === "image") ||
                replaysImage(nodes, original.parentMessageId, previous, excerpts);
            const routingRequested = chatPurposes({
                vision: hasVision,
                tools: rawHistoryTools,
                reasoningEffort: effort,
            });
            const recipient = automatic ? automaticTarget(defaultFor(routingRequested), routingRequested) : model;
            // Retrying from another cursor must not silently reroute the original question.
            if (automatic && original.status === "failed" && original.modelId &&
                original.providerId !== recipient?.providerId) return { model: null, tools: rawHistoryTools };
            const historyTools = adaptInheritedTools(
                recipient,
                rawHistoryTools,
                rawHistoryTools,
                routingRequested,
            );
            const requested = chatPurposes({
                vision: hasVision,
                tools: historyTools,
                reasoningEffort: effort,
            });
            const compatible = recipient && !nativeProblem(recipient, requested) && matchModelsForRequirements({
                models: [], currentModel: recipient, required: requested, externalWebSearch, reasoningEffort: effort,
            }).compatible;
            return { model: compatible ? recipient : null, tools: historyTools };
        },
        onAdopt: choice.adopt,
        inheritedTools: (["documents", "apps", "webSearch"] as const)
            .filter((tool) => rawTools[tool] && choice.value.tools?.[tool] === undefined),
        holdVision: (hold) => setHeldVision(hold ? vision : undefined),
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
        onError: feedback.channel.send,
        sendImmediate: options.sendImmediate,
        capture: draft.capture,
        getDraftVersion: draft.getVersion,
        resourceEpoch: spaces.catalogEpoch,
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
        } else if (conversationId === adoptingImage && !messageId) {
            void view.refresh({ conversationId });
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
    function imageSubmitted(task: TaskSnapshot, payload: ImageRequest, sourceTaskId?: string) {
        const origin = imageTarget.current;
        if (!origin || origin.store !== studio.store || origin.id !== id || origin.adopting ||
            (id && task.conversationId !== id)) return;
        const local = sourceTaskId ? { ...payload, sourceTaskId } : payload;
        if (task.conversationId && unstartedImage(task))
            submissions.current.set(task.taskId, local);
        tasks.track(task);
        refreshHistory();
        const target = task.conversationId;
        if (!target) {
            if (!payload.conversationId && isDiscardedImageTask(task))
                setImage({ id: createRandomId(), kind: "generate", draft: {
                    ...local, recoveryReason: task.reason ? sanitizeFailureReason(task.reason) : "图片任务未启动，已恢复草稿。",
                } });
            return;
        }
        if (!payload.conversationId && accountId && target === task.taskId)
            firstImage.current = { owner: accountId, taskId: task.taskId, payload: local };
        // A newly bound URL is not a user navigation. Adopt the authorized
        // conversation in place, without resetting the chat runtime or files.
        if (!id) {
            origin.adopting = target;
            setAdoptingImage(target);
        }
        // An image writes to the active branch. A sibling selected for
        // reading keeps its own chat draft, even after the image completes.
        if (!id || (!view.current && view.navigationCurrent())) {
            draft.followImage(target, task.taskId);
            view.follow(target, task.taskId, true);
        }
        void view.refresh({ conversationId: target });
    }
    useLayoutEffect(() => {
        if (id !== adoptingImage || !id) return;
        setAdoptingImage(undefined);
        if (!historyEnabled && !leaseOwner.owns(id)) void leaseOwner.acquire(id);
    }, [id, adoptingImage, historyEnabled, leaseOwner]);
    useEffect(() => {
        // During reauthorization the list is empty, including recently failed
        // tasks. Only positive terminal or revocation evidence retires a draft.
        for (const [taskId, payload] of submissions.current) {
            const task = tasks.tasks.find((item) => item.taskId === taskId);
            if (tasks.revokedImageIds.has(taskId) || payload.spaceId !== spaceId ||
                payload.historyEnabled !== historyEnabled || (task && !unstartedImage(task)))
                submissions.current.delete(taskId);
        }
    }, [tasks.tasks, tasks.revokedImageIds, spaceId, historyEnabled]);
    function canRecoverImage(taskId: string) {
        const payload = submissions.current.get(taskId);
        if (!id || !payload || view.side || !can("images", "send") || (spaceId && !can("spaces", "send")) ||
            payload.spaceId !== spaceId || payload.historyEnabled !== historyEnabled || tasks.revokedImageIds.has(taskId)) return false;
        const task = tasks.tasks.find((item) => item.taskId === taskId);
        return !!task && task.conversationId === id && !isTaskActive(task.status) && unstartedImage(task) &&
            (!task.expiresAt || task.expiresAt > Date.now());
    }
    function recoverImage(taskId: string) {
        if (!canRecoverImage(taskId)) return;
        setImage({ id: createRandomId(), kind: "generate", draft: {
            ...submissions.current.get(taskId)!, recoveredTaskId: taskId,
        } });
    }
    function restoreUnstartedFirstImage() {
        const first = firstImage.current;
        if (!first || first.owner !== accountId || !aiHandoff ||
            (routeId ? first.taskId !== routeId : first.taskId !== (id ?? adoptingImage))) return;
        const task = tasks.tasks.find((item) => item.taskId === first.taskId);
        if (!task || isTaskActive(task.status)) return;
        firstImage.current = null;
        // The server discards the empty conversation if the task never started.
        // Return only the initiating window's draft, never its contents in the URL.
        if (!isDiscardedImageTask(task)) return;
        const { payload } = first;
        const state = aiHandoff.offerDraft({
            draft: "", notes: [], spaceId: payload.spaceId ?? undefined,
            temporary: !payload.historyEnabled,
            imageRecovery: {
                draft: payload,
                reason: task.reason ? sanitizeFailureReason(task.reason) : "图片任务未启动，已恢复草稿。",
            },
        });
        if (!state) return;
        draft.followImage(null, payload.spaceId ? "space:" + payload.spaceId : null);
        leaseOwner.forget();
        view.reset();
        if (imageTarget.current) imageTarget.current.adopting = undefined;
        setAdoptingImage(undefined);
        setReturningImage(state);
        setNewSpace(payload.spaceId);
        options.setHistoryEnabled(payload.historyEnabled);
        options.onImageReturn?.();
        setData(null);
        return true;
    }
    useLayoutEffect(() => {
        // Run one navigation decision per commit. A cancelled leave may resume
        // recovery while the last successful read still names the discarded row.
        if (!ready || options.navigationPending() || returningImage) return;
        if (restoreUnstartedFirstImage()) return;
        if (id && !routeId) void navigate(routes.askConversation(id), { replace: true });
    }, [accountId, routeId, id, adoptingImage, tasks.tasks, aiHandoff, ready, options.navigationPending, returningImage]);
    useLayoutEffect(() => {
        if (returningImage && !id && !options.navigationPending())
            void navigate(routes.ask, { replace: true, state: returningImage });
    }, [returningImage, id, options.navigationPending]);
    useLayoutEffect(() => {
        if (feedback.messages.recovered) report("recovered", null);
    }, [draft.identity]);
    function recoverQuestion(text: string) {
        const current = inputRef.current;
        if (text !== current) {
            const restored = current + (current && !current.endsWith("\n") ? "\n" : "") + text;
            // A text recovery must not replace the live attachment or reference selection.
            editor.onDraftChange(restored);
            options.replaceDraft(restored);
        }
        if (!delivery.reviewRequired) report("send", null);
        report("recovered", "仅找回提问文字，请重新核对附件与引用。");
    }
    const openDocument = (documentId: string) =>
        navigate(routes.home, { state: { openDocumentId: documentId } });
    function detach() {
        delivery.detach();
        autoSend.current = null;
        setResearchId(undefined);
        view.reset();
    }
    function reset() {
        detach();
        setHome(null);
        resetImages();
        setMoving(undefined);
        setBring(undefined);
        setSideDraft(undefined);
        setPending(undefined);
        setNewSpace(null);
        setVision(false);
    }
    function prepare(value: NewDraft, replaceNotes = false) {
        options.requestDraftSwitch(() => {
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
    // An unnamed first send owns a snapshot until the server binds it. A local
    // change in this interval would otherwise disappear when the saved row arrives.
    const bindingChat = !id && !!(delivery.busy || streaming);
    const bindingChoices = bindingChat || (!id && !!adoptingImage);
    const capabilityGap =
        !match.compatible && activeForGap && missingForDraft.length > 0
            ? {
                  reason: capabilityReason,
                  suggestedModel,
                  switchToSuggested: suggestedModel && !bindingChoices && !choice.saving
                      ? () => choice.change({ ...choice.value, modelPk: suggestedModel.id })
                      : undefined,
                  disableIncompatibleTools:
                      explicitIncompatibleTools.length > 0 && !bindingChoices && !choice.saving
                          ? () => {
                                const nextTools: ToolsConfig = { ...adaptedTools };
                                for (const key of explicitIncompatibleTools) {
                                    nextTools[key] = false;
                                }
                                choice.changeTools(nextTools, adaptedTools);
                            }
                          : undefined,
                  disableToolsLabel: explicitIncompatibleTools.length > 0 ? disableToolsLabel : undefined,
                  excludeHistoricalImages:
                      missingForDraft.includes("vision") && isHistoryOnlyVision
                          ? () =>
                                editor.update({
                                    ...editor.selection,
                                    excludeHistoricalImages: true,
                                })
                          : undefined,
                  openModelSettings:
                      pendingChatVerification ? options.manageModels : undefined,
              }
            : null;
    function apply(value: WorkbenchDraft) {
        if ((bindingChoices || choice.saving) && value.tool) {
            onError("正在保存对话设置，请稍后再更改工具。");
            return false;
        }
        if (!conversation) {
            if (value.spaceId && !historyEnabled) {
                onError("请先切换为保留历史的对话。");
                return false;
            }
            if ((value.spaceId ?? null) !== spaceId) {
                prepare({ ...value, selection: editor.selection }, true);
                return true;
            }
        }
        editor.replace(value.draft, editor.selection, value.notes);
        if (value.image)
            openImage("generate", value.draft);
        if (value.tool)
            choice.changeTools({ ...adaptedTools, [value.tool]: true }, adaptedTools);
        return true;
    }
    useEffect(() => {
        if (routeId || id || !accountId || !ready) return;
        const value = aiHandoff?.takeDraft(location.state);
        if (value?.imageRecovery && returningImage) {
            setReturningImage(undefined);
            setImage({ id: createRandomId(), kind: "generate", draft: {
                ...value.imageRecovery.draft, recoveryReason: value.imageRecovery.reason,
            } });
        } else if (value) prepare(value);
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
        if (pending.autoSend && accountId && pending.spaceId && pending.draft.trim()) {
            autoSend.current = {
                owner: accountId, spaceId: pending.spaceId, text: pending.draft, epoch: epoch.current,
                version: draft.getVersion(), selection: editor.getSelection(),
            };
        }
        if (pending.imageRecovery) {
            setImage({ id: createRandomId(), kind: "generate", draft: {
                ...pending.imageRecovery.draft, recoveryReason: pending.imageRecovery.reason,
            } });
        } else if (pending.image) openImage("generate", pending.draft);
        if (pending.tool)
            choice.changeTools({ ...adaptedTools, [pending.tool]: true }, adaptedTools);
    }, [pending, id, routeId]);
    // Only the explicit SpaceHome send intent can consume a newly bound draft.
    // Wait for both the space and its specialist recipient, never send an edit.
    useEffect(() => {
        const intent = autoSend.current;
        if (!intent || pending) return;
        if (id || routeId || intent.owner !== accountId || intent.spaceId !== spaceId ||
            intent.epoch !== epoch.current || inputRef.current !== intent.text ||
            intent.version !== draft.getVersion() || intent.selection !== editor.getSelection() ||
            attachments.current) {
            autoSend.current = null;
            return;
        }
        if (!ready || spaces.loading || policy.loading || status === "loading" ||
            choice.saving || editor.checking || (automatic && autoTarget && autoTarget.id !== model?.id)) return;
        autoSend.current = null;
        if (!space || !policy.data || delivery.disabled || streaming) return;
        void delivery.send(intent.text);
    });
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
            report("mode", null);
            if (result.historyEnabled) {
                leaseOwner.forget();
                report("lease", null);
            }
            else void leaseOwner.acquire(result.id, result.temporaryLease);
            setData((data) => mergeScope(data, result));
            refreshHistory();
        } catch (error) {
            if (start === epoch.current) report("mode", errorMessage(error));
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
        guardIsCapabilityGap: Boolean(capabilityGap && guard === unsupported),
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
        imageSurface,
        imageDraft,
        studio,
        bindingChat,
        adoptingImage,
        returningImage,
        abandonImageReturn,
        canRecoverImage,
        recoverImage,
        setImageSurface,
        openImage,
        clearImage: useCallback(() => setImage(undefined), []),
        choice: bindingChoices ? { ...choice, saving: true } : choice,
        source,
        automatic,
        incompatibility,
        purposes,
        tools,
        toolsBlocked,
        manageModels: options.manageModels,
        saveDefaults: options.saveDefaults,
        enableWebSearch: space?.toolPreference !== "off" && !bindingChoices && !choice.saving &&
            (capable("nativeWebSearch") || (externalWebSearch && capable("chat")))
            ? () => choice.changeTools({ ...adaptedTools, webSearch: true }, adaptedTools)
            : undefined,
        branchId,
        activeConversationIds,
        chatTask,
        researchTask,
        localTaskId: options.localTaskId,
        researchId,
        setResearchId,
        imageSubmitted,
        recoverQuestion,
        refreshHistory,
        routeMessage,
        open,
        openDocument,
        reset,
        apply,
        create,
        setNewSpace,
        makeIndependent() {
            options.requestDraftSwitch(() => {
                draft.makeIndependent();
                setNewSpace(null);
            });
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
        feedback,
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
