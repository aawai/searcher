import { mkdir } from "node:fs/promises";
import { readFile } from "node:fs/promises";
import { builtinModules } from "node:module";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { rolldown } from "rolldown";

const rootDir = fileURLToPath(new URL("..", import.meta.url));
const pkgJson = JSON.parse(
    await readFile(resolve(rootDir, "package.json"), "utf8"),
) as { dependencies?: Record<string, string> };

const externalPackages = Object.keys(pkgJson.dependencies ?? {});
const builtins = new Set([
    ...builtinModules,
    ...builtinModules.map((m) => `node:${m}`),
]);

function isExternal(id: string): boolean {
    if (builtins.has(id) || id.startsWith("node:")) return true;
    for (const pkg of externalPackages) {
        if (id === pkg || id.startsWith(`${pkg}/`)) return true;
    }
    return false;
}

const entries: Array<{ input: string; output: string }> = [
    { input: "src/main.ts", output: "dist/main.js" },
    { input: "src/db/migrate.ts", output: "dist/migrate.js" },
    { input: "src/commands/admin.ts", output: "dist/admin.js" },
];

await mkdir(resolve(rootDir, "dist"), { recursive: true });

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
    try {
        await bundle.write({
            file: resolve(rootDir, entry.output),
            format: "esm",
            sourcemap: true,
        });
    } finally {
        await bundle.close();
    }
    console.log(`Built ${entry.output}`);
}
