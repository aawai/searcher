import { test, vi } from "vitest";
import {
    assert,
    assertEquals,
    assertNotEquals,
    assertRejects,
} from "@std/assert";
import type { DocumentDto, DocumentVersionDto } from "@shared/documents.ts";
import { ApiError } from "../../lib/api.ts";
import {
    flush,
    flushMicrotasks,
    makeDocumentDto,
    withFakeTimers,
} from "../../testing/helpers.ts";
import type { DocumentLocalDraft } from "./document-session-types.ts";
import {
    AUTOSAVE_DEBOUNCE_MS,
    createDocumentSession,
} from "./document-session.ts";
import { DocumentLruCache } from "./document-cache.ts";
import { DocumentSelfEchoRegistry } from "./document-self-echo.ts";
import {
    enterDocumentReadOnly,
    exitDocumentReadOnly,
} from "./document-readonly.ts";
import { revokeDraftAccount } from "./local-drafts.ts";
import { createDocumentEventSubscriptions } from "./document-event-subscriptions.ts";
import { prepareDocumentReview } from "./document-review.ts";

type CreateDocumentSessionOptions = Parameters<typeof createDocumentSession>[0];

interface PatchPayload {
    reviewFingerprint?: string;
    version: number;
    title?: string | null;
    body?: string;
    origin?: string;
    isHomeFixed?: boolean;
    source?: string;
}

interface PendingTaskToggle {
    index: number;
    text: string;
    checked: boolean;
}

const DRAFT_KEY = "text:document:draft:user-1:doc-1";

function makeDraft(
    overrides: Partial<DocumentLocalDraft> = {},
): DocumentLocalDraft {
    return {
        userId: "user-1",
        documentId: "doc-1",
        title: "T",
        body: "B",
        version: 1,
        updatedAt: 1000,
        ...overrides,
    };
}

function mockDocRequest(
    doc: DocumentDto,
): <T>(path: string, init?: RequestInit) => Promise<T> {
    return <T>(): Promise<T> => Promise.resolve(doc as unknown as T);
}

class MemoryDraftStorage {
    private store = new Map<string, unknown>();
    public failReads = false;
    public failWrites = false;
    public writes = 0;
    public failDeletes = false;

    read(key: string): Promise<unknown> {
        return this.failReads
            ? Promise.reject(new Error("IndexedDB read failed"))
            : Promise.resolve(this.store.get(key));
    }

    write(key: string, value: DocumentLocalDraft): Promise<void> {
        this.writes++;
        if (this.failWrites) {
            return Promise.reject(new Error("IndexedDB write failed"));
        }
        this.store.set(key, value);
        return Promise.resolve();
    }

    delete(key: string): Promise<void> {
        if (this.failDeletes) {
            return Promise.reject(new Error("IndexedDB delete failed"));
        }
        this.store.delete(key);
        return Promise.resolve();
    }

    async mutate(
        key: string,
        change: Parameters<
            NonNullable<CreateDocumentSessionOptions["drafts"]>["mutate"]
        >[1],
        destination?: string,
    ) {
        const { value, move } = change(
            this.getDraft(key),
            destination ? this.getDraft(destination) : undefined,
        );
        if (value) await this.write(key, value);
        else await this.delete(key);
        if (destination && move) await this.write(destination, move);
    }

    getDraft(key = DRAFT_KEY): DocumentLocalDraft | undefined {
        return this.store.get(key) as DocumentLocalDraft | undefined;
    }

    setDirect(key: string, value: unknown): void {
        this.store.set(key, value);
    }

    firstNewDraft() {
        const key = [...this.store.keys()].find((k) => k.includes(":new:"));
        return key ? this.getDraft(key) : undefined;
    }

    hasKey(key = DRAFT_KEY): boolean {
        return this.store.has(key);
    }
}

function createMockEvents() {
    type LockListener = Parameters<NonNullable<CreateDocumentSessionOptions["events"]>["subscribeLock"]>[0];
    const locks = new Set<LockListener>();
    const handlers = new Map<string, Set<(version: number, restricted?: boolean) => void>>();
    let subscribes = 0;
    let unsubscribes = 0;
    return {
        events: {
            subscribe: (id: string, handler: (version: number, restricted?: boolean) => void) => {
                subscribes++;
                const set = handlers.get(id) ?? new Set();
                set.add(handler);
                handlers.set(id, set);
                return () => {
                    unsubscribes++;
                    set.delete(handler);
                };
            },
            subscribeAll: () => () => {},
            subscribeLock: (handler: LockListener) => {
                locks.add(handler);
                return () => { locks.delete(handler); };
            },
            dispose: () => {},
        },
        lock(documentId: string) {
            for (const handler of locks) handler({ documentId, type: "relocked", updatedAt: 1 });
        },
        emit(id: string, version: number, restricted = false): void {
            for (const h of handlers.get(id) ?? []) h(version, restricted);
        },
        counts: () => ({ subscribes, unsubscribes }),
    };
}

function oncePendingTasks(
    toggles: PendingTaskToggle[],
    gate?: Promise<void>,
): () => Promise<PendingTaskToggle[]> | PendingTaskToggle[] {
    let claimed = false;
    return () => {
        if (claimed) return [];
        claimed = true;
        if (!gate) return toggles;
        return gate.then(() => toggles);
    };
}

interface SessionHarnessOptions {
    doc?: Partial<DocumentDto>;
    conflictDoc?: DocumentDto | null;
    drafts?: MemoryDraftStorage;
    userId?: string;
    documentId?: string;
    onPatch?: (
        payload: PatchPayload,
        doc: DocumentDto,
    ) => Promise<DocumentDto> | DocumentDto | undefined;
    onPost?: (
        path: string,
        payload: Record<string, unknown>,
    ) => Promise<DocumentDto> | DocumentDto | undefined;
    onGet?: (
        path: string,
        doc: DocumentDto,
    ) => Promise<unknown> | unknown | undefined;
    extra?: Partial<CreateDocumentSessionOptions>;
}

function createHarness(opts: SessionHarnessOptions = {}) {
    const drafts = opts.drafts ?? new MemoryDraftStorage();
    const documentId = opts.documentId ?? opts.doc?.id ?? "doc-1";
    let currentDoc = makeDocumentDto({ id: documentId, ...opts.doc });
    const patches: PatchPayload[] = [];
    const posts: { path: string; body: Record<string, unknown> }[] = [];

    const request = <T>(path: string, init?: RequestInit): Promise<T> => {
        const method = init?.method ?? "GET";
        if (method === "PATCH") {
            const payload = JSON.parse(init?.body as string) as PatchPayload;
            patches.push(payload);
            if (opts.onPatch) {
                const custom = opts.onPatch(payload, currentDoc);
                if (custom !== undefined) {
                    if (custom instanceof Promise) {
                        return custom as unknown as Promise<T>;
                    }
                    currentDoc = custom;
                    return Promise.resolve(custom as unknown as T);
                }
            }
            if (opts.conflictDoc && payload.origin !== "conflict_resolution") {
                return Promise.reject(
                    new ApiError(409, "Conflict", {
                        currentDocument: opts.conflictDoc,
                    }),
                );
            }
            const base = payload.origin === "conflict_resolution" &&
                    opts.conflictDoc
                ? opts.conflictDoc
                : currentDoc;
            currentDoc = {
                ...base,
                title: payload.title !== undefined ? payload.title : base.title,
                body: payload.body ?? base.body,
                isHomeFixed: payload.isHomeFixed ?? base.isHomeFixed,
                version: payload.version + 1,
            };
            return Promise.resolve(currentDoc as unknown as T);
        }
        if (method === "POST") {
            const payload = JSON.parse(init?.body as string) as Record<
                string,
                unknown
            >;
            posts.push({ path, body: payload });
            if (opts.onPost) {
                const custom = opts.onPost(path, payload);
                if (custom !== undefined) {
                    return Promise.resolve(custom) as Promise<T>;
                }
            }
            return Promise.resolve(
                makeDocumentDto({
                    id: "new-doc-42",
                    title: (payload.title as string | undefined) ?? "",
                    body: (payload.body as string | undefined) ?? "",
                }) as unknown as T,
            );
        }
        if (path.startsWith("/api/document-operations/"))
            return Promise.resolve(null as T);
        if (opts.onGet) {
            const custom = opts.onGet(path, currentDoc);
            if (custom !== undefined) {
                return Promise.resolve(custom) as Promise<T>;
            }
        }
        return Promise.resolve(currentDoc as unknown as T);
    };

    const session = createDocumentSession({
        userId: opts.userId ?? "user-1",
        documentId,
        drafts,
        request,
        ...opts.extra,
    });

    return {
        session,
        drafts,
        patches,
        posts,
        getDoc: () => currentDoc,
        setDoc: (doc: DocumentDto) => {
            currentDoc = doc;
        },
    };
}

test("HTTP LAN: opening and saving an existing document without crypto.randomUUID", async () => {
    vi.stubGlobal("crypto", {
        getRandomValues: crypto.getRandomValues.bind(crypto),
    });
    try {
        const { session, getDoc } = createHarness({ doc: { body: "原文" } });
        await session.load();
        assertEquals(session.getSnapshot().body, "原文");
        session.edit({ body: "修改后的正文" });
        assert(await session.save("manual"));
        assertEquals(getDoc().body, "修改后的正文");
        await session.destroy();
    } finally {
        vi.unstubAllGlobals();
    }
});

test("a relock while opening invalidates the in-flight plaintext before an unlocked editor exists", async () => {
    const events = createMockEvents();
    const first = Promise.withResolvers<DocumentDto>();
    const started = Promise.withResolvers<void>();
    let reads = 0;
    const { session } = createHarness({
        extra: { events: events.events },
        onGet() {
            if (++reads === 1) {
                started.resolve();
                return first.promise;
            }
            return makeDocumentDto({ isLocked: true, locked: true, body: "" });
        },
    });
    const displayed: string[] = [];
    session.subscribe(() => displayed.push(session.getSnapshot().body));
    const opening = session.load();
    await started.promise;
    events.lock("unrelated");
    events.lock("doc-1");
    first.resolve(makeDocumentDto({ isLocked: true, locked: false, body: "expired plaintext" }));
    await opening;
    await flush();
    assertEquals(reads, 2);
    assertEquals(session.getSnapshot().document?.locked, true);
    assert(!displayed.includes("expired plaintext"));
    await session.destroy();
});

test("a 423 during first decryption leaves a retryable gate rather than an empty loading screen", async () => {
    let first = true;
    const { session } = createHarness({
        onGet() {
            if (first) {
                first = false;
                return Promise.reject(new ApiError(423, "locked"));
            }
            return makeDocumentDto({ isLocked: true, locked: true, body: "" });
        },
    });
    await assertRejects(() => session.load());
    assertEquals(session.getSnapshot().loading, false);
    assert(session.getSnapshot().error);
    await session.load();
    assertEquals(session.getSnapshot().document?.locked, true);
    await session.destroy();
});

test("remote conflict adoption keeps a reviewed draft's attachment guard", async () => {
    const events = createMockEvents();
    const drafts = new MemoryDraftStorage();
    drafts.setDirect(DRAFT_KEY, makeDraft({ body: "reviewed", reviewFingerprint: "a".repeat(64) }));
    const { session, patches, setDoc } = createHarness({
        drafts,
        extra: { events: events.events },
        onGet: (path) => path.endsWith("/2/editing") ? { current: true, fingerprint: "b".repeat(64) } : undefined,
    });
    await session.load();
    setDoc(makeDocumentDto({ version: 2, body: "remote" }));
    events.emit("doc-1", 2);
    await flush();
    assertEquals(session.getSnapshot().body, "reviewed");
    assertEquals(await session.resolveConflict("local"), "doc-1");
    assertEquals(patches[0].reviewFingerprint, "b".repeat(64));
    await session.destroy();
});

test("lock receipt and SSE share one pending read without losing the restriction watermark", async () => {
    const events = createMockEvents();
    const reload = Promise.withResolvers<DocumentDto>();
    let reads = 0;
    const { session } = createHarness({
        extra: { events: events.events },
        onGet: () => ++reads === 1 ? undefined : reload.promise,
    });
    await session.load();
    const locked = makeDocumentDto({ version: 4, isLocked: true, locked: false, body: "private" });
    session.receiveLockReceipt(locked);
    await flush();
    events.emit("doc-1", 4, true);
    events.emit("doc-1", 3, true);
    await flush();
    assertEquals(reads, 2);
    assertEquals(session.getSnapshot().restrictionPending, true);
    reload.resolve(locked);
    await flush();
    assertEquals(session.getSnapshot().restrictionPending, false);
    assertEquals(session.getSnapshot().body, "private");
    await session.destroy();
});

test("leaving a restricted editor rejects the authorized read even without relock SSE", async () => {
    const authorized = Promise.withResolvers<DocumentDto>();
    const gate = makeDocumentDto({ version: 2, isLocked: true, locked: true, body: "" });
    let reads = 0;
    const { session } = createHarness({
        onGet: () => {
            if (++reads === 2) return authorized.promise;
            if (reads === 3) return gate;
        },
    });
    await session.load();
    session.receiveLockReceipt(gate);
    await flush();
    session.discardPrivateChanges();
    await flush();
    authorized.resolve({ ...gate, locked: false, body: "stale authorization" });
    await flush();
    assertEquals(session.getSnapshot().document?.locked, true);
    assertEquals(session.getSnapshot().body, "");
    await session.destroy();
});

test("a sidebar unlock verifies access without deleting a new public draft from another window", async () => {
    const events = createDocumentEventSubscriptions(undefined, { scheduleConnect: () => () => {} });
    const fresh = Promise.withResolvers<DocumentDto>();
    let reads = 0;
    const { session, drafts } = createHarness({
        doc: { isLocked: true, locked: true, body: "" },
        extra: { events },
        onGet: () => ++reads === 1 ? undefined : fresh.promise,
    });
    await session.load();
    const pending = makeDraft({ version: 2, body: "unsynced in another window" });
    drafts.setDirect(DRAFT_KEY, pending);
    const receipt = makeDocumentDto({ version: 2, body: "stale receipt" });
    events.publishUnlock(receipt);
    assertEquals(session.getSnapshot().body, "");
    fresh.resolve({ ...receipt, body: "verified" });
    await flush();
    assertEquals(session.getSnapshot().body, "verified");
    assertEquals(session.getSnapshot().draft?.body, pending.body);
    assertEquals(drafts.getDraft()?.body, pending.body);
    await session.destroy();
    events.dispose();
});

