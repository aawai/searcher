import type { AttachmentItem } from "./types.ts";
import { createDeferred } from "../../lib/deferred.ts";
import { createRandomId } from "../../lib/random-id.ts";
import {
    isParseableDocumentFile,
    parseDocumentBytesToMarkdown,
} from "../../lib/document-parser.ts";

export const ATTACHMENT_LIMITS = {
    maxFiles: 4,
    maxImageSize: 5 * 1024 * 1024, // 5 MiB
    maxDocumentSize: 10 * 1024 * 1024, // 10 MiB raw Office/PDF before extraction
    maxTextSize: 1 * 1024 * 1024, // 1 MiB
    allowedImageMimeTypes: [
        "image/png",
        "image/jpeg",
        "image/jpg",
        "image/webp",
    ] as const,
    allowedImageExtensions: [".png", ".jpg", ".jpeg", ".webp"] as const,
    unsupportedImageMimeTypes: [
        "image/gif",
        "image/bmp",
        "image/avif",
        "image/heic",
        "image/heif",
        "image/tiff",
        "image/x-icon",
        "image/vnd.microsoft.icon",
    ] as const,
    unsupportedImageExtensions: [
        ".gif",
        ".bmp",
        ".avif",
        ".heic",
        ".heif",
        ".tiff",
        ".tif",
        ".ico",
    ] as const,
    allowedTextMimeTypes: [
        "text/plain",
        "text/markdown",
        "text/csv",
        "text/html",
        "text/javascript",
        "text/typescript",
        "text/css",
        "text/xml",
        "text/yaml",
        "application/json",
        "application/javascript",
        "application/typescript",
        "application/xml",
        "application/yaml",
        "application/x-yaml",
        "application/toml",
        "application/sql",
        "application/x-sh",
    ] as const,
};

const TEXT_SNIFF_SAMPLE_BYTES = 65536;
const MAX_CONTROL_CHAR_RATIO = 0.01;

function isSafeTextMime(mime: string): boolean {
    if (!mime) return false;
    if (mime.startsWith("text/")) return true;
    if (
        (ATTACHMENT_LIMITS.allowedTextMimeTypes as readonly string[]).includes(
            mime,
        )
    ) {
        return true;
    }
    if (
        !mime.startsWith("image/") &&
        (mime.endsWith("+json") || mime.endsWith("+xml"))
    ) {
        return true;
    }
    return false;
}

export function inferAttachmentMimeType(
    file: File,
    type: "image" | "text",
): string {
    const rawMime = file.type.trim().toLowerCase();
    const lowerName = file.name.toLowerCase();
    if (type === "image") {
        if (rawMime === "image/jpg") return "image/jpeg";
        if (rawMime) return rawMime;
        if (lowerName.endsWith(".jpg") || lowerName.endsWith(".jpeg")) {
            return "image/jpeg";
        }
        if (lowerName.endsWith(".webp")) return "image/webp";
        return "image/png";
    }
    if (isSafeTextMime(rawMime)) return rawMime;
    if (lowerName.endsWith(".md") || lowerName.endsWith(".markdown")) {
        return "text/markdown";
    }
    if (lowerName.endsWith(".csv")) return "text/csv";
    if (lowerName.endsWith(".json") || lowerName.endsWith(".jsonc")) {
        return "application/json";
    }
    if (lowerName.endsWith(".ts") || lowerName.endsWith(".tsx")) {
        return "text/typescript";
    }
    if (
        lowerName.endsWith(".js") || lowerName.endsWith(".mjs") ||
        lowerName.endsWith(".cjs") || lowerName.endsWith(".jsx")
    ) {
        return "text/javascript";
    }
    if (lowerName.endsWith(".css")) return "text/css";
    if (lowerName.endsWith(".html") || lowerName.endsWith(".htm")) {
        return "text/html";
    }
    if (lowerName.endsWith(".xml") || lowerName.endsWith(".svg")) {
        return "text/xml";
    }
    if (lowerName.endsWith(".yaml") || lowerName.endsWith(".yml")) {
        return "text/yaml";
    }
    return "text/plain";
}

/**
 * Verifies raw bytes represent valid UTF-8 plain text (no NUL bytes, no
 * excessive ASCII control characters, strict UTF-8 decoding) and returns
 * the decoded string.
 */
export function decodeUtf8TextBytes(
    bytes: Uint8Array,
    fileName: string,
): string {
    const label = fileName || "该文件";
    if (bytes.length === 0) {
        throw new Error(`文件 ${label} 内容为空，无法添加`);
    }

    const sampleLen = Math.min(bytes.length, TEXT_SNIFF_SAMPLE_BYTES);
    let controlCount = 0;
    for (let i = 0; i < sampleLen; i++) {
        const b = bytes[i];
        if (b === 0x00) {
            throw new Error(
                `${label} 为二进制文件，仅支持纯文本/代码、常见办公文档（PDF/Word/Excel/PPT/EPUB/RTF）与 PNG/JPEG/WebP 图片`,
            );
        }
        if (b < 0x09 || b === 0x0b || (b >= 0x0e && b < 0x20)) {
            controlCount++;
        }
    }
    if (controlCount / sampleLen > MAX_CONTROL_CHAR_RATIO) {
        throw new Error(
            `${label} 为二进制文件，仅支持纯文本/代码、常见办公文档（PDF/Word/Excel/PPT/EPUB/RTF）与 PNG/JPEG/WebP 图片`,
        );
    }

    try {
        return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    } catch {
        throw new Error(
            `${label} 不是有效的 UTF-8 纯文本文件，仅支持纯文本/代码、常见办公文档（PDF/Word/Excel/PPT/EPUB/RTF）与 PNG/JPEG/WebP 图片`,
        );
    }
}

