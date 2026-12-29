import { renameSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { mkdir } from "node:fs/promises";
import { test, vi } from "vitest";

const fsStubs = vi.hoisted(() => ({
    rename: null as null | ((oldPath: string, newPath: string) => Promise<void>),
}));
vi.mock("node:fs/promises", async (importOriginal) => {
    const actual = await importOriginal<typeof import("node:fs/promises")>();
    return {
        ...actual,
        rename: (oldPath: string, newPath: string) =>
            fsStubs.rename
                ? fsStubs.rename(String(oldPath), String(newPath))
                : actual.rename(oldPath, newPath),
    };
});
import {
    assertEquals,
    assertInstanceOf,
    assertRejects,
    assertThrows,
} from "@std/assert";
import { sql } from "drizzle-orm";
import { openDatabase, WAL_INIT_PRAGMAS } from "./database.ts";
import { collectAiAssets, reserveAiFile } from "./ai-asset-cleanup.ts";
import { AiBlobStore } from "../internal/storage/binary-asset-store.ts";
import { migrateDatabase } from "./migrate.ts";
import { users } from "./schema.ts";
import {
    insertTestUser,
    withTempDir,
    withTestStore,
} from "../testing/helpers.ts";

test("database: openDatabase with :memory: and migrateDatabase is idempotent", async () => {
    await withTestStore(async (store) => {
        const countBefore = await store.run((db) =>
            db.select().from(users).all()
        );
        assertEquals(countBefore.length, 0);

        await migrateDatabase(store);
        const countAfter = await store.run((db) =>
            db.select().from(users).all()
        );
        assertEquals(countAfter.length, 0);
    }, ":memory:");
});

test("database: run queue executes in FIFO order with promise coordination", async () => {
    await withTestStore(async (store) => {
        const log: number[] = [];
        const gate1 = Promise.withResolvers<void>();
        const gate2 = Promise.withResolvers<void>();

        const p1 = store.run(async () => {
            await gate1.promise;
            log.push(1);
            return 1;
        });
        const p2 = store.run(async () => {
            await gate2.promise;
            log.push(2);
            return 2;
        });
        const p3 = store.run(() => {
            log.push(3);
            return Promise.resolve(3);
        });

        // Even if gate2 is resolved first, p2 cannot run before p1 completes because of FIFO #tail queue
        gate2.resolve();
        gate1.resolve();

        assertEquals(await Promise.all([p1, p2, p3]), [1, 2, 3]);
        assertEquals(log, [1, 2, 3]);
    });
});

test("database: transaction rollback preserves consistency and next FIFO operations succeed", async () => {
    await withTestStore(async (store) => {
        const now = Date.now();
        const id1 = await insertTestUser(store, {
            username: "user_initial",
            displayName: "User Initial",
            passwordHash: "hash1",
            createdAt: now,
            updatedAt: now,
        });

        // Failed transaction should rollback completely
        await assertRejects(
            () =>
                store.run((db) =>
                    db.transaction(async (tx) => {
                        await tx.insert(users).values({
                            id: crypto.randomUUID(),
                            username: "user_to_rollback",
                            displayName: "User Rollback",
                            passwordHash: "hash2",
                            role: "user",
                            disabled: false,
                            authVersion: 1,
                            createdAt: now,
                            updatedAt: now,
                        });
                        throw new Error("Simulated transaction failure");
                    })
                ),
            Error,
            "Simulated transaction failure",
        );

        const rows = await store.run((db) => db.select().from(users).all());
        assertEquals(rows.length, 1);
        assertEquals(rows[0].id, id1);

        // Next FIFO operation after failure must execute successfully
        await insertTestUser(store, {
            username: "user_subsequent",
            displayName: "User Subsequent",
            passwordHash: "hash3",
            createdAt: now,
            updatedAt: now,
        });
        const rowsAfter = await store.run((db) =>
            db.select().from(users).all()
        );
        assertEquals(rowsAfter.length, 2);
    });
});

test("database: nested store.run on the same store rejects immediately instead of deadlocking", async () => {
    await withTestStore(async (store) => {
        await assertRejects(
            () =>
                store.run(async () => {
                    await store.run((db) => db.select().from(users).all());
                }),
            Error,
            "Nested DatabaseStore.run() is forbidden",
        );

        // Queue remains healthy after rejected nested run
        const rows = await store.run((db) => db.select().from(users).all());
        assertEquals(rows.length, 0);
    });
});

test("database: nesting two distinct DatabaseStore instances is allowed", async () => {
    await withTestStore(async (storeA) => {
        await withTestStore(async (storeB) => {
            const counts = await storeA.run(async (dbA) => {
                const a = await dbA.select().from(users).all();
                const b = await storeB.run((dbB) =>
                    dbB.select().from(users).all()
                );
                return [a.length, b.length];
            });
            assertEquals(counts, [0, 0]);
        });
    });
});

test("database: drizzle get() is rejected at runtime", async () => {
    await withTestStore(async (store) => {
        const err = await assertRejects(
            () =>
                store.run(async (db) => {
                    await db.select().from(users).limit(1).get();
                }),
            Error,
        );
        const causeMsg = err instanceof Error && err.cause instanceof Error
            ? err.cause.message
            : err instanceof Error
            ? err.message
            : String(err);
        assertEquals(causeMsg, "Use all() or limit(1), not get()");
    });
});

test("database: nativeTransaction rolls back on throw and keeps FIFO queue healthy", async () => {
    await withTestStore(async (store) => {
        const now = Date.now();
        await assertRejects(
            () =>
                store.nativeTransaction((native) => {
                    native.prepare(
                        "INSERT INTO users (id, username, display_name, password_hash, role, disabled, auth_version, created_at, updated_at) VALUES (?, ?, ?, ?, 'user', 0, 1, ?, ?)",
                    ).run(
                        crypto.randomUUID(),
                        "native_tx_rollback",
                        "Native Tx Rollback",
                        "hash",
                        now,
                        now,
                    );
                    throw new Error("Simulated native transaction failure");
                }),
            Error,
            "Simulated native transaction failure",
        );

        const rows = await store.run((db) => db.select().from(users).all());
        assertEquals(rows.length, 0);
    });
});

test("database: a writer crossing a path swap cannot sweep the published original", async () => {
    await withTempDir("searcher_binding_", async (dir) => {
        const path = dir + "/live.sqlite";
        const staged = dir + "/incoming.sqlite";
        const files = new AiBlobStore(dir + "/assets");
        const bytes = new Uint8Array([1, 2, 3]);
        const ref = await files.write("original", bytes);
        const incoming = openDatabase(staged);
        await migrateDatabase(incoming);
        await incoming.close();
        const retired = openDatabase(path);
        try {
            await migrateDatabase(retired);
            await retired.nativeTransaction((db) => reserveAiFile(db, ref));
            const exec = Object.getOwnPropertyDescriptor(
                DatabaseSync.prototype, "exec",
            )!.value as DatabaseSync["exec"];
            const hook = vi.spyOn(DatabaseSync.prototype, "exec").mockImplementation(
                function (this: DatabaseSync, sql: string) {
                    exec.call(this, sql);
                    if (sql === WAL_INIT_PRAGMAS) renameSync(staged, path);
                },
            );
            try {
                assertThrows(() => openDatabase(path), Error, "Database was replaced during open");
            } finally {
                hook.mockRestore();
            }
            assertEquals(await collectAiAssets(retired, files), 0);
            assertEquals(await files.readBytes(ref), bytes);
        } finally {
            await retired.close();
        }
    });
});

test("database: an open cannot create a database in the restore gap; rollback restores custody", async () => {
    await withTempDir("searcher_binding_rollback_", async (dir) => {
        const path = dir + "/live.sqlite";
        const store = openDatabase(path);
        const { rename } = await vi.importActual<typeof import("node:fs/promises")>("node:fs/promises");
        fsStubs.rename = async (from, to) => {
            if (from.startsWith(path + ".restore-")) {
                assertThrows(() => openDatabase(path), Error, "database is locked");
                throw new Error("install interrupted");
            }
            await rename(from, to);
        };
        try {
            await migrateDatabase(store);
            await assertRejects(
                () => store.exclusiveRestore((native, replace) => replace(native.serialize())),
                Error,
                "install interrupted",
            );
            assertEquals(store.isCurrentFile(), true);
            assertEquals(await store.read((db) => db.select().from(users).all()), []);
        } finally {
            fsStubs.rename = null;
            await store.close();
        }
    });
});

test("database: #replace marks store closed with AggregateError when rollback reopen fails", async () => {
    await withTempDir("searcher_test_replace_fail_", async (dir) => {
        const dbPath = `${dir}/searcher.sqlite`;
        const store = openDatabase(dbPath);
        await migrateDatabase(store);
        const { rename: origRename } = await vi.importActual<
            typeof import("node:fs/promises")
        >("node:fs/promises");
        fsStubs.rename = async (oldPath, newPath) => {
            if (
                String(newPath) === dbPath &&
                String(oldPath).includes(".restore-")
            ) {
                throw new Error("simulated install rename failure");
            }
            if (
                String(newPath) === dbPath &&
                String(oldPath).includes(".before-restore-")
            ) {
                await mkdir(dbPath);
                throw new Error("simulated rollback rename failure");
            }
            return await origRename(oldPath, newPath);
        };
        try {
            const err = await assertRejects(
                () =>
                    store.exclusiveRestore((_native, replace) =>
                        replace(new Uint8Array([1, 2, 3, 4]))
                    ),
                AggregateError,
            );
            assertInstanceOf(err, AggregateError);
            await assertRejects(
                () => store.run((db) => db.select().from(users).all()),
                Error,
                "Database is closed",
            );
        } finally {
            fsStubs.rename = null;
        }
    });
});

test("database: file-backed store.read() runs concurrently, bypasses write FIFO, and is read-only", async () => {
    await withTempDir("searcher_test_read_pool_", async (dir) => {
        const store = openDatabase(`${dir}/searcher.sqlite`);
        try {
            await migrateDatabase(store);
            const now = Date.now();
            const userId = await insertTestUser(store, {
                username: "reader_seed",
                createdAt: now,
            });

            // 1. Verify 4 concurrent readers enter simultaneously (pool size = 4),
            //    while 5th and 6th proceed after slots free up.
            const entered4 = Promise.withResolvers<void>();
            const release4 = Promise.withResolvers<void>();
            let activeCount = 0;
            let maxObserved = 0;
            const reads = Array.from({ length: 6 }, (_, idx) =>
                store.read(async (db) => {
                    activeCount++;
                    maxObserved = Math.max(maxObserved, activeCount);
                    if (activeCount === 4) entered4.resolve();
                    if (idx < 4) await release4.promise;
                    try {
                        return await db.select({ id: users.id }).from(users)
                            .all();
                    } finally {
                        activeCount--;
                    }
                }));
            await entered4.promise;
            assertEquals(maxObserved, 4);
            release4.resolve();
            const results = await Promise.all(reads);
            for (const rows of results) {
                assertEquals(rows.map((r) => r.id), [userId]);
            }

            // 2. Verify store.read() bypasses a blocked store.run() write queue.
            const writeStarted = Promise.withResolvers<void>();
            const releaseWrite = Promise.withResolvers<void>();
            const blockedWrite = store.run(async () => {
                writeStarted.resolve();
                await releaseWrite.promise;
            });
            await writeStarted.promise;
            const bypassedRows = await store.read((db) =>
                db.select({ id: users.id }).from(users).all()
            );
            assertEquals(bypassedRows.map((r) => r.id), [userId]);
            releaseWrite.resolve();
            await blockedWrite;

            // 3. Verify read-only handles reject mutations.
            await assertRejects(() =>
                store.read((db) =>
                    db.insert(users).values({
                        id: crypto.randomUUID(),
                        username: "should_fail_readonly",
                        displayName: "Fail",
                        passwordHash: "hash",
                        role: "user",
                        disabled: false,
                        authVersion: 1,
                        createdAt: now,
                        updatedAt: now,
                    }).run()
                )
            );

            // 4. Verify write and read PRAGMAs.
            const readPragmas = await store.read(async (db) => ({
                queryOnly: await db.all(sql`PRAGMA query_only`),
                cacheSize: await db.all(sql`PRAGMA cache_size`),
                tempStore: await db.all(sql`PRAGMA temp_store`),
                mmapSize: await db.all(sql`PRAGMA mmap_size`),
            }));
            assertEquals(readPragmas.queryOnly, [[1]]);
            assertEquals(readPragmas.cacheSize, [[-64000]]);
            assertEquals(readPragmas.tempStore, [[2]]);
            assertEquals(readPragmas.mmapSize, [[268435456]]);

            const writePragmas = await store.exclusiveNative((native) =>
                Promise.resolve({
                    journalMode: native.prepare("PRAGMA journal_mode").all()[0]
                        ?.journal_mode,
                    cacheSize: native.prepare("PRAGMA cache_size").all()[0]
                        ?.cache_size,
                    tempStore: native.prepare("PRAGMA temp_store").all()[0]
                        ?.temp_store,
                    mmapSize: native.prepare("PRAGMA mmap_size").all()[0]
                        ?.mmap_size,
                    journalSizeLimit: native.prepare(
                        "PRAGMA journal_size_limit",
                    ).all()[0]?.journal_size_limit,
                })
            );
            assertEquals(writePragmas.journalMode, "wal");
            assertEquals(writePragmas.cacheSize, -64000);
            assertEquals(writePragmas.tempStore, 2);
            assertEquals(writePragmas.mmapSize, 268435456);
            assertEquals(writePragmas.journalSizeLimit, 67108864);
        } finally {
            await store.close();
        }
    });
});

test("database: store.read() inside store.run() sees uncommitted writes and nested read() reuses slot", async () => {
    await withTempDir("searcher_test_read_passthrough_", async (dir) => {
        const store = openDatabase(`${dir}/searcher.sqlite`);
        try {
            await migrateDatabase(store);
            const now = Date.now();
            const uncommittedId = crypto.randomUUID();
            await assertRejects(
                () =>
                    store.run((db) =>
                        db.transaction(async (tx) => {
                            await tx.insert(users).values({
                                id: uncommittedId,
                                username: "uncommitted_reader_test",
                                displayName: "Uncommitted",
                                passwordHash: "hash",
                                role: "user",
                                disabled: false,
                                authVersion: 1,
                                createdAt: now,
                                updatedAt: now,
                            }).run();
                            const seenInside = await store.read((readDb) =>
                                readDb.select({ id: users.id }).from(users)
                                    .all()
                            );
                            assertEquals(
                                seenInside.map((r) => r.id),
                                [uncommittedId],
                            );
                            throw new Error("rollback uncommitted");
                        })
                    ),
                Error,
                "rollback uncommitted",
            );

            // After rollback, read-only connection sees 0 rows.
            const afterRollback = await store.read((db) =>
                store.read(() => db.select({ id: users.id }).from(users).all())
            );
            assertEquals(afterRollback, []);
        } finally {
            await store.close();
        }
    });
});

test("database: exclusiveNative and #replace drain active readers, block new readers, and reopen cleanly", async () => {
    await withTempDir("searcher_test_read_drain_", async (dir) => {
        const store = openDatabase(`${dir}/searcher.sqlite`);
        try {
            await migrateDatabase(store);
            const now = Date.now();
            const initialId = await insertTestUser(store, {
                username: "before_replace",
                createdAt: now,
            });
            const snapshot = await store.exclusiveNative((native) =>
                Promise.resolve(native.serialize())
            );
            const secondId = await insertTestUser(store, {
                username: "after_snapshot",
                createdAt: now,
            });

            // Warm up idle reader handle and verify sync migrate() refuses active reader.
            assertEquals(
                (await store.read((db) =>
                    db.select({ id: users.id }).from(users).all()
                )).length,
                2,
            );

            const events: string[] = [];
            const activeReaderEntered = Promise.withResolvers<void>();
            const releaseActiveReader = Promise.withResolvers<void>();

            const activeReader = store.read(async (db) => {
                events.push("reader1:start");
                activeReaderEntered.resolve();
                await releaseActiveReader.promise;
                const rows = await db.select({ id: users.id }).from(users)
                    .all();
                events.push(`reader1:end:${rows.length}`);
                return rows;
            });
            await activeReaderEntered.promise;

            assertThrows(
                () => store.migrate([]),
                Error,
                "read-only connections are active",
            );

            const exclusiveTask = store.exclusiveRestore(
                async (_native, replace) => {
                    events.push("exclusive:start");
                    await replace(snapshot);
                    events.push("exclusive:end");
                },
            );
            await Promise.resolve();
            assertEquals(events, ["reader1:start"]);

            // Queued reader starts while exclusiveNative drain barrier is active.
            const queuedReader = store.read(async (db) => {
                events.push("reader2:start");
                return await db.select({ id: users.id }).from(users).all();
            });
            await Promise.resolve();
            assertEquals(events, ["reader1:start"]);

            releaseActiveReader.resolve();
            const [r1, , r2] = await Promise.all([
                activeReader,
                exclusiveTask,
                queuedReader,
            ]);
            assertEquals(r1.map((r) => r.id).sort(), [initialId, secondId]
                .sort());
            assertEquals(r2.map((r) => r.id), [initialId]);
            assertEquals(events, [
                "reader1:start",
                "reader1:end:2",
                "exclusive:start",
                "exclusive:end",
                "reader2:start",
            ]);

            // Sync migrate() succeeds once no readers are active and clears idle handles.
            store.migrate([]);
            const afterMigrate = await store.read((db) =>
                db.select({ id: users.id }).from(users).all()
            );
            assertEquals(afterMigrate.map((r) => r.id), [initialId]);
        } finally {
            await store.close();
        }
    });
});

test("database: close() drains active readers and rejects queued/subsequent readers", async () => {
    await withTempDir("searcher_test_read_close_", async (dir) => {
        const store = openDatabase(`${dir}/searcher.sqlite`);
        await migrateDatabase(store);
        const now = Date.now();
        await insertTestUser(store, {
            username: "close_drain_user",
            createdAt: now,
        });

        const all4Entered = Promise.withResolvers<void>();
        const release4 = Promise.withResolvers<void>();
        let entered = 0;
        const activeReads = Array.from({ length: 4 }, () =>
            store.read(async (db) => {
                entered++;
                if (entered === 4) all4Entered.resolve();
                await release4.promise;
                return await db.select({ id: users.id }).from(users).all();
            }));
        await all4Entered.promise;

        const queuedRead = store.read((db) =>
            db.select({ id: users.id }).from(users).all()
        );
        const closePromise = store.close();

        await assertRejects(() => queuedRead, Error, "Database is closed");
        await assertRejects(
            () => store.read((db) => db.select({ id: users.id }).from(users).all()),
            Error,
            "Database is closed",
        );

        release4.resolve();
        const completed = await Promise.all(activeReads);
        await closePromise;
        for (const rows of completed) {
            assertEquals(rows.length, 1);
        }
    });
});
