import { test } from "vitest";
import { assertEquals, assertRejects } from "@std/assert";
import type { DocumentDto, DocumentSummaryDto } from "@shared/documents.ts";
import { ApiError } from "../../lib/api.ts";
import {
    OFFLINE_SNAPSHOT_KEYS,
    readSnapshot,
    writeSnapshot,
} from "../../lib/offline-snapshot.ts";
import { setupMockIndexedDB } from "../../lib/test-mock-idb.ts";
import {
    jsonResponse,
    makeDocumentDto,
    okEnvelopeResponse,
    withMockFetch,
} from "../../testing/helpers.ts";
import {
    createHomeNoteAccess,
    fetchHomeNote,
    fetchHomeNotes,
    fetchHomeNotesWithFallback,
} from "./home-notes-api.ts";

test("撤权立即清除卡片和离线正文，迟到的首页 GET 不得回填", async () => {
    const env = globalThis as Record<string, unknown>;
    const originalIDB = env.indexedDB;
    setupMockIndexedDB();
    const removed: string[] = [];
    const access = createHomeNoteAccess("owner", (id) => removed.push(id));
    const key = OFFLINE_SNAPSHOT_KEYS.HOME_NOTES;
    const a = fullDoc("a", "受限正文", 2);
    const b = fullDoc("b", "删除正文", 7);
    const c = fullDoc("c", "保留正文", 1);
    const items = [a, b, c];
    try {
        await writeSnapshot("owner", key, items);
        await writeSnapshot("other", key, items);
        const pending = Promise.withResolvers<Response>();
        await withMockFetch(() => pending.promise, async () => {
            const request = fetchHomeNotesWithFallback("owner", access);
            const first = access.restrict(a.id, 3);
            const second = access.restrict(b.id, 8);
            assertEquals(removed, [a.id, b.id]);
            assertEquals(access.filter(items), [c]);
            await Promise.all([first, second]);
            assertEquals(await readSnapshot("owner", key), [c]);
            assertEquals(await readSnapshot("other", key), items);
            pending.resolve(okEnvelopeResponse({ items, nextCursor: null }));
            assertEquals((await request).items, [c]);
            assertEquals(await readSnapshot("owner", key), [c]);
        });
        assertEquals(access.acceptVersion({ ...a, version: 4 }), true);
    } finally {
        if (originalIDB === undefined) delete env.indexedDB;
        else env.indexedDB = originalIDB;
    }
});

test("无 SSE 时私密 DTO 立即撤下原卡片，单篇 GET 丢弃未固定结果前也须撤权", async () => {
    const env = globalThis as Record<string, unknown>;
    const originalIDB = env.indexedDB;
    setupMockIndexedDB();
    const key = OFFLINE_SNAPSHOT_KEYS.HOME_NOTES;
    const a = fullDoc("a", "原正文", 2);
    const b = fullDoc("b", "另一篇正文", 4);
    let cards = [a, b];
    const access = createHomeNoteAccess("owner", (id) => {
        cards = cards.filter((item) => item.id !== id);
    });
    try {
        await writeSnapshot("owner", key, cards);
        const locked = { ...a, version: 3, isLocked: true, isHomeFixed: false };
        assertEquals(access.acceptVersion(locked), false);
        assertEquals(cards, [b]);
        assertEquals(await readSnapshot("owner", key), [b]);
        assertEquals(access.acceptVersion(a), false);
        await withMockFetch(() => Promise.resolve(okEnvelopeResponse({
            ...locked, id: b.id, version: 5,
        })), async () => {
            assertEquals(await fetchHomeNote(b.id, access), null);
        });
        assertEquals(cards, []);
        assertEquals(await readSnapshot("owner", key), []);
        assertEquals(access.filter([a, b]), []);
    } finally {
        if (originalIDB === undefined) delete env.indexedDB;
        else env.indexedDB = originalIDB;
    }
});

function summary(
    id: string,
    patch: Partial<DocumentSummaryDto> = {},
): DocumentSummaryDto {
    const { body: _b, version: _v, ...rest } = makeDocumentDto({
        id,
        title: `Title ${id}`,
        displayTitle: `Title ${id}`,
        snippet: `Snippet ${id}`,
        isHomeFixed: true,
        updatedAt: 2000,
        ...patch,
    });
    return rest;
}

const fullDoc = (
    id: string,
    body: string,
    version: number,
    patch: Partial<DocumentSummaryDto> = {},
): DocumentDto => ({ ...summary(id, patch), body, version });

