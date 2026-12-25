import { test } from "vitest";
import { assertEquals } from "@std/assert";
import {
    clearAllSnapshots,
    clearUserSnapshots,
    OFFLINE_SNAPSHOT_KEYS as KEYS,
    readSnapshot,
    RECENT_DOC_MAX_ENTRIES,
    writeSnapshot,
} from "./offline-snapshot.ts";
import { setupMockIndexedDB } from "./test-mock-idb.ts";

async function withMockIdb(
    fn: (mock: ReturnType<typeof setupMockIndexedDB>) => Promise<void>,
): Promise<void> {
    const env = globalThis as Record<string, unknown>;
    const original = env.indexedDB;
    const mock = setupMockIndexedDB();
    try {
        await fn(mock);
    } finally {
        if (original === undefined) delete env.indexedDB;
        else env.indexedDB = original;
    }
}

test("offline-snapshot: reads/writes snapshots, isolates accounts, and ignores empty userId/key", async () => {
    await withMockIdb(async () => {
        await writeSnapshot("user-1", KEYS.HOME_NOTES, [
            { id: "n1", title: "Note 1" },
        ]);
        await writeSnapshot("user-1", KEYS.WEBAPPS, {
            apps: [{ id: "a1", name: "App 1" }],
            groups: [{ id: "g1", name: "Group 1" }],
        });
        await writeSnapshot("user-1", KEYS.recentDoc("doc-1"), {
            id: "doc-1",
            body: "# Hello",
        });

        assertEquals(await readSnapshot("user-1", KEYS.HOME_NOTES), [
            { id: "n1", title: "Note 1" },
        ]);
        assertEquals(await readSnapshot("user-1", KEYS.WEBAPPS), {
            apps: [{ id: "a1", name: "App 1" }],
            groups: [{ id: "g1", name: "Group 1" }],
        });
        assertEquals(await readSnapshot("user-1", KEYS.recentDoc("doc-1")), {
            id: "doc-1",
            body: "# Hello",
        });
        assertEquals(await readSnapshot("user-1", "missing-key"), null);

        // Empty userId or key is ignored safely
        await writeSnapshot("", KEYS.HOME_NOTES, ["bad"]);
        await writeSnapshot("   ", KEYS.HOME_NOTES, ["bad"]);
        await writeSnapshot("user-1", "", ["bad"]);
        assertEquals(await readSnapshot("", KEYS.HOME_NOTES), null);
        assertEquals(await readSnapshot("user-1", ""), null);
        await clearUserSnapshots("");

        // Strict per-user isolation and clearUserSnapshots / clearAllSnapshots
        await writeSnapshot("alice", KEYS.HOME_NOTES, ["alice-note"]);
        await writeSnapshot("alice", KEYS.WEBAPPS, { apps: ["alice-app"] });
        await writeSnapshot("bob", KEYS.HOME_NOTES, ["bob-note"]);
        await writeSnapshot("bob", KEYS.WEBAPPS, { apps: ["bob-app"] });

        assertEquals(await readSnapshot("alice", KEYS.HOME_NOTES), [
            "alice-note",
        ]);
        assertEquals(await readSnapshot("bob", KEYS.HOME_NOTES), ["bob-note"]);
        assertEquals(await readSnapshot("charlie", KEYS.HOME_NOTES), null);

        await clearUserSnapshots("alice");
        assertEquals(await readSnapshot("alice", KEYS.HOME_NOTES), null);
        assertEquals(await readSnapshot("alice", KEYS.WEBAPPS), null);
        assertEquals(await readSnapshot("bob", KEYS.HOME_NOTES), ["bob-note"]);
        assertEquals(await readSnapshot("bob", KEYS.WEBAPPS), {
            apps: ["bob-app"],
        });

        await clearAllSnapshots();
        assertEquals(await readSnapshot("bob", KEYS.HOME_NOTES), null);
        assertEquals(await readSnapshot("bob", KEYS.WEBAPPS), null);
    });
});

