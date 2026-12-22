import { createDeferred } from "./deferred.ts";
import { tryParseLegacyOfficeTextToMarkdown } from "./legacy-office-parser.ts";

type AnydocModule = typeof import("@firecrawl/anydoc-wasm");

export const PARSEABLE_DOCUMENT_EXTENSIONS = [
    ".pdf",
    ".doc",
    ".docx",
    ".docm",
    ".ppt",
    ".pptx",
    ".pptm",
    ".ppsx",
    ".xls",
    ".xlsx",
    ".xlsm",
    ".xlsb",
    ".odt",
    ".ods",
    ".odp",
    ".rtf",
    ".epub",
] as const;

export const PARSEABLE_DOCUMENT_MIME_TYPES = [
    "application/pdf",
    "application/msword",
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    "application/vnd.ms-word.document.macroenabled.12",
    "application/vnd.ms-powerpoint",
    "application/vnd.openxmlformats-officedocument.presentationml.presentation",
    "application/vnd.ms-powerpoint.presentation.macroenabled.12",
    "application/vnd.openxmlformats-officedocument.presentationml.slideshow",
    "application/vnd.ms-excel",
    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    "application/vnd.ms-excel.sheet.macroenabled.12",
    "application/vnd.ms-excel.sheet.binary.macroenabled.12",
    "application/vnd.oasis.opendocument.text",
    "application/vnd.oasis.opendocument.spreadsheet",
    "application/vnd.oasis.opendocument.presentation",
    "application/rtf",
    "text/rtf",
    "application/epub+zip",
] as const;

export function isParseableDocumentFile(
    file: Pick<File, "name" | "type">,
): boolean {
    const mime = file.type.trim().toLowerCase();
    const lowerName = file.name.toLowerCase();
    if (
        mime &&
        (PARSEABLE_DOCUMENT_MIME_TYPES as readonly string[]).includes(mime)
    ) {
        return true;
    }
    return PARSEABLE_DOCUMENT_EXTENSIONS.some((ext) => lowerName.endsWith(ext));
}

interface StructuredParseError {
    code?: string;
    message?: string;
    pages?: number[];
    pageCount?: number;
}

export function formatDocumentParseError(
    err: unknown,
    fileName: string,
): string {
    const label = fileName || "该文档";
    const info = (err && typeof err === "object"
        ? err
        : {}) as StructuredParseError;

    switch (info.code) {
        case "needsOcr": {
            const pages = Array.isArray(info.pages) ? info.pages : [];
            const pageCount = typeof info.pageCount === "number"
                ? info.pageCount
                : 0;
            if (pages.length > 0 && pageCount > 0 && pages.length < pageCount) {
                const preview = pages.length > 5
                    ? `${pages.slice(0, 5).join("、")} 等 ${pages.length} 页`
                    : `第 ${pages.join("、")} 页`;
                return `${label} ${preview}为扫描件或纯图片，暂不支持本地文字提取，可截图后通过支持视觉的模型上传`;
            }
            return `${label} 为扫描件或纯图片 PDF，暂不支持本地文字提取，可截图后通过支持视觉的模型上传`;
        }
        case "encrypted":
            return `${label} 已加密或受密码保护，无法提取文本，请解密后再上传`;
        case "malformed":
        case "missingPart":
            return `${label} 文件损坏或格式不完整，无法解析`;
        case "resourceLimit":
            return `${label} 内容结构过于复杂或超出安全解析上限，请精简或拆分后上传`;
        case "engineLoad":
            return "文档解析引擎加载失败，请刷新页面后重试";
        case "unsupported":
            return `暂不支持解析 ${label}，仅支持纯文本/代码、常见办公文档（PDF/Word/Excel/PPT/EPUB/RTF）与 PNG/JPEG/WebP 图片`;
        default:
            return `解析文档 ${label} 失败，请检查文件是否损坏或重试`;
    }
}

const KNOWN_DOCUMENT_ERROR_CODES = new Set([
    "needsOcr",
    "encrypted",
    "malformed",
    "missingPart",
    "resourceLimit",
    "unsupported",
]);

function reportUnexpectedParseError(err: unknown): void {
    const code = err && typeof err === "object" && "code" in err
        ? (err as { code?: unknown }).code
        : undefined;
    if (typeof code === "string" && KNOWN_DOCUMENT_ERROR_CODES.has(code)) {
        return;
    }
    console.error("[document-parser]", err);
}

interface PendingJob {
    resolve: (markdown: string) => void;
    reject: (err: unknown) => void;
}

type WorkerResponse =
    | { id: number; ok: true; markdown: string }
    | { id: number; ok: false; error: StructuredParseError };

const parserRuntime: {
    mainInitPromise: Promise<AnydocModule> | null;
    worker: Worker | null;
    workerFailed: boolean;
    preloaded: boolean;
    nextId: number;
    pending: Map<number, PendingJob>;
} = {
    mainInitPromise: null,
    worker: null,
    workerFailed: false,
    preloaded: false,
    nextId: 1,
    pending: new Map(),
};

export interface NetworkConnectionLike {
    saveData?: boolean;
    effectiveType?: string;
}

/**
 * Guards background WASM preloading so data-saver and very slow 2G links
 * stay strictly on-demand while desktop/Wi-Fi/4G warm up seamlessly.
 */
