import { AsyncLocalStorage } from "node:async_hooks";
import { mkdirSync, statSync } from "node:fs";
import { rename, rm, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { drizzle } from "drizzle-orm/sqlite-proxy";
import { isNotFoundError } from "../internal/fs/runtime.ts";
import * as schema from "./schema.ts";
import { migrateAiEvidence } from "./ai-evidence-migration.ts";

export type SearchDatabase = ReturnType<typeof createDrizzle>;
type SQLiteValue = string | number | bigint | null | Uint8Array;
type PreparedStatement = ReturnType<DatabaseSync["prepare"]>;

const STATEMENT_CACHE_LIMIT = 256;
const READ_POOL_SIZE = 4;
export const WAL_INIT_PRAGMAS =
    "PRAGMA foreign_keys=ON; PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL; PRAGMA busy_timeout=5000; PRAGMA cache_size=-64000; PRAGMA temp_store=MEMORY; PRAGMA mmap_size=268435456; PRAGMA journal_size_limit=67108864;";
const READ_INIT_PRAGMAS =
    "PRAGMA query_only=ON; PRAGMA cache_size=-64000; PRAGMA temp_store=MEMORY; PRAGMA mmap_size=268435456; PRAGMA busy_timeout=5000;";
const activeStores = new AsyncLocalStorage<Set<DatabaseStore>>();
const activeReadDbs = new AsyncLocalStorage<
    Map<DatabaseStore, ReaderEntry>
>();

interface ReaderEntry {
    readonly native: DatabaseSync;
    readonly statementCache: Map<string, PreparedStatement>;
    readonly db: SearchDatabase;
}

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
            statement.setReturnArrays(true);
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
        const rows: unknown = statement.all(...params);
        if (!Array.isArray(rows)) {
            throw new TypeError("SQLite returned unexpected rows");
        }
        return Promise.resolve({ rows });
    }, { schema });
}

function fileIdentity(path: string) {
    if (path === ":memory:") return null;
    const stat = statSync(path, { bigint: true, throwIfNoEntry: false });
    return stat && `${stat.dev}:${stat.ino}`;
}

// Cover the missing-path window and A -> B -> A rollback. Closing a raw fd
// on the live database could release SQLite's process-wide POSIX locks.
function lockDatabasePath(path: string) {
    const lock = new DatabaseSync(path + ".binding.sqlite");
    try {
        lock.exec("BEGIN; SELECT count(*) FROM sqlite_schema");
        return lock;
    } catch (error) {
        lock.close();
        throw error;
    }
}

// Caller holds the path lock through initialization, including first creation.
function openWriter(path: string) {
    const before = fileIdentity(path);
    const native = new DatabaseSync(path);
    try {
        const identity = before === undefined ? fileIdentity(path) : before;
        native.exec(WAL_INIT_PRAGMAS);
        if (identity === undefined || identity !== fileIdentity(path)) {
            throw new Error("Database was replaced during open");
        }
        return { native, identity };
    } catch (error) {
        native.close();
        throw error;
    }
}

export class DatabaseStore {
    #tail: Promise<void> = Promise.resolve();
    #closed = false;
    #statementCache = new Map<string, PreparedStatement>();
    #db: SearchDatabase;
    #idleReaders: ReaderEntry[] = [];
    #activeReaders = 0;
    #drainDepth = 0;
    #drainWaiters: Array<() => void> = [];
    #readerWaiters: Array<() => void> = [];
    private native: DatabaseSync;
    private readonly path: string;
    #identity: string | null;
    #binding?: DatabaseSync;
    #publication = 0;

    // Bind in-memory authorizations to a successful publication, not a path.
    get publication(): number {
        return this.#publication;
    }

    constructor(
        native: DatabaseSync,
        path = native.location() ?? ":memory:",
        identity: string | null = null,
    ) {
        this.native = native;
        this.path = path;
        // Externally supplied file handles have no verified binding.
        this.#identity = identity;
        this.#db = createDrizzle(native, this.#statementCache);
    }

    /** Resolve only handles owned by the current read or write callback, including after restore. */
    static activeFor(native: DatabaseSync): DatabaseStore | undefined {
        for (const store of activeStores.getStore() ?? [])
            if (store.native === native) return store;
        for (const [store, reader] of activeReadDbs.getStore() ?? [])
            if (reader.native === native) return store;
        return undefined;
    }

