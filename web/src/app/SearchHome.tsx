import { useHomeCapture } from "../features/share/useHomeCapture.tsx";

import type { DocumentDto, UpdateDocumentInput } from "@shared/documents.ts";
import {
    DEFAULT_WALLPAPER_PRESENTATION,
    wallpaperPresentation,
} from "@shared/wallpaper-presentation.ts";
import {
    buildSearchUrl,
    type EngineId,
    SEARCH_ENGINES,
} from "@shared/engines.ts";
import { X } from "lucide-react";
import {
    lazy,
    Suspense,
    useCallback,
    useEffect,
    useLayoutEffect,
    useMemo,
    useReducer,
    useRef,
    useState,
} from "react";
import { createPortal } from "react-dom";
import { type PageHost, PageHostProvider } from "./page-host.tsx";
import { runThemeIrisTransition } from "../design-system/theme-transition.ts";
import { PageShell } from "../components/searcher/PageShell.tsx";
import { emitBotanicalResonance } from "../components/wallpaper/botanical-resonance.ts";
import type { Reachability } from "../components/searcher/SearcherSearchInput.tsx";
import { WindowSurfaceProvider } from "../components/ui/window-surface.tsx";
import { StatusBanner, UndoToast } from "../components/searcher/semantic.tsx";
import {
    AlertDialog,
    AlertDialogAction,
    AlertDialogCancel,
    AlertDialogContent,
    AlertDialogFooter,
    AlertDialogHeader,
    AlertDialogTitle,
} from "../components/ui/alert-dialog.tsx";
import { Button } from "../components/ui/button.tsx";
import {
    useEscapeLayer,
    useEscapeLayerActive,
} from "../components/ui/escape-layer-stack.tsx";
import { useAppsLayoutPersistence } from "../features/app-library/useAppsLayoutPersistence.ts";
import { useDock } from "../features/dock/DockProvider.tsx";
import type {
    HomeNoteTaskSaver,
    HomeNoteTaskSaverDeps,
} from "../features/home-layouts/home-note-task-saver.ts";
import {
    createHomeNoteAccess,
    fetchHomeNote,
    fetchHomeNotes,
    fetchHomeNotesWithFallback,
    fetchInboxNote,
    patchNote,
    reorderHomeNotes,
    restoreNote,
    trashNote,
} from "../features/home-layouts/home-notes-api.ts";
import { mergeInboxFetch } from "../features/home-layouts/home-inbox.ts";
import {
    OFFLINE_SNAPSHOT_KEYS,
    readSnapshot,
    writeSnapshot,
} from "../lib/offline-snapshot.ts";
import {
    type HomeNoteItem,
    needsNoteRefresh,
    setNote,
    sortNotes,
} from "../features/home-layouts/home-notes.ts";
import { useHomeViewport } from "../features/home-layouts/home-viewport.ts";
import { ZenLayout } from "../features/home-layouts/ZenLayout.tsx";
import {
    type DocumentsAction,
    initialLibraryState,
    type LibraryAction,
    libraryReducer,
    type LibrarySelection,
    shouldConfirmLibraryAction,
} from "../features/library/library-state.ts";
import "../features/library/library.css";
import {
    readSidebarCollapsed,
    writeSidebarCollapsed,
} from "../features/documents/device-preferences.ts";
import type {
    DocumentEditorDraftSync,
    DocumentEditorTaskBridge,
    PendingTaskToggle,
} from "../features/documents/document-session-types.ts";
import type { PrivateDocumentLeave } from "../features/documents/use-private-document-leave.tsx";
import "../features/workspace/documents-workspace.css";
import { HomeWorkspaceContent } from "../features/workspace/HomeWorkspaceContent.tsx";
import { LibraryWindowBody } from "../features/workspace/LibraryWindowBody.tsx";
import type { DocumentsRoute } from "../features/workspace/workspace-state.ts";
import type {
    LibraryWindowId,
    LibraryWindows,
} from "../features/windowing/library-windows.ts";
import {
    clearDocumentLocate,
    clearUserLocate,
} from "../features/documents/document-locate.ts";
import { useWindowManager } from "../features/windowing/window-context.tsx";
import { rectFromElement } from "../features/windowing/window-motion.ts";
import { api, ApiError, json } from "../lib/api.ts";
import { useCommittedRef } from "../lib/use-committed-ref.ts";
import { createDeferred } from "../lib/deferred.ts";
import { getLocal, setLocal } from "../lib/local.ts";
import { routes } from "./routes.ts";
import {
    exposeWorkbenchDocument,
    OpenWorkbench,
    type WorkbenchDraft,
} from "../features/omnibox/workbench.ts";
// Keep the AI workspace out of the initial search bundle.
const WorkbenchDialog = lazy(
    () => import("../features/ask/WorkbenchActions.tsx"),
);
import type { NavigationIntent } from "./navigation-guards.tsx";
import { errorMessage, openWebAppUrl, useAppState } from "./state.tsx";
import {
    captureDocumentWrite,
    READ_ONLY_MESSAGE,
} from "../features/documents/document-readonly.ts";
import { notifyTrashChange, subscribeTrashChanges } from "./trash-events.ts";

import type {
    AppSessionNavigation,
    AppSessionRouteIntent,
} from "../components/searcher/AppSessionProvider.tsx";
import type { AppSessionOptions } from "../components/searcher/useAppSession.ts";
import {
    useHomeLeaveGuard,
    useNotesLeaveIntent,
    usePrivateLockGuard,
} from "./use-home-leave-guard.ts";
import {
    AppFormDialog,
    type AppFormTarget,
} from "../features/app-library/AppFormDialog.tsx";
import type {
    ExtendedWebApp,
    WebAppGroup,
} from "../features/app-library/library-types.ts";
import { useAppLibraryActions } from "../features/app-library/useAppLibraryActions.ts";
import { useHomeContinue } from "../features/home-calm/useHomeCalm.ts";
import { useInlineAnswer } from "../features/inline-ai/useInlineAnswer.ts";
import {
    isSharedNote,
    type SharedNote,
} from "../features/share/share-capture.ts";
import type { SearchQuickCommand } from "../features/shortcuts/shortcut-catalog.ts";
import type { AppOutletContext } from "./outlet-context.ts";
import { undoErrorMessage, undoMessage } from "./undo-feedback.ts";
import {
    undoRecordName,
    undoRecordSubject,
    useUndoQueue,
} from "./useUndoQueue.ts";

type RouteIntent =
    | { kind: "openDocument"; id: string }
    | { kind: "share"; note: SharedNote; ownerId: string };

function readRouteIntent(state: unknown): RouteIntent | null {
    if (!state || typeof state !== "object") return null;
    if (
        "openDocumentId" in state &&
        typeof state.openDocumentId === "string" &&
        state.openDocumentId
    )
        return { kind: "openDocument", id: state.openDocumentId };
    if ("sharedNote" in state && isSharedNote(state.sharedNote)) {
        if ("ownerId" in state && typeof state.ownerId === "string") {
            return {
                kind: "share",
                note: state.sharedNote,
                ownerId: state.ownerId,
            };
        }
    }
    return null;
}

const EMPTY_APPS: ExtendedWebApp[] = [];
const EMPTY_GROUPS: WebAppGroup[] = [];
const EMPTY_HOME_NOTES: HomeNoteItem[] = [];

type PendingAction =
    | {
          kind: "library";
          action: LibraryAction;
          resolve: (accepted: boolean) => void;
      }
    | { kind: "route"; intent: AppSessionRouteIntent }
    | { kind: "appForm" }
    | { kind: "closeNotes" };

export interface DesktopHostProps {
    host: PageHost;
    /** Open apps and notes windows; their content is rendered into each node. */
    libraryWindows: LibraryWindows;
    aiModels: AppOutletContext["aiModels"];
}

/** Destroying the app form: any move away from the current location. */
function leavesLocation(intent: NavigationIntent): boolean {
    return (
        intent.currentLocation.pathname !== intent.nextLocation.pathname ||
        intent.currentLocation.search !== intent.nextLocation.search
    );
}

/** A note survives every navigation; only identity changes discard it. */
function discardsIdentity(intent: NavigationIntent): boolean {
    return intent.nextLocation.key === "destructive-action";
}