test("a delayed password POST blocks leaving; a lost response still requires a status check", async () => {
    for (const failure of [new ApiError(403, "wrong password"), new TypeError("response lost")]) {
        const { session } = createHarness({ doc: { isLocked: true, locked: true, body: "" } });
        await session.load();
        const request = Promise.withResolvers<void>();
        const grant = session.verifyPasswordGrant(() => request.promise);
        let settled = false;
        const leave = session.waitForPasswordGrant().then(() => { settled = true; });
        await flushMicrotasks();
        assertEquals(session.getSnapshot().restrictionPending, true);
        assertEquals(settled, false);
        request.reject(failure);
        await assertRejects(() => grant);
        await leave;
        assertEquals(session.getSnapshot().restrictionPending, failure instanceof TypeError);
        await session.destroy();
    }
});

test("a failed relock redacts the editor without releasing the next leave or accepting a wrong password", async () => {
    const { session } = createHarness({ doc: { isLocked: true, locked: false, body: "private" } });
    await session.load();
    const post = Promise.withResolvers<boolean>();
    const first = session.relockPending(() => post.promise);
    assertEquals(session.getSnapshot().body, "");
    assertEquals(session.getSnapshot().restrictionPending, true);
    post.resolve(false);
    assertEquals(await first, false);
    await assertRejects(() => session.verifyPasswordGrant(() => Promise.reject(new ApiError(403, "wrong"))));
    assertEquals(session.getSnapshot().restrictionPending, true);
    assertEquals(await session.relockPending(async () => true), true);
    assertEquals(session.getSnapshot().restrictionPending, false);
    assertEquals(session.getSnapshot().document?.locked, true);
    await session.destroy();
});
test("password grant is guarded before the body loads and relocking rejects that read", async () => {
    const authorized = Promise.withResolvers<DocumentDto>();
    let reads = 0;
    const { session } = createHarness({
        doc: { isLocked: true, locked: true, body: "" },
        onGet: () => ++reads === 2 ? authorized.promise : undefined,
    });
    await session.load();
    await session.verifyPasswordGrant(async () => {});
    assertEquals(session.getSnapshot().restrictionPending, true);
    await flushMicrotasks();
    assertEquals(await session.relockPending(async () => true), true);
    authorized.resolve(makeDocumentDto({ isLocked: true, locked: false, body: "late secret" }));
    await flush();
    assertEquals(session.getSnapshot().document?.locked, true);
    assertEquals(session.getSnapshot().body, "");
    await session.destroy();
});

test("a lock prepared in another editor or account cannot dispatch after switching", async () => {
    const events = createDocumentEventSubscriptions(undefined, { scheduleConnect: () => () => {} });
    const first = createHarness({ extra: { events } }).session;
    await first.load();
    const beforeSwitch = await events.prepareLock("doc-1");
    await first.destroy();
    const next = createHarness({ extra: { events } }).session;
    await next.load();
    await assertRejects(async () => beforeSwitch());
    const beforeLogout = await events.prepareLock("doc-1");
    events.dispose();
    await assertRejects(async () => beforeLogout());
    events.publishUnlock({ id: "doc-1", version: 2, updatedAt: 1 });
    assertEquals(next.getSnapshot().restrictionPending, false);
    await next.destroy();
});

test("locking requires saved input unchanged through the save and password setup", async () => {
    const events = createDocumentEventSubscriptions(undefined, { scheduleConnect: () => () => {} });
    const saving = Promise.withResolvers<DocumentDto>();
    let writes = 0;
    const { session, drafts } = createHarness({
        extra: { events },
        onPatch: () => {
            if (++writes === 1) throw new TypeError("offline");
            if (writes === 2) return saving.promise;
        },
    });
    await session.load();
    session.edit({ body: "first" });
    await assertRejects(() => events.prepareLock("doc-1"));
    assertEquals(drafts.getDraft()?.body, "first");
    const pending = events.prepareLock("doc-1");
    await flush();
    session.edit({ body: "second" });
    saving.resolve(makeDocumentDto({ version: 2, body: "first" }));
    await assertRejects(() => pending);
    assertEquals(session.getSnapshot().body, "second");
    const verify = await events.prepareLock("doc-1");
    assertEquals(verify(), session.getSnapshot().document?.version);
    session.edit({ body: "third" });
    await assertRejects(async () => verify());
    await session.destroy();
    events.dispose();
});

test("permanent unlock verifies the current grant and rejects a delayed public receipt after relock", async () => {
    for (const sseFirst of [false, true]) {
        for (const relocked of [false, true]) {
            const events = createMockEvents();
            const initial = Promise.withResolvers<DocumentDto>();
            const fresh = Promise.withResolvers<DocumentDto>();
            let reads = 0;
            const { session, drafts } = createHarness({
                doc: { isLocked: true, locked: false },
                extra: { events: events.events },
                onGet: () => {
                    if (++reads === 1) return;
                    return sseFirst && reads === 2 ? initial.promise : fresh.promise;
                },
            });
            await session.load();
            const changed = makeDocumentDto({ version: 2, body: "public", isLocked: false, locked: false });
            if (sseFirst) {
                events.emit("doc-1", 2);
                await flush();
            }
            session.receiveLockReceipt(changed);
            if (!sseFirst) events.emit("doc-1", 2);
            initial.resolve(changed);
            await flush();
            assertEquals(session.getSnapshot().restrictionPending, true);
            assertEquals(session.getSnapshot().body, "");
            session.edit({ body: "must not be accepted before verification" });
            fresh.resolve(relocked
                ? { ...changed, version: 3, isLocked: true, locked: true, body: "" }
                : changed);
            await flush();
            assertEquals(session.getSnapshot().document?.locked, relocked);
            assertEquals(session.getSnapshot().body, relocked ? "" : "public");
            session.edit({ body: "public edit" });
            await flush();
            assertEquals(session.getSnapshot().body, relocked ? "" : "public edit");
            if (relocked) assertEquals(await drafts.read(DRAFT_KEY), undefined);
            await session.destroy();
        }
    }
});

test("a pending relock cannot accept an earlier authorized load; a failed relock refreshes access", async () => {
    for (const success of [true, false]) {
        const authorized = Promise.withResolvers<DocumentDto>();
        const relock = Promise.withResolvers<boolean>();
        const secret = makeDocumentDto({ version: 2, isLocked: true, locked: false, body: "secret" });
        const gate = { ...secret, locked: true, body: "" };
        let reads = 0;
        const { session } = createHarness({
            onGet: () => {
                if (++reads === 1) return;
                if (reads === 2) return authorized.promise;
                return success ? gate : secret;
            },
        });
        await session.load();
        session.receiveLockReceipt(secret);
        await flush();
        const result = session.relockPending(() => relock.promise);
        authorized.resolve(secret);
        await flush();
        assertEquals(session.getSnapshot().body, "");
        assertEquals(session.getSnapshot().restrictionPending, true);
        relock.resolve(success);
        assertEquals(await result, success);
        await flush();
        assertEquals(session.getSnapshot().document?.locked, success);
        assertEquals(session.getSnapshot().body, success ? "" : "secret");
        await session.destroy();
    }
});

test("late lock and permanent unlock receipts never reload over edits made after SSE", async () => {
    for (const isLocked of [true, false]) {
        const events = createMockEvents();
        const changed = makeDocumentDto({ version: 2, isLocked, locked: false, body: "before" });
        let reads = 0;
        const { session } = createHarness({
            doc: { isLocked: !isLocked, locked: false },
            extra: { events: events.events },
            onGet: () => ++reads === 1 ? undefined : changed,
        });
        await session.load();
        events.emit("doc-1", 2, isLocked);
        await flush();
        assertEquals(session.getSnapshot().document?.isLocked, isLocked);
        session.edit({ body: "after" });
        session.receiveLockReceipt(changed);
        await flush();
        assertEquals(reads, 2);
        assertEquals(session.getSnapshot().body, "after");
        assertEquals(session.getSnapshot().saveStatus, "dirty");
        await session.destroy();
    }
});

test("restricted notifications hide bytes synchronously and defeat an older read even offline", async () => {
    const events = createMockEvents();
    const late = Promise.withResolvers<DocumentDto>();
    let reads = 0;
    const { session, drafts, patches } = createHarness({
        doc: { body: "old text", title: "old title" },
        extra: { events: events.events },
        onGet: () => {
            reads++;
            if (reads === 2) return late.promise;
            if (reads === 3) return Promise.reject(new TypeError("offline"));
            if (reads === 4) return makeDocumentDto({ version: 3, body: "", isLocked: true, locked: true });
        },
    });
    await session.load();
    session.edit({ body: "unpublished" });
    events.emit("doc-1", 2);
    await flushMicrotasks();
    events.emit("doc-1", 3, true);
    assertEquals(session.getSnapshot().body, "");
    assertEquals(session.getSnapshot().title, "");
    assertEquals(session.getSnapshot().document, null);
    assertEquals(session.getSnapshot().draft, null);
    session.edit({ body: "late edit" });
    await flush();
    assert(session.getSnapshot().error);
    assertEquals(await session.save("manual"), false);
    assertEquals(drafts.getDraft(DRAFT_KEY), undefined);
    assertEquals(patches, []);
    await session.load({ force: true });
    late.resolve(makeDocumentDto({ version: 2, body: "late bytes" }));
    await flush();
    assertEquals(session.getSnapshot().document?.locked, true);
    assertEquals(session.getSnapshot().body, "");
    assertEquals(session.getSnapshot().conflict, null);
    await session.destroy();
});

test("a missing historical snapshot preserves private edits but document 404 revokes them", async () => {
    let missingVersion = true;
    const { session } = createHarness({
        doc: { isLocked: true, locked: false, body: "initial" },
        onGet: (path) => path.includes("/versions/")
            ? Promise.reject(new ApiError(404, "missing", missingVersion ? { reason: "version_missing" } : undefined))
            : undefined,
    });
    await session.load();
    session.edit({ body: "unsaved private input" });
    await assertRejects(() => session.versionDetail(1));
    assertEquals(session.getSnapshot().body, "unsaved private input");
    assertEquals(session.getSnapshot().saveStatus, "dirty");
    missingVersion = false;
    await assertRejects(() => session.versionDetail(1));
    assertEquals(session.getSnapshot().body, "");
    assertEquals(session.getSnapshot().document, null);
    await session.destroy();
});

test("resolving reviewed edits rechecks the conflict version and carries a fresh attachment basis", async () => {
    let current = false;
    const { session, patches } = createHarness({
        conflictDoc: makeDocumentDto({ version: 2, body: "from elsewhere" }),
        onGet: (path) => path.endsWith("/2/editing")
            ? { current, fingerprint: "b".repeat(64) }
            : undefined,
    });
    await session.load();
    assert(session.applyReviewed("a".repeat(64), () => {
        session.edit({ body: "a reviewed change" });
        return true;
    }));
    assertEquals(await session.save("manual"), false);
    assertEquals(await session.resolveConflict("local"), null);
    assertEquals(patches.length, 1);
    assertEquals(session.getSnapshot().body, "a reviewed change");
    current = true;
    assertEquals(await session.resolveConflict("local"), "doc-1");
    assertEquals(patches[1].version, 2);
    assertEquals(patches[1].reviewFingerprint, "b".repeat(64));
    await session.destroy();
});

test("reviewed replacements recheck remote assets, carry their basis through recovery, then retire it", async () => {
    const drafts = new MemoryDraftStorage();
    let fingerprint = "a".repeat(64);
    const onGet = (path: string) =>
        path.endsWith("/editing") ? { current: true, fingerprint } : undefined;
    const first = createHarness({
        drafts,
        onGet,
        doc: { body: "initial" },
        onPatch() {
            return Promise.reject(new Error("offline"));
        },
    });
    await first.session.load();
    first.session.edit({ body: "prior legal edit" });
    const stale = await prepareDocumentReview(first.session);
    fingerprint = "b".repeat(64);
    assertEquals(
        await stale.accept(() => {
            first.session.edit({ body: "must not run" });
            return true;
        }),
        false,
    );
    assertEquals(first.session.getSnapshot().body, "prior legal edit");
    const valid = await prepareDocumentReview(first.session);
    assert(
        await valid.accept(() => {
            first.session.edit({ body: "new replacement" });
            return true;
        }),
    );
    assertEquals(await first.session.save("manual"), false);
    await first.session.destroy();
    const next = createHarness({ drafts, onGet, doc: { body: "initial" } });
    await next.session.load();
    await assertRejects(() => prepareDocumentReview(next.session));
    next.session.applyDraft();
    assert(await next.session.save("manual"));
    assertEquals(next.getDoc().body, "new replacement");
    assertEquals(next.patches[0].reviewFingerprint, fingerprint);
    next.session.edit({ body: "later edit" });
    assert(await next.session.save("manual"));
    assertEquals(next.patches[1].reviewFingerprint, undefined);
    await next.session.destroy();
});

test("Session initialization and snapshot immutability contract", () => {
    const { session } = createHarness();
    const snap1 = session.getSnapshot();

    let notifyCount = 0;
    const unsubscribe = session.subscribe(() => {
        notifyCount++;
    });

    session.edit({ title: "New title" });
    const snap2 = session.getSnapshot();

    assertNotEquals(snap1, snap2);
    assertEquals(snap2.title, "New title");
    assertEquals(snap2.saveStatus, "dirty");
    assertEquals(notifyCount, 1);

    unsubscribe();
    session.edit({ title: "Another title" });
    assertEquals(notifyCount, 1);
});

test("load() GET body once and deduplicates concurrent calls", async () => {
    let getCallCount = 0;
    const { session } = createHarness({
        onGet: (path, doc) => {
            if (path !== "/api/documents/doc-1") {
                return Promise.reject(new Error(`Unexpected path: ${path}`));
            }
            getCallCount++;
            return doc;
        },
    });

    await Promise.all([session.load(), session.load(), session.load()]);
    assertEquals(getCallCount, 1);
    await session.load();
    assertEquals(getCallCount, 1);

    const snapshot = session.getSnapshot();
    assertEquals(snapshot.document?.id, "doc-1");
    assertEquals(snapshot.title, "Initial Title");
    assertEquals(snapshot.body, "Initial body content");
    assertEquals(snapshot.saveStatus, "saved");
    assertEquals(snapshot.loading, false);
    assertEquals(snapshot.error, null);
});

