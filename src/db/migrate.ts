import { openDatabase } from "./database.ts";
import { migrateDatabase } from "./migrate-runner.ts";

export { migrateDatabase };

if (import.meta.main) {
    const store = openDatabase(
        process.env.DATABASE_PATH ?? "./data/searcher.sqlite",
    );
    try {
        await migrateDatabase(store);
        console.log("Database migrated");
    } finally {
        await store.close();
    }
}
