import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseSync } from "rolldown/utils";

export function stripComments(source: string, filename = "check.tsx"): string {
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

// Chrome 114 and Safari 17 lack these ES2024 APIs.
if (import.meta.main) {
    const forbidden: ReadonlyArray<readonly [string, RegExp]> = [
        ["Promise.withResolvers", /\bPromise\.withResolvers\b/],
        ["Object.groupBy", /\bObject\.groupBy\b/],
        ["Map.groupBy", /\bMap\.groupBy\b/],
    ];
    const root = fileURLToPath(new URL("../web/src/", import.meta.url));
    const entries = readdirSync(root, { recursive: true, withFileTypes: true });
    for (const entry of entries) {
        if (
            !entry.isFile() || !/\.tsx?$/.test(entry.name) ||
            /\.(test|spec)\.tsx?$/.test(entry.name)
        ) continue;
        const path = join(entry.parentPath, entry.name);
        const source = readFileSync(path, "utf8");
        if (!forbidden.some(([, pattern]) => pattern.test(source))) continue;
        const code = stripComments(source, path);
        for (const [label, pattern] of forbidden) {
            if (pattern.test(code)) {
                console.error(`${path}: ${label}`);
                process.exitCode = 1;
            }
        }
    }
}
