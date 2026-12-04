import {
    DOCUMENT_BODY_MAX_LENGTH,
    DOCUMENT_TITLE_MAX_LENGTH,
    type DocumentDto,
    type DocumentVersionDto,
} from "@shared/documents.ts";
import { api, ApiError } from "../../lib/api.ts";
import { deleteLocal, getLocal, setLocal } from "../../lib/local.ts";
import {
    listTasks,
    setTaskChecked,
    taskRowText,
} from "../home-layouts/note-tasks.ts";
import type {
    DocumentLocalDraft,
    DocumentSession,
    DocumentSessionOptions,
    DocumentSessionSnapshot,
    PendingTaskToggle,
} from "./document-session-types.ts";

export const AUTOSAVE_DEBOUNCE_MS = 1500;

function parseDraft(
    value: unknown,
    expectedUserId: string,
    expectedDocumentId: string,
): DocumentLocalDraft | null {
    if (typeof value !== "object" || value === null) {
        return null;
    }
    const candidate = value as Record<string, unknown>;
    if (
        candidate.userId !== expectedUserId ||
        candidate.documentId !== expectedDocumentId
    ) {
        return null;
    }
    if (
        typeof candidate.title !== "string" ||
        candidate.title.length > DOCUMENT_TITLE_MAX_LENGTH
    ) {
        return null;
    }
    if (
        typeof candidate.body !== "string" ||
        candidate.body.length > DOCUMENT_BODY_MAX_LENGTH
    ) {
        return null;
    }
    if (
        typeof candidate.version !== "number" ||
        !Number.isInteger(candidate.version) ||
        candidate.version < 1
    ) {
        return null;
    }
    if (
        typeof candidate.updatedAt !== "number" ||
        !Number.isFinite(candidate.updatedAt) ||
        candidate.updatedAt < 0
    ) {
        return null;
    }
    return {
        userId: expectedUserId,
        documentId: expectedDocumentId,
        title: candidate.title,
        body: candidate.body,
        version: candidate.version,
        updatedAt: candidate.updatedAt,
    };
}

function extractConflictDocument(err: unknown): DocumentDto | null {
    if (
        err instanceof ApiError &&
        err.code === 409 &&
        err.data &&
        typeof err.data === "object"
    ) {
        const data = err.data as Record<string, unknown>;
        if (
            data.currentDocument &&
            typeof data.currentDocument === "object" &&
            data.currentDocument !== null
        ) {
            const current = data.currentDocument as Record<string, unknown>;
            if (
                typeof current.id === "string" &&
                typeof current.version === "number"
            ) {
                return data.currentDocument as DocumentDto;
            }
        }
    }
    return null;
}

function resolveTaskIndex(
    body: string,
    index: number,
    checked: boolean,
    sourceBody?: string,
    expectedText?: string,
): number | null {
    const targetText = expectedText !== undefined
        ? expectedText
        : sourceBody !== undefined
        ? taskRowText(sourceBody, index)
        : undefined;
    if (targetText === null) return null;
    if (targetText === undefined) return index;
    if (taskRowText(body, index) === targetText) return index;
    const tasks = listTasks(body);
    const unflipped = tasks.filter(
        (task) => task.text === targetText && task.checked !== checked,
    );
    if (unflipped.length === 1) return unflipped[0].index;
    const matching = tasks.filter((task) => task.text === targetText);
    if (unflipped.length === 0 && matching.length === 1) {
        return matching[0].index;
    }
    return null;
}

function applyPendingTaskToggles(
    body: string,
    toggles: readonly PendingTaskToggle[],
): { body: string; changed: boolean } | null {
    let nextBody = body;
    let changed = false;
    for (const toggle of toggles) {
        const resolvedIndex = resolveTaskIndex(
            nextBody,
            toggle.index,
            toggle.checked,
            undefined,
            toggle.text,
        );
        if (resolvedIndex === null) return null;
        const updatedBody = setTaskChecked(
            nextBody,
            resolvedIndex,
            toggle.checked,
        );
        if (updatedBody === null) return null;
        if (updatedBody !== nextBody) {
            nextBody = updatedBody;
            changed = true;
        }
    }
    return { body: nextBody, changed };
}

