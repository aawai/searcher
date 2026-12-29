import { DatabaseSync } from "node:sqlite";
import { DatabaseStore, openDatabase, WAL_INIT_PRAGMAS } from "../db/database.ts";
import { migrateDatabase } from "../db/migrate.ts";

export async function createMigratedStore(path: string): Promise<DatabaseStore> {
    const store = openDatabase(path);
    try {
        await migrateDatabase(store);
        return store;
    } catch (error) {
        await store.close();
        throw error;
    }
}

let template: Promise<Uint8Array> | undefined;

async function buildTemplate(): Promise<Uint8Array> {
    const store = await createMigratedStore(":memory:");
    try {
        return await store.exclusiveNative(async (native) => native.serialize());
    } finally {
        await store.close();
    }
}

export async function createMemoryTestStore(): Promise<DatabaseStore> {
    if (
        typeof DatabaseSync.prototype.serialize !== "function" ||
        typeof DatabaseSync.prototype.deserialize !== "function"
    ) {
        return createMigratedStore(":memory:");
    }

    const bytes = await (template ??= buildTemplate());
    const native = new DatabaseSync(":memory:");
    try {
        // Node copies the image. Connection pragmas must be applied after replacement.
        native.deserialize(bytes);
        native.exec(WAL_INIT_PRAGMAS + " PRAGMA journal_mode=MEMORY;");
        return new DatabaseStore(native);
    } catch (error) {
        native.close();
        throw error;
    }
}
