import { assertEquals } from "@std/assert";
import {
    clearAllSnapshots,
    clearUserSnapshots,
    OFFLINE_SNAPSHOT_KEYS,
    readSnapshot,
    RECENT_DOC_MAX_ENTRIES,
    writeSnapshot,
} from "./offline-snapshot.ts";
import { setupMockIndexedDB } from "./test-mock-idb.ts";

function restoreIndexedDB(original: unknown) {
    const env = globalThis as Record<string, unknown>;
    if (original === undefined) {
        delete env.indexedDB;
    } else {
        env.indexedDB = original;
    }
}

Deno.test("offline-snapshot: reads and writes home-notes, webapps, and recent-doc snapshots", async () => {
    const original = (globalThis as Record<string, unknown>).indexedDB;
    setupMockIndexedDB();
    try {
        await writeSnapshot("user-1", OFFLINE_SNAPSHOT_KEYS.HOME_NOTES, [
            { id: "n1", title: "Note 1" },
        ]);
        await writeSnapshot("user-1", OFFLINE_SNAPSHOT_KEYS.WEBAPPS, {
            apps: [{ id: "a1", name: "App 1" }],
            groups: [{ id: "g1", name: "Group 1" }],
        });
        await writeSnapshot(
            "user-1",
            OFFLINE_SNAPSHOT_KEYS.recentDoc("doc-1"),
            { id: "doc-1", body: "# Hello" },
        );

        assertEquals(
            await readSnapshot<Array<{ id: string; title: string }>>(
                "user-1",
                OFFLINE_SNAPSHOT_KEYS.HOME_NOTES,
            ),
            [{ id: "n1", title: "Note 1" }],
        );
        assertEquals(
            await readSnapshot<{
                apps: Array<{ id: string; name: string }>;
                groups: Array<{ id: string; name: string }>;
            }>("user-1", OFFLINE_SNAPSHOT_KEYS.WEBAPPS),
            {
                apps: [{ id: "a1", name: "App 1" }],
                groups: [{ id: "g1", name: "Group 1" }],
            },
        );
        assertEquals(
            await readSnapshot<{ id: string; body: string }>(
                "user-1",
                OFFLINE_SNAPSHOT_KEYS.recentDoc("doc-1"),
            ),
            { id: "doc-1", body: "# Hello" },
        );
        assertEquals(await readSnapshot("user-1", "missing-key"), null);
    } finally {
        restoreIndexedDB(original);
    }
});

Deno.test("offline-snapshot: strictly isolates snapshots across userId and clears per-user or all", async () => {
    const original = (globalThis as Record<string, unknown>).indexedDB;
    setupMockIndexedDB();
    try {
        await writeSnapshot("alice", OFFLINE_SNAPSHOT_KEYS.HOME_NOTES, [
            "alice-note",
        ]);
        await writeSnapshot("alice", OFFLINE_SNAPSHOT_KEYS.WEBAPPS, {
            apps: ["alice-app"],
        });
        await writeSnapshot("bob", OFFLINE_SNAPSHOT_KEYS.HOME_NOTES, [
            "bob-note",
        ]);
        await writeSnapshot("bob", OFFLINE_SNAPSHOT_KEYS.WEBAPPS, {
            apps: ["bob-app"],
        });

        // Cross-account reads are strictly isolated
        assertEquals(
            await readSnapshot("alice", OFFLINE_SNAPSHOT_KEYS.HOME_NOTES),
            ["alice-note"],
        );
        assertEquals(
            await readSnapshot("bob", OFFLINE_SNAPSHOT_KEYS.HOME_NOTES),
            ["bob-note"],
        );
        assertEquals(
            await readSnapshot("charlie", OFFLINE_SNAPSHOT_KEYS.HOME_NOTES),
            null,
        );

        // Clearing alice leaves bob completely untouched
        await clearUserSnapshots("alice");
        assertEquals(
            await readSnapshot("alice", OFFLINE_SNAPSHOT_KEYS.HOME_NOTES),
            null,
        );
        assertEquals(
            await readSnapshot("alice", OFFLINE_SNAPSHOT_KEYS.WEBAPPS),
            null,
        );
        assertEquals(
            await readSnapshot("bob", OFFLINE_SNAPSHOT_KEYS.HOME_NOTES),
            ["bob-note"],
        );
        assertEquals(
            await readSnapshot("bob", OFFLINE_SNAPSHOT_KEYS.WEBAPPS),
            { apps: ["bob-app"] },
        );

        // clearAllSnapshots wipes every remaining account
        await clearAllSnapshots();
        assertEquals(
            await readSnapshot("bob", OFFLINE_SNAPSHOT_KEYS.HOME_NOTES),
            null,
        );
        assertEquals(
            await readSnapshot("bob", OFFLINE_SNAPSHOT_KEYS.WEBAPPS),
            null,
        );
    } finally {
        restoreIndexedDB(original);
    }
});

