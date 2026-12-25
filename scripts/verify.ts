#!/usr/bin/env -S node
import { type ChildProcess, spawn } from "node:child_process";
import { parseRunOptions } from "./e2e/options.ts";

export const VERIFY_USAGE =
    "Usage: pnpm run verify [-- [--e2e <suite[,suite2,...]>] [--timeout <ms> | --no-timeout] [--base <git-ref>] [--no-bundle]]";

export interface VerifyOptions {
    e2eSuites: string[];
    timeoutMs: number | null;
    base?: string;
    noBundle: boolean;
}

export function parseVerifyOptions(args: readonly string[]): VerifyOptions {
    const fail = (reason: string): never => {
        throw new Error(`${reason}\n${VERIFY_USAGE}`);
    };
    const normalized = [...args];
    if (normalized[0] === "--") normalized.shift();

    const seen = new Set<string>();
    let rawE2e: string | undefined;
    let rawTimeout: string | undefined;
    let noTimeout = false;
    let base: string | undefined;
    let noBundle = false;

    for (let i = 0; i < normalized.length; i++) {
        const arg = normalized[i];
        const eqIndex = arg.indexOf("=");
        const flag = eqIndex === -1 ? arg : arg.slice(0, eqIndex);
        const inlineValue = eqIndex === -1 ? undefined : arg.slice(eqIndex + 1);

        if (
            ![
                "--e2e",
                "--timeout",
                "--no-timeout",
                "--base",
                "--no-bundle",
            ].includes(flag)
        ) {
            fail(`Unknown option: ${arg}`);
        }
        if (seen.has(flag)) fail(`Repeated option: ${flag}`);
        seen.add(flag);

        if (flag === "--no-timeout") {
            if (inlineValue !== undefined) fail(`Unexpected value: ${arg}`);
            noTimeout = true;
            continue;
        }
        if (flag === "--no-bundle") {
            if (inlineValue !== undefined) fail(`Unexpected value: ${arg}`);
            noBundle = true;
            continue;
        }

        const value = inlineValue ?? normalized[++i];
        if (!value || value.startsWith("--")) fail(`Missing value: ${flag}`);

        if (flag === "--e2e") rawE2e = value;
        else if (flag === "--timeout") rawTimeout = value;
        else if (flag === "--base") base = value;
    }

    if (rawTimeout !== undefined && noTimeout) {
        fail("--timeout and --no-timeout are exclusive");
    }

    const e2eSuites: string[] = [];
    if (rawE2e !== undefined) {
        const parts = rawE2e.split(",");
        for (const raw of parts) {
            const name = raw.trim();
            if (!name) fail(`Invalid empty suite in --e2e: ${rawE2e}`);
            // Reuse E2E option validation so valid suite names stay single-sourced.
            const parsedSuite = parseRunOptions([name]);
            if (parsedSuite.kind !== "run") {
                fail(`Invalid E2E suite in --e2e: ${name}`);
            }
            if (!e2eSuites.includes(name)) e2eSuites.push(name);
        }
    }

    if (noBundle && e2eSuites.length > 0) {
        fail("--no-bundle cannot be combined with --e2e");
    }
    if (base !== undefined && !e2eSuites.includes("affected")) {
        fail("--base requires --e2e affected");
    }
    if ((rawTimeout !== undefined || noTimeout) && e2eSuites.length === 0) {
        fail("--timeout and --no-timeout require --e2e");
    }

    let timeoutMs: number | null = null;
    if (e2eSuites.length > 0) {
        if (noTimeout) {
            timeoutMs = null;
        } else if (rawTimeout !== undefined) {
            if (
                !/^[1-9]\d*$/.test(rawTimeout) ||
                !Number.isSafeInteger(Number(rawTimeout))
            ) {
                fail(`--timeout must be a positive integer of ms: ${rawTimeout}`);
            }
            timeoutMs = Number(rawTimeout);
        } else {
            timeoutMs = 5000;
        }
    }

    return {
        e2eSuites,
        timeoutMs,
        ...(base !== undefined ? { base } : {}),
        noBundle,
    };
}

interface TaskSpec {
    label: string;
    cmd: string;
    args: string[];
}

interface TaskResult {
    label: string;
    code: number;
    seconds: number;
    output: string;
}

