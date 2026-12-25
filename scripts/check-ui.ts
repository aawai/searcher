#!/usr/bin/env -S node

import { parseArgs } from "node:util";
import { resolve } from "node:path";
import { formatOwnershipReport, scanOwnership } from "./ui-guard/ownership.ts";

const HELP_TEXT = `
Searcher UI Guard - Lightweight UI Hygiene Check

Usage:
  pnpm run check:ui -- [options]
  node scripts/check-ui.ts [options]

Options:
  --target, -t <path>     Target directory to scan (default: web/src)
  --base-dir <path>       Base directory for relative paths (default: repo root)
  --json                  Output summary as JSON
  --help, -h              Show this help text
`;

export async function runCheck(args: string[]): Promise<number> {
    const { values: flags } = parseArgs({
        args,
        options: {
            json: { type: "boolean", default: false },
            help: { type: "boolean", short: "h", default: false },
            target: { type: "string", short: "t" },
            "base-dir": { type: "string" },
        },
        strict: false,
    });

    if (flags.help) {
        console.log(HELP_TEXT);
        return 0;
    }

    const cwd = process.cwd();
    const targetPath = resolve(
        typeof flags.target === "string" ? flags.target : "web/src",
    );
    const baseDir = resolve(
        typeof flags["base-dir"] === "string" ? flags["base-dir"] : cwd,
    );

    const result = await scanOwnership(targetPath, baseDir);

    if (flags.json) {
        console.log(JSON.stringify(result, null, 2));
    } else {
        console.log(formatOwnershipReport(result));
    }

    return result.passed ? 0 : 1;
}

if (import.meta.main) {
    const exitCode = await runCheck(process.argv.slice(2));
    process.exit(exitCode);
}