Deno.test("offline-snapshot: enforces 20-entry per-user LRU cap on recent-doc snapshots and refreshes recency on read", async () => {
    const original = (globalThis as Record<string, unknown>).indexedDB;
    setupMockIndexedDB();
    try {
        // Seed another user's recent doc to confirm per-user isolation of LRU
        await writeSnapshot(
            "user-b",
            OFFLINE_SNAPSHOT_KEYS.recentDoc("b-doc-0"),
            { id: "b-doc-0" },
        );

        // Write 25 docs for user-a (0..24)
        for (let i = 0; i < RECENT_DOC_MAX_ENTRIES + 5; i++) {
            await writeSnapshot(
                "user-a",
                OFFLINE_SNAPSHOT_KEYS.recentDoc(`doc-${i}`),
                { id: `doc-${i}` },
            );
        }

        // Oldest 5 (doc-0..doc-4) should be evicted; doc-5..doc-24 should remain
        for (let i = 0; i < 5; i++) {
            assertEquals(
                await readSnapshot(
                    "user-a",
                    OFFLINE_SNAPSHOT_KEYS.recentDoc(`doc-${i}`),
                ),
                null,
                `doc-${i} should have been evicted`,
            );
        }
        // Touch doc-5 via readSnapshot so it becomes the most recently used
        assertEquals(
            await readSnapshot<{ id: string }>(
                "user-a",
                OFFLINE_SNAPSHOT_KEYS.recentDoc("doc-5"),
            ),
            { id: "doc-5" },
        );

        // Write one more doc (doc-25): doc-6 (now oldest) must be evicted, NOT doc-5
        await writeSnapshot(
            "user-a",
            OFFLINE_SNAPSHOT_KEYS.recentDoc("doc-25"),
            { id: "doc-25" },
        );
        assertEquals(
            await readSnapshot(
                "user-a",
                OFFLINE_SNAPSHOT_KEYS.recentDoc("doc-6"),
            ),
            null,
        );
        assertEquals(
            await readSnapshot<{ id: string }>(
                "user-a",
                OFFLINE_SNAPSHOT_KEYS.recentDoc("doc-5"),
            ),
            { id: "doc-5" },
        );
        assertEquals(
            await readSnapshot<{ id: string }>(
                "user-a",
                OFFLINE_SNAPSHOT_KEYS.recentDoc("doc-25"),
            ),
            { id: "doc-25" },
        );

        // user-b's doc is untouched
        assertEquals(
            await readSnapshot<{ id: string }>(
                "user-b",
                OFFLINE_SNAPSHOT_KEYS.recentDoc("b-doc-0"),
            ),
            { id: "b-doc-0" },
        );
    } finally {
        restoreIndexedDB(original);
    }
});

