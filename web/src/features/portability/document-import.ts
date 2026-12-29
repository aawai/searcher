import type {
    DocumentImportOptions,
    DocumentImportPreview,
} from "@shared/document-import.ts";
import { api, ApiError, json } from "../../lib/api.ts";
import { getLocal, mutateLocal } from "../../lib/local.ts";
import { readDocumentReceipt } from "../documents/document-operations.ts";
import {
    captureDocumentWrite,
    READ_ONLY_MESSAGE,
    runDocumentWrite,
} from "../documents/document-readonly.ts";
import {
    documentDraftEpoch,
    isDocumentDirty,
} from "../documents/local-drafts.ts";

export const endpoint = "/api/portability/documents";
export const batchKey = (userId: string) => `document-import:${userId}:`;

export interface Batch {
    batchId: string;
    paths: string[];
    previewId?: string;
    requestId?: string;
    previousPreviewId?: string;
}

// A preview reservation and its eventual submission are distinct IDB revisions.
export async function replaceBatch(userId: string, expected: Batch, next?: Batch) {
    let replaced = false;
    await mutateLocal<Batch>(batchKey(userId) + expected.batchId, (current) => {
        if (current?.previewId !== expected.previewId ||
            current?.requestId !== expected.requestId)
            return { value: current };
        replaced = true;
        return { value: next };
    });
    if (!replaced && next)
        throw new Error("本机批次已变化，请重新打开迁入窗口核对批次。");
}

export async function previewFiles(
    userId: string,
    files: File[],
    options: DocumentImportOptions,
    signal: AbortSignal,
) {
    const form = new FormData();
    for (const file of files) {
        form.append("file", file);
        const path = file.webkitRelativePath;
        form.append(
            "path",
            path ? path.slice(path.indexOf("/") + 1) : file.name,
        );
    }
    form.append("options", JSON.stringify(options));
    return await api<DocumentImportPreview>(`${endpoint}/preview`, {
        method: "POST",
        body: form,
        signal,
        expectedUserId: userId,
    });
}

// Never persist source files, document content, or an executable confirmation.
export function freezeImport(userId: string, preview: DocumentImportPreview) {
    const targets = preview.items
        .filter(
            (item) => item.status === "ready" && item.action === "overwrite",
        )
        .map(({ targetId: id }) => ({
            id,
            writable: captureDocumentWrite(userId, id),
            epoch: documentDraftEpoch(userId, id),
            dirty: isDocumentDirty(userId, id),
        }));
    return async (
        batch: Batch,
        signal: AbortSignal,
        isCurrent: () => boolean,
        onSaved: (saved: Batch) => void,
        onSend: () => void,
    ) => {
        signal.throwIfAborted();
        try {
            const saved = {
                batchId: batch.batchId,
                paths: batch.paths,
                previewId: preview.previewId,
            };
            await replaceBatch(userId, batch, saved);
            onSaved(saved);
        } catch {
            throw new Error(
                "无法在本机保存批次，尚未迁入。请检查本机存储或重新打开窗口核对批次。",
            );
        }
        for (const { id } of targets) {
            if (await getLocal(`text:document:draft:${userId}:${id}`)) {
                throw new Error("目标文档有本机草稿，请先处理草稿或改为另存。");
            }
        }
        signal.throwIfAborted();
        if (!isCurrent()) throw new Error("登录状态已变化");
        for (const { id, writable, epoch, dirty } of targets) {
            if (!writable()) throw new Error(READ_ONLY_MESSAGE);
            if (
                dirty ||
                isDocumentDirty(userId, id) ||
                epoch !== documentDraftEpoch(userId, id)
            ) {
                throw new Error("目标文档在本机有改动，请保存后重新预览。");
            }
        }
        // Register this single request with every affected document's write gate.
        onSend();
        const request = api<DocumentImportPreview>(`${endpoint}/import`, {
            ...json("POST", {
                batchId: preview.batchId,
                previewId: preview.previewId,
            }),
            signal,
            expectedUserId: userId,
        });
        for (const { id } of targets)
            void runDocumentWrite(userId, id, () => request);
        return await request;
    };
}

export async function recoverBatch(
    userId: string,
    batch: Batch,
    signal: AbortSignal,
) {
    try {
        const preview = await api<DocumentImportPreview>(
            `${endpoint}/${encodeURIComponent(batch.batchId)}`,
            {
                signal,
                cache: "no-store",
                expectedUserId: userId,
            },
        );
        return { preview };
    } catch (error) {
        if (!(error instanceof ApiError && error.code === 404)) throw error;
    }
    const receipts: string[] = [];
    const versions = new Map<string, number>();
    const unavailable = new Set<string>();
    const encoder = new TextEncoder();
    for (const path of batch.paths) {
        const digest = await crypto.subtle.digest(
            "SHA-256",
            encoder.encode(path),
        );
        const hash = Array.from(new Uint8Array(digest), (byte) =>
            byte.toString(16).padStart(2, "0"),
        ).join("");
        signal.throwIfAborted();
        try {
            const receipt = await readDocumentReceipt(
                userId,
                "import",
                `${batch.batchId}.${hash}`,
                (url, init) =>
                    api(url, { ...init, signal, expectedUserId: userId }),
            );
            if (receipt) versions.set(receipt.documentId, receipt.version);
            receipts.push(
                receipt
                    ? `${path}：已迁入 ${receipt.documentId} · 版本 ${receipt.version}`
                    : `${path}：无迁入记录`,
            );
        } catch (error) {
            if (!(
                error instanceof ApiError &&
                (error.code === 404 || error.code === 423)
            ))
                throw error;
            unavailable.add(path);
            receipts.push(`${path}：无法核实，目标不可访问。不会重新迁入。`);
        }
    }
    return { receipts, unavailable, versions };
}
