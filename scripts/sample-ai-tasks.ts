// node --import ./scripts/node-aliases.ts scripts/sample-ai-tasks.ts small [repetitions]
import { mkdtemp, rm } from "node:fs/promises";
import { cpus, release, totalmem } from "node:os";
import { join } from "node:path";
import { openDatabase } from "../src/db/database.ts";
import { migrateDatabase } from "../src/db/migrate-runner.ts";
import { users } from "../src/db/schema.ts";
import {
    AiTaskService,
    type TaskContext,
} from "../src/features/ai/task-service.ts";

const repeats = Number(process.argv[3] ?? 1);
if (
    (process.argv[2] ?? "small") !== "small" ||
    !Number.isSafeInteger(repeats) ||
    repeats < 1
)
    throw Error("用法：small [正整数重复次数]");
const owner = "sample-owner";
const quote = { upperMicros: 100, currency: "USD", priceVersion: "local-v1" };
const target = {
    providerId: "local",
    modelId: "controlled",
    authorizationVersion: "v1",
};
const count = 5;
const failures: string[] = [];
const dir = await mkdtemp(join(import.meta.dirname, ".task-sample-"));

function summary(samplesMs: number[]) {
    const sorted = samplesMs.toSorted((a, b) => a - b);
    const percentile = (p: number) =>
        sorted[Math.ceil(sorted.length * p) - 1] ?? null;
    return { samplesMs, p50: percentile(0.5), p95: percentile(0.95) };
}

async function run(name: string, scenario: "load" | "restart" | "race") {
    const store = openDatabase(join(dir, `${name}.sqlite`));
    const tasks = new AiTaskService({ store });
    const resumed = new AiTaskService({ store });
    const gate = Promise.withResolvers<void>();
    const ready = Promise.withResolvers<void>();
    const race = scenario === "race";
    const restart = scenario === "restart";
    const concurrency = race ? count : 2;
    const cap = race ? quote.upperMicros : count * quote.upperMicros;
    const requests = Array.from(
        { length: restart ? 2 : count },
        (_, payload) => ({
            kind: "sample",
            requestKey: String(payload),
            payload,
        }),
    );
    const dispatches: {
        taskId: string;
        attemptId: string;
        recovered: boolean;
    }[] = [];
    const phases: {
        phase: string;
        reserved: number;
        settled: number;
        available: number;
        unknown: number;
    }[] = [];
    const serverGetMs: number[] = [];
    let cancelSignalMs: number | null = null;
    let cancelTerminalMs: number | null = null;
    let cancelStart = 0;
    let cancelId = "";
    let arrivals = 0;
    function arrive() {
        if (++arrivals === concurrency) ready.resolve();
    }
    function check(ok: boolean, message: string) {
        if (!ok) failures.push(`${name}: ${message}`);
    }
    async function balance(phase: string, service = tasks) {
        const report = await service.usage(owner);
        const usd = report.totals.find(
            (row) => row.currency === quote.currency,
        );
        const reserved = usd?.reservedMicros ?? 0;
        const settled = usd?.settledMicros ?? 0;
        const available = cap - reserved - settled;
        phases.push({
            phase,
            reserved,
            settled,
            available,
            unknown: report.unknown,
        });
        check(available >= 0 && !report.overLimit, `${phase}: over limit`);
        return { reserved, settled };
    }
    function register(service: AiTaskService, recovered: boolean) {
        service.register("sample", {
            async authorize() {
                return target;
            },
            async execute(ctx: TaskContext) {
                let attemptId: string;
                try {
                    attemptId = await ctx.reserve(quote);
                } catch (error) {
                    if (race) arrive();
                    throw error;
                }
                if (restart && !recovered && ctx.payload === 0) {
                    arrive();
                    await gate.promise;
                    throw Error("simulated loss before dispatch");
                }
                await ctx.dispatch(attemptId);
                dispatches.push({ taskId: ctx.taskId, attemptId, recovered });
                if (!recovered) {
                    const aborted = Promise.withResolvers<void>();
                    ctx.signal.addEventListener(
                        "abort",
                        () => {
                            if (ctx.taskId === cancelId)
                                cancelSignalMs =
                                    performance.now() - cancelStart;
                            aborted.resolve();
                        },
                        { once: true },
                    );
                    arrive();
                    await Promise.race([gate.promise, aborted.promise]);
                }
                return {
                    finalAttempt: {
                        attemptId,
                        usage: { costMicros: race ? 100 : 75 },
                    },
                };
            },
        });
    }
    try {
        await migrateDatabase(store);
        await store.run(async (db) => {
            await db
                .insert(users)
                .values({
                    id: owner,
                    username: owner,
                    displayName: owner,
                    passwordHash: "not-a-login",
                    createdAt: 1,
                    updatedAt: 1,
                })
                .run();
        });
        register(tasks, false);
        register(resumed, true);
        for (const scope of [
            `user:${owner}`,
            `provider:${target.providerId}`,
        ]) {
            const { limits, revision } = await tasks.limits(scope);
            await tasks.setLimits(
                scope,
                {
                    ...limits,
                    maxConcurrent: concurrency,
                    maxCostMicros: scope.startsWith("user:") ? cap : null,
                },
                revision,
            );
        }
        await balance("initial");
        const ids = (
            await Promise.all(requests.map((r) => tasks.submit(owner, r)))
        ).map((t) => t.taskId);
        // Old-service observers cannot receive the new service's notifications.
        const watch = new AbortController();
        const observers = ids.map(async (id) => {
            for await (const event of tasks.observe(owner, id, watch.signal)) {
                if (
                    event.status === "failed" &&
                    !(race && event.reason?.includes("账户：费用已超限"))
                )
                    throw Error(id + ": " + event.reason);
            }
        });
        try {
            await Promise.race([ready.promise, Promise.all(observers)]);
        } finally {
            watch.abort();
            await Promise.allSettled(observers);
        }
        const held = await Promise.all(ids.map((id) => tasks.get(owner, id)));
        const peak = await balance("held");
        check(
            peak.reserved === (race ? 1 : concurrency) * quote.upperMicros,
            "reservation peak",
        );
        let service = tasks;
        if (scenario === "load") {
            check(
                held.filter((t) => t.status === "running").length ===
                    concurrency &&
                    held.filter((t) => t.status === "queued").length ===
                        count - concurrency,
                "active mix",
            );
            for (const id of ids) {
                const start = performance.now();
                await tasks.get(owner, id);
                serverGetMs.push(performance.now() - start);
            }
            cancelId = dispatches[0].taskId;
            cancelStart = performance.now();
            await tasks.cancel(owner, cancelId);
            const cancelled = await tasks.wait(owner, cancelId);
            cancelTerminalMs = performance.now() - cancelStart;
            check(
                cancelled.status === "cancelled" && cancelSignalMs !== null,
                "cancel",
            );
            await balance("cancelled");
        } else if (restart) {
            service = resumed;
            await resumed.recover();
        }
        if (!restart) gate.resolve();
        const done = await Promise.all(
            ids.map((id) => service.wait(owner, id)),
        );
        const before = await balance("terminal", service);
        if (restart) {
            check(
                done[0].status === "succeeded" &&
                    done[0].attempts[0]?.attemptId ===
                        held[0].attempts[0]?.attemptId,
                "prepared attempt not reused",
            );
            check(
                done[1].status === "unknown" && before.reserved === 100,
                "unknown charge not retained",
            );
            gate.resolve();
        }
        await tasks.shutdown();
        const final = restart
            ? await Promise.all(ids.map((id) => service.get(owner, id)))
            : done;
        const end = await balance("final", service);
        check(
            end.reserved === 0 &&
                end.settled === (restart ? 150 : race ? 100 : count * 75),
            "final balance",
        );
        check(dispatches.length === (race ? 1 : ids.length), "dispatch count");
        for (const [index, t] of final.entries()) {
            if (restart)
                check(
                    t.attempts[0]?.costMicros === 75 &&
                        t.attempts[0].personalCostMicros === null,
                    "missing actual receipt or unexpected declaration",
                );
            const sent = dispatches.filter((d) => d.taskId === t.taskId);
            const denied =
                race &&
                t.status === "failed" &&
                !!t.reason?.includes("账户：费用已超限");
            const expected = denied
                ? "failed"
                : t.taskId === cancelId
                  ? "cancelled"
                  : restart && index === 1
                    ? "partial"
                    : "succeeded";
            check(
                t.status === expected &&
                    sent.length === (denied ? 0 : 1) &&
                    t.attempts.length === sent.length &&
                    sent.every(
                        (d) =>
                            d.attemptId === t.attempts[0]?.attemptId &&
                            d.recovered === (restart && index === 0),
                    ),
                `task ${index}: unexpected outcome or duplicate dispatch`,
            );
        }
        const queue = await store.nativeTransaction((db) =>
            db
                .prepare(
                    "select id, started_at-created_at as waitMs from ai_tasks order by created_at,rowid",
                )
                .all(),
        );
        return {
            name,
            concurrency,
            cap,
            held,
            queue,
            serverGetMs,
            cancelSignalMs,
            cancelTerminalMs,
            dispatchCount: dispatches.length,
            peakReservedMicros: peak.reserved,
            dispatches,
            phases,
            terminal: done,
            final: restart ? final : undefined,
        };
    } finally {
        gate.resolve();
        await tasks.shutdown();
        await resumed.shutdown();
        await store.close();
    }
}

