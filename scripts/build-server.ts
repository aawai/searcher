import { copyFile, mkdir, readFile, rm } from "node:fs/promises";
import { builtinModules } from "node:module";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { rolldown } from "rolldown";
import { parseSync } from "rolldown/utils";

const rootDir = fileURLToPath(new URL("..", import.meta.url));
const builtins = new Set([
    ...builtinModules,
    ...builtinModules.map((m) => `node:${m}`),
]);

function isAllowedSpecifier(
    specifier: string,
    allowedExternalPackages: readonly string[],
): boolean {
    if (builtins.has(specifier) || specifier.startsWith("node:")) return true;
    for (const pkg of allowedExternalPackages) {
        if (specifier === pkg || specifier.startsWith(`${pkg}/`)) return true;
    }
    return false;
}

function countImportMetaMain(node: unknown): number {
    if (!node || typeof node !== "object") return 0;
    if (Array.isArray(node)) {
        let total = 0;
        for (const item of node) total += countImportMetaMain(item);
        return total;
    }
    const record = node as Record<string, unknown>;
    let total = 0;
    if (
        record.type === "MemberExpression" &&
        record.object &&
        typeof record.object === "object" &&
        (record.object as Record<string, unknown>).type === "MetaProperty" &&
        (record.object as Record<string, unknown>).meta &&
        typeof (record.object as Record<string, unknown>).meta === "object" &&
        ((record.object as Record<string, unknown>).meta as Record<string, unknown>)
                .name === "import" &&
        (record.object as Record<string, unknown>).property &&
        typeof (record.object as Record<string, unknown>).property === "object" &&
        ((record.object as Record<string, unknown>).property as Record<
            string,
            unknown
        >).name === "meta" &&
        !record.computed &&
        record.property &&
        typeof record.property === "object" &&
        (record.property as Record<string, unknown>).name === "main"
    ) {
        total += 1;
    }
    for (const [key, value] of Object.entries(record)) {
        if (key === "type" || key === "start" || key === "end") continue;
        if (value && typeof value === "object") {
            total += countImportMetaMain(value);
        }
    }
    return total;
}

function collectDisallowedDynamicImports(
    node: unknown,
    allowedExternalPackages: readonly string[],
    errors: string[],
): void {
    if (!node || typeof node !== "object") return;
    if (Array.isArray(node)) {
        for (const item of node) {
            collectDisallowedDynamicImports(item, allowedExternalPackages, errors);
        }
        return;
    }
    const record = node as Record<string, unknown>;
    if (
        record.type === "ImportExpression" &&
        record.source &&
        typeof record.source === "object"
    ) {
        const source = record.source as Record<string, unknown>;
        if (source.type === "Literal" && typeof source.value === "string") {
            if (!isAllowedSpecifier(source.value, allowedExternalPackages)) {
                errors.push(`Disallowed dynamic external import: ${source.value}`);
            }
        }
    }
    for (const [key, value] of Object.entries(record)) {
        if (key === "type" || key === "start" || key === "end") continue;
        if (value && typeof value === "object") {
            collectDisallowedDynamicImports(
                value,
                allowedExternalPackages,
                errors,
            );
        }
    }
}

/**
 * Verifies a bundled server entry only imports Node built-ins or explicitly
 * externalized runtime packages (both static and literal dynamic imports), and
 * contains at most one `import.meta.main` guard so nested CLI entrypoints
 * cannot execute unexpectedly on startup.
 */
export function auditServerBundle(
    code: string,
    allowedExternalPackages: readonly string[],
): string[] {
    const parsed = parseSync("bundle.mjs", code);
    const errors: string[] = [];

    for (const err of parsed.errors) {
        errors.push(`Parse error: ${err.message}`);
    }

    for (const stmt of parsed.program.body) {
        if (
            stmt.type === "ImportDeclaration" ||
            stmt.type === "ExportAllDeclaration" ||
            (stmt.type === "ExportNamedDeclaration" && stmt.source)
        ) {
            const source = stmt.source?.value;
            if (
                typeof source === "string" &&
                !isAllowedSpecifier(source, allowedExternalPackages)
            ) {
                errors.push(`Disallowed external import: ${source}`);
            }
        }
    }

    collectDisallowedDynamicImports(
        parsed.program,
        allowedExternalPackages,
        errors,
    );

    const importMetaMainCount = countImportMetaMain(parsed.program);
    if (importMetaMainCount > 1) {
        errors.push(
            `Expected at most 1 import.meta.main guard, found ${importMetaMainCount}`,
        );
    }

    return errors;
}

if (import.meta.main) {
    const pkgJson = JSON.parse(
        await readFile(resolve(rootDir, "package.json"), "utf8"),
    ) as { dependencies?: Record<string, string> };

    const externalPackages = Object.keys(pkgJson.dependencies ?? {});
    const isExternal = (id: string) => isAllowedSpecifier(id, externalPackages);

    const entries: Array<{ input: string; output: string }> = [
        { input: "src/main.ts", output: "dist/main.js" },
        { input: "src/features/ai/source-parser.ts", output: "dist/source-parser.js" },
        { input: "src/db/migrate.ts", output: "dist/migrate.js" },
        { input: "src/commands/admin.ts", output: "dist/admin.js" },
    ];

    const distDir = resolve(rootDir, "dist");
    await rm(distDir, { recursive: true, force: true });
    await mkdir(distDir, { recursive: true });
    await copyFile(
        new URL(import.meta.resolve("@firecrawl/anydoc-wasm/anydoc_wasm_bg.wasm")),
        resolve(distDir, "anydoc_wasm_bg.wasm"),
    );

    const emitSourcemap = process.env.BUILD_SOURCEMAP === "1";

    for (const entry of entries) {
        const bundle = await rolldown({
            input: resolve(rootDir, entry.input),
            platform: "node",
            external: isExternal,
            resolve: {
                alias: {
                    "@internal": resolve(rootDir, "src/internal"),
                    "@shared": resolve(rootDir, "src/shared"),
                    "@logger": resolve(rootDir, "src/internal/logger/logger.ts"),
                },
            },
        });
        const outputPath = resolve(rootDir, entry.output);
        try {
            await bundle.write({
                file: outputPath,
                format: "esm",
                minify: true,
                sourcemap: emitSourcemap,
            });
        } finally {
            await bundle.close();
        }
        const code = await readFile(outputPath, "utf8");
        const violations = auditServerBundle(code, externalPackages);
        if (violations.length > 0) {
            throw new Error(
                `Server bundle audit failed for ${entry.output}:\n- ${
                    violations.join("\n- ")
                }`,
            );
        }
        console.log(`Built ${entry.output}`);
    }
}