export function validateAttachmentFile(
    file: File,
    currentCount: number,
    supportsVision: boolean,
):
    | { valid: true; type: "image" | "text" | "document" }
    | { valid: false; reason: string } {
    if (currentCount >= ATTACHMENT_LIMITS.maxFiles) {
        return {
            valid: false,
            reason: `最多只能添加 ${ATTACHMENT_LIMITS.maxFiles} 个附件`,
        };
    }

    const mime = file.type.trim().toLowerCase();
    const lowerName = file.name.toLowerCase();
    const isImage =
        (ATTACHMENT_LIMITS.allowedImageMimeTypes as readonly string[]).includes(
            mime,
        ) ||
        ATTACHMENT_LIMITS.allowedImageExtensions.some((ext) =>
            lowerName.endsWith(ext)
        );

    if (isImage) {
        if (!supportsVision) {
            return {
                valid: false,
                reason:
                    "当前模型不支持图片，请切换支持图片的模型，或在 AI 设置中开启该模型的视觉能力",
            };
        }
        if (file.size > ATTACHMENT_LIMITS.maxImageSize) {
            return {
                valid: false,
                reason: `图片大小不能超过 5 MB（当前 ${
                    (file.size / 1024 / 1024).toFixed(1)
                } MB）`,
            };
        }
        return { valid: true, type: "image" };
    }

    const isUnsupportedBinaryImage =
        (ATTACHMENT_LIMITS.unsupportedImageMimeTypes as readonly string[])
            .includes(mime) ||
        ATTACHMENT_LIMITS.unsupportedImageExtensions.some((ext) =>
            lowerName.endsWith(ext)
        );
    if (isUnsupportedBinaryImage) {
        return {
            valid: false,
            reason: `不支持该图片格式（${
                file.name || mime
            }），图片仅支持 PNG、JPEG、WebP`,
        };
    }

    if (file.size === 0) {
        return {
            valid: false,
            reason: `文件 ${file.name || "未命名"} 内容为空，无法添加`,
        };
    }

    if (isParseableDocumentFile(file)) {
        if (file.size > ATTACHMENT_LIMITS.maxDocumentSize) {
            return {
                valid: false,
                reason: `文档大小不能超过 10 MB（当前 ${
                    (file.size / 1024 / 1024).toFixed(1)
                } MB）`,
            };
        }
        return { valid: true, type: "document" };
    }

    if (file.size > ATTACHMENT_LIMITS.maxTextSize) {
        return {
            valid: false,
            reason: `文本文件大小不能超过 1 MB（当前 ${
                (file.size / 1024 / 1024).toFixed(1)
            } MB）`,
        };
    }

    return { valid: true, type: "text" };
}

export function processFileToAttachment(
    file: File,
    type: "image" | "text" | "document",
): Promise<AttachmentItem> {
    const id = "att-" + createRandomId();
    const isImage = type === "image";
    const isDocument = type === "document";
    const mimeType = isDocument
        ? "text/markdown"
        : inferAttachmentMimeType(file, isImage ? "image" : "text");
    const { promise, resolve, reject } = createDeferred<
        AttachmentItem
    >();
    const reader = new FileReader();
    reader.onload = async () => {
        if (isImage) {
            resolve({
                id,
                name: file.name,
                type: "image",
                mimeType,
                data: reader.result as string,
                size: file.size,
                file,
                status: "ready",
            });
            return;
        }
        try {
            const buffer = reader.result as ArrayBuffer;
            const bytes = new Uint8Array(buffer);
            if (isDocument) {
                const markdown = await parseDocumentBytesToMarkdown(
                    bytes,
                    file.name,
                );
                if (markdown.trim().length === 0) {
                    reject(new Error(`文档 ${file.name} 未提取到有效文本内容`));
                    return;
                }
                const extractedBytes = new TextEncoder().encode(markdown).length;
                if (extractedBytes > ATTACHMENT_LIMITS.maxTextSize) {
                    reject(
                        new Error(
                            `文档 ${file.name} 提取后的文本超过 1 MB 上限（当前 ${
                                (extractedBytes / 1024 / 1024).toFixed(1)
                            } MB），请拆分后上传`,
                        ),
                    );
                    return;
                }
                resolve({
                    id,
                    name: file.name,
                    type: "text",
                    mimeType,
                    data: markdown,
                    size: extractedBytes,
                    file,
                    status: "ready",
                });
                return;
            }
            const text = decodeUtf8TextBytes(bytes, file.name);
            resolve({
                id,
                name: file.name,
                type: "text",
                mimeType,
                data: text,
                size: file.size,
                file,
                status: "ready",
            });
        } catch (err) {
            reject(
                err instanceof Error ? err : new Error("读取文件失败"),
            );
        }
    };
    reader.onerror = () =>
        reject(new Error(isImage ? "读取图片失败" : "读取文件失败"));
    if (isImage) reader.readAsDataURL(file);
    else reader.readAsArrayBuffer(file);
    return promise;
}
