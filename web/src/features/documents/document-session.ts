import {
    DOCUMENT_BODY_MAX_LENGTH,
    DOCUMENT_TITLE_MAX_LENGTH,
    type DocumentDto,
    type DocumentVersionDto,
} from "@shared/documents.ts";
import { api, ApiError } from "../../lib/api.ts";
import {
    deleteLocal,
    getLocal,
    mutateLocal,
    setLocal,
} from "../../lib/local.ts";
import { documentWriteIssue } from "@shared/document-size.ts";
import {
    captureDocumentWrite,
    isDocumentReadOnly,
} from "./document-readonly.ts";
import {
    readDocumentReceipt,
    submitDocumentOperation,
} from "./document-operations.ts";
import {
    combineBranches,
    draftBranches,
    draftChanged,
    markDraft,
    holdDocumentVisit,
    newDraftKey,
    sameRevision,
    watchDraftAccount,
} from "./local-drafts.ts";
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
import { createRandomId } from "@/lib/random-id.ts";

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
        source: c.source === "ai" || c.source === "mixed" ? c.source : "manual",
        ...(typeof c.reviewFingerprint === "string"
            ? { reviewFingerprint: c.reviewFingerprint }
            : {}),
        ...(typeof c.writer === "string" ? { writer: c.writer } : {}),
        ...(typeof c.revision === "number" ? { revision: c.revision } : {}),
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
    const resumed =
        !documentId && options.resumeDraft?.userId === userId
            ? options.resumeDraft
            : undefined;
    let draftId = resumed?.draftId ?? createRandomId();
    let persistedDraftId = resumed?.draftId;
    let writer = createRandomId();
    const formalKey = (id: string) => `text:document:draft:${userId}:${id}`;
    const draftKey = () =>
        documentId ? formalKey(documentId) : newDraftKey(userId, draftId);
    let source = resumed?.source;
    let reviewFingerprint = resumed?.reviewFingerprint;
    let lastManual = 0,
        lastAi = 0;
    let permissionEpoch = 0;
    const canEdit = () =>
        !revoked &&
        !isDestroyed &&
        !snapshot.accessSuspended &&
        !isTrashed &&
        !isRedactedLocked() &&
        (!documentId || !isDocumentReadOnly(userId, documentId));
    const docUrl = (suffix = "") =>
        `/api/documents/${encodeURIComponent(documentId)}${suffix}`;

    const transport: typeof api = options.request ?? api;
    const request: typeof api = (path, init) =>
        transport(path, { ...init, expectedUserId: userId });
    const jsonRequest = <T>(url: string, method: string, body: unknown) =>
        request<T>(url, {
            method,
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(body),
        });
    const drafts = options.drafts ?? {
        mutate: mutateLocal<DocumentLocalDraft>,
        read: (key: string) => getLocal<unknown>(key),
        write: (key: string, value: DocumentLocalDraft) => setLocal(key, value),
        delete: (key: string) => deleteLocal(key),
    };

    // A previous visit's DTO is not proof that access is still granted.
    let verifiedWithServer = !documentId;
    let snapshot: DocumentSessionSnapshot = {
        loading: false,
        error: null,
        document: null,
        title: resumed?.title ?? "",
        body: resumed?.body ?? "",
        editorEpoch: 0,
        revision: resumed?.revision ?? 0,
        saveStatus: resumed ? "dirty" : "saved",
        conflict: null,
        draft: null,
        localDraftError: null,
    };

    const listeners = new Set<() => void>();
    const notify = () => {
        if (!isDestroyed)
            markDraft(
                listeners,
                userId,
                documentId || draftKey(),
                snapshot.saveStatus !== "saved" || !!snapshot.draft,
            );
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
    let relockInProgress = false;
    let passwordRequest: Promise<unknown> | null = null;
    let inFlightSavePromise: Promise<boolean> | null = null;
    let isDestroyed = false;
    let isTrashed = false;
    let revoked = false;
    let unwatch: (() => void) | undefined;
    let visit: ReturnType<typeof holdDocumentVisit>;
    function revoke(mode: "account" | "suspend" | "missing" = "account") {
        if (revoked) return;
        revoked = mode === "account";
        const reloading = mode === "suspend";
        verifiedWithServer = false;
        source = undefined;
        reviewFingerprint = undefined;
        offered = null;
        frozen = undefined;
        permissionEpoch++;
        loadPromise = null;
        remoteRefresh = null;
        userEditedSinceLoad = false;
        isComposing = false;
        hasPendingAutosave = false;
        clearAutosaveTimer();
        if (revoked) {
            unsubscribeEvents?.();
            visit?.release();
        }
        if (documentId) options.cache?.deleteDocument(userId, documentId);
        retainedPendingTasks.length = 0;
        update({
            loading: reloading,
            accessSuspended: true,
            restrictionPending: reloading,
            document: null,
            draft: null,
            conflict: null,
            body: "",
            title: "",
            rejectedInput: undefined,
            editorEpoch: snapshot.editorEpoch + 1,
            saveStatus: "saved",
            error: reloading ? null : "文档访问已失效",
        });
        if (documentId) options.onSessionLocked?.(documentId);
    }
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

    function matchesHistory(
        plan: { documentId: string; version: number },
        revision: number,
    ) {
        const doc = snapshot.document;
        return (
            canEdit() &&
            doc?.id === plan.documentId &&
            doc.version === plan.version &&
            snapshot.revision === revision &&
            snapshot.saveStatus === "saved" &&
            !snapshot.conflict &&
            snapshot.body === doc.body &&
            snapshot.title === (doc.title ?? "")
        );
    }

    async function readHistory<T>(
        suffix: string,
        body?: { version: number; fingerprint?: string },
    ): Promise<T> {
        const epoch = permissionEpoch;
        const url = docUrl(`/versions${suffix}`);
        try {
            const result = body
                ? await jsonRequest<T>(url, "POST", body)
                : await request<T>(url);
            if (isDestroyed || epoch !== permissionEpoch)
                throw new Error("文档访问已失效");
            return result;
        } catch (err) {
            if (!isDestroyed && epoch === permissionEpoch) {
                // A missing individual snapshot can mean it was cleaned elsewhere.
                if (
                    err instanceof ApiError &&
                    err.code === 404 &&
                    suffix &&
                    (err.data as { reason?: string } | undefined)?.reason ===
                        "version_missing"
                ) {
                    options.cache?.deleteDocument(userId, documentId);
                } else accessLost(err);
            }
            throw err;
        }
    }

    function adoptRemote(current: DocumentDto) {
        options.cache?.setDocument(userId, current);
        update({
            document: current,
            editorEpoch: snapshot.editorEpoch + 1,
            title: current.title ?? "",
            body: current.body,
        });
        options.onDocumentUpdated?.(current);
    }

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
        const initialEpoch = permissionEpoch;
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
                    const epoch = permissionEpoch;
                    const current = await request<DocumentDto>(docUrl());
                    if (isDestroyed || permissionEpoch !== epoch) return;
                    if (inFlightSavePromise !== null) {
                        await awaitInFlightSave();
                        continue;
                    }
                    if (current.version < (snapshot.document?.version ?? 0)) break;
                    if (current.locked) {
                        enterLockedState();
                        break;
                    }
                    if (current.version <= (snapshot.document?.version ?? 0)) {
                        break;
                    }
                    if (current.isLocked && !snapshot.document?.isLocked) {
                        void runDraftStorage(() => drafts.delete(draftKey()));
                    }
                    if (snapshot.saveStatus === "saved" && !snapshot.draft) {
                        adoptRemote(current);
                    } else {
                        options.cache?.setDocument(userId, current);
                        const pending =
                            snapshot.draft && !snapshot.conflict
                                ? snapshot.draft
                                : null;
                        if (pending) {
                            source = pending.source;
                            reviewFingerprint = pending.reviewFingerprint;
                        }
                        update({
                            ...(pending
                                ? {
                                      title: pending.title,
                                      body: pending.body,
                                      draft: null,
                                      editorEpoch: snapshot.editorEpoch + 1,
                                      revision: snapshot.revision + 1,
                                  }
                                : {}),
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
                if (!isDestroyed && initialEpoch === permissionEpoch) {
                    if (!accessLost(error))
                        update({ error: errText(error, "同步文档失败") });
                }
            } finally {
                if (initialEpoch === permissionEpoch) remoteRefresh = null;
            }
        })();
        await remoteRefresh;
    }

    let lastRestriction = 0;
    function receiveUpdate(version: number, restricted = false) {
        if (isDestroyed || revoked) return;
        pendingRemoteVersion = Math.max(pendingRemoteVersion, version);
        if (restricted) {
            if (version <= lastRestriction || version <= (snapshot.document?.version ?? 0)) return;
            // Record the revocation before dropping the document: SSE and the
            // mutation receipt can arrive in either order while the GET waits.
            lastRestriction = version;
            revoke("suspend");
            const key = draftKey();
            void runDraftStorage(() => drafts.delete(key));
            reloadAfterRevocation();
            return;
        }
        void refreshRemote();
    }

    function subscribeEvents(): void {
        if (!options.events || !documentId || unsubscribeEvents || isDestroyed) return;
        const unsubscribeDoc = options.events.subscribe(documentId, receiveUpdate);
        const unregister = options.events.registerLockParticipant?.(documentId, {
            async prepare() {
                const { revision } = snapshot;
                const epoch = permissionEpoch;
                const verify = () => {
                    if (
                        isDestroyed || revoked || epoch !== permissionEpoch ||
                        !verifiedWithServer || !snapshot.document || isLockedDocument() ||
                        revision !== snapshot.revision || isComposing || inFlightSavePromise ||
                        snapshot.saveStatus !== "saved" || snapshot.draft || snapshot.conflict ||
                        snapshot.rejectedInput
                    ) throw new Error("文档已变化，请保存后重新锁定");
                    return snapshot.document.version;
                };
                if (!await session.prepareReadOnly()) throw new Error("文档尚未保存，请先保存再锁定");
                const version = verify();
                return () => {
                    if (verify() !== version) throw new Error("文档已变化，请重新确认锁定");
                    return version;
                };
            },
            unlocked(version) {
                session.receiveLockReceipt({ id: documentId, version, isLocked: false });
            },
        });
        const unsubscribeLock = options.events.subscribeLock((event) => {
            if (isDestroyed || revoked || (event.documentId && event.documentId !== documentId)) return;
            if (isLockedDocument() && !isRedactedLocked()) {
                enterLockedState();
            } else if (loadPromise && (!snapshot.document || isRedactedLocked())) {
                // Before the first response we do not know whether the document
                // is private. Ignore that response, but do not delete a public draft.
                permissionEpoch++;
                loadPromise = null;
                reloadAfterRevocation();
            }
        });
        unsubscribeEvents = () => {
            unsubscribeDoc();
            unregister?.();
            unsubscribeLock();
        };
    }

    function reloadAfterRevocation() {
        void session.load({ force: true }).catch(() => {
            // load() exposes the failure without restoring stale content.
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

    const isLockedDocument = () =>
        Boolean(snapshot.document?.isLocked || snapshot.conflict?.isLocked);
    const isRedactedLocked = () => Boolean(snapshot.document?.locked);

    const draftValue = (
        title: string,
        body: string,
        version: number,
    ): DocumentLocalDraft => ({
        userId,
        documentId,
        title,
        body,
        version,
        writer,
        source,
        ...(reviewFingerprint ? { reviewFingerprint } : {}),
        revision: snapshot.revision,
        updatedAt: Date.now(),
        ...(!documentId
            ? {
                  draftId,
                  target: options.target ?? {
                      notebookId: null,
                      isHomeFixed: false,
                  },
              }
            : {}),
    });
    const owns = (item: DocumentLocalDraft) =>
        item.writer === writer || (!!resumed && sameRevision(item, resumed));
    type Frozen = NonNullable<DocumentLocalDraft["operation"]>;
    function newOperation(
        row: DocumentLocalDraft,
        target: DocumentLocalDraft["target"],
    ): Frozen {
        return {
            kind: row.documentId ? "copy" : "create",
            revision: row.revision!,
            writer: row.writer,
            input: {
                ...target,
                title: nullableTitle(row.title),
                body: row.body,
                source: row.source ?? "manual",
                // A second window may freeze and consume the row before
                // the original window sees its operation.
                requestId: row.draftId ?? createRandomId(),
                ...(row.documentId ? { copyFromId: row.documentId } : {}),
            },
        };
    }
    let frozen = resumed?.operation;
    let offered: DocumentLocalDraft | null = null;
    const ownsFormal = (item: DocumentLocalDraft) =>
        item.writer === writer || (!!offered && sameRevision(item, offered));
    function formalBranches(current?: DocumentLocalDraft) {
        return draftBranches(current).filter((item) =>
            parseDraft(item, userId, documentId),
        );
    }
    const persistDraft = (title: string, body: string, version: number) => {
        if (
            revoked ||
            isLockedDocument() ||
            isTrashed ||
            (documentId && !snapshot.document)
        )
            return Promise.resolve();
        const row = draftValue(title, body, version);
        const key = draftKey();
        return runDraftStorage(async () => {
            await drafts.mutate(key, (current) => {
                if (row.documentId) {
                    const rows = formalBranches(current);
                    row.operation = rows.find(ownsFormal)?.operation;
                    if (
                        frozen &&
                        row.operation?.input.requestId !==
                            frozen.input.requestId
                    ) {
                        throw new Error(
                            "另存操作已在其他窗口处理，请核对结果或复制当前输入",
                        );
                    }
                    return {
                        value: combineBranches([
                            row,
                            ...rows.filter((item) => !ownsFormal(item)),
                        ]),
                    };
                }
                if (!current && (persistedDraftId === row.draftId || frozen)) {
                    // Keep offline edits discoverable, but never give a consumed
                    // or discarded creation permission to POST again.
                    return {
                        value: {
                            ...row,
                            operation: {
                                ...(frozen ?? newOperation(row, row.target)),
                                receiptOnly: true,
                            },
                        },
                    };
                }
                if (
                    frozen &&
                    current?.operation?.input.requestId !== frozen.input.requestId
                ) {
                    throw new Error("本机草稿已在其他窗口处理，请复制当前内容");
                }
                const others = draftBranches(current).filter(
                    (item) => !owns(item),
                );
                return {
                    value: combineBranches(
                        [row, ...others],
                        current?.operation,
                    ),
                };
            });
            if (!row.documentId) {
                if (draftId === row.draftId) persistedDraftId = draftId;
                draftChanged();
            }
        });
    };
    const clearDraft = () => {
        const key = draftKey();
        if (documentId) {
            if (isTrashed || isLockedDocument()) {
                offered = null;
                frozen = undefined;
                return runDraftStorage(() => drafts.delete(key));
            }
            return runDraftStorage(() =>
                drafts.mutate(key, (current) => ({
                    value: combineBranches(
                        formalBranches(current).filter(
                            (item) => !ownsFormal(item),
                        ),
                    ),
                })),
            );
        }
        return runDraftStorage(async () => {
            await drafts.mutate(key, (row) => ({
                value: combineBranches(
                    draftBranches(row).filter((item) => !owns(item)),
                    row?.operation,
                ),
            }));
            draftChanged();
        });
    };

    const persistCurrentDraft = (version: number) =>
        isLockedDocument()
            ? clearDraft()
            : persistDraft(snapshot.title, snapshot.body, version);

    function retireCopy(key: string, operation: Frozen) {
        return drafts.mutate(key, (current) => ({
            value: combineBranches(
                formalBranches(current).map((item) =>
                    item.operation?.input.requestId ===
                    operation.input.requestId
                        ? { ...item, operation: undefined }
                        : item,
                ),
            ),
        }));
    }

    let copyTarget: string | null | undefined;
    async function submitCreation(row: DocumentLocalDraft) {
        const kind = row.documentId ? "copy" : "create";
        const key = draftKey();
        let operation!: Frozen;
        let reconcile = false;
        let receiptOnly = false;
        let unknownInput = false;
        const epoch = permissionEpoch;
        const writable = captureDocumentWrite(userId, row.documentId);
        const target = row.target ?? {
            notebookId: copyTarget === undefined
                ? snapshot.document?.notebookId ?? null
                : copyTarget,
            isHomeFixed: false,
        };
        try {
            await drafts.mutate(key, (current) => {
                const rows = kind === "copy" ? formalBranches(current) : [];
                const branch =
                    kind === "copy" ? rows.find(ownsFormal) : current;
                if (
                    frozen &&
                    frozen.input.requestId !==
                        branch?.operation?.input.requestId
                ) {
                    // Another window consumed this operation. Never allocate
                    // a replacement or replay a POST against a missing record.
                    operation = frozen;
                    unknownInput = !!frozen.receiptOnly;
                    receiptOnly = reconcile = true;
                    return { value: current };
                }
                reconcile = !!branch?.operation;
                operation = branch?.operation ?? newOperation(row, target);
                if (
                    operation.receiptOnly ||
                    (!current && kind === "create" && persistedDraftId === row.draftId)
                ) {
                    unknownInput = receiptOnly = reconcile = true;
                    return { value: current };
                }
                if (
                    operation.kind !== kind ||
                    operation.input.copyFromId !== (row.documentId || undefined)
                ) {
                    throw new Error("草稿与原操作不匹配");
                }
                if (kind === "copy") {
                    return {
                        value: combineBranches([
                            { ...(branch ?? row), operation },
                            ...rows.filter((item) => !ownsFormal(item)),
                        ]),
                    };
                }
                return { value: { ...(current ?? row), operation } };
            });
        } catch (error) {
            update({ localDraftError: errText(error, "无法保存本机草稿") });
            throw error;
        }
        if (
            epoch !== permissionEpoch ||
            isLockedDocument() ||
            (row.documentId && !writable())
        )
            throw new Error("文档不可写");
        if (!unknownInput) frozen = operation;
        if (!row.documentId && !reconcile) draftChanged();
        const op = { kind: operation.kind, input: operation.input };
        const issue = documentWriteIssue(op.input);
        if (issue) throw new Error(issue);
        const guarded: typeof api = async <T>(
            path: string,
            init?: RequestInit,
        ): Promise<T> => {
            if (receiptOnly && init?.method === "POST")
                throw new Error("本机草稿已被放弃，请复制当前输入");
            if (
                epoch !== permissionEpoch ||
                isLockedDocument() ||
                (row.documentId && !writable())
            )
                throw new Error("文档不可写");
            try {
                return await request<T>(path, init);
            } catch (error) {
                if (
                    kind === "copy" &&
                    epoch === permissionEpoch &&
                    error instanceof ApiError
                ) {
                    if (
                        init?.method === "POST" &&
                        [400, 413].includes(error.code)
                    ) {
                        // A validation rejection is definitive. A transport failure
                        // or a failed receipt lookup must keep the frozen input.
                        frozen = undefined;
                        await retireCopy(key, operation);
                    } else if (
                        error.code === 404 &&
                        init?.method === "POST" &&
                        operation.input.notebookId
                    ) {
                        // A deleted folder moves the source. Only refresh the
                        // destination; never advance the conflict's content base.
                        let original: DocumentDto;
                        try {
                            original = await request<DocumentDto>(docUrl(), {
                                cache: "no-store",
                            });
                        } catch (failure) {
                            if (epoch === permissionEpoch) accessLost(failure);
                            throw failure;
                        }
                        if (epoch !== permissionEpoch) throw error;
                        if (original.isLocked || original.locked) {
                            enterLockedState();
                        } else if (
                            snapshot.document &&
                            original.id === row.documentId &&
                            original.notebookId !== operation.input.notebookId
                        ) {
                            copyTarget = original.notebookId;
                            throw new Error("原目录已变化，请重试以另存到文档当前目录");
                        }
                    } else if (error.code === 423) {
                        // A restricted receipt can refer to the copy rather than
                        // the source. Keep local changes only with fresh proof.
                        let original: DocumentDto | undefined;
                        try {
                            original = await request<DocumentDto>(docUrl(), {
                                cache: "no-store",
                            });
                        } catch (failure) {
                            if (
                                epoch === permissionEpoch &&
                                accessLost(failure)
                            )
                                throw failure;
                        }
                        if (
                            epoch === permissionEpoch &&
                            (!original ||
                                original.id !== row.documentId ||
                                original.isLocked ||
                                original.locked)
                        ) {
                            enterLockedState();
                        }
                    }
                }
                throw error;
            }
        };
        if (
            reconcile &&
            !receiptOnly &&
            operation.input.notebookId !== target.notebookId
        ) {
            const receipt = await readDocumentReceipt(
                userId,
                kind,
                operation.input.requestId,
                guarded,
            );
            if (!receipt) {
                await drafts.mutate(key, (current) => {
                    const rows = kind === "copy" ? formalBranches(current) : [];
                    const branch = kind === "copy" ? rows.find(ownsFormal) : current;
                    if (
                        !branch ||
                        branch.operation?.input.requestId !== operation.input.requestId ||
                        branch.operation.input.notebookId !== operation.input.notebookId
                    )
                        throw new Error("草稿已变化，请重新打开");
                    operation = {
                        ...operation,
                        input: {
                            ...operation.input,
                            notebookId: target.notebookId,
                        },
                    };
                    return {
                        value: kind === "copy"
                            ? combineBranches(rows.map((item) =>
                                item === branch ? { ...item, operation } : item
                            ))
                            : { ...branch, target, operation },
                    };
                });
                frozen = operation;
                op.input = operation.input;
                reconcile = false;
            }
        }
        const updated = await submitDocumentOperation(
            userId,
            op,
            reconcile,
            guarded,
        );
        if (epoch !== permissionEpoch || isLockedDocument())
            throw new Error("文档已锁定");
        copyTarget = undefined;
        return { updated, operation, unknownInput };
    }

    function afterSave(revision: number) {
        reviewFingerprint = undefined;
        source =
            lastAi > revision
                ? lastManual > revision
                    ? "mixed"
                    : "ai"
                : lastManual > revision
                  ? "manual"
                  : undefined;
    }

    function enterLockedState(message?: string, restrictionPending = false): void {
        if (!snapshot.document) {
            revoke("missing");
            const key = draftKey();
            void runDraftStorage(() => drafts.delete(key));
            return;
        }
        loadPromise = null;
        remoteRefresh = null;
        reviewFingerprint = undefined;
        permissionEpoch++;
        source = undefined;
        frozen = undefined;
        offered = null;
        retainedPendingTasks.length = 0;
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
            restrictionPending,
            title: lockedDoc?.title ?? "",
            editorEpoch: snapshot.editorEpoch + 1,
            rejectedInput: undefined,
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

    function accessLost(error: unknown) {
        if (
            !(error instanceof ApiError) ||
            ![401, 403, 404, 423].includes(error.code)
        )
            return false;
        if (error.code === 423) enterLockedState();
        else if (error.code === 404 && documentId) {
            revoke("missing");
            const key = draftKey();
            void runDraftStorage(() => drafts.delete(key));
        } else revoke();
        return true;
    }

    async function applyCleanDocument(doc: DocumentDto): Promise<void> {
        reviewFingerprint = undefined;
        clearAutosaveTimer();
        hasPendingAutosave = false;
        source = undefined;
        frozen = undefined;
        options.cache?.setDocument(userId, doc);
        snapshot = {
            ...snapshot,
            document: doc,
            editorEpoch: snapshot.editorEpoch + 1,
            title: doc.title ?? "",
            body: doc.body,
            conflict: null,
            saveStatus: "saved",
            error: null,
            draft: null,
        };
        const epoch = permissionEpoch;
        await clearDraft();
        if (epoch !== permissionEpoch) return;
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
        opts: { clearConflict?: boolean } = {},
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
        const epoch = permissionEpoch;
        const revision = snapshot.revision;
        if (documentId && isDocumentReadOnly(userId, documentId)) return false;
        const savingTitle = snapshot.title;
        const savingBody = snapshot.body;
        const savingVersion = snapshot.document?.version ?? 1;
        update({ saveStatus: "saving", error: null });

        try {
            const creating = !documentId;
            if (creating) {
                const row = draftValue(savingTitle, savingBody, savingVersion);
                const key = draftKey();
                const { updated, operation, unknownInput } = await submitCreation(row);
                frozen = undefined;
                const base = updated.receipt?.version ?? updated.version;
                const saved = unknownInput ? updated : operation.input;
                const changed =
                    snapshot.body !== saved.body ||
                    nullableTitle(snapshot.title) !== saved.title;
                const diverged =
                    changed &&
                    (unknownInput || updated.version !== base ||
                        (operation.writer !== writer &&
                            operation.writer !== resumed?.writer));
                if (updated.isLocked || updated.locked) {
                    await runDraftStorage(() => drafts.delete(key));
                    if (epoch !== permissionEpoch) return false;
                    documentId = updated.id;
                    update({ document: updated });
                    enterLockedState();
                    return false;
                }
                documentId = updated.id;
                verifiedWithServer = true;
                if (!isDestroyed) subscribeEvents();
                options.selfEcho?.record(userId, updated.id, base);
                options.cache?.setDocument(userId, updated);
                afterSave(operation.revision);
                if (changed && !source) source = row.source;
                const move = changed
                    ? draftValue(snapshot.title, snapshot.body, base)
                    : undefined;
                snapshot = {
                    ...snapshot,
                    document: updated,
                    error: diverged ? "文档已在别处更新，请处理冲突" : null,
                    saveStatus: diverged
                        ? "conflict"
                        : changed
                          ? "dirty"
                          : "saved",
                    conflict: diverged ? updated : null,
                    ...(!changed
                        ? {
                              title: updated.title ?? "",
                              body: updated.body,
                              editorEpoch:
                                  snapshot.editorEpoch +
                                  Number(updated.body !== snapshot.body),
                          }
                        : {}),
                };
                await runDraftStorage(async () => {
                    await drafts.mutate(
                        key,
                        (current, existing) => {
                            const value =
                                current?.operation?.input.requestId ===
                                operation.input.requestId
                                    ? combineBranches(
                                          draftBranches(current).filter(
                                              (item) => !owns(item),
                                          ),
                                          operation,
                                      )
                                    : current;
                            return {
                                value,
                                move:
                                    move &&
                                    combineBranches([
                                        move,
                                        ...formalBranches(existing).filter(
                                            (item) => item.writer !== writer,
                                        ),
                                    ]),
                            };
                        },
                        formalKey(updated.id),
                    );
                    draftChanged();
                });
                if (epoch !== permissionEpoch) return false;
                if (!isDestroyed) {
                    options.onCreated?.(updated.id);
                    options.onDocumentUpdated?.(updated);
                    if (changed && !diverged) scheduleAutosave();
                }
                notify();
                return !diverged;
            }
            const updated = await jsonRequest<DocumentDto>(docUrl(), "PATCH", {
                version: savingVersion,
                title: nullableTitle(savingTitle),
                body: savingBody,
                source: source ?? "manual",
                reviewFingerprint,
                origin,
            });
            if (
                epoch !== permissionEpoch ||
                (isDestroyed && isLockedDocument())
            )
                return false;
            if (updated.locked) {
                enterLockedState();
                return false;
            }
            afterSave(revision);
            options.selfEcho?.record(userId, updated.id, updated.version);
            options.cache?.setDocument(userId, updated);
            verifiedWithServer = true;
            const cleanup = finishSaveWrite(updated, savingTitle, savingBody);
            if (cleanup) {
                await cleanup;
                notify();
            }

            if (epoch !== permissionEpoch) return false;
            options.onDocumentUpdated?.(updated);
            return true;
        } catch (err) {
            if (epoch !== permissionEpoch) return false;
            if (!documentId && err instanceof ApiError && err.code === 423) {
                revoke();
                await runDraftStorage(() => drafts.delete(draftKey()));
                draftChanged();
                return false;
            }
            if (
                (documentId || (err instanceof ApiError && err.code === 401)) &&
                accessLost(err)
            )
                return false;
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
                error: isLockedDocument()
                    ? "保存失败，锁定或关闭后未同步的内容会丢失"
                    : !documentId && !snapshot.localDraftError
                      ? "已保存在本机，保存结果待核实。请重试"
                      : errText(err, "保存文档失败"),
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

        if (isComposing) {
            hasPendingAutosave = true;
            return false;
        }
        if (!canEdit()) return false;
        if (inFlightSavePromise !== null) {
            const writable = captureDocumentWrite(userId, documentId);
            await awaitInFlightSave();
            if (!writable() || !canEdit()) return false;
            if (snapshot.saveStatus === "dirty") {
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
            if (!frozen && !snapshot.title.trim() && !snapshot.body.trim())
                return true;
            if (resumed && !userEditedSinceLoad && origin === "autosave")
                return false;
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

        if (snapshot.draft && !snapshot.conflict) return false;
        const runPromise = executeSave(origin);
        inFlightSavePromise = runPromise;
        try {
            return await runPromise;
        } finally {
            if (inFlightSavePromise === runPromise) inFlightSavePromise = null;
        }
    }

    function beforeEdit(change: { body: string }) {
        if (!canEdit()) return false;
        // A JSON-escaped code unit costs at most six bytes. For normal titles
        // and document IDs even a full-size body fits the request limit.
        if (change.body.length <= DOCUMENT_BODY_MAX_LENGTH) return true;
        update({ rejectedInput: change.body });
        return false;
    }

    const canReview = () =>
        canEdit() &&
        verifiedWithServer &&
        !snapshot.loading &&
        !snapshot.draft &&
        !snapshot.conflict &&
        !isComposing &&
        !inFlightSavePromise &&
        snapshot.saveStatus !== "saving";

    const session: DocumentSession = {
        beforeEdit,
        async reviewBasis() {
            const expired = "文档、附件或授权已变化，请重新预览";
            if (!canReview()) throw new Error(expired);
            if (!documentId) return undefined;
            const version = snapshot.document?.version;
            if (!version) throw new Error(expired);
            const epoch = permissionEpoch;
            try {
                const result = await request<{
                    current: boolean;
                    fingerprint?: string;
                }>(docUrl(`/versions/${version}/editing`), {
                    cache: "no-store",
                });
                if (
                    !canReview() ||
                    epoch !== permissionEpoch ||
                    snapshot.document?.version !== version ||
                    !result.current ||
                    !result.fingerprint ||
                    (reviewFingerprint &&
                        reviewFingerprint !== result.fingerprint)
                ) {
                    throw new Error(expired);
                }
                return result.fingerprint;
            } catch (error) {
                if (!isDestroyed && epoch === permissionEpoch)
                    accessLost(error);
                throw error;
            }
        },
        applyReviewed(basis, apply) {
            if (
                !canReview() ||
                Boolean(documentId) !== Boolean(basis) ||
                (reviewFingerprint && reviewFingerprint !== basis)
            )
                return false;
            const previous = reviewFingerprint;
            reviewFingerprint = basis;
            let applied = false;
            try {
                applied = apply();
                return applied;
            } finally {
                if (!applied) reviewFingerprint = previous;
            }
        },
        clearRejectedInput() {
            update({ rejectedInput: undefined });
        },
        async retryDraftCleanup() {
            if (!snapshot.accessSuspended && !isLockedDocument()) return;
            const key = draftKey();
            await runDraftStorage(() => drafts.delete(key));
            if (!documentId) draftChanged();
        },
        async relockPending(lock) {
            if (relockInProgress || passwordRequest || isDestroyed || revoked) return false;
            if (!snapshot.restrictionPending) {
                if (!isLockedDocument() || isRedactedLocked()) return false;
                enterLockedState(undefined, true);
            }
            // Invalidate the authorized read before posting. Even if the POST
            // fails, only a new server read may reopen an editable document.
            relockInProgress = true;
            permissionEpoch++;
            loadPromise = null;
            try {
                const locked = await lock();
                if (locked && !isDestroyed && !revoked && isRedactedLocked())
                    update({ restrictionPending: false });
                return locked;
            } finally {
                relockInProgress = false;
                if (!isDestroyed && !revoked && snapshot.restrictionPending && !isRedactedLocked())
                    reloadAfterRevocation();
            }
        },
        discardPrivateChanges() {
            if (snapshot.restrictionPending && isRedactedLocked()) {
                update({ restrictionPending: false });
            } else if (snapshot.restrictionPending) {
                // A relock can finish before the authorized GET. A minimized
                // editor must not display that response when restored.
                permissionEpoch++;
                loadPromise = null;
                reloadAfterRevocation();
            } else if (isLockedDocument()) enterLockedState();
        },
        async prepareReadOnly() {
            if (loadPromise) await loadPromise;
            await awaitInFlightSave();
            if (
                isComposing ||
                snapshot.draft ||
                snapshot.conflict ||
                snapshot.rejectedInput
            )
                return false;
            if (snapshot.saveStatus !== "saved" && !(await save("manual")))
                return false;
            return (
                !isDestroyed &&
                snapshot.saveStatus === "saved" &&
                !isComposing &&
                !snapshot.draft
            );
        },
        async verifyPasswordGrant(authorize) {
            if (isDestroyed || revoked || !isRedactedLocked() || relockInProgress || passwordRequest)
                throw new Error("文档授权状态已变化，请重新解锁");
            const epoch = permissionEpoch;
            const alreadyPending = snapshot.restrictionPending;
            update({ restrictionPending: true });
            try {
                passwordRequest = authorize();
                await passwordRequest;
                if (isDestroyed || epoch !== permissionEpoch || !isRedactedLocked()) return;
                revoke("suspend");
                reloadAfterRevocation();
            } catch (error) {
                // A lost response may still have granted access. Only a definitive
                // password rejection lets us stop guarding the gate immediately.
                if (!alreadyPending && !isDestroyed && epoch === permissionEpoch &&
                    error instanceof ApiError && error.code === 403)
                    update({ restrictionPending: false });
                throw error;
            } finally {
                passwordRequest = null;
            }
        },
        async waitForPasswordGrant() {
            // Do not check status until the server has processed the password.
            if (passwordRequest) await passwordRequest.catch(() => {});
            return !isDestroyed && !revoked;
        },
        receiveLockReceipt(doc) {
            if (doc.id !== documentId || isDestroyed || revoked) return;
            // A receipt is a version watermark, not a grant. A delayed DELETE
            // may have been followed by another lock while SSE was offline.
            // Hide a clean private document until a fresh read confirms access;
            // unsaved edits instead go through normal conflict handling.
            const verifyUnlock = Boolean(
                snapshot.document?.isLocked && !isComposing &&
                !inFlightSavePromise && snapshot.saveStatus === "saved" &&
                !snapshot.draft && !snapshot.rejectedInput,
            );
            if (
                !doc.isLocked && doc.version > lastRestriction &&
                ((verifyUnlock && doc.version > (snapshot.document?.version ?? 0)) ||
                    (snapshot.restrictionPending && doc.version > pendingRemoteVersion))
            ) {
                pendingRemoteVersion = Math.max(pendingRemoteVersion, doc.version);
                revoke("suspend");
                reloadAfterRevocation();
                return;
            }
            receiveUpdate(doc.version, doc.isLocked);
        },
        getSnapshot: () => snapshot,

        subscribe(listener: () => void): () => void {
            listeners.add(listener);
            return () => {
                listeners.delete(listener);
            };
        },

        async load(loadOptions?: { force?: boolean }): Promise<void> {
            if (revoked || relockInProgress || isDestroyed) return;
            if (!unwatch) {
                const stop = watchDraftAccount(userId, revoke, () =>
                    !documentId ? draftKey() : undefined,
                );
                visit = holdDocumentVisit(userId, documentId);
                unwatch = () => {
                    stop();
                    visit?.release();
                };
            }
            if (!documentId) {
                if (resumed) {
                    notify();
                    draftChanged();
                }
                return;
            }
            subscribeEvents();
            const force = Boolean(loadOptions?.force);
            const epoch = permissionEpoch;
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
                    if (visit) {
                        await visit.ready;
                        if (epoch !== permissionEpoch) return;
                    }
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
                    if (
                        epoch !== permissionEpoch ||
                        (isDestroyed && serverDoc.isLocked)
                    )
                        return;
                    if (snapshot.accessSuspended && serverDoc.version < pendingRemoteVersion)
                        throw new Error("文档权限已变化，请重新加载");
                    if (serverDoc.isLocked) {
                        await runDraftStorage(() => drafts.delete(draftKey()));
                        if (epoch !== permissionEpoch) return;
                    }
                    const rows = serverDoc.isLocked
                        ? []
                        : formalBranches(
                              draftRaw as DocumentLocalDraft | undefined,
                          );
                    const pending = rows.find(
                        (item) =>
                            item.operation?.kind === "copy" ||
                            item.title !== (serverDoc.title ?? "") ||
                            item.body !== serverDoc.body,
                    );
                    const offerDraft = parseDraft(pending, userId, documentId);
                    offered = offerDraft ?? rows[0] ?? null;
                    frozen =
                        pending?.operation?.kind === "copy"
                            ? pending.operation
                            : undefined;
                    if (
                        !pending &&
                        !serverDoc.isLocked &&
                        draftRaw !== undefined &&
                        !userEditedSinceLoad
                    ) {
                        // Clean up identical, invalid, or corrupt draft storage entry.
                        await clearDraft();
                    }

                    await takeTasks();
                    if (epoch !== permissionEpoch) return;
                    verifiedWithServer = true;
                    options.cache?.setDocument(userId, serverDoc);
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
                        accessSuspended: false,
                        restrictionPending: false,
                        editorEpoch:
                            snapshot.editorEpoch +
                            Number(
                                force ||
                                    serverDoc.locked ||
                                    (hadCachedDoc &&
                                        serverDoc.version !== cachedVersion),
                            ),
                        title:
                            userEditedSinceLoad && !serverDoc.locked && !force
                                ? snapshot.title
                                : (serverDoc.title ?? ""),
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
                    if (epoch !== permissionEpoch) return;
                    if (accessLost(err)) throw err;
                    update({
                        loading: false,
                        error: errText(err, "加载文档失败"),
                    });
                    throw err;
                } finally {
                    if (epoch === permissionEpoch) loadPromise = null;
                }
            })();

            return await loadPromise;
        },

        edit(change): void {
            if (
                !canEdit() ||
                (change.body !== undefined &&
                    !beforeEdit({ body: change.body }))
            )
                return;
            if (
                change.title &&
                change.title.length > DOCUMENT_TITLE_MAX_LENGTH
            ) {
                update({ rejectedInput: change.title });
                return;
            }
            const nextTitle = change.title ?? snapshot.title;
            const nextBody = change.body ?? snapshot.body;
            if (nextTitle === snapshot.title && nextBody === snapshot.body) {
                return;
            }

            if (snapshot.draft && !snapshot.conflict) {
                // Editing the server text is a separate branch, not acceptance
                // of the offered draft (or its pending copy operation).
                offered = null;
                frozen = undefined;
                writer = createRandomId();
                snapshot = { ...snapshot, draft: null };
            }
            userEditedSinceLoad = true;
            const revision = snapshot.revision + 1;
            const nextSource = change.source ?? "manual";
            if (nextSource !== "ai") lastManual = revision;
            if (nextSource !== "manual") lastAi = revision;
            source = source && source !== nextSource ? "mixed" : nextSource;
            const inConflict = snapshot.conflict !== null;
            const saveStatus: DocumentSessionSnapshot["saveStatus"] = inConflict
                ? "conflict"
                : !documentId &&
                    !frozen &&
                    !inFlightSavePromise &&
                    !nextTitle.trim() &&
                    !nextBody.trim()
                  ? "saved"
                  : !documentId && snapshot.saveStatus === "error"
                    ? "error"
                    : "dirty";

            update({ title: nextTitle, body: nextBody, saveStatus, revision });
            if (saveStatus === "saved") {
                clearAutosaveTimer();
                hasPendingAutosave = false;
                if (revision > 1 || resumed) {
                    void clearDraft();
                    draftId = createRandomId();
                }
                source = undefined;
                return;
            }

            void persistCurrentDraft(
                snapshot.conflict
                    ? (snapshot.draft?.version ?? 1)
                    : (snapshot.document?.version ?? 1),
            );

            if (!inConflict && snapshot.saveStatus === "dirty") {
                scheduleAutosave();
            }
        },

        toggleTask(
            index: number,
            checked: boolean,
            sourceBody?: string,
            expectedText?: string,
        ): boolean {
            if (
                !canEdit() ||
                snapshot.loading ||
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
            const epoch = permissionEpoch;
            const writable = captureDocumentWrite(userId, documentId);
            if (!canEdit() || !writable() || !(await save("autosave")))
                return false;
            return await runExclusiveMutation(async () => {
                if (
                    !canEdit() ||
                    !writable() ||
                    !snapshot.document ||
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
                    if (epoch !== permissionEpoch || !canEdit()) return false;
                    options.selfEcho?.record(userId, updated.id, updated.version);
                    options.cache?.setDocument(userId, updated);
                    update({ document: updated });
                    options.onDocumentUpdated?.(updated);
                    return true;
                } catch (error) {
                    if (epoch !== permissionEpoch || accessLost(error))
                        return false;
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
            if (!draft || !canEdit()) return;
            source = draft.source;
            reviewFingerprint = draft.reviewFingerprint;
            snapshot = {
                ...snapshot,
                revision: snapshot.revision + 1,
                editorEpoch: snapshot.editorEpoch + 1,
            };
            userEditedSinceLoad = true;
            const isStale =
                snapshot.document !== null &&
                (draft.version < snapshot.document.version ||
                    frozen?.kind === "copy");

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
            if (!canEdit()) return;
            frozen = undefined;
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
            if (!canEdit()) return null;
            const writable = captureDocumentWrite(userId, documentId);
            const epoch = permissionEpoch;
            if (!writable()) return null;
            if (choice === "server") {
                if (inFlightSavePromise) return null;
                const serverDoc = snapshot.conflict ?? snapshot.document;
                if (!serverDoc) return null;
                await applyCleanDocument(serverDoc);
                return serverDoc.id;
            }

            if (choice === "local") {
                const waited = inFlightSavePromise !== null;
                return await runExclusiveMutation(async () => {
                    if (waited && snapshot.conflict === null) return null;
                    if (!writable() || !canEdit()) return null;
                    const revision = snapshot.revision;
                    const conflictDoc = snapshot.conflict ?? snapshot.document;
                    if (!conflictDoc) return null;
                    const resolvingTitle = snapshot.title;
                    const resolvingBody = snapshot.body;
                    update({ saveStatus: "saving", error: null });

                    try {
                        let confirmed: string | undefined;
                        if (reviewFingerprint) {
                            const basis = await request<{
                                current: boolean;
                                fingerprint?: string;
                            }>(docUrl(`/versions/${conflictDoc.version}/editing`), {
                                cache: "no-store",
                            });
                            if (epoch !== permissionEpoch) return null;
                            if (!basis.current || !basis.fingerprint || !canEdit() ||
                                !writable() || snapshot.revision !== revision) {
                                throw new Error("文档或附件已变化，请重新比较");
                            }
                            confirmed = basis.fingerprint;
                        }
                        const updated = await jsonRequest<DocumentDto>(
                            docUrl(),
                            "PATCH",
                            {
                                version: conflictDoc.version,
                                title: nullableTitle(resolvingTitle),
                                body: resolvingBody,
                                origin: "conflict_resolution",
                                reviewFingerprint: confirmed,
                                source: source ?? "manual",
                            },
                        );
                        if (epoch !== permissionEpoch || !canEdit())
                            return null;
                        afterSave(revision);
                        options.selfEcho?.record(
                            userId,
                            updated.id,
                            updated.version,
                        );
                        options.cache?.setDocument(userId, updated);
                        if (frozen?.kind === "copy") {
                            // The PATCH did not settle the earlier copy. Leave
                            // its receipt and input on their own recovery branch.
                            frozen = undefined;
                            offered = null;
                            writer = createRandomId();
                        }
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
                        if (epoch !== permissionEpoch) return null;
                        if (accessLost(err)) return null;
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
                        if (!writable() || !canEdit() || isLockedDocument())
                            throw new Error("私密文档不能另存为普通文档");
                        const row = draftValue(
                            resolvingTitle,
                            resolvingBody,
                            snapshot.document?.version ?? 1,
                        );
                        const { updated: created, operation } =
                            await submitCreation(row);
                        if (epoch !== permissionEpoch || !canEdit())
                            return null;
                        frozen = undefined;
                        options.selfEcho?.record(
                            userId,
                            created.id,
                            created.version,
                        );
                        options.cache?.setDocument(userId, created);
                        const hasNewEdits =
                            nullableTitle(snapshot.title) !==
                                operation.input.title ||
                            snapshot.body !== operation.input.body;
                        if (hasNewEdits) {
                            // The receipt covers the frozen revision only. A later
                            // divergence needs its own operation on the next copy.
                            await runDraftStorage(() =>
                                retireCopy(draftKey(), operation),
                            );
                            if (epoch !== permissionEpoch) return null;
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
                            source = undefined;
                            const cleanup = clearDraft();
                            const currentDoc = snapshot.conflict ??
                                snapshot.document;
                            update({
                                document: currentDoc,
                                editorEpoch: snapshot.editorEpoch + 1,
                                title: currentDoc?.title ?? snapshot.title,
                                body: currentDoc?.body ?? snapshot.body,
                                conflict: null,
                                saveStatus: "saved",
                                error: null,
                                draft: null,
                            });
                            await cleanup;
                            if (epoch !== permissionEpoch) return null;
                            if (currentDoc) {
                                options.onDocumentUpdated?.(currentDoc);
                            }
                        }
                        return created.id;
                    } catch (err) {
                        if (epoch !== permissionEpoch) return null;
                        if (
                            err instanceof ApiError &&
                            err.code === 401 &&
                            accessLost(err)
                        )
                            return null;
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

        async listVersions(before) {
            const versions = await readHistory<DocumentVersionDto[]>(
                before ? `?before=${before}` : "",
            );
            return versions.sort((a, b) => b.version - a.version);
        },
        versionDetail: (target) => readHistory(`/${target}`),
        previewRestore: (target, version) =>
            readHistory(`/${target}/preview`, { version }),
        previewCleanup: (target, version) =>
            readHistory(`/${target}/cleanup-preview`, { version }),
        async cleanupVersion(plan, revision) {
            const writable = captureDocumentWrite(userId, documentId);
            await runExclusiveMutation(async () => {
                if (!writable() || !matchesHistory(plan, revision)) {
                    throw new Error("当前文档已变化，请重新确认");
                }
                await readHistory(`/${plan.targetVersion}/cleanup`, {
                    version: plan.version,
                    fingerprint: plan.fingerprint,
                });
            });
        },
        async restoreVersion(plan, revision) {
            const writable = captureDocumentWrite(userId, documentId);
            const epoch = permissionEpoch;
            return await runExclusiveMutation(async () => {
                if (
                    !writable() ||
                    !matchesHistory(plan, revision) ||
                    epoch !== permissionEpoch
                )
                    return false;
                clearAutosaveTimer();
                hasPendingAutosave = false;
                update({ saveStatus: "saving" });
                try {
                    const restored = await readHistory<DocumentDto>(
                        `/${plan.targetVersion}/restore`,
                        {
                            version: plan.version,
                            fingerprint: plan.fingerprint,
                        },
                    );
                    if (isDestroyed || epoch !== permissionEpoch) return false;
                    options.selfEcho?.record(
                        userId,
                        restored.id,
                        restored.version,
                    );
                    if (snapshot.revision !== revision) {
                        update({
                            conflict: restored,
                            saveStatus: "conflict",
                            error: "恢复期间有新的输入，请比较后再保存",
                        });
                        await persistCurrentDraft(plan.version);
                        return false;
                    }
                    await applyCleanDocument(restored);
                    return true;
                } catch (err) {
                    if (isDestroyed || epoch !== permissionEpoch) return false;
                    if (err instanceof ApiError && err.code === 409) {
                        update({
                            conflict: extractConflictDocument(err),
                            saveStatus: "conflict",
                            error: err.message || "存在版本冲突，无法恢复",
                        });
                        if (
                            isLockedDocument() ||
                            snapshot.revision !== revision
                        )
                            await persistCurrentDraft(plan.version);
                    } else if (snapshot.revision === revision) {
                        update({
                            saveStatus: "saved",
                            error: errText(err, "恢复失败"),
                        });
                    }
                    return false;
                }
            });
        },

        async trash(): Promise<boolean> {
            const writable = captureDocumentWrite(userId, documentId);
            if (!documentId || !canEdit() || !writable()) return false;
            clearAutosaveTimer();
            hasPendingAutosave = false;
            return await runExclusiveMutation(async () => {
                if (!documentId || !canEdit() || !writable()) return false;
                clearAutosaveTimer();
                hasPendingAutosave = false;
                try {
                    const latest = await request<DocumentDto>(docUrl());
                    if (!canEdit() || !writable()) return false;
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
                    if (accessLost(err)) return false;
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
            markDraft(listeners, userId, documentId, false);
            if (!documentId && snapshot.revision > 0) draftChanged();
            if (isTrashed || revoked) {
                unwatch?.();
                return;
            }
            if (isLockedDocument()) {
                unwatch?.();
                permissionEpoch++;
                snapshot = {
                    ...snapshot,
                    document: null,
                    draft: null,
                    conflict: null,
                    body: "",
                    title: "",
                    rejectedInput: undefined,
                };
                return;
            }

            if (loadPromise !== null) {
                try {
                    await loadPromise;
                } catch { /* ignore load failure on destroy */ }
            }
            await awaitInFlightSave();
            if (revoked) {
                unwatch?.();
                return;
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
                await persistCurrentDraft(snapshot.draft?.version ?? 1);
            } else if (
                !snapshot.draft &&
                snapshot.saveStatus === "dirty" &&
                !isComposing &&
                (!resumed || userEditedSinceLoad)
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
            unwatch?.();
        },
    };

    return session;
}
