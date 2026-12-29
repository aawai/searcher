// node --import ./scripts/node-aliases.ts scripts/sample-ai-recovery.ts
// Each fault exits only a disposable child. The separate HTTP receiver survives
// the exit and counts actual requests, independently of SQLite task state.
import { strict as assert } from "node:assert";
import { fork } from "node:child_process";
import { once } from "node:events";
import { copyFile, mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { openDatabase, type DatabaseStore } from "../src/db/database.ts";
import { migrateDatabase } from "../src/db/migrate-runner.ts";
import { users } from "../src/db/schema.ts";
import { AiTaskService } from "../src/features/ai/task-service.ts";

const cases = [
    "queued",
    "prepared",
    "dispatchBeforeCommit",
    "dispatchCommitted",
    "accepted",
    "response",
    "resultBeforeCommit",
    "resultCommitted",
] as const;
type Cut = (typeof cases)[number];
const exitCode = 73;
const owner = "recovery-sample";
const request = {
    kind: "sample",
    requestKey: "once",
    payload: { question: "local" },
};

function service(store: DatabaseStore, port: number, fault?: Cut) {
    const stop = (at: Cut) => {
        if (at === fault) process.exit(exitCode);
    };
    if (
        fault === "dispatchBeforeCommit" ||
        fault === "resultBeforeCommit" ||
        fault === "resultCommitted"
    ) {
        const run = store.nativeTransaction.bind(store);
        store.nativeTransaction = async <T>(work: (db: DatabaseSync) => T) => {
            let resultWritten = false;
            const value = await run((db) => {
                const result = work(db);
                if (
                    db
                        .prepare(
                            "SELECT 1 FROM ai_tasks WHERE status='succeeded'",
                        )
                        .get()
                ) {
                    resultWritten = true;
                    stop("resultBeforeCommit");
                } else if (
                    db
                        .prepare(
                            "SELECT 1 FROM ai_task_attempts WHERE status='dispatching'",
                        )
                        .get()
                ) {
                    stop("dispatchBeforeCommit");
                }
                return result;
            });
            if (resultWritten) stop("resultCommitted");
            return value;
        };
    }
    const tasks = new AiTaskService({ store });
    tasks.register(request.kind, {
        async authorize() {
            return {
                providerId: "local",
                modelId: "sample",
                conversationId: "c",
                authorizationVersion: "v1",
            };
        },
        async execute(ctx) {
            const attemptId = await ctx.reserve({
                upperMicros: 100,
                currency: "USD",
                priceVersion: "local-v1",
            });
            stop("prepared");
            await ctx.dispatch(attemptId);
            stop("dispatchCommitted");
            const res = await fetch(
                "http://127.0.0.1:" + port + "/" + attemptId,
                {
                    method: "POST",
                    redirect: "error",
                    signal: AbortSignal.timeout(4000),
                },
            );
            await ctx.accepted(attemptId, "receipt-" + attemptId);
            stop("accepted");
            const answer = await res.text();
            stop("response");
            const resultId = crypto.randomUUID();
            return {
                resultId,
                finalAttempt: { attemptId, usage: { costMicros: 75 } },
                commit(db) {
                    db.prepare(
                        "INSERT INTO ai_messages(id,conversation_id,role,content,created_at,task_id) VALUES(?,'c','assistant',?,?,?)",
                    ).run(resultId, answer, Date.now(), ctx.taskId);
                },
            };
        },
    });
    return { tasks, stop };
}
async function worker() {
    const [path, value, stage] = process.argv.slice(2);
    const port = Number(value);
    const fault = cases.find((item) => item === stage);
    assert(fault && Number.isInteger(port) && port > 0 && port <= 65535);
    const { tasks, stop } = service(openDatabase(path), port, fault);
    const task = await tasks.submit(owner, request, () => stop("queued"));
    const result = await tasks.wait(owner, task.taskId);
    throw Error("Fault not reached: " + fault + ": " + result.status);
}
async function prepare(path: string) {
    const store = openDatabase(path);
    try {
        await migrateDatabase(store);
        await store.run(async (db) => {
            await db
                .insert(users)
                .values({
                    id: owner,
                    username: owner,
                    displayName: owner,
                    passwordHash: "no-login",
                    createdAt: 1,
                    updatedAt: 1,
                })
                .run();
        });
        await store.nativeTransaction((db) =>
            db
                .prepare(
                    "INSERT INTO ai_conversations(id,user_id,title,history_enabled,created_at,updated_at) VALUES('c',?,'Recovery',1,1,1)",
                )
                .run(owner),
        );
    } finally {
        await store.close();
    }
}
async function exercise(base: string, fault: Cut) {
    const path = base + "-" + fault;
    await copyFile(base, path);
    const calls: string[] = [];
    const server = createServer((req, res) => {
        calls.push(req.url!);
        res.writeHead(200, { "Content-Type": "text/plain" });
        if (fault === "accepted") res.flushHeaders();
        else res.end("received");
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    try {
        const addr = server.address();
        assert(addr && typeof addr !== "string");
        const child = fork(
            import.meta.filename,
            [path, String(addr.port), fault],
            { timeout: 10000 },
        );
        const [code, signal] = await once(child, "exit");
        assert.equal(
            code,
            exitCode,
            fault + ": unexpected child exit " + (signal ?? code),
        );
        const before = calls.length;
        const store = openDatabase(path);
        const { tasks } = service(store, addr.port);
        try {
            const prior = await store.nativeTransaction((db) => {
                assert.equal(
                    db.prepare("PRAGMA quick_check").get()?.quick_check,
                    "ok",
                );
                return db
                    .prepare(
                        "SELECT t.id,t.status,a.id AS attempt,a.status AS state FROM ai_tasks t LEFT JOIN ai_task_attempts a ON a.task_id=t.id",
                    )
                    .get()!;
            });
            await tasks.recover();
            const result = await tasks.wait(owner, String(prior.id));
            const safe = [
                "queued",
                "prepared",
                "dispatchBeforeCommit",
            ].includes(fault);
            const saved = safe || fault === "resultCommitted";
            assert.equal(before, safe || fault === "dispatchCommitted" ? 0 : 1);
            const receiptOnly = fault === "resultBeforeCommit";
            assert.equal(result.status, saved ? "succeeded" : receiptOnly ? "partial" : "unknown");
            assert.equal(result.attempts.length, 1);
            const attempt = result.attempts[0].attemptId;
            if (prior.attempt) assert.equal(attempt, prior.attempt);
            assert.deepEqual(
                calls,
                fault === "dispatchCommitted" ? [] : ["/" + attempt],
            );
            const same = await tasks.submit(owner, request);
            assert.equal(same.taskId, prior.id);
            assert.equal(same.seq, result.seq);
            const messages = await store.nativeTransaction((db) =>
                db
                    .prepare(
                        "SELECT id,content FROM ai_messages WHERE conversation_id='c'",
                    )
                    .all(),
            );
            assert.equal(messages.length, saved ? 1 : 0);
            if (saved) {
                assert.equal(messages[0].id, result.resultId);
                assert.equal(messages[0].content, "received");
            }
            const held = (await tasks.usage(owner)).totals[0].reservedMicros;
            assert.equal(held, saved || receiptOnly ? 0 : 100);
            if (receiptOnly) {
                assert.equal(prior.state, "settled");
                assert.equal(result.attempts[0].costMicros, 75);
                await assert.rejects(
                    tasks.reconcile(owner, same.taskId, attempt, 80, "duplicate"),
                    { statusCode: 409 },
                );
            } else if (!saved)
                await tasks.reconcile(
                    owner,
                    same.taskId,
                    attempt,
                    calls.length ? 75 : 0,
                    "loopback receipt count",
                );
            const balance = (await tasks.usage(owner)).totals[0];
            assert.equal(balance.reservedMicros, 0);
            assert.equal(balance.settledMicros, calls.length * 75);
            return {
                fault,
                before: prior.state ?? prior.status,
                beforeCalls: before,
                afterCalls: calls.length,
                after: result.status,
                messages: messages.length,
                attempts: result.attempts.length,
                held,
                balance,
            };
        } finally {
            await tasks.shutdown();
            await store.close();
        }
    } finally {
        server.closeAllConnections();
        server.close();
    }
}
if (process.send) await worker();
else {
    const dir = await mkdtemp(join(tmpdir(), "ai-recovery-"));
    try {
        const base = join(dir, "seed.sqlite");
        await prepare(base);
        const runs = [];
        for (const fault of cases) runs.push(await exercise(base, fault));
        console.log(
            JSON.stringify(
                {
                    node: process.version,
                    platform: process.platform,
                    exitCode,
                    runs,
                },
                null,
                2,
            ),
        );
    } finally {
        await rm(dir, { recursive: true, force: true });
    }
}