async function runWave1(tasks: readonly TaskSpec[]): Promise<TaskResult[]> {
    const children = new Set<ChildProcess>();
    const killAll = (signal: NodeJS.Signals) => () => {
        for (const child of children) {
            try {
                child.kill(signal);
            } catch {
                // Child process may have already exited.
            }
        }
    };
    const onSigint = killAll("SIGINT");
    const onSigterm = killAll("SIGTERM");
    process.on("SIGINT", onSigint);
    process.on("SIGTERM", onSigterm);

    try {
        return await Promise.all(tasks.map(async (task) => {
            const start = performance.now();
            const child = spawn(task.cmd, task.args, {
                stdio: ["ignore", "pipe", "pipe"],
            });
            children.add(child);
            const chunks: Buffer[] = [];
            child.stdout?.on("data", (d: Buffer) => chunks.push(d));
            child.stderr?.on("data", (d: Buffer) => chunks.push(d));
            try {
                const code = await new Promise<number>((resolve, reject) => {
                    child.once("error", reject);
                    child.once("close", (exitCode, signal) => {
                        resolve(exitCode ?? (signal ? 1 : 0));
                    });
                });
                const seconds = (performance.now() - start) / 1000;
                const output = Buffer.concat(chunks).toString("utf8");
                console.log(
                    `[${code === 0 ? "PASS" : "FAIL"}] ${task.label} (${
                        seconds.toFixed(1)
                    }s)`,
                );
                return { label: task.label, code, seconds, output };
            } finally {
                children.delete(child);
            }
        }));
    } finally {
        process.off("SIGINT", onSigint);
        process.off("SIGTERM", onSigterm);
    }
}

if (import.meta.main) {
    const options = parseVerifyOptions(process.argv.slice(2));
    const totalStart = performance.now();

    const wave1: TaskSpec[] = [
        { label: "typecheck", cmd: "pnpm", args: ["run", "typecheck"] },
        { label: "lint", cmd: "pnpm", args: ["run", "lint"] },
        { label: "check:arch", cmd: process.execPath, args: ["scripts/check-arch.ts"] },
        { label: "check:ui", cmd: process.execPath, args: ["scripts/check-ui.ts"] },
        { label: "check:agents", cmd: process.execPath, args: ["scripts/check-agents.ts"] },
        { label: "check:e2e", cmd: process.execPath, args: ["scripts/e2e/run.ts", "check"] },
        ...(options.noBundle
            ? []
            : [{ label: "check:bundle", cmd: "pnpm", args: ["run", "check:bundle"] }]),
        { label: "test:web", cmd: "pnpm", args: ["run", "test:web"] },
        { label: "test:scripts", cmd: "pnpm", args: ["run", "test:scripts"] },
        { label: "test:backend", cmd: "pnpm", args: ["run", "test:backend"] },
    ];

    console.log(`=== Wave 1: running ${wave1.length} checks in parallel ===`);
    const wave1Results = await runWave1(wave1);
    const wave1Seconds = (performance.now() - totalStart) / 1000;
    const failed = wave1Results.filter((r) => r.code !== 0);
    if (failed.length > 0) {
        for (const item of failed) {
            console.error(`\n--- ${item.label} output ---\n${item.output}`);
        }
        console.error(
            `FAILED in Wave 1 (${failed.map((f) => f.label).join(", ")}) after ${
                wave1Seconds.toFixed(1)
            }s`,
        );
        process.exit(1);
    }
    console.log(`=== Wave 1 passed in ${wave1Seconds.toFixed(1)}s ===`);

    if (options.e2eSuites.length > 0) {
        console.log(
            `=== Wave 2: running ${options.e2eSuites.length} E2E suite(s) (--parallel --skip-build) ===`,
        );
        for (const suite of options.e2eSuites) {
            const e2eArgs = [
                "scripts/e2e/run.ts",
                suite,
                "--parallel",
                "--skip-build",
                ...(options.timeoutMs !== null
                    ? ["--timeout", String(options.timeoutMs)]
                    : []),
                ...(suite === "affected" && options.base !== undefined
                    ? ["--base", options.base]
                    : []),
            ];
            const start = performance.now();
            const child = spawn(process.execPath, e2eArgs, { stdio: "inherit" });
            const code = await new Promise<number>((resolve, reject) => {
                child.once("error", reject);
                child.once("close", (exitCode, signal) => {
                    resolve(exitCode ?? (signal ? 1 : 0));
                });
            });
            const seconds = (performance.now() - start) / 1000;
            if (code !== 0) {
                console.error(
                    `FAILED in Wave 2 (${suite}) after ${seconds.toFixed(1)}s`,
                );
                process.exit(code);
            }
            console.log(`[PASS] e2e:${suite} (${seconds.toFixed(1)}s)`);
        }
    }

    const totalSeconds = (performance.now() - totalStart) / 1000;
    console.log(`=== verify passed in ${totalSeconds.toFixed(1)}s ===`);
}
