import { readdir, readFile } from "node:fs/promises";
import { extname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { assert, assertEquals, assertRejects } from "@std/assert";
import { parseSync } from "rolldown/utils";
import { test } from "vitest";
import { createDeferred } from "./deferred.ts";

async function collectTsFiles(dir: string): Promise<string[]> {
    const files: string[] = [];
    const entries = await readdir(dir, { withFileTypes: true });
    for (const entry of entries) {
        const fullPath = join(dir, entry.name);
        if (entry.isDirectory()) {
            files.push(...await collectTsFiles(fullPath));
        } else if (
            entry.isFile() &&
            [".ts", ".tsx"].includes(extname(entry.name))
        ) {
            files.push(fullPath);
        }
    }
    return files;
}

function stripComments(source: string, filename = "check.tsx"): string {
    const { comments } = parseSync(filename, source);
    if (comments.length === 0) return source;
    const sorted = [...comments].sort((a, b) => a.start - b.start);
    const out: string[] = [];
    let cursor = 0;
    for (const comment of sorted) {
        if (comment.start < cursor) continue;
        out.push(source.slice(cursor, comment.start), " ");
        cursor = comment.end;
    }
    out.push(source.slice(cursor));
    return out.join("");
}

test("createDeferred resolves and rejects independently", async () => {
    const resolved = createDeferred<string>();
    resolved.resolve("ok");
    assertEquals(await resolved.promise, "ok");

    const rejected = createDeferred<number>();
    const err = new Error("boom");
    rejected.reject(err);
    await assertRejects(() => rejected.promise, Error, "boom");
});

test("stripComments ignores comments without swallowing code after URL literals", () => {
    const code = [
        "// Promise.withResolvers in comment",
        "/* Object.groupBy in block comment */",
        'const url = "https://example.com"; Promise.withResolvers();',
    ].join("\n");
    const stripped = stripComments(code);
    assert(stripped.includes("Promise.withResolvers()"));
    assert(!stripped.includes("Object.groupBy"));
});

test("web/src production code avoids ES2024 APIs missing in Chrome 114 / Safari 17", async () => {
    const forbidden: ReadonlyArray<readonly [string, RegExp]> = [
        ["Promise.withResolvers", /\bPromise\.withResolvers\b/],
        ["Object.groupBy", /\bObject\.groupBy\b/],
        ["Map.groupBy", /\bMap\.groupBy\b/],
    ];
    const webSrcDir = fileURLToPath(new URL("..", import.meta.url));
    const hits: string[] = [];

    for (const filePath of await collectTsFiles(webSrcDir)) {
        if (/\.(test|spec)\.tsx?$/.test(filePath)) continue;
        const source = stripComments(
            await readFile(filePath, "utf8"),
            filePath,
        );
        for (const [label, pattern] of forbidden) {
            if (pattern.test(source)) {
                hits.push(`${filePath}: ${label}`);
            }
        }
    }

    assertEquals(hits, []);
});
