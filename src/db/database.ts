import { AsyncLocalStorage } from "node:async_hooks";
import { DatabaseSync } from "node:sqlite";
import { dirname } from "@std/path";
import { drizzle } from "drizzle-orm/sqlite-proxy";
import * as schema from "./schema.ts";

export type SearchDatabase = ReturnType<typeof createDrizzle>;
type SQLiteValue = string | number | bigint | null | Uint8Array;
type PreparedStatement = ReturnType<DatabaseSync["prepare"]>;

const STATEMENT_CACHE_LIMIT = 256;
const WAL_INIT_PRAGMAS =
    "PRAGMA foreign_keys=ON; PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL; PRAGMA busy_timeout=5000;";
const activeStores = new AsyncLocalStorage<Set<DatabaseStore>>();

function isSQLiteValue(value: unknown): value is SQLiteValue {
    return value === null || typeof value === "string" ||
        typeof value === "number" ||
        typeof value === "bigint" || value instanceof Uint8Array;
}

function createDrizzle(
    native: DatabaseSync,
    statementCache: Map<string, PreparedStatement>,
) {
    return drizzle((sql, params, method) => {
        if (method === "get") {
            throw new Error("Use all() or limit(1), not get()");
        }
        if (!params.every(isSQLiteValue)) {
            throw new TypeError("Unsupported SQLite parameter");
        }
        let statement = statementCache.get(sql);
        if (statement) {
            statementCache.delete(sql);
            statementCache.set(sql, statement);
        } else {
            statement = native.prepare(sql);
            if (statementCache.size >= STATEMENT_CACHE_LIMIT) {
                const oldest = statementCache.keys().next().value;
                if (oldest !== undefined) {
                    statementCache.delete(oldest);
                }
            }
            statementCache.set(sql, statement);
        }
        if (method === "run") {
            statement.run(...params);
            return Promise.resolve({ rows: [] });
        }
        statement.setReturnArrays(true);
        const rows: unknown = statement.all(...params);
        if (
            !Array.isArray(rows) ||
            !rows.every((row) => Array.isArray(row) && row.every(isSQLiteValue))
        ) {
            throw new TypeError("SQLite returned unexpected rows");
        }
        return Promise.resolve({ rows });
    }, { schema });
}

export class DatabaseStore {
    #tail: Promise<void> = Promise.resolve();
    #closed = false;
    #statementCache = new Map<string, PreparedStatement>();
    #db: SearchDatabase;

    constructor(
        private native: DatabaseSync,
        private readonly path = ":memory:",
    ) {
        this.#db = createDrizzle(native, this.#statementCache);
    }

    get storagePath(): string {
        return this.path;
    }

