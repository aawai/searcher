import { assert, assertEquals, assertRejects } from "@std/assert";
import { walk } from "@std/fs/walk";
import ts from "typescript";
import { createDeferred } from "./deferred.ts";

function stripComments(source: string): string {
    const scanner = ts.createScanner(
        ts.ScriptTarget.Latest,
        false,
        ts.LanguageVariant.JSX,
        source,
    );
    const out: string[] = [];
    for (;;) {
        const token = scanner.scan();
        if (token === ts.SyntaxKind.EndOfFileToken) break;
        if (
            token === ts.SyntaxKind.SingleLineCommentTrivia ||
            token === ts.SyntaxKind.MultiLineCommentTrivia
        ) {
            out.push(" ");
            continue;
        }
        out.push(scanner.getTokenText());
    }
    return out.join("");
}

Deno.test("createDeferred resolves and rejects independently", async () => {
    const resolved = createDeferred<string>();
    resolved.resolve("ok");
    assertEquals(await resolved.promise, "ok");

    const rejected = createDeferred<number>();
    const err = new Error("boom");
    rejected.reject(err);
    await assertRejects(() => rejected.promise, Error, "boom");
});

Deno.test("stripComments ignores comments without swallowing code after URL literals", () => {
    const code = [
        "// Promise.withResolvers in comment",
        "/* Object.groupBy in block comment */",
        'const url = "https://example.com"; Promise.withResolvers();',
    ].join("\n");
    const stripped = stripComments(code);
    assert(stripped.includes("Promise.withResolvers()"));
    assert(!stripped.includes("Object.groupBy"));
});

Deno.test("web/src production code avoids ES2024 APIs missing in Chrome 114 / Safari 17", async () => {
    const forbidden: ReadonlyArray<readonly [string, RegExp]> = [
        ["Promise.withResolvers", /\bPromise\.withResolvers\b/],
        ["Object.groupBy", /\bObject\.groupBy\b/],
        ["Map.groupBy", /\bMap\.groupBy\b/],
    ];
    const webSrcDir = new URL("..", import.meta.url);
    const hits: string[] = [];

    for await (
        const entry of walk(webSrcDir, {
            includeDirs: false,
            exts: [".ts", ".tsx"],
        })
    ) {
        if (/\.(test|spec)\.tsx?$/.test(entry.path)) continue;
        const source = stripComments(await Deno.readTextFile(entry.path));
        for (const [label, pattern] of forbidden) {
            if (pattern.test(source)) {
                hits.push(`${entry.path}: ${label}`);
            }
        }
    }

    assertEquals(hits, []);
});