export function createDocumentSession(
    options: DocumentSessionOptions,
): DocumentSession {
    const { userId } = options;
    let documentId = options.documentId ?? "";
    const draftKey = () => `text:document:draft:${userId}:${documentId}`;

    const request = options.request ?? api;
    const drafts = options.drafts ?? {
        read: (key: string) => getLocal<unknown>(key),
        write: (key: string, value: DocumentLocalDraft) => setLocal(key, value),
        delete: (key: string) => deleteLocal(key),
    };

    let snapshot: DocumentSessionSnapshot = {
        loading: false,
        error: null,
        document: null,
        title: "",
        body: "",
        saveStatus: "saved",
        conflict: null,
        draft: null,
        localDraftError: null,
    };

    const listeners = new Set<() => void>();

    let autosaveTimer: NodeJS.Timeout | number | null = null;
    let isComposing = false;
    let hasPendingAutosave = false;
    let loadPromise: Promise<void> | null = null;
    let inFlightSavePromise: Promise<boolean> | null = null;
    let isDestroyed = false;
    let userEditedSinceLoad = false;
    let pendingRemoteVersion = 0;
    let remoteRefresh: Promise<void> | null = null;
    const retainedPendingTasks: PendingTaskToggle[] = [];
    async function refreshRemote(): Promise<void> {
        if (isDestroyed || !snapshot.document) return;
        if (inFlightSavePromise) await inFlightSavePromise;
        if (isDestroyed || pendingRemoteVersion <= snapshot.document.version) {
            return;
        }
        if (remoteRefresh) return await remoteRefresh;
        remoteRefresh = (async () => {
            try {
                while (
                    !isDestroyed && snapshot.document &&
                    pendingRemoteVersion > snapshot.document.version
                ) {
                    const requestedVersion = pendingRemoteVersion;
                    const current = await request<DocumentDto>(
                        `/api/documents/${encodeURIComponent(documentId)}`,
                    );
                    if (isDestroyed) return;
                    if (current.version <= (snapshot.document?.version ?? 0)) {
                        break;
                    }
                    if (snapshot.saveStatus === "saved" && !snapshot.draft) {
                        snapshot = {
                            ...snapshot,
                            document: current,
                            title: current.title ?? "",
                            body: current.body,
                        };
                        options.onDocumentUpdated?.(current);
                    } else {
                        snapshot = {
                            ...snapshot,
                            conflict: current,
                            saveStatus: "conflict",
                            error: "笔记已在其他位置更新，请解决版本冲突",
                        };
                    }
                    notify();
                    if (
                        pendingRemoteVersion <= requestedVersion ||
                        snapshot.conflict
                    ) break;
                }
            } catch (error) {
                if (!isDestroyed) {
                    snapshot = {
                        ...snapshot,
                        error: error instanceof Error
                            ? error.message
                            : "同步笔记失败",
                    };
                    notify();
                }
            } finally {
                remoteRefresh = null;
            }
        })();
        await remoteRefresh;
    }
    let unsubscribeEvents: (() => void) | undefined;
    function subscribeEvents(): void {
        if (!documentId || unsubscribeEvents || isDestroyed) return;
        unsubscribeEvents = options.events?.subscribe(documentId, (version) => {
            pendingRemoteVersion = Math.max(pendingRemoteVersion, version);
            void refreshRemote();
        });
    }

    function notify(): void {
        for (const listener of listeners) {
            listener();
        }
    }

    function scheduleAutosave(): void {
        if (isDestroyed) return;
        if (autosaveTimer !== null) {
            clearTimeout(autosaveTimer);
            autosaveTimer = null;
        }
        if (isComposing) {
            hasPendingAutosave = true;
            return;
        }
        hasPendingAutosave = true;
        autosaveTimer = setTimeout(() => {
            autosaveTimer = null;
            hasPendingAutosave = false;
            void save("autosave");
        }, AUTOSAVE_DEBOUNCE_MS);
    }

    async function persistDraftToStorage(
        title: string,
        body: string,
        version: number,
    ): Promise<void> {
        if (!documentId) return;
        try {
            const draftPayload: DocumentLocalDraft = {
                userId,
                documentId,
                title,
                body,
                version,
                updatedAt: Date.now(),
            };
            await drafts.write(draftKey(), draftPayload);
            if (snapshot.localDraftError !== null) {
                snapshot = { ...snapshot, localDraftError: null };
                notify();
            }
        } catch (err) {
            snapshot = {
                ...snapshot,
                localDraftError: err instanceof Error
                    ? err.message
                    : String(err),
            };
            notify();
        }
    }

    async function clearDraftFromStorage(): Promise<void> {
        if (!documentId) return;
        try {
            await drafts.delete(draftKey());
            if (snapshot.localDraftError !== null) {
                snapshot = { ...snapshot, localDraftError: null };
                notify();
            }
        } catch (err) {
            snapshot = {
                ...snapshot,
                localDraftError: err instanceof Error
                    ? err.message
                    : String(err),
            };
            notify();
        }
    }

    async function executeSave(
        origin: "autosave" | "manual",
    ): Promise<boolean> {
        if (!snapshot.document && documentId) return false;
        if (snapshot.conflict !== null) return false;

        const currentDoc = snapshot.document;
        const savingTitle = snapshot.title;
        const savingBody = snapshot.body;
        const savingVersion = currentDoc?.version ?? 1;

        snapshot = {
            ...snapshot,
            saveStatus: "saving",
            error: null,
        };
        notify();

        try {
            const creating = !documentId;
            const updated = await request<DocumentDto>(
                creating
                    ? "/api/documents"
                    : `/api/documents/${encodeURIComponent(documentId)}`,
                {
                    method: creating ? "POST" : "PATCH",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify(
                        creating
                            ? {
                                title: savingTitle.trim() ? savingTitle : null,
                                body: savingBody,
                                notebookId: options.target?.notebookId ?? null,
                                isHomeFixed: options.target?.isHomeFixed ??
                                    false,
                            }
                            : {
                                version: savingVersion,
                                title: savingTitle.trim() ? savingTitle : null,
                                body: savingBody,
                                origin,
                            },
                    ),
                },
            );
            if (creating) {
                documentId = updated.id;
                if (!isDestroyed) subscribeEvents();
            }

            // Check if further edits arrived while save was in flight
            const hasNewEdits = snapshot.title !== savingTitle ||
                snapshot.body !== savingBody;

            if (hasNewEdits) {
                snapshot = {
                    ...snapshot,
                    document: updated,
                    saveStatus: "dirty",
                };
                void persistDraftToStorage(
                    snapshot.title,
                    snapshot.body,
                    updated.version,
                );
                notify();
                scheduleAutosave();
            } else {
                snapshot = {
                    ...snapshot,
                    document: updated,
                    saveStatus: "saved",
                    draft: null,
                };
                if (!creating) await clearDraftFromStorage();
                notify();
            }
            if (creating) options.onCreated?.(updated.id);
            options.onDocumentUpdated?.(updated);

            return true;
        } catch (err) {
            if (documentId && err instanceof ApiError && err.code === 409) {
                const conflictDoc = extractConflictDocument(err);
                snapshot = {
                    ...snapshot,
                    conflict: conflictDoc,
                    saveStatus: "conflict",
                    error: err.message || "笔记存在版本冲突",
                    draft: {
                        userId,
                        documentId,
                        title: snapshot.title,
                        body: snapshot.body,
                        version: savingVersion,
                        updatedAt: Date.now(),
                    },
                };
                await persistDraftToStorage(
                    snapshot.title,
                    snapshot.body,
                    savingVersion,
                );
                return false;
            }

            snapshot = {
                ...snapshot,
                saveStatus: "error",
                error: err instanceof Error ? err.message : "保存笔记失败",
            };
            await persistDraftToStorage(
                snapshot.title,
                snapshot.body,
                savingVersion,
            );
            notify();
            return false;
        }
    }

    async function save(
        origin: "autosave" | "manual" = "autosave",
    ): Promise<boolean> {
        if (autosaveTimer !== null) {
            clearTimeout(autosaveTimer);
            autosaveTimer = null;
        }
        hasPendingAutosave = false;

        // If a save is already in-flight, await it before checking status
        if (inFlightSavePromise !== null) {
            try {
                await inFlightSavePromise;
            } catch {
                // prior save handled its own error
            }

            if (snapshot.saveStatus === "dirty" || origin === "manual") {
                return await save(origin);
            }
            if (
                snapshot.saveStatus === "conflict" ||
                snapshot.saveStatus === "error"
            ) {
                return false;
            }
            return snapshot.saveStatus === "saved";
        }
        if (!documentId) {
            if (!snapshot.title.trim() && !snapshot.body.trim()) return true;
            if (isComposing) {
                hasPendingAutosave = true;
                return false;
            }
        }

        // Never report success on conflict
        if (
            snapshot.saveStatus === "conflict" || snapshot.conflict !== null
        ) {
            return false;
        }

        // Autosave never reports success on error; manual save can retry
        if (snapshot.saveStatus === "error" && origin === "autosave") {
            return false;
        }

        // Autosave when cleanly saved is a no-op that returns true
        if (origin === "autosave" && snapshot.saveStatus === "saved") {
            return true;
        }

        const runPromise = executeSave(origin);
        inFlightSavePromise = runPromise;
        try {
            return await runPromise;
        } finally {
            if (inFlightSavePromise === runPromise) {
                inFlightSavePromise = null;
            }
        }
    }

    const session: DocumentSession = {
        getSnapshot(): DocumentSessionSnapshot {
            return snapshot;
        },

        subscribe(listener: () => void): () => void {
            listeners.add(listener);
            return () => {
                listeners.delete(listener);
            };
        },

        async load(): Promise<void> {
            if (!documentId) return;
            subscribeEvents();
            if (snapshot.document !== null) {
                return;
            }
            if (loadPromise !== null) {
                return await loadPromise;
            }

            snapshot = {
                ...snapshot,
                loading: true,
                error: null,
            };
            notify();

            loadPromise = (async () => {
                try {
                    const preLoadPending = options.takePendingTasks
                        ? await options.takePendingTasks(documentId)
                        : [];
                    if (preLoadPending.length > 0) {
                        retainedPendingTasks.push(...preLoadPending);
                    }
                    let draftRaw: unknown = null;
                    try {
                        draftRaw = await drafts.read(draftKey());
                    } catch (err) {
                        snapshot = {
                            ...snapshot,
                            localDraftError: err instanceof Error
                                ? err.message
                                : String(err),
                        };
                    }

                    const serverDoc = await request<DocumentDto>(
                        `/api/documents/${encodeURIComponent(documentId)}`,
                    );

                    const parsed = parseDraft(draftRaw, userId, documentId);
                    let offerDraft: DocumentLocalDraft | null = null;

                    if (parsed !== null) {
                        const isEqual = parsed.title === serverDoc.title &&
                            parsed.body === serverDoc.body;
                        if (isEqual) {
                            await clearDraftFromStorage();
                        } else {
                            offerDraft = parsed;
                        }
                    } else {
                        // Always clean up invalid or corrupt draft storage entry
                        await clearDraftFromStorage();
                    }
                    const postLoadPending = options.takePendingTasks
                        ? await options.takePendingTasks(documentId)
                        : [];
                    if (postLoadPending.length > 0) {
                        retainedPendingTasks.push(...postLoadPending);
                    }
                    const pendingTasks = retainedPendingTasks.splice(0);

                    snapshot = {
                        ...snapshot,
                        document: serverDoc,
                        title: userEditedSinceLoad
                            ? snapshot.title
                            : serverDoc.title ?? "",
                        body: userEditedSinceLoad
                            ? snapshot.body
                            : serverDoc.body,
                        loading: false,
                        error: null,
                        saveStatus: userEditedSinceLoad ? "dirty" : "saved",
                        draft: offerDraft,
                    };
                    if (pendingTasks.length > 0) {
                        const appliedServer = applyPendingTaskToggles(
                            snapshot.body,
                            pendingTasks,
                        );
                        if (appliedServer === null) {
                            snapshot = {
                                ...snapshot,
                                error: "笔记已在其他位置更新",
                            };
                            options.onTaskConflict?.(serverDoc);
                        } else if (offerDraft !== null) {
                            const appliedDraft = applyPendingTaskToggles(
                                offerDraft.body,
                                pendingTasks,
                            );
                            if (appliedDraft?.changed) {
                                offerDraft = {
                                    ...offerDraft,
                                    body: appliedDraft.body,
                                    updatedAt: Date.now(),
                                };
                                void persistDraftToStorage(
                                    offerDraft.title,
                                    offerDraft.body,
                                    offerDraft.version,
                                );
                            }
                            if (
                                appliedServer.changed || appliedDraft?.changed
                            ) {
                                if (appliedServer.changed) {
                                    userEditedSinceLoad = true;
                                }
                                snapshot = {
                                    ...snapshot,
                                    body: appliedServer.body,
                                    saveStatus: appliedServer.changed
                                        ? "dirty"
                                        : snapshot.saveStatus,
                                    draft: offerDraft,
                                };
                            }
                        } else if (appliedServer.changed) {
                            userEditedSinceLoad = true;
                            snapshot = {
                                ...snapshot,
                                body: appliedServer.body,
                                saveStatus: "dirty",
                            };
                            void persistDraftToStorage(
                                snapshot.title,
                                snapshot.body,
                                serverDoc.version,
                            );
                            if (!isDestroyed) {
                                scheduleAutosave();
                            }
                        }
                    }

                    options.onDocumentUpdated?.(serverDoc);
                    notify();
                    void refreshRemote();
                } catch (err) {
                    snapshot = {
                        ...snapshot,
                        loading: false,
                        error: err instanceof Error
                            ? err.message
                            : "加载笔记失败",
                    };
                    notify();
                    throw err;
                } finally {
                    loadPromise = null;
                }
            })();

            return await loadPromise;
        },

        edit(change: { title?: string; body?: string }): void {
            if (isDestroyed) return;
            let changed = false;
            let nextTitle = snapshot.title;
            let nextBody = snapshot.body;

            if (change.title !== undefined && change.title !== snapshot.title) {
                nextTitle = change.title;
                changed = true;
            }
            if (change.body !== undefined && change.body !== snapshot.body) {
                nextBody = change.body;
                changed = true;
            }

            if (!changed) return;

            userEditedSinceLoad = true;
            const inConflict = snapshot.conflict !== null;
            let saveStatus: DocumentSessionSnapshot["saveStatus"] = "dirty";
            if (inConflict) {
                saveStatus = "conflict";
            } else if (
                !documentId && !inFlightSavePromise &&
                !nextTitle.trim() && !nextBody.trim()
            ) {
                saveStatus = "saved";
            } else if (!documentId && snapshot.saveStatus === "error") {
                saveStatus = "error";
            }

            snapshot = {
                ...snapshot,
                title: nextTitle,
                body: nextBody,
                saveStatus,
            };
            notify();

            const version = snapshot.conflict
                ? (snapshot.draft?.version ?? 1)
                : (snapshot.document?.version ?? 1);
            void persistDraftToStorage(snapshot.title, snapshot.body, version);

            if (!inConflict && snapshot.saveStatus === "dirty") {
                scheduleAutosave();
            } else if (
                snapshot.saveStatus === "saved" && autosaveTimer !== null
            ) {
                clearTimeout(autosaveTimer);
                autosaveTimer = null;
                hasPendingAutosave = false;
            }
        },

        toggleTask(
            index: number,
            checked: boolean,
            sourceBody?: string,
            expectedText?: string,
        ): boolean {
            if (
                isDestroyed ||
                snapshot.loading ||
                (Boolean(documentId) && !snapshot.document)
            ) {
                return false;
            }
            const resolvedIndex = resolveTaskIndex(
                snapshot.body,
                index,
                checked,
                sourceBody,
                expectedText,
            );
            if (resolvedIndex === null) return false;
            const targetText = taskRowText(snapshot.body, resolvedIndex);
            const nextBody = setTaskChecked(
                snapshot.body,
                resolvedIndex,
                checked,
            );
            if (nextBody === null) return false;
            if (snapshot.draft !== null && snapshot.conflict === null) {
                let nextDraft = snapshot.draft;
                if (targetText !== null) {
                    const appliedDraft = applyPendingTaskToggles(
                        snapshot.draft.body,
                        [{
                            index: resolvedIndex,
                            text: targetText,
                            checked,
                        }],
                    );
                    if (appliedDraft?.changed) {
                        nextDraft = {
                            ...snapshot.draft,
                            body: appliedDraft.body,
                            updatedAt: Date.now(),
                        };
                        void persistDraftToStorage(
                            nextDraft.title,
                            nextDraft.body,
                            nextDraft.version,
                        );
                    }
                }
                if (
                    nextBody !== snapshot.body || nextDraft !== snapshot.draft
                ) {
                    if (nextBody !== snapshot.body) {
                        userEditedSinceLoad = true;
                    }
                    snapshot = {
                        ...snapshot,
                        body: nextBody,
                        saveStatus: nextBody !== snapshot.body
                            ? "dirty"
                            : snapshot.saveStatus,
                        draft: nextDraft,
                    };
                    notify();
                }
                return true;
            }
            session.edit({ body: nextBody });
            return true;
        },

        setComposing(composing: boolean): void {
            if (isComposing === composing) return;
            isComposing = composing;

            if (composing) {
                if (autosaveTimer !== null) {
                    clearTimeout(autosaveTimer);
                    autosaveTimer = null;
                }
            } else {
                if (hasPendingAutosave && snapshot.saveStatus === "dirty") {
                    scheduleAutosave();
                }
            }
        },

        async save(
            origin: "autosave" | "manual" = "autosave",
        ): Promise<boolean> {
            return await save(origin);
        },

        async updatePresentation(change): Promise<boolean> {
            if (!await save("autosave") || !snapshot.document) return false;
            try {
                const updated = await request<DocumentDto>(
                    `/api/documents/${encodeURIComponent(documentId)}`,
                    {
                        method: "PATCH",
                        headers: { "Content-Type": "application/json" },
                        body: JSON.stringify({
                            version: snapshot.document.version,
                            ...change,
                        }),
                    },
                );
                snapshot = { ...snapshot, document: updated };
                options.onDocumentUpdated?.(updated);
                notify();
                return true;
            } catch (error) {
                const conflict = extractConflictDocument(error);
                snapshot = {
                    ...snapshot,
                    conflict,
                    saveStatus: conflict ? "conflict" : snapshot.saveStatus,
                    error: error instanceof Error
                        ? error.message
                        : "更新笔记失败",
                };
                notify();
                return false;
            }
        },

        applyDraft(): void {
            if (!snapshot.draft) return;
            const draft = snapshot.draft;
            userEditedSinceLoad = true;

            const isStale = snapshot.document !== null &&
                draft.version < snapshot.document.version;

            if (isStale && snapshot.document) {
                // Issue 102 §28.2: stale draft (version < serverVersion) MUST NOT overwrite server.
                // Apply draft content to buffer, preserve base version, and enter explicit conflict
                // with current server document so no autosave PATCH fires.
                snapshot = {
                    ...snapshot,
                    title: draft.title,
                    body: draft.body,
                    draft: null,
                    conflict: snapshot.document,
                    saveStatus: "conflict",
                    error: "本地草稿与云端版本不一致，请选择如何解决冲突",
                };
                notify();

                // Persist draft with original stale base version
                void persistDraftToStorage(
                    draft.title,
                    draft.body,
                    draft.version,
                );
            } else {
                snapshot = {
                    ...snapshot,
                    title: draft.title,
                    body: draft.body,
                    draft: null,
                    conflict: null,
                    saveStatus: "dirty",
                };
                notify();

                const version = snapshot.document?.version ?? draft.version;
                void persistDraftToStorage(draft.title, draft.body, version);
                scheduleAutosave();
            }
        },

        async discardDraft(): Promise<void> {
            snapshot = {
                ...snapshot,
                draft: null,
            };
            if (snapshot.saveStatus === "dirty") {
                await persistDraftToStorage(
                    snapshot.title,
                    snapshot.body,
                    snapshot.document?.version ?? 1,
                );
                scheduleAutosave();
            } else {
                await clearDraftFromStorage();
            }
            notify();
        },

        async resolveConflict(
            choice: "server" | "local" | "new",
        ): Promise<string | null> {
            if (choice === "server") {
                const serverDoc = snapshot.conflict ?? snapshot.document;
                if (!serverDoc) return null;

                snapshot = {
                    ...snapshot,
                    document: serverDoc,
                    title: serverDoc.title ?? "",
                    body: serverDoc.body,
                    conflict: null,
                    saveStatus: "saved",
                    error: null,
                    draft: null,
                };
                await clearDraftFromStorage();
                options.onDocumentUpdated?.(serverDoc);
                notify();
                return serverDoc.id;
            }

            if (choice === "local") {
                const conflictDoc = snapshot.conflict ?? snapshot.document;
                if (!conflictDoc) return null;

                const resolvingTitle = snapshot.title;
                const resolvingBody = snapshot.body;

                snapshot = {
                    ...snapshot,
                    saveStatus: "saving",
                    error: null,
                };
                notify();

                try {
                    const updated = await request<DocumentDto>(
                        `/api/documents/${encodeURIComponent(documentId)}`,
                        {
                            method: "PATCH",
                            headers: { "Content-Type": "application/json" },
                            body: JSON.stringify({
                                version: conflictDoc.version,
                                title: resolvingTitle.trim()
                                    ? resolvingTitle
                                    : null,
                                body: resolvingBody,
                                origin: "conflict_resolution",
                            }),
                        },
                    );

                    // Check if new edits arrived while request was pending
                    const hasNewEdits = snapshot.title !== resolvingTitle ||
                        snapshot.body !== resolvingBody;

                    if (hasNewEdits) {
                        snapshot = {
                            ...snapshot,
                            document: updated,
                            conflict: null,
                            saveStatus: "dirty",
                            error: null,
                        };
                        notify();
                        void persistDraftToStorage(
                            snapshot.title,
                            snapshot.body,
                            updated.version,
                        );
                        scheduleAutosave();
                    } else {
                        snapshot = {
                            ...snapshot,
                            document: updated,
                            conflict: null,
                            saveStatus: "saved",
                            error: null,
                            draft: null,
                        };
                        await clearDraftFromStorage();
                        notify();
                    }
                    options.onDocumentUpdated?.(updated);

                    return updated.id;
                } catch (err) {
                    if (err instanceof ApiError && err.code === 409) {
                        const nextConflict = extractConflictDocument(err);
                        snapshot = {
                            ...snapshot,
                            conflict: nextConflict ?? snapshot.conflict,
                            saveStatus: "conflict",
                            error: err.message || "解决冲突失败",
                        };
                    } else {
                        snapshot = {
                            ...snapshot,
                            saveStatus: snapshot.conflict !== null
                                ? "conflict"
                                : "error",
                            error: err instanceof Error
                                ? err.message
                                : "解决冲突失败",
                        };
                    }
                    await persistDraftToStorage(
                        snapshot.title,
                        snapshot.body,
                        snapshot.document?.version ?? conflictDoc.version,
                    );
                    notify();
                    return null;
                }
            }

            if (choice === "new") {
                const resolvingTitle = snapshot.title;
                const resolvingBody = snapshot.body;

                snapshot = {
                    ...snapshot,
                    saveStatus: "saving",
                    error: null,
                };
                notify();

                try {
                    const created = await request<DocumentDto>(
                        "/api/documents",
                        {
                            method: "POST",
                            headers: { "Content-Type": "application/json" },
                            body: JSON.stringify({
                                title: resolvingTitle.trim()
                                    ? resolvingTitle
                                    : null,
                                body: resolvingBody,
                                notebookId: snapshot.document?.notebookId ??
                                    null,
                            }),
                        },
                    );

                    // If user made edits during pending POST, keep them dirty in this session
                    const hasNewEdits = snapshot.title !== resolvingTitle ||
                        snapshot.body !== resolvingBody;

                    if (hasNewEdits) {
                        snapshot = {
                            ...snapshot,
                            saveStatus: "dirty",
                            error: null,
                        };
                    } else {
                        await clearDraftFromStorage();
                        const currentDoc = snapshot.conflict ??
                            snapshot.document;
                        snapshot = {
                            ...snapshot,
                            document: currentDoc,
                            title: currentDoc?.title ?? snapshot.title,
                            body: currentDoc?.body ?? snapshot.body,
                            conflict: null,
                            saveStatus: "saved",
                            error: null,
                            draft: null,
                        };
                        if (currentDoc) options.onDocumentUpdated?.(currentDoc);
                    }
                    notify();
                    return created.id;
                } catch (err) {
                    snapshot = {
                        ...snapshot,
                        saveStatus: snapshot.conflict !== null
                            ? "conflict"
                            : "error",
                        error: err instanceof Error
                            ? err.message
                            : "创建新笔记失败",
                    };
                    await persistDraftToStorage(
                        snapshot.title,
                        snapshot.body,
                        snapshot.document?.version ??
                            snapshot.conflict?.version ?? 1,
                    );
                    notify();
                    return null;
                }
            }

            return null;
        },

        async listVersions(): Promise<DocumentVersionDto[]> {
            if (snapshot.saveStatus === "dirty") {
                await save("manual");
            } else if (inFlightSavePromise !== null) {
                try {
                    await inFlightSavePromise;
                } catch {
                    // prior save handled its own error
                }
            }
            const versions = await request<DocumentVersionDto[]>(
                `/api/documents/${encodeURIComponent(documentId)}/versions`,
            );
            return [...versions].sort((a, b) => b.version - a.version);
        },

        async restoreVersion(targetVersion: number): Promise<boolean> {
            if (!snapshot.document) return false;
            if (
                snapshot.saveStatus === "conflict" || snapshot.conflict !== null
            ) {
                return false;
            }

            if (inFlightSavePromise !== null) {
                try {
                    await inFlightSavePromise;
                } catch {
                    // prior save handled its own error
                }
            }

            const currentDoc = snapshot.document;
            if (!currentDoc) return false;

            const isContentDirty = snapshot.saveStatus === "dirty" ||
                snapshot.body !== currentDoc.body ||
                snapshot.title !== (currentDoc.title ?? "");

            if (isContentDirty) {
                const saved = await save("manual");
                if (!saved) return false;
            }

            const currentVersion = currentDoc.version;
            snapshot = {
                ...snapshot,
                saveStatus: "saving",
            };
            notify();

            try {
                const restored = await request<DocumentDto>(
                    `/api/documents/${
                        encodeURIComponent(documentId)
                    }/versions/${targetVersion}/restore`,
                    {
                        method: "POST",
                        headers: { "Content-Type": "application/json" },
                        body: JSON.stringify({
                            version: currentVersion,
                        }),
                    },
                );

                snapshot = {
                    ...snapshot,
                    document: restored,
                    title: restored.title ?? "",
                    body: restored.body,
                    saveStatus: "saved",
                    conflict: null,
                    error: null,
                    draft: null,
                };
                await clearDraftFromStorage();
                options.onDocumentUpdated?.(restored);
                notify();
                return true;
            } catch (err) {
                if (err instanceof ApiError && err.code === 409) {
                    const conflictDoc = extractConflictDocument(err);
                    snapshot = {
                        ...snapshot,
                        conflict: conflictDoc,
                        saveStatus: "conflict",
                        error: err.message || "版本冲突，无法恢复历史版本",
                    };
                    await persistDraftToStorage(
                        snapshot.title,
                        snapshot.body,
                        currentVersion,
                    );
                    notify();
                    return false;
                }

                snapshot = {
                    ...snapshot,
                    saveStatus: "error",
                    error: err instanceof Error
                        ? err.message
                        : "恢复历史版本失败",
                };
                notify();
                return false;
            }
        },

        async destroy(): Promise<void> {
            unsubscribeEvents?.();
            unsubscribeEvents = undefined;
            isDestroyed = true;
            if (autosaveTimer !== null) {
                clearTimeout(autosaveTimer);
                autosaveTimer = null;
            }
            listeners.clear();

            if (loadPromise !== null) {
                try {
                    await loadPromise;
                } catch {
                    // ignore load failure on destroy
                }
            }

            if (inFlightSavePromise !== null) {
                try {
                    await inFlightSavePromise;
                } catch {
                    // ignore
                }
            }

            if (
                !snapshot.document &&
                retainedPendingTasks.length > 0 &&
                documentId
            ) {
                options.restorePendingTasks?.(
                    documentId,
                    retainedPendingTasks.splice(0),
                );
            }

            if (
                snapshot.conflict !== null || snapshot.saveStatus === "conflict"
            ) {
                await persistDraftToStorage(
                    snapshot.title,
                    snapshot.body,
                    snapshot.draft?.version ?? 1,
                );
            } else if (snapshot.draft !== null) {
                await persistDraftToStorage(
                    snapshot.draft.title,
                    snapshot.draft.body,
                    snapshot.draft.version,
                );
            } else if (
                snapshot.saveStatus === "dirty" && (!isComposing || documentId)
            ) {
                try {
                    const saved = await executeSave("autosave");
                    if (!saved) {
                        await persistDraftToStorage(
                            snapshot.title,
                            snapshot.body,
                            snapshot.document?.version ?? 1,
                        );
                    }
                } catch (err) {
                    snapshot = {
                        ...snapshot,
                        error: err instanceof Error ? err.message : String(err),
                    };
                    await persistDraftToStorage(
                        snapshot.title,
                        snapshot.body,
                        snapshot.document?.version ?? 1,
                    );
                }
            }

            isDestroyed = true;
        },
    };

    return session;
}
