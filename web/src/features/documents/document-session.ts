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

const errText = (err: unknown, fallback: string) =>
    err instanceof Error && !(err instanceof TypeError) ? err.message : fallback;

const nullableTitle = (title: string) => (title.trim() ? title : null);

function parseDraft(
    value: unknown,
    expectedUserId: string,
    expectedDocumentId: string,
): DocumentLocalDraft | null {
    if (typeof value !== "object" || value === null) return null;
    const c = value as Record<string, unknown>;
    if (
        c.userId !== expectedUserId ||
        c.documentId !== expectedDocumentId ||
        typeof c.title !== "string" ||
        c.title.length > DOCUMENT_TITLE_MAX_LENGTH ||
        typeof c.body !== "string" ||
        c.body.length > DOCUMENT_BODY_MAX_LENGTH ||
        typeof c.version !== "number" ||
        !Number.isInteger(c.version) || c.version < 1 ||
        typeof c.updatedAt !== "number" ||
        !Number.isFinite(c.updatedAt) || c.updatedAt < 0
    ) {
        return null;
    }
    return {
        userId: expectedUserId,
        documentId: expectedDocumentId,
        title: c.title,
        body: c.body,
        version: c.version,
        updatedAt: c.updatedAt,
    };
}

function extractConflictDocument(err: unknown): DocumentDto | null {
    if (
        !(err instanceof ApiError) || err.code !== 409 ||
        !err.data || typeof err.data !== "object"
    ) return null;
    const current = (err.data as Record<string, unknown>).currentDocument;
    if (!current || typeof current !== "object") return null;
    const doc = current as Record<string, unknown>;
    return typeof doc.id === "string" && typeof doc.version === "number"
        ? current as DocumentDto
        : null;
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
    return unflipped.length === 0 && matching.length === 1
        ? matching[0].index
        : null;
}

