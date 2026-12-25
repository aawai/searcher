#!/usr/bin/env -S node

import { parseArgs } from "node:util";
import { resolve } from "node:path";
import { formatArchReport, scanArchitecture } from "./arch-guard/guard.ts";

export async function runCheck(args: string[]): Promise<number> {
    const { values: flags } = parseArgs({
        args,
        options: {
            json: { type: "boolean", default: false },
            help: { type: "boolean", short: "h", default: false },
            root: { type: "string" },
        },
        strict: false,
    });

    if (flags.help) {
        console.log(
            "Usage: pnpm run check:arch -- [--root <dir>] [--json]",
        );
        return 0;
    }

    const rootDir = resolve(
        typeof flags.root === "string" ? flags.root : process.cwd(),
    );
    const result = await scanArchitecture(rootDir);
    if (flags.json) {
        console.log(JSON.stringify(result, null, 2));
    } else {
        console.log(formatArchReport(result));
    }
    return result.passed ? 0 : 1;
}

if (import.meta.main) {
    process.exit(await runCheck(process.argv.slice(2)));
}