test("home-notes-api: uses includeBody=1 and avoids N+1 fetches when body & version are present", async () => {
    const requestedUrls: string[] = [];
    await withMockFetch((input) => {
        const url = String(input);
        requestedUrls.push(url);
        if (url.startsWith("/api/documents?")) {
            return Promise.resolve(okEnvelopeResponse({
                items: [
                    fullDoc("a", "# Body A", 3, { homeSortOrder: 2 }),
                    fullDoc("b", "# Body B", 5, { homeSortOrder: 1 }),
                    fullDoc("c", "ignored", 1, { isHomeFixed: false }),
                ],
                nextCursor: null,
            }));
        }
        throw new Error(`Unexpected extra request: ${url}`);
    }, async () => {
        const notes = await fetchHomeNotes();
        assertEquals(requestedUrls, [
            "/api/documents?scope=home&limit=100&includeBody=1",
        ]);
        assertEquals(
            notes.map((n) => ({ id: n.id, body: n.body, version: n.version })),
            [
                { id: "b", body: "# Body B", version: 5 },
                { id: "a", body: "# Body A", version: 3 },
            ],
        );
    });
});

test("home-notes-api: falls back to single document fetch only for items missing body or version", async () => {
    const requestedUrls: string[] = [];
    await withMockFetch((input) => {
        const url = String(input);
        requestedUrls.push(url);
        if (url.startsWith("/api/documents?")) {
            return Promise.resolve(okEnvelopeResponse({
                items: [
                    fullDoc("full", "inline body", 2, { homeSortOrder: 0 }),
                    summary("legacy", { homeSortOrder: 1 }),
                ],
                nextCursor: null,
            }));
        }
        if (url === "/api/documents/legacy") {
            return Promise.resolve(okEnvelopeResponse(
                fullDoc("legacy", "fallback body", 7, { homeSortOrder: 1 }),
            ));
        }
        throw new Error(`Unexpected request: ${url}`);
    }, async () => {
        const notes = await fetchHomeNotes();
        assertEquals(requestedUrls, [
            "/api/documents?scope=home&limit=100&includeBody=1",
            "/api/documents/legacy",
        ]);
        assertEquals(
            notes.map((n) => ({ id: n.id, body: n.body, version: n.version })),
            [
                { id: "full", body: "inline body", version: 2 },
                { id: "legacy", body: "fallback body", version: 7 },
            ],
        );
    });
});

test("home-notes-api: writes snapshot on online fetch and falls back with fromSnapshot=true on network error", async () => {
    const env = globalThis as Record<string, unknown>;
    const originalIDB = env.indexedDB;
    setupMockIndexedDB();
    const noteA = fullDoc("a", "# Offline Ready", 4, { homeSortOrder: 1 });

    try {
        await withMockFetch((input) => {
            const url = String(input);
            if (url.startsWith("/api/documents?")) {
                return Promise.resolve(
                    okEnvelopeResponse({
                        items: [summary("a")],
                        nextCursor: null,
                    }),
                );
            }
            if (url === "/api/documents/a") {
                return Promise.resolve(okEnvelopeResponse(noteA));
            }
            throw new Error(`Unexpected request: ${url}`);
        }, async () => {
            const online = await fetchHomeNotesWithFallback("user-1");
            assertEquals(online.fromSnapshot, false);
            assertEquals(online.items.map((n) => n.id), ["a"]);
        });

        const persisted = await readSnapshot<DocumentDto[]>(
            "user-1",
            OFFLINE_SNAPSHOT_KEYS.HOME_NOTES,
        );
        assertEquals(persisted?.map((n) => n.id), ["a"]);

        await withMockFetch(
            () => Promise.reject(new TypeError("Failed to fetch")),
            async () => {
                const offline = await fetchHomeNotesWithFallback("user-1");
                assertEquals(offline.fromSnapshot, true);
                assertEquals(offline.items.map((n) => n.id), ["a"]);
                assertEquals(offline.items[0].body, "# Offline Ready");

                await assertRejects(
                    () => fetchHomeNotesWithFallback("user-2"),
                    TypeError,
                    "Failed to fetch",
                );
            },
        );

        await withMockFetch(
            () =>
                Promise.resolve(
                    jsonResponse({ status: false, message: "未登录" }, 401),
                ),
            async () => {
                await assertRejects(
                    () => fetchHomeNotesWithFallback("user-1"),
                    ApiError,
                    "未登录",
                );
            },
        );
    } finally {
        if (originalIDB === undefined) delete env.indexedDB;
        else env.indexedDB = originalIDB;
    }
});
