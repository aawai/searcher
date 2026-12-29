import {
    ALLOWED_ATTACHMENT_EXTENSIONS,
    type AllowedAttachmentSpec,
    BLOCKED_ATTACHMENT_EXTENSIONS,
    BLOCKED_ATTACHMENT_MIME_TYPES,
    DOCUMENT_ASSET_NAME_MAX_LENGTH,
    DOCUMENT_IMAGE_MIME_TYPES,
    getFileExtensionLower,
} from "../../shared/document-attachments.ts";
import {
    DOCUMENT_ASSET_MAX_BYTES,
    DOCUMENT_ATTACHMENT_MAX_BYTES,
    type DocumentAssetKind,
} from "../../shared/documents.ts";
import { validateRasterMagicBytes } from "../wallpaper/service.ts";
import { DocumentValidationError } from "./errors.ts";

export interface UploadAssetInput {
    bytes: Uint8Array;
    mimeType: string;
    originalName: string;
    kind?: DocumentAssetKind;
}

const PDF_SIG = [0x25, 0x50, 0x44, 0x46, 0x2d] as const; // %PDF-
const ZIP_LOCAL_SIG = [0x50, 0x4b, 0x03, 0x04] as const;
const ZIP_EMPTY_SIG = [0x50, 0x4b, 0x05, 0x06] as const;
const ZIP_SPAN_SIG = [0x50, 0x4b, 0x07, 0x08] as const;
const OLE2_SIG = [0xd0, 0xcf, 0x11, 0xe0] as const;
const SEVEN_Z_SIG = [0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c] as const;
const GZIP_SIG = [0x1f, 0x8b] as const;
const RAR_SIG = [0x52, 0x61, 0x72, 0x21] as const;
const RTF_SIG = [0x7b, 0x5c, 0x72, 0x74, 0x66] as const; // {\rtf

const TEXT_SNIFF_SAMPLE_BYTES = 65_536;
const MAX_CONTROL_CHAR_RATIO = 0.01;

function startsWithBytes(bytes: Uint8Array, sig: readonly number[]): boolean {
    if (bytes.length < sig.length) return false;
    for (let i = 0; i < sig.length; i++) {
        if (bytes[i] !== sig[i]) return false;
    }
    return true;
}

function isSafeTextBytes(bytes: Uint8Array): boolean {
    if (bytes.length === 0) return false;
    const sampleLen = Math.min(bytes.length, TEXT_SNIFF_SAMPLE_BYTES);
    let controlCount = 0;
    for (let i = 0; i < sampleLen; i++) {
        const b = bytes[i];
        if (b === 0x00) return false;
        if (b < 0x09 || b === 0x0b || (b >= 0x0e && b < 0x20)) {
            controlCount++;
        }
    }
    return controlCount / sampleLen <= MAX_CONTROL_CHAR_RATIO;
}

function isTarArchive(bytes: Uint8Array): boolean {
    // POSIX ustar magic sits at offset 257 ("ustar").
    if (bytes.length >= 262) {
        const ustar = [0x75, 0x73, 0x74, 0x61, 0x72];
        let matched = true;
        for (let i = 0; i < ustar.length; i++) {
            if (bytes[257 + i] !== ustar[i]) {
                matched = false;
                break;
            }
        }
        if (matched) return true;
    }
    return false;
}

function isLegacyOfficeTextVariant(bytes: Uint8Array, ext: string): boolean {
    if (ext !== ".xls" && ext !== ".doc") return false;
    if (!isSafeTextBytes(bytes)) return false;
    if (ext === ".doc" && startsWithBytes(bytes, RTF_SIG)) return true;

    const head = new TextDecoder("utf-8", { fatal: false })
        .decode(bytes.subarray(0, 2048))
        .replace(/^\uFEFF/, "")
        .trimStart()
        .toLowerCase();

    if (
        head.startsWith("<?xml") &&
        (head.includes("schemas-microsoft-com:office") ||
            head.includes("<workbook") ||
            head.includes("<w:worddocument") ||
            head.includes("excel.sheet") ||
            head.includes("word.document"))
    ) {
        return true;
    }
    if (ext === ".xls" && head.startsWith("<workbook")) return true;
    if (
        head.startsWith("<!doctype html") ||
        head.startsWith("<html") ||
        head.startsWith("<head") ||
        head.startsWith("<meta") ||
        head.startsWith("<table")
    ) {
        return true;
    }
    return false;
}

