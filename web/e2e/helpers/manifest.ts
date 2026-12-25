import { readFile, stat } from "node:fs/promises";
import { assert } from "@std/assert";

export interface ManifestChunk {
    file: string;
    name?: string;
    src?: string;
    isEntry?: boolean;
    isDynamicEntry?: boolean;
    imports?: string[];
    dynamicImports?: string[];
    css?: string[];
    assets?: string[];
}

export type Manifest = Record<string, ManifestChunk>;

export async function readProductionManifest(
    manifestPath = "web/dist/manifest.json",
): Promise<Manifest> {
    assert(
        await stat(manifestPath).then(() => true).catch(() => false),
        `${manifestPath} must exist. Run build before running e2e isolation tests.`,
    );
    return JSON.parse(await readFile(manifestPath, "utf8")) as Manifest;
}

/** Resolves all static JS/CSS/asset files reachable via `imports` from `roots`. */
export function collectStaticClosure(
    manifest: Manifest,
    roots: readonly string[],
): { keys: Set<string>; files: Set<string> } {
    const keys = new Set<string>();
    const files = new Set<string>();
    const queue = [...roots];
    while (queue.length > 0) {
        const key = queue.shift()!;
        if (keys.has(key)) continue;
        const chunk = manifest[key];
        if (!chunk) continue;
        keys.add(key);
        files.add(chunk.file);
        for (const css of chunk.css ?? []) files.add(css);
        for (const asset of chunk.assets ?? []) files.add(asset);
        for (const imp of chunk.imports ?? []) queue.push(imp);
    }
    return { keys, files };
}
