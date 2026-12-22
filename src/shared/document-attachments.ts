export type DocumentAttachmentCategory =
    | "pdf"
    | "word"
    | "excel"
    | "ppt"
    | "archive"
    | "text"
    | "generic";

export const DOCUMENT_ASSET_NAME_MAX_LENGTH = 255;

const SAFE_DOCUMENT_ASSET_ID_RE = /^[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)*$/;

export function isSafeDocumentAssetId(id: string): boolean {
    const trimmed = id.trim();
    if (!trimmed || trimmed.length > 128) return false;
    if (trimmed === "." || trimmed === ".." || trimmed.includes("..")) {
        return false;
    }
    return SAFE_DOCUMENT_ASSET_ID_RE.test(trimmed);
}

export const DOCUMENT_IMAGE_MIME_TYPES: Record<string, true> = {
    "image/png": true,
    "image/jpeg": true,
    "image/webp": true,
};

export interface AllowedAttachmentSpec {
    readonly mimeType: string;
    readonly category: DocumentAttachmentCategory;
    readonly sniff:
        | "pdf"
        | "zip"
        | "ole2"
        | "7z"
        | "gzip"
        | "rar"
        | "rtf"
        | "text";
}

export const ALLOWED_ATTACHMENT_EXTENSIONS: Record<
    string,
    AllowedAttachmentSpec
> = {
    // PDF
    ".pdf": { mimeType: "application/pdf", category: "pdf", sniff: "pdf" },
    // Office OOXML & OpenDocument (ZIP container)
    ".docx": {
        mimeType:
            "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        category: "word",
        sniff: "zip",
    },
    ".xlsx": {
        mimeType:
            "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        category: "excel",
        sniff: "zip",
    },
    ".pptx": {
        mimeType:
            "application/vnd.openxmlformats-officedocument.presentationml.presentation",
        category: "ppt",
        sniff: "zip",
    },
    ".odt": {
        mimeType: "application/vnd.oasis.opendocument.text",
        category: "word",
        sniff: "zip",
    },
    ".ods": {
        mimeType: "application/vnd.oasis.opendocument.spreadsheet",
        category: "excel",
        sniff: "zip",
    },
    ".odp": {
        mimeType: "application/vnd.oasis.opendocument.presentation",
        category: "ppt",
        sniff: "zip",
    },
    // Legacy Office (OLE2 container)
    ".doc": { mimeType: "application/msword", category: "word", sniff: "ole2" },
    ".xls": {
        mimeType: "application/vnd.ms-excel",
        category: "excel",
        sniff: "ole2",
    },
    ".ppt": {
        mimeType: "application/vnd.ms-powerpoint",
        category: "ppt",
        sniff: "ole2",
    },
    // RTF
    ".rtf": { mimeType: "application/rtf", category: "word", sniff: "rtf" },
    // Plain text & structured data
    ".txt": { mimeType: "text/plain", category: "text", sniff: "text" },
    ".md": { mimeType: "text/markdown", category: "text", sniff: "text" },
    ".csv": { mimeType: "text/csv", category: "excel", sniff: "text" },
    ".json": { mimeType: "application/json", category: "text", sniff: "text" },
    ".yaml": { mimeType: "application/yaml", category: "text", sniff: "text" },
    ".yml": { mimeType: "application/yaml", category: "text", sniff: "text" },
    ".xml": { mimeType: "application/xml", category: "text", sniff: "text" },
    // Archives
    ".zip": { mimeType: "application/zip", category: "archive", sniff: "zip" },
    ".7z": {
        mimeType: "application/x-7z-compressed",
        category: "archive",
        sniff: "7z",
    },
    ".gz": { mimeType: "application/gzip", category: "archive", sniff: "gzip" },
    ".tgz": {
        mimeType: "application/gzip",
        category: "archive",
        sniff: "gzip",
    },
    ".tar": {
        mimeType: "application/x-tar",
        category: "archive",
        sniff: "text",
    },
    ".rar": {
        mimeType: "application/vnd.rar",
        category: "archive",
        sniff: "rar",
    },
};

export const BLOCKED_ATTACHMENT_EXTENSIONS = new Set([
    ".exe",
    ".dll",
    ".bat",
    ".cmd",
    ".sh",
    ".msi",
    ".dmg",
    ".app",
    ".html",
    ".htm",
    ".xhtml",
    ".svg",
    ".js",
    ".mjs",
    ".cjs",
]);

export const BLOCKED_ATTACHMENT_MIME_TYPES = new Set([
    "text/html",
    "application/xhtml+xml",
    "image/svg+xml",
    "text/javascript",
    "application/javascript",
    "application/x-sh",
    "application/x-msdownload",
    "application/x-dosexec",
    "application/x-executable",
]);