function matchesAttachmentSignature(
    bytes: Uint8Array,
    ext: string,
    spec: AllowedAttachmentSpec,
): boolean {
    switch (spec.sniff) {
        case "pdf":
            return startsWithBytes(bytes, PDF_SIG);
        case "zip":
            return (
                startsWithBytes(bytes, ZIP_LOCAL_SIG) ||
                startsWithBytes(bytes, ZIP_EMPTY_SIG) ||
                startsWithBytes(bytes, ZIP_SPAN_SIG)
            );
        case "ole2":
            return (
                startsWithBytes(bytes, OLE2_SIG) ||
                startsWithBytes(bytes, ZIP_LOCAL_SIG) ||
                startsWithBytes(bytes, ZIP_EMPTY_SIG) ||
                startsWithBytes(bytes, ZIP_SPAN_SIG) ||
                isLegacyOfficeTextVariant(bytes, ext)
            );
        case "7z":
            return startsWithBytes(bytes, SEVEN_Z_SIG);
        case "gzip":
            return startsWithBytes(bytes, GZIP_SIG);
        case "rar":
            return startsWithBytes(bytes, RAR_SIG);
        case "rtf":
            return startsWithBytes(bytes, RTF_SIG);
        case "text":
            if (ext === ".tar") {
                return isTarArchive(bytes);
            }
            return isSafeTextBytes(bytes);
    }
}

export function validateAsset(input: UploadAssetInput): {
    kind: DocumentAssetKind;
    mimeType: string;
    originalName: string;
    byteSize: number;
} {
    if (!input.bytes || !(input.bytes instanceof Uint8Array)) {
        throw new DocumentValidationError("无效的文件内容");
    }
    const originalName = (input.originalName ?? "").trim();
    if (!originalName) {
        throw new DocumentValidationError("文件名不能为空");
    }
    if (originalName.length > DOCUMENT_ASSET_NAME_MAX_LENGTH) {
        throw new DocumentValidationError(
            `文件名过长，不能超过 ${DOCUMENT_ASSET_NAME_MAX_LENGTH} 个字符`,
        );
    }

    const byteSize = input.bytes.length;
    const declaredMime = (input.mimeType ?? "").trim().toLowerCase();
    const ext = getFileExtensionLower(originalName);

    let kind: DocumentAssetKind;
    if (input.kind === "image" || input.kind === "file") {
        kind = input.kind;
    } else if (
        DOCUMENT_IMAGE_MIME_TYPES[declaredMime] ||
        (declaredMime.startsWith("image/") && declaredMime !== "image/svg+xml")
    ) {
        kind = "image";
    } else {
        kind = "file";
    }

    if (kind === "image") {
        if (byteSize < 1) {
            throw new DocumentValidationError("文档图片不能为空");
        }
        if (byteSize > DOCUMENT_ASSET_MAX_BYTES) {
            throw new DocumentValidationError("文档图片大小不能超过 10 MB");
        }
        if (!DOCUMENT_IMAGE_MIME_TYPES[declaredMime]) {
            throw new DocumentValidationError(
                "仅支持 PNG、JPEG 或 WebP 格式图片",
            );
        }
        const raster = validateRasterMagicBytes(input.bytes);
        if (!raster.valid) {
            throw new DocumentValidationError(
                "图片格式无效，仅支持 PNG、JPEG 或 WebP 格式",
            );
        }
        if (raster.contentType !== declaredMime) {
            throw new DocumentValidationError(
                "图片文件内容与文件类型不符，请重新选择有效图片",
            );
        }
        return { kind, mimeType: declaredMime, originalName, byteSize };
    }

    // Generic attachment ("file") validation
    if (byteSize < 1) {
        throw new DocumentValidationError("附件不能为空");
    }
    if (byteSize > DOCUMENT_ATTACHMENT_MAX_BYTES) {
        throw new DocumentValidationError("附件大小不能超过 25 MB");
    }
    if (
        BLOCKED_ATTACHMENT_EXTENSIONS.has(ext) ||
        BLOCKED_ATTACHMENT_MIME_TYPES.has(declaredMime)
    ) {
        throw new DocumentValidationError(
            `出于安全考虑，不支持上传 ${ext || declaredMime} 文件`,
        );
    }
    const spec = ALLOWED_ATTACHMENT_EXTENSIONS[ext];
    if (!spec) {
        throw new DocumentValidationError(
            "不支持该附件格式，请上传 PDF、Office 文档、纯文本/数据或常见压缩包",
        );
    }
    if (!matchesAttachmentSignature(input.bytes, ext, spec)) {
        throw new DocumentValidationError(
            "附件内容与文件扩展名不符或已损坏，请检查后重试",
        );
    }
    return {
        kind: "file",
        mimeType: spec.mimeType,
        originalName,
        byteSize,
    };
}
