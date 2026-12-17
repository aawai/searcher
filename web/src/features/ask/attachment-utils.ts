import type { AttachmentItem } from "./types.ts";
import { createRandomId } from "../../lib/random-id.ts";

export const ATTACHMENT_LIMITS = {
    maxFiles: 4,
    maxImageSize: 5 * 1024 * 1024, // 5 MiB
    maxTextSize: 1 * 1024 * 1024, // 1 MiB
    allowedImageMimeTypes: [
        "image/png",
        "image/jpeg",
        "image/jpg",
        "image/webp",
    ] as const,
    allowedImageExtensions: [".png", ".jpg", ".jpeg", ".webp"] as const,
    allowedTextMimeTypes: [
        "text/plain",
        "text/markdown",
        "text/csv",
        "application/json",
    ] as const,
    allowedTextExtensions: [".md", ".txt", ".csv", ".json"] as const,
};

function inferAttachmentMimeType(file: File, type: "image" | "text"): string {
    const rawMime = file.type.trim().toLowerCase();
    if (rawMime === "image/jpg") return "image/jpeg";
    if (rawMime) return rawMime;
    const lowerName = file.name.toLowerCase();
    if (type === "image") {
        if (lowerName.endsWith(".jpg") || lowerName.endsWith(".jpeg")) {
            return "image/jpeg";
        }
        if (lowerName.endsWith(".webp")) return "image/webp";
        return "image/png";
    }
    if (lowerName.endsWith(".md")) return "text/markdown";
    if (lowerName.endsWith(".csv")) return "text/csv";
    if (lowerName.endsWith(".json")) return "application/json";
    return "text/plain";
}

export function validateAttachmentFile(
    file: File,
    currentCount: number,
    supportsVision: boolean,
): { valid: true; type: "image" | "text" } | { valid: false; reason: string } {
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
    const isText =
        (ATTACHMENT_LIMITS.allowedTextMimeTypes as readonly string[]).includes(
            mime,
        ) ||
        ATTACHMENT_LIMITS.allowedTextExtensions.some((ext) =>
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

    if (isText) {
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

    return {
        valid: false,
        reason: `不支持该文件格式（${
            file.name || mime
        }），仅支持 PNG/JPEG/WebP 图片和 TXT/MD/CSV/JSON 文本`,
    };
}

export function processFileToAttachment(
    file: File,
    type: "image" | "text",
): Promise<AttachmentItem> {
    const id = "att-" + createRandomId();
    const isImage = type === "image";
    const mimeType = inferAttachmentMimeType(file, type);
    const { promise, resolve, reject } = Promise.withResolvers<
        AttachmentItem
    >();
    const reader = new FileReader();
    reader.onload = () =>
        resolve({
            id,
            name: file.name,
            type,
            mimeType,
            data: reader.result as string,
            size: file.size,
            file,
            status: "ready",
        });
    reader.onerror = () =>
        reject(new Error(isImage ? "读取图片失败" : "读取文件失败"));
    if (isImage) reader.readAsDataURL(file);
    else reader.readAsText(file);
    return promise;
}