Deno.test("offline-snapshot: cancels in-flight queued writes when clearUserSnapshots or clearAllSnapshots is called", async () => {
    const original = (globalThis as Record<string, unknown>).indexedDB;
    setupMockIndexedDB();
    try {
        // Queue a write and immediately trigger clearUserSnapshots without awaiting
        const pendingWrite = writeSnapshot(
            "user-race",
            OFFLINE_SNAPSHOT_KEYS.HOME_NOTES,
            ["stale-data"],
        );
        const clearDone = clearUserSnapshots("user-race");
        await Promise.all([pendingWrite, clearDone]);

        assertEquals(
            await readSnapshot("user-race", OFFLINE_SNAPSHOT_KEYS.HOME_NOTES),
            null,
        );

        // Same check with clearAllSnapshots
        const pendingWrite2 = writeSnapshot(
            "user-race",
            OFFLINE_SNAPSHOT_KEYS.WEBAPPS,
            { apps: ["stale-app"] },
        );
        const clearAllDone = clearAllSnapshots();
        await Promise.all([pendingWrite2, clearAllDone]);

        assertEquals(
            await readSnapshot("user-race", OFFLINE_SNAPSHOT_KEYS.WEBAPPS),
            null,
        );
    } finally {
        restoreIndexedDB(original);
    }
});

Deno.test("offline-snapshot: silently degrades when IndexedDB is unavailable, throws, or hits quota", async () => {
    const original = (globalThis as Record<string, unknown>).indexedDB;
    try {
        // 1. IndexedDB undefined
        delete (globalThis as Record<string, unknown>).indexedDB;
        await writeSnapshot("user-1", OFFLINE_SNAPSHOT_KEYS.HOME_NOTES, ["x"]);
        assertEquals(
            await readSnapshot("user-1", OFFLINE_SNAPSHOT_KEYS.HOME_NOTES),
            null,
        );
        await clearUserSnapshots("user-1");
        await clearAllSnapshots();

        // 2. IndexedDB.open throws synchronously (e.g. SecurityError in private mode)
        (globalThis as Record<string, unknown>).indexedDB = {
            open() {
                throw new DOMException("Access denied", "SecurityError");
            },
        };
        await writeSnapshot("user-1", OFFLINE_SNAPSHOT_KEYS.HOME_NOTES, ["x"]);
        assertEquals(
            await readSnapshot("user-1", OFFLINE_SNAPSHOT_KEYS.HOME_NOTES),
            null,
        );
        await clearUserSnapshots("user-1");
        await clearAllSnapshots();

        // 3. QuotaExceededError on put
        const mock = setupMockIndexedDB();
        await writeSnapshot(
            "user-1",
            OFFLINE_SNAPSHOT_KEYS.recentDoc("doc-ok"),
            { id: "doc-ok" },
        );
        mock.abortNextMockIndexedDBPut(
            new DOMException("Quota exceeded", "QuotaExceededError"),
        );
        await writeSnapshot("user-1", OFFLINE_SNAPSHOT_KEYS.HOME_NOTES, [
            "too-big",
        ]);
        assertEquals(
            await readSnapshot("user-1", OFFLINE_SNAPSHOT_KEYS.HOME_NOTES),
            null,
        );

        // Even if recency touch on readSnapshot hits quota, readSnapshot still returns the data
        mock.abortNextMockIndexedDBPut(
            new DOMException("Quota exceeded", "QuotaExceededError"),
        );
        assertEquals(
            await readSnapshot<{ id: string }>(
                "user-1",
                OFFLINE_SNAPSHOT_KEYS.recentDoc("doc-ok"),
            ),
            { id: "doc-ok" },
        );
    } finally {
        restoreIndexedDB(original);
    }
});

Deno.test("offline-snapshot: ignores empty userId or key safely", async () => {
    const original = (globalThis as Record<string, unknown>).indexedDB;
    setupMockIndexedDB();
    try {
        await writeSnapshot("", OFFLINE_SNAPSHOT_KEYS.HOME_NOTES, ["bad"]);
        await writeSnapshot("   ", OFFLINE_SNAPSHOT_KEYS.HOME_NOTES, ["bad"]);
        await writeSnapshot("user-1", "", ["bad"]);
        assertEquals(
            await readSnapshot("", OFFLINE_SNAPSHOT_KEYS.HOME_NOTES),
            null,
        );
        assertEquals(await readSnapshot("user-1", ""), null);
        await clearUserSnapshots("");
    } finally {
        restoreIndexedDB(original);
    }
});
