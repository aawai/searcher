import { spawn } from "node:child_process";
import { availableParallelism } from "node:os";
import { mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import {
    checkSuites,
    expandExecutionShards,
    selectAffected,
    selectedFiles,
    suiteFiles,
} from "./suites.ts";
import { parseSuiteRequest } from "./options.ts";
import { collectAffectedPaths } from "./affected.ts";
import { summarizeJunit, triageAdvice } from "./junit-summary.ts";

// Build runs on Node/Vite; Playwright E2E test files run on Vitest.
const { options, requested } = parseSuiteRequest(
    process.argv.slice(2),
    process.env.E2E_TIMEOUT_MS,
);
await checkSuites();
if (options.kind === "check") {
    console.log(`E2E manifest covers ${suiteFiles("full").length} files.`);
    process.exit(0);
}
const { parallel, failFast, timeoutMs } = options;
const suite = requested.join(",");
const changes = options.suite === "affected"
    ? await collectAffectedPaths(options.base)
    : null;
const selection = changes ? selectAffected(changes.paths) : null;
const shards = selection ? expandExecutionShards(requested.flatMap((name) =>
    name === "affected" ? selection.suites : [name]
)) : null;
const files = selectedFiles(requested, selection?.files ?? []);
if (selection && changes && shards) {
    console.log(
        `Affected base: ${
            JSON.stringify(changes.base)
        } (merge-base ${changes.mergeBase})`,
    );
    console.log(`Affected reason: ${selection.reason}`);
    console.log(`Affected suites: ${selection.suites.join(", ") || "none"}`);
    console.log(`Affected shards: ${JSON.stringify(shards)}`);
    console.log(`Affected paths: ${JSON.stringify(selection.paths)}`);
    console.log(`Affected files: ${JSON.stringify(files)}`);
    console.log(
        "Affected is local diagnostic guidance; current-revision CI coverage can satisfy the full gate without repeating local full.",
    );
}
// Bound the total number of active cases, including concurrent visual styles.
const jobs = process.env.E2E_JOBS ?? process.env.DENO_JOBS ??
    String(Math.min(8, availableParallelism()));
if (parallel && (!/^[1-9]\d*$/.test(jobs) || !Number.isSafeInteger(Number(jobs)))) {
    throw new Error("E2E_JOBS must be a positive integer");
}
const workers = parallel ? Math.min(Number(jobs), files.length) : 1;
const reportDir = process.env.E2E_REPORT_DIR ??
    `artifacts/e2e/${suite}-${Date.now()}-${crypto.randomUUID()}`;
await mkdir(reportDir, { recursive: true });
const junit = `${reportDir}/junit.xml`;
// Never mistake a previous successful report for this invocation's result.
await rm(junit, { force: true });
const started = performance.now();
const timings: Record<string, number | string | boolean | string[] | null> = {
    suite,
    parallel,
    failFast,
    jobs: parallel ? jobs : "serial",
    // A timed run that fully passes is valid evidence; failures need a default-timeout rerun.
    timeoutMs,
    files,
    ...(selection && changes
        ? {
            affectedPaths: selection.paths,
            base: changes.base,
            mergeBase: changes.mergeBase,
            selectedSuites: selection.suites,
            selectedShards: shards ?? [],
            selectionReason: selection.reason,
            list: options.list ?? false,
        }
        : {}),
};

async function run(
    phase: string,
    cmd: string,
    args: string[],
): Promise<number> {
    const start = performance.now();
    const child = spawn(cmd, args, {
        env: phase === "test"
            ? {
                ...process.env,
                NODE_ENV: "test",
                E2E_REPORT_DIR: reportDir,
                E2E_JOBS: jobs,
                // Vitest 5 applies CLI maxConcurrency to the root, not the project.
                E2E_CASES_PER_WORKER: String(parallel ? Math.floor(Number(jobs) / workers) : 1),
                ...(timeoutMs === null
                    ? {}
                    : { E2E_TIMEOUT_MS: String(timeoutMs) }),
            }
            : { ...process.env },
        stdio: "inherit",
    });
    const forward = (signal: NodeJS.Signals) => () => {
        try {
            child.kill(signal);
        } catch {
            // Child process may have already exited.
        }
    };
    const interrupt = forward("SIGINT");
    const terminate = forward("SIGTERM");
    process.on("SIGINT", interrupt);
    process.on("SIGTERM", terminate);
    try {
        const code = await new Promise<number>((resolve, reject) => {
            child.once("error", reject);
            child.once("close", (exitCode, signal) => {
                resolve(exitCode ?? (signal ? 1 : 0));
            });
        });
        timings[`${phase}ExitCode`] = code;
        return code;
    } finally {
        process.off("SIGINT", interrupt);
        process.off("SIGTERM", terminate);
        timings[`${phase}Seconds`] = (performance.now() - start) / 1000;
    }
}

const skip = selection !== null && (options.list || files.length === 0);
if (!skip && timeoutMs !== null) {
    console.warn(
        `Timed run: implicit Playwright timeout ${timeoutMs}ms; a full pass counts, failures need a rerun without --timeout.`,
    );
}
if (
    !skip && !failFast && timeoutMs === null &&
    (options.suite === "full" || options.suite === "affected")
) {
    console.warn(
        "No-fail-fast run without --timeout: every failing locator waits the " +
            "full 30s. Use --timeout 5000; rerun failures without it.",
    );
}
let code = 1;
try {
    if (skip) {
        timings.skipped = true;
        console.log(
            options.list
                ? "Affected selection only (--list): no build or browser; tests not run."
                : "No affected E2E files: skipping build and browser; tests not run.",
        );
        code = 0;
    } else {
        if (options.skipBuild) {
            timings.buildSkipped = true;
            timings.buildSeconds = 0;
            const distIndex = await stat("web/dist/index.html").catch(
                () => null,
            );
            if (!distIndex?.isFile()) {
                console.error(
                    '--skip-build requires an existing web/dist/index.html build. Run "pnpm run build" or "pnpm run check:bundle" first.',
                );
                timings.buildExitCode = 1;
                code = 1;
            } else {
                timings.buildExitCode = 0;
                code = 0;
            }
        } else {
            code = await run("build", "pnpm", ["run", "build"]);
        }
        if (code === 0) {
            code = await run("test", "pnpm", [
                "exec",
                "vitest",
                "run",
                "--project",
                "e2e",
                "--reporter=default",
                "--reporter=junit",
                "--reporter=./scripts/test-metrics.ts",
                `--outputFile.junit=${junit}`,
                ...(parallel
                    ? ["--fileParallelism", `--maxWorkers=${workers}`]
                    : ["--no-file-parallelism"]),
                ...(failFast ? ["--bail", "1"] : []),
                ...files,
            ]);
            // A successful run without its promised report is an acceptance failure.
            if (code === 0 && !(await stat(junit)).isFile()) code = 1;
            if (code !== 0) {
                const report = await readFile(junit, "utf8").catch(() => "");
                const summary = summarizeJunit(report, timeoutMs);
                timings.failedCases = summary.failed;
                timings.timeoutLikeFailures = summary.timeoutLike;
                timings.timeoutLikeSeconds = Math.round(
                    summary.timeoutLikeSeconds,
                );
                const advice = triageAdvice(summary, timeoutMs);
                if (advice) console.warn(advice);
            }
        }
    }
} finally {
    timings.wallSeconds = (performance.now() - started) / 1000;
    await writeFile(
        `${reportDir}/timings.json`,
        JSON.stringify(timings, null, 2),
        "utf8",
    );
    console.log(`E2E reports: ${reportDir}`);
}
process.exit(code);
