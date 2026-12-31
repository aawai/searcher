import { glob, readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { expandExecutionShards, suiteFiles } from "./suites.ts";

interface Sample {
    file: string;
    testMs: number;
}

// Compare only successful, matching runner profiles. Never mix local and CI samples.
export function balance(files: string[], samples: Sample[][], shardCount: number) {
    const weighted = files.map((file) => {
        const recent = samples.flatMap((batch) => {
            const match = batch.find((entry) => entry.file === file);
            return match ? [match.testMs] : [];
        }).slice(0, 5).sort((a, b) => a - b);
        const mid = Math.floor(recent.length / 2);
        const median = recent.length % 2 ? recent[mid] : (recent[mid - 1] + recent[mid]) / 2;
        return { file, ms: median, count: recent.length };
    });
    const missing = weighted.filter(({ count }) => count < 3);
    if (missing.length) return { insufficientSamples: missing.map(({ file }) => file) };
    const shards = Array.from({ length: shardCount }, () => ({ files: [] as string[], ms: 0 }));
    for (const { file, ms } of weighted.sort((a, b) => b.ms - a.ms)) {
        const shard = shards.reduce((best, candidate) => candidate.ms < best.ms ? candidate : best);
        shard.files.push(file);
        shard.ms += ms;
    }
    return { shards };
}

if (import.meta.main) {
    const root = process.argv[2] ?? "artifacts/e2e";
    const groups = new Map<string, { started: number; files: Sample[] }[]>();
    for await (const path of glob("**/metrics.json", { cwd: root })) {
        const dir = join(root, dirname(path));
        const metrics = JSON.parse(await readFile(join(dir, "metrics.json"), "utf8"));
        if (metrics.reason !== "passed" || !metrics.profile) continue;
        const run = JSON.parse(await readFile(join(dir, "timings.json"), "utf8"));
        if (run.testExitCode !== 0 || run.skipped) continue;
        const key = JSON.stringify([metrics.profile, run.jobs]);
        const entries = groups.get(key) ?? [];
        entries.push(metrics);
        groups.set(key, entries);
    }
    if (!groups.size) console.log("No successful E2E metrics available.");
    for (const [profile, runs] of groups) {
        const samples = runs.sort((a, b) => b.started - a.started).map((run) => run.files);
        const workspace = ["workspace-a", "workspace-b"] as const;
        console.log(JSON.stringify({
            profile: JSON.parse(profile),
            workspace: balance(workspace.flatMap(suiteFiles), samples, workspace.length),
            documents: balance(suiteFiles("documents"), samples, expandExecutionShards(["documents"]).length),
            supplemental: balance(suiteFiles("supplemental"), samples, expandExecutionShards(["supplemental"]).length),
        }, null, 2));
    }
}
