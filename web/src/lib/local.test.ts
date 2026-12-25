import { test } from "vitest";
import { assertEquals, assertRejects } from "@std/assert";
import { deleteLocal, getLocal, listLocalKeys, setLocal } from "./local.ts";

// Writes complete out of issue order (3 hops for even writes, 1 for odd) so only
// caller-side serialisation preserves order.
async function completeAfterHops(hops: number, done: () => void) {
    for (let i = 0; i < hops; i++) await undefined;
    done();
}

function asyncReq<T>(produce: () => T) {
    const req = {
        result: undefined as unknown as T,
        error: null as unknown,
        onsuccess: null as (() => void) | null,
        onerror: null as (() => void) | null,
    };
    queueMicrotask(() => {
        req.result = produce();
        req.onsuccess?.();
    });
    return req;
}

function setupOutOfOrderMockIDB() {
    const stores = new Map<string, Map<string, unknown>>();
    let writeCount = 0;
    const getStore = (name: string) => {
        let store = stores.get(name);
        if (!store) {
            store = new Map();
            stores.set(name, store);
        }
        return store;
    };

    const mockIDB = {
        open() {
            const req = {
                result: null as unknown,
                error: null as unknown,
                onupgradeneeded: null as (() => void) | null,
                onsuccess: null as (() => void) | null,
                onerror: null as (() => void) | null,
            };
            queueMicrotask(() => {
                req.result = {
                    createObjectStore: getStore,
                    transaction(storeName: string) {
                        const store = getStore(storeName);
                        const tx = {
                            error: null as unknown,
                            oncomplete: null as (() => void) | null,
                            onerror: null as (() => void) | null,
                            objectStore: () => ({
                                get: (key: string) =>
                                    asyncReq(() => store.get(key)),
                                put: (val: unknown, key: string) =>
                                    void completeAfterHops(
                                        writeCount++ % 2 === 0 ? 3 : 1,
                                        () => {
                                            store.set(key, val);
                                            tx.oncomplete?.();
                                        },
                                    ),
                                delete: (key: string) =>
                                    void completeAfterHops(
                                        writeCount++ % 2 === 0 ? 3 : 1,
                                        () => {
                                            store.delete(key);
                                            tx.oncomplete?.();
                                        },
                                    ),
                                getAllKeys: () =>
                                    asyncReq(() => Array.from(store.keys())),
                            }),
                        };
                        return tx;
                    },
                    close() {},
                };
                req.onupgradeneeded?.();
                req.onsuccess?.();
            });
            return req;
        },
    };
    (globalThis as unknown as { indexedDB: unknown }).indexedDB = mockIDB;
}

test("web/local: fails fast when IndexedDB is unavailable and does not silently succeed", async () => {
    const env = globalThis as Record<string, unknown>;
    const originalIDB = env.indexedDB;
    delete env.indexedDB;
    try {
        for (
            const op of [
                () => setLocal("test-key", { body: "test" }),
                () => getLocal("test-key"),
                () => deleteLocal("test-key"),
            ]
        ) {
            await assertRejects(op, Error, "IndexedDB is not available");
        }
    } finally {
        env.indexedDB = originalIDB;
    }
});

test("web/local: preserves FIFO queue ordering across sequential writes, gets, and deletes", async () => {
    setupOutOfOrderMockIDB();
    const key = "draft:test-user:note-1";

    await setLocal(key, { body: "Draft 1", title: "Title 1", version: 1 });
    assertEquals(
        (await getLocal<{ body: string }>(key))?.body,
        "Draft 1",
    );

    await Promise.all([
        setLocal(key, { body: "Draft 2", title: "Title 2", version: 1 }),
        setLocal(key, { body: "Draft 3", title: "Title 3", version: 1 }),
        deleteLocal(key),
        setLocal(key, { body: "Draft 4", title: "Title 4", version: 2 }),
    ]);

    const res = await getLocal<{ body: string; version: number }>(key);
    assertEquals([res?.body, res?.version], ["Draft 4", 2]);

    await deleteLocal(key);
    assertEquals(await getLocal(key), undefined);
});

test("web/local: handles rapid write/delete races and prefix listing", async () => {
    setupOutOfOrderMockIDB();
    const key = "draft:test-user:race-check";

    await Promise.all(
        Array.from(
            { length: 20 },
            (_, idx) =>
                (idx + 1) % 5 === 0
                    ? deleteLocal(key)
                    : setLocal(key, { body: `Content ${idx + 1}` }),
        ),
    );
    assertEquals(await getLocal(key), undefined);

    await setLocal(key, { body: "Final Surviving Content" });
    assertEquals(
        (await getLocal<{ body: string }>(key))?.body,
        "Final Surviving Content",
    );
    await deleteLocal(key);

    await setLocal("draft:user-1:note-a", { body: "a" });
    await setLocal("draft:user-1:note-b", { body: "b" });
    await setLocal("draft:user-2:note-a", { body: "c" });
    await setLocal("search_history", ["q"]);
    assertEquals([...await listLocalKeys("draft:user-1:")].sort(), [
        "draft:user-1:note-a",
        "draft:user-1:note-b",
    ]);
    await Promise.all([
        deleteLocal("draft:user-1:note-a"),
        deleteLocal("draft:user-1:note-b"),
        deleteLocal("draft:user-2:note-a"),
        deleteLocal("search_history"),
    ]);
});