    static activeConnection(db: SearchDatabase): DatabaseSync {
        for (const store of activeStores.getStore() ?? [])
            if (store.#db === db) return store.native;
        for (const reader of activeReadDbs.getStore()?.values() ?? [])
            if (reader.db === db) return reader.native;
        throw new Error("No active database callback");
    }

    // A retired inode can still contain deletion tickets for the new live files.
    isCurrentFile(): boolean {
        return this.#identity === fileIdentity(this.path);
    }

    get storagePath(): string {
        return this.path;
    }

    #openReader(): ReaderEntry {
        const readerNative = new DatabaseSync(this.path, { readOnly: true });
        try {
            readerNative.exec(READ_INIT_PRAGMAS);
            const statementCache = new Map<string, PreparedStatement>();
            return {
                native: readerNative,
                statementCache,
                db: createDrizzle(readerNative, statementCache),
            };
        } catch (error) {
            readerNative.close();
            throw error;
        }
    }

    #closeReader(entry: ReaderEntry): void {
        entry.statementCache.clear();
        try {
            entry.native.close();
        } catch {
            // Ignore close failure on retired read-only handle.
        }
    }

    #closeAllIdleReaders(): void {
        while (this.#idleReaders.length > 0) {
            const entry = this.#idleReaders.pop();
            if (entry) this.#closeReader(entry);
        }
    }

    #wakeDrainWaiters(): void {
        if (this.#activeReaders !== 0 || this.#drainWaiters.length === 0) {
            return;
        }
        const waiters = this.#drainWaiters;
        this.#drainWaiters = [];
        for (const resolve of waiters) resolve();
    }

    #wakeReaderWaiters(): void {
        if (this.#readerWaiters.length === 0) return;
        if (
            !this.#closed &&
            (this.#drainDepth > 0 || this.#activeReaders >= READ_POOL_SIZE)
        ) {
            return;
        }
        const waiters = this.#readerWaiters;
        this.#readerWaiters = [];
        for (const resolve of waiters) resolve();
    }

    async #enterDrain(): Promise<void> {
        this.#drainDepth++;
        while (this.#activeReaders > 0) {
            const { promise, resolve } = Promise.withResolvers<void>();
            this.#drainWaiters.push(resolve);
            await promise;
        }
        this.#closeAllIdleReaders();
    }

    #exitDrain(): void {
        this.#drainDepth--;
        if (this.#drainDepth === 0) {
            this.#wakeReaderWaiters();
        }
    }

    async #acquireReader(): Promise<ReaderEntry> {
        while (true) {
            if (this.#closed) {
                throw new Error("Database is closed");
            }
            if (
                this.#drainDepth > 0 || this.#activeReaders >= READ_POOL_SIZE
            ) {
                const { promise, resolve } = Promise.withResolvers<void>();
                this.#readerWaiters.push(resolve);
                await promise;
                continue;
            }
            this.#activeReaders++;
            const reused = this.#idleReaders.pop();
            if (reused) return reused;
            try {
                return this.#openReader();
            } catch (error) {
                this.#activeReaders--;
                this.#wakeDrainWaiters();
                this.#wakeReaderWaiters();
                throw error;
            }
        }
    }

    #releaseReader(entry: ReaderEntry): void {
        this.#activeReaders--;
        if (this.#closed || this.#drainDepth > 0) {
            this.#closeReader(entry);
        } else {
            this.#idleReaders.push(entry);
        }
        this.#wakeDrainWaiters();
        this.#wakeReaderWaiters();
    }

    /**
     * Executes a read callback on a bounded pool of read-only WAL connections
     * for file-backed databases, bypassing the write FIFO queue.
     * Inside `store.run()`, transparently reuses the active write connection
     * for read-your-own-writes consistency.
     */
    async read<T>(fn: (db: SearchDatabase) => Promise<T> | T): Promise<T> {
        if (this.#closed) {
            throw new Error("Database is closed");
        }
        if (activeStores.getStore()?.has(this)) {
            return await fn(this.#db);
        }
        const activeReads = activeReadDbs.getStore();
        const existingReaderDb = activeReads?.get(this);
        if (existingReaderDb) {
            return await fn(existingReaderDb.db);
        }
        if (this.path === ":memory:") {
            return await this.run(fn);
        }
        const entry = await this.#acquireReader();
        const nextReads = new Map(activeReads);
        nextReads.set(this, entry);
        try {
            return await activeReadDbs.run(nextReads, () => fn(entry.db));
        } finally {
            this.#releaseReader(entry);
        }
    }

    run<T>(fn: (db: SearchDatabase) => Promise<T> | T): Promise<T> {
        return this.#enqueue(fn, false);
    }

    #enqueue<T>(fn: (db: SearchDatabase) => Promise<T> | T, replacing: boolean): Promise<T> {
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
            if (this.#identity === null)
                return activeStores.run(next, () => fn(this.#db));
            // Cover already-open sibling writers as well as new connections.
            // A restore holds the exclusive lease until publication or rollback.
            const binding = this.#binding ??= new DatabaseSync(this.path + ".binding.sqlite");
            binding.exec(replacing ? "BEGIN EXCLUSIVE" : "BEGIN");
            return activeStores.run(next, async () => {
                try {
                    if (!replacing) binding.exec("SELECT count(*) FROM sqlite_schema");
                    if (!this.isCurrentFile()) throw new Error("Database was replaced before write");
                    return await fn(this.#db);
                } finally {
                    binding.exec("ROLLBACK");
                }
            });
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
    exclusiveNative<T>(fn: (native: DatabaseSync) => Promise<T>): Promise<T> {
        return this.run(async () => {
            await this.#enterDrain();
            try {
                return await fn(this.native);
            } finally {
                this.#exitDrain();
            }
        });
    }

    // A restore can publish twice: a failed settings or asset update rolls the
    // database back. No other process may bind to the intermediate generation.
    exclusiveRestore<T>(
        fn: (
            native: DatabaseSync,
            replace: (bytes: Uint8Array) => Promise<void>,
        ) => Promise<T>,
    ): Promise<T> {
        return this.#enqueue(async () => {
            await this.#enterDrain();
            try {
                if (!this.isCurrentFile()) throw new Error("Database was replaced before restore");
                const result = await fn(this.native, (bytes) => this.#replace(bytes));
                this.#publication++;
                return result;
            } finally {
                this.#exitDrain();
            }
        }, true);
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
        await writeFile(staged, bytes, { flag: "wx" });
        this.#statementCache.clear();
        this.native.close();
        let moved = false;
        let reopened = false;
        try {
            // close() checkpoints WAL; never attach stale sidecars to the restored file.
            for (const suffix of ["-wal", "-shm"]) {
                await rm(this.path + suffix, { force: true });
            }
            await rename(this.path, previous);
            moved = true;
            await rename(staged, this.path);
            const installed = openWriter(this.path);
            this.native = installed.native;
            this.#identity = installed.identity;
            reopened = true;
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
                    await rm(this.path + suffix, { force: true });
                }
                if (moved) await rename(previous, this.path);
                const restored = openWriter(this.path);
                reopenedDb = restored.native;
                this.native = reopenedDb;
                this.#identity = restored.identity;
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
                this.#wakeReaderWaiters();
                throw new AggregateError(
                    [error, rollbackError],
                    "Failed to restore SQLite and rollback failed",
                );
            }
            throw error;
        } finally {
            await rm(staged).catch((error) => {
                if (!isNotFoundError(error)) throw error;
            });
        }
        await rm(previous).catch((error) => {
            console.error(
                `Restored SQLite, but could not remove ${previous}`,
                error,
            );
        });
    }

    migrate(statements: readonly string[]): void {
        if (this.#activeReaders > 0) {
            throw new Error(
                "Cannot run synchronous migrate() while read-only connections are active",
            );
        }
        this.#drainDepth++;
        try {
            this.#closeAllIdleReaders();
            // SQLite ignores foreign_keys changes inside a transaction. Table rebuilds
            // must disable it before BEGIN, then validate every reference before COMMIT.
            this.#statementCache.clear();
            this.native.exec("PRAGMA foreign_keys=OFF");
            try {
                this.native.exec("BEGIN IMMEDIATE");
                try {
                    for (const statement of statements) {
                        // 0076 needs the original rows to verify request fingerprints.
                        // Its SQL fails closed if executed outside this transaction runner.
                        if (statement.startsWith("-- migrate-ai-evidence-0076")) {
                            migrateAiEvidence(this.native);
                            this.native.exec("CREATE TEMP TABLE ai_evidence_converted(done INTEGER)");
                        }
                        this.native.exec(statement);
                    }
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
        } finally {
            this.#exitDrain();
        }
    }
    async close(): Promise<void> {
        this.#closed = true;
        this.#wakeReaderWaiters();
        await this.#tail;
        await this.#enterDrain();
        try {
            this.#statementCache.clear();
            this.#binding?.close();
            this.native.close();
        } finally {
            this.#exitDrain();
            this.#wakeReaderWaiters();
        }
    }
}

export function openDatabase(path: string): DatabaseStore {
    if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
    const lock = path === ":memory:" ? undefined : lockDatabasePath(path);
    try {
        const { native, identity } = openWriter(path);
        try {
            return new DatabaseStore(native, path, identity);
        } catch (error) {
            native.close();
            throw error;
        }
    } finally {
        lock?.close();
    }
}
