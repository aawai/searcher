import { readFile } from "node:fs/promises";
import { extname } from "node:path";
import { fileURLToPath } from "node:url";
import { threadId } from "node:worker_threads";

function createMemoryStorage(): Storage {
    const data = new Map<string, string>();
    return {
        get length() {
            return data.size;
        },
        clear() {
            data.clear();
        },
        getItem(key: string) {
            return data.has(key) ? data.get(key)! : null;
        },
        key(index: number) {
            return [...data.keys()][index] ?? null;
        },
        removeItem(key: string) {
            data.delete(key);
        },
        setItem(key: string, value: string) {
            data.set(String(key), String(value));
        },
    };
}

const globalRecord = globalThis as Record<string, unknown>;

// Node broadcasts across Vitest workers. Keep each worker's simulated tabs
// on their own origin, while retaining native delivery and sender exclusion.
globalRecord.BroadcastChannel = class extends BroadcastChannel {
    constructor(name: string) {
        super(`vitest:${threadId}:${name}`);
    }
};

// Deno exposes Window-like EventTarget methods on globalThis; Node does not.
if (typeof globalRecord.addEventListener !== "function") {
    const target = new EventTarget();
    globalRecord.addEventListener = target.addEventListener.bind(target);
    globalRecord.removeEventListener = target.removeEventListener.bind(target);
    globalRecord.dispatchEvent = target.dispatchEvent.bind(target);
}

// Node 26 leaves globalThis.localStorage undefined unless --localstorage-file is set.
const lsDesc = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
if (!lsDesc || lsDesc.get) {
    Object.defineProperty(globalThis, "localStorage", {
        value: createMemoryStorage(),
        configurable: true,
        writable: true,
    });
}

function createNodeFileReader() {
    class NodeProgressEvent extends Event {
        constructor(type: string, init?: EventInit) {
            super(type, init);
        }
    }
    return {
        ProgressEvent: NodeProgressEvent,
        FileReader: class NodeFileReader extends EventTarget {
            static readonly EMPTY = 0;
            static readonly LOADING = 1;
            static readonly DONE = 2;
            readonly EMPTY = 0;
            readonly LOADING = 1;
            readonly DONE = 2;
            readyState = 0;
            result: string | ArrayBuffer | null = null;
            error: DOMException | null = null;
            onload: ((ev: ProgressEvent) => void) | null = null;
            onerror: ((ev: ProgressEvent) => void) | null = null;
            onloadend: ((ev: ProgressEvent) => void) | null = null;
            onloadstart: ((ev: ProgressEvent) => void) | null = null;
            onprogress: ((ev: ProgressEvent) => void) | null = null;
            onabort: ((ev: ProgressEvent) => void) | null = null;
            #emit(type: "load" | "error" | "loadend") {
                const ev = new NodeProgressEvent(type);
                const handler = this[`on${type}` as const];
                handler?.(ev as unknown as ProgressEvent);
                this.dispatchEvent(ev);
            }
            abort() {
                this.readyState = 2;
            }
            readAsArrayBuffer(blob: Blob) {
                this.readyState = 1;
                void blob.arrayBuffer().then(
                    (buf) => {
                        this.result = buf;
                        this.readyState = 2;
                        this.#emit("load");
                        this.#emit("loadend");
                    },
                    (err) => {
                        this.error = err instanceof DOMException
                            ? err
                            : new DOMException(String(err));
                        this.readyState = 2;
                        this.#emit("error");
                        this.#emit("loadend");
                    },
                );
            }
            readAsText(blob: Blob) {
                this.readyState = 1;
                void blob.text().then(
                    (text) => {
                        this.result = text;
                        this.readyState = 2;
                        this.#emit("load");
                        this.#emit("loadend");
                    },
                    (err) => {
                        this.error = err instanceof DOMException
                            ? err
                            : new DOMException(String(err));
                        this.readyState = 2;
                        this.#emit("error");
                        this.#emit("loadend");
                    },
                );
            }
            readAsDataURL(blob: Blob) {
                this.readyState = 1;
                void blob.arrayBuffer().then(
                    (buf) => {
                        const b64 = Buffer.from(buf).toString("base64");
                        this.result = `data:${
                            blob.type || "application/octet-stream"
                        };base64,${b64}`;
                        this.readyState = 2;
                        this.#emit("load");
                        this.#emit("loadend");
                    },
                    (err) => {
                        this.error = err instanceof DOMException
                            ? err
                            : new DOMException(String(err));
                        this.readyState = 2;
                        this.#emit("error");
                        this.#emit("loadend");
                    },
                );
            }
        },
    };
}

if (
    typeof globalRecord.FileReader !== "function" ||
    typeof globalRecord.ProgressEvent !== "function"
) {
    const poly = createNodeFileReader();
    if (typeof globalRecord.ProgressEvent !== "function") {
        globalRecord.ProgressEvent = poly.ProgressEvent;
    }
    if (typeof globalRecord.FileReader !== "function") {
        globalRecord.FileReader = poly.FileReader;
    }
}

// Deno's fetch() supports file:// URLs (used by @firecrawl/anydoc-wasm default init); Node's does not.
const nativeFetch = globalThis.fetch;
globalThis.fetch = async function (
    input: RequestInfo | URL,
    init?: RequestInit,
): Promise<Response> {
    const urlStr = input instanceof URL
        ? input.href
        : typeof input === "string"
        ? input
        : input.url;
    if (urlStr.startsWith("file://")) {
        const filePath = fileURLToPath(urlStr);
        const bytes = await readFile(filePath);
        const ext = extname(filePath).toLowerCase();
        const contentType = ext === ".wasm"
            ? "application/wasm"
            : ext === ".json"
            ? "application/json"
            : "application/octet-stream";
        return new Response(bytes, {
            status: 200,
            headers: { "content-type": contentType },
        });
    }
    return nativeFetch(input, init);
};