function applyPendingTaskToggles(
    body: string,
    toggles: readonly PendingTaskToggle[],
): { body: string; changed: boolean } | null {
    let nextBody = body;
    let changed = false;
    for (const toggle of toggles) {
        const resolved = resolveTaskIndex(
            nextBody,
            toggle.index,
            toggle.checked,
            undefined,
            toggle.text,
        );
        if (resolved === null) return null;
        const updated = setTaskChecked(nextBody, resolved, toggle.checked);
        if (updated === null) return null;
        if (updated !== nextBody) {
            nextBody = updated;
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
    const docUrl = (suffix = "") =>
        `/api/documents/${encodeURIComponent(documentId)}${suffix}`;

    const request = options.request ?? api;
    const jsonRequest = <T>(url: string, method: string, body: unknown) =>
        request<T>(url, {
            method,
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(body),
        });
    const drafts = options.drafts ?? {
        read: (key: string) => getLocal<unknown>(key),
        write: (key: string, value: DocumentLocalDraft) => setLocal(key, value),
        delete: (key: string) => deleteLocal(key),
    };

    const cachedDocument = documentId
        ? options.cache?.getDocument(userId, documentId)
        : undefined;
    let verifiedWithServer = !documentId;
    let snapshot: DocumentSessionSnapshot = {
        loading: false,
        error: null,
        document: cachedDocument ?? null,
        title: cachedDocument?.title ?? "",
        body: cachedDocument?.body ?? "",
        saveStatus: "saved",
        conflict: null,
        draft: null,
        localDraftError: null,
    };

    const listeners = new Set<() => void>();
    const notify = () => {
        for (const listener of listeners) listener();
    };
    const update = (patch: Partial<DocumentSessionSnapshot>) => {
        snapshot = { ...snapshot, ...patch };
        notify();
    };

    let autosaveTimer: NodeJS.Timeout | number | null = null;
    let isComposing = false;
    let hasPendingAutosave = false;
    let loadPromise: Promise<void> | null = null;
    let inFlightSavePromise: Promise<boolean> | null = null;
    let isDestroyed = false;
    let isTrashed = false;
    let userEditedSinceLoad = false;
    let pendingRemoteVersion = 0;
    let remoteRefresh: Promise<void> | null = null;
    const retainedPendingTasks: PendingTaskToggle[] = [];
    let unsubscribeEvents: (() => void) | undefined;

    const clearAutosaveTimer = () => {
        if (autosaveTimer !== null) {
            clearTimeout(autosaveTimer);
            autosaveTimer = null;
        }
    };

    const awaitInFlightSave = async () => {
        while (inFlightSavePromise !== null) {
            const current = inFlightSavePromise;
            try {
                await current;
            } catch {
                // Prior save handled its own error.
            }
        }
    };

    const runExclusiveMutation = async <T>(
        fn: () => Promise<T>,
    ): Promise<T> => {
        while (inFlightSavePromise !== null) {
            await awaitInFlightSave();
        }
        const mutation = fn();
        const tracked: Promise<boolean> = mutation.then(
            () => true,
            () => false,
        );
        inFlightSavePromise = tracked;
        try {
            return await mutation;
        } finally {
            if (inFlightSavePromise === tracked) inFlightSavePromise = null;
        }
    };

    async function refreshRemote(): Promise<void> {
        if (isDestroyed || !snapshot.document) return;
        if (inFlightSavePromise) await awaitInFlightSave();
        if (
            isDestroyed || !snapshot.document ||
            pendingRemoteVersion <= snapshot.document.version
        ) {
            return;
        }
        if (remoteRefresh) return await remoteRefresh;
        remoteRefresh = (async () => {
            try {
                while (
                    !isDestroyed && snapshot.document &&
                    pendingRemoteVersion > snapshot.document.version
                ) {
                    if (inFlightSavePromise !== null) {
                        await awaitInFlightSave();
                        continue;
                    }
                    const requestedVersion = pendingRemoteVersion;
                    const current = await request<DocumentDto>(docUrl());
                    if (isDestroyed) return;
                    if (inFlightSavePromise !== null) {
                        await awaitInFlightSave();
                        continue;
                    }
                    if (current.locked) {
                        enterLockedState();
                        break;
                    }
                    if (current.version <= (snapshot.document?.version ?? 0)) {
                        break;
                    }
                    if (current.isLocked && !snapshot.document?.isLocked) {
                        void clearDraft();
                    }
                    if (snapshot.saveStatus === "saved" && !snapshot.draft) {
                        options.cache?.setDocument(userId, current);
                        update({
                            document: current,
                            title: current.title ?? "",
                            body: current.body,
                        });
                        options.onDocumentUpdated?.(current);
                    } else {
                        options.cache?.setDocument(userId, current);
                        update({
                            conflict: current,
                            saveStatus: "conflict",
                            error: "文档已在别处更新，请处理冲突",
                        });
                    }
                    if (
                        pendingRemoteVersion <= requestedVersion ||
                        snapshot.conflict
                    ) break;
                }
            } catch (error) {
                if (!isDestroyed) {
                    update({ error: errText(error, "同步文档失败") });
                }
            } finally {
                remoteRefresh = null;
            }
        })();
        await remoteRefresh;
    }

    function subscribeEvents(): void {
        if (!documentId || unsubscribeEvents || isDestroyed) return;
        unsubscribeEvents = options.events?.subscribe(documentId, (version) => {
            pendingRemoteVersion = Math.max(pendingRemoteVersion, version);
            void refreshRemote();
        });
    }

    function scheduleAutosave(): void {
        if (isDestroyed) return;
        clearAutosaveTimer();
        hasPendingAutosave = true;
        if (isComposing) return;
        autosaveTimer = setTimeout(() => {
            autosaveTimer = null;
            hasPendingAutosave = false;
            void save("autosave");
        }, AUTOSAVE_DEBOUNCE_MS);
    }

    async function runDraftStorage(op: () => Promise<void>): Promise<void> {
        if (!documentId) return;
        try {
            await op();
            if (snapshot.localDraftError !== null) {
                update({ localDraftError: null });
            }
        } catch (err) {
            update({
                localDraftError: err instanceof Error
                    ? err.message
                    : String(err),
            });
        }
    }

    const isLockedDocument = () => Boolean(snapshot.document?.isLocked);
    const isRedactedLocked = () => Boolean(snapshot.document?.locked);

    const persistDraft = (title: string, body: string, version: number) => {
        if (isLockedDocument()) {
            return Promise.resolve();
        }
        return runDraftStorage(() =>
            drafts.write(draftKey(), {
                userId,
                documentId,
                title,
                body,
                version,
                updatedAt: Date.now(),
            })
        );
    };

    const clearDraft = () => runDraftStorage(() => drafts.delete(draftKey()));

    const persistCurrentDraft = (version: number) =>
        persistDraft(snapshot.title, snapshot.body, version);

    function enterLockedState(message?: string): void {
        clearAutosaveTimer();
        hasPendingAutosave = false;
        userEditedSinceLoad = false;
        if (documentId) options.cache?.deleteDocument(userId, documentId);
        const prev = snapshot.document;
        const lockedDoc: DocumentDto | null = prev
            ? {
                ...prev,
                isLocked: true,
                locked: true,
                snippet: "",
                body: "",
            }
            : null;
        snapshot = {
            ...snapshot,
            loading: false,
            document: lockedDoc,
            body: "",
            saveStatus: "saved",
            conflict: null,
            draft: null,
            error: message ?? null,
        };
        void clearDraft();
        if (lockedDoc) options.onDocumentUpdated?.(lockedDoc);
        if (documentId) options.onSessionLocked?.(documentId);
        notify();
    }

    async function applyCleanDocument(doc: DocumentDto): Promise<void> {
        clearAutosaveTimer();
        hasPendingAutosave = false;
        options.cache?.setDocument(userId, doc);
        snapshot = {
            ...snapshot,
            document: doc,
            title: doc.title ?? "",
            body: doc.body,
            conflict: null,
            saveStatus: "saved",
            error: null,
            draft: null,
        };
        await clearDraft();
        options.onDocumentUpdated?.(doc);
        notify();
    }

    function syncDraftWithTasks(
        draft: DocumentLocalDraft,
        toggles: readonly PendingTaskToggle[],
    ): DocumentLocalDraft {
        const applied = applyPendingTaskToggles(draft.body, toggles);
        if (!applied?.changed) return draft;
        const next: DocumentLocalDraft = {
            ...draft,
            body: applied.body,
            updatedAt: Date.now(),
        };
        void persistDraft(next.title, next.body, next.version);
        return next;
    }

    function finishSaveWrite(
        updated: DocumentDto,
        savedTitle: string,
        savedBody: string,
        opts: { clearConflict?: boolean; skipClearDraft?: boolean } = {},
    ): Promise<void> | null {
        const hasNewEdits = snapshot.title !== savedTitle ||
            snapshot.body !== savedBody;
        const resetFields = opts.clearConflict
            ? { conflict: null, error: null }
            : {};
        if (hasNewEdits) {
            update({ document: updated, saveStatus: "dirty", ...resetFields });
            void persistCurrentDraft(updated.version);
            scheduleAutosave();
            return null;
        }
        snapshot = {
            ...snapshot,
            document: updated,
            saveStatus: "saved",
            draft: null,
            ...resetFields,
        };
        if (opts.skipClearDraft) {
            notify();
            return null;
        }
        return clearDraft();
    }

    async function executeSave(
        origin: "autosave" | "manual",
    ): Promise<boolean> {
        if (
            (!snapshot.document && documentId) ||
            snapshot.conflict !== null ||
            isRedactedLocked()
        ) {
            return false;
        }
        const savingTitle = snapshot.title;
        const savingBody = snapshot.body;
        const savingVersion = snapshot.document?.version ?? 1;
        update({ saveStatus: "saving", error: null });

        try {
            const creating = !documentId;
            const updated = await jsonRequest<DocumentDto>(
                creating ? "/api/documents" : docUrl(),
                creating ? "POST" : "PATCH",
                creating
                    ? {
                        title: nullableTitle(savingTitle),
                        body: savingBody,
                        ...(options.target?.kind
                            ? { kind: options.target.kind }
                            : {}),
                        notebookId: options.target?.notebookId ?? null,
                        isHomeFixed: options.target?.isHomeFixed ?? false,
                    }
                    : {
                        version: savingVersion,
                        title: nullableTitle(savingTitle),
                        body: savingBody,
                        origin,
                    },
            );
            options.selfEcho?.record(userId, updated.id, updated.version);
            options.cache?.setDocument(userId, updated);
            verifiedWithServer = true;
            if (creating) {
                documentId = updated.id;
                if (!isDestroyed) subscribeEvents();
            }
            const cleanup = finishSaveWrite(updated, savingTitle, savingBody, {
                skipClearDraft: creating,
            });
            if (cleanup) {
                await cleanup;
                notify();
            }
            if (creating) options.onCreated?.(updated.id);
            options.onDocumentUpdated?.(updated);
            return true;
        } catch (err) {
            if (documentId && err instanceof ApiError && err.code === 423) {
                enterLockedState();
                return false;
            }
            if (documentId && err instanceof ApiError && err.code === 409) {
                snapshot = {
                    ...snapshot,
                    conflict: extractConflictDocument(err),
                    saveStatus: "conflict",
                    error: err.message || "文档存在版本冲突",
                    draft: {
                        userId,
                        documentId,
                        title: snapshot.title,
                        body: snapshot.body,
                        version: savingVersion,
                        updatedAt: Date.now(),
                    },
                };
                await persistCurrentDraft(savingVersion);
                notify();
                return false;
            }
            snapshot = {
                ...snapshot,
                saveStatus: "error",
                error: errText(err, "保存文档失败"),
            };
            await persistCurrentDraft(savingVersion);
            notify();
            return false;
        }
    }

    async function save(
        origin: "autosave" | "manual" = "autosave",
    ): Promise<boolean> {
        clearAutosaveTimer();
        hasPendingAutosave = false;

        if (inFlightSavePromise !== null) {
            await awaitInFlightSave();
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
        if (snapshot.saveStatus === "conflict" || snapshot.conflict !== null) {
            return false;
        }
        if (snapshot.saveStatus === "error" && origin === "autosave") {
            return false;
        }
        if (origin === "autosave" && snapshot.saveStatus === "saved") {
            return true;
        }

        const runPromise = executeSave(origin);
        inFlightSavePromise = runPromise;
        try {
            return await runPromise;
        } finally {
            if (inFlightSavePromise === runPromise) inFlightSavePromise = null;
        }
    }

    const session: DocumentSession = {
        getSnapshot: () => snapshot,

        subscribe(listener: () => void): () => void {
            listeners.add(listener);
            return () => {
                listeners.delete(listener);
            };
        },

        async load(loadOptions?: { force?: boolean }): Promise<void> {
            if (!documentId) return;
            subscribeEvents();
            const force = Boolean(loadOptions?.force);
            if (!force && snapshot.document !== null && verifiedWithServer) {
                return;
            }
            if (loadPromise !== null) return await loadPromise;

            const hadCachedDoc = !force && snapshot.document !== null;
            const cachedVersion = snapshot.document?.version ?? 0;
            if (!hadCachedDoc && !snapshot.document) {
                update({ loading: true, error: null });
            }

            loadPromise = (async () => {
                try {
                    const takeTasks = async () => {
                        const taken = options.takePendingTasks
                            ? await options.takePendingTasks(documentId)
                            : [];
                        if (taken.length > 0) {
                            retainedPendingTasks.push(...taken);
                        }
                    };
                    await takeTasks();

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

                    const serverDoc = await request<DocumentDto>(docUrl());
                    verifiedWithServer = true;
                    options.cache?.setDocument(userId, serverDoc);
                    if (serverDoc.isLocked) {
                        await clearDraft();
                    }
                    const parsed = serverDoc.isLocked
                        ? null
                        : parseDraft(draftRaw, userId, documentId);
                    let offerDraft: DocumentLocalDraft | null = null;
                    if (
                        parsed !== null &&
                        (parsed.title !== serverDoc.title ||
                            parsed.body !== serverDoc.body)
                    ) {
                        offerDraft = parsed;
                    } else if (!serverDoc.isLocked) {
                        // Clean up identical, invalid, or corrupt draft storage entry.
                        await clearDraft();
                    }

                    await takeTasks();
                    const pendingTasks = retainedPendingTasks.splice(0);

                    const lockStateChanged =
                        Boolean(snapshot.document?.isLocked) !==
                            Boolean(serverDoc.isLocked) ||
                        Boolean(snapshot.document?.locked) !==
                            Boolean(serverDoc.locked);
                    if (
                        hadCachedDoc &&
                        !lockStateChanged &&
                        serverDoc.version === cachedVersion &&
                        pendingTasks.length === 0 &&
                        offerDraft === snapshot.draft &&
                        snapshot.error === null
                    ) {
                        return;
                    }

                    if (
                        hadCachedDoc &&
                        serverDoc.version > cachedVersion &&
                        (userEditedSinceLoad ||
                            snapshot.saveStatus !== "saved" ||
                            snapshot.draft !== null)
                    ) {
                        snapshot = {
                            ...snapshot,
                            conflict: serverDoc,
                            saveStatus: "conflict",
                            error: "文档已在别处更新，请处理冲突",
                            draft: offerDraft ?? snapshot.draft,
                        };
                        notify();
                        return;
                    }

                    snapshot = {
                        ...snapshot,
                        document: serverDoc,
                        title: userEditedSinceLoad && !serverDoc.locked && !force
                            ? snapshot.title
                            : serverDoc.title ?? "",
                        body: serverDoc.locked
                            ? ""
                            : (userEditedSinceLoad && !force
                                ? snapshot.body
                                : serverDoc.body),
                        loading: false,
                        error: null,
                        saveStatus: userEditedSinceLoad && !serverDoc.locked &&
                                !force
                            ? "dirty"
                            : "saved",
                        draft: offerDraft,
                    };
                    if (force || serverDoc.locked) {
                        userEditedSinceLoad = false;
                    }

                    if (pendingTasks.length > 0 && !serverDoc.locked) {
                        const appliedServer = applyPendingTaskToggles(
                            snapshot.body,
                            pendingTasks,
                        );
                        if (appliedServer === null) {
                            snapshot = {
                                ...snapshot,
                                error: "文档已在别处更新",
                            };
                            options.onTaskConflict?.(serverDoc);
                        } else if (offerDraft !== null) {
                            const nextDraft = syncDraftWithTasks(
                                offerDraft,
                                pendingTasks,
                            );
                            if (
                                appliedServer.changed ||
                                nextDraft !== offerDraft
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
                                    draft: nextDraft,
                                };
                            }
                        } else if (appliedServer.changed) {
                            userEditedSinceLoad = true;
                            snapshot = {
                                ...snapshot,
                                body: appliedServer.body,
                                saveStatus: "dirty",
                            };
                            void persistCurrentDraft(serverDoc.version);
                            if (!isDestroyed) scheduleAutosave();
                        }
                    }

                    options.onDocumentUpdated?.(serverDoc);
                    notify();
                    void refreshRemote();
                } catch (err) {
                    if (err instanceof ApiError && err.code === 404) {
                        options.cache?.deleteDocument(userId, documentId);
                    }
                    update({
                        loading: false,
                        error: errText(err, "加载文档失败"),
                    });
                    throw err;
                } finally {
                    loadPromise = null;
                }
            })();

            return await loadPromise;
        },

        edit(change: { title?: string; body?: string }): void {
            if (isDestroyed || isRedactedLocked()) return;
            const nextTitle = change.title ?? snapshot.title;
            const nextBody = change.body ?? snapshot.body;
            if (nextTitle === snapshot.title && nextBody === snapshot.body) {
                return;
            }

            userEditedSinceLoad = true;
            const inConflict = snapshot.conflict !== null;
            const saveStatus: DocumentSessionSnapshot["saveStatus"] = inConflict
                ? "conflict"
                : !documentId && !inFlightSavePromise && !nextTitle.trim() &&
                        !nextBody.trim()
                ? "saved"
                : !documentId && snapshot.saveStatus === "error"
                ? "error"
                : "dirty";

            update({ title: nextTitle, body: nextBody, saveStatus });

            void persistCurrentDraft(
                snapshot.conflict
                    ? (snapshot.draft?.version ?? 1)
                    : (snapshot.document?.version ?? 1),
            );

            if (!inConflict && snapshot.saveStatus === "dirty") {
                scheduleAutosave();
            } else if (snapshot.saveStatus === "saved") {
                clearAutosaveTimer();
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
                isDestroyed || snapshot.loading ||
                (Boolean(documentId) && !snapshot.document)
            ) return false;
            const resolved = resolveTaskIndex(
                snapshot.body,
                index,
                checked,
                sourceBody,
                expectedText,
            );
            if (resolved === null) return false;
            const targetText = taskRowText(snapshot.body, resolved);
            const nextBody = setTaskChecked(snapshot.body, resolved, checked);
            if (nextBody === null) return false;

            if (snapshot.draft !== null && snapshot.conflict === null) {
                const nextDraft = targetText !== null
                    ? syncDraftWithTasks(snapshot.draft, [{
                        index: resolved,
                        text: targetText,
                        checked,
                    }])
                    : snapshot.draft;
                if (
                    nextBody !== snapshot.body || nextDraft !== snapshot.draft
                ) {
                    if (nextBody !== snapshot.body) userEditedSinceLoad = true;
                    update({
                        body: nextBody,
                        saveStatus: nextBody !== snapshot.body
                            ? "dirty"
                            : snapshot.saveStatus,
                        draft: nextDraft,
                    });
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
                clearAutosaveTimer();
            } else if (hasPendingAutosave && snapshot.saveStatus === "dirty") {
                scheduleAutosave();
            }
        },

        save,

        async updatePresentation(change): Promise<boolean> {
            if (!await save("autosave")) return false;
            return await runExclusiveMutation(async () => {
                if (
                    isDestroyed || !snapshot.document ||
                    snapshot.conflict !== null ||
                    snapshot.saveStatus === "conflict"
                ) return false;
                const version = snapshot.document.version;
                try {
                    const updated = await jsonRequest<DocumentDto>(
                        docUrl(),
                        "PATCH",
                        { version, ...change },
                    );
                    options.selfEcho?.record(userId, updated.id, updated.version);
                    options.cache?.setDocument(userId, updated);
                    update({ document: updated });
                    options.onDocumentUpdated?.(updated);
                    return true;
                } catch (error) {
                    if (error instanceof ApiError && error.code === 423) {
                        enterLockedState();
                        return false;
                    }
                    const conflict = extractConflictDocument(error);
                    if (conflict !== null) {
                        snapshot = {
                            ...snapshot,
                            conflict,
                            saveStatus: "conflict",
                            error: errText(error, "更新文档失败"),
                            draft: {
                                userId,
                                documentId,
                                title: snapshot.title,
                                body: snapshot.body,
                                version,
                                updatedAt: Date.now(),
                            },
                        };
                        await persistCurrentDraft(version);
                        notify();
                    } else {
                        update({ error: errText(error, "更新文档失败") });
                    }
                    return false;
                }
            });
        },

        applyDraft(): void {
            const draft = snapshot.draft;
            if (!draft) return;
            userEditedSinceLoad = true;
            const isStale = snapshot.document !== null &&
                draft.version < snapshot.document.version;

            if (isStale && snapshot.document) {
                // Stale draft (version < serverVersion) must enter explicit conflict without autosaving.
                update({
                    title: draft.title,
                    body: draft.body,
                    draft: null,
                    conflict: snapshot.document,
                    saveStatus: "conflict",
                    error: "本地草稿与云端版本不一致，请选择如何解决冲突",
                });
                void persistDraft(draft.title, draft.body, draft.version);
            } else {
                update({
                    title: draft.title,
                    body: draft.body,
                    draft: null,
                    conflict: null,
                    saveStatus: "dirty",
                });
                void persistDraft(
                    draft.title,
                    draft.body,
                    snapshot.document?.version ?? draft.version,
                );
                scheduleAutosave();
            }
        },

        async discardDraft(): Promise<void> {
            snapshot = { ...snapshot, draft: null };
            if (snapshot.saveStatus === "dirty") {
                await persistCurrentDraft(snapshot.document?.version ?? 1);
                scheduleAutosave();
            } else {
                await clearDraft();
            }
            notify();
        },

        async resolveConflict(
            choice: "server" | "local" | "new",
        ): Promise<string | null> {
            if (choice === "server") {
                const serverDoc = snapshot.conflict ?? snapshot.document;
                if (!serverDoc) return null;
                await applyCleanDocument(serverDoc);
                return serverDoc.id;
            }

            if (choice === "local") {
                const waited = inFlightSavePromise !== null;
                return await runExclusiveMutation(async () => {
                    if (waited && snapshot.conflict === null) return null;
                    const conflictDoc = snapshot.conflict ?? snapshot.document;
                    if (!conflictDoc) return null;
                    const resolvingTitle = snapshot.title;
                    const resolvingBody = snapshot.body;
                    update({ saveStatus: "saving", error: null });

                    try {
                        const updated = await jsonRequest<DocumentDto>(
                            docUrl(),
                            "PATCH",
                            {
                                version: conflictDoc.version,
                                title: nullableTitle(resolvingTitle),
                                body: resolvingBody,
                                origin: "conflict_resolution",
                            },
                        );
                        options.selfEcho?.record(
                            userId,
                            updated.id,
                            updated.version,
                        );
                        options.cache?.setDocument(userId, updated);
                        const cleanup = finishSaveWrite(
                            updated,
                            resolvingTitle,
                            resolvingBody,
                            { clearConflict: true },
                        );
                        if (cleanup) {
                            await cleanup;
                            notify();
                        }
                        options.onDocumentUpdated?.(updated);
                        return updated.id;
                    } catch (err) {
                        const nextConflict = extractConflictDocument(err);
                        snapshot = {
                            ...snapshot,
                            ...(nextConflict ? { conflict: nextConflict } : {}),
                            saveStatus: nextConflict ||
                                    snapshot.conflict !== null
                                ? "conflict"
                                : "error",
                            error: errText(err, "解决冲突失败"),
                        };
                        await persistCurrentDraft(
                            snapshot.document?.version ?? conflictDoc.version,
                        );
                        notify();
                        return null;
                    }
                });
            }

            if (choice === "new") {
                const waited = inFlightSavePromise !== null;
                return await runExclusiveMutation(async () => {
                    if (waited && snapshot.conflict === null) return null;
                    const resolvingTitle = snapshot.title;
                    const resolvingBody = snapshot.body;
                    update({ saveStatus: "saving", error: null });

                    try {
                        const created = await jsonRequest<DocumentDto>(
                            "/api/documents",
                            "POST",
                            {
                                title: nullableTitle(resolvingTitle),
                                body: resolvingBody,
                                notebookId: snapshot.document?.notebookId ??
                                    null,
                            },
                        );
                        options.selfEcho?.record(
                            userId,
                            created.id,
                            created.version,
                        );
                        options.cache?.setDocument(userId, created);
                        const hasNewEdits = snapshot.title !== resolvingTitle ||
                            snapshot.body !== resolvingBody;
                        if (hasNewEdits) {
                            const draftVersion = snapshot.draft?.version ??
                                snapshot.document?.version ??
                                snapshot.conflict?.version ?? 1;
                            if (snapshot.conflict !== null) {
                                snapshot = {
                                    ...snapshot,
                                    saveStatus: "conflict",
                                    error: null,
                                    draft: {
                                        userId,
                                        documentId,
                                        title: snapshot.title,
                                        body: snapshot.body,
                                        version: draftVersion,
                                        updatedAt: Date.now(),
                                    },
                                };
                                await persistCurrentDraft(draftVersion);
                                notify();
                            } else {
                                update({ saveStatus: "dirty", error: null });
                                await persistCurrentDraft(draftVersion);
                                scheduleAutosave();
                            }
                        } else {
                            await clearDraft();
                            const currentDoc = snapshot.conflict ??
                                snapshot.document;
                            update({
                                document: currentDoc,
                                title: currentDoc?.title ?? snapshot.title,
                                body: currentDoc?.body ?? snapshot.body,
                                conflict: null,
                                saveStatus: "saved",
                                error: null,
                                draft: null,
                            });
                            if (currentDoc) {
                                options.onDocumentUpdated?.(currentDoc);
                            }
                        }
                        return created.id;
                    } catch (err) {
                        snapshot = {
                            ...snapshot,
                            saveStatus: snapshot.conflict !== null
                                ? "conflict"
                                : "error",
                            error: errText(err, "创建新文档失败"),
                        };
                        await persistCurrentDraft(
                            snapshot.document?.version ??
                                snapshot.conflict?.version ?? 1,
                        );
                        notify();
                        return null;
                    }
                });
            }

            return null;
        },

        async listVersions(): Promise<DocumentVersionDto[]> {
            if (snapshot.saveStatus === "dirty") await save("manual");
            else await awaitInFlightSave();
            const versions = await request<DocumentVersionDto[]>(
                docUrl("/versions"),
            );
            return [...versions].sort((a, b) => b.version - a.version);
        },

        async restoreVersion(targetVersion: number): Promise<boolean> {
            if (
                !snapshot.document ||
                snapshot.saveStatus === "conflict" ||
                snapshot.conflict !== null
            ) return false;

            await awaitInFlightSave();
            const currentDoc = snapshot.document;
            if (!currentDoc) return false;

            const isContentDirty = snapshot.saveStatus === "dirty" ||
                snapshot.body !== currentDoc.body ||
                snapshot.title !== (currentDoc.title ?? "");
            if (isContentDirty && !await save("manual")) return false;

            return await runExclusiveMutation(async () => {
                clearAutosaveTimer();
                hasPendingAutosave = false;
                const latestDoc = snapshot.document;
                if (
                    isDestroyed || !latestDoc ||
                    snapshot.conflict !== null ||
                    snapshot.saveStatus === "conflict"
                ) return false;

                const currentVersion = latestDoc.version;
                update({ saveStatus: "saving" });

                try {
                    const restored = await jsonRequest<DocumentDto>(
                        docUrl(`/versions/${targetVersion}/restore`),
                        "POST",
                        { version: currentVersion },
                    );
                    options.selfEcho?.record(
                        userId,
                        restored.id,
                        restored.version,
                    );
                    await applyCleanDocument(restored);
                    return true;
                } catch (err) {
                    if (err instanceof ApiError && err.code === 423) {
                        enterLockedState();
                        return false;
                    }
                    if (err instanceof ApiError && err.code === 409) {
                        snapshot = {
                            ...snapshot,
                            conflict: extractConflictDocument(err),
                            saveStatus: "conflict",
                            error: err.message || "存在版本冲突，无法恢复",
                        };
                        await persistCurrentDraft(currentVersion);
                        notify();
                        return false;
                    }
                    update({
                        saveStatus: "error",
                        error: errText(err, "恢复失败"),
                    });
                    return false;
                }
            });
        },

        async trash(): Promise<boolean> {
            if (!documentId || isDestroyed || isTrashed) return false;
            clearAutosaveTimer();
            hasPendingAutosave = false;
            return await runExclusiveMutation(async () => {
                if (!documentId || isDestroyed || isTrashed) return false;
                clearAutosaveTimer();
                hasPendingAutosave = false;
                try {
                    const latest = await request<DocumentDto>(docUrl());
                    await request<null>(
                        docUrl(`?version=${latest.version}`),
                        { method: "DELETE" },
                    );
                    isTrashed = true;
                    options.cache?.deleteDocument(userId, documentId);
                    unsubscribeEvents?.();
                    unsubscribeEvents = undefined;
                    clearAutosaveTimer();
                    hasPendingAutosave = false;
                    await clearDraft();
                    update({
                        saveStatus: "saved",
                        draft: null,
                        conflict: null,
                        error: null,
                    });
                    return true;
                } catch (err) {
                    if (snapshot.saveStatus === "dirty" && !isDestroyed) {
                        scheduleAutosave();
                    }
                    throw err;
                }
            });
        },

        async destroy(): Promise<void> {
            unsubscribeEvents?.();
            unsubscribeEvents = undefined;
            isDestroyed = true;
            clearAutosaveTimer();
            listeners.clear();
            if (isTrashed) return;

            if (loadPromise !== null) {
                try {
                    await loadPromise;
                } catch { /* ignore load failure on destroy */ }
            }
            await awaitInFlightSave();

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
                await persistCurrentDraft(snapshot.draft?.version ?? 1);
            } else if (snapshot.draft !== null) {
                await persistDraft(
                    snapshot.draft.title,
                    snapshot.draft.body,
                    snapshot.draft.version,
                );
            } else if (
                snapshot.saveStatus === "dirty" && (!isComposing || documentId)
            ) {
                try {
                    if (!await executeSave("autosave")) {
                        await persistCurrentDraft(
                            snapshot.document?.version ?? 1,
                        );
                    }
                } catch (err) {
                    snapshot = {
                        ...snapshot,
                        error: err instanceof Error ? err.message : String(err),
                    };
                    await persistCurrentDraft(snapshot.document?.version ?? 1);
                }
            }
            isDestroyed = true;
        },
    };

    return session;
}
