import {
    SOURCE_LIMITS as limits,
    type SourceImport,
    type SourceSelection,
} from "@shared/ai/sources.ts";
import {
    isParseableDocumentFile,
    parseDocumentBytesToMarkdown,
} from "../../lib/document-parser.ts";
import { api, json } from "../../lib/api.ts";
import { decodeUtf8TextBytes } from "./attachment-utils.ts";

export async function parseSourceFile(file: File) {
    if (!file.size) throw new Error("文件为空");
    if (file.size > limits.file) throw new Error("单文件不能超过 16 MiB");
    const bytes = new Uint8Array(await file.arrayBuffer());
    // The worker may transfer and detach the buffer, so fingerprint before parsing.
    const fingerprint = globalThis.crypto?.subtle
        ? Array.from(
              new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)),
              (n) => n.toString(16).padStart(2, "0"),
          ).join("")
        : undefined;
    const text = isParseableDocumentFile(file)
        ? await parseDocumentBytesToMarkdown(bytes, file.name)
        : decodeUtf8TextBytes(bytes, file.name);
    if (!text.trim())
        throw new Error(
            "未提取到文字。扫描件请先识别文字，或改用可选中文字的文件。",
        );
    if (text.length > limits.characters)
        throw new Error("提取文字超过 200 万字，请拆分文件");
    return { text, fingerprint };
}
export async function sendSource(
    path: string,
    input: SourceImport,
    file?: File,
    signal?: AbortSignal,
) {
    const form = file ? new FormData() : null;
    if (form && file) {
        form.set("file", file);
        form.set("input", JSON.stringify(input));
    }
    return api<SourceSelection & { taskId?: string }>(
        path + (form ? "/upload" : ""),
        {
            ...(form ? { method: "POST", body: form } : json("POST", input)),
            signal,
        },
    );
}
