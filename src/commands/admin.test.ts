import { test } from "vitest";
import { assertEquals } from "@std/assert";
import { eq } from "drizzle-orm";
import { openDatabase } from "../db/database.ts";
import { migrateDatabase } from "../db/migrate.ts";
import { preferences } from "../db/schema.ts";
import { DEFAULT_BOTANICAL_SCENE } from "../shared/contracts.ts";
import { insertAdminAccount } from "./admin.ts";

test("insertAdminAccount seeds botanicalScene with DEFAULT_BOTANICAL_SCENE", async () => {
    const store = openDatabase(":memory:");
    try {
        await migrateDatabase(store);
        const userId = await insertAdminAccount(store, {
            username: "cli_admin",
            passwordHash: "pbkdf2$test-hash",
            now: 1700000000000,
        });

        const [prefs] = await store.run((db) =>
            db
                .select({
                    defaultEngine: preferences.defaultEngine,
                    theme: preferences.theme,
                    botanicalScene: preferences.botanicalScene,
                })
                .from(preferences)
                .where(eq(preferences.userId, userId))
                .limit(1)
                .all()
        );

        assertEquals(prefs, {
            defaultEngine: "bing",
            theme: "system",
            botanicalScene: DEFAULT_BOTANICAL_SCENE,
        });
    } finally {
        await store.close();
    }
});
