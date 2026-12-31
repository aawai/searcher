import type {
    AiGenerationDefaultsDto,
    PreferencesDto,
} from "@shared/contracts.ts";
import {
    lazy,
    Suspense,
    useCallback,
    useEffect,
    useLayoutEffect,
    useMemo,
    useRef,
    useState,
} from "react";
import { createPortal } from "react-dom";
import { useParams } from "react-router-dom";
import { PanelLeftClose, PanelLeftOpen, X } from "lucide-react";
import { Button } from "../components/ui/button.tsx";
import { ChromeIcon } from "../components/ui/retro-pixel-icons.tsx";
import {
    Tooltip,
    TooltipContent,
    TooltipTrigger,
} from "../components/ui/tooltip.tsx";
import { effectiveCapability } from "@shared/ai/capability.ts";
import { isTaskActive } from "@shared/ai/tasks.ts";
import { resolveModelSwitchGenerationConfig } from "@shared/ai/reasoning.ts";
import type {
    AiConversationDto,
    AiModelDto,
    AiProviderDto,
} from "@shared/ai/types.ts";
import { PageHeader } from "../components/searcher/PageHeader.tsx";
import { PageShell } from "../components/searcher/PageShell.tsx";
import {
    EmptyState,
    StatusBanner,
    UndoToast,
} from "../components/searcher/semantic.tsx";
import "../features/ask/ask-workspace.css";
import { AskNoModelsWorkspace } from "../features/ask/AskNoModelsWorkspace.tsx";
import { useAiAccess } from "../features/ask/ai-access.tsx";
import { useAskSession } from "../features/ask/useAskSession.ts";
import { operationLabels, useAskFeedback } from "../features/ask/useAskFeedback.ts";
import { useConversationInteraction } from "../features/ask/useConversationInteraction.ts";
import { Dialog, DialogClose, DialogContent, DialogHeader, DialogTitle } from "../components/ui/dialog.tsx";
import { GenerationStatus, RestrictedGenerations } from "../features/ask/GenerationStatus.tsx";
import { ImageSaveCleanupNotice } from "../features/ask/ImageSaveCleanupNotice.tsx";
import { ImageInteractionProvider } from "../features/ask/ImageStudio.tsx";
import { type ConversationEdit, conversationEdit, useConversationHistory } from "../features/ask/useConversationHistory.ts";
import { useCommittedRef } from "../lib/use-committed-ref.ts";
import {
    readConversation,
    conversationUrl as conversationPath,
} from "../features/ask/useConversationView.ts";
import { SpaceNavigator } from "../features/ask/SpaceNavigator.tsx";
import { SpaceHome } from "../features/ask/SpaceHome.tsx";
import { MoveConversationDialog } from "../features/ask/MoveConversationDialog.tsx";
import { ArtifactList } from "../features/ask/ArtifactList.tsx";
import { AnswerActions } from "../features/ask/AnswerActions.tsx";
import {
    SessionNavigation,
    SessionImages,
} from "../features/ask/AskComposerTools.tsx";
import "../features/ask/ask-session.css";
import { ConversationSidebar } from "../features/ask/ConversationSidebar.tsx";
import { ConversationWorkspace } from "../features/ask/ConversationWorkspace.tsx";
import type { ComposerDraftCommand } from "../features/ask/assistant-runtime.tsx";
import type {
    ConversationFullData,
    GenerationConfig,
    ToolsConfig,
} from "../features/ask/types.ts";
import { useAskStream } from "../features/ask/useAskStream.ts";
import { pickDefaultModelId } from "../features/ask/ask-ui-helpers.ts";
import { TemporaryLeaseOwner } from "../features/ask/temporary-lease.ts";
import { api, ApiError, json } from "../lib/api.ts";
import { usableModels, notifyAiModelsChanged } from "../features/omnibox/useAiModels.ts";
import { ProviderDialog, type ProviderSavePayload } from "../features/ai-settings/ProviderDialog.tsx";
import { useAskCapabilities } from "../features/ask/useAskCapabilities.ts";
import { askConversationId, authPath, routes } from "./routes.ts";
import { useAppOutletContext } from "./outlet-context.ts";
import { errorMessage, useAppState } from "./state.tsx";
import {
    type PageHost,
    PageHostProvider,
    usePagePresenter,
} from "./page-host.tsx";
import {
    DESTRUCTIVE_ACTION_KEY,
    useNavigationGuard,
    useNavigationBarrier,
} from "./navigation-guards.tsx";
import {
    AlertDialog,
    AlertDialogAction,
    AlertDialogCancel,
    AlertDialogContent,
    AlertDialogDescription,
    AlertDialogFooter,
    AlertDialogHeader,
    AlertDialogTitle,
} from "../components/ui/alert-dialog.tsx";
import {
    type AskLeave,
    type AskLoss,
    LEAVE_ACTIONS,
    LEAVE_TITLES,
    lossDescriptions,
    needsConfirmation,
    warnsOnUnload,
} from "../features/ask/leave-loss.ts";
import { useWindowManager } from "../features/windowing/window-context.tsx";

import {
    type ConversationModelResolution,
    latestChatReply,
    planUserModelSwitch,
    resolveConversationModelFallback,
} from "./ask-model-fallback.ts";

const ModelSettings = lazy(() => import("./AiSettings.tsx").then(({ AiSettings }) => ({ default: AiSettings })));

export type { ConversationModelResolution };
export { resolveConversationModelFallback };

/** The conversation an AI address names: null for `/ask`, undefined for other pages. */
function aiTarget(pathname: string): string | null | undefined {
    if (pathname === routes.ask) return null;
    return askConversationId(pathname) ?? undefined;
}

export function AskPage() {
    const host = usePagePresenter();
    const { id } = useParams<{ id: string }>();
    const { aiModels, aiModelsLoaded } = useAppOutletContext();
    return (
        <AskContent
            host={host}
            routeId={id}
            aiModels={aiModels}
            aiModelsLoaded={aiModelsLoaded}
        />
    );
}

export function AskContent(props: {
    host: PageHost;
    routeId?: string;
    aiModels?: AiModelDto[];
    aiModelsLoaded?: boolean;
    windowToolbar?: HTMLElement | null;
    windowLeading?: HTMLElement | null;
    fullScreen?: boolean;
}) {
    const { aiHandoff, authSession } = useAppState();
    return (
        <PageHostProvider host={props.host}>
            <AskWorkspaceContent
                key={aiHandoff ? authSession.generation : "anonymous"}
                {...props}
            />
        </PageHostProvider>
    );
}