test("load() handles error and allows retry", async () => {
    let failFirst = true;
    const { session } = createHarness({
        onGet: (_path, doc) => {
            if (failFirst) {
                failFirst = false;
                return Promise.reject(new Error("Network offline"));
            }
            return doc;
        },
    });

    await assertRejects(() => session.load(), Error, "Network offline");
    const snapFail = session.getSnapshot();
    assertEquals(snapFail.loading, false);
    assertEquals(snapFail.error, "Network offline");
    assertEquals(snapFail.document, null);

    await session.load();
    const snapOk = session.getSnapshot();
    assertEquals(snapOk.loading, false);
    assertEquals(snapOk.error, null);
    assertEquals(snapOk.document?.id, "doc-1");
});

test("Draft isolation: keys include userId and documentId", async () => {
    const drafts = new MemoryDraftStorage();
    const sessionA = createHarness({ userId: "user-A", drafts }).session;
    const sessionB = createHarness({ userId: "user-B", drafts }).session;

    await Promise.all([sessionA.load(), sessionB.load()]);
    sessionA.edit({ title: "User A edit" });
    sessionB.edit({ title: "User B edit" });

    const draftA = drafts.getDraft("text:document:draft:user-A:doc-1");
    const draftB = drafts.getDraft("text:document:draft:user-B:doc-1");
    assert(draftA !== undefined && draftB !== undefined);
    assertEquals(draftA.title, "User A edit");
    assertEquals(draftB.title, "User B edit");
});

test("Draft validation rejects missing identity or corrupt versions/timestamps", async () => {
    const base = makeDraft();
    const { userId: _u, ...noUser } = base;
    const { documentId: _d, ...noDoc } = base;
    const corruptDrafts: unknown[] = [
        null,
        "string-draft",
        noUser,
        noDoc,
        { ...base, userId: "other-user" },
        { ...base, version: -1 },
        { ...base, version: 1.5 },
        { ...base, version: NaN },
        { ...base, updatedAt: -5 },
        { ...base, updatedAt: NaN },
        { ...base, title: "a".repeat(201) },
    ];

    for (const corrupt of corruptDrafts) {
        const drafts = new MemoryDraftStorage();
        drafts.setDirect(DRAFT_KEY, corrupt);
        const { session } = createHarness({ drafts });
        await session.load();

        assertEquals(session.getSnapshot().draft, null);
        assertEquals(drafts.hasKey(), false);
        assertEquals(session.getSnapshot().document?.id, "doc-1");
    }
});

test("Equal draft clears on load; stale/newer draft offers recover", async () => {
    const drafts = new MemoryDraftStorage();
    const doc = { version: 5, title: "Server Title", body: "Server Body" };

    // Case 1: Equal draft -> cleared
    drafts.setDirect(
        DRAFT_KEY,
        makeDraft({ ...doc, updatedAt: 2000 }),
    );
    const s1 = createHarness({ doc, drafts }).session;
    await s1.load();
    assertEquals(s1.getSnapshot().draft, null);
    assertEquals(drafts.hasKey(), false);

    // Case 2: Stale draft (version 4 < 5) with different content -> offered
    drafts.setDirect(
        DRAFT_KEY,
        makeDraft({
            title: "Stale Local Title",
            body: "Stale Local Body",
            version: 4,
            updatedAt: 1500,
        }),
    );
    const s2 = createHarness({ doc, drafts }).session;
    await s2.load();
    const snap2 = s2.getSnapshot();
    assertEquals(snap2.title, "Server Title");
    assertEquals(snap2.body, "Server Body");
    assertEquals(snap2.draft?.title, "Stale Local Title");

    // Case 3: Discard draft
    drafts.setDirect(
        DRAFT_KEY,
        makeDraft({
            title: "Unwanted Draft",
            body: "Unwanted Body",
            version: 5,
            updatedAt: 2500,
        }),
    );
    const s3 = createHarness({ doc, drafts }).session;
    await s3.load();
    assert(s3.getSnapshot().draft !== null);
    await s3.discardDraft();
    assertEquals(s3.getSnapshot().draft, null);
    assertEquals(drafts.hasKey(), false);
});

test("Stale draft apply enters conflict without autosave PATCH to protect server body", () =>
    withFakeTimers(async (time) => {
        const drafts = new MemoryDraftStorage();
        drafts.setDirect(
            DRAFT_KEY,
            makeDraft({
                title: "Stale Draft Title",
                body: "Stale Draft Body",
                version: 4,
                updatedAt: 1500,
            }),
        );
        const { session, patches } = createHarness({
            doc: { version: 5, title: "Server V5", body: "Server Body V5" },
            drafts,
        });

        await session.load();
        assert(session.getSnapshot().draft !== null);
        session.applyDraft();

        const snap = session.getSnapshot();
        assertEquals(snap.title, "Stale Draft Title");
        assertEquals(snap.body, "Stale Draft Body");
        assertEquals(snap.saveStatus, "conflict");
        assertEquals(snap.conflict?.version, 5);
        assertEquals(snap.draft, null);

        await time.tick(3000);
        assertEquals(patches.length, 0);

        assertEquals(await session.resolveConflict("local"), "doc-1");
        assertEquals(patches.length, 1);
        assertEquals(session.getSnapshot().saveStatus, "saved");
    }));

test("Equal/newer draft apply marks dirty and schedules autosave", () =>
    withFakeTimers(async (time) => {
        const drafts = new MemoryDraftStorage();
        drafts.setDirect(
            DRAFT_KEY,
            makeDraft({
                title: "Newer Draft Title",
                body: "Newer Draft Body",
                version: 5,
                updatedAt: 2500,
            }),
        );
        const { session, patches } = createHarness({
            doc: { version: 5, title: "Server V5", body: "Server Body V5" },
            drafts,
        });

        await session.load();
        session.applyDraft();
        assertEquals(session.getSnapshot().saveStatus, "dirty");

        await time.tick(AUTOSAVE_DEBOUNCE_MS);
        assertEquals(patches.length, 1);
        assertEquals(session.getSnapshot().saveStatus, "saved");
    }));

test("Edits during conflict preserve conflict saveStatus and do not schedule autosave", () =>
    withFakeTimers(async (time) => {
        const { session, drafts, patches } = createHarness({
            doc: { version: 2 },
            conflictDoc: makeDocumentDto({ version: 5 }),
        });

        await session.load();
        session.edit({ body: "Trigger conflict" });
        await session.save();
        assertEquals(session.getSnapshot().saveStatus, "conflict");
        assertEquals(session.getSnapshot().conflict?.version, 5);

        session.edit({ body: "More typing while in conflict" });
        assertEquals(session.getSnapshot().saveStatus, "conflict");
        assert(session.getSnapshot().conflict !== null);

        await time.tick(3000);
        assertEquals(patches.length, 1);
        assertEquals(
            drafts.getDraft()?.body,
            "More typing while in conflict",
        );
    }));

test("Autosave 1500ms debounce and blur flush", () =>
    withFakeTimers(async (time) => {
        const { session, drafts, patches } = createHarness();
        await session.load();
        session.edit({ body: "Edit 1" });
        assertEquals(drafts.getDraft()?.body, "Edit 1");

        await time.tick(1000);
        assertEquals(patches.length, 0);

        session.edit({ body: "Edit 2" });
        await time.tick(1000);
        assertEquals(patches.length, 0);

        await time.tick(500);
        assertEquals(patches.length, 1);
        assertEquals(patches[0].origin, "autosave");
        assertEquals(patches[0].body, "Edit 2");
        assertEquals(session.getSnapshot().saveStatus, "saved");
        assertEquals(session.getSnapshot().document?.version, 2);

        session.edit({ body: "Edit 3" });
        assertEquals(session.getSnapshot().saveStatus, "dirty");

        assert(await session.save());
        assertEquals(patches.length, 2);
        assertEquals(session.getSnapshot().saveStatus, "saved");
        assertEquals(patches[1].body, "Edit 3");
    }));

test("IME composition holds autosave until composition finishes", () =>
    withFakeTimers(async (time) => {
        const { session, patches } = createHarness();
        await session.load();

        session.setComposing(true);
        session.edit({ body: "拼音中..." });
        await time.tick(3000);
        assertEquals(patches.length, 0);

        session.setComposing(false);
        await time.tick(1000);
        assertEquals(patches.length, 0);

        await time.tick(500);
        assertEquals(patches.length, 1);
        assertEquals(session.getSnapshot().saveStatus, "saved");
    }));

test("Manual save creates version even when unchanged; autosave unchanged is no-op", async () => {
    const { session, patches } = createHarness();
    await session.load();
    assertEquals(session.getSnapshot().saveStatus, "saved");

    assert(await session.save("autosave"));
    assertEquals(patches.length, 0);

    assert(await session.save("manual"));
    assertEquals(patches.length, 1);
    assertEquals(patches[0].origin, "manual");
    assertEquals(session.getSnapshot().document?.version, 2);
});

test("Consumer data-loss guard: save() never returns true on conflict or error", async () => {
    let networkFail = true;
    const { session } = createHarness({
        onPatch: () =>
            networkFail
                ? Promise.reject(new TypeError("Failed to fetch"))
                : makeDocumentDto({ version: 2 }),
    });

    await session.load();
    session.edit({ body: "Unsaved work" });

    assertEquals(await session.save("autosave"), false);
    assertEquals(session.getSnapshot().saveStatus, "error");
    assertEquals(session.getSnapshot().error, "保存文档失败");
    assertEquals(await session.save("autosave"), false);

    networkFail = false;
    assertEquals(await session.save("manual"), true);
    assertEquals(session.getSnapshot().saveStatus, "saved");
});

test("In-flight edits during save are not lost and automatically debounced", () =>
    withFakeTimers(async (time) => {
        let pending = Promise.withResolvers<DocumentDto>();
        const { session, patches } = createHarness({
            onPatch: () => {
                pending = Promise.withResolvers<DocumentDto>();
                return pending.promise;
            },
        });

        await session.load();
        session.edit({ body: "Save 1 content" });
        const savePromise = session.save("manual");
        assertEquals(session.getSnapshot().saveStatus, "saving");

        session.edit({ body: "Save 1 content + in-flight keystroke" });
        pending.resolve(
            makeDocumentDto({ version: 2, body: "Save 1 content" }),
        );
        await savePromise;

        assertEquals(session.getSnapshot().document?.version, 2);
        assertEquals(session.getSnapshot().saveStatus, "dirty");

        await time.tick(AUTOSAVE_DEBOUNCE_MS);
        assertEquals(patches.length, 2);

        pending.resolve(
            makeDocumentDto({
                version: 3,
                body: "Save 1 content + in-flight keystroke",
            }),
        );
        await flushMicrotasks();
        assertEquals(session.getSnapshot().document?.version, 3);
        assertEquals(session.getSnapshot().saveStatus, "saved");
    }));

test("Conflict 409 preserves local draft in storage and sets conflict state", async () => {
    const serverConflictDoc = makeDocumentDto({
        version: 5,
        title: "Server Updated Title",
        body: "Server Updated Body",
    });
    const { session, drafts } = createHarness({
        doc: { version: 2 },
        conflictDoc: serverConflictDoc,
    });

    await session.load();
    session.edit({
        title: "My Local Conflict Title",
        body: "My Local Conflict Body",
    });

    assertEquals(await session.save(), false);
    const snapshot = session.getSnapshot();
    assertEquals(snapshot.saveStatus, "conflict");
    assertEquals(snapshot.conflict?.version, 5);
    assertEquals(snapshot.conflict?.title, "Server Updated Title");

    const savedDraft = drafts.getDraft();
    assertEquals(savedDraft?.title, "My Local Conflict Title");
    assertEquals(savedDraft?.body, "My Local Conflict Body");
    assertEquals(await session.save("autosave"), false);
});

test("Conflict resolution: 'server' choice", async () => {
    const { session, drafts } = createHarness({
        doc: { version: 2 },
        conflictDoc: makeDocumentDto({
            version: 5,
            title: "Server Version",
            body: "Server Content",
        }),
    });

    await session.load();
    session.edit({ title: "Local Edits" });
    await session.save();
    assertEquals(session.getSnapshot().saveStatus, "conflict");

    assertEquals(await session.resolveConflict("server"), "doc-1");
    const snapshot = session.getSnapshot();
    assertEquals(snapshot.saveStatus, "saved");
    assertEquals(snapshot.conflict, null);
    assertEquals(snapshot.title, "Server Version");
    assertEquals(snapshot.body, "Server Content");
    assertEquals(snapshot.document?.version, 5);
    assertEquals(drafts.hasKey(), false);
});

test("Conflict resolution: 'local' choice with origin conflict_resolution", async () => {
    const { session, drafts, patches } = createHarness({
        doc: { version: 2 },
        conflictDoc: makeDocumentDto({
            version: 5,
            title: "Server Title",
            body: "Server Body",
        }),
    });

    await session.load();
    session.edit({
        title: "My Local Override",
        body: "My Local Override Body",
    });
    await session.save();
    assertEquals(session.getSnapshot().saveStatus, "conflict");

    assertEquals(await session.resolveConflict("local"), "doc-1");
    const resolutionPatch = patches.at(-1);
    assertEquals(resolutionPatch?.origin, "conflict_resolution");
    assertEquals(resolutionPatch?.version, 5);

    const snapshot = session.getSnapshot();
    assertEquals(snapshot.saveStatus, "saved");
    assertEquals(snapshot.conflict, null);
    assertEquals(snapshot.title, "My Local Override");
    assertEquals(snapshot.document?.version, 6);
    assertEquals(drafts.hasKey(), false);
});