    run<T>(fn: (db: SearchDatabase) => Promise<T> | T): Promise<T> {
        if (this.#closed) {
            return Promise.reject(new Error("Database is closed"));
        }
        const active = activeStores.getStore();
        if (active?.has(this)) {
            return Promise.reject(
                new Error(
                    "Nested DatabaseStore.run() is forbidden (would deadlock FIFO queue)",
                ),
            );
        }
        const operation = this.#tail.then(() => {
            const next = new Set(active);
            next.add(this);
            return activeStores.run(next, () => fn(this.#db));
        });
        this.#tail = operation.then(() => {}, () => {});
        return operation;
    }
    /**
     * Runs `fn` in one synchronous native transaction while holding the FIFO
     * queue; a throw rolls the whole transaction back. Owned by migrations that
     * must compute values in TypeScript.
     */
    nativeTransaction<T>(fn: (native: DatabaseSync) => T): Promise<T> {
        return this.run(() => {
            this.native.exec("BEGIN IMMEDIATE");
            try {
                const result = fn(this.native);
                this.native.exec("COMMIT");
                return result;
            } catch (error) {
                this.native.exec("ROLLBACK");
                throw error;
            }
        });
    }
    // Keep SQLite and the asset swap inside the same FIFO maintenance window.
    exclusiveNative<T>(
        fn: (
            native: DatabaseSync,
            replace: (bytes: Uint8Array) => Promise<void>,
        ) => Promise<T>,
    ): Promise<T> {
        return this.run(() => fn(this.native, (bytes) => this.#replace(bytes)));
    }

    async #replace(bytes: Uint8Array): Promise<void> {
        if (this.path === ":memory:") {
            this.#statementCache.clear();
            this.native.deserialize(bytes);
            this.native.exec("PRAGMA foreign_keys=ON");
            this.#db = createDrizzle(this.native, this.#statementCache);
            return;
        }
        const staged = `${this.path}.restore-${crypto.randomUUID()}`;
        const previous = `${this.path}.before-restore-${crypto.randomUUID()}`;
        await Deno.writeFile(staged, bytes, { createNew: true });
        this.#statementCache.clear();
        this.native.close();
        let moved = false;
        let reopened = false;
        try {
            // close() checkpoints WAL; never attach stale sidecars to the restored file.
            for (const suffix of ["-wal", "-shm"]) {
                await Deno.remove(this.path + suffix).catch((error) => {
                    if (!(error instanceof Deno.errors.NotFound)) throw error;
                });
            }
            await Deno.rename(this.path, previous);
            moved = true;
            await Deno.rename(staged, this.path);
            this.native = new DatabaseSync(this.path);
            reopened = true;
            this.native.exec(WAL_INIT_PRAGMAS);
            this.#statementCache.clear();
            this.#db = createDrizzle(this.native, this.#statementCache);
        } catch (error) {
            if (reopened) {
                this.#statementCache.clear();
                this.native.close();
            }
            let reopenedDb: DatabaseSync | undefined;
            try {
                for (const suffix of ["-wal", "-shm"]) {
                    await Deno.remove(this.path + suffix).catch((cause) => {
                        if (!(cause instanceof Deno.errors.NotFound)) {
                            throw cause;
                        }
                    });
                }
                if (moved) await Deno.rename(previous, this.path);
                reopenedDb = new DatabaseSync(this.path);
                reopenedDb.exec(WAL_INIT_PRAGMAS);
                this.native = reopenedDb;
                this.#statementCache.clear();
                this.#db = createDrizzle(this.native, this.#statementCache);
            } catch (rollbackError) {
                if (reopenedDb) {
                    try {
                        reopenedDb.close();
                    } catch {
                        // Ignore close failure while failing closed.
                    }
                }
                this.#statementCache.clear();
                this.#closed = true;
                throw new AggregateError(
                    [error, rollbackError],
                    "Failed to restore SQLite and rollback failed",
                );
            }
            throw error;
        } finally {
            await Deno.remove(staged).catch((error) => {
                if (!(error instanceof Deno.errors.NotFound)) throw error;
            });
        }
        await Deno.remove(previous).catch((error) => {
            console.error(
                `Restored SQLite, but could not remove ${previous}`,
                error,
            );
        });
    }

    migrate(statements: readonly string[]): void {
        // SQLite ignores foreign_keys changes inside a transaction. Table rebuilds
        // must disable it before BEGIN, then validate every reference before COMMIT.
        this.#statementCache.clear();
        this.native.exec("PRAGMA foreign_keys=OFF");
        try {
            this.native.exec("BEGIN IMMEDIATE");
            try {
                for (const statement of statements) this.native.exec(statement);
                const violations = this.native.prepare(
                    "PRAGMA foreign_key_check",
                ).all();
                if (violations.length) {
                    throw new Error(
                        "Migration leaves invalid foreign key references",
                    );
                }
                this.native.exec("COMMIT");
            } catch (error) {
                this.native.exec("ROLLBACK");
                throw error;
            }
        } finally {
            this.native.exec("PRAGMA foreign_keys=ON");
            this.#statementCache.clear();
        }
    }
    async close(): Promise<void> {
        this.#closed = true;
        await this.#tail;
        this.#statementCache.clear();
        this.native.close();
    }
}

export function openDatabase(path: string): DatabaseStore {
    if (path !== ":memory:") Deno.mkdirSync(dirname(path), { recursive: true });
    const native = new DatabaseSync(path);
    try {
        native.exec(WAL_INIT_PRAGMAS);
        return new DatabaseStore(native, path);
    } catch (error) {
        native.close();
        throw error;
    }
}
