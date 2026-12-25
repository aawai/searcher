import { spawnSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";

const rootDir = resolve(fileURLToPath(new URL("..", import.meta.url)));

function collectTsFiles(dir: string, out: string[] = []): string[] {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
        if (entry.name === "node_modules" || entry.name === "dist") continue;
        const fullPath = join(dir, entry.name);
        if (entry.isDirectory()) {
            collectTsFiles(fullPath, out);
        } else if (
            entry.name.endsWith(".ts") &&
            !entry.name.endsWith(".d.ts") &&
            !entry.name.endsWith(".test.ts")
        ) {
            out.push(fullPath);
        }
    }
    return out;
}

describe("Node 26 strip-only TypeScript compatibility", () => {
    test("all non-test TypeScript files in src/ and scripts/ pass stripTypeScriptTypes", () => {
        const files = [
            ...collectTsFiles(join(rootDir, "src")),
            ...collectTsFiles(join(rootDir, "scripts")),
        ].sort();
        const failures: string[] = [];

        for (const file of files) {
            const source = readFileSync(file, "utf8");
            try {
                stripTypeScriptTypes(source, { mode: "strip" });
            } catch (error) {
                const code = (error as { code?: string })?.code ?? "UNKNOWN";
                const message = error instanceof Error
                    ? error.message
                    : String(error);
                failures.push(`${relative(rootDir, file)}: [${code}] ${message}`);
            }
        }

        expect(failures).toEqual([]);
    });

    test("native Node 26 loads backend CLI entry modules cleanly", () => {
        const result = spawnSync(
            process.execPath,
            [
                "--import",
                "./scripts/node-aliases.ts",
                "--input-type=module",
                "-e",
                "await import('./src/main.ts'); await import('./src/db/migrate.ts'); await import('./src/commands/admin.ts');",
            ],
            {
                cwd: rootDir,
                encoding: "utf8",
            },
        );

        expect(result.stderr).not.toContain("ERR_UNSUPPORTED_TYPESCRIPT_SYNTAX");
        expect(result.status, `stderr:\n${result.stderr}`).toBe(0);
    });
});