test("Failed local conflict resolution preserves draft and can be retried", async () => {
    let failResolution = true;
    const { session, drafts } = createHarness({
        conflictDoc: makeDocumentDto({
            version: 5,
            title: "Server title",
            body: "Server body",
        }),
        onPatch: (payload) => {
            if (payload.origin === "conflict_resolution" && failResolution) {
                failResolution = false;
                return Promise.reject(new Error("Resolution offline"));
            }
            return undefined;
        },
    });

    await session.load();
    session.edit({ title: "Local draft", body: "Unsaved local body" });
    assertEquals(await session.save(), false);

    assertEquals(await session.resolveConflict("local"), null);
    const failed = session.getSnapshot();
    assertEquals(failed.saveStatus, "conflict");
    assertEquals(failed.error, "Resolution offline");
    assertEquals(failed.conflict?.version, 5);
    assertEquals(failed.title, "Local draft");
    assertEquals(failed.body, "Unsaved local body");
    assertEquals(drafts.getDraft()?.title, "Local draft");
    assertEquals(drafts.getDraft()?.body, "Unsaved local body");
    assertEquals(drafts.getDraft()?.version, 1);

    assertEquals(await session.resolveConflict("local"), "doc-1");
    const retried = session.getSnapshot();
    assertEquals(retried.saveStatus, "saved");
    assertEquals(retried.error, null);
    assertEquals(retried.conflict, null);
    assertEquals(retried.body, "Unsaved local body");
    assertEquals(drafts.hasKey(), false);
});

test("Failed save-as-new conflict resolution preserves draft for retry", async () => {
    let failCreate = true;
    const { session, drafts } = createHarness({
        conflictDoc: makeDocumentDto({
            version: 5,
            title: "Server title",
            body: "Server body",
        }),
        onPost: () => {
            if (failCreate) {
                failCreate = false;
                return Promise.reject(new Error("Create offline"));
            }
            return undefined;
        },
    });

    await session.load();
    session.edit({ title: "Forked draft", body: "Forked body" });
    assertEquals(await session.save(), false);

    assertEquals(await session.resolveConflict("new"), null);
    const failed = session.getSnapshot();
    assertEquals(failed.saveStatus, "conflict");
    assertEquals(failed.error, "Create offline");
    assertEquals(failed.title, "Forked draft");
    assertEquals(failed.body, "Forked body");
    assertEquals(drafts.getDraft()?.title, "Forked draft");
    assertEquals(drafts.getDraft()?.body, "Forked body");
    assertEquals(drafts.getDraft()?.version, 1);

    assertEquals(await session.resolveConflict("new"), "new-doc-42");
    const retried = session.getSnapshot();
    assertEquals(retried.saveStatus, "saved");
    assertEquals(retried.error, null);
    assertEquals(retried.conflict, null);
    assertEquals(retried.body, "Server body");
    assertEquals(drafts.hasKey(), false);
});

test("In-flight edits during resolveConflict local are preserved as dirty without data loss", () =>
    withFakeTimers(async () => {
        const pending = Promise.withResolvers<DocumentDto>();
        const { session, drafts } = createHarness({
            doc: { version: 2 },
            conflictDoc: makeDocumentDto({
                version: 5,
                title: "Server Title",
                body: "Server Body",
            }),
            onPatch: (payload) =>
                payload.origin === "conflict_resolution"
                    ? pending.promise
                    : undefined,
        });

        await session.load();
        session.edit({ title: "Conflict text", body: "Conflict body" });
        await session.save();
        assertEquals(session.getSnapshot().saveStatus, "conflict");

        const resolvePromise = session.resolveConflict("local");
        assertEquals(session.getSnapshot().saveStatus, "saving");

        session.edit({
            body: "In-flight keystroke during conflict resolution",
        });
        pending.resolve(
            makeDocumentDto({
                version: 6,
                title: "Conflict text",
                body: "Conflict body",
            }),
        );
        await resolvePromise;

        assertEquals(session.getSnapshot().document?.version, 6);
        assertEquals(session.getSnapshot().saveStatus, "dirty");
        assertEquals(
            session.getSnapshot().body,
            "In-flight keystroke during conflict resolution",
        );
        const savedDraft = drafts.getDraft();
        assertEquals(
            savedDraft?.body,
            "In-flight keystroke during conflict resolution",
        );
        assertEquals(savedDraft?.version, 6);
    }));

test("Conflict resolution: 'new' choice performs POST and resets session", async () => {
    const { session, drafts, posts } = createHarness({
        doc: { version: 2 },
        conflictDoc: makeDocumentDto({
            version: 5,
            title: "Server Title",
            body: "Server Body",
        }),
    });

    await session.load();
    session.edit({ title: "Forked New Doc", body: "Forked New Body" });
    await session.save();
    assertEquals(session.getSnapshot().saveStatus, "conflict");

    assertEquals(await session.resolveConflict("new"), "new-doc-42");
    assertEquals(posts[0]?.body.title, "Forked New Doc");
    assertEquals(posts[0]?.body.copyFromId, "doc-1");
    assert(typeof posts[0]?.body.requestId === "string");

    const snapshot = session.getSnapshot();
    assertEquals(snapshot.saveStatus, "saved");
    assertEquals(snapshot.conflict, null);
    assertEquals(snapshot.document?.version, 5);
    assertEquals(snapshot.title, "Server Title");
    assertEquals(drafts.hasKey(), false);
});

test("AI provenance combines unsaved manual input and resets after successful saves", async () => {
    const { session, patches } = createHarness();
    await session.load();
    session.edit({ body: "suggestion", source: "ai" });
    assert(await session.save("manual"));
    session.edit({ body: "further edit" });
    session.edit({ title: "AI title", source: "ai" });
    assert(await session.save("autosave"));
    session.edit({ body: "manual only" });
    assert(await session.save("manual"));
    assertEquals(
        patches.map((p) => p.source),
        ["ai", "mixed", "manual"],
    );
});

test("listVersions() returns sorted newest first", async () => {
    const mkVer = (
        v: number,
        reason: "manual" | "snapshot",
    ): DocumentVersionDto => ({
        id: `v-${v}`,
        documentId: "doc-1",
        version: v,
        source: null,
        protected: false,
        reason,
        createdAt: v * 100,
    });
    const versions = [
        mkVer(1, "manual"),
        mkVer(3, "manual"),
        mkVer(2, "snapshot"),
    ];
    const { session } = createHarness({
        onGet: (path) => (path.includes("/versions") ? versions : undefined),
    });

    const result = await session.listVersions();
    assertEquals(result.map((v) => v.version), [3, 2, 1]);
});

function restorePlan(
    version: number,
    targetVersion: number,
    documentId = "doc-1",
) {
    return {
        documentId,
        version,
        targetVersion,
        fingerprint: "resource-state",
        missing: [],
        overLimit: false,
    };
}

test("restoreVersion() dirty guard: aborts restore if current edits fail to save", async () => {
    const { session } = createHarness({
        onPatch: () =>
            Promise.reject(
                new Error("Network down while autosaving before restore"),
            ),
        onPost: () => makeDocumentDto({ version: 3, body: "Restored" }),
    });

    await session.load();
    session.edit({ body: "Unsaved local edits before restore" });
    assertEquals(session.getSnapshot().saveStatus, "dirty");

    assertEquals(await session.save("manual"), false);
    assertEquals(
        await session.restoreVersion(
            restorePlan(1, 1),
            session.getSnapshot().revision,
        ),
        false,
    );
    assertEquals(
        session.getSnapshot().body,
        "Unsaved local edits before restore",
    );
    assertEquals(session.getSnapshot().saveStatus, "error");
});

test("restoreVersion() POST version current, handles 409 and updates editor", async () => {
    let simulateConflict = false;
    const serverConflictDoc = makeDocumentDto({
        version: 8,
        title: "Server V8",
        body: "Server B8",
    });
    const { session, drafts, posts } = createHarness({
        doc: { version: 4, title: "Current Title", body: "Current Body" },
        onPost: (path) => {
            if (!path.includes("/restore")) return undefined;
            if (simulateConflict) {
                return Promise.reject(
                    new ApiError(409, "Version conflict on restore", {
                        currentDocument: serverConflictDoc,
                    }),
                );
            }
            return makeDocumentDto({
                version: 5,
                title: "Restored V2 Title",
                body: "Restored V2 Body",
            });
        },
    });

    await session.load();
    simulateConflict = true;
    assertEquals(
        await session.restoreVersion(
            restorePlan(4, 2),
            session.getSnapshot().revision,
        ),
        false,
    );
    assertEquals(session.getSnapshot().saveStatus, "conflict");
    assertEquals(session.getSnapshot().conflict?.version, 8);

    simulateConflict = false;
    session.edit({ title: "Local Draft Before Restore" });
    await session.resolveConflict("server");

    assertEquals(
        await session.restoreVersion(
            restorePlan(4, 2),
            session.getSnapshot().revision,
        ),
        false,
    );
    assert(
        await session.restoreVersion(
            restorePlan(8, 2),
            session.getSnapshot().revision,
        ),
    );
    assertEquals(posts.at(-1)?.path, "/api/documents/doc-1/versions/2/restore");
    assertEquals(posts.at(-1)?.body.version, 8);

    const snapshot = session.getSnapshot();
    assertEquals(snapshot.document?.version, 5);
    assertEquals(snapshot.title, "Restored V2 Title");
    assertEquals(snapshot.body, "Restored V2 Body");
    assertEquals(snapshot.saveStatus, "saved");
    assertEquals(snapshot.draft, null);
    assertEquals(drafts.hasKey(), false);
});

test("destroy() clears listeners immediately, flushes or safely persists to draft", async () => {
    // Case 1: Destroy when dirty and network succeeds -> flushes, listeners NOT called
    const h1 = createHarness();
    await h1.session.load();
    h1.session.edit({ body: "Flushed on destroy" });
    let notifiedDuringDestroy = false;
    h1.session.subscribe(() => {
        notifiedDuringDestroy = true;
    });
    await h1.session.destroy();
    assertEquals(h1.session.getSnapshot().saveStatus, "saved");
    assertEquals(notifiedDuringDestroy, false);

    // Case 2: Destroy when network fails -> safely persists local draft
    const h2 = createHarness({
        drafts: h1.drafts,
        onPatch: () => Promise.reject(new Error("Offline at destroy")),
    });
    await h2.session.load();
    h2.session.edit({ body: "Must not lose this on destroy" });
    await h2.session.destroy();
    assertEquals(h2.drafts.getDraft()?.body, "Must not lose this on destroy");
    assert(h2.session.getSnapshot().error !== null);

    // Case 3: Destroy while in conflict preserves conflict draft
    const h3 = createHarness({
        documentId: "doc-conflict",
        doc: { id: "doc-conflict", version: 3 },
        conflictDoc: makeDocumentDto({ id: "doc-conflict", version: 5 }),
    });
    await h3.session.load();
    h3.drafts.failWrites = true;
    h3.session.edit({ body: "Conflict draft pending teardown" });
    assertEquals(await h3.session.save(), false);
    assertEquals(h3.session.getSnapshot().saveStatus, "conflict");
    h3.drafts.failWrites = false;
    await h3.session.destroy();
    const preserved = h3.drafts.getDraft(
        "text:document:draft:user-1:doc-conflict",
    );
    assertEquals(preserved?.body, "Conflict draft pending teardown");
    assertEquals(preserved?.version, 3);
});

test("Untitled documents load with an empty title and clearing the title saves null", async () => {
    const { session, patches } = createHarness({
        doc: { title: null, displayTitle: "Initial body" },
    });

    await session.load();
    assertEquals(session.getSnapshot().title, "");

    session.edit({ title: "   " });
    session.edit({ body: "changed" });
    assert(await session.save("manual"));
    assertEquals(patches[0].title, null);
});

test("updatePresentation patches home pinning against the current version", async () => {
    const { session, patches } = createHarness({ doc: { version: 3 } });
    await session.load();

    assert(await session.updatePresentation({ isHomeFixed: true }));
    assertEquals(patches, [{ version: 3, isHomeFixed: true }]);
    assertEquals(session.getSnapshot().document?.isHomeFixed, true);
    assertEquals(session.getSnapshot().document?.version, 4);
});

test("Realtime update refreshes a clean session and turns unsaved edits into a conflict", async () => {
    const mockEvents = createMockEvents();
    const { session, setDoc } = createHarness({
        doc: { version: 1, body: "first" },
        extra: { events: mockEvents.events },
    });

    await session.load();
    setDoc(makeDocumentDto({ version: 2, body: "second" }));
    mockEvents.emit("doc-1", 2);
    await flush();
    assertEquals(session.getSnapshot().body, "second");
    assertEquals(session.getSnapshot().document?.version, 2);

    session.edit({ body: "local unsaved" });
    setDoc(makeDocumentDto({ version: 3, body: "third" }));
    mockEvents.emit("doc-1", 3);
    await flush();
    assertEquals(session.getSnapshot().saveStatus, "conflict");
    assertEquals(session.getSnapshot().body, "local unsaved");
    assertEquals(session.getSnapshot().conflict?.body, "third");
    await session.destroy();
});

interface NewSessionHarnessOptions {
    target?: { notebookId: string | null; isHomeFixed: boolean };
    events?: CreateDocumentSessionOptions["events"];
    request: (
        path: string,
        init?: RequestInit,
    ) => Promise<DocumentDto> | DocumentDto | null;
}

function createNewSession(opts: NewSessionHarnessOptions) {
    const drafts = new MemoryDraftStorage();
    const created: string[] = [];
    const calls: {
        path: string;
        method: string;
        body?: Record<string, unknown>;
    }[] = [];
    const session = createDocumentSession({
        userId: "user-1",
        target: opts.target ?? { notebookId: null, isHomeFixed: false },
        onCreated: (id) => created.push(id),
        drafts,
        events: opts.events,
        request: <T>(path: string, init?: RequestInit): Promise<T> => {
            calls.push({
                path,
                method: init?.method ?? "GET",
                body: typeof init?.body === "string"
                    ? JSON.parse(init.body)
                    : undefined,
            });
            return Promise.resolve(opts.request(path, init)) as Promise<T>;
        },
    });
    return { session, drafts, created, calls };
}

test("New session never creates or stores a draft without non-whitespace input", () =>
    withFakeTimers(async (time) => {
        const { session, drafts, created, calls } = createNewSession({
            request: () => Promise.reject(new Error("Unexpected request")),
        });
        await session.load();
        await time.tick(AUTOSAVE_DEBOUNCE_MS * 2);
        assertEquals(await session.save(), true);
        session.edit({ title: "  ", body: "\n\t" });
        await time.tick(AUTOSAVE_DEBOUNCE_MS * 2);
        assertEquals(await session.save(), true);
        await session.destroy();
        assertEquals(calls, []);
        assertEquals(created, []);
        assertEquals(drafts.writes, 0);
    }));

