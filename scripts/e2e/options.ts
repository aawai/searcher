import { parseArgs } from "node:util";
import { isPartition, type Suite, suites } from "./suites.ts";

export const USAGE =
    "Usage: node scripts/e2e/run.ts <suite[,suite...]|check> [--serial|--parallel] [--no-fail-fast] [--skip-build] [--timeout <ms>] [affected only: --base <git-ref> --list]";

export type RunOptions =
    | { kind: "check" }
    | {
        kind: "run";
        suite: Suite | "affected";
        base?: string;
        list?: boolean;
        parallel: boolean;
        failFast: boolean;
        skipBuild: boolean;
        /** Implicit Playwright timeout for local triage; null keeps 30s. */
        timeoutMs: number | null;
    };

function isSuite(name: string): name is Suite {
    return Object.hasOwn(suites, name) ||
        isPartition(name) ||
        ["full", "functional", "apps", "layout"].includes(name);
}

/** Validate all names and let the strictest suite govern shared CLI flags. */
export function parseSuiteRequest(args: readonly string[], envTimeout?: string) {
    const [first = "", ...flags] = args;
    const requested = [...new Set(first.split(","))];
    if (requested.length === 1 && first === "check") {
        return { options: parseRunOptions(args, envTimeout), requested: [] };
    }
    const names = requested.map((name) => {
        if (name !== "affected" && !isSuite(name)) {
            throw new Error(`Unknown suite: ${name}\n${USAGE}`);
        }
        return name;
    });
    const primary = names.find((name) => name === "affected") ??
        names.find((name) => name === "full") ?? names[0];
    return { options: parseRunOptions([primary, ...flags], envTimeout), requested: names };
}
const parallelSuites = new Set<Suite | "affected">([
    "workspace", "functional", "visual", "full", "affected",
]);

export function parseRunOptions(
    args: readonly string[],
    /** `E2E_TIMEOUT_MS` from the environment; `--timeout` overrides it. */
    envTimeout?: string,
): RunOptions {
    const fail = (reason: string): never => {
        throw new Error(`${reason}\n${USAGE}`);
    };
    // Package scripts accept both `pnpm run test:e2e:full --parallel` and the
    // familiar `pnpm run test:e2e:full -- --parallel` spelling.
    const normalized = [...args];
    if (normalized[1] === "--") normalized.splice(1, 1);
    const flags = new Set<string>();
    for (let index = 1; index < normalized.length; index++) {
        const arg = normalized[index];
        const flag = arg.split("=")[0];
        if (
            ![
                "--serial",
                "--parallel",
                "--fail-fast",
                "--no-fail-fast",
                "--skip-build",
                "--timeout",
                "--base",
                "--list",
            ].includes(flag)
        ) {
            fail(`Unknown option: ${arg}`);
        }
        if (flags.has(flag)) fail(`Repeated option: ${flag}`);
        flags.add(flag);
        if (!["--timeout", "--base"].includes(flag) && arg.includes("=")) {
            fail(`Unexpected value: ${arg}`);
        }
        if (arg === "--timeout" || arg === "--base") {
            const value = normalized[++index];
            if (!value || value.startsWith("--")) fail(`Missing value: ${arg}`);
        }
    }
    if (flags.has("--fail-fast") && flags.has("--no-fail-fast")) {
        fail("--fail-fast and --no-fail-fast are exclusive");
    }
    const parsedResult = parseArgs({
        args: normalized,
        allowPositionals: true,
        options: {
            serial: { type: "boolean", default: false },
            parallel: { type: "boolean", default: false },
            "fail-fast": { type: "boolean", default: true },
            "no-fail-fast": { type: "boolean", default: false },
            "skip-build": { type: "boolean", default: false },
            list: { type: "boolean", default: false },
            timeout: { type: "string" },
            base: { type: "string" },
        },
        strict: true,
    });
    const parsed = {
        ...parsedResult.values,
        "fail-fast": parsedResult.values["no-fail-fast"]
            ? false
            : parsedResult.values["fail-fast"],
        _: parsedResult.positionals,
    };
    const [name, ...extra] = parsed._.map(String);
    if (!name) fail("Missing suite");
    if (extra.length) fail(`Unexpected argument: ${extra.join(", ")}`);
    const failFastFlag = flags.has("--fail-fast") ||
        flags.has("--no-fail-fast");
    if (name === "check") {
        if (args.length > 1) fail("check takes no options");
        return { kind: "check" };
    }
    if (!isSuite(name) && name !== "affected") fail(`Unknown suite: ${name}`);
    const suite = name as Suite | "affected";
    if (suite !== "affected" && (flags.has("--base") || flags.has("--list"))) {
        fail("--base and --list only apply to affected");
    }
    if (flags.has("--base") && (!parsed.base || parsed.base.startsWith("-"))) {
        fail("--base must be a nonempty git ref, not an option");
    }
    if (parsed.serial && parsed.parallel) {
        fail("--serial and --parallel are exclusive");
    }
    if (failFastFlag && suite !== "full" && suite !== "affected") {
        fail("--fail-fast and --no-fail-fast only apply to full or affected");
    }
    let timeoutMs: number | null = null;
    const timeout = parsed.timeout ?? envTimeout;
    if (timeout !== undefined) {
        timeoutMs = Number(timeout);
        if (!/^[1-9]\d*$/.test(timeout) || !Number.isSafeInteger(timeoutMs)) {
            fail(`--timeout must be a positive integer of ms: ${timeout}`);
        }
    }
    return {
        kind: "run",
        suite,
        parallel: parsed.parallel ||
            (!parsed.serial && parallelSuites.has(suite)),
        failFast: (suite === "full" || suite === "affected") &&
            parsed["fail-fast"],
        skipBuild: parsed["skip-build"],
        ...(suite === "affected"
            ? { base: parsed.base ?? "origin/main", list: parsed.list }
            : {}),
        timeoutMs,
    };
}