export const DOCUMENT_ATTACHMENT_ACCEPT = Object.keys(
    ALLOWED_ATTACHMENT_EXTENSIONS,
).join(",");

export const INLINE_PREVIEW_DIALOG_MIME_TYPES = new Set([
    "application/pdf",
    "text/plain",
    "text/markdown",
    "text/csv",
    "application/json",
    "application/yaml",
    "text/yaml",
    "application/xml",
    "text/xml",
]);

/** Only PDF and plain text may be served with Content-Disposition: inline over HTTP. */
export const HTTP_INLINE_DISPOSITION_MIME_TYPES = new Set([
    "application/pdf",
    "text/plain",
]);

export function getFileExtensionLower(fileName: string): string {
    const trimmed = fileName.trim();
    const base = trimmed.slice(
        Math.max(trimmed.lastIndexOf("/"), trimmed.lastIndexOf("\\")) + 1,
    );
    const dot = base.lastIndexOf(".");
    if (dot <= 0 || dot === base.length - 1) return "";
    return base.slice(dot).toLowerCase();
}

export function isAllowedAttachmentExtension(fileName: string): boolean {
    const ext = getFileExtensionLower(fileName);
    if (!ext || BLOCKED_ATTACHMENT_EXTENSIONS.has(ext)) return false;
    return ext in ALLOWED_ATTACHMENT_EXTENSIONS;
}

export function classifyAttachmentCategory(
    mimeType: string,
    fileName: string,
): DocumentAttachmentCategory {
    const ext = getFileExtensionLower(fileName);
    const spec = ALLOWED_ATTACHMENT_EXTENSIONS[ext];
    if (spec) return spec.category;

    const mime = mimeType.toLowerCase().trim();
    if (mime === "application/pdf") return "pdf";
    if (
        mime.includes("wordprocessingml") ||
        mime === "application/msword" ||
        mime === "application/rtf" ||
        mime === "application/vnd.oasis.opendocument.text"
    ) return "word";
    if (
        mime.includes("spreadsheetml") ||
        mime === "application/vnd.ms-excel" ||
        mime === "text/csv" ||
        mime === "application/vnd.oasis.opendocument.spreadsheet"
    ) return "excel";
    if (
        mime.includes("presentationml") ||
        mime === "application/vnd.ms-powerpoint" ||
        mime === "application/vnd.oasis.opendocument.presentation"
    ) return "ppt";
    if (
        mime === "application/zip" ||
        mime === "application/gzip" ||
        mime === "application/x-tar" ||
        mime.includes("7z") ||
        mime.includes("rar")
    ) return "archive";
    if (
        mime.startsWith("text/") ||
        mime === "application/json" ||
        mime.includes("yaml") ||
        mime.includes("xml")
    ) return "text";
    return "generic";
}

export function attachmentCategoryLabel(
    category: DocumentAttachmentCategory,
    fileName: string,
): string {
    const ext = getFileExtensionLower(fileName);
    if (ext) return ext.slice(1).toUpperCase();
    switch (category) {
        case "pdf":
            return "PDF";
        case "word":
            return "DOC";
        case "excel":
            return "XLS";
        case "ppt":
            return "PPT";
        case "archive":
            return "ZIP";
        case "text":
            return "TXT";
        default:
            return "FILE";
    }
}

export function isInlinePreviewableMime(mimeType: string): boolean {
    return INLINE_PREVIEW_DIALOG_MIME_TYPES.has(mimeType.toLowerCase().trim());
}

export function isHttpInlineDispositionAllowed(mimeType: string): boolean {
    return HTTP_INLINE_DISPOSITION_MIME_TYPES.has(
        mimeType.toLowerCase().trim(),
    );
}

export function formatAssetBytes(bytes: number): string {
    if (!Number.isFinite(bytes) || bytes < 0) return "0 B";
    if (bytes < 1024) return `${Math.round(bytes)} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    if (bytes < 1024 * 1024 * 1024) {
        return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
    }
    return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

export function escapeMarkdownLinkLabel(label: string): string {
    return label
        .replaceAll("\\", "\\\\")
        .replaceAll("[", "\\[")
        .replaceAll("]", "\\]")
        .replaceAll("\r", " ")
        .replaceAll("\n", " ");
}

export function buildAttachmentMarkdown(
    assetId: string,
    displayName: string,
): string {
    const safeLabel = escapeMarkdownLinkLabel(displayName.trim() || "未命名附件");
    return `[${safeLabel}](asset://${assetId} "attachment")`;
}