/** Single owner of the desktop, application form, and library window data. */
export function DesktopHost({
    host,
    libraryWindows,
    aiModels,
}: DesktopHostProps) {
    const { location, navigate, Link, active } = host;
    const {
        user,
        authConfirmed,
        appearance,
        resolvedTheme,
        resolvedScheme,
        effectiveWallpaper,
        wallpaperMastheadBands,
        wallpaperLightness,
        wallpaperTopBand,
        authSession,
        aiHandoff,
        setAppearance,
        loadWebApps,
    } = useAppState();
    const authConfirmedRef = useCommittedRef(authConfirmed);
    const aiAvailable = !!aiHandoff && aiModels.length > 0;
    const inlineAnswer = useInlineAnswer({
        aiHandoff,
        models: aiModels,
        active,
    });
    const overlayActive = useEscapeLayerActive("overlay");
    const currentUserIdRef = useCommittedRef(user?.id ?? null);
    const componentMountedRef = useRef(true);
    useEffect(() => {
        componentMountedRef.current = true;
        return () => {
            componentMountedRef.current = false;
        };
    }, []);
    const isOwnerActive = (ownerId: string) =>
        componentMountedRef.current && currentUserIdRef.current === ownerId;
    // Navigation and local view are supplied by the presenter.
    const consumedNavigationRef = useRef<string | null>(null);
    const captureNoteRef = useRef<(note: SharedNote) => Promise<boolean>>(() =>
        Promise.resolve(false),
    );
    const openDocumentRef = useRef<(id: string) => void>(() => {});
    const updatingNotesRef = useRef<Set<string>>(new Set());
    const [engine, setEngine] = useState<EngineId>(appearance.engine);
    const [reachability, setReachability] = useState<Reachability>({});
    const [isCheckingConnections, setIsCheckingConnections] = useState(false);
    const [apps, setApps] = useState<ExtendedWebApp[]>([]);
    const [groups, setGroups] = useState<WebAppGroup[]>([]);
    const [editorDraft, setEditorDraft] = useState<DocumentEditorDraftSync | null>(null);
    const homeAccess = useMemo(() => createHomeNoteAccess(user?.id, (id, version) => {
        if (!componentMountedRef.current || currentUserIdRef.current !== user?.id) return;
        setEditorDraft((draft) =>
            draft?.document.id === id && draft.document.version <= version ? null : draft
        );
        if (editorTaskBridgeRef.current?.documentId === id) {
            editorTaskBridgeRef.current = null;
        }
        replaceHomeNotes((items) => items.filter((item) =>
            item.id !== id || item.version > version
        ));
    }), [user?.id, currentUserIdRef]);
    const accessRef = useCommittedRef(homeAccess);
    const [homeNotes, replaceHomeNotes] = useState<HomeNoteItem[]>([]);
    const setHomeNotes = useCallback((
        update: HomeNoteItem[] | ((items: HomeNoteItem[]) => HomeNoteItem[]),
    ) => {
        replaceHomeNotes((items) => accessRef.current.filter(
            typeof update === "function" ? update(items) : update,
        ));
    }, [accessRef]);
    const notesRef = useCommittedRef(homeNotes);
    const [inboxNote, setInboxNote] = useState<HomeNoteItem | null>(null);
    const inboxRef = useCommittedRef(inboxNote);
    const inboxFetchInFlightRef = useRef(false);
    const [notesLoading, setHomeNotesLoading] = useState(true);
    const [notesError, setHomeNotesError] = useState("");
    const [appsStatus, setAppsStatus] = useState<
        "loading" | "ready" | "offline" | "error"
    >("loading");
    const [loadedUserId, setLoadedUserId] = useState<string | null>(null);
    const [notesLoadedUserId, setNotesLoadedUserId] = useState<string | null>(
        null,
    );

    const [appsOwnerId, setAppsOwnerId] = useState<string | null>(null);
    const [reloadApps, setReloadApps] = useState(0);
    const ownsCurrentUserData = Boolean(user && appsOwnerId === user.id);
    const currentApps = ownsCurrentUserData ? apps : EMPTY_APPS;
    const currentGroups = ownsCurrentUserData ? groups : EMPTY_GROUPS;
    // Draft text is presentation only. Never put it in the server list or its snapshot.
    const currentNotes = useMemo(() => {
        if (!ownsCurrentUserData) return EMPTY_HOME_NOTES;
        if (!editorDraft) return homeNotes;
        return homeNotes.map((item) => item.id === editorDraft.document.id
            ? { ...item, title: editorDraft.title, displayTitle: editorDraft.displayTitle, body: editorDraft.body }
            : item
        );
    }, [ownsCurrentUserData, homeNotes, editorDraft]);
    const currentInbox = inboxNote && editorDraft?.document.id === inboxNote.id
        ? { ...inboxNote, title: editorDraft.title, displayTitle: editorDraft.displayTitle, body: editorDraft.body }
        : inboxNote;
    const currentAppsStatus = ownsCurrentUserData ? appsStatus : "loading";
    const currentNotesLoading = !ownsCurrentUserData || notesLoading;
    const appLayout = useAppsLayoutPersistence(user?.id, setApps, setGroups);
    const library = useAppLibraryActions({
        apps: currentApps,
        groups: currentGroups,
        status: currentAppsStatus,
        setApps,
        setGroups,
        persist: appLayout.persist,
        layoutError: appLayout.error,
        dismissLayoutError: appLayout.dismissError,
    });
    const appSession = useRef<AppSessionNavigation | null>(null);
    const [appSessionRevision, setAppSessionRevision] = useState(0);
    const onAppSessionStateChange = useCallback(
        () => setAppSessionRevision((v) => v + 1),
        [],
    );
    const onRouteCommitted = useCallback(() => setAppForm(null), []);
    const [libraryState, dispatchLibrary] = useReducer(
        libraryReducer,
        initialLibraryState,
    );
    // Windows are owned by the coordinator; this owner only renders into them.
    const windowManager = useWindowManager();
    const appsWindow = user ? libraryWindows.apps : null;
    const notesWindow = user ? libraryWindows.notes : null;
    const notesOpen = notesWindow !== null;
    const requestNotesLeave = useNotesLeaveIntent(
        notesWindow?.node ?? null,
        libraryState.documents.route,
        authSession,
    );
    const notesOpenRef = useRef(notesOpen);
    notesOpenRef.current = notesOpen;
    const locationRef = useRef(location);
    locationRef.current = location;
    const restoreIntentRef = useRef(0);
    const [restoreSettledFor, setRestoreSettledFor] = useState<{
        userId: string;
        session: typeof authSession;
    } | null>(null);
    const activeLibrary: LibraryWindowId | null = appsWindow?.active
        ? "apps"
        : notesWindow?.active
          ? "notes"
          : null;

    const dock = useDock();
    const noteFullScreen = Boolean(notesWindow?.fullScreen);
    const sidebarTriggerRef = useRef<HTMLButtonElement>(null);
    const [sidebarOpen, setSidebarOpen] = useState(true);
    const [drawerOpen, setDrawerOpen] = useState(false);
    useEffect(() => {
        setSidebarOpen(
            user ? !readSidebarCollapsed(localStorage, user.id) : true,
        );
        setDrawerOpen(false);
    }, [user?.id]);
    const persistentSidebar = Boolean(notesWindow?.persistentSidebar);
    const useDrawerMode = !persistentSidebar || noteFullScreen;
    const visibleSidebar = useDrawerMode ? drawerOpen : sidebarOpen;
    function changeSidebar(open: boolean) {
        if (useDrawerMode) {
            setDrawerOpen(open);
        } else {
            setSidebarOpen(open);
            if (user) writeSidebarCollapsed(localStorage, user.id, !open);
        }
    }
    const [prevNoteFullScreen, setPrevNoteFullScreen] =
        useState(noteFullScreen);
    if (prevNoteFullScreen !== noteFullScreen) {
        setPrevNoteFullScreen(noteFullScreen);
        if (noteFullScreen) setDrawerOpen(false);
    }
    const pendingDocumentNavigation = readRouteIntent(location.state) !== null;
    const notesRestoreSettled =
        restoreSettledFor?.userId === user?.id &&
        restoreSettledFor?.session === authSession &&
        !pendingDocumentNavigation;
    useEffect(() => {
        if (!notesWindow) setDrawerOpen(false);
        else if (
            notesRestoreSettled &&
            !persistentSidebar &&
            !noteFullScreen &&
            libraryState.documents.route.view === "documents/root"
        )
            setDrawerOpen(true);
    }, [
        Boolean(notesWindow),
        persistentSidebar,
        noteFullScreen,
        libraryState.documents.route.view,
        notesRestoreSettled,
    ]);

    const libraryRef = useRef(libraryState);
    libraryRef.current = libraryState;
    const libraryOpen = activeLibrary !== null;
    const libraryOpener = useRef<HTMLElement | null>(null);
    const home = useHomeViewport();
    const [appForm, setAppForm] = useState<AppFormTarget | null>(null);
    const dirtyForm = useRef(false);
    const privateLeave = useRef<PrivateDocumentLeave | null>(null);
    usePrivateLockGuard(privateLeave, requestNotesLeave);
    const registerPrivateLeave = useCallback(
        (guard: PrivateDocumentLeave | null) => {
            privateLeave.current = guard;
        },
        [],
    );
    const isNoteDirty = useCallback(() => dirtyForm.current, []);
    const [pendingAction, setPendingAction] = useState<PendingAction | null>(
        null,
    );
    const pendingActionRef = useRef<PendingAction | null>(null);

    const updatePendingAction = useCallback((action: PendingAction | null) => {
        pendingActionRef.current = action;
        setPendingAction(action);
    }, []);
    const cancelPendingAction = useCallback(() => {
        const pending = pendingActionRef.current;
        updatePendingAction(null);
        if (pending?.kind === "library") pending.resolve(false);
        if (pending?.kind === "route") pending.intent.reset();
    }, [updatePendingAction]);
    const onRouteBlocked = useCallback(
        (intent: AppSessionRouteIntent | null) => {
            const pending = pendingActionRef.current;
            if (!intent) {
                if (pending?.kind === "route") updatePendingAction(null);
                return;
            }
            if (pending && pending.kind !== "route") {
                intent.reset();
                return;
            }
            const guard = privateLeave.current;
            if (guard && dirtyForm.current) {
                void requestNotesLeave(guard)?.then((accepted) => {
                    if (!accepted) intent.reset();
                    else if (appSession.current?.isDirty)
                        updatePendingAction({ kind: "route", intent });
                    else intent.proceed();
                });
                return;
            }
            updatePendingAction({ kind: "route", intent });
        },
        [requestNotesLeave, updatePendingAction],
    );
    function requestLibrary(action: LibraryAction): Promise<boolean> {
        if (pendingActionRef.current) return Promise.resolve(false);
        if (
            action.type === "select" ||
            (action.type === "documents" && action.action.type === "navigate")
        ) restoreIntentRef.current++;
        const guard = privateLeave.current;
        if (shouldConfirmLibraryAction(true, action)) {
            const route =
                action.type === "select"
                    ? action.route
                    : action.type === "documents" &&
                        action.action.type === "navigate"
                      ? action.action.route
                      : null;
            const same = guard && route?.view === "documents/edit" && route.id === guard.id;
            const decision = requestNotesLeave(same ? null : guard);
            if (same) return Promise.resolve(true);
            if (decision) return decision.then((accepted) => {
                if (!accepted) return false;
                dispatchLibrary(action);
                return true;
            });
        }
        if (shouldConfirmLibraryAction(dirtyForm.current, action)) {
            const { promise, resolve } = createDeferred<boolean>();
            updatePendingAction({ kind: "library", action, resolve });
            return promise;
        }
        dispatchLibrary(action);
        return Promise.resolve(true);
    }
    function confirmPendingAction() {
        const action = pendingActionRef.current;
        if (!action) return;
        updatePendingAction(null);
        if (action.kind === "route") {
            action.intent.proceed();
            return;
        }
        if (action.kind === "appForm") {
            setAppForm(null);
            return;
        }
        if (action.kind === "closeNotes") {
            dirtyForm.current = false;
            windowManager?.close("notes", { confirmed: true });
            return;
        }
        dirtyForm.current = false;
        dispatchLibrary(action.action);
        action.resolve(true);
    }
    function selectLibrary(
        selection: LibrarySelection,
        route?: DocumentsRoute,
    ) {
        if (!currentUserIdRef.current) return;
        void requestLibrary({ type: "select", selection, route }).then(
            (accepted) => {
                if (!accepted && user && route?.view === "documents/edit") {
                    clearDocumentLocate(user.id, route.id);
                }
                if (accepted && activeLibrary !== selection.kind) {
                    navigate(`/?view=${selection.kind}`);
                }
            },
        );
    }
    /** A library window leaves the screen but keeps its content. */
    function minimizeLibrary() {
        if (noteFullScreen) notesWindow?.onFullScreenChange(false);
        if (activeLibrary) windowManager?.minimize(activeLibrary);
    }
    function openCreateApp(groupId?: string) {
        setAppForm({ mode: "create", groupId });
    }
    function openEditApp(app: ExtendedWebApp, expandIcon?: boolean) {
        setAppForm({ mode: "edit", id: app.id, expandIcon });
    }
    /** Close the app form; unsaved changes are confirmed first. */
    function requestCloseAppForm() {
        if (pendingActionRef.current) return;
        const session = appSession.current;
        if (session?.isSubmitting) return;
        if (session?.isDirty) {
            updatePendingAction({ kind: "appForm" });
            return;
        }
        setAppForm(null);
    }
    /** Every note opens over the unchanged home. */
    function openDocument(id: string, origin?: HTMLElement | null) {
        const rect = rectFromElement(origin);
        if (rect) windowManager?.recordOrigin("notes", rect);
        selectLibrary({ kind: "notes" }, { view: "documents/edit", id });
    }
    openDocumentRef.current = openDocument;
    // Route state hands over either a target document id or a system share (`/share`).
    useEffect(() => {
        const intent = readRouteIntent(location.state);
        if (!intent || !ownsCurrentUserData) return;
        const token = `${location.key}:${intent.kind}`;
        if (consumedNavigationRef.current === token) return;
        restoreIntentRef.current++;
        consumedNavigationRef.current = token;
        navigate(`${location.pathname}${location.search}${location.hash}`, {
            replace: true,
            state: null,
        });
        if (intent.kind === "openDocument") openDocumentRef.current(intent.id);
        else if (intent.ownerId === authSession.userId)
            void captureNoteRef.current(intent.note);
    }, [
        location.hash,
        location.key,
        location.pathname,
        location.search,
        location.state,
        navigate,
        authSession,
        ownsCurrentUserData,
    ]);
    function requestLibraryEntry(request: "notes" | "apps") {
        if (!currentUserIdRef.current) return;
        if (activeLibrary === request) return;
        navigate(`/?view=${request}`);
    }
    const [openAppFolderRequest, setOpenAppFolderRequest] = useState<{
        id: string;
        seq: number;
    } | null>(null);
    function openAppFolder(folderId: string) {
        if (!currentUserIdRef.current) return;
        setOpenAppFolderRequest((prev) => ({
            id: folderId,
            seq: (prev?.seq ?? 0) + 1,
        }));
        requestLibraryEntry("apps");
    }
    // Documents state follows the notes window: opening selects the notes
    // root, closing discards the open document.
    useEffect(() => {
        if (!ownsCurrentUserData) return;
        if (notesOpen) {
            if (
                !libraryRef.current.open ||
                libraryRef.current.selection?.kind !== "notes"
            ) {
                dispatchLibrary({
                    type: "select",
                    selection: { kind: "notes" },
                });
            }
        } else if (libraryRef.current.open) {
            dispatchLibrary({ type: "leave" });
        }
    }, [notesOpen, ownsCurrentUserData]);
    useEffect(() => {
        if (!notesOpen || !ownsCurrentUserData || !user) {
            setRestoreSettledFor(null);
            return;
        }
        let active = true;
        const ownerId = user.id;
        const intent = restoreIntentRef.current;
        if (
            readRouteIntent(locationRef.current.state) !== null ||
            libraryRef.current.documents.route.view !== "documents/root"
        ) {
            setRestoreSettledFor({ userId: ownerId, session: authSession });
            return;
        }
        setRestoreSettledFor(null);
        void api<{ id: string } | null>("/api/documents/last-opened")
            .then((last) => {
                if (
                    !active ||
                    !notesOpenRef.current ||
                    !authSession.isCurrent() ||
                    currentUserIdRef.current !== ownerId ||
                    restoreIntentRef.current !== intent ||
                    libraryRef.current.documents.route.view !==
                        "documents/root" ||
                    readRouteIntent(locationRef.current.state) !== null
                )
                    return;
                if (last?.id) {
                    dispatchLibrary({
                        type: "documents",
                        action: {
                            type: "navigate",
                            route: { view: "documents/edit", id: last.id },
                        },
                    });
                }
            })
            .catch(() => {})
            .finally(() => {
                if (
                    active &&
                    authSession.isCurrent() &&
                    currentUserIdRef.current === ownerId
                ) {
                    setRestoreSettledFor({
                        userId: ownerId,
                        session: authSession,
                    });
                }
            });
        return () => {
            active = false;
        };
    }, [notesOpen, user?.id, ownsCurrentUserData, authSession, currentUserIdRef]);
    // Account changes clear old workspace & data; same-account reloads retain it.
    useEffect(() => {
        dirtyForm.current = false;
        libraryOpener.current = null;
        dispatchLibrary({ type: "reset" });
        cancelPendingAction();
        setAppForm(null);
        setOpenAppFolderRequest(null);
        setApps([]);
        setGroups([]);
        setHomeNotes([]);
        setInboxNote(null);
        setLoadedUserId(null);
        setNotesLoadedUserId(null);

        setAppsOwnerId(user?.id ?? null);
        setAppsStatus("loading");
        setHomeNotesLoading(Boolean(user));
        setHomeNotesError("");
        setError("");
        editorTaskBridgeRef.current = null;
        setEditorDraft(null);
    }, [user?.id, cancelPendingAction]);
    const [error, setError] = useState("");
    const [taskConflictId, setTaskConflictId] = useState<string | null>(null);
    const editorTaskBridgeRef = useRef<DocumentEditorTaskBridge | null>(null);
    function openAskDraft(value: WorkbenchDraft) {
        if (!authSession.isCurrent()) return;
        const state = aiHandoff?.offerDraft(value);
        if (!state) {
            setError("请先确认登录状态。");
            return;
        }
        void navigate(routes.ask, { state });
    }
    const handleEditorDraftSync = useCallback(
        (draft: DocumentEditorDraftSync | null) => {
            if (draft && !accessRef.current.acceptVersion(draft.document)) return;
            setEditorDraft(draft);
            if (!draft) return;
            const doc = draft.document;
            if (doc.kind === "inbox") {
                setInboxNote((existing) => mergeInboxFetch(existing, doc));
            }
            setHomeNotes((items) => {
                const existing = items.find((item) => item.id === doc.id);
                if (existing && existing.version >= doc.version) return items;
                if (!doc.isHomeFixed && !existing) return items;
                const pinned = existing ? { ...doc, homeSortOrder: existing.homeSortOrder } : doc;
                return setNote(items, doc.id, doc.isHomeFixed ? pinned : null);
            });
        },
        [setHomeNotes, accessRef],
    );
    const applyServerHomeNote = useCallback(
        (
            documentId: string,
            document: DocumentDto | null,
            preserveOrder = false,
        ) => {
            if (document && !accessRef.current.acceptVersion(document)) return;
            const pinned = document?.isHomeFixed ? document : null;
            if (document?.kind === "inbox") {
                setInboxNote((existing) => {
                    return existing &&
                        existing.id === document.id &&
                        existing.version > document.version
                        ? existing
                        : document;
                });
            }
            setHomeNotes((items) => {
                const existing =
                    preserveOrder && pinned
                        ? items.find((item) => item.id === documentId)
                        : undefined;
                const replacement =
                    pinned && existing
                        ? { ...pinned, homeSortOrder: existing.homeSortOrder }
                        : pinned;
                return setNote(items, documentId, replacement);
            });
        },
        [setHomeNotes, accessRef],
    );
    const handleEditorDocumentUpdated = useCallback(
        (document: DocumentDto) =>
            applyServerHomeNote(document.id, document, true),
        [applyServerHomeNote],
    );
    const handleEditorTaskBridgeChange = useCallback(
        (bridge: DocumentEditorTaskBridge | null) => {
            editorTaskBridgeRef.current = bridge;
        },
        [],
    );
    // Home card checkboxes: optimistic, coalesced per note, rebased on conflict.
    const [taskSaver] = useState(() => {
        const deps: HomeNoteTaskSaverDeps = {
            currentUserId: () =>
                componentMountedRef.current ? currentUserIdRef.current : null,
            readBase: ({ id }, owner) => api<DocumentDto>(
                `/api/documents/${encodeURIComponent(id)}`,
                { expectedUserId: owner },
            ),
            save: (paper, body) => patchNote(paper, { body }),
            render: (paper) => {
                if (!accessRef.current.acceptVersion(paper)) return;
                if (paper.kind === "inbox") {
                    setInboxNote(paper);
                }
                setHomeNotes((items) => {
                    const current = items.find((item) => item.id === paper.id);
                    return setNote(
                        items,
                        paper.id,
                        paper.isHomeFixed && current ? paper : null,
                    );
                });
            },
            show: (id, body) => {
                setInboxNote((current) =>
                    current?.id === id ? { ...current, body } : current,
                );
                setHomeNotes((items) =>
                    items.map((item) =>
                        item.id === id ? { ...item, body } : item,
                    ),
                );
            },
            conflict: (latest) => setTaskConflictId(latest.id),
            failed: (cause) => setError(errorMessage(cause)),
            schedule: (run, delayMs) => {
                const timer = globalThis.setTimeout(run, delayMs);
                return () => globalThis.clearTimeout(timer);
            },
        };
        let loading: Promise<HomeNoteTaskSaver> | undefined;
        return {
            toggle(paper: DocumentDto, index: number, checked: boolean) {
                const owner = currentUserIdRef.current;
                if (!owner) return;
                const canWrite = captureDocumentWrite(owner, paper.id);
                // Keep the task parser out of the initial home dependency graph.
                loading ??=
                    import("../features/home-layouts/home-note-task-saver.ts").then(
                        ({ createHomeNoteTaskSaver }) =>
                            createHomeNoteTaskSaver(deps),
                    );
                void loading
                    .then((saver) => {
                        if (deps.currentUserId() !== owner) return;
                        if (!canWrite()) setError(READ_ONLY_MESSAGE);
                        else if (!saver.toggle(paper, index, checked)) deps.conflict(paper);
                    })
                    .catch((error) => deps.failed(error));
            },
            takePending: (id: string) => {
                if (!loading) return Promise.resolve([]);
                return loading
                    .then((saver) => saver.takePending(id))
                    .catch(() => []);
            },
            restorePending(id: string, toggles: readonly PendingTaskToggle[]) {
                if (!loading || toggles.length === 0) return;
                void loading
                    .then((saver) => saver.restorePending(id, toggles))
                    .catch(deps.failed);
            },
        };
    });
    const {
        currentUndoQueue,
        enqueueUndo,
        pauseUndoQueue,
        removeByTrashItem,
        restoreUndoItems: runRestoreUndoItems,
        pinCapture: runPinCapture,
    } = useUndoQueue({
        userId: user?.id ?? null,
        overlayActive,
    });
    const appSessionOptions: AppSessionOptions = {
        sessionKey:
            user && appsOwnerId === user.id && appForm
                ? `${user.id}:${appForm.mode}:${
                      appForm.mode === "edit" ? appForm.id : ""
                  }`
                : "",
        editingApp:
            user && appForm?.mode === "edit"
                ? (currentApps.find((app) => app.id === appForm.id) ?? null)
                : null,
        defaultGroupId:
            appForm?.mode === "create" ? (appForm.groupId ?? "") : "",
        groups: currentGroups,
        appearance,
        existingApps: currentApps,
        expandIcon: appForm?.mode === "edit" && Boolean(appForm.expandIcon),
        onSaved: (saved, isEdit) => {
            setApps((items) =>
                isEdit
                    ? items.map((item) => (item.id === saved.id ? saved : item))
                    : [...items, saved],
            );
            setAppForm(null);
            void dock.refreshApps();
        },
        onClose: requestCloseAppForm,
    };
    useHomeLeaveGuard({
        sessionKey: appSessionOptions.sessionKey,
        navigationRef: appSession,
        revision: appSessionRevision,
        onRouteBlocked,
        onRouteCommitted,
        isExternalDirty: isNoteDirty,
        willDestroyContent: leavesLocation,
        externalDestroysContent: discardsIdentity,
    });
    useEffect(() => setEngine(appearance.engine), [appearance.engine]);
    useEffect(() => {
        void getLocal<Reachability>("reachability")
            .then((value) => {
                if (value) setReachability(value);
            })
            .catch(() => {});
    }, []);

    useEffect(() => {
        if (!user) return;
        let active = true;
        let appsResolved = false;
        let appsHasSnapshot = false;
        let notesResolved = false;
        let notesHasSnapshot = false;
        const userId = user.id;
        const isInitial = reloadApps === 0;
        if (isInitial) setAppsStatus("loading");
        const appsSnapshot = isInitial
            ? readSnapshot<{ apps: ExtendedWebApp[]; groups: WebAppGroup[] }>(
                  userId,
                  OFFLINE_SNAPSHOT_KEYS.WEBAPPS,
              )
            : Promise.resolve(null);
        const notesSnapshot = isInitial
            ? readSnapshot<HomeNoteItem[]>(
                  userId,
                  OFFLINE_SNAPSHOT_KEYS.HOME_NOTES,
              )
            : Promise.resolve(null);
        if (isInitial) {
            void appsSnapshot.then((cached) => {
                if (
                    !active ||
                    appsResolved ||
                    !cached ||
                    !Array.isArray(cached.apps) ||
                    !Array.isArray(cached.groups)
                )
                    return;
                appsHasSnapshot = true;
                setApps(cached.apps);
                setGroups(cached.groups);
                setAppsStatus("ready");
            });
            setHomeNotesLoading(true);
            void notesSnapshot.then((cached) => {
                if (!active || notesResolved || !Array.isArray(cached)) return;
                notesHasSnapshot = true;
                setHomeNotes(cached);
                setHomeNotesLoading(false);
            });
        }
        Promise.all([
            loadWebApps({ force: !isInitial }),
            api<WebAppGroup[]>("/api/webapp-groups"),
        ])
            .then(([nextApps, nextGroups]) => {
                appsResolved = true;
                if (!active) return;
                setApps(nextApps);
                setGroups(nextGroups);
                setLoadedUserId(userId);
                setAppsStatus("ready");
            })
            .catch(async (cause: unknown) => {
                appsResolved = true;
                if (!active) return;
                if (!(cause instanceof ApiError)) {
                    if (appsHasSnapshot) {
                        setAppsStatus("offline");
                        return;
                    }
                    const cached = await appsSnapshot;
                    if (!active) return;
                    if (
                        cached &&
                        Array.isArray(cached.apps) &&
                        Array.isArray(cached.groups)
                    ) {
                        setApps(cached.apps);
                        setGroups(cached.groups);
                        setAppsStatus("offline");
                        return;
                    }
                }
                setAppsStatus("error");
            });
        setHomeNotesError("");
        fetchInboxNote()
            .then((doc) => {
                if (!active) return;
                setInboxNote((current) => mergeInboxFetch(current, doc));
            })
            .catch(() => {});
        fetchHomeNotesWithFallback(
            authConfirmedRef.current ? userId : undefined,
            homeAccess,
        )
            .then(({ items, fromSnapshot }) => {
                notesResolved = true;
                if (!active) return;
                setHomeNotes(items);
                if (fromSnapshot) {
                    setHomeNotesError("连接失败，已显示本地缓存");
                } else {
                    setNotesLoadedUserId(userId);
                }
            })
            .catch(async (cause: unknown) => {
                notesResolved = true;
                if (!active) return;
                if (!(cause instanceof ApiError)) {
                    const cached = isInitial
                        ? await notesSnapshot
                        : await readSnapshot<HomeNoteItem[]>(
                              userId,
                              OFFLINE_SNAPSHOT_KEYS.HOME_NOTES,
                          );
                    if (!active) return;
                    if (Array.isArray(cached)) {
                        if (!notesHasSnapshot) {
                            setHomeNotes(cached);
                        }
                        setHomeNotesError("连接失败，已显示本地缓存");
                        return;
                    }
                }
                setHomeNotesError(errorMessage(cause));
            })
            .finally(() => {
                if (active) setHomeNotesLoading(false);
            });
        return () => {
            active = false;
        };
    }, [user?.id, reloadApps, loadWebApps, homeAccess, authConfirmedRef, setHomeNotes]);

    useEffect(() => {
        if (!user) return;
        return subscribeTrashChanges((change) => {
            if (
                !authSession.isCurrent() ||
                change.userId !== user.id ||
                change.source !== "trash"
            )
                return;
            if (change.itemId) {
                removeByTrashItem(change.domain, change.itemId);
            }
            setReloadApps((count) => count + 1);
            if (change.domain === "webapps") void dock.refreshApps();
        });
    }, [authSession, user?.id, dock.refreshApps]);

    useEffect(() => {
        if (
            user &&
            authConfirmed &&
            ownsCurrentUserData &&
            loadedUserId === user.id &&
            appsStatus === "ready"
        ) {
            void writeSnapshot(user.id, OFFLINE_SNAPSHOT_KEYS.WEBAPPS, {
                apps,
                groups,
            });
        }
    }, [
        user?.id,
        authConfirmed,
        ownsCurrentUserData,
        loadedUserId,
        appsStatus,
        apps,
        groups,
    ]);
    useEffect(() => {
        if (
            user &&
            authConfirmed &&
            ownsCurrentUserData &&
            notesLoadedUserId === user.id &&
            !notesLoading &&
            !notesError
        ) {
            void writeSnapshot(
                user.id,
                OFFLINE_SNAPSHOT_KEYS.HOME_NOTES,
                homeAccess.filter(homeNotes),
            );
        }
    }, [
        user?.id,
        authConfirmed,
        ownsCurrentUserData,
        notesLoadedUserId,
        homeNotes,
        homeAccess,
        notesLoading,
        notesError,
    ]);
    useEffect(() => {
        if (!user) return;
        const userId = user.id;
        return authSession.documentEvents.subscribeAll((event) => {
            if (!authSession.isCurrent()) return;
            if (event.restricted) {
                void homeAccess.restrict(event.documentId, event.version);
                return;
            }
            if (!ownsCurrentUserData || notesLoading || appsStatus === "loading") return;
            if (inboxRef.current?.id === event.documentId) {
                if (needsNoteRefresh(inboxRef.current, event.version)) {
                    fetchInboxNote().then((doc) => {
                        if (currentUserIdRef.current !== userId) return;
                        setInboxNote((current) => mergeInboxFetch(current, doc));
                    }).catch(() => {});
                }
            } else if (
                inboxRef.current === null &&
                !notesRef.current.some(
                    (paper) => paper.id === event.documentId,
                ) &&
                !inboxFetchInFlightRef.current
            ) {
                inboxFetchInFlightRef.current = true;
                fetchInboxNote().then((doc) => {
                    if (currentUserIdRef.current === userId && doc) {
                        setInboxNote((current) => mergeInboxFetch(current, doc));
                    }
                }).catch(() => {}).finally(() => {
                    inboxFetchInFlightRef.current = false;
                });
            }
            const current = notesRef.current.find(
                (paper) => paper.id === event.documentId,
            );
            if (!needsNoteRefresh(current, event.version)) return;
            fetchHomeNote(event.documentId, homeAccess).then((paper) => {
                if (!authSession.isCurrent() || currentUserIdRef.current !== userId) return;
                applyServerHomeNote(event.documentId, paper);
            }).catch(() => {});
        });
    }, [authSession, user?.id, ownsCurrentUserData, notesLoading, appsStatus, homeAccess, applyServerHomeNote, inboxRef, currentUserIdRef, notesRef]);
    const showContinue = Boolean(user) && appearance.showHomeContinue;
    const continueCandidates = useHomeContinue({
        session: authSession,
        enabled: showContinue,
        authConfirmed,
        // Closing the workspace may have changed what to continue.
        refreshKey: libraryState.selection,
    });


    async function checkConnections() {
        setIsCheckingConnections(true);
        try {
            const pairs = await Promise.all(
                SEARCH_ENGINES.map(async (item) => {
                    const start = performance.now();
                    let ok = false;
                    try {
                        await fetch(item.probeUrl, {
                            mode: "no-cors",
                            cache: "no-store",
                        });
                        ok = true;
                    } catch {
                        /* actual browser reachability only */
                    }
                    return [
                        item.id,
                        {
                            ok,
                            checkedAt: Date.now(),
                            latency: Math.round(performance.now() - start),
                        },
                    ] as const;
                }),
            );
            const next = Object.fromEntries(pairs);
            setReachability(next);
            await setLocal("reachability", next).catch(() => {});
        } finally {
            setIsCheckingConnections(false);
        }
    }
    function search(
        query: string,
        newTab: boolean,
        override?: { engine?: EngineId },
    ) {
        const trimmed = query.trim();
        if (!trimmed) return;
        const effEngine = override?.engine ?? engine;
        const url = buildSearchUrl(effEngine, trimmed);
        if (!url) return;
        emitBotanicalResonance("search-submit");
        if (user) {
            api(
                "/api/search/history",
                json("POST", { query: trimmed, engineId: effEngine }),
            ).catch(() => {});
        }
        if (newTab || appearance.target === "new_tab") {
            globalThis.open(url, "_blank", "noopener,noreferrer");
        } else globalThis.location.assign(url);
    }
    function openApp(app: {
        name: string;
        url: string;
        openMode?: "current" | "new_tab" | "global" | null;
    }) {
        if (!openWebAppUrl(app, appearance.target)) {
            setError("网址无效，请编辑后重试。");
        }
    }

    function notifyDesktopTrash(
        userId: string,
        domain: "webapps" | "documents",
    ) {
        notifyTrashChange({ userId, domain, source: "desktop" });
    }

    async function softDeleteApp(app: ExtendedWebApp) {
        const ownerId = currentUserIdRef.current;
        if (!ownerId) return;
        setError("");
        try {
            await api(`/api/webapps/${app.id}`, { method: "DELETE" });
            if (!isOwnerActive(ownerId)) return;
            setApps((items) => items.filter((item) => item.id !== app.id));
            void dock.refreshApps();
            notifyDesktopTrash(ownerId, "webapps");
            enqueueUndo(ownerId, { kind: "app", item: app });
        } catch (cause) {
            if (isOwnerActive(ownerId)) setError(errorMessage(cause));
        }
    }

    function restoreUndoItems(ids: string[]) {
        return runRestoreUndoItems(ids, {
            restoreApp: (item) =>
                api<ExtendedWebApp>(
                    `/api/webapps/${item.id}/restore`,
                    json("POST", {}),
                ),
            restoreNote: (item) => restoreNote(item.id, homeAccess),
            trashCapture: (item) => trashNote(item),
            formatError: errorMessage,
            onSettled: (
                ownerId,
                {
                    restoredApps,
                    restoredNotes,
                    trashedCaptureIds,
                    hasDocChange,
                },
            ) => {
                if (restoredApps.length > 0) {
                    notifyDesktopTrash(ownerId, "webapps");
                    setApps((items) => [...items, ...restoredApps]);
                    void dock.refreshApps();
                }
                if (hasDocChange) notifyDesktopTrash(ownerId, "documents");
                if (trashedCaptureIds.size > 0) {
                    setHomeNotes((items) =>
                        items.filter((item) => !trashedCaptureIds.has(item.id)),
                    );
                }
                if (restoredNotes.length > 0) {
                    setHomeNotes((items) =>
                        restoredNotes.reduce(
                            (next, paper) => setNote(next, paper.id, paper),
                            items,
                        ),
                    );
                }
            },
        });
    }
    // Paper actions
    async function updateNote(
        paper: HomeNoteItem,
        patch: Omit<UpdateDocumentInput, "version">,
    ) {
        if (!user || !authSession.isCurrent()) return;
        if (!captureDocumentWrite(user.id, paper.id)()) {
            setError(READ_ONLY_MESSAGE);
            return;
        }
        const lockKey = `${paper.id}:${JSON.stringify(patch)}`;
        if (updatingNotesRef.current.has(lockKey)) return;
        updatingNotesRef.current.add(lockKey);
        setError("");
        try {
            const updated = await patchNote(paper, patch);
            if (!authSession.isCurrent()) return;
            applyServerHomeNote(updated.id, updated);
        } catch (e) {
            if (!authSession.isCurrent()) return;
            if (e instanceof ApiError && e.code === 409 && e.data) {
                const latest = e.data as DocumentDto;
                applyServerHomeNote(latest.id, latest);
            }
            setError(errorMessage(e));
        } finally {
            updatingNotesRef.current.delete(lockKey);
        }
    }
    async function reorderNotes(ids: string[]): Promise<void> {
        const ownerId = currentUserIdRef.current;
        if (!ownerId) return;
        setError("");
        const previous = notesRef.current;
        const applyOrder = (orderMap: Map<string, number>) =>
            setHomeNotes((items) =>
                sortNotes(
                    items.map((item) => {
                        const nextOrder = orderMap.get(item.id);
                        return nextOrder !== undefined
                            ? { ...item, homeSortOrder: nextOrder }
                            : item;
                    }),
                ),
            );
        applyOrder(new Map(ids.map((id, index) => [id, index])));
        try {
            const persisted = await reorderHomeNotes(ids);
            if (!isOwnerActive(ownerId)) return;
            applyOrder(
                new Map(persisted.map((item) => [item.id, item.homeSortOrder])),
            );
        } catch (cause) {
            if (isOwnerActive(ownerId)) {
                setHomeNotes(previous);
                setError(errorMessage(cause));
                void fetchHomeNotes({ userId: ownerId, access: homeAccess }).then((items) => {
                    if (isOwnerActive(ownerId)) setHomeNotes(items);
                }).catch(() => {});
            }
            throw cause;
        }
    }
    async function deleteNote(paper: HomeNoteItem) {
        const ownerId = currentUserIdRef.current;
        if (!ownerId) return;
        setError("");
        try {
            await trashNote(paper);
            if (!isOwnerActive(ownerId)) return;
            notifyDesktopTrash(ownerId, "documents");
            setEditorDraft((draft) => draft?.document.id === paper.id ? null : draft);
            if (editorTaskBridgeRef.current?.documentId === paper.id) {
                editorTaskBridgeRef.current = null;
            }
            setHomeNotes((items) =>
                items.filter((item) => item.id !== paper.id),
            );
            enqueueUndo(ownerId, { kind: "paper", item: paper });
        } catch (cause) {
            if (isOwnerActive(ownerId)) setError(errorMessage(cause));
        }
    }
    const captures = useHomeCapture(authSession, authConfirmed, openDocument);
    /**
     * Quick capture — Shift+Enter in the search box or a system share: a new
     * plain note, not pinned or favorited, with an undo.
     */
    async function captureNote(
        note: SharedNote,
        onSaved?: () => void,
    ): Promise<boolean> {
        if (note.append) {
            captures.append(note, onSaved);
            return false;
        }
        const ownerId = currentUserIdRef.current;
        if (!ownerId) return false;
        setError("");
        try {
            const created = await captures.create(note, onSaved);
            if (!created || !isOwnerActive(ownerId) || !authSession.isCurrent())
                return false;
            enqueueUndo(ownerId, {
                kind: "capture",
                item: created,
                pinned: false,
                isPinning: false,
            });
            emitBotanicalResonance("quick-capture");
            return true;
        } catch (cause) {
            if (isOwnerActive(ownerId)) setError(errorMessage(cause));
            return false;
        }
    }
    captureNoteRef.current = captureNote;
    function pinCapture(recordId: string) {
        return runPinCapture(recordId, {
            pin: async (item) => {
                const pinned = await patchNote(item, { isHomeFixed: true });
                const paper = homeAccess.acceptVersion(pinned)
                    ? await fetchHomeNote(pinned.id, homeAccess)
                    : null;
                return { pinned, paper };
            },
            onPinned: (_ownerId, paper) => {
                if (paper) {
                    setHomeNotes((items) => setNote(items, paper.id, paper));
                }
            },
            onError: (_ownerId, cause) => {
                setError(errorMessage(cause));
            },
        });
    }
    function runSearchCommand(command: SearchQuickCommand) {
        const { target } = command;
        if (target.type === "theme") {
            void runThemeIrisTransition(
                null,
                () => void setAppearance({ theme: target.theme }),
            );
        } else if (target.type === "route") {
            navigate(
                target.to,
                /^\/(admin|login|register|share|account)(\/|$)/.test(target.to)
                    ? { viewTransition: true }
                    : undefined,
            );
        } else if (target.type === "library") {
            navigate("/?view=notes");
        } else if (target.type === "apps") {
            navigate("/?view=apps");
        }
    }
    // The same active image overlay the home wallpaper surface renders (App.tsx).
    const activeMastheadSource = effectiveWallpaper.hasImageOverlay
        ? effectiveWallpaper.source
        : "";
    const schemeLockedWallpaperActive =
        (appearance.visualStyle === "retro" ||
            appearance.visualStyle === "vivid" ||
            appearance.visualStyle === "pebble") &&
        !resolvedTheme.highContrast &&
        effectiveWallpaper.hasImageOverlay;
    const lockedCleanBand = schemeLockedWallpaperActive
        ? {
              lightness: resolvedScheme === "dark" ? 0.08 : 0.9,
              spread: 0.04,
          }
        : null;
    const wallpaper = {
        source: activeMastheadSource,
        mastheadBands: activeMastheadSource
            ? lockedCleanBand
                ? { left: lockedCleanBand, right: lockedCleanBand }
                : wallpaperMastheadBands
            : null,
        topBand: activeMastheadSource
            ? (lockedCleanBand ?? wallpaperTopBand)
            : null,
        lightness: activeMastheadSource
            ? lockedCleanBand
                ? lockedCleanBand.lightness
                : wallpaperLightness
            : null,
        presentation: activeMastheadSource
            ? wallpaperPresentation(
                  activeMastheadSource,
                  appearance.wallpaperPresentations,
              )
            : DEFAULT_WALLPAPER_PRESENTATION,
    };
    const toggleTask = (
        paper: HomeNoteItem,
        index: number,
        checked: boolean,
    ) => {
        if (!user) return;
        if (!captureDocumentWrite(user.id, paper.id)()) {
            setError(READ_ONLY_MESSAGE);
            return;
        }
        const bridge = editorTaskBridgeRef.current;
        if (bridge?.documentId === paper.id) {
            if (!bridge.toggleTask(index, checked, paper.body)) {
                setError("无法修改待办，请打开文档确认");
            }
            return;
        }
        taskSaver.toggle(paper, index, checked);
    };
    const currentRoute = libraryState.documents.route;
    useEffect(() => {
        if (!user) return;
        const owner = user.id;
        return () => clearUserLocate(owner);
    }, [user?.id]);
    const [workbench, setWorkbench] = useState<{
        owner: typeof aiHandoff;
        draft: string;
    }>();
    const currentDocument =
        ownsCurrentUserData && notesOpen && currentRoute.view === "documents/edit"
            ? currentRoute.id
            : null;
    useEffect(
        () =>
            currentDocument
                ? exposeWorkbenchDocument(currentDocument)
                : undefined,
        [currentDocument],
    );
    const openWorkbench = useCallback(
        (draft: string) => {
            if (aiHandoff) setWorkbench({ owner: aiHandoff, draft });
        },
        [aiHandoff],
    );
    const editor =
        notesWindow !== null && currentRoute.view !== "documents/root";
    const returnLibraryFocus = useCallback(() => libraryOpener.current, []);
    const registerDesktopFocus = windowManager?.registerDesktopFocus;
    useEffect(
        () => registerDesktopFocus?.(returnLibraryFocus),
        [registerDesktopFocus, returnLibraryFocus],
    );
    // Closing a note with changes that could not be stored safely asks first.
    const registerCloseGuard = windowManager?.registerCloseGuard;
    useEffect(
        () =>
            registerCloseGuard?.("notes", () => {
                const decision = requestNotesLeave(privateLeave.current, "close");
                if (decision) {
                    void decision.then((accepted) => {
                        if (accepted) windowManager?.close("notes", { confirmed: true });
                    });
                    return true;
                }
                if (!dirtyForm.current) return false;
                if (!pendingActionRef.current) {
                    updatePendingAction({ kind: "closeNotes" });
                }
                return true;
            }),
        [registerCloseGuard, updatePendingAction, windowManager, requestNotesLeave],
    );
    const wasLibraryOpen = useRef(false);
    useLayoutEffect(() => {
        if (libraryOpen && !wasLibraryOpen.current) {
            const active = document.activeElement;
            const menu = active?.closest('[role="menu"]');
            const labelledBy = menu?.getAttribute("aria-labelledby");
            libraryOpener.current = labelledBy
                ? document.getElementById(labelledBy)
                : active instanceof HTMLElement && active !== document.body
                  ? active
                  : null;
        }
        wasLibraryOpen.current = libraryOpen;
    }, [libraryOpen]);
    useEscapeLayer(
        libraryOpen && !noteFullScreen,
        () => {
            if (activeLibrary === "notes") {
                const active = document.activeElement;
                if (
                    active instanceof HTMLElement &&
                    active.closest(".document-continuous-editor .ProseMirror")
                ) {
                    active.blur();
                    return;
                }
            }
            minimizeLibrary();
        },
        "host",
    );
    function renderLibraryWindow(id: LibraryWindowId) {
        const slot = libraryWindows[id];
        if (!user || !slot) return null;
        const isNotes = id === "notes";
        const navDocuments = (route: DocumentsRoute) =>
            requestLibrary({
                type: "documents",
                action: { type: "navigate", route },
            });
        const dispatchDocuments = (action: DocumentsAction) =>
            dispatchLibrary({ type: "documents", action });
        const content = isNotes ? (
            <HomeWorkspaceContent
                view="notes"
                active={slot.active}
                notes={{
                    userId: user.id,
                    eventSubscriptions: authSession.documentEvents,
                    state: libraryState.documents.route,
                    sidebarPersistent: slot.persistentSidebar,
                    sidebarOpen: visibleSidebar,
                    onSidebarOpenChange: changeSidebar,
                    sidebarTriggerRef,
                    windowLeading: slot.leading,
                    fullScreen: noteFullScreen,
                    onFullScreenChange: notesWindow?.onFullScreenChange,
                    restoring: !notesRestoreSettled,
                    narrow: slot.narrow,
                    onOpenTrash: (origin) => {
                        const rect = rectFromElement(origin);
                        if (rect) {
                            windowManager?.recordOrigin("trash", rect);
                        }
                        void navigate(routes.trash);
                    },
                    onAskWithNote: ({ note, draft, origin }) => {
                        if (!authSession.isCurrent()) return;
                        const rect = rectFromElement(origin);
                        if (rect) {
                            windowManager?.recordOrigin("ai", rect);
                        }
                        openAskDraft({ notes: [note], draft: draft ?? "" });
                    },
                    onNewDocument: (target) =>
                        navDocuments({ view: "documents/new", target }),
                    onNavigateRoot: () =>
                        navDocuments({ view: "documents/root" }),
                    onCreated: (createdId) =>
                        dispatchDocuments({
                            type: "created",
                            id: createdId,
                        }),
                    onDocumentTrashed: (trashedId) => {
                        const route = libraryRef.current.documents.route;
                        if (
                            route.view === "documents/edit" &&
                            route.id === trashedId
                        ) {
                            dispatchDocuments({
                                type: "navigate",
                                route: { view: "documents/root" },
                            });
                        }
                    },
                    registerPrivateLeave,
                    onDirtyChange: (dirty) => {
                        dirtyForm.current = dirty;
                    },
                    onDocumentUpdated: handleEditorDocumentUpdated,
                    onDraftSync: handleEditorDraftSync,
                    onTaskBridgeChange: handleEditorTaskBridgeChange,
                    onTakePendingTasks: taskSaver.takePending,
                    onRestorePendingTasks: taskSaver.restorePending,
                    onTaskConflict: (doc) => setTaskConflictId(doc.id),
                    onOpenDocument: (documentId) =>
                        navDocuments({
                            view: "documents/edit",
                            id: documentId,
                        }),
                    scope: libraryState.documents.scope,
                    onScopeChange: (scope) =>
                        dispatchDocuments({ type: "scope", scope }),
                    query: libraryState.documents.query,
                    onQueryChange: (value) =>
                        dispatchDocuments({ type: "query", value }),
                }}
            />
        ) : (
            <HomeWorkspaceContent
                view="apps"
                active={slot.active}
                apps={{
                    apps: currentApps,
                    groups: currentGroups,
                    library,
                    onOpenApp: openApp,
                    onEditApp: openEditApp,
                    onDeleteApp: softDeleteApp,
                    onAddApp: openCreateApp,
                    showAppLabels: appearance.showAppLabels,
                    openFolderRequest: openAppFolderRequest,
                }}
            />
        );
        return (
            <>
                {slot.node &&
                    createPortal(
                        <WindowSurfaceProvider value={slot.surface}>
                            <LibraryWindowBody editor={isNotes && editor}>
                                {content}
                            </LibraryWindowBody>
                        </WindowSurfaceProvider>,
                        slot.node,
                    )}
            </>
        );
    }
    const undoSubjects = currentUndoQueue.map(undoRecordSubject);
    const undoText = undoMessage(undoSubjects);
    const undoErrors = undoErrorMessage(undoSubjects);
    const undoableRecords = currentUndoQueue.filter(
        (record) => !record.isRestoring,
    );
    const undoLabel =
        undoableRecords.length > 1
            ? "全部撤销"
            : undoableRecords[0]?.error
              ? "重试撤销"
              : undoableRecords.length === 0
                ? "撤销中…"
                : "撤销";
    const hasTrashedUndoRecord = currentUndoQueue.some(
        (record) => record.kind === "app" || record.kind === "paper",
    );
    const undoActions = (
        <>
            {currentUndoQueue.length > 1 &&
                currentUndoQueue.map((record) => {
                    const name = undoRecordName(record);
                    return (
                        <Button
                            key={record.id}
                            variant="ghost"
                            disabled={record.isRestoring}
                            aria-label={
                                record.error
                                    ? `重试撤销 ${name}`
                                    : `撤销 ${name}`
                            }
                            onClick={() => void restoreUndoItems([record.id])}
                        >
                            {record.isRestoring
                                ? `正在撤销 ${name}`
                                : record.error
                                  ? `重试 ${name}`
                                  : `撤销 ${name}`}
                        </Button>
                    );
                })}
            {currentUndoQueue.map((record) =>
                record.kind === "capture" && !record.pinned ? (
                    <Button
                        key={`pin-${record.id}`}
                        variant="ghost"
                        disabled={record.isPinning || record.isRestoring}
                        aria-label={
                            currentUndoQueue.length > 1
                                ? `固定 ${undoRecordName(record)} 到首页`
                                : undefined
                        }
                        onClick={() => void pinCapture(record.id)}
                    >
                        固定
                    </Button>
                ) : null,
            )}
            {hasTrashedUndoRecord && (
                <Button variant="ghost" render={<Link to={routes.trash} />}>
                    回收站
                </Button>
            )}
        </>
    );
    const visibleLibrarySurface = (id: "apps" | "notes") => {
        const slot = libraryWindows[id];
        return slot && !slot.minimized ? slot.surface : null;
    };
    const undoOriginLibraryRef = useRef<"apps" | "notes" | null | undefined>(
        undefined,
    );
    if (currentUndoQueue.length === 0) {
        undoOriginLibraryRef.current = undefined;
    } else if (undoOriginLibraryRef.current === undefined) {
        undoOriginLibraryRef.current = activeLibrary;
    }
    const activeUndoHost = undoOriginLibraryRef.current
        ? (visibleLibrarySurface(undoOriginLibraryRef.current)?.overlayHost ??
          null)
        : null;
    const undoFeedback = (
        <UndoToast
            open={currentUndoQueue.length > 0}
            message={undoErrors ? `${undoText} ${undoErrors}` : undoText}
            hidden={overlayActive}
            host={activeUndoHost}
            placement="floating"
            onUndo={() =>
                void restoreUndoItems(
                    undoableRecords.map((record) => record.id),
                )
            }
            undoLabel={undoLabel}
            undoDisabled={undoableRecords.length === 0}
            actions={undoActions}
            onPauseChange={pauseUndoQueue}
        />
    );
    const taskConflictFeedback = (
        <UndoToast
            open={taskConflictId !== null}
            message="文档已在别处更新"
            hidden={overlayActive}
            host={visibleLibrarySurface("notes")?.overlayHost ?? null}
            placement="floating"
            onUndo={() => {
                if (taskConflictId) openDocumentRef.current(taskConflictId);
                setTaskConflictId(null);
            }}
            onClose={() => setTaskConflictId(null)}
            undoLabel="打开文档"
        />
    );
    const pendingActionSurface =
        pendingAction?.kind === "appForm"
            ? visibleLibrarySurface("apps")
            : pendingAction?.kind === "closeNotes"
              ? visibleLibrarySurface("notes")
              : activeLibrary
                ? visibleLibrarySurface(activeLibrary)
                : null;
    const confirmDialog = (
        <WindowSurfaceProvider value={pendingActionSurface}>
            <AlertDialog
                open={Boolean(pendingAction)}
                onOpenChange={(open) => {
                    if (!open) cancelPendingAction();
                }}
            >
                <AlertDialogContent>
                    <AlertDialogHeader>
                        <AlertDialogTitle>放弃未保存的修改？</AlertDialogTitle>
                    </AlertDialogHeader>
                    <AlertDialogFooter>
                        <AlertDialogCancel onClick={cancelPendingAction}>
                            继续编辑
                        </AlertDialogCancel>
                        <AlertDialogAction
                            data-agent-confirm="放弃当前未保存的修改"
                            onClick={confirmPendingAction}
                        >
                            放弃
                        </AlertDialogAction>
                    </AlertDialogFooter>
                </AlertDialogContent>
            </AlertDialog>
        </WindowSurfaceProvider>
    );
    return (
        <PageHostProvider host={host}>
            <PageShell archetype="search" className="home">
                {host.active && <h1 className="sr-only">Searcher</h1>}
                <StatusBanner
                    tone="error"
                    presentation="floating"
                    open={Boolean(error)}
                >
                    <span>{error}</span>
                    <Button
                        variant="ghost"
                        size="icon"
                        aria-label="关闭错误提示"
                        onClick={() => setError("")}
                    >
                        <X size="1em" className="icon-md" />
                    </Button>
                </StatusBanner>
                {workbench && aiHandoff === workbench.owner && aiAvailable && (
                    <Suspense fallback={null}>
                        <WorkbenchDialog
                            draft={workbench.draft}
                            onClose={() => setWorkbench(undefined)}
                            onApply={(value) => {
                                setWorkbench(undefined);
                                openAskDraft(value);
                            }}
                        />
                    </Suspense>
                )}
                <OpenWorkbench
                    value={user && aiAvailable ? openWorkbench : null}
                >
                    <ZenLayout
                        user={user}
                        engine={engine}
                        setEngine={setEngine}
                        reachability={reachability}
                        isCheckingConnections={isCheckingConnections}
                        onCheckConnections={checkConnections}
                        search={search}
                        apps={currentApps}
                        groups={currentGroups}
                        homeNotes={currentNotes}
                        inboxNote={ownsCurrentUserData ? currentInbox : null}
                        notesLoading={currentNotesLoading}
                        onTaskDocumentUpdated={(doc) =>
                            applyServerHomeNote(doc.id, doc, true)
                        }
                        openApp={openApp}
                        openFolder={openAppFolder}
                        openNote={(paper, origin) =>
                            openDocument(paper.id, origin)
                        }
                        deleteNote={deleteNote}
                        updateNote={updateNote}
                        reorderNotes={reorderNotes}
                        toggleTask={toggleTask}
                        openLibrary={(request, origin) => {
                            if (request === "notes") {
                                const rect = rectFromElement(origin);
                                if (rect) {
                                    windowManager?.recordOrigin("notes", rect);
                                }
                            }
                            requestLibraryEntry(request);
                        }}
                        openDocument={openDocument}
                        onOpenConversationOrigin={(origin) => {
                            const rect = rectFromElement(origin);
                            if (rect) {
                                windowManager?.recordOrigin("ai", rect);
                            }
                        }}
                        aiAvailable={aiAvailable}
                        inlineAnswer={inlineAnswer}
                        onSearchCommand={runSearchCommand}
                        onCapture={(text, onSaved) =>
                            captureNote({ title: null, body: text }, onSaved)
                        }
                        onAppend={(text, onSaved) =>
                            captures.append({ title: null, body: text }, onSaved)
                        }
                        appearance={appearance}
                        scheme={resolvedScheme}
                        wallpaper={wallpaper}
                        showContinue={showContinue}
                        continueCandidates={continueCandidates}
                        viewport={home}
                    />
                </OpenWorkbench>
                {renderLibraryWindow("apps")}
                {renderLibraryWindow("notes")}
                <WindowSurfaceProvider value={visibleLibrarySurface("apps")}>
                    <AppFormDialog
                        target={user && ownsCurrentUserData ? appForm : null}
                        onRequestClose={requestCloseAppForm}
                        sessionOptions={appSessionOptions}
                        navigationRef={appSession}
                        onStateChange={onAppSessionStateChange}
                    />
                </WindowSurfaceProvider>
                {captures.controls}
                {undoFeedback}
                {taskConflictFeedback}
                {confirmDialog}
            </PageShell>
        </PageHostProvider>
    );
}
