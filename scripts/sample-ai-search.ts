// node --import ./scripts/node-aliases.ts scripts/sample-ai-search.ts [small|medium|plan|all] [repetitions]
import { mkdtemp, rm } from "node:fs/promises";
import { cpus, tmpdir, release } from "node:os";
import { join } from "node:path";
import { openDatabase, type DatabaseStore } from "../src/db/database.ts";
import { migrateDatabase } from "../src/db/migrate-runner.ts";
import { searchHistory } from "../src/features/ai/search-service.ts";
import type { HistoryQuery } from "../src/shared/ai/search.ts";
import { users } from "../src/db/schema.ts";

const scales = { small: 100, medium: 1000, plan: 10000 };
const scale = process.argv[2] ?? "small";
const repeats = Number(process.argv[3] ?? 10);
if (
    !(Object.hasOwn(scales, scale) || scale === "all") ||
    !Number.isSafeInteger(repeats) ||
    repeats <= 0
)
    throw Error("用法：small | medium | plan | all，重复次数为正整数");
const owner = "sample-owner";
const seed = 2901;
const pageSize = 30;
const warmup = 2;
function disk(store: DatabaseStore) {
    return store.nativeTransaction((db) =>
        Number(
            db
                .prepare(
                    "SELECT page_size*(page_count-freelist_count) bytes FROM pragma_page_size,pragma_page_count,pragma_freelist_count",
                )
                .get()?.bytes,
        ),
    );
}
function percentile(samples: number[], p: number) {
    return samples.toSorted((a, b) => a - b)[Math.ceil(p * samples.length) - 1];
}

async function run(conversations: number, path: string) {
    let store = openDatabase(path);
    const messages = conversations * 10;
    try {
        await migrateDatabase(store);
        await store.run(async (db) => {
            await db
                .insert(users)
                .values({
                    id: owner,
                    username: owner,
                    passwordHash: "not-a-login",
                    displayName: owner,
                    createdAt: 1,
                    updatedAt: 1,
                })
                .run();
        });
        await store.nativeTransaction((db) => {
            const conversation = db.prepare(
                "INSERT INTO ai_conversations(id,user_id,title,history_enabled,created_at,updated_at) VALUES(?,?,?,0,?,?)",
            );
            const message = db.prepare(
                "INSERT INTO ai_messages(id,conversation_id,role,content,created_at) VALUES(?,?,?,?,?)",
            );
            for (let i = 0; i < messages; i++) {
                const id = `c${Math.floor(i / 10)}`;
                if (i % 10 === 0)
                    conversation.run(id, owner, `计划 ${i}`, i, i);
                const n = (i * 7919 + seed) % messages;
                message.run(
                    `m${i}`,
                    id,
                    i % 2 ? "assistant" : "user",
                    `样本编号 ZX-${String(n).padStart(7, "0")}。${n % 7 === 0 ? "进口" : "出口"}货物的运输安排。${n < 123 ? "入库交接流程。" : ""}`,
                    i,
                );
            }
        });
        const before = await disk(store);
        const start = performance.now();
        await store.nativeTransaction((db) =>
            db.exec("UPDATE ai_conversations SET history_enabled=1"),
        );
        const indexReady = await searchHistory(store, owner, {
            query: "不命中的校验词",
        });
        const buildMs = performance.now() - start;
        if (indexReady.total !== 0) throw Error("夹具污染");
        const growthBytes = (await disk(store)) - before;
        const last: HistoryQuery = { query: "入库交接流程", limit: pageSize };
        for (;;) {
            const page = await searchHistory(store, owner, last);
            if (!page.nextCursor) break;
            last.cursor = page.nextCursor;
        }
        const cases: Record<string, HistoryQuery> = {
            short: { query: "进口" },
            identifier: { query: "zx-0000007" },
            body: { query: "货物的运输安排" },
            last,
        };
        const results = [];
        for (const [name, query] of Object.entries(cases)) {
            query.limit = pageSize;
            for (const cache of ["cold", "warm"]) {
                if (cache === "warm")
                    for (let i = 0; i < warmup; i++)
                        await searchHistory(store, owner, query);
                const samplesMs = [];
                for (let i = 0; i < repeats; i++) {
                    if (cache === "cold") {
                        await store.close();
                        store = openDatabase(path);
                    }
                    const t = performance.now();
                    const page = await searchHistory(store, owner, query);
                    samplesMs.push(performance.now() - t);
                    if (
                        page.total !==
                            (
                                {
                                    short: Math.ceil(messages / 7),
                                    identifier: 1,
                                    body: messages,
                                    last: 123,
                                } as Record<string, number>
                            )[name] ||
                        !page.items.length ||
                        (name === "last" &&
                            (page.nextCursor || page.items.length !== 3))
                    )
                        throw Error(`命中不符: ${name}`);
                }
                results.push({
                    name,
                    cache,
                    samplesMs,
                    p50Ms: percentile(samplesMs, 0.5),
                    p95Ms: percentile(samplesMs, 0.95),
                });
            }
        }
        // Diagnostic replay only: count actual literal comparisons for count,
        // keyset and snippet passes without changing the timing samples.
        let comparisons = 0;
        await store.nativeTransaction((db) =>
            db.function(
                "instr",
                { deterministic: true },
                (haystack, needle) => {
                    comparisons++;
                    return String(haystack).indexOf(String(needle)) + 1;
                },
            ),
        );
        const scans: Record<string, number> = {};
        for (const [name, query] of Object.entries(cases)) {
            comparisons = 0;
            await searchHistory(store, owner, query);
            scans[name] = comparisons;
        }
        console.log(
            JSON.stringify({
                conversations,
                messages,
                seed,
                pageSize,
                repeats,
                warmup,
                concurrency: 1,
                node: process.version,
                platform: process.platform,
                release: release(),
                cpu: cpus()[0]?.model,
                browser: null,
                provider: null,
                cold: "reopened SQLite connection; OS cache retained",
                timing: "searchHistory invocation to resolved page, milliseconds",
                build: "visibility change to first completed no-match lookup",
                buildMs,
                growthBytes,
                storage: "active SQLite pages excluding freelist",
                scanUnit:
                    "instr evaluations per query including count and snippets",
                scans,
                results,
            }),
        );
    } finally {
        await store.close();
    }
}
const directory = await mkdtemp(join(tmpdir(), "history-sample-"));
try {
    for (const [name, count] of Object.entries(scales))
        if (scale === "all" || name === scale)
            await run(count, join(directory, `${name}.sqlite`));
} finally {
    await rm(directory, { recursive: true, force: true });
}
