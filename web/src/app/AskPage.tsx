import type {
    AiGenerationDefaultsDto,
    PreferencesDto,
} from "@shared/contracts.ts";
import {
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
import type {
    AskNoteHandoffState,
    MentionedNoteItem,
} from "../features/ask/NoteMentionPicker.tsx";
import { ConversationSidebar } from "../features/ask/ConversationSidebar.tsx";
import { ConversationWorkspace } from "../features/ask/ConversationWorkspace.tsx";
import type { ComposerDraftCommand } from "../features/ask/assistant-runtime.tsx";
import type {
    AiCapabilitiesDto,
    ConversationFullData,
    GenerationConfig,
    ToolsConfig,
} from "../features/ask/types.ts";
import { useAskStream } from "../features/ask/useAskStream.ts";
import { pickDefaultModelId } from "../features/ask/ask-ui-helpers.ts";
import { TemporaryLeaseOwner } from "../features/ask/temporary-lease.ts";
import { api, json } from "../lib/api.ts";
import {
    type ExpandedAnswerState,
    getInlineAnswerLive,
    subscribeInlineAnswerLive,
} from "../features/inline-ai/inline-answer.ts";
import {
    subscribeAiCapabilitiesChanged,
    usableModels,
} from "../features/omnibox/useAiModels.ts";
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

const NO_TOOLS: ToolsConfig = {
    documents: false,
    apps: false,
    webSearch: false,
};

function conversationPath(id: string): string {
    return `/api/ai/conversations/${encodeURIComponent(id)}`;
}

import {
    type ConversationModelResolution,
    resolveConversationModelFallback,
} from "./ask-model-fallback.ts";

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
    const { user } = useAppState();
    return (
        <PageHostProvider host={props.host}>
            <AskWorkspaceContent key={user?.id ?? "anonymous"} {...props} />
        </PageHostProvider>
    );
}

