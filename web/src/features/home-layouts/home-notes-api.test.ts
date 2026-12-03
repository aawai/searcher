import { assertEquals, assertRejects } from "@std/assert";
import type { DocumentDto, DocumentSummaryDto } from "@shared/documents.ts";
import { ApiError } from "../../lib/api.ts";
import {
    OFFLINE_SNAPSHOT_KEYS,
    readSnapshot,
} from "../../lib/offline-snapshot.ts";
import { setupMockIndexedDB } from "../../lib/test-mock-idb.ts";
import {
    fetchHomeNotes,
    fetchHomeNotesWithFallback,
} from "./home-notes-api.ts";

function summary(
    id: string,
    patch: Partial<DocumentSummaryDto> = {},
): DocumentSummaryDto {
    return {
        id,
        title: `Title ${id}`,
        displayTitle: `Title ${id}`,
        snippet: `Snippet ${id}`,
        notebookId: null,
        isFavorite: false,
        isHomeFixed: true,
        homeSortOrder: 0,
        createdAt: 1000,
        updatedAt: 2000,
        ...patch,
    };
}

function jsonResponse(data: unknown): Response {
    return new Response(JSON.stringify({ status: true, data }), {
        status: 200,
        headers: { "content-type": "application/json" },
    });
}

Deno.test("home-notes-api: uses includeBody=1 and avoids N+1 document fetches when body & version are present", async () => {
    const originalFetch = globalThis.fetch;
    const requestedUrls: string[] = [];

    globalThis.fetch = (input: RequestInfo | URL) => {
        const url = String(input);
        requestedUrls.push(url);
        if (url.startsWith("/api/documents?")) {
            const noteA: DocumentDto = {
                ...summary("a", { homeSortOrder: 2 }),
                body: "# Body A",
                version: 3,
            };
            const noteB: DocumentDto = {
                ...summary("b", { homeSortOrder: 1 }),
                body: "# Body B",
                version: 5,
            };
            const unpinned: DocumentDto = {
                ...summary("c", { isHomeFixed: false }),
                body: "ignored",
                version: 1,
            };
            return Promise.resolve(
                jsonResponse({
                    items: [noteA, noteB, unpinned],
                    nextCursor: null,
                }),
            );
        }
        throw new Error(`Unexpected extra request: ${url}`);
    };

    try {
        const notes = await fetchHomeNotes();
        assertEquals(requestedUrls, [
            "/api/documents?scope=home&limit=100&includeBody=1",
        ]);
        assertEquals(notes.map((n) => n.id), ["b", "a"]);
        assertEquals(notes[0].body, "# Body B");
        assertEquals(notes[0].version, 5);
        assertEquals(notes[1].body, "# Body A");
        assertEquals(notes[1].version, 3);
    } finally {
        globalThis.fetch = originalFetch;
    }
});

Deno.test("home-notes-api: falls back to single document fetch only for items missing body or version", async () => {
    const originalFetch = globalThis.fetch;
    const requestedUrls: string[] = [];

    globalThis.fetch = (input: RequestInfo | URL) => {
        const url = String(input);
        requestedUrls.push(url);
        if (url.startsWith("/api/documents?")) {
            const full: DocumentDto = {
                ...summary("full", { homeSortOrder: 0 }),
                body: "inline body",
                version: 2,
            };
            const legacy = summary("legacy", { homeSortOrder: 1 });
            return Promise.resolve(
                jsonResponse({ items: [full, legacy], nextCursor: null }),
            );
        }
        if (url === "/api/documents/legacy") {
            const fetched: DocumentDto = {
                ...summary("legacy", { homeSortOrder: 1 }),
                body: "fallback body",
                version: 7,
            };
            return Promise.resolve(jsonResponse(fetched));
        }
        throw new Error(`Unexpected request: ${url}`);
    };

    try {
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
    } finally {
        globalThis.fetch = originalFetch;
    }
});

Deno.test("home-notes-api: writes snapshot on online fetch and falls back with fromSnapshot=true on network error", async () => {
    const originalFetch = globalThis.fetch;
    const originalIDB = (globalThis as Record<string, unknown>).indexedDB;
    setupMockIndexedDB();

    const noteA: DocumentDto = {
        ...summary("a", { homeSortOrder: 1 }),
        body: "# Offline Ready",
        version: 4,
    };

    try {
        // 1. Online fetch succeeds and writes snapshot for user-1
        globalThis.fetch = (input: RequestInfo | URL) => {
            const url = String(input);
            if (url.startsWith("/api/documents?")) {
                return Promise.resolve(
                    jsonResponse({ items: [summary("a")], nextCursor: null }),
                );
            }
            if (url === "/api/documents/a") {
                return Promise.resolve(jsonResponse(noteA));
            }
            throw new Error(`Unexpected request: ${url}`);
        };
        const online = await fetchHomeNotesWithFallback("user-1");
        assertEquals(online.fromSnapshot, false);
        assertEquals(online.items.map((n) => n.id), ["a"]);

        // Wait for async snapshot write to flush through the FIFO queue
        const persisted = await readSnapshot<DocumentDto[]>(
            "user-1",
            OFFLINE_SNAPSHOT_KEYS.HOME_NOTES,
        );
        assertEquals(persisted?.map((n) => n.id), ["a"]);

        // 2. Network error falls back to user-1 snapshot with fromSnapshot=true
        globalThis.fetch = () =>
            Promise.reject(new TypeError("Failed to fetch"));
        const offline = await fetchHomeNotesWithFallback("user-1");
        assertEquals(offline.fromSnapshot, true);
        assertEquals(offline.items.map((n) => n.id), ["a"]);
        assertEquals(offline.items[0].body, "# Offline Ready");

        // 3. Another user cannot read user-1's snapshot on network error
        await assertRejects(
            () => fetchHomeNotesWithFallback("user-2"),
            TypeError,
            "Failed to fetch",
        );

        // 4. 401 ApiError NEVER falls back to snapshot
        globalThis.fetch = () =>
            Promise.resolve(
                new Response(
                    JSON.stringify({ status: false, message: "未登录" }),
                    {
                        status: 401,
                        headers: { "content-type": "application/json" },
                    },
                ),
            );
        await assertRejects(
            () => fetchHomeNotesWithFallback("user-1"),
            ApiError,
            "未登录",
        );
    } finally {
        globalThis.fetch = originalFetch;
        if (originalIDB === undefined) {
            delete (globalThis as Record<string, unknown>).indexedDB;
        } else {
            (globalThis as Record<string, unknown>).indexedDB = originalIDB;
        }
    }
});