export function shouldIdlePreloadDocumentParser(
    connection?: NetworkConnectionLike | null,
): boolean {
    if (connection === undefined) {
        if (typeof window === "undefined" || "Deno" in globalThis) {
            return false;
        }
        const navConnection = (
            navigator as Navigator & { connection?: NetworkConnectionLike }
        )?.connection;
        return shouldIdlePreloadDocumentParser(navConnection ?? null);
    }
    if (connection?.saveData === true) return false;
    if (
        connection?.effectiveType === "slow-2g" ||
        connection?.effectiveType === "2g"
    ) {
        return false;
    }
    return true;
}

/**
 * Idempotently warms up `@firecrawl/anydoc-wasm` in the background (Worker
 * preferred) so first document parsing feels instantaneous.
 */
export function preloadDocumentParser(): void {
    if (parserRuntime.preloaded || parserRuntime.mainInitPromise) return;
    if (typeof window === "undefined" || "Deno" in globalThis) return;
    parserRuntime.preloaded = true;
    const worker = getOrCreateWorker();
    if (worker) {
        worker.postMessage({ type: "warmup" });
        return;
    }
    void loadAnydocMainThread().catch(() => {
        parserRuntime.preloaded = false;
    });
}

function canUseBrowserWorker(): boolean {
    return (
        !parserRuntime.workerFailed &&
        typeof Worker !== "undefined" &&
        typeof window !== "undefined" &&
        !("Deno" in globalThis)
    );
}

function loadAnydocMainThread(): Promise<AnydocModule> {
    if (!parserRuntime.mainInitPromise) {
        parserRuntime.mainInitPromise = import("@firecrawl/anydoc-wasm").then(
            async (mod) => {
                await mod.default();
                return mod;
            },
        ).catch((err) => {
            parserRuntime.mainInitPromise = null;
            throw err;
        });
    }
    return parserRuntime.mainInitPromise;
}

async function parseInMainThread(
    bytes: Uint8Array,
    fileName: string,
): Promise<string> {
    const legacyText = tryParseLegacyOfficeTextToMarkdown(bytes, fileName);
    if (legacyText !== null) {
        return legacyText;
    }
    let mod: AnydocModule;
    try {
        mod = await loadAnydocMainThread();
    } catch (err) {
        throw {
            code: "engineLoad",
            message: err instanceof Error ? err.message : String(err),
            cause: err,
        };
    }
    const detected = mod.formatFromBytes(bytes) ?? mod.formatFromPath(fileName);
    return mod.toMarkdownBytes(bytes, detected ?? null);
}

function getOrCreateWorker(): Worker | null {
    if (!canUseBrowserWorker()) return null;
    if (parserRuntime.worker) return parserRuntime.worker;
    try {
        const worker = new Worker(
            new URL("./document-parser.worker.ts", import.meta.url),
            { type: "module" },
        );
        worker.addEventListener(
            "message",
            (event: MessageEvent<WorkerResponse>) => {
                const payload = event.data;
                const job = parserRuntime.pending.get(payload.id);
                if (!job) return;
                parserRuntime.pending.delete(payload.id);
                if (payload.ok) {
                    job.resolve(payload.markdown);
                } else {
                    job.reject(payload.error);
                }
            },
        );
        worker.addEventListener("error", () => {
            parserRuntime.workerFailed = true;
            parserRuntime.worker = null;
            const pendingJobs = Array.from(parserRuntime.pending.values());
            parserRuntime.pending.clear();
            for (const job of pendingJobs) {
                job.reject({ __workerFallback: true });
            }
            worker.terminate();
        });
        parserRuntime.worker = worker;
        return worker;
    } catch {
        parserRuntime.workerFailed = true;
        return null;
    }
}

function parseInWorker(
    worker: Worker,
    bytes: Uint8Array,
    fileName: string,
): Promise<string> {
    const id = parserRuntime.nextId++;
    const { promise, resolve, reject } = createDeferred<string>();
    parserRuntime.pending.set(id, { resolve, reject });
    // Copy bytes so main-thread fallback still has intact bytes if worker fails.
    const copy = new Uint8Array(bytes);
    worker.postMessage({ id, bytes: copy, fileName }, [copy.buffer]);
    return promise;
}

/**
 * Lazily converts a supported binary document (PDF, DOCX, XLSX, PPTX, ODT,
 * RTF, EPUB, etc.) to GitHub-Flavored Markdown via `@firecrawl/anydoc-wasm`.
 */
export async function parseDocumentBytesToMarkdown(
    bytes: Uint8Array,
    fileName: string,
): Promise<string> {
    const worker = getOrCreateWorker();
    if (worker) {
        try {
            return await parseInWorker(worker, bytes, fileName);
        } catch (err: unknown) {
            if (
                err &&
                typeof err === "object" &&
                "__workerFallback" in err
            ) {
                try {
                    return await parseInMainThread(bytes, fileName);
                } catch (fallbackErr) {
                    reportUnexpectedParseError(fallbackErr);
                    throw new Error(
                        formatDocumentParseError(fallbackErr, fileName),
                    );
                }
            }
            reportUnexpectedParseError(err);
            throw new Error(formatDocumentParseError(err, fileName));
        }
    }

    try {
        return await parseInMainThread(bytes, fileName);
    } catch (err) {
        reportUnexpectedParseError(err);
        throw new Error(formatDocumentParseError(err, fileName));
    }
}
