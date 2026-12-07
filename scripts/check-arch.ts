#!/usr/bin/env -S deno run -A

import { parseArgs } from "@std/cli/parse-args";
import { resolve } from "@std/path/resolve";
import { formatArchReport, scanArchitecture } from "./arch-guard/guard.ts";

export async function runCheck(args: string[]): Promise<number> {
    const flags = parseArgs(args, {
        boolean: ["json", "help"],
        string: ["root"],
        alias: { h: "help" },
    });

    if (flags.help) {
        console.log(
            "Usage: deno task check:arch [--root <dir>] [--json]",
        );
        return 0;
    }

    const rootDir = resolve(flags.root ?? Deno.cwd());
    const result = await scanArchitecture(rootDir);
    if (flags.json) {
        console.log(JSON.stringify(result, null, 2));
    } else {
        console.log(formatArchReport(result));
    }
    return result.passed ? 0 : 1;
}

if (import.meta.main) {
    Deno.exit(await runCheck(Deno.args));
}
