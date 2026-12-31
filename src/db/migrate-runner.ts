import { migrate } from "drizzle-orm/sqlite-proxy/migrator";
import { repairLegacyCapabilityChecks } from "./ai-evidence-migration.ts";
import type { DatabaseStore } from "./database.ts";

export async function migrateDatabase(store: DatabaseStore): Promise<void> {
    await store.run(async (db) => {
        await migrate(db, (statements) => {
            store.migrate(statements);
            return Promise.resolve();
        }, { migrationsFolder: "./drizzle" });
    });
    await store.nativeTransaction((db) => {
        repairLegacyCapabilityChecks(db);
    });
}