test("offline-snapshot: enforces 20-entry per-user LRU cap on recent-doc snapshots and refreshes recency on read", async () => {
    await withMockIdb(async () => {
        await writeSnapshot("user-b", KEYS.recentDoc("b-doc-0"), {
            id: "b-doc-0",
        });

        for (let i = 0; i < RECENT_DOC_MAX_ENTRIES + 5; i++) {
            await writeSnapshot("user-a", KEYS.recentDoc(`doc-${i}`), {
                id: `doc-${i}`,
            });
        }
        for (let i = 0; i < 5; i++) {
            assertEquals(
                await readSnapshot("user-a", KEYS.recentDoc(`doc-${i}`)),
                null,
                `doc-${i} should have been evicted`,
            );
        }

        // Touch doc-5 via readSnapshot so doc-6 becomes the next eviction victim
        assertEquals(await readSnapshot("user-a", KEYS.recentDoc("doc-5")), {
            id: "doc-5",
        });
        await writeSnapshot("user-a", KEYS.recentDoc("doc-25"), {
            id: "doc-25",
        });

        assertEquals(
            await readSnapshot("user-a", KEYS.recentDoc("doc-6")),
            null,
        );
        assertEquals(await readSnapshot("user-a", KEYS.recentDoc("doc-5")), {
            id: "doc-5",
        });
        assertEquals(await readSnapshot("user-a", KEYS.recentDoc("doc-25")), {
            id: "doc-25",
        });
        assertEquals(await readSnapshot("user-b", KEYS.recentDoc("b-doc-0")), {
            id: "b-doc-0",
        });
    });
});

test("offline-snapshot: cancels in-flight queued writes when clearUserSnapshots or clearAllSnapshots is called", async () => {
    await withMockIdb(async () => {
        await Promise.all([
            writeSnapshot("user-race", KEYS.HOME_NOTES, ["stale-data"]),
            clearUserSnapshots("user-race"),
        ]);
        assertEquals(await readSnapshot("user-race", KEYS.HOME_NOTES), null);

        await Promise.all([
            writeSnapshot("user-race", KEYS.WEBAPPS, { apps: ["stale-app"] }),
            clearAllSnapshots(),
        ]);
        assertEquals(await readSnapshot("user-race", KEYS.WEBAPPS), null);
    });
});

test("offline-snapshot: silently degrades when IndexedDB is unavailable, throws, or hits quota", async () => {
    await withMockIdb(async () => {
        const env = globalThis as Record<string, unknown>;
        const assertDegradesSilently = async () => {
            await writeSnapshot("user-1", KEYS.HOME_NOTES, ["x"]);
            assertEquals(await readSnapshot("user-1", KEYS.HOME_NOTES), null);
            await clearUserSnapshots("user-1");
            await clearAllSnapshots();
        };

        // 1. IndexedDB undefined
        delete env.indexedDB;
        await assertDegradesSilently();

        // 2. IndexedDB.open throws synchronously (e.g. SecurityError in private mode)
        env.indexedDB = {
            open() {
                throw new DOMException("Access denied", "SecurityError");
            },
        };
        await assertDegradesSilently();

        // 3. QuotaExceededError on put and on recency touch during readSnapshot
        const mock = setupMockIndexedDB();
        await writeSnapshot("user-1", KEYS.recentDoc("doc-ok"), {
            id: "doc-ok",
        });
        mock.abortNextMockIndexedDBPut(
            new DOMException("Quota exceeded", "QuotaExceededError"),
        );
        await writeSnapshot("user-1", KEYS.HOME_NOTES, ["too-big"]);
        assertEquals(await readSnapshot("user-1", KEYS.HOME_NOTES), null);

        mock.abortNextMockIndexedDBPut(
            new DOMException("Quota exceeded", "QuotaExceededError"),
        );
        assertEquals(await readSnapshot("user-1", KEYS.recentDoc("doc-ok")), {
            id: "doc-ok",
        });
    });
});