function AskWorkspaceContent(
    {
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
    },
) {
    const { user, loadPreferences, updatePreferencesCache } = useAppState();
    const { location, navigate, Link } = host;
    // The home answer card hands over its conversation so the first frame of the
    // shared-element transition already shows it; the server copy replaces it.
    const handedOver = (location.state as Partial<ExpandedAnswerState> | null)
        ?.conversation;

    const inputRef = useRef("");
    const [draftCommand, setDraftCommand] = useState<ComposerDraftCommand>({
        text: "",
        version: 0,
    });
    const handleDraftChange = useCallback((text: string) => {
        inputRef.current = text;
    }, []);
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
    const [fetchedModels, setFetchedModels] = useState<AiModelDto[]>([]);
    const models = usesSharedModels ? sharedAiModels : fetchedModels;
    const [providers, setProviders] = useState<AiProviderDto[]>([]);
    const [selectedModelId, setSelectedModelId] = useState<string | null>(
        initialSelectedModelId,
    );
    const [history, setHistory] = useState<AiConversationDto[]>([]);
    const [conversation, setConversation] = useState<
        ConversationFullData | null
    >(() =>
        handedOver && handedOver.conversation.id === routeId ? handedOver : null
    );
    const [syncedHandedOver, setSyncedHandedOver] = useState<
        ConversationFullData | undefined
    >(handedOver);
    const [baseLoaded, setBaseLoaded] = useState(false);
    const modelsLoaded = usesSharedModels
        ? (sharedAiModelsLoaded ?? true)
        : baseLoaded;
    const loaded = baseLoaded && modelsLoaded;
    const modelInitializedRef = useRef(initialModelsLoaded);
    const defaultsAppliedRef = useRef(false);
    const userEditedConfigRef = useRef(false);
    const handedOverRef = useRef(Boolean(conversation));
    const openedRouteRef = useRef<string | null>(null);
    if (handedOver && handedOver !== syncedHandedOver) {
        setSyncedHandedOver(handedOver);
        if (handedOver.conversation.id === routeId) {
            handedOverRef.current = true;
            setConversation(handedOver);
        }
    }
    const [capabilities, setCapabilities] = useState<AiCapabilitiesDto | null>(
        null,
    );

    // Generation and streaming states
    const [generationConfig, setGenerationConfig] = useState<GenerationConfig>(
        () => {
            const activeModel = initialSelectedModelId
                ? initialModels.find((item) =>
                    item.id === initialSelectedModelId
                )
                : undefined;
            return activeModel
                ? resolveModelSwitchGenerationConfig({
                    targetModel: activeModel,
                    userDefaults: {},
                })
                : {};
        },
    );
    const [userDefaults, setUserDefaults] = useState<AiGenerationDefaultsDto>(
        {},
    );
    const [toolsConfig, setToolsConfig] = useState<ToolsConfig>(NO_TOOLS);
    const [draftKey, setDraftKey] = useState(0);
    const [mentionCommand, setMentionCommand] = useState<
        { note: MentionedNoteItem; version: number } | undefined
    >(undefined);
    const handledNoteHandoffIdRef = useRef<number>(0);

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
    const [error, setError] = useState<string | null>(null);
    const [modelNotice, setModelNotice] = useState<string | null>(null);
    const [leaseOwner] = useState(() => new TemporaryLeaseOwner(setError));
    const [undoConversation, setUndoConversation] = useState<
        {
            id: string;
            title: string;
            timer: number;
        } | null
    >(null);

    // Generation epoch counter to prevent old stream callbacks from hijacking switched conversation
    const generationEpochRef = useRef(0);
    const toolsSaveSeqRef = useRef(0);
    const draftsRef = useRef<Record<string, string>>({});
    const convRef = useRef<ConversationFullData | null>(null);
    convRef.current = conversation;

    const selectedModel = models.find((m) => m.id === selectedModelId) ?? null;
    const effectiveToolsConfig: ToolsConfig = {
        documents: Boolean(
            selectedModel?.supportsTools &&
                capabilities?.tools.documents !== false &&
                toolsConfig.documents,
        ),
        apps: Boolean(selectedModel?.supportsTools && toolsConfig.apps),
        webSearch: Boolean(
            toolsConfig.webSearch && (
                (selectedModel?.supportsTools &&
                    capabilities?.tools.webSearch === true) ||
                Boolean(
                    selectedModel?.nativeWebSearchMode &&
                        selectedModel.nativeWebSearchMode !== "disabled",
                )
            ),
        ),
    };

    const {
        isStreaming,

        stop: stopStream,
        reset: resetStream,
        sendChatRequest,
    } = useAskStream({
        user,
        models,
        selectedModelId,
        conversation,
        setConversation,
        setHistory,
        setError,
        setInput: replaceDraft,
        newConvHistoryEnabled,
        newConvSystemInstruction,
        toolsConfig: effectiveToolsConfig,
        generationConfig,
        generationEpochRef,
        onTemporaryLease: (id, lease, active) => {
            if (active) void leaseOwner.acquire(id, lease);
            else leaseOwner.discard(id, lease);
        },
    });

    const [handedOverStreaming, setHandedOverStreaming] = useState(false);
    const handedOverStopRef = useRef<(() => void) | null>(null);

    // What leaving would lose. Read when a decision is needed, never rendered.
    const streamingRef = useRef(isStreaming);
    streamingRef.current = isStreaming;
    const attachmentsRef = useRef(0);
    const reportAttachments = useCallback((count: number) => {
        attachmentsRef.current = count;
    }, []);
    const windowManager = useWindowManager();
    const [closeRequested, setCloseRequested] = useState(false);
    const leaveSettled = useRef(false);
    function currentLoss(): AskLoss {
        const current = convRef.current;
        const key = current?.conversation.id ?? "new";
        return {
            streaming: streamingRef.current,
            temporary: current !== null && !current.conversation.historyEnabled,
            attachments: attachmentsRef.current > 0,
            draft: inputRef.current.trim() !== "" ||
                Object.entries(draftsRef.current).some(([draftKey, text]) =>
                    draftKey !== key && text.trim() !== ""
                ),
        };
    }
    // Only replacing the shown conversation or signing out destroys this
    // content: the window may be minimized, hidden, or left for other windows.
    const blocked = useNavigationGuard({
        blocks: (intent) => {
            const next = intent.nextLocation;
            if (next.key === DESTRUCTIVE_ACTION_KEY) {
                return needsConfirmation(currentLoss(), "logout");
            }
            const target = aiTarget(next.pathname);
            if (target === undefined) return false;
            if (target === (convRef.current?.conversation.id ?? null)) {
                return false;
            }
            return needsConfirmation(currentLoss(), "switch");
        },
        warnOnUnload: () => warnsOnUnload(currentLoss()),
    });
    // Closing the window asks first when something would be lost.
    const registerCloseGuard = windowManager?.registerCloseGuard;
    useEffect(() =>
        registerCloseGuard?.("ai", () => {
            if (!needsConfirmation(currentLoss(), "close")) return false;
            setCloseRequested(true);
            return true;
        }), [registerCloseGuard]);
    const leave: AskLeave | null = blocked
        ? blocked.location.key === DESTRUCTIVE_ACTION_KEY ? "logout" : "switch"
        : closeRequested
        ? "close"
        : null;
    useEffect(() => {
        if (leave) leaveSettled.current = false;
    }, [leave]);
    function cancelLeave() {
        if (leaveSettled.current) return;
        leaveSettled.current = true;
        setCloseRequested(false);
        blocked?.reset();
    }
    function confirmLeave() {
        if (leaveSettled.current) return;
        leaveSettled.current = true;
        if (blocked) {
            blocked.proceed();
            return;
        }
        setCloseRequested(false);
        windowManager?.close("ai", { confirmed: true });
    }

    // Helper: purge temporary conversation on switch or teardown
    function purgeTemporaryIfNeeded(conv: ConversationFullData | null) {
        if (conv && !conv.conversation.historyEnabled) {
            delete draftsRef.current[conv.conversation.id];
        }
        leaseOwner.release();
    }

    // Teardown on unmount and pagehide
    useEffect(() => {
        const handlePageHide = () => {
            generationEpochRef.current += 1;
            stopStream();
            purgeTemporaryIfNeeded(convRef.current);
        };
        const handlePageShow = (event: PageTransitionEvent) => {
            const current = convRef.current;
            if (
                event.persisted && current &&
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
            stopStream();
            purgeTemporaryIfNeeded(convRef.current);
            if (undoConversation?.timer) {
                clearTimeout(undoConversation.timer);
            }
        };
    }, []);

    // Initial data load (reuses shared aiModels and AppState preferences when available)
    useEffect(() => {
        if (!user) {
            setToolsConfig(NO_TOOLS);
            return;
        }
        let alive = true;
        setToolsConfig(NO_TOOLS);

        Promise.all([
            api<AiProviderDto[]>("/api/ai/providers"),
            usesSharedModels
                ? Promise.resolve<AiModelDto[] | null>(null)
                : api<AiModelDto[]>("/api/ai/models"),
            api<AiConversationDto[]>("/api/ai/conversations"),
            api<AiCapabilitiesDto>("/api/ai/capabilities"),
            loadPreferences(),
        ])
            .then(([p, m, h, caps, preferences]) => {
                if (!alive) return;
                setProviders(p);
                if (m !== null) setFetchedModels(usableModels(m));
                setHistory(h);
                setCapabilities(caps);
                const defaults = preferences?.aiGenerationDefaults ?? {};
                setUserDefaults(defaults);
                setToolsConfig({
                    documents: Boolean(defaults.tools?.documents),
                    apps: Boolean(defaults.tools?.apps),
                    webSearch: Boolean(defaults.tools?.webSearch),
                });
                setBaseLoaded(true);
            })
            .catch((e) => {
                if (alive) setError(errorMessage(e));
            });

        return () => {
            alive = false;
        };
    }, [user?.id, usesSharedModels, loadPreferences]);

    // Refresh runtime capabilities when admin updates web search settings
    useEffect(() => {
        if (!user) return;
        let alive = true;
        const unsubscribe = subscribeAiCapabilitiesChanged(() => {
            void api<AiCapabilitiesDto>("/api/ai/capabilities")
                .then((caps) => {
                    if (alive) setCapabilities(caps);
                })
                .catch(() => {});
        });
        return () => {
            alive = false;
            unsubscribe();
        };
    }, [user?.id]);

    // Select default model as soon as models are ready, and keep selection valid
    // if the available model list changes.
    useEffect(() => {
        if (!modelsLoaded) return;
        const needsInit = !modelInitializedRef.current;
        const needsFallback = (selectedModelId &&
            !models.some((model) => model.id === selectedModelId)) ||
            (!selectedModelId && models.length > 0);
        if (!needsInit && !needsFallback) return;
        modelInitializedRef.current = true;
        const def = pickDefaultModelId(models);
        setSelectedModelId(def);
        if (!def) setModelNotice(null);
        const activeModel = models.find((item) => item.id === def);
        if (!activeModel) return;
        if (!userEditedConfigRef.current) {
            setGenerationConfig(
                resolveModelSwitchGenerationConfig({
                    targetModel: activeModel,
                    userDefaults,
                }),
            );
        }
        if (needsInit && !activeModel.supportsTools) setToolsConfig(NO_TOOLS);
    }, [modelsLoaded, models, userDefaults, selectedModelId]);

    // Apply saved generation defaults once preferences finish loading.
    useEffect(() => {
        if (!baseLoaded || !modelsLoaded || defaultsAppliedRef.current) return;
        defaultsAppliedRef.current = true;
        if (userEditedConfigRef.current) return;
        const activeModel = models.find((item) => item.id === selectedModelId);
        if (!activeModel) return;
        const nextConfig = resolveModelSwitchGenerationConfig({
            targetModel: activeModel,
            userDefaults,
        });
        setGenerationConfig((previous) =>
            previous.temperature === nextConfig.temperature &&
                previous.topP === nextConfig.topP &&
                previous.maxTokens === nextConfig.maxTokens &&
                previous.reasoningEffort === nextConfig.reasoningEffort
                ? previous
                : nextConfig
        );
        if (!activeModel.supportsTools) setToolsConfig(NO_TOOLS);
    }, [baseLoaded, modelsLoaded, models, selectedModelId, userDefaults]);

    // Continue receiving live tokens when expanded from Home mid-stream.
    useEffect(() => {
        if (!routeId) {
            setHandedOverStreaming(false);
            handedOverStopRef.current = null;
            return;
        }
        let alive = true;
        const unsubscribe = subscribeInlineAnswerLive(routeId, (event) => {
            if (!alive) return;
            setConversation(event.conversation);
            setHandedOverStreaming(event.isStreaming);
            handedOverStopRef.current = event.isStreaming
                ? (event.stop ?? null)
                : null;
            if (!event.isStreaming) {
                void api<AiConversationDto[]>("/api/ai/conversations")
                    .then((items) => {
                        if (alive) setHistory(items);
                    })
                    .catch(() => {});
            }
        });
        return () => {
            alive = false;
            unsubscribe();
            setHandedOverStreaming(false);
            handedOverStopRef.current = null;
        };
    }, [routeId]);

    // The URL names the conversation: /ask/:id opens it (deep link, sidebar,
    // history navigation) and /ask is the empty workspace.
    useEffect(() => {
        if (!loaded) return;
        if (!routeId) {
            if (openedRouteRef.current !== null) {
                openedRouteRef.current = null;
                startNewConversation();
            }
            return;
        }
        if (openedRouteRef.current === routeId) return;
        openedRouteRef.current = routeId;
        const alreadyShown = conversation?.conversation.id === routeId &&
            !handedOverRef.current;
        handedOverRef.current = false;
        if (!alreadyShown) void openConversation(routeId);
    }, [routeId, loaded]);

    // A conversation started on this page gets its own URL once the server names it.
    const shownConversationId = conversation?.conversation.id;
    useLayoutEffect(() => {
        if (shownConversationId && shownConversationId !== routeId) {
            navigate(routes.askConversation(shownConversationId), {
                replace: true,
            });
        }
    }, [shownConversationId]);

    // Handle model change and resolve reasoning level compatibility
    function handleSelectModel(
        newModelId: string,
        options?: { preserveNotice?: boolean },
    ) {
        setSelectedModelId(newModelId);
        if (!options?.preserveNotice) setModelNotice(null);
        const newModel = models.find((m) => m.id === newModelId);
        if (!newModel) return;
        setGenerationConfig(
            resolveModelSwitchGenerationConfig({
                targetModel: newModel,
                currentConfig: generationConfig,
                userDefaults,
            }),
        );
    }

    async function handleChangeToolsConfig(next: ToolsConfig) {
        const normalized: ToolsConfig = {
            documents: Boolean(next.documents),
            apps: Boolean(next.apps),
            webSearch: Boolean(next.webSearch),
        };
        setToolsConfig(normalized);
        if (!user) return;
        const seq = ++toolsSaveSeqRef.current;
        try {
            const preferences = await api<PreferencesDto>(
                "/api/preferences",
                json("PATCH", {
                    aiGenerationDefaults: {
                        tools: normalized,
                    },
                }),
            );
            if (seq !== toolsSaveSeqRef.current) return;
            updatePreferencesCache(preferences);
            setUserDefaults(preferences.aiGenerationDefaults ?? {});
        } catch (err) {
            if (seq === toolsSaveSeqRef.current) {
                setError(errorMessage(err));
            }
        }
    }

    async function saveGenerationDefault(config: GenerationConfig | null) {
        const selected = models.find((m) => m.id === selectedModelId);
        if (!selected) return;
        try {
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
        } catch (error) {
            setError(errorMessage(error));
            throw error;
        }
    }

    // Save and switch drafts
    function switchDraft(nextConversationId: string | null) {
        const currentKey = conversation?.conversation.id ?? "new";
        draftsRef.current[currentKey] = inputRef.current;
        const nextKey = nextConversationId ?? "new";
        replaceDraft(draftsRef.current[nextKey] ?? "");
        setDraftKey((key) => key + 1);
    }

    // Open existing conversation
    async function openConversation(id: string) {
        generationEpochRef.current += 1;
        const epoch = generationEpochRef.current;
        resetStream();
        if (conversation?.conversation.id !== id) {
            purgeTemporaryIfNeeded(conversation);
        }
        switchDraft(id);

        const live = getInlineAnswerLive(id);
        if (live) {
            setConversation(live.conversation);
            setHandedOverStreaming(live.isStreaming);
            handedOverStopRef.current = live.stop ?? null;
            const liveActive = live.conversation.messages.find((message) =>
                message.id ===
                    live.conversation.conversation.activeLeafMessageId
            ) ?? live.conversation.messages.findLast((message) =>
                message.role === "assistant"
            );
            const liveResolution = resolveConversationModelFallback({
                models,
                activeMessage: liveActive,
            });
            if (liveResolution.modelId) {
                handleSelectModel(liveResolution.modelId, {
                    preserveNotice: true,
                });
                setModelNotice(liveResolution.fallbackNotice);
            } else {
                setModelNotice(null);
            }
            if (!keepDrawerOpenOnSelectRef.current) setDrawerOpen(false);
            setError(null);
            return;
        }

        try {
            const data = await api<ConversationFullData>(conversationPath(id));
            if (epoch !== generationEpochRef.current) return;
            if (!data.conversation.historyEnabled) void leaseOwner.acquire(id);
            setConversation(data);
            const activeMessage = data.messages.find((message) =>
                message.id === data.conversation.activeLeafMessageId
            ) ?? data.messages.findLast((message) =>
                message.role === "assistant"
            );
            const resolution = resolveConversationModelFallback({
                models,
                activeMessage,
            });
            if (resolution.modelId) {
                handleSelectModel(resolution.modelId, {
                    preserveNotice: true,
                });
                setModelNotice(resolution.fallbackNotice);
            } else if (activeMessage?.modelId) {
                setSelectedModelId(null);
                setModelNotice(null);
            } else {
                setModelNotice(null);
            }
            if (!keepDrawerOpenOnSelectRef.current) setDrawerOpen(false);
            setError(null);
        } catch (e) {
            if (epoch !== generationEpochRef.current) return;
            setConversation(null);
            setError(errorMessage(e));
        }
    }

    const incomingNoteHandoff =
        (location.state as Partial<AskNoteHandoffState> | null)?.noteHandoff;
    useEffect(() => {
        if (
            !incomingNoteHandoff ||
            incomingNoteHandoff.id === handledNoteHandoffIdRef.current
        ) return;
        handledNoteHandoffIdRef.current = incomingNoteHandoff.id;

        if (streamingRef.current || handedOverStreaming) {
            setError("当前回答生成中，请在完成后再带入文档。");
            return;
        }
        if (convRef.current !== null) {
            startNewConversation();
        }
        setMentionCommand({
            note: incomingNoteHandoff.note,
            version: incomingNoteHandoff.id,
        });
        if (incomingNoteHandoff.draft?.trim()) {
            replaceDraft(incomingNoteHandoff.draft);
        }
    }, [incomingNoteHandoff, handedOverStreaming]);

    function startNewConversation() {
        generationEpochRef.current += 1;
        resetStream();
        purgeTemporaryIfNeeded(conversation);
        switchDraft(null);
        setConversation(null);
        setNewConvHistoryEnabled(true);
        setNewConvSystemInstruction(null);
        setDrawerOpen(false);
        setError(null);
        setModelNotice(null);
    }

    async function patchConversation(
        id: string,
        patch: Record<string, unknown>,
        options?: { syncHistory?: boolean; checkEpoch?: boolean },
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
            if (options?.syncHistory) {
                setHistory((items) =>
                    items.map((item) => (item.id === id ? result : item))
                );
            }
            setConversation((curr) =>
                curr?.conversation.id === id
                    ? { ...curr, conversation: result }
                    : curr
            );
            return result;
        } catch (e) {
            if (!options?.checkEpoch || epoch === generationEpochRef.current) {
                setError(errorMessage(e));
            }
            return null;
        }
    }

    async function renameConversation(id: string, nextTitle: string) {
        await patchConversation(id, { title: nextTitle }, {
            syncHistory: true,
        });
    }

    // Delete conversation with 5s undo
    async function deleteConversation(id: string, title: string) {
        try {
            await api(conversationPath(id), { method: "DELETE" });
            setHistory((items) => items.filter((item) => item.id !== id));
            delete draftsRef.current[id];
            if (conversation?.conversation.id === id) {
                generationEpochRef.current += 1;
                stopStream();
                setConversation(null);
                switchDraft(null);
                navigate(routes.ask, { replace: true });
            }
            if (undoConversation?.timer) clearTimeout(undoConversation.timer);
            const timer = Number(globalThis.setTimeout(() => {
                setUndoConversation(null);
            }, 5000));
            setUndoConversation({ id, title, timer });
        } catch (e) {
            setError(errorMessage(e));
        }
    }

    async function undoDelete() {
        if (!undoConversation) return;
        const { id } = undoConversation;
        clearTimeout(undoConversation.timer);
        setUndoConversation(null);
        try {
            await api(`${conversationPath(id)}/restore`, json("POST", {}));
            const [restoredConv, items] = await Promise.all([
                api<ConversationFullData>(conversationPath(id)),
                api<AiConversationDto[]>("/api/ai/conversations"),
            ]);
            setHistory(items);
            setConversation(restoredConv);
        } catch (e) {
            setError(errorMessage(e));
        }
    }

    async function toggleHistoryMode(historyEnabled: boolean) {
        if (!conversation) {
            setNewConvHistoryEnabled(historyEnabled);
            return;
        }
        const result = await patchConversation(
            conversation.conversation.id,
            { historyEnabled },
            { syncHistory: true, checkEpoch: true },
        );
        if (!result) return;
        if (historyEnabled) leaseOwner.forget();
        else void leaseOwner.acquire(result.id);
    }

    async function saveSystemInstruction(instruction: string | null) {
        if (!conversation) {
            setNewConvSystemInstruction(instruction);
            return;
        }
        await patchConversation(conversation.conversation.id, {
            systemInstruction: instruction,
        });
    }

    async function selectLeafMessage(leafId: string) {
        if (!conversation) return;
        await patchConversation(conversation.conversation.id, {
            activeLeafMessageId: leafId,
        });
    }

    const modelOptions = useMemo(
        () =>
            models.map((model) => ({
                id: model.id,
                label: model.displayName,
                provider: providers.find((p) => p.id === model.providerId)
                    ?.name ?? "服务商",
            })),
        [models, providers],
    );
    const routeIdRef = useRef(routeId);
    routeIdRef.current = routeId;
    const openConversationRef = useRef(openConversation);
    openConversationRef.current = openConversation;
    const startNewConversationRef = useRef(startNewConversation);
    startNewConversationRef.current = startNewConversation;
    const renameConversationRef = useRef(renameConversation);
    renameConversationRef.current = renameConversation;
    const deleteConversationRef = useRef(deleteConversation);
    deleteConversationRef.current = deleteConversation;
    const handleCollapseSidebar = useCallback(() => {
        setSidebarCollapsed(true);
    }, []);
    const handleSelectSidebarConversation = useCallback((id: string) => {
        if (id === routeIdRef.current) void openConversationRef.current(id);
        else navigate(routes.askConversation(id));
    }, [navigate]);
    const handleNewSidebarConversation = useCallback(() => {
        if (routeIdRef.current) navigate(routes.ask);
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
    const keepDrawerOpenOnSelect = !host.narrow && Boolean(fullScreen);
    const keepDrawerOpenOnSelectRef = useRef(keepDrawerOpenOnSelect);
    keepDrawerOpenOnSelectRef.current = keepDrawerOpenOnSelect;
    const desktopSidebarCollapsed = !useDrawerMode && sidebarCollapsed;
    const sidebarOpen = useDrawerMode ? drawerOpen : !sidebarCollapsed;
    const useLeadingToggle = Boolean(host.inWindow && user && windowLeading);
    const mergeIntoTitlebar = Boolean(
        host.inWindow && (host.narrow || fullScreen) && windowToolbar,
    );

    return (
        <PageShell
            as={host.inWindow ? "section" : "main"}
            archetype="workbench"
            className="ask-page-shell"
            data-host-narrow={host.narrow ? "true" : undefined}
            data-sidebar-drawer-mode={useDrawerMode ? "true" : undefined}
            data-sidebar-collapsed={desktopSidebarCollapsed
                ? "true"
                : undefined}
        >
            {useLeadingToggle && windowLeading && createPortal(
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
                                aria-label={sidebarOpen
                                    ? "收起历史侧栏"
                                    : "展开历史侧栏"}
                                aria-expanded={sidebarOpen}
                                onClick={() =>
                                    useDrawerMode
                                        ? setDrawerOpen((prev) => !prev)
                                        : setSidebarCollapsed((prev) => !prev)}
                            />
                        }
                    >
                        {sidebarOpen
                            ? (
                                <ChromeIcon
                                    name="panel-left-close"
                                    fallback={PanelLeftClose}
                                    size="1em"
                                    className="icon-md"
                                    aria-hidden="true"
                                />
                            )
                            : (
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
            <div className="ask-workspace-layout">
                <ConversationSidebar
                    history={history}
                    historyLoaded={baseLoaded}
                    activeId={conversation?.conversation.id ?? null}
                    streamingConversationId={isStreaming || handedOverStreaming
                        ? (conversation?.conversation.id ?? null)
                        : null}
                    drawerOpen={drawerOpen}
                    onDrawerOpenChange={setDrawerOpen}
                    narrow={host.narrow}
                    keepDrawerOpenOnSelect={keepDrawerOpenOnSelect}
                    transparentBackdrop={keepDrawerOpenOnSelect}
                    restoreFocusRef={sidebarTriggerRef}
                    onCollapse={useLeadingToggle
                        ? undefined
                        : handleCollapseSidebar}
                    onSelectConversation={handleSelectSidebarConversation}
                    onNewConversation={handleNewSidebarConversation}
                    onRenameConversation={handleRenameSidebarConversation}
                    onDeleteConversation={handleDeleteSidebarConversation}
                />

                {modelsLoaded && models.length === 0
                    ? (
                        <AskNoModelsWorkspace
                            isAdmin={user.role === "admin"}
                            desktopSidebarCollapsed={desktopSidebarCollapsed}
                            hideDesktopSidebarToggle={useLeadingToggle}
                            hideDrawerToggle={useLeadingToggle}
                            onOpenDrawer={() => setDrawerOpen(true)}
                            onExpandSidebar={() => setSidebarCollapsed(false)}
                            Link={Link}
                            windowToolbar={windowToolbar}
                            mergeIntoTitlebar={mergeIntoTitlebar}
                        />
                    )
                    : (
                        <ConversationWorkspace
                            conversation={conversation?.conversation ?? null}
                            handoffConversationId={conversation?.conversation
                                .id ?? null}
                            allMessages={conversation?.messages ?? []}
                            isStreaming={isStreaming || handedOverStreaming}
                            draftCommand={draftCommand}
                            draftKey={draftKey}
                            mentionCommand={mentionCommand}
                            onDraftChange={handleDraftChange}
                            models={models}
                            modelsLoaded={modelsLoaded}
                            modelOptions={modelOptions}
                            selectedModelId={selectedModelId}
                            onSelectModel={handleSelectModel}
                            generationConfig={generationConfig}
                            onChangeGenerationConfig={(cfg) => {
                                userEditedConfigRef.current = true;
                                setGenerationConfig(cfg);
                            }}
                            onSaveDefaultGenerationConfig={saveGenerationDefault}
                            onResetDefaultGenerationConfig={() =>
                                saveGenerationDefault(null)}
                            isDefaultGenerationConfig={Boolean(
                                models.find((m) => m.id === selectedModelId &&
                                    userDefaults.models?.[m.modelId]
                                ),
                            )}
                            toolsConfig={toolsConfig}
                            onChangeToolsConfig={(cfg) =>
                                void handleChangeToolsConfig(cfg)}
                            capabilities={capabilities}
                            onSend={(text, atts) =>
                                sendChatRequest(text, atts, {
                                    parentMessageId: conversation?.conversation
                                        .activeLeafMessageId ??
                                        undefined,
                                })}
                            onStop={() => {
                                stopStream();
                                handedOverStopRef.current?.();
                            }}
                            onRegenerate={async (msgId) => {
                                const targetMsg = conversation?.messages.find((
                                    m,
                                ) => m.id === msgId);
                                const prior = targetMsg &&
                                    conversation?.messages.find((m) =>
                                        m.id === targetMsg.parentMessageId
                                    );
                                if (!prior) return;
                                await sendChatRequest(
                                    prior.content,
                                    undefined,
                                    {
                                        regenerateMessageId: msgId,
                                        parentMessageId:
                                            prior.parentMessageId ?? undefined,
                                    },
                                );
                            }}
                            onEditAndResend={async (msgId, newContent) => {
                                const targetMsg = conversation?.messages.find((
                                    m,
                                ) => m.id === msgId);
                                await sendChatRequest(newContent, undefined, {
                                    editMessageId: msgId,
                                    parentMessageId:
                                        targetMsg?.parentMessageId ??
                                            undefined,
                                });
                            }}
                            onOpenDrawer={() => setDrawerOpen(true)}
                            sidebarCollapsed={desktopSidebarCollapsed}
                            hideDesktopSidebarToggle={useLeadingToggle}
                            hideDrawerToggle={useLeadingToggle}
                            fullScreen={Boolean(fullScreen)}
                            onExpandSidebar={() => setSidebarCollapsed(false)}
                            onNewConversation={() => {
                                if (routeId) navigate(routes.ask);
                                else startNewConversation();
                            }}
                            onRenameConversation={(newTitle) =>
                                conversation
                                    ? renameConversation(
                                        conversation.conversation.id,
                                        newTitle,
                                    )
                                    : Promise.resolve()}
                            onDeleteConversation={() =>
                                conversation
                                    ? deleteConversation(
                                        conversation.conversation.id,
                                        conversation.conversation.title,
                                    )
                                    : Promise.resolve()}
                            onAttachmentCountChange={reportAttachments}
                            onToggleHistory={toggleHistoryMode}
                            onSaveSystemInstruction={saveSystemInstruction}
                            onSelectLeafMessage={selectLeafMessage}
                            isNewConversationTemporary={!newConvHistoryEnabled}
                            newConversationInstruction={newConvSystemInstruction}
                            windowToolbar={windowToolbar}
                            mergeIntoTitlebar={mergeIntoTitlebar}
                        />
                    )}
            </div>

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
                open={Boolean(modelNotice) && !error}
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
            <StatusBanner
                open={Boolean(error)}
                tone="error"
                className="ask-page-banner"
            >
                {error}
            </StatusBanner>

            <UndoToast
                open={undoConversation !== null}
                message={`已删除“${undoConversation?.title ?? ""}”`}
                onUndo={() => void undoDelete()}
                onClose={() => {
                    if (undoConversation) clearTimeout(undoConversation.timer);
                    setUndoConversation(null);
                }}
            />
        </PageShell>
    );
}