test("New session waits for composition and debounce before creating with its target", () =>
    withFakeTimers(async (time) => {
        const target = { notebookId: "notebook-1", isHomeFixed: true };
        const { session, created, calls } = createNewSession({
            target,
            request: () =>
                makeDocumentDto({ title: "标题", body: "正文", ...target }),
        });
        await session.load();
        session.setComposing(true);
        session.edit({ title: "标题", body: "正文" });
        await time.tick(AUTOSAVE_DEBOUNCE_MS * 2);
        assertEquals(calls.length, 0);
        session.setComposing(false);
        await time.tick(AUTOSAVE_DEBOUNCE_MS - 1);
        assertEquals(calls.length, 0);
        await time.tick(1);
        assertEquals(calls, [
            {
                path: "/api/documents",
                method: "POST",
                body: {
                    title: "标题",
                    body: "正文",
                    source: "manual",
                    requestId: calls[0].body?.requestId,
                    ...target,
                },
            },
        ]);
        assertEquals(await session.save(), true);
        assertEquals(created, ["doc-1"]);
        assertEquals(session.getSnapshot().document?.id, "doc-1");
        await session.destroy();
    }));

test("New session queues edits during its only POST and PATCHes the returned version", () =>
    withFakeTimers(async (time) => {
        const post = Promise.withResolvers<DocumentDto>();
        const { session, created, calls } = createNewSession({
            request: (_path, init) =>
                init?.method === "POST" ? post.promise : makeDocumentDto({
                    version: 8,
                    title: "First",
                    body: "Later",
                }),
        });
        await session.load();
        session.edit({ title: "First", body: "Initial" });
        const firstSave = session.save();
        await flushMicrotasks();
        assertEquals(calls.length, 1);
        session.edit({ body: "Later" });
        const queuedSave = session.save();
        assertEquals(calls.length, 1);
        post.resolve(
            makeDocumentDto({ version: 7, title: "First", body: "Initial" }),
        );
        assertEquals(await firstSave, true);
        assertEquals(await queuedSave, true);
        assertEquals(calls.length, 2);
        assertEquals(calls[0].method, "POST");
        assertEquals(calls[0].body?.body, "Initial");
        assertEquals(calls[1].path, "/api/documents/doc-1");
        assertEquals(calls[1].method, "PATCH");
        assertEquals(calls[1].body?.version, 7);
        assertEquals(calls[1].body?.body, "Later");
        assertEquals(session.getSnapshot().body, "Later");
        assertEquals(session.getSnapshot().document?.version, 8);
        assertEquals(created, ["doc-1"]);
        await time.tick(AUTOSAVE_DEBOUNCE_MS * 2);
        assertEquals(calls.length, 2);
        await session.destroy();
    }));

test("Failed new document creation keeps content, blocks a safe leave and retries", async () => {
    let attempts = 0;
    const { session, drafts, created, calls } = createNewSession({
        request: (_path, init) => {
            if (_path.startsWith("/api/document-operations/")) return null;
            assertEquals(init?.method, "POST");
            attempts++;
            return attempts === 1
                ? Promise.reject(new Error("Offline"))
                : makeDocumentDto({ title: "Kept", body: "Unsaved" });
        },
    });
    await session.load();
    session.edit({ title: "Kept", body: "Unsaved" });
    assertEquals(await session.save(), false);
    assertEquals(session.getSnapshot().saveStatus, "error");
    assertEquals(session.getSnapshot().title, "Kept");
    assertEquals(session.getSnapshot().body, "Unsaved");
    assertEquals(session.getSnapshot().document, null);
    assertEquals(created, []);
    const local = drafts.firstNewDraft();
    assertEquals(local?.body, "Unsaved");
    assertEquals(local?.operation?.input.requestId, calls[0].body?.requestId);
    assertEquals(await session.save(), false);
    assertEquals(attempts, 1);
    assertEquals(await session.save("manual"), true);
    assertEquals(attempts, 2);
    assertEquals(
        calls[1].path,
        `/api/document-operations/create/${local?.operation?.input.requestId}`,
    );
    assertEquals(calls[0].body, calls[2].body);
    assertEquals(drafts.firstNewDraft(), undefined);
    assertEquals(created, ["doc-1"]);
    assertEquals(session.getSnapshot().saveStatus, "saved");
    await session.destroy();
});

test("First write: storage failure keeps editable input in memory and sends nothing until retry", async () => {
    const { session, drafts, calls } = createNewSession({
        request: () => makeDocumentDto({ body: "有效稿" }),
    });
    drafts.failWrites = true;
    session.edit({ body: "有效稿" });
    assertEquals(await session.save(), false);
    assertEquals(calls, []);
    assert(session.getSnapshot().localDraftError);
    assertEquals(session.getSnapshot().body, "有效稿");
    drafts.failWrites = false;
    assertEquals(await session.save("manual"), true);
    assertEquals(calls.length, 1);
    await session.destroy();
});

test("An original window that never froze a request only reads the winning receipt", async () => {
    const drafts = new MemoryDraftStorage();
    const doc = makeDocumentDto({ title: null, body: "other window" });
    const posts: string[] = [];
    const request = async <T>(path: string, init?: RequestInit) => {
        if (init?.method === "POST") {
            posts.push(JSON.parse(String(init.body)).requestId);
            return doc as T;
        }
        if (path === "/api/document-operations/create/" + posts[0])
            return { documentId: doc.id, version: 1 } as T;
        return doc as T;
    };
    const options = { userId: "user-1", drafts, request };
    const original = createDocumentSession(options);
    original.edit({ body: "first" });
    await flushMicrotasks();
    const other = createDocumentSession({
        ...options,
        resumeDraft: drafts.firstNewDraft(),
    });
    other.edit({ body: doc.body });
    assertEquals(await other.save("manual"), true);
    assertEquals(drafts.firstNewDraft(), undefined);
    original.edit({ body: "later" });
    assertEquals(await original.save("manual"), false);
    assertEquals(posts.length, 1);
    assertEquals(original.getSnapshot().conflict?.body, doc.body);
    assertEquals(drafts.getDraft()?.body, "later");
    await original.destroy();
    await other.destroy();
});

test("Offline edits after consumption survive reopening without permission to recreate", async () => {
    const drafts = new MemoryDraftStorage();
    const doc = makeDocumentDto({ body: "winner" });
    let receipt: "offline" | "missing" | "found" = "offline";
    const posts: string[] = [];
    const request = async <T>(path: string, init?: RequestInit) => {
        if (init?.method === "POST") {
            posts.push(JSON.parse(String(init.body)).requestId);
            return doc as T;
        }
        if (path === "/api/document-operations/create/" + posts[0]) {
            if (receipt === "offline") throw new TypeError("offline");
            return (receipt === "missing" ? null : { documentId: doc.id, version: 1 }) as T;
        }
        return doc as T;
    };
    const options = { userId: "user-1", drafts, request };
    const open = () => createDocumentSession({
        ...options,
        resumeDraft: drafts.firstNewDraft(),
    });
    const original = createDocumentSession(options);
    original.edit({ body: "initial" });
    await flushMicrotasks();
    const other = open();
    other.edit({ body: doc.body });
    assertEquals(await other.save("manual"), true);
    other.setComposing(true);
    other.edit({ body: "winner's later edit" });
    original.edit({ body: "offline edit" });
    assertEquals(await original.save("manual"), false);
    await original.destroy();
    receipt = "missing";
    const reopened = open();
    assertEquals(reopened.getSnapshot().body, "offline edit");
    assertEquals(await reopened.save("manual"), false);
    assertEquals(posts.length, 1);
    receipt = "found";
    assertEquals(await reopened.save("manual"), false);
    assertEquals(reopened.getSnapshot().conflict?.body, doc.body);
    assertEquals(drafts.getDraft()?.body, "offline edit");
    assertEquals(drafts.getDraft()?.branches?.[0].body, "winner's later edit");
    assertEquals(drafts.firstNewDraft(), undefined);
    await reopened.destroy();
    await other.destroy();
});

test("Current edits and an unaccepted recovery survive remote conflict independently", async () => {
    const drafts = new MemoryDraftStorage();
    drafts.setDirect(DRAFT_KEY, makeDraft({ body: "old recovery" }));
    const events = createMockEvents();
    const { session, setDoc } = createHarness({
        drafts,
        extra: { events: events.events },
    });
    await session.load();
    session.edit({ body: "current" });
    setDoc(makeDocumentDto({ version: 2, body: "remote" }));
    events.emit("doc-1", 2);
    await flushMicrotasks();
    assertEquals(session.getSnapshot().body, "current");
    assertEquals(session.getSnapshot().conflict?.body, "remote");
    await session.destroy();
    const reopened = createHarness({ drafts, doc: { version: 2 } }).session;
    await reopened.load();
    assertEquals(reopened.getSnapshot().draft?.body, "current");
    await reopened.discardDraft();
    await reopened.destroy();
    const remaining = createHarness({ drafts }).session;
    await remaining.load();
    assertEquals(remaining.getSnapshot().draft?.body, "old recovery");
    await remaining.destroy();
});

test("Resolving locally after an uncertain copy detaches its receipt from later edits", async () => {
    const { session, drafts } = createHarness({
        conflictDoc: makeDocumentDto({ version: 2 }),
        onPost: () => Promise.reject(new TypeError("lost")),
    });
    await session.load();
    session.edit({ body: "first" });
    await session.save();
    assertEquals(await session.resolveConflict("new"), null);
    const requestId = drafts.getDraft()?.operation?.input.requestId;
    assert(requestId);
    assertEquals(await session.resolveConflict("local"), "doc-1");
    session.setComposing(true);
    session.edit({ body: "later" });
    await session.destroy();
    assertEquals(drafts.getDraft()?.body, "later");
    assertEquals(drafts.getDraft()?.operation, undefined);
    assertEquals(drafts.getDraft()?.branches?.[0].operation?.input.requestId, requestId);
});

test("A deleted copy folder can be replaced after checking the original operation", async () => {
    const { session, posts, setDoc } = createHarness({
        doc: { notebookId: "deleted" },
        conflictDoc: makeDocumentDto({ version: 2, notebookId: "deleted" }),
        onPost: (_path, input) => {
            if (input.notebookId === "deleted") throw new ApiError(404, "folder");
            return undefined;
        },
    });
    await session.load();
    session.edit({ body: "local" });
    await session.save();
    setDoc(makeDocumentDto({ version: 2, notebookId: null }));
    assertEquals(await session.resolveConflict("new"), null);
    assertEquals(await session.resolveConflict("new"), "new-doc-42");
    assertEquals(posts.map(({ body }) => body.notebookId), ["deleted", null]);
    assertEquals(posts[0].body.requestId, posts[1].body.requestId);
    await session.destroy();
});

test("Two windows freeze one operation and do not overwrite divergent input", async () => {
    const drafts = new MemoryDraftStorage();
    const target = { notebookId: "travel", isHomeFixed: false };
    const seed = createDocumentSession({ userId: "user-1", target, drafts });
    seed.setComposing(true);
    seed.edit({ body: "original" });
    await seed.destroy();
    const resumeDraft = drafts.firstNewDraft();
    assert(resumeDraft);
    const sent: string[] = [];
    const wait = Promise.withResolvers<DocumentDto>();
    const open = () =>
        createDocumentSession({
            userId: "user-1",
            resumeDraft,
            target,
            drafts,
            request: <T>(path: string, init?: RequestInit) => {
                if (path.startsWith("/api/document-operations/"))
                    return Promise.resolve(null as T);
                sent.push(String(init?.body));
                return wait.promise as Promise<T>;
            },
        });
    const a = open(),
        b = open();
    a.edit({ body: "A" });
    b.edit({ body: "B" });
    const first = a.save(),
        second = b.save();
    await flushMicrotasks();
    assertEquals(sent.length, 2);
    assertEquals(sent[0], sent[1]);
    assertEquals(JSON.parse(sent[0]).body, "A");
    assertEquals(JSON.parse(sent[0]).notebookId, "travel");
    wait.resolve(makeDocumentDto({ body: "A" }));
    assertEquals(await first, true);
    assertEquals(await second, false);
    assertEquals(b.getSnapshot().conflict?.body, "A");
    assertEquals(b.getSnapshot().body, "B");
    assertEquals(drafts.getDraft()?.body, "B");
    await a.destroy();
    await b.destroy();
});

test("Original creator reconciles after another window consumed the operation", async () => {
    const drafts = new MemoryDraftStorage();
    const posts: string[] = [];
    const doc = makeDocumentDto({ body: "once" });
    const request = async <T>(path: string, init?: RequestInit): Promise<T> => {
        if (init?.method === "POST") {
            posts.push(JSON.parse(String(init.body)).requestId);
            throw new TypeError("lost");
        }
        if (path === "/api/document-operations/create/" + posts[0])
            return { documentId: doc.id, version: 1 } as T;
        return doc as T;
    };
    const original = createDocumentSession({
        userId: "user-1",
        drafts,
        request,
    });
    original.edit({ body: "once" });
    assertEquals(await original.save(), false);
    const other = createDocumentSession({
        userId: "user-1",
        drafts,
        request,
        resumeDraft: drafts.firstNewDraft(),
    });
    assertEquals(await other.save("manual"), true);
    assertEquals(drafts.firstNewDraft(), undefined);
    assertEquals(await original.save("manual"), true);
    assertEquals(original.getSnapshot().document?.id, doc.id);
    assertEquals(posts.length, 1);
    await original.destroy();
    await other.destroy();
});

test("Clearing an unfrozen recovered draft starts an independent new draft", async () => {
    const drafts = new MemoryDraftStorage();
    const seed = createDocumentSession({ userId: "user-1", drafts });
    seed.setComposing(true);
    seed.edit({ body: "old" });
    await seed.destroy();
    const resumeDraft = drafts.firstNewDraft();
    const session = createDocumentSession({
        userId: "user-1",
        drafts,
        resumeDraft,
        request: mockDocRequest(makeDocumentDto({ body: "fresh" })),
    });
    session.edit({ body: "" });
    session.edit({ body: "fresh" });
    assertNotEquals(drafts.firstNewDraft()?.draftId, resumeDraft?.draftId);
    assertEquals(drafts.firstNewDraft()?.body, "fresh");
    assertEquals(await session.save("manual"), true);
    await session.destroy();
});

