#!/usr/bin/env -S deno run -A
import { walk } from "@std/fs/walk";
import { relative } from "@std/path/relative";

export interface TestFileInfo {
    path: string;
    size: number;
    mutatesEnv: boolean;
}

export interface TestSummary {
    passed: number;
    failed: number;
    steps: number;
}

const ANSI_ESCAPE_RE = new RegExp(
    `${String.fromCharCode(27)}\\[[0-9;]*m`,
    "g",
);

export function isEnvMutatingTestSource(source: string): boolean {
    return /\bDeno\.env\.(set|delete)\b/.test(source);
}

/**
 * Isolates all process-global Deno.env-mutating tests serially inside shard 0's
 * OS process, then LPT-balances remaining files by byte size across shards.
 */
export function planTestShards(
    files: readonly TestFileInfo[],
    shardCount: number,
): string[][] {
    if (files.length === 0) return [];
    const count = Math.max(1, Math.min(Math.floor(shardCount), files.length));
    const buckets: Array<{ files: string[]; weight: number }> = Array.from(
        { length: count },
        () => ({ files: [], weight: 0 }),
    );

    const envFiles = files
        .filter((f) => f.mutatesEnv)
        .toSorted((a, b) => a.path.localeCompare(b.path));
    for (const file of envFiles) {
        buckets[0].files.push(file.path);
        buckets[0].weight += file.size;
    }

    const cleanFiles = files
        .filter((f) => !f.mutatesEnv)
        .toSorted((a, b) => b.size - a.size || a.path.localeCompare(b.path));
    for (const file of cleanFiles) {
        const target = buckets.reduce((best, cur) =>
            cur.weight < best.weight ? cur : best
        );
        target.files.push(file.path);
        target.weight += file.size;
    }

    return buckets
        .filter((b) => b.files.length > 0)
        .map((b) => b.files.toSorted((a, b) => a.localeCompare(b)));
}

export function parseTestSummary(output: string): TestSummary | null {
    const clean = output.replace(ANSI_ESCAPE_RE, "");
    const re =
        /(?:ok|FAILED)\s*\|\s*(\d+)\s+passed(?:\s+\((\d+)\s+steps?\))?\s*\|\s*(\d+)\s+failed/g;
    let last: RegExpExecArray | null = null;
    for (let match = re.exec(clean); match !== null; match = re.exec(clean)) {
        last = match;
    }
    if (!last) return null;
    return {
        passed: Number(last[1]),
        steps: last[2] ? Number(last[2]) : 0,
        failed: Number(last[3]),
    };
}

async function collectTests(dir: string): Promise<TestFileInfo[]> {
    const root = Deno.cwd();
    const out: TestFileInfo[] = [];
    for await (
        const entry of walk(dir, {
            includeDirs: false,
            match: [/\.test\.tsx?$/],
        })
    ) {
        const [stat, source] = await Promise.all([
            Deno.stat(entry.path),
            Deno.readTextFile(entry.path),
        ]);
        out.push({
            path: relative(root, entry.path).replaceAll("\\", "/"),
            size: stat.size,
            mutatesEnv: isEnvMutatingTestSource(source),
        });
    }
    return out.toSorted((a, b) => a.path.localeCompare(b.path));
}

interface WorkerSpec {
    label: string;
    args: string[];
    env?: Record<string, string>;
}

interface WorkerResult {
    label: string;
    code: number;
    seconds: number;
    output: string;
    summary: TestSummary | null;
}

async function runWorkers(workers: readonly WorkerSpec[]): Promise<WorkerResult[]> {
    const children = new Set<Deno.ChildProcess>();
    const killAll = (signal: "SIGINT" | "SIGTERM") => () => {
        for (const child of children) {
            try {
                child.kill(signal);
            } catch (error) {
                if (!(error instanceof Deno.errors.NotFound)) throw error;
            }
        }
    };
    const onSigint = killAll("SIGINT");
    const onSigterm = killAll("SIGTERM");
    Deno.addSignalListener("SIGINT", onSigint);
    Deno.addSignalListener("SIGTERM", onSigterm);

    const decoder = new TextDecoder();
    try {
        return await Promise.all(workers.map(async (spec) => {
            const start = performance.now();
            const child = new Deno.Command(Deno.execPath(), {
                args: spec.args,
                env: spec.env,
                stdout: "piped",
                stderr: "piped",
            }).spawn();
            children.add(child);
            try {
                const { code, stdout, stderr } = await child.output();
                const seconds = (performance.now() - start) / 1000;
                const combined = `${decoder.decode(stdout)}${decoder.decode(stderr)}`;
                const summary = parseTestSummary(combined);
                const status = code === 0 ? "PASS" : "FAIL";
                const counts = summary
                    ? `${summary.passed} passed${
                        summary.steps > 0 ? ` (${summary.steps} steps)` : ""
                    } | ${summary.failed} failed`
                    : `exit ${code}`;
                console.log(
                    `[${status}] ${spec.label} (${counts}, ${seconds.toFixed(1)}s)`,
                );
                return { label: spec.label, code, seconds, output: combined, summary };
            } finally {
                children.delete(child);
            }
        }));
    } finally {
        Deno.removeSignalListener("SIGINT", onSigint);
        Deno.removeSignalListener("SIGTERM", onSigterm);
    }
}

if (import.meta.main) {
    // Preserve focused invocation behavior: `deno task test -- <file|--filter ...>`
    if (Deno.args.length > 0) {
        const child = new Deno.Command(Deno.execPath(), {
            args: ["test", "-A", ...Deno.args],
            stdin: "inherit",
            stdout: "inherit",
            stderr: "inherit",
        }).spawn();
        const status = await child.status;
        Deno.exit(status.code);
    }

    const started = performance.now();
    const [srcTests, webTests] = await Promise.all([
        collectTests("src"),
        collectTests("web/src"),
    ]);

    const cpus = navigator.hardwareConcurrency || 4;
    const srcShardCount = Math.min(4, Math.max(2, Math.floor(cpus / 2)));
    const webShardCount = cpus >= 4 ? 2 : 1;
    const srcShards = planTestShards(srcTests, srcShardCount);
    const webShards = planTestShards(webTests, webShardCount);

    const workers: WorkerSpec[] = [
        ...webShards.map((files, index) => ({
            label: `web shard ${index + 1}/${webShards.length} (${files.length} files)`,
            args: ["test", "-A", ...files],
        })),
        ...srcShards.map((files, index) => ({
            label: `src shard ${index + 1}/${srcShards.length} (${files.length} files${
                index === 0 ? ", env-isolated" : ""
            })`,
            args: ["test", "-A", ...files],
        })),
    ];

    const results = await runWorkers(workers);
    const wallSeconds = (performance.now() - started) / 1000;
    const total = results.reduce(
        (acc, r) => ({
            passed: acc.passed + (r.summary?.passed ?? 0),
            steps: acc.steps + (r.summary?.steps ?? 0),
            failed: acc.failed + (r.summary?.failed ?? 0),
        }),
        { passed: 0, steps: 0, failed: 0 },
    );

    const failures = results.filter((r) => r.code !== 0);
    for (const fail of failures) {
        console.error(`\n--- ${fail.label} output ---\n${fail.output}`);
    }

    const ok = failures.length === 0;
    console.log(
        `${ok ? "ok" : "FAILED"} | ${total.passed} passed${
            total.steps > 0 ? ` (${total.steps} steps)` : ""
        } | ${total.failed} failed (${wallSeconds.toFixed(1)}s, ${workers.length} workers)`,
    );
    Deno.exit(ok ? 0 : 1);
}
