/// <reference lib="webworker" />

import { tryParseLegacyOfficeTextToMarkdown } from "./legacy-office-parser.ts";

type AnydocModule = typeof import("@firecrawl/anydoc-wasm");

type WorkerRequest =
    | { type: "warmup" }
    | { type?: "parse"; id: number; bytes: Uint8Array; fileName: string };

interface SerializedParseError {
    code?: string;
    message?: string;
    pages?: number[];
    pageCount?: number;
}

type ParseResponse =
    | { id: number; ok: true; markdown: string }
    | { id: number; ok: false; error: SerializedParseError };

const workerState: {
    initPromise: Promise<AnydocModule> | null;
} = {
    initPromise: null,
};

function loadAnydoc(): Promise<AnydocModule> {
    if (!workerState.initPromise) {
        workerState.initPromise = import("@firecrawl/anydoc-wasm").then(
            async (mod) => {
                await mod.default();
                return mod;
            },
        ).catch((err) => {
            workerState.initPromise = null;
            throw err;
        });
    }
    return workerState.initPromise;
}

self.addEventListener("message", async (event: MessageEvent<WorkerRequest>) => {
    const payload = event.data;
    if (payload?.type === "warmup") {
        try {
            await loadAnydoc();
        } catch {
            // Silent background warmup; actual parse reports actionable errors.
        }
        return;
    }
    const { id, bytes, fileName } = payload;
    try {
        const legacyMarkdown = tryParseLegacyOfficeTextToMarkdown(
            bytes,
            fileName,
        );
        if (legacyMarkdown !== null) {
            const response: ParseResponse = {
                id,
                ok: true,
                markdown: legacyMarkdown,
            };
            self.postMessage(response);
            return;
        }
    } catch (err: unknown) {
        const response: ParseResponse = {
            id,
            ok: false,
            error: {
                code: "malformed",
                message: err instanceof Error ? err.message : String(err),
            },
        };
        self.postMessage(response);
        return;
    }

    let mod: AnydocModule;
    try {
        mod = await loadAnydoc();
    } catch (err: unknown) {
        const response: ParseResponse = {
            id,
            ok: false,
            error: {
                code: "engineLoad",
                message: err instanceof Error ? err.message : String(err),
            },
        };
        self.postMessage(response);
        return;
    }

    try {
        const detected = mod.formatFromBytes(bytes) ??
            mod.formatFromPath(fileName);
        const markdown = mod.toMarkdownBytes(bytes, detected ?? null);
        const response: ParseResponse = { id, ok: true, markdown };
        self.postMessage(response);
    } catch (err: unknown) {
        const e = err as SerializedParseError | null;
        const response: ParseResponse = {
            id,
            ok: false,
            error: {
                code: typeof e?.code === "string" ? e.code : undefined,
                message: err instanceof Error
                    ? err.message
                    : typeof e?.message === "string"
                    ? e.message
                    : String(err),
                pages: Array.isArray(e?.pages) ? e.pages : undefined,
                pageCount: typeof e?.pageCount === "number"
                    ? e.pageCount
                    : undefined,
            },
        };
        self.postMessage(response);
    }
});