test("Another writer cannot erase the unresolved copy or lose its own branch on reconciliation", async () => {
    const drafts = new MemoryDraftStorage();
    const copy = makeDocumentDto({ id: "copy", body: "first" });
    const original = makeDocumentDto();
    let posts = 0;
    const request = async <T>(path: string, init?: RequestInit): Promise<T> => {
        if (init?.method === "PATCH")
            throw new ApiError(409, "conflict", {
                currentDocument: makeDocumentDto({ version: 2 }),
            });
        if (init?.method === "POST") {
            posts++;
            throw new TypeError("lost");
        }
        if (path.startsWith("/api/document-operations/copy/"))
            return { documentId: copy.id, version: 1 } as T;
        return (path.endsWith("/copy") ? copy : original) as T;
    };
    const open = () =>
        createDocumentSession({
            userId: "user-1",
            documentId: "doc-1",
            drafts,
            request,
        });
    const a = open(),
        b = open();
    await Promise.all([a.load(), b.load()]);
    a.edit({ body: "first" });
    await a.save();
    assertEquals(await a.resolveConflict("new"), null);
    const key = drafts.getDraft()?.operation?.input.requestId;
    assert(key);
    b.setComposing(true);
    b.edit({ body: "second" });
    assertEquals(
        drafts.getDraft()?.branches?.[0].operation?.input.requestId,
        key,
    );
    assertEquals(await a.resolveConflict("new"), copy.id);
    assertEquals(posts, 1);
    assertEquals(drafts.getDraft()?.body, "second");
    assertEquals(drafts.getDraft()?.operation, undefined);
    await a.destroy();
    await b.destroy();
});

test("A consumed copy cannot be reposted on an unconfirmed receipt", async () => {
    const { session, drafts, posts } = createHarness({
        conflictDoc: makeDocumentDto({ version: 2 }),
        onPost: () => Promise.reject(new TypeError("lost")),
    });
    await session.load();
    session.edit({ body: "mine" });
    await session.save();
    await session.resolveConflict("new");
    await drafts.delete(DRAFT_KEY);
    assertEquals(await session.resolveConflict("new"), null);
    assertEquals(posts.length, 1);
    assertEquals(session.getSnapshot().body, "mine");
    await session.destroy();
    assertEquals(drafts.hasKey(), false);
});

test("Offline reopening does not expose cached text or pending recovery before authorization", async () => {
    const cache = new DocumentLruCache();
    cache.setDocument("user-1", makeDocumentDto({ body: "old" }));
    const drafts = new MemoryDraftStorage();
    drafts.setDirect(DRAFT_KEY, makeDraft({ body: "pending" }));
    const { session } = createHarness({
        drafts,
        extra: { cache },
        onGet: () => Promise.reject(new TypeError("offline")),
    });
    await assertRejects(() => session.load());
    assertEquals(session.getSnapshot().body, "");
    assertEquals(session.getSnapshot().draft, null);
    assertEquals(drafts.getDraft()?.body, "pending");
    await session.destroy();
});

test("Definitive copy rejection allows corrected input to be submitted", async () => {
    let first = true;
    const { session, posts } = createHarness({
        conflictDoc: makeDocumentDto({ version: 2 }),
        onPost: () => {
            if (first) {
                first = false;
                throw new ApiError(400, "missing attachment");
            }
            return undefined;
        },
    });
    await session.load();
    session.edit({ body: "broken" });
    await session.save();
    assertEquals(await session.resolveConflict("new"), null);
    session.edit({ body: "corrected" });
    assertEquals(await session.resolveConflict("new"), "new-doc-42");
    assertEquals(
        posts.map((post) => post.body.body),
        ["broken", "corrected"],
    );
    assertNotEquals(posts[0].body.requestId, posts[1].body.requestId);
    await session.destroy();
});

test("A restricted copy checks the source before preserving a local divergence", async () => {
    for (const restricted of [true, false]) {
        const { session, drafts, setDoc } = createHarness({
            conflictDoc: makeDocumentDto({ version: 2 }),
            onPost: () => Promise.reject(new ApiError(423, "locked")),
        });
        await session.load();
        session.edit({ body: "local" });
        await session.save();
        if (restricted)
            setDoc(makeDocumentDto({ isLocked: true, locked: true, body: "" }));
        assertEquals(await session.resolveConflict("new"), null);
        assertEquals(session.getSnapshot().body, restricted ? "" : "local");
        assertEquals(drafts.hasKey(), !restricted);
        await session.destroy();
    }
});

test("Remote updates compare against the unrecovered draft, not the initial server text", async () => {
    const drafts = new MemoryDraftStorage();
    drafts.setDirect(DRAFT_KEY, makeDraft({ body: "unsynced" }));
    const events = createMockEvents();
    const { session, setDoc } = createHarness({
        drafts,
        extra: { events: events.events },
    });
    await session.load();
    setDoc(makeDocumentDto({ version: 2, body: "remote" }));
    events.emit("doc-1", 2);
    await flushMicrotasks();
    assertEquals(session.getSnapshot().body, "unsynced");
    assertEquals(session.getSnapshot().conflict?.body, "remote");
    await session.destroy();
    assertEquals(drafts.getDraft()?.body, "unsynced");
});

test("A newly private conflict erases local storage and relocks both documents", async () => {
    const { session, drafts } = createHarness({
        conflictDoc: makeDocumentDto({
            version: 2,
            isLocked: true,
            body: "private",
        }),
    });
    await session.load();
    session.edit({ body: "local" });
    await session.save();
    assertEquals(drafts.hasKey(), false);
    session.discardPrivateChanges();
    assertEquals(session.getSnapshot().body, "");
    assertEquals(session.getSnapshot().conflict, null);
    await session.destroy();
});

test("A missing or inaccessible receipt never replays the operation", async () => {
    for (const code of [404, 423]) {
        const { session, calls, drafts } = createNewSession({
            request: (_path, init) =>
                Promise.reject(
                    init?.method === "POST"
                        ? new TypeError("lost")
                        : new ApiError(code, "无法核对"),
                ),
        });
        session.edit({ body: "保留" });
        assertEquals(await session.save(), false);
        assertEquals(await session.save("manual"), false);
        assertEquals(
            calls.map((call) => call.method),
            ["POST", "GET"],
        );
        assertEquals(
            drafts.firstNewDraft()?.body,
            code === 423 ? undefined : "保留",
        );
        assertEquals(session.getSnapshot().body, code === 423 ? "" : "保留");
        if (code === 423) {
            session.edit({ body: "must not persist" });
            assertEquals(await session.save("manual"), false);
            assertEquals(drafts.firstNewDraft(), undefined);
        }
        await session.destroy();
    }
});

test("After a lost response, later remote edits refresh clean input and conflict with local changes", async () => {
    for (const changed of [false, true]) {
        const drafts = new MemoryDraftStorage();
        const calls: string[] = [];
        const session = createDocumentSession({
            userId: "user-1",
            drafts,
            request: async <T>(path: string, init?: RequestInit) => {
                calls.push(init?.method ?? "GET");
                if (init?.method === "POST") throw new TypeError("lost");
                if (path.startsWith("/api/document-operations/"))
                    return { documentId: "doc-1", version: 1 } as T;
                return makeDocumentDto({ version: 2, body: "remote" }) as T;
            },
        });
        session.edit({ body: "original" });
        assertEquals(await session.save(), false);
        if (changed) session.edit({ body: "later" });
        assertEquals(await session.save("manual"), !changed);
        assertEquals(calls, ["POST", "GET", "GET"]);
        assertEquals(session.getSnapshot().body, changed ? "later" : "remote");
        assertEquals(
            session.getSnapshot().saveStatus,
            changed ? "conflict" : "saved",
        );
        assertEquals(drafts.getDraft()?.version, changed ? 1 : undefined);
        await session.destroy();
    }
});

test("Oversize changes preserve the legal draft; private revocation ignores late save results", async () => {
    const { session, drafts } = createHarness();
    await session.load();
    const body = "字".repeat(1_000_000);
    session.edit({ body });
    session.edit({ body: body + "字" });
    assertEquals(session.getSnapshot().body, body);
    assertEquals(session.getSnapshot().rejectedInput?.length, body.length + 1);
    assertEquals(drafts.getDraft()?.body, body);
    await session.destroy();
    const gate = Promise.withResolvers<DocumentDto>();
    const secret = createHarness({
        doc: { isLocked: true, locked: false },
        onPatch: () => gate.promise,
    });
    await secret.session.load();
    secret.session.edit({ body: "私密" });
    const pending = secret.session.save();
    secret.session.discardPrivateChanges();
    gate.resolve(makeDocumentDto({ body: "私密", version: 2, isLocked: true }));
    assertEquals(await pending, false);
    assertEquals(secret.session.getSnapshot().body, "");
    assertEquals(secret.drafts.writes, 0);
    await secret.session.destroy();
});

test("A subsequent manual edit does not inherit the saved AI source", async () => {
    const { session, patches } = createHarness();
    await session.load();
    session.edit({ body: "建议", source: "ai" });
    session.edit({ title: "手改" });
    await session.save();
    session.edit({ body: "人工修订" });
    await session.save();
    session.edit({ body: "另一条建议", source: "ai" });
    await session.save();
    assertEquals(
        patches.map((p) => p.source),
        ["mixed", "manual", "ai"],
    );
    await session.destroy();
});

test("Read-only preparation flushes once, then refuses document and task writes", async () => {
    const { session, patches } = createHarness({ doc: { body: "- [ ] task" } });
    await session.load();
    session.edit({ title: "最后一笔" });
    assert(
        await enterDocumentReadOnly("user-1", "doc-1", session.prepareReadOnly),
    );
    try {
        session.edit({ body: "不得写入" });
        assertEquals(session.toggleTask(0, true), false);
        assertEquals(
            await session.updatePresentation({ isFavorite: true }),
            false,
        );
        assertEquals(await session.save("manual"), false);
        assertEquals(session.getSnapshot().body, "- [ ] task");
    } finally {
        exitDocumentReadOnly("user-1", "doc-1");
    }
    await session.destroy();
    assertEquals(patches.length, 1);
});

test("Expired account removes active input, not its offline draft, and ignores late creation", async () => {
    const gate = Promise.withResolvers<DocumentDto>();
    const { session, drafts, created } = createNewSession({
        request: () => gate.promise,
    });
    await session.load();
    session.edit({ title: "旧账户", body: "旧正文" });
    const pending = session.save();
    await flushMicrotasks();
    revokeDraftAccount("user-1");
    gate.resolve(makeDocumentDto({ body: "旧正文" }));
    assertEquals(await pending, false);
    assertEquals(created, []);
    assertEquals(session.getSnapshot().body, "");
    assertEquals(session.getSnapshot().title, "");
    assertEquals(drafts.firstNewDraft()?.body, "旧正文");
    await session.destroy();
});

test("New session ignores its own creation event and remains the same session", async () => {
    const mockEvents = createMockEvents();
    const { session, calls } = createNewSession({
        events: mockEvents.events,
        request: () => makeDocumentDto({ title: "New", body: "" }),
    });
    await session.load();
    session.edit({ title: "New" });
    assertEquals(await session.save(), true);
    session.edit({ body: "Local after creation" });
    mockEvents.emit("doc-1", 1);
    await Promise.resolve();
    assertEquals(session.getSnapshot().conflict, null);
    assertEquals(session.getSnapshot().saveStatus, "dirty");
    assertEquals(
        calls.map((c) => `${c.method} ${c.path}`),
        ["POST /api/documents"],
    );
    assertEquals(session.getSnapshot().document?.id, "doc-1");
    assertEquals(session.getSnapshot().body, "Local after creation");
    await session.destroy();
});

test("Leaving a new session flushes pending content before debounce", () =>
    withFakeTimers(async (time) => {
        const { session, calls } = createNewSession({
            request: () => makeDocumentDto({ body: "Pending" }),
        });
        await session.load();
        session.edit({ body: "Pending" });
        assertEquals(calls, []);
        assertEquals(await session.save(), true);
        assertEquals(
            calls.map((c) => `${c.method} ${c.path}`),
            ["POST /api/documents"],
        );
        await session.destroy();
        await time.tick(AUTOSAVE_DEBOUNCE_MS);
        assertEquals(
            calls.map((c) => `${c.method} ${c.path}`),
            ["POST /api/documents"],
        );
    }));

test("toggleTask updates editor draft, preserves unsaved edits, coalesces autosave, and queues in-flight changes", () =>
    withFakeTimers(async (time) => {
        let inFlight: PromiseWithResolvers<DocumentDto> | null = null;
        const updatedDocs: DocumentDto[] = [];
        const { session, drafts, patches, getDoc } = createHarness({
            doc: {
                version: 1,
                title: "清单",
                body: "- [x] 甲\n- [x] 乙\n- [ ] 丙",
            },
            onPatch: () => (inFlight ? inFlight.promise : undefined),
            extra: { onDocumentUpdated: (doc) => updatedDocs.push(doc) },
        });

        assertEquals(session.toggleTask(2, true), false);
        await session.load();
        assertEquals(updatedDocs.length, 1);

        session.edit({ body: "- [x] 甲\n- [x] 乙\n- [x] 丙（补充）" });
        assertEquals(
            session.toggleTask(
                0,
                false,
                "- [x] 甲\n- [x] 乙\n- [x] 丙（补充）",
            ),
            true,
        );
        assertEquals(
            session.getSnapshot().body,
            "- [ ] 甲\n- [x] 乙\n- [x] 丙（补充）",
        );
        assertEquals(session.getSnapshot().saveStatus, "dirty");
        assertEquals(
            drafts.getDraft()?.body,
            "- [ ] 甲\n- [x] 乙\n- [x] 丙（补充）",
        );

        await time.tick(AUTOSAVE_DEBOUNCE_MS);
        await Promise.resolve();
        await Promise.resolve();
        assertEquals(patches.length, 1);
        assertEquals(patches[0].version, 1);
        assertEquals(patches[0].body, "- [ ] 甲\n- [x] 乙\n- [x] 丙（补充）");
        assertEquals(session.getSnapshot().saveStatus, "saved");

        inFlight = Promise.withResolvers<DocumentDto>();
        await flushMicrotasks();
        session.edit({ title: "清单（改）" });
        const firstSave = session.save("autosave");
        assertEquals(patches.length, 2);

        assertEquals(session.toggleTask(0, true), true);
        assertEquals(
            session.getSnapshot().body,
            "- [x] 甲\n- [x] 乙\n- [x] 丙（补充）",
        );
        const active = inFlight;
        inFlight = null;
        active.resolve({ ...getDoc(), title: "清单（改）", version: 3 });
        await firstSave;

        assertEquals(session.getSnapshot().saveStatus, "dirty");
        assertEquals(drafts.getDraft()?.version, 3);

        await time.tick(AUTOSAVE_DEBOUNCE_MS);
        assertEquals(patches.length, 3);
        assertEquals(patches[2].version, 3);
        assertEquals(patches[2].body, "- [x] 甲\n- [x] 乙\n- [x] 丙（补充）");
        assertEquals(session.getSnapshot().saveStatus, "saved");
    }));

