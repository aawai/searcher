import { readFileSync } from "node:fs";
import {
    formatFromBytes,
    formatFromPath,
    initSync,
    toMarkdownBytes,
} from "@firecrawl/anydoc-wasm";

interface FileCheck {
    bytes: Uint8Array;
    extension: string;
    text: string;
}

process.once("message", ({ bytes, extension, text }: FileCheck) => {
    const wasm = import.meta.url.endsWith(".ts")
        ? import.meta.resolve("@firecrawl/anydoc-wasm/anydoc_wasm_bg.wasm")
        : new URL("./anydoc_wasm_bg.wasm", import.meta.url);
    initSync({ module: readFileSync(new URL(wasm)) });
    const expected = formatFromPath(`file.${extension}`);
    const format = formatFromBytes(bytes) ?? expected;
    const valid = !!format && (!expected || format === expected) &&
        toMarkdownBytes(bytes, format) === text;
    process.send!(valid);
    process.disconnect!();
});
