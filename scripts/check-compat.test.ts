import { assert } from "@std/assert";
import { test } from "vitest";
import { stripComments } from "./check-compat.ts";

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
