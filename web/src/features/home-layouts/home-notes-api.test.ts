import { test } from "vitest";
import { assertEquals, assertRejects } from "@std/assert";
import type { DocumentDto, DocumentSummaryDto } from "@shared/documents.ts";
import { ApiError } from "../../lib/api.ts";
import {
    OFFLINE_SNAPSHOT_KEYS,
    readSnapshot,
} from "../../lib/offline-snapshot.ts";
import { setupMockIndexedDB } from "../../lib/test-mock-idb.ts";
import {
    jsonResponse,
    makeDocumentDto,
    okEnvelopeResponse,
    withMockFetch,
} from "../../testing/helpers.ts";
import {
    fetchHomeNotes,
    fetchHomeNotesWithFallback,
} from "./home-notes-api.ts";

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
