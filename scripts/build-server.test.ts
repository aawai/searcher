import { readdirSync, readFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";
import { auditServerBundle } from "./build-server.ts";

const rootDir = resolve(fileURLToPath(new URL("..", import.meta.url)));

function collectTsFiles(dir: string, out: string[] = []): string[] {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
        if (entry.name === "node_modules" || entry.name === "dist") continue;
        const fullPath = join(dir, entry.name);
        if (entry.isDirectory()) {
            collectTsFiles(fullPath, out);
        } else if (entry.name.endsWith(".ts")) {
            out.push(fullPath);
        }
    }
    return out;
}

describe("build-server bundle audit", () => {
    test("allows node built-ins, sharp, optional require strings, and a single import.meta.main guard", () => {
        const sample = `
import fs from "node:fs";
import sharp from "sharp";
const hint = "import { fetch, ProxyAgent } from 'undici';";
let supportsColor = null;
try { supportsColor = __require("supports-color"); } catch {}
if (import.meta.main) {
    console.log(typeof fs, typeof sharp, hint, supportsColor);
}
`;
        expect(auditServerBundle(sample, ["sharp"])).toEqual([]);
    });

    test("rejects disallowed external static imports", () => {
        const sample = `
import sharp from "sharp";
import OpenAI from "openai";
console.log(sharp, OpenAI);
`;
        const errors = auditServerBundle(sample, ["sharp"]);
        expect(errors).toEqual(["Disallowed external import: openai"]);
    });

    test("rejects disallowed literal dynamic imports while allowing built-ins and variable specifiers", () => {
        const sample = `
async function load(specifier) {
    const buf = await import("node:buffer");
    const dyn = await import(specifier);
    const bad = await import("openai");
    return [buf, dyn, bad];
}
export { load };
`;
        const errors = auditServerBundle(sample, ["sharp"]);
        expect(errors).toEqual(["Disallowed dynamic external import: openai"]);
    });

    test("rejects multiple import.meta.main guards in a single entry bundle", () => {
        const sample = `
if (import.meta.main) { console.log("nested"); }
if (import.meta.main) { console.log("root"); }
`;
        const errors = auditServerBundle(sample, ["sharp"]);
        expect(errors).toEqual([
            "Expected at most 1 import.meta.main guard, found 2",
        ]);
    });

    test("keeps only sharp in runtime dependencies and avoids @std/http barrel imports", () => {
        const pkg = JSON.parse(
            readFileSync(join(rootDir, "package.json"), "utf8"),
        ) as { dependencies?: Record<string, string> };
        expect(Object.keys(pkg.dependencies ?? {})).toEqual(["sharp"]);

        const barrelMatches: string[] = [];
        for (const file of collectTsFiles(join(rootDir, "src"))) {
            const content = readFileSync(file, "utf8");
            if (/from\s+["']@std\/http["']/.test(content)) {
                barrelMatches.push(relative(rootDir, file));
            }
        }
        expect(barrelMatches).toEqual([]);
    });
});
