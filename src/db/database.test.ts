import { assertEquals, assertRejects } from "@std/assert";
import { migrateDatabase } from "./migrate.ts";
import { users } from "./schema.ts";
import { insertTestUser, withTestStore } from "../testing/helpers.ts";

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