function AskWorkspaceContent({
    host,
    routeId,
    aiModels: sharedAiModels,
    aiModelsLoaded: sharedAiModelsLoaded,
    windowToolbar,
    windowLeading = null,
    fullScreen = false,
}: {
    host: PageHost;
    routeId?: string;
    aiModels?: AiModelDto[];
    aiModelsLoaded?: boolean;
    windowToolbar?: HTMLElement | null;
    windowLeading?: HTMLElement | null;
    fullScreen?: boolean;
}) {
    const { user, aiHandoff, connectionError, loadPreferences, updatePreferencesCache } =
        useAppState();
    const accountId = aiHandoff?.owner ?? null;
    const { location, navigate, Link } = host;
    const keepDrawerOpenOnSelect = !host.narrow && Boolean(fullScreen);
    const keepDrawerOpenOnSelectRef = useCommittedRef(keepDrawerOpenOnSelect);
    // The home answer card hands over its conversation so the first frame of the
    // shared-element transition already shows it; the server copy replaces it.
    const handedOver = aiHandoff?.peekAnswer(routeId, location.state) ?? null;

    const inputRef = useRef("");
    const [draftCommand, setDraftCommand] = useState<ComposerDraftCommand>({
        text: "",
        version: 0,
    });
    const replaceDraft = useCallback((text: string) => {
        inputRef.current = text;
        setDraftCommand((prev) => ({
            text,
            version: prev.version + 1,
        }));
    }, []);
    const usesSharedModels = sharedAiModels !== undefined;
    const initialModels = usesSharedModels ? sharedAiModels : [];
    const initialModelsLoaded = usesSharedModels
        ? (sharedAiModelsLoaded ?? true)
        : false;
    const initialSelectedModelId = initialModelsLoaded
        ? pickDefaultModelId(initialModels)
        : null;
    const runtime = useAskCapabilities(accountId);
    const capabilities = runtime.data;
    const models = useMemo(() => capabilities?.models
        ? usableModels(capabilities.models)
        : sharedAiModels ?? [], [capabilities, sharedAiModels]);
    const [providers, setProviders] = useState<AiProviderDto[]>([]);
    const [quickConnectOpen, setQuickConnectOpen] = useState(false);
    const [quickConnectWorking, setQuickConnectWorking] = useState(false);
    const [selectedModelId, setSelectedModelId] = useState<string | null>(
        initialSelectedModelId,
    );
    // Automatic matching inside a conversation must stay with the last chat provider.
    const [branchModel, setBranchModel] = useState<{
        id: string;
        leaf?: string | null;
        resolution: ConversationModelResolution;
    }>();
    const [managingModels, setManagingModels] = useState(false);
    const workspaceRef = useRef<HTMLDivElement>(null);
    const feedback = useAskFeedback(accountId, routeId);
    const { channel, messages: notices } = feedback;
    const { report, modelNotice: setModelNotice } = channel;
    const { modelNotice } = notices;
    const { history, loadHistory, updateHistory } = useConversationHistory(accountId, () => channel.history(null));
    const [conversation, setConversation] =
        useState<ConversationFullData | null>(handedOver);
    const [baseLoaded, setBaseLoaded] = useState(false);
    const [baseAttempt, setBaseAttempt] = useState(0);
    const [baseError, setBaseError] = useState<string | null>(null);
    const [baseLoading, setBaseLoading] = useState(false);
    const modelsLoaded = !!capabilities;
    const loaded = baseLoaded && modelsLoaded;
    const defaultsAppliedRef = useRef(false);
    const userEditedConfigRef = useRef(false);
    const pendingSwitchNoticeRef = useRef<{ modelId: string; message: string } | null>(null);
    const handedOverRef = useRef(Boolean(conversation));
    const routeIdRef = useCommittedRef(routeId);
    const openedRouteRef = useRef<string | null>(null);
    useLayoutEffect(() => {
        if (!handedOver) return;
        aiHandoff?.releaseAnswer(location.state);
        handedOverRef.current = true;
        openedRouteRef.current = null;
        setConversation(handedOver);
    }, [aiHandoff, handedOver, location.state]);


    // Generation and streaming states
    const [generationConfig, setGenerationConfig] = useState<GenerationConfig>({});
    const [userDefaults, setUserDefaults] = useState<AiGenerationDefaultsDto>(
        {},
    );
    const [savingDefaults, setSavingDefaults] = useState(false);
    const [draftKey, setDraftKey] = useState(0);
    const [keepingTemporary, setKeepingTemporary] = useState(false);
    const [temporaryTarget, setTemporaryTarget] =
        useState<AiConversationDto | null>(null);

    // Pending new conversation state (before first message sent)
    const [newConvHistoryEnabled, setNewConvHistoryEnabled] = useState(true);
    const [newConvSystemInstruction, setNewConvSystemInstruction] = useState<
        string | null
    >(null);

    // UI state
    const [drawerOpen, setDrawerOpen] = useState(false);
    const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
    const sidebarTriggerRef = useRef<HTMLButtonElement>(null);
    const [prevFullScreen, setPrevFullScreen] = useState(fullScreen);
    if (prevFullScreen !== fullScreen) {
        setPrevFullScreen(fullScreen);
        if (fullScreen) setDrawerOpen(false);
    }
    const liveChannel = useCommittedRef(channel);
    const [leaseOwner] = useState(() => new TemporaryLeaseOwner(
        (message) => liveChannel.current.report("lease", message),
        () => liveChannel.current.report("lease", null),
    ));
    const [undoConversation, setUndoConversation] = useState<{
        id: string;
        title: string;
    } | null>(null);
    useEffect(() => {
        if (!undoConversation) return;
        const timer = globalThis.setTimeout(() => {
            setUndoConversation((current) =>
                current === undoConversation ? null : current,
            );
        }, 5000);
        return () => globalThis.clearTimeout(timer);
    }, [undoConversation]);

    // Generation epoch counter to prevent old stream callbacks from hijacking switched conversation
    const generationEpochRef = useRef(0);
    const convRef = useCommittedRef(conversation);

    const selectedModel = models.find((m) => m.id === selectedModelId) ?? null;
    const can = useAiAccess();
    const choice = useConversationInteraction(
        conversation?.conversation, setConversation, userDefaults.tools, can("chat", "write"), accountId,
    );
    const { tools: toolsConfig } = choice;
    const fixed = choice.value.modelPk;
    const imageModels = !models.length && can("images", "send") ? capabilities?.models : undefined;
    const availableImageEntry = imageModels?.some((model) => effectiveCapability(model, "imageGeneration"))
        ? "generate" : imageModels?.some((model) => effectiveCapability(model, "imageEditing")) ? "edit" : undefined;
    const effectiveToolsConfig: ToolsConfig = {
        documents: Boolean(
            capabilities?.tools.documents !== false &&
            toolsConfig.documents,
        ),
        apps: Boolean(
            capabilities?.tools.apps !== false &&
            toolsConfig.apps,
        ),
        images: Boolean(
            can("images", "send") &&
            toolsConfig.images,
        ),
        webSearch: Boolean(toolsConfig.webSearch),
    };

    const {
        isStreaming,

        taskId: localTaskId,
        stop: stopStream,
        reset: resetStream,
        sendChatRequest,
    } = useAskStream({
        user,
        models,
        selectedModelId,
        conversation,
        setConversation,
        loadHistory,
        setError: channel.send,
        inlineMessageErrors: true,
        onStopError: (id, message) => {
            channel.stop(id, message);
            sessionRef.current.tasks.invalidateTask(id, "manual");
        },
        newConvHistoryEnabled,
        newConvSystemInstruction,
        toolsConfig: effectiveToolsConfig,
        generationConfig,
        generationEpochRef,
        canDetach: can("chat", "send"),
        onTemporaryLease: (id, lease, active) => {
            if (active) void leaseOwner.acquire(id, lease);
            else leaseOwner.discard(id, lease);
        },
    });

    const [handedOverStreaming, setHandedOverStreaming] = useState(false);
    const handedOverStopRef = useRef<(() => void) | null>(null);

    // What leaving would lose. Read when a decision is needed, never rendered.
    const streamingRef = useCommittedRef(isStreaming);
    const attachmentsRef = useRef(0);
    const windowManager = useWindowManager();
    const [localLeave, setLocalLeave] = useState<"close" | { proceed: () => void } | null>(null);
    const exiting = host.inWindow && windowManager && !windowManager.windows.some(item => item.id === "ai");
    const barrier = useNavigationBarrier();
    const session = useAskSession({
        navigationPending: localLeave || exiting ? () => true : barrier,
        accountId,
        aiHandoff,
        host,
        routeId,
        ready: !connectionError && loaded && (!!routeId || openedRouteRef.current === null),
        data: conversation,
        setData: setConversation,
        loadHistory,
        leaseOwner,
        streaming: isStreaming || handedOverStreaming,
        localTaskId,
        epoch: generationEpochRef,
        inputRef,
        attachments: attachmentsRef,
        replaceDraft,
        closeDrawer: () => setDrawerOpen(false),
        feedback,
        sendImmediate: sendChatRequest,
        historyEnabled: newConvHistoryEnabled,
        setHistoryEnabled: setNewConvHistoryEnabled,
        instruction: newConvSystemInstruction,
        requestDraftSwitch,
        onDraftSwitch: () => {
            choice.reset();
            setBranchModel(undefined);
            generationEpochRef.current++;
            resetStream();
            resetGenerationState();
            setNewConvSystemInstruction(null);
        },
        retryOpen: openConversation,
        onImageReturn: () => { openedRouteRef.current = null; },
        tools: effectiveToolsConfig,
        userToolDefaults: userDefaults.tools,
        choice,
        saveDefaults: saveToolDefaults,
        manageModels: can("models", "read") ? () => setManagingModels(true) : undefined,
        generation: generationConfig,
        models,
        recipient(leaf) {
            if (fixed != null || !conversation)
                return { model: selectedModel, modelPinned: fixed != null };
            if (branchModel?.id !== conversation.conversation.id || branchModel.leaf !== leaf)
                return;
            const { modelPinned, lockedProviderId } = branchModel.resolution;
            return { model: selectedModel, modelPinned, lockedProviderId };
        },
        runtime,
        clearReasoning: () => setGenerationConfig(({ reasoningEffort: _reasoningEffort, ...rest }) => rest),
        onDefault: (id) => {
            if (id) handleSelectModel(id, { automatic: true });
            else {
                setSelectedModelId(null);
                if (models.length)
                    setModelNotice("默认模型不可用，请重新选择。");
            }
        },
    });
    const { draft } = session.editor;
    const canReadResearch = session.conversation?.historyEnabled && can("research", "read");
    useLayoutEffect(() => {
        if (!canReadResearch && session.researchId) session.setResearchId(undefined);
    }, [canReadResearch, session.researchId, session.setResearchId]);
    function cancelTask(taskId: string) {
        void session.tasks.cancel(taskId).then(
            (confirmed) => { if (confirmed) channel.stop(taskId, null); },
            (error) => channel.stop(taskId, errorMessage(error)),
        );
    }
    const { stopTaskId } = feedback;
    useLayoutEffect(() => {
        if (!stopTaskId) return;
        const receipt = session.tasks.tasks.find(task => task.taskId === stopTaskId);
        if (receipt && (!isTaskActive(receipt.status) || receipt.status === "cancel_requested")) channel.stop(stopTaskId, null);
    }, [channel, stopTaskId, session.tasks.tasks]);
    // Catalog updates must not switch the surface that owns an unsent draft or file.
    const noTextEditor = session.imageSurface
        ? session.imageSurface !== "inline"
        : !models.length && !draft.current;
    const imageEntry = session.imageSurface === "inline" ? undefined : session.imageSurface ?? availableImageEntry;
    const sessionRef = useCommittedRef(session);
    const reportAttachments = useCallback(
        (count: number) => {
            attachmentsRef.current = count;
            draft.attachments(count);
        },
        [draft.attachments],
    );
    useLayoutEffect(() => {
        attachmentsRef.current = 0;
        setDraftKey((k) => k + 1);
    }, [accountId, draft.composerKey]);
    const leaveSettled = useRef(false);
    function currentLoss(): AskLoss {
        const current = convRef.current;
        const live = sessionRef.current;
        return {
            streaming: streamingRef.current || live.streaming,
            backgroundWork: live.tasks.hasActiveWork,
            adoptingImage: !!live.adoptingImage,
            cancelOnLeave: !live.can("chat", "send") || !!handedOverStopRef.current,
            temporary:
                !live.historyEnabled &&
                !!(
                    // A terminal task may precede the missing conversation read.
                    // Keep the guard until the initiating editor actually hands back.
                    live.adoptingImage || current ||
                    inputRef.current.trim() ||
                    live.editor.draft.current ||
                    streamingRef.current
                ),
            attachments: attachmentsRef.current > 0,
            imageDraft: live.imageDraft.current,
            draft: live.editor.draft.hasMemoryDrafts,
        };
    }
    // Starting another draft at /ask does not navigate, but discards the same local files.
    function requestDraftSwitch(proceed: () => void) {
        if (needsConfirmation(currentLoss(), "switch")) setLocalLeave({ proceed });
        else proceed();
    }
    // Only replacing the shown conversation or signing out destroys this
    // content: the window may be minimized, hidden, or left for other windows.
    const blocked = useNavigationGuard({
        blocks: (intent) => {
            // A closed frame stays mounted for its exit motion, but no longer
            // owns the dock entry or the next window's itinerary.
            if (exiting) return false;
            const next = intent.nextLocation;
            if (next.key === DESTRUCTIVE_ACTION_KEY) {
                return needsConfirmation(currentLoss(), "logout");
            }
            const target = aiTarget(next.pathname);
            if (target === undefined) return false;
            // A missing first-image conversation still owns the editor until
            // onImageReturn releases its route for the automatic handoff.
            const adopting = sessionRef.current.adoptingImage;
            const current = convRef.current?.conversation.id ??
                (openedRouteRef.current === adopting ? adopting : null);
            if (target === current) return false;
            return needsConfirmation(currentLoss(), "switch");
        },
        warnOnUnload: () => !exiting && warnsOnUnload(currentLoss()),
    });
    // Closing the window asks first when something would be lost.
    const registerCloseGuard = windowManager?.registerCloseGuard;
    useEffect(
        () =>
            registerCloseGuard?.("ai", () => {
                if (!needsConfirmation(currentLoss(), "close")) return false;
                setLocalLeave("close");
                return true;
            }),
        [registerCloseGuard],
    );
    const leave: AskLeave | null = blocked
        ? blocked.location.key === DESTRUCTIVE_ACTION_KEY
            ? "logout"
            : "switch"
        : localLeave === "close" ? "close" : localLeave ? "switch" : null;
    useEffect(() => {
        if (leave) leaveSettled.current = false;
    }, [leave]);
    function cancelLeave() {
        if (leaveSettled.current) return;
        leaveSettled.current = true;
        setLocalLeave(null);
        blocked?.reset();
    }
    function confirmLeave() {
        if (leaveSettled.current) return;
        leaveSettled.current = true;
        setLocalLeave(null);
        if (blocked) blocked.proceed();
        else if (localLeave === "close") {
            session.abandonImageReturn();
            windowManager?.close("ai", { confirmed: true });
        } else localLeave?.proceed();
    }

    // Helper: purge temporary conversation on switch or teardown
    function purgeTemporaryIfNeeded(conv: ConversationFullData | null) {
        if (conv) {
            const row = conv.conversation;
            if (!row.historyEnabled)
                sessionRef.current.editor.draft.forget(row.id);
            else if (!row.closedAt && sessionRef.current.can("chat", "write") &&
                !streamingRef.current && !sessionRef.current.activeConversationIds.has(row.id))
                void api(conversationPath(row.id), {
                    ...json("PATCH", { closed: true }),
                    keepalive: true,
                }).catch(() => {});
        }
        leaseOwner.release();
    }

    // Teardown on unmount and pagehide
    useEffect(() => {
        const handlePageHide = () => {
            generationEpochRef.current += 1;
            resetStream();
            purgeTemporaryIfNeeded(convRef.current);
        };
        const handlePageShow = (event: PageTransitionEvent) => {
            const current = convRef.current;
            if (
                event.persisted &&
                current &&
                !current.conversation.historyEnabled
            ) {
                void leaseOwner.acquire(current.conversation.id);
            }
        };
        globalThis.addEventListener("pageshow", handlePageShow);
        globalThis.addEventListener("pagehide", handlePageHide);
        return () => {
            globalThis.removeEventListener("pageshow", handlePageShow);
            globalThis.removeEventListener("pagehide", handlePageHide);
            generationEpochRef.current += 1;
            resetStream();
            purgeTemporaryIfNeeded(convRef.current);
        };
    }, []);

    // A failed sidebar read must not block an otherwise usable conversation.
    useEffect(() => {
        if (accountId) sessionRef.current.refreshHistory();
    }, [accountId, sessionRef]);

    // Initial data load (reuses shared aiModels and AppState preferences when available)
    useEffect(() => {
        if (!accountId) return;
        let alive = true;
        setBaseLoading(true);

        Promise.all([
            api<AiProviderDto[]>("/api/ai/providers", { expectedUserId: accountId }),
            loadPreferences(),
        ])
            .then(([p, preferences]) => {
                if (!alive) return;
                setProviders(p);
                const defaults = preferences?.aiGenerationDefaults ?? {};
                setUserDefaults(defaults);
                setBaseLoaded(true);
                setBaseError(null);
                setBaseLoading(false);
            })
            .catch((e) => {
                if (!alive) return;
                setBaseError(errorMessage(e));
                setBaseLoading(false);
            });

        return () => {
            alive = false;
        };
    }, [accountId, loadPreferences, baseAttempt]);

    // Another tab can change inherited permissions. The server independently
    // rechecks them on submission, confirmation and every outbound step.
    useEffect(() => {
        if (!accountId || !baseLoaded) return;
        let attempt = 0;
        const reload = () => {
            const ticket = ++attempt;
            void loadPreferences({ force: true }).then((prefs) => {
                if (ticket !== attempt || !prefs) return;
                setUserDefaults(prefs.aiGenerationDefaults ?? {});
                report("preferences", null);
            }, () => {
                if (ticket === attempt) report("preferences", "无法刷新，发送时将重新核对授权。");
            });
        };
        window.addEventListener("focus", reload);
        return () => {
            attempt++;
            window.removeEventListener("focus", reload);
        };
    }, [accountId, baseLoaded, loadPreferences, report]);

    // Revocation never implicitly authorizes a new recipient.
    useEffect(() => {
        if (
            !modelsLoaded ||
            !selectedModelId ||
            models.some((m) => m.id === selectedModelId)
        )
            return;
        setSelectedModelId(null);
        setModelNotice("所选模型不可用，请重新选择。");
    }, [modelsLoaded, models, selectedModelId]);

    // Apply saved generation defaults once preferences finish loading.
    useEffect(() => {
        if (!baseLoaded || !modelsLoaded || defaultsAppliedRef.current) return;
        if (userEditedConfigRef.current) {
            defaultsAppliedRef.current = true;
            return;
        }
        const activeModel = models.find((item) => item.id === selectedModelId);
        if (!activeModel) return;
        defaultsAppliedRef.current = true;
        const nextConfig = resolveGenerationForModel(activeModel, undefined, fixed == null);
        setGenerationConfig((previous) =>
            previous.temperature === nextConfig.temperature &&
            previous.topP === nextConfig.topP &&
            previous.maxTokens === nextConfig.maxTokens &&
            previous.reasoningEffort === nextConfig.reasoningEffort
                ? previous
                : nextConfig,
        );

    }, [baseLoaded, modelsLoaded, models, selectedModelId, userDefaults, fixed]);

    // Continue receiving live tokens when expanded from Home mid-stream.
    useEffect(() => {
        if (!routeId || !aiHandoff) {
            setHandedOverStreaming(false);
            handedOverStopRef.current = null;
            return;
        }
        let alive = true;
        const unsubscribe = aiHandoff.subscribe(routeId, (event) => {
            if (!alive) return;
            setConversation(event.conversation);
            setHandedOverStreaming(event.isStreaming);
            handedOverStopRef.current = event.isStreaming
                ? (event.stop ?? null)
                : null;
            if (!event.isStreaming) {
                void sessionRef.current.view.refresh({ conversationId: routeId, afterTask: true });
                void loadHistory("silent").catch(() => {});
            }
        });
        return () => {
            alive = false;
            unsubscribe();
            setHandedOverStreaming(false);
            handedOverStopRef.current = null;
        };
    }, [routeId, aiHandoff, loadHistory]);

    // The URL names the conversation: /ask/:id opens it (deep link, sidebar,
    // history navigation) and /ask is the empty workspace.
    useEffect(() => {
        if (!loaded || !accountId) return;
        if (!routeId) {
            if (openedRouteRef.current !== null) {
                openedRouteRef.current = null;
                startNewConversation();
            }
            return;
        }
        if (openedRouteRef.current === routeId) return;
        openedRouteRef.current = routeId;
        const alreadyShown =
            conversation?.conversation.id === routeId && !handedOverRef.current;
        handedOverRef.current = false;
        if (!alreadyShown) void openConversation(routeId);
    }, [routeId, loaded, accountId, handedOver]);

    // A conversation started on this page gets its own URL once the server names it.
    const shownConversationId = conversation?.conversation.id;
    useLayoutEffect(() => {
        if (!exiting && shownConversationId && shownConversationId !== routeId) {
            void navigate(routes.askConversation(shownConversationId), {
                replace: true,
            });
        }
    }, [shownConversationId]);

    function resetGenerationState() {
        userEditedConfigRef.current = false;
        defaultsAppliedRef.current = false;
        pendingSwitchNoticeRef.current = null;
        setGenerationConfig({});
    }

    function resolveGenerationForModel(
        targetModel: AiModelDto,
        currentConfig: GenerationConfig | undefined,
        automatic: boolean,
    ): GenerationConfig {
        const next = resolveModelSwitchGenerationConfig({
            targetModel,
            currentConfig,
            userDefaults,
        });
        if (automatic) {
            const currentEffort = currentConfig?.reasoningEffort;
            next.reasoningEffort =
                currentEffort &&
                effectiveCapability(targetModel, "reasoning") &&
                targetModel.reasoningEfforts.includes(currentEffort)
                    ? currentEffort
                    : undefined;
        }
        return next;
    }

    // Handle model change and resolve reasoning level compatibility
    function handleSelectModel(
        newModelId: string,
        options?: { automatic?: boolean },
    ) {
        setSelectedModelId(newModelId);
        if (!options?.automatic && pendingSwitchNoticeRef.current?.modelId === newModelId) {
            setModelNotice(pendingSwitchNoticeRef.current.message);
            pendingSwitchNoticeRef.current = null;
        } else {
            if (!options?.automatic) pendingSwitchNoticeRef.current = null;
            setModelNotice(null);
        }
        const newModel = models.find((m) => m.id === newModelId);
        if (!newModel) return;
        setGenerationConfig((currentConfig) =>
            resolveGenerationForModel(newModel, currentConfig, Boolean(options?.automatic)),
        );
    }

    function handleUserSelectModel(id: string) {
        if (id === fixed || choice.saving) return;
        const targetModel = models.find((m) => m.id === id);
        if (!targetModel) {
            pendingSwitchNoticeRef.current = null;
            void choice.change({ ...choice.value, modelPk: id });
            return;
        }
        const externalWebSearch = Boolean(
            capabilities?.webSearch?.externalConfigured ?? capabilities?.tools.webSearch,
        );
        const { nextInteraction, switchNotice } = planUserModelSwitch({
            targetModel,
            currentInteraction: choice.value,
            currentTools: session.tools,
            currentGenerationConfig: generationConfig,
            userDefaults,
            externalWebSearch,
        });
        pendingSwitchNoticeRef.current = switchNotice
            ? { modelId: id, message: switchNotice }
            : null;
        void choice.change(nextInteraction);
    }

    async function saveToolDefaults() {
        if (!accountId || savingDefaults) return;
        setSavingDefaults(true);
        const currentTools = sessionRef.current?.tools ?? toolsConfig;
        try {
            const preferences = await api<PreferencesDto>("/api/preferences", {
                ...json("PATCH", { aiGenerationDefaults: { tools: {
                    documents: Boolean(currentTools.documents),
                    apps: Boolean(currentTools.apps),
                    webSearch: Boolean(currentTools.webSearch),
                } } }),
                expectedUserId: accountId,
            });
            updatePreferencesCache(preferences);
            setUserDefaults(preferences.aiGenerationDefaults ?? {});
            report("defaults", null);
            setModelNotice("已保存个人检索默认值。跟随默认的对话和首页提问将使用这些设置。");
        } catch (error) {
            report("defaults", errorMessage(error));
        } finally {
            setSavingDefaults(false);
        }
    }

    async function saveGenerationDefault(config: GenerationConfig | null) {
        const selected = models.find((m) => m.id === selectedModelId);
        if (!selected) return;
        const preferences = await api<PreferencesDto>(
            "/api/preferences",
            json("PATCH", {
                aiGenerationDefaults: {
                    models: { [selected.modelId]: config },
                },
            }),
        );
        updatePreferencesCache(preferences);
        const defaults = preferences.aiGenerationDefaults ?? {};
        setUserDefaults(defaults);
        if (config === null) {
            setGenerationConfig(
                resolveModelSwitchGenerationConfig({
                    targetModel: selected,
                    userDefaults: defaults,
                }),
            );
        }
    }

    function resetView() {
        session.reset();
        setTemporaryTarget(null);
        setKeepingTemporary(false);
        setDraftKey((key) => key + 1);
    }

    // The displayed window may be anchored far from the sending branch.
    // Resolve only on a branch change, never on each streamed text update.
    const readingLeaf = fixed == null ? session.view.leaf : null;
    const receiving = isStreaming || handedOverStreaming;
    useLayoutEffect(() => {
        if (!loaded || receiving || (routeId && routeId !== shownConversationId)) return;
        setBranchModel(undefined);
        report("model", null);
        if (fixed != null) {
            if (models.some((item) => item.id === fixed)) handleSelectModel(fixed);
            else {
                setSelectedModelId(null);
                setModelNotice("固定的模型不可用，请重新选择或恢复自动。");
            }
            return;
        }
        pendingSwitchNoticeRef.current = null;
        if (!conversation || !shownConversationId) return;
        let current = true;
        setSelectedModelId(null);
        void latestChatReply(
            conversation.messages,
            readingLeaf,
            async (anchor) => (await readConversation(shownConversationId, anchor)).messages,
        ).then((activeMessage) => {
            if (!current) return;
            const resolution = resolveConversationModelFallback({ models, activeMessage });
            setBranchModel({ id: shownConversationId, leaf: readingLeaf, resolution });
            if (resolution.modelId) handleSelectModel(resolution.modelId, { automatic: true });
            setModelNotice(resolution.fallbackNotice);
        }, (error) => {
            if (current) report("model", errorMessage(error));
        });
        return () => { current = false; };
    }, [loaded, shownConversationId, readingLeaf, receiving, routeId, fixed, models]);

    // Open existing conversation
    async function openConversation(id: string) {
        generationEpochRef.current += 1;
        const epoch = generationEpochRef.current;
        // Back → forward can show the current conversation without starting another read.
        const stillOpening = () => epoch === generationEpochRef.current && id === routeIdRef.current;
        report("open", null);
        channel.read(null);
        resetStream();
        if (conversation?.conversation.id !== id) {
            purgeTemporaryIfNeeded(conversation);
            resetGenerationState();
        }
        resetView();

        try {
            const live = aiHandoff?.getLive(id);
            const data = live?.conversation ?? await readConversation(id, session.routeMessage);
            if (!stillOpening()) return;
            if (live) {
                setHandedOverStreaming(live.isStreaming);
                handedOverStopRef.current = live.stop ?? null;
            }
            if (!live && !data.conversation.historyEnabled) void leaseOwner.acquire(id);
            setConversation(data);
            if (
                data.conversation.closedAt &&
                sessionRef.current.can("chat", "write")
            )
                void patchConversation(
                    id,
                    { closed: false },
                    { original: data.conversation, checkEpoch: true },
                );

            if (!keepDrawerOpenOnSelectRef.current) setDrawerOpen(false);
        } catch (e) {
            if (!stillOpening()) return;
            setConversation(null);
            report("open", errorMessage(e));
        }
    }

    function startNewConversation() {
        purgeTemporaryIfNeeded(conversation);
        resetView();
        resetGenerationState();
        draft.newDraft();
        setConversation(null);
        setNewConvHistoryEnabled(true);
        setDrawerOpen(false);
        setModelNotice(null);
    }

    async function patchConversation(
        id: string,
        patch: ConversationEdit,
        options?: { original: AiConversationDto | undefined; checkEpoch?: boolean },
    ): Promise<AiConversationDto | null> {
        const epoch = generationEpochRef.current;
        try {
            const result = await api<AiConversationDto>(
                conversationPath(id),
                json("PATCH", patch),
            );
            if (options?.checkEpoch && epoch !== generationEpochRef.current) {
                return null;
            }
            report("edit", null);
            const merge = conversationEdit(patch, result, options?.original);
            if (!("systemInstruction" in patch)) updateHistory((items) => items.map(merge));
            setConversation((curr) =>
                curr?.conversation.id === id
                    ? { ...curr, conversation: merge(curr.conversation) }
                    : curr,
            );
            return result;
        } catch (e) {
            if (!options?.checkEpoch || epoch === generationEpochRef.current) {
                report("edit", errorMessage(e));
            }
            return null;
        }
    }

    async function renameConversation(id: string, nextTitle: string) {
        await patchConversation(
            id,
            { title: nextTitle },
            {
                original: history.find((item) => item.id === id) ??
                    (conversation?.conversation.id === id ? conversation.conversation : undefined),
            },
        );
    }

    // Delete conversation with 5s undo
    async function deleteConversation(id: string, title: string) {
        try {
            await api(conversationPath(id), { method: "DELETE" });
            updateHistory((items) => items.filter((item) => item.id !== id));
            draft.forget(id);
            if (liveChannel.current !== channel) return;
            if (convRef.current?.conversation.id === id) {
                generationEpochRef.current += 1;
                stopStream();
                setConversation(null);
                resetView();
                draft.newDraft();
                void navigate(routes.ask, { replace: true });
            }
            report("remove", null);
            setUndoConversation({ id, title });
        } catch (e) {
            report("remove", errorMessage(e));
        }
    }

    async function undoDelete() {
        if (!undoConversation) return;
        const { id } = undoConversation;
        setUndoConversation(null);
        try {
            await api(`${conversationPath(id)}/restore`, json("POST", {}));
            sessionRef.current.refreshHistory();
            // Undo restores the list entry, not a navigation into the restored
            // conversation. The open draft (including local files) keeps its owner.
            report("restore", null);
        } catch (e) {
            report("restore", errorMessage(e));
        }
    }

    async function toggleHistoryMode(historyEnabled: boolean) {
        if (!conversation) {
            if (!historyEnabled) session.setNewSpace(null);
            else choice.reset();
            setNewConvHistoryEnabled(historyEnabled);
            return;
        }
        if (!historyEnabled) {
            setTemporaryTarget(conversation.conversation);
            return;
        }
        setKeepingTemporary(true);
    }

    async function saveSystemInstruction(instruction: string | null) {
        if (!conversation) {
            setNewConvSystemInstruction(instruction);
            return;
        }
        await patchConversation(conversation.conversation.id, {
            systemInstruction: instruction,
            expectedRevision: conversation.conversation.revision ?? 0,
        });
    }

    const modelOptions = useMemo(
        () =>
            models.map((model) => ({
                id: model.id,
                label: model.displayName,
                unavailable: session.incompatibility(model),
                capabilities: [
                    effectiveCapability(model, "vision") && "看图",
                    effectiveCapability(model, "tools") && "工具",
                    effectiveCapability(model, "reasoning") && "推理",
                    effectiveCapability(model, "nativeWebSearch") && "原生联网",
                ].filter(Boolean).join(" · ") || "文本对话",
                provider:
                    model.providerName ?? providers.find((p) => p.id === model.providerId)?.name ??
                    "服务商",
            })),
        [models, providers, session.incompatibility],
    );
    const startNewConversationRef = useCommittedRef(() => requestDraftSwitch(startNewConversation));
    const renameConversationRef = useCommittedRef(renameConversation);
    const deleteConversationRef = useCommittedRef(deleteConversation);
    const handleCollapseSidebar = useCallback(() => {
        setSidebarCollapsed(true);
    }, []);
    const handleSelectSidebarConversation = useCallback(
        (id: string) => {
            sessionRef.current.setHome(null);
            if (id === routeIdRef.current) sessionRef.current.open(id);
            else void navigate(routes.askConversation(id));
        },
        [navigate],
    );
    const handleNewSidebarConversation = useCallback(() => {
        if (routeIdRef.current) void navigate(routes.ask);
        else startNewConversationRef.current();
    }, [navigate]);
    const handleRenameSidebarConversation = useCallback(
        (id: string, nextTitle: string) =>
            renameConversationRef.current(id, nextTitle),
        [],
    );
    const handleDeleteSidebarConversation = useCallback(
        (id: string, title: string) => deleteConversationRef.current(id, title),
        [],
    );

    if (!user) {
        return (
            <PageShell
                archetype="workbench"
                className="ask-page-shell"
                data-host-narrow={host.narrow ? "true" : undefined}
            >
                <PageHeader title="AI" />
                <div className="ask-guest__content">
                    <EmptyState
                        illustration="empty-ask"
                        title="请先登录"
                        action={
                            <Button
                                variant="default"
                                render={
                                    <Link to={authPath("login", location)} />
                                }
                            >
                                登录
                            </Button>
                        }
                    />
                </div>
            </PageShell>
        );
    }

    const useDrawerMode = host.narrow || Boolean(fullScreen);
    const desktopSidebarCollapsed = !useDrawerMode && sidebarCollapsed;
    const sidebarOpen = useDrawerMode ? drawerOpen : !sidebarCollapsed;
    const useLeadingToggle = Boolean(host.inWindow && user && windowLeading);
    const mergeIntoTitlebar = Boolean(
        host.inWindow && (host.narrow || fullScreen) && windowToolbar,
    );

    async function handleQuickConnectSave(payload: ProviderSavePayload): Promise<string | null | { conflict: string }> {
        setQuickConnectWorking(true);
        try {
            const { editingId: _editingId, ...body } = payload;
            const saved = await api<AiProviderDto>("/api/ai/providers", {
                ...json("POST", { ...body, scope: "user" }),
                expectedUserId: accountId ?? undefined,
            });
            setProviders((current) => [...current.filter((p) => p.id !== saved.id), saved]);
            notifyAiModelsChanged();
            runtime.retry();
            setQuickConnectOpen(false);
            setModelNotice(null);
            if (!baseLoaded) setBaseAttempt((attempt) => attempt + 1);
            return null;
        } catch (err) {
            if (payload.previewId && err instanceof ApiError && (err.code === 409 || err.code === 410)) {
                return { conflict: errorMessage(err) };
            }
            return errorMessage(err);
        } finally {
            setQuickConnectWorking(false);
        }
    }

    return (
        <PageShell
            as={host.inWindow ? "section" : "main"}
            archetype="workbench"
            className="ask-page-shell"
            data-host-narrow={host.narrow ? "true" : undefined}
            data-sidebar-drawer-mode={useDrawerMode ? "true" : undefined}
            data-sidebar-collapsed={
                desktopSidebarCollapsed ? "true" : undefined
            }
        >
            {useLeadingToggle &&
                windowLeading &&
                createPortal(
                    <Tooltip>
                        <TooltipTrigger
                            render={
                                <Button
                                    ref={sidebarTriggerRef}
                                    type="button"
                                    variant="ghost"
                                    size="icon"
                                    data-ask-action="history"
                                    className="window-frame__button touch-target"
                                    aria-label={
                                        sidebarOpen
                                            ? "收起历史侧栏"
                                            : "展开历史侧栏"
                                    }
                                    aria-expanded={sidebarOpen}
                                    onClick={() =>
                                        useDrawerMode
                                            ? setDrawerOpen((prev) => !prev)
                                            : setSidebarCollapsed(
                                                  (prev) => !prev,
                                              )
                                    }
                                />
                            }
                        >
                            {sidebarOpen ? (
                                <ChromeIcon
                                    name="panel-left-close"
                                    fallback={PanelLeftClose}
                                    size="1em"
                                    className="icon-md"
                                    aria-hidden="true"
                                />
                            ) : (
                                <ChromeIcon
                                    name="panel-left-open"
                                    fallback={PanelLeftOpen}
                                    size="1em"
                                    className="icon-md"
                                    aria-hidden="true"
                                />
                            )}
                        </TooltipTrigger>
                        <TooltipContent>
                            {sidebarOpen ? "收起侧栏" : "展开侧栏"}
                        </TooltipContent>
                    </Tooltip>,
                    windowLeading,
                )}
            <ImageSaveCleanupNotice />
            <RestrictedGenerations state={session.tasks} onStopped={(id) => channel.stop(id, null)} />
            <div
                ref={workspaceRef}
                className="ask-workspace-layout"
                data-space-home={session.home ? true : undefined}
            >
                <ConversationSidebar
                    desktopCollapsed={desktopSidebarCollapsed}
                    onLocateMessage={session.open}
                    onHistoryChange={session.refreshHistory}
                    onOpenGallery={can("images", "read") ? () => {
                        session.setHome(null);
                        setDrawerOpen(false);
                        session.openImage("gallery");
                    } : undefined}
                    spacesSlot={
                        <SpaceNavigator
                            state={session.spaces}
                            activeId={session.home ? null : (session.conversation?.id ?? null)}
                            streamingConversationIds={session.activeConversationIds}
                            onOpenSpace={(id) => {
                                session.setHome(id);
                                setDrawerOpen(false);
                            }}
                            onOpenConversation={(id) => {
                                handleSelectSidebarConversation(id);
                                if (!keepDrawerOpenOnSelect) setDrawerOpen(false);
                            }}
                        />
                    }
                    onMoveConversation={
                        session.can("spaces", "write")
                            ? (id) => {
                                  const item = history.find((h) => h.id === id);
                                  if (item) session.move(item);
                              }
                            : undefined
                    }
                    spaceNames={session.names}
                    history={history}
                    historyLoaded={baseLoaded}
                    activeId={session.home ? null : (conversation?.conversation.id ?? null)}
                    streamingConversationIds={session.activeConversationIds}
                    drawerOpen={drawerOpen}
                    onDrawerOpenChange={setDrawerOpen}
                    narrow={host.narrow}
                    keepDrawerOpenOnSelect={keepDrawerOpenOnSelect}
                    transparentBackdrop={keepDrawerOpenOnSelect}
                    restoreFocusRef={sidebarTriggerRef}
                    onCollapse={
                        useLeadingToggle ? undefined : handleCollapseSidebar
                    }
                    onSelectConversation={handleSelectSidebarConversation}
                    onNewConversation={handleNewSidebarConversation}
                    onRenameConversation={handleRenameSidebarConversation}
                    onDeleteConversation={handleDeleteSidebarConversation}
                />

                {session.home && (
                    <SpaceHome
                        state={session.spaces}
                        spaceId={session.home}
                        onOpenConversation={session.open}
                        onNewConversation={(space, prompt) =>
                            session.create({
                                spaceId: space.id,
                                draft: prompt,
                                autoSend: !!prompt?.trim(),
                                notes: [],
                            })
                        }
                        onClose={() => session.setHome(null)}
                        results={
                            <ArtifactList
                                spaceId={session.home}
                                epoch={session.spaces.epoch}
                                onOpenDocument={session.openDocument}
                                onOpenMessage={session.open}
                            />
                        }
                    />
                )}
                {session.moving && (
                    <MoveConversationDialog
                        state={session.spaces}
                        conversation={session.moving}
                        onClose={() => session.setMoving(undefined)}
                        onMoved={session.moved}
                    />
                )}
                <ImageInteractionProvider>
                <AnswerActions session={session}>
                    {modelsLoaded && noTextEditor && !conversation && !routeId ? (
                        <AskNoModelsWorkspace
                            imageOnly={!!imageEntry}
                            isAdmin={user.role === "admin"}
                            desktopSidebarCollapsed={desktopSidebarCollapsed}
                            hideDesktopSidebarToggle={useLeadingToggle}
                            hideDrawerToggle={useLeadingToggle}
                            onOpenDrawer={() => setDrawerOpen(true)}
                            onExpandSidebar={() => setSidebarCollapsed(false)}
                            onQuickConnect={() => setQuickConnectOpen(true)}
                            Link={Link}
                            windowToolbar={windowToolbar}
                            mergeIntoTitlebar={mergeIntoTitlebar}
                        >
                            <div className="ask-composer-tools ask-image-only">
                                <SessionImages session={session} entry={imageEntry} />
                            </div>
                        </AskNoModelsWorkspace>
                    ) : (
                        <ConversationWorkspace
                            opening={!session.returningImage && routeId && routeId !== shownConversationId ? (
                                <div role={notices.open || notices.read ? "alert" : "status"} data-ask-state="opening" className="m-auto">
                                    {notices.open || notices.read ? <>
                                        <span>{notices.open ?? notices.read}</span>
                                        <Button variant="ghost" data-ask-action="retry-open" onClick={() => session.open(routeId)}>重试打开对话</Button>
                                    </> : "正在打开对话…"}
                                </div>
                            ) : null}
                            conversation={conversation?.conversation ?? null}
                            handoffConversationId={
                                conversation?.conversation.id ?? null
                            }
                            allMessages={conversation?.messages ?? []}
                            isStreaming={isStreaming || handedOverStreaming || !!session.chatTask}
                            draftCommand={draftCommand}
                            draftKey={draftKey}
                            view={session.view}
                            navigation={<>
                                <GenerationStatus key={accountId} owner={accountId} conversationId={session.conversation?.id ?? null}
                                    state={session.tasks} draftIdentity={draft.identity} onRecover={session.recoverQuestion}
                                    onResearch={canReadResearch ? session.setResearchId : undefined} />
                                <SessionNavigation session={session} />
                            </>}
                            mentions={session.editor.mentions}
                            onMentionsChange={session.editor.changeMentions}
                            imageOnlyActions={modelsLoaded && imageEntry && noTextEditor ? (
                                <div className="ask-composer-tools ask-image-only">
                                    <SessionImages session={session} entry={imageEntry} />
                                </div>
                            ) : undefined}
                            session={session}
                            savingDefaults={savingDefaults}
                            sendLabel={session.delivery.label}
                            sendDisabled={session.delivery.disabled}
                            onDraftChange={session.editor.onDraftChange}
                            models={models}
                            modelsLoaded={modelsLoaded}
                            modelOptions={modelOptions}
                            selectedModelId={selectedModelId}
                            supportsVision={session.supportsVision}
                            supportsTools={session.supportsTools}
                            supportsNativeSearch={session.supportsNativeSearch}
                            reasoningModel={session.reasoningModel}
                            onSelectModel={handleUserSelectModel}
                            generationConfig={generationConfig}
                            onChangeGenerationConfig={(cfg) => {
                                userEditedConfigRef.current = true;
                                setGenerationConfig(cfg);
                            }}
                            onSaveDefaultGenerationConfig={
                                saveGenerationDefault
                            }
                            onResetDefaultGenerationConfig={() =>
                                saveGenerationDefault(null)
                            }
                            isDefaultGenerationConfig={Boolean(
                                models.find(
                                    (m) =>
                                        m.id === selectedModelId &&
                                        userDefaults.models?.[m.modelId],
                                ),
                            )}
                            toolsConfig={session.tools}
                            onChangeToolsConfig={(cfg) => choice.changeTools(cfg, session.tools)}
                            capabilities={capabilities}
                            onSend={session.delivery.send}
                            onStop={() => {
                                if (isStreaming) stopStream();
                                else if (handedOverStreaming) handedOverStopRef.current?.();
                                else if (session.chatTask) cancelTask(session.chatTask.taskId);
                            }}
                            onRegenerate={async (msgId) => {
                                const targetMsg = conversation?.messages.find(
                                    (m) => m.id === msgId,
                                );
                                const prior =
                                    targetMsg &&
                                    conversation?.messages.find(
                                        (m) =>
                                            m.id === targetMsg.parentMessageId,
                                    );
                                if (!prior) return;
                                await session.delivery.send(
                                    prior.content,
                                    undefined,
                                    { regenerateMessageId: msgId },
                                );
                            }}
                            onEditAndResend={async (msgId, newContent) => {
                                await session.delivery.send(
                                    newContent,
                                    undefined,
                                    { editMessageId: msgId },
                                );
                            }}
                            onOpenDrawer={() => setDrawerOpen(true)}
                            sidebarCollapsed={desktopSidebarCollapsed}
                            hideDesktopSidebarToggle={useLeadingToggle}
                            hideDrawerToggle={useLeadingToggle}
                            fullScreen={Boolean(fullScreen)}
                            onExpandSidebar={() => setSidebarCollapsed(false)}
                            onNewConversation={handleNewSidebarConversation}
                            onRenameConversation={(newTitle) =>
                                conversation
                                    ? renameConversation(
                                          conversation.conversation.id,
                                          newTitle,
                                      )
                                    : Promise.resolve()
                            }
                            onDeleteConversation={() =>
                                conversation
                                    ? deleteConversation(
                                          conversation.conversation.id,
                                          conversation.conversation.title,
                                      )
                                    : Promise.resolve()
                            }
                            onAttachmentCountChange={reportAttachments}
                            onToggleHistory={toggleHistoryMode}
                            onSaveSystemInstruction={saveSystemInstruction}
                            onSelectLeafMessage={session.view.readLeaf}
                            isNewConversationTemporary={!newConvHistoryEnabled}
                            newConversationInstruction={
                                newConvSystemInstruction
                            }
                            windowToolbar={windowToolbar}
                            mergeIntoTitlebar={mergeIntoTitlebar}
                        />
                    )}
                </AnswerActions>
                </ImageInteractionProvider>
            </div>

            <Dialog open={managingModels} onOpenChange={(open) => {
                setManagingModels(open);
                if (!open) runtime.retry();
            }}>
                <DialogContent size="wide" scrollable className="ask-model-settings"
                    finalFocus={() =>
                        workspaceRef.current?.querySelector<HTMLTextAreaElement>(".image-studio-card textarea") ??
                        workspaceRef.current?.querySelector<HTMLTextAreaElement>(".ask-composer__textarea")
                    }>
                    <DialogHeader className="flex items-center justify-between gap-2">
                        <DialogTitle>管理模型</DialogTitle>
                        <DialogClose>返回对话</DialogClose>
                    </DialogHeader>
                    {managingModels && <Suspense fallback={<p role="status">正在读取模型设置…</p>}>
                        <ModelSettings host={host} />
                    </Suspense>}
                </DialogContent>
            </Dialog>
            <AlertDialog open={keepingTemporary} onOpenChange={setKeepingTemporary}>
                <AlertDialogContent>
                    <AlertDialogHeader>
                        <AlertDialogTitle>将临时对话保存到历史？</AlertDialogTitle>
                        <AlertDialogDescription>
                            将保留本对话的消息、附件和图片，图片会进入图库。临时的选模和工具开关不写入长期偏好。
                        </AlertDialogDescription>
                    </AlertDialogHeader>
                    <AlertDialogFooter>
                        <AlertDialogCancel>取消</AlertDialogCancel>
                        <AlertDialogAction data-ask-action="keep-temporary" data-agent-confirm="将临时消息、附件和图片长期保存到历史"
                            onClick={() => {
                                if (conversation && !conversation.conversation.historyEnabled)
                                    void session.applyHistoryMode(conversation.conversation, true);
                            }}>保存对话</AlertDialogAction>
                    </AlertDialogFooter>
                </AlertDialogContent>
            </AlertDialog>
            <AlertDialog
                open={!!temporaryTarget}
                onOpenChange={(value) => {
                    if (!value) setTemporaryTarget(null);
                }}
            >
                <AlertDialogContent>
                    <AlertDialogHeader>
                        <AlertDialogTitle>转为临时对话？</AlertDialogTitle>
                        <AlertDialogDescription>
                            将移出历史和空间，清除置顶、收藏、相关记忆与本机草稿。图库不再收录这些图片。关闭、切换或到期后将删除对话及未另存的附件和图片；已另存的成果不受影响。
                        </AlertDialogDescription>
                    </AlertDialogHeader>
                    <AlertDialogFooter>
                        <AlertDialogCancel>取消</AlertDialogCancel>
                        <AlertDialogAction
                            data-agent-confirm="转为临时对话并移除历史、收藏和记忆"
                            onClick={() => {
                                if (temporaryTarget)
                                    void session.applyHistoryMode(
                                        temporaryTarget,
                                        false,
                                    );
                                setTemporaryTarget(null);
                            }}
                        >
                            转为临时
                        </AlertDialogAction>
                    </AlertDialogFooter>
                </AlertDialogContent>
            </AlertDialog>
            <AlertDialog
                open={leave !== null}
                onOpenChange={(open) => {
                    if (!open) cancelLeave();
                }}
            >
                <AlertDialogContent>
                    <AlertDialogHeader>
                        <AlertDialogTitle>
                            {leave ? LEAVE_TITLES[leave] : ""}
                        </AlertDialogTitle>
                        <AlertDialogDescription>
                            {leave
                                ? lossDescriptions(currentLoss(), leave).join(
                                      "",
                                  )
                                : ""}
                        </AlertDialogDescription>
                    </AlertDialogHeader>
                    <AlertDialogFooter>
                        <AlertDialogCancel onClick={cancelLeave}>
                            取消
                        </AlertDialogCancel>
                        <AlertDialogAction
                            data-agent-confirm="离开当前 AI 对话并放弃未保存的内容"
                            onClick={confirmLeave}
                        >
                            {leave ? LEAVE_ACTIONS[leave] : ""}
                        </AlertDialogAction>
                    </AlertDialogFooter>
                </AlertDialogContent>
            </AlertDialog>
            <StatusBanner
                open={runtime.status === "failed"}
                data-ask-notice="runtime" data-ask-scope="account"
                tone="error"
                className="ask-page-banner flex items-center justify-between gap-2"
            >
                无法读取模型设置，发送已暂停。
                <Button variant="ghost" size="sm" onClick={runtime.retry}>重试</Button>
            </StatusBanner>
            <StatusBanner
                open={Boolean(baseError) && runtime.status !== "failed"}
                data-ask-notice="base" data-ask-scope="account"
                tone="error"
                className="ask-page-banner flex items-center justify-between gap-2"
            >
                <span className="min-w-0 flex-1">无法加载对话设置：{baseError}</span>
                <Button
                    variant="ghost"
                    size="sm"
                    data-ask-action="retry-base"
                    disabled={baseLoading}
                    onClick={() => setBaseAttempt((attempt) => attempt + 1)}
                >
                    重试
                </Button>
            </StatusBanner>
            <StatusBanner
                open={Boolean(modelNotice) && !baseError && !notices.send && !choice.error && runtime.status !== "failed"}
                data-ask-notice="modelNotice" data-ask-scope="visit"
                tone="info"
                density="compact"
                className="ask-page-banner flex items-center justify-between gap-2"
            >
                <span className="min-w-0 flex-1">{modelNotice}</span>
                <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    className="h-6 min-h-6 w-6 min-w-6 shrink-0 text-inherit"
                    aria-label="关闭提示"
                    onClick={() => setModelNotice(null)}
                >
                    <X size="1em" className="icon-sm" aria-hidden="true" />
                </Button>
            </StatusBanner>
            {(Object.keys(notices) as (keyof typeof notices)[]).map((operation) => {
                if (operation === "open" || operation === "modelNotice" || operation === "recovered" || operation === "send") return null;
                if (operation === "read" && !shownConversationId && !session.adoptingImage) return null;
                const label = operationLabels[operation];
                const retryRead = operation === "read" && (shownConversationId || session.adoptingImage)
                    ? () => void session.view.refresh({ conversationId: shownConversationId ?? session.adoptingImage })
                    : operation === "history" ? session.refreshHistory : undefined;
                return <StatusBanner key={operation} data-ask-notice={operation} data-ask-scope="visit"
                    tone={operation === "preferences" ? "warning" : "error"} density="compact"
                    className="ask-page-banner flex items-center justify-between gap-2">
                    <span className="min-w-0 [overflow-wrap:anywhere]">{label && label + "："}{notices[operation]}</span>
                    {retryRead && <Button type="button" data-ask-action={operation === "read" ? "retry-read" : "retry-history"}
                        variant="ghost" size="sm" onClick={retryRead}>重新读取</Button>}
                    {operation === "stop" && stopTaskId && <Button type="button" variant="ghost" size="sm"
                        data-ask-action="verify-stop" onClick={() => {
                            if (session.tasks.controls.some(task => task.taskId === stopTaskId))
                                return session.tasks.invalidateTask(stopTaskId, "manual");
                            void session.tasks.verify(stopTaskId).catch(error =>
                                channel.stopCheckFailed(stopTaskId, errorMessage(error)));
                        }}>核实进度</Button>}
                    {operation === "action" && <Button type="button" variant="ghost" size="icon" aria-label="关闭操作提示"
                        onClick={() => channel.action(null)}><X size="1em" /></Button>}
                </StatusBanner>;
            })}

            <ProviderDialog
                open={quickConnectOpen}
                quickConnect
                editingProvider={null}
                expectedUserId={accountId ?? undefined}
                isAdmin={false}
                working={quickConnectWorking}
                onClose={() => setQuickConnectOpen(false)}
                onSave={handleQuickConnectSave}
            />
            <UndoToast
                open={undoConversation !== null}
                message={`已删除“${undoConversation?.title ?? ""}”`}
                onUndo={() => void undoDelete()}
                onClose={() => setUndoConversation(null)}
            />
        </PageShell>
    );
}
