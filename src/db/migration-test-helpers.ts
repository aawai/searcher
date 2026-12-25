import { readFile } from "node:fs/promises";
import type { DatabaseSync } from "node:sqlite";
import { type DatabaseStore, openDatabase } from "./database.ts";

export interface LoadedMigration {
    idx: number;
    tag: string;
    when: number;
    rawSql: string;
    statements: string[];
}

async function sha256Hex(text: string): Promise<string> {
    const digest = await crypto.subtle.digest(
        "SHA-256",
        new TextEncoder().encode(text),
    );
    return Array.from(
        new Uint8Array(digest),
        (byte) => byte.toString(16).padStart(2, "0"),
    ).join("");
}

export async function loadMigrations(): Promise<LoadedMigration[]> {
    const journal: {
        entries: Array<{ idx: number; tag: string; when: number }>;
    } = JSON.parse(
        await readFile(
            new URL("../../drizzle/meta/_journal.json", import.meta.url),
            "utf8",
        ),
    );
    return await Promise.all(
        journal.entries.map(async (entry) => {
            const rawSql = await readFile(
                new URL(`../../drizzle/${entry.tag}.sql`, import.meta.url),
                "utf8",
            );
            return {
                ...entry,
                rawSql,
                statements: rawSql.split("--> statement-breakpoint"),
            };
        }),
    );
}

export type MigrationSelector =
    | string
    | number
    | ((migration: LoadedMigration) => boolean);

export async function splitMigrations(selector: MigrationSelector): Promise<{
    before: LoadedMigration[];
    target: LoadedMigration;
    rest: LoadedMigration[];
}> {
    const all = await loadMigrations();
    const index = all.findIndex((m) =>
        typeof selector === "string"
            ? m.tag === selector || m.tag.startsWith(selector)
            : typeof selector === "number"
            ? m.idx === selector
            : selector(m)
    );
    if (index < 0) {
        throw new Error(`Missing migration matching ${String(selector)}`);
    }
    return {
        before: all.slice(0, index),
        target: all[index],
        rest: all.slice(index),
    };
}

export function withNative<T>(
    store: DatabaseStore,
    fn: (native: DatabaseSync) => T,
): Promise<T> {
    return store.exclusiveNative((native) => Promise.resolve(fn(native)));
}

export async function applyMigrations(
    store: DatabaseStore,
    migrations: LoadedMigration[],
): Promise<void> {
    await withNative(store, () => {
        for (const migration of migrations) {
            store.migrate(migration.statements);
        }
    });
}

export async function openDatabaseBefore(
    selector: MigrationSelector,
    options?: { withLedger?: boolean },
): Promise<{
    store: DatabaseStore;
    target: LoadedMigration;
    rest: LoadedMigration[];
}> {
    const { before, target, rest } = await splitMigrations(selector);
    const store = openDatabase(":memory:");
    if (options?.withLedger) {
        store.migrate([
            "CREATE TABLE IF NOT EXISTS `__drizzle_migrations` (id INTEGER PRIMARY KEY, hash text NOT NULL, created_at numeric)",
        ]);
        for (const migration of before) {
            const hash = await sha256Hex(migration.rawSql);
            store.migrate([
                ...migration.statements,
                `INSERT INTO \`__drizzle_migrations\` ("hash", "created_at") VALUES ('${hash}', '${migration.when}')`,
            ]);
        }
    } else {
        await applyMigrations(store, before);
    }
    return { store, target, rest };
}

export async function withMigrationStore<T>(
    selector: MigrationSelector,
    fn: (ctx: {
        store: DatabaseStore;
        target: LoadedMigration;
        rest: LoadedMigration[];
    }) => Promise<T>,
    options?: { withLedger?: boolean },
): Promise<T> {
    const ctx = await openDatabaseBefore(selector, options);
    try {
        return await fn(ctx);
    } finally {
        await ctx.store.close();
    }
}

export async function seedRawUsers(
    store: DatabaseStore,
    ids: readonly string[],
): Promise<void> {
    await withNative(store, (native) => {
        for (const id of ids) {
            native.exec(
                `INSERT INTO users (id, username, display_name, password_hash, created_at, updated_at) VALUES ('${id}', '${id}', '${id}', 'hash', 1, 1)`,
            );
        }
    });
}

export function readRollbackSql(tag: string): Promise<string> {
    return readFile(
        new URL(`../../drizzle/rollback/${tag}.sql`, import.meta.url),
        "utf8",
    );
}
