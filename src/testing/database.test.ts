import type { DatabaseSync } from "node:sqlite";
import { assertEquals, assertThrows } from "@std/assert";
import { test } from "vitest";
import { openDatabase } from "../db/database.ts";
import { createMemoryTestStore } from "./database.ts";

async function connectionSettings(db: DatabaseSync) {
    return [
        "foreign_keys",
        "journal_mode",
        "synchronous",
        "busy_timeout",
        "cache_size",
        "temp_store",
        "mmap_size",
        "journal_size_limit",
    ].map((key) => db.prepare(`PRAGMA ${key}`).get());
}

function matches(db: DatabaseSync) {
    return db.prepare(
        "SELECT title FROM documents_fts WHERE documents_fts MATCH 'olation'",
    ).all().map((row) => row.title);
}

test("memory fixtures isolate FTS writes, schema changes and connection settings", async () => {
    const original = openDatabase(":memory:");
    const expected = await original.exclusiveNative(connectionSettings)
        .finally(() => original.close());
    const first = await createMemoryTestStore();
    try {
        await first.exclusiveNative(async (db) => {
            db.exec(`
                INSERT INTO documents_fts(title, body) VALUES ('isolation', '');
                CREATE TABLE private_table (id INTEGER);
                PRAGMA foreign_keys=OFF;
                PRAGMA cache_size=42;
            `);
            assertEquals(matches(db), ["isolation"]);
        });
        const second = await createMemoryTestStore();
        try {
            assertEquals(await second.exclusiveNative(connectionSettings), expected);
            await second.exclusiveNative(async (db) => {
                assertEquals(matches(db), []);
                db.exec("CREATE TABLE private_table (id INTEGER)");
                assertThrows(
                    () => db.exec("INSERT INTO document_fts_map(document_id) VALUES ('missing')"),
                    Error,
                    "FOREIGN KEY constraint failed",
                );
            });
        } finally {
            await second.close();
        }
        await first.exclusiveNative(async (db) => {
            assertEquals(matches(db), ["isolation"]);
        });
    } finally {
        await first.close();
    }
});