test("toggleTask handles task position shifts in the editor draft and refuses stale or ambiguous rows", async () => {
    const initialBody = "- [ ] 买牛奶\n- [ ] 买面包";
    const updatedDocs: DocumentDto[] = [];
    const { session } = createHarness({
        doc: { version: 1, body: initialBody },
        extra: { onDocumentUpdated: (doc) => updatedDocs.push(doc) },
    });

    await session.load();
    session.edit({ body: "- [ ] 新增首项\n- [ ] 买牛奶\n- [ ] 买面包" });
    assertEquals(session.toggleTask(0, true, initialBody), true);
    assertEquals(
        session.getSnapshot().body,
        "- [ ] 新增首项\n- [x] 买牛奶\n- [ ] 买面包",
    );

    session.edit({ body: "- [ ] 新增首项\n- [x] 买牛奶\n- [ ] 已改名任务" });
    assertEquals(session.toggleTask(1, true, initialBody), false);
    assertEquals(
        session.getSnapshot().body,
        "- [ ] 新增首项\n- [x] 买牛奶\n- [ ] 已改名任务",
    );

    await session.destroy();
    assertEquals(updatedDocs.at(-1)?.version, 2);
    assertEquals(
        updatedDocs.at(-1)?.body,
        "- [ ] 新增首项\n- [x] 买牛奶\n- [ ] 已改名任务",
    );
    assertEquals(session.toggleTask(0, true), false);
});

test("load() awaits in-flight taskSaver PATCH via takePendingTasks, adopts unsent toggles on the settled version, and flushes even if destroyed mid-load", () =>
    withFakeTimers(async (time) => {
        const drafts = new MemoryDraftStorage();
        const inFlightSaverPatch = Promise.withResolvers<void>();
        const h1 = createHarness({
            doc: { version: 1, body: "- [ ] a\n- [ ] b\n- [ ] c" },
            drafts,
            extra: {
                takePendingTasks: oncePendingTasks(
                    [{ index: 1, text: "b", checked: true }],
                    inFlightSaverPatch.promise,
                ),
            },
        });

        const loadPromise = h1.session.load();
        h1.setDoc({
            ...h1.getDoc(),
            version: 2,
            body: "- [x] a\n- [ ] b\n- [ ] c",
        });
        inFlightSaverPatch.resolve();
        await loadPromise;

        assertEquals(h1.session.getSnapshot().document?.version, 2);
        assertEquals(
            h1.session.getSnapshot().body,
            "- [x] a\n- [x] b\n- [ ] c",
        );
        assertEquals(h1.session.getSnapshot().saveStatus, "dirty");

        assertEquals(h1.session.toggleTask(2, true), true);
        assertEquals(
            h1.session.getSnapshot().body,
            "- [x] a\n- [x] b\n- [x] c",
        );

        await time.tick(AUTOSAVE_DEBOUNCE_MS);
        await Promise.resolve();
        await Promise.resolve();
        assertEquals(h1.patches.length, 1);
        assertEquals(h1.patches[0].version, 2);
        assertEquals(h1.patches[0].body, "- [x] a\n- [x] b\n- [x] c");
        assertEquals(h1.session.getSnapshot().saveStatus, "saved");

        const handoffGate = Promise.withResolvers<void>();
        const h2 = createHarness({
            doc: h1.getDoc(),
            drafts,
            extra: {
                takePendingTasks: oncePendingTasks(
                    [{ index: 0, text: "a", checked: false }],
                    handoffGate.promise,
                ),
            },
        });
        const secondLoad = h2.session.load();
        const destroyPromise = h2.session.destroy();
        handoffGate.resolve();
        await Promise.all([secondLoad, destroyPromise]);

        assertEquals(h2.patches.length, 1);
        assertEquals(h2.patches[0].version, 3);
        assertEquals(h2.patches[0].body, "- [ ] a\n- [x] b\n- [x] c");
    }));

test("load() retains pending tasks across GET failure for retry and restores them if destroyed before load succeeds", async () => {
    const drafts = new MemoryDraftStorage();
    const restored: {
        documentId: string;
        toggles: readonly PendingTaskToggle[];
    }[] = [];
    let failGet = true;

    const h1 = createHarness({
        doc: { version: 1, body: "- [ ] a\n- [ ] b" },
        drafts,
        onGet: (_path, doc) => {
            if (failGet) {
                failGet = false;
                return Promise.reject(new Error("GET offline"));
            }
            return doc;
        },
        extra: {
            takePendingTasks: oncePendingTasks([
                { index: 0, text: "a", checked: true },
            ]),
        },
    });
    await assertRejects(() => h1.session.load(), Error, "GET offline");
    await h1.session.load();
    assertEquals(h1.session.getSnapshot().body, "- [x] a\n- [ ] b");
    assertEquals(h1.session.getSnapshot().saveStatus, "dirty");

    const h2 = createHarness({
        drafts,
        onGet: () => Promise.reject(new Error("GET still offline")),
        extra: {
            takePendingTasks: oncePendingTasks([
                { index: 1, text: "b", checked: true },
            ]),
            restorePendingTasks: (documentId, toggles) => {
                restored.push({ documentId, toggles });
            },
        },
    });
    await assertRejects(() => h2.session.load(), Error, "GET still offline");
    await h2.session.destroy();
    assertEquals(restored, [{
        documentId: "doc-1",
        toggles: [{ index: 1, text: "b", checked: true }],
    }]);
});

test("pending and live task toggles while an unrecovered local draft is offered preserve the draft and never overwrite it via autosave", () =>
    withFakeTimers(async (time) => {
        const drafts = new MemoryDraftStorage();
        drafts.setDirect(
            DRAFT_KEY,
            makeDraft({
                title: "Recovered Draft Title",
                body: "- [ ] a\n- [ ] b\nUnsaved paragraph from earlier crash",
                version: 3,
                updatedAt: 1000,
            }),
        );
        const { session, patches } = createHarness({
            doc: {
                version: 3,
                title: "Server Title",
                body: "- [ ] a\n- [ ] b",
            },
            drafts,
            extra: {
                takePendingTasks: oncePendingTasks([
                    { index: 0, text: "a", checked: true },
                ]),
            },
        });

        await session.load();
        assertEquals(session.getSnapshot().body, "- [x] a\n- [ ] b");
        assertEquals(
            session.getSnapshot().draft?.title,
            "Recovered Draft Title",
        );
        assertEquals(
            session.getSnapshot().draft?.body,
            "- [x] a\n- [ ] b\nUnsaved paragraph from earlier crash",
        );

        assertEquals(session.toggleTask(1, true), true);
        const expectedDraftBody =
            "- [x] a\n- [x] b\nUnsaved paragraph from earlier crash";
        assertEquals(session.getSnapshot().body, "- [x] a\n- [x] b");
        assertEquals(session.getSnapshot().draft?.body, expectedDraftBody);
        assertEquals(drafts.getDraft()?.title, "Recovered Draft Title");
        assertEquals(drafts.getDraft()?.body, expectedDraftBody);

        await time.tick(AUTOSAVE_DEBOUNCE_MS * 2);
        assertEquals(patches.length, 0);

        session.applyDraft();
        assertEquals(session.getSnapshot().title, "Recovered Draft Title");
        assertEquals(session.getSnapshot().body, expectedDraftBody);
        await time.tick(AUTOSAVE_DEBOUNCE_MS);
        await Promise.resolve();
        await Promise.resolve();
        assertEquals(patches.length, 1);
        assertEquals(patches[0].title, "Recovered Draft Title");
        assertEquals(patches[0].body, expectedDraftBody);
    }));

test("load() rolls back atomically and reports a task conflict when handed-off toggles do not match the server body", async () => {
    const conflicts: DocumentDto[] = [];
    const serverDoc = makeDocumentDto({
        version: 2,
        body: "- [ ] a\n- [ ] renamed on server",
    });
    const { session, drafts } = createHarness({
        doc: serverDoc,
        extra: {
            takePendingTasks: oncePendingTasks([
                { index: 0, text: "a", checked: true },
                { index: 1, text: "b", checked: true },
            ]),
            onTaskConflict: (doc) => conflicts.push(doc),
        },
    });

    await session.load();
    const snap = session.getSnapshot();
    assertEquals(snap.body, "- [ ] a\n- [ ] renamed on server");
    assertEquals(snap.saveStatus, "saved");
    assertEquals(snap.error, "文档已在别处更新");
    assertEquals(conflicts, [serverDoc]);
    assertEquals(drafts.hasKey(), false);
});

test("createDocumentSession defers event subscription until load() so discarded StrictMode instances do not leak", async () => {
    const serverDoc = makeDocumentDto({ version: 1, body: "initial" });
    const mockEvents = createMockEvents();

    createDocumentSession({
        userId: "user-1",
        documentId: "doc-1",
        drafts: new MemoryDraftStorage(),
        events: mockEvents.events,
        request: mockDocRequest(serverDoc),
    });
    assertEquals(mockEvents.counts().subscribes, 0);

    const { session } = createHarness({
        doc: serverDoc,
        extra: { events: mockEvents.events },
    });
    await session.load();
    await session.load();
    assertEquals(mockEvents.counts().subscribes, 1);

    session.edit({ body: "updated" });
    assertEquals(session.getSnapshot().body, "updated");

    await session.destroy();
    assertEquals(mockEvents.counts().unsubscribes, 1);
});

test("executeSave 409 notifies subscribers immediately with conflict state", async () => {
    const serverConflictDoc = makeDocumentDto({
        version: 3,
        title: "Remote",
        body: "Remote body",
    });
    const { session } = createHarness({
        doc: { version: 1, title: "Local", body: "Initial" },
        conflictDoc: serverConflictDoc,
    });

    await session.load();
    const observed: Array<{ status: string; conflictVersion: number | null }> =
        [];
    session.subscribe(() => {
        const s = session.getSnapshot();
        observed.push({
            status: s.saveStatus,
            conflictVersion: s.conflict?.version ?? null,
        });
    });

    session.edit({ body: "Conflicting local edit" });
    assertEquals(await session.save("manual"), false);
    assertEquals(observed.at(-1), { status: "conflict", conflictVersion: 3 });
});

test("in-flight edit during resolveConflict('new') keeps conflict state and persists draft instead of stuck dirty+conflict", async () => {
    const pendingPost = Promise.withResolvers<DocumentDto>();
    const serverConflictDoc = makeDocumentDto({
        version: 4,
        title: "Server",
        body: "Server body",
    });
    const { session, drafts } = createHarness({
        doc: { version: 1, body: "Initial" },
        conflictDoc: serverConflictDoc,
        onPost: () => pendingPost.promise,
    });

    await session.load();
    session.edit({ body: "Fork draft" });
    await session.save("manual");
    assertEquals(session.getSnapshot().saveStatus, "conflict");

    const resolvePromise = session.resolveConflict("new");
    session.edit({ body: "Typed while creating new doc" });
    pendingPost.resolve(
        makeDocumentDto({ id: "new-doc-99", body: "Fork draft" }),
    );
    assertEquals(await resolvePromise, "new-doc-99");

    const snap = session.getSnapshot();
    assertEquals(snap.saveStatus, "conflict");
    assertEquals(snap.conflict?.version, 4);
    assertEquals(drafts.getDraft()?.body, "Typed while creating new doc");
});

test("refreshRemote resolving during an in-flight save waits for save to settle before writing conflict", async () => {
    const mockEvents = createMockEvents();
    const getGate = Promise.withResolvers<DocumentDto>();
    const patchGate = Promise.withResolvers<DocumentDto>();
    let getCount = 0;
    const { session } = createHarness({
        doc: { version: 1, body: "v1" },
        extra: { events: mockEvents.events },
        onGet: (_path, doc) => {
            getCount += 1;
            if (getCount === 1) return doc;
            if (getCount === 2) return getGate.promise;
            return makeDocumentDto({ version: 2, body: "v2" });
        },
        onPatch: () => patchGate.promise,
    });

    await session.load();
    // Remote edit notification arrives; GET starts and stays pending.
    mockEvents.emit("doc-1", 2);
    await flushMicrotasks();

    // User edits and starts save while refreshRemote GET is in flight.
    session.edit({ body: "v2" });
    const savePromise = session.save("manual");
    await flushMicrotasks();

    // refreshRemote GET returns v2 while PATCH is still in flight.
    getGate.resolve(makeDocumentDto({ version: 2, body: "remote-v2" }));
    await flushMicrotasks();
    assertEquals(session.getSnapshot().saveStatus, "saving");
    assertEquals(session.getSnapshot().conflict, null);

    // Local PATCH finishes with version 2 -> clean saved with no stale conflict.
    patchGate.resolve(makeDocumentDto({ version: 2, body: "v2" }));
    assertEquals(await savePromise, true);
    assertEquals(session.getSnapshot().saveStatus, "saved");
    assertEquals(session.getSnapshot().conflict, null);
});

test("restore cannot clear later input or replay an earlier comparison", async () => {
    const result = Promise.withResolvers<DocumentDto>();
    const { session, posts } = createHarness({
        doc: { version: 2 },
        onPost: () => result.promise,
    });
    await session.load();
    const revision = session.getSnapshot().revision;
    const restoring = session.restoreVersion(restorePlan(2, 1), revision);
    await flush();
    assertEquals(posts.at(-1)?.body.fingerprint, "resource-state");
    session.edit({ body: "later text" });
    result.resolve(makeDocumentDto({ version: 3, body: "restored" }));
    assertEquals(await restoring, false);
    assertEquals(session.getSnapshot().body, "later text");
    assertEquals(session.getSnapshot().conflict?.version, 3);
});

