import {
    DOCUMENT_BODY_MAX_LENGTH,
    DOCUMENT_JSON_MAX_BYTES,
} from "./documents.ts";

export function documentBodyIssue(body: string): string | null {
    return body.length > DOCUMENT_BODY_MAX_LENGTH
        ? `正文超过 ${DOCUMENT_BODY_MAX_LENGTH} 个字符，请精简后重试`
        : null;
}

export function documentJsonIssue(serialized: string): string | null {
    // UTF-8 uses at most three bytes per UTF-16 code unit, including replacement characters.
    if (serialized.length * 3 <= DOCUMENT_JSON_MAX_BYTES) return null;
    return serialized.length > DOCUMENT_JSON_MAX_BYTES ||
        new TextEncoder().encode(serialized).byteLength >
            DOCUMENT_JSON_MAX_BYTES
        ? "文档请求超过 8 MB，请精简后重试"
        : null;
}

export function documentWriteIssue<T extends { body?: string }>(
    input: T,
): string | null {
    return (
        documentBodyIssue(input.body ?? "") ??
        documentJsonIssue(JSON.stringify(input))
    );
}