try {
    const runs = [];
    for (let i = 0; i < repeats; i++) {
        for (const scenario of ["load", "restart", "race"] as const) {
            const name = `${scenario}-${i}`;
            try {
                runs.push(await run(name, scenario));
            } catch (error) {
                failures.push(`${name}: ${String(error)}`);
            }
        }
    }
    const load = runs.filter((r) => r.name.startsWith("load-"));
    console.log(
        JSON.stringify({
            node: process.version,
            platform: process.platform,
            arch: process.arch,
            release: release(),
            cpu: cpus()[0]?.model,
            ramBytes: totalmem(),
            browser: null,
            uiInputMs: null,
            provider: null,
            outboundBytes: 0,
            scale: "small",
            seed: "ordered integer payloads from 0",
            repeats,
            warmup: 0,
            count,
            quote,
            method: {
                cache: "new migrated SQLite file per scenario, OS cache retained",
                timing: "load only; persisted created_at to first started_at (wall ms incl controlled holds); server get invocation to resolution under load, cancel invocation to executor abort and observed terminal (monotonic ms); no UI or HTTP",
                restart:
                    "second service on same store while old executors held, then release stale workers; no process kill",
                cost: "synthetic USD micros; held reservations before settlement; available = account cap minus settled and reserved; race losers expected account denials",
            },
            queueMs: summary(
                load.flatMap((r) =>
                    r.queue.flatMap((q) =>
                        typeof q.waitMs === "number" ? [q.waitMs] : [],
                    ),
                ),
            ),
            serverGetMs: summary(load.flatMap((r) => r.serverGetMs)),
            cancelSignalMs: summary(
                load.flatMap((r) => r.cancelSignalMs ?? []),
            ),
            cancelTerminalMs: summary(
                load.flatMap((r) => r.cancelTerminalMs ?? []),
            ),
            runs,
            failures,
        }),
    );
    if (failures.length) process.exitCode = 1;
} finally {
    await rm(dir, { recursive: true, force: true });
}