test("restoreVersion on dirty document uses post-save version and blocks concurrent autosave", async () => {
    const restoreGate = Promise.withResolvers<DocumentDto>();
    const { session, posts, patches } = createHarness({
        doc: { version: 1, body: "v1" },
        onPost: (path, body) => {
            if (path.includes("/restore")) {
                assertEquals(body.version, 2);
                return restoreGate.promise;
            }
            return undefined;
        },
    });

    await session.load();
    session.edit({ body: "v2 local edit" });
    assertEquals(
        await session.restoreVersion(
            restorePlan(1, 1),
            session.getSnapshot().revision,
        ),
        false,
    );
    assertEquals(posts.length, 0);
    assert(await session.save("manual"));
    const revision = session.getSnapshot().revision;
    assertEquals(
        await session.restoreVersion(restorePlan(2, 1), revision - 1),
        false,
    );
    assertEquals(
        await session.restoreVersion(restorePlan(2, 1, "other"), revision),
        false,
    );
    const restorePromise = session.restoreVersion(restorePlan(2, 1), revision);
    await flush();

    // First PATCH saved version 1 -> 2; restore POST must carry version 2.
    assertEquals(patches.length, 1);
    assertEquals(posts.at(-1)?.path, "/api/documents/doc-1/versions/1/restore");
    assertEquals(posts.at(-1)?.body.version, 2);

    restoreGate.resolve(makeDocumentDto({ version: 3, body: "v1" }));
    assertEquals(await restorePromise, true);
    assertEquals(session.getSnapshot().document?.version, 3);
});

test("updatePresentation serializes with save and does not clear existing conflict on 500", async () => {
    const presGate = Promise.withResolvers<DocumentDto>();
    const patchCalls: PatchPayload[] = [];
    let failPresentation = false;
    const { session } = createHarness({
        doc: { version: 1, body: "v1" },
        onPatch: (payload) => {
            patchCalls.push(payload);
            if ("isHomeFixed" in payload) {
                if (failPresentation) {
                    return Promise.reject(new ApiError(500, "Server boom"));
                }
                return presGate.promise;
            }
            return undefined;
        },
    });

    await session.load();
    const presPromise = session.updatePresentation({ isHomeFixed: true });
    await flushMicrotasks();
    assertEquals(patchCalls.length, 1);

    // Edit and trigger save while presentation PATCH is in flight; must serialize.
    session.edit({ body: "v2" });
    const savePromise = session.save("manual");
    await flushMicrotasks();
    assertEquals(patchCalls.length, 1);

    presGate.resolve(
        makeDocumentDto({ version: 2, body: "v1", isHomeFixed: true }),
    );
    assertEquals(await presPromise, true);
    assertEquals(await savePromise, true);
    assertEquals(patchCalls.length, 2);
    assertEquals(patchCalls[1].version, 2);

    // Double resolveConflict("local") only sends one PATCH while first is running.
    const conflictDoc = makeDocumentDto({ version: 5, body: "server" });
    const { session: conflictSession, patches: conflictPatches } =
        createHarness({
            doc: { version: 2, body: "local" },
            conflictDoc,
            onPatch: (payload) => {
                if (payload.origin === "conflict_resolution") {
                    return new Promise((resolve) =>
                        setTimeout(
                            () =>
                                resolve(
                                    makeDocumentDto({
                                        version: 6,
                                        body: payload.body,
                                    }),
                                ),
                            10,
                        )
                    );
                }
                return undefined;
            },
        });
    await conflictSession.load();
    conflictSession.edit({ body: "local edited" });
    await conflictSession.save("manual");
    assertEquals(conflictSession.getSnapshot().saveStatus, "conflict");
    const [r1, r2] = await Promise.all([
        conflictSession.resolveConflict("local"),
        conflictSession.resolveConflict("local"),
    ]);
    assertEquals(
        conflictPatches.filter((p) => p.origin === "conflict_resolution")
            .length,
        1,
    );
    assertEquals([r1, r2], ["doc-1", null]);

    // Non-409 failure in updatePresentation does not clear conflict.
    const { session: errSession } = createHarness({
        doc: { version: 1, body: "v1" },
        conflictDoc,
        onPatch: () => Promise.reject(new ApiError(500, "boom")),
    });
    await errSession.load();
    errSession.edit({ body: "local" });
    failPresentation = true;
    await errSession.save("manual");
    // Ensure non-409 path leaves saveStatus error without clearing conflict when conflict exists.
    assertEquals(
        await errSession.updatePresentation({ isHomeFixed: true }),
        false,
    );
    assertEquals(errSession.getSnapshot().saveStatus, "error");
});

test("trash() clears dirty state, autosave timer, and draft so destroy() sends no 404 PATCH", async () => {
    const calls: string[] = [];
    const drafts = new MemoryDraftStorage();
    drafts.setDirect(DRAFT_KEY, makeDraft({ title: "dirty", body: "local" }));
    const events = createMockEvents();
    const doc = makeDocumentDto({
        id: "doc-1",
        title: "v1",
        body: "v1",
        version: 3,
    });
    const session = createDocumentSession({
        userId: "user-1",
        documentId: "doc-1",
        drafts,
        events: events.events,
        request: <T>(path: string, init?: RequestInit): Promise<T> => {
            const method = init?.method ?? "GET";
            calls.push(`${method} ${path}`);
            if (method === "DELETE") {
                return Promise.resolve(null as unknown as T);
            }
            return Promise.resolve(doc as unknown as T);
        },
    });
    await session.load();
    await withFakeTimers(async (timers) => {
        session.edit({ body: "unsaved edit" });
        assertEquals(session.getSnapshot().saveStatus, "dirty");
        assertEquals(await session.trash(), true);
        assertEquals(session.getSnapshot().saveStatus, "saved");
        assertEquals(session.getSnapshot().draft, null);
        assertEquals(drafts.hasKey(), false);
        assertEquals(events.counts().unsubscribes, 1);

        // Even after debounce window and destroy(), no PATCH or ghost draft occurs.
        await timers.tick(AUTOSAVE_DEBOUNCE_MS + 100);
        await session.destroy();
        assertEquals(drafts.hasKey(), false);
        assertEquals(
            calls.filter((entry) => entry.startsWith("PATCH")).length,
            0,
        );
        assertEquals(calls, [
            "GET /api/documents/doc-1",
            "GET /api/documents/doc-1",
            "DELETE /api/documents/doc-1?version=3",
        ]);
    });
});

test("LRU hits require current authorization before rendering and record self-echoes", async () => {
    const cache = new DocumentLruCache(20);
    const selfEcho = new DocumentSelfEchoRegistry();
    const cachedDoc = makeDocumentDto({
        id: "doc-1",
        title: "Cached",
        body: "cached body",
        version: 2,
    });
    cache.setDocument("user-1", cachedDoc);

    let serverDoc = cachedDoc;
    let patchCount = 0;
    const session = createDocumentSession({
        userId: "user-1",
        documentId: "doc-1",
        drafts: new MemoryDraftStorage(),
        cache,
        selfEcho,
        request: <T>(_path: string, init?: RequestInit): Promise<T> => {
            if (init?.method === "PATCH") {
                patchCount++;
                serverDoc = {
                    ...serverDoc,
                    body: "updated body",
                    version: serverDoc.version + 1,
                };
                return Promise.resolve(serverDoc as unknown as T);
            }
            return Promise.resolve(serverDoc as unknown as T);
        },
    });

    assertEquals(session.getSnapshot().document, null);
    assertEquals(session.getSnapshot().body, "");
    await session.load();
    assertEquals(session.getSnapshot().document?.version, 2);

    // Save records self-echo (documentId, version) and updates cache.
    session.edit({ body: "updated body" });
    assertEquals(await session.save("autosave"), true);
    assertEquals(patchCount, 1);
    assertEquals(selfEcho.has("user-1", "doc-1", 3), true);
    assertEquals(cache.getDocument("user-1", "doc-1")?.version, 3);
    assertEquals(cache.getDocument("user-1", "doc-1")?.body, "updated body");

    // Reopening never flashes the old version.
    serverDoc = { ...serverDoc, body: "remote v4", version: 4 };
    const session2 = createDocumentSession({
        userId: "user-1",
        documentId: "doc-1",
        drafts: new MemoryDraftStorage(),
        cache,
        selfEcho,
        request: <T>(): Promise<T> =>
            Promise.resolve(serverDoc as unknown as T),
    });
    assertEquals(session2.getSnapshot().body, "");
    await session2.load();
    assertEquals(session2.getSnapshot().document?.version, 4);
    assertEquals(session2.getSnapshot().body, "remote v4");

    // 404 evicts the cached entry.
    const session404 = createDocumentSession({
        userId: "user-1",
        documentId: "doc-1",
        drafts: new MemoryDraftStorage(),
        cache,
        selfEcho,
        request: (): Promise<never> =>
            Promise.reject(new ApiError(404, "not found")),
    });
    await assertRejects(() => session404.load());
    assertEquals(cache.getDocument("user-1", "doc-1"), undefined);
});

test("Locked document skips local drafts, handles 423 by locking state, and reloads with force", async () => {
    const key = "text:document:draft:user-1:secret-doc";
    const drafts = new MemoryDraftStorage();
    await drafts.write(key, {
        userId: "user-1",
        documentId: "secret-doc",
        title: "Old",
        body: "stale plaintext draft",
        version: 1,
        updatedAt: 1000,
    });
    const writesAfterSeed = drafts.writes;
    let serverDoc = makeDocumentDto({
        id: "secret-doc",
        title: "Secret",
        body: "",
        version: 2,
        isLocked: true,
        locked: true,
    });
    let nextPatchError: ApiError | null = null;
    const lockedEvents: string[] = [];

    const session = createDocumentSession({
        userId: "user-1",
        documentId: "secret-doc",
        drafts,
        onSessionLocked: (id) => lockedEvents.push(id),
        request: <T>(_path: string, init?: RequestInit): Promise<T> => {
            if (init?.method === "PATCH" && nextPatchError) {
                return Promise.reject(nextPatchError);
            }
            return Promise.resolve(serverDoc as unknown as T);
        },
    });

    await session.load();
    assertEquals(session.getSnapshot().document?.locked, true);
    assertEquals(session.getSnapshot().body, "");
    assertEquals(drafts.getDraft(key), undefined);

    // Editing while redacted-locked is ignored.
    session.edit({ body: "should not stick" });
    assertEquals(session.getSnapshot().body, "");
    assertEquals(drafts.writes, writesAfterSeed);

    // Force reload after session unlock transitions cleanly without version bump.
    serverDoc = makeDocumentDto({
        id: "secret-doc",
        title: "Secret",
        body: "decrypted secret",
        version: 2,
        isLocked: true,
        locked: false,
    });
    await session.load({ force: true });
    assertEquals(session.getSnapshot().document?.locked, false);
    assertEquals(session.getSnapshot().body, "decrypted secret");

    // Editing an unlocked encrypted document must NOT write local drafts.
    session.edit({ body: "edited secret" });
    await flush();
    assertEquals(drafts.writes, writesAfterSeed);
    assertEquals(drafts.getDraft(key), undefined);

    // Saving when another tab relocked (423) clears memory body and triggers onSessionLocked.
    nextPatchError = new ApiError(423, "此文档已锁定");
    const ok = await session.save("manual");
    assertEquals(ok, false);
    assertEquals(session.getSnapshot().document?.locked, true);
    assertEquals(session.getSnapshot().body, "");
    assertEquals(drafts.getDraft(key), undefined);
    assertEquals(lockedEvents, ["secret-doc"]);
    await session.destroy();
});

test("Locked state transitions cleanly on refreshRemote locked payload and 423 from updatePresentation/restoreVersion", async () => {
    const mockEvents = createMockEvents();
    let mode: "open" | "remote-locked" | "423" = "open";
    const openDoc = makeDocumentDto({
        id: "sec-2",
        title: "Secret 2",
        body: "plain body",
        version: 1,
        isLocked: true,
        locked: false,
    });
    const lockedEvents: string[] = [];

    const session = createDocumentSession({
        userId: "user-1",
        documentId: "sec-2",
        drafts: new MemoryDraftStorage(),
        events: mockEvents.events,
        onSessionLocked: (id) => lockedEvents.push(id),
        request: <T>(path: string, init?: RequestInit): Promise<T> => {
            if (mode === "423" && (init?.method === "PATCH" || path.includes("/restore"))) {
                return Promise.reject(new ApiError(423, "此文档已锁定"));
            }
            if (mode === "remote-locked") {
                return Promise.resolve({
                    ...openDoc,
                    version: 2,
                    locked: true,
                    body: "",
                    snippet: "",
                } as unknown as T);
            }
            return Promise.resolve(openDoc as unknown as T);
        },
    });

    await session.load();
    assertEquals(session.getSnapshot().body, "plain body");

    // 423 during updatePresentation transitions directly to locked state.
    mode = "423";
    assertEquals(await session.updatePresentation({ isFavorite: true }), false);
    assertEquals(session.getSnapshot().document?.locked, true);
    assertEquals(session.getSnapshot().body, "");

    // Reload unlocked, then verify 423 during restoreVersion enters locked state.
    mode = "open";
    await session.load({ force: true });
    assertEquals(session.getSnapshot().document?.locked, false);
    mode = "423";
    assertEquals(
        await session.restoreVersion(
            restorePlan(1, 1, "sec-2"),
            session.getSnapshot().revision,
        ),
        false,
    );
    assertEquals(session.getSnapshot().document?.locked, true);
    assertEquals(session.getSnapshot().body, "");

    // Reload unlocked, make dirty edit, then remote SSE update returns locked:true -> clears body instead of conflict.
    mode = "open";
    await session.load({ force: true });
    session.edit({ body: "dirty local secret" });
    mode = "remote-locked";
    mockEvents.emit("sec-2", 2);
    await flush();
    assertEquals(session.getSnapshot().document?.locked, true);
    assertEquals(session.getSnapshot().conflict, null);
    assertEquals(session.getSnapshot().body, "");
    assertEquals(lockedEvents.length, 3);
    await session.destroy();
});
