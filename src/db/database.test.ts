import { assertEquals, assertInstanceOf, assertRejects } from "@std/assert";
import { openDatabase } from "./database.ts";
import { migrateDatabase } from "./migrate.ts";
import { users } from "./schema.ts";
import {
    insertTestUser,
    withTempDir,
    withTestStore,
} from "../testing/helpers.ts";

Deno.test("database: openDatabase with :memory: and migrateDatabase is idempotent", async () => {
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
    });
});

Deno.test("database: run queue executes in FIFO order with promise coordination", async () => {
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

Deno.test("database: transaction rollback preserves consistency and next FIFO operations succeed", async () => {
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

Deno.test("database: nested store.run on the same store rejects immediately instead of deadlocking", async () => {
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

Deno.test("database: nesting two distinct DatabaseStore instances is allowed", async () => {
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

Deno.test("database: drizzle get() is rejected at runtime", async () => {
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

Deno.test("database: nativeTransaction rolls back on throw and keeps FIFO queue healthy", async () => {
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

Deno.test("database: #replace marks store closed with AggregateError when rollback reopen fails", async () => {
    await withTempDir("searcher_test_replace_fail_", async (dir) => {
        const dbPath = `${dir}/searcher.sqlite`;
        const store = openDatabase(dbPath);
        await migrateDatabase(store);
        const origRename = Deno.rename;
        Deno.rename = async (oldPath, newPath) => {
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
                await Deno.mkdir(dbPath);
                throw new Error("simulated rollback rename failure");
            }
            return await origRename(oldPath, newPath);
        };
        try {
            const err = await assertRejects(
                () =>
                    store.exclusiveNative((_native, replace) =>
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
            Deno.rename = origRename;
        }
    });
});
