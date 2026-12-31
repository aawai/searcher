import type {
    DocumentAssetDto,
    DocumentAssetKind,
    DocumentAssetListDto,
} from "@shared/documents.ts";
import { api } from "../../lib/api.ts";
import { registerDocumentSessionCache } from "./document-session-caches.ts";

const cacheByDoc = new Map<string, Map<string, DocumentAssetDto>>();
const listSeqByKey = new Map<string, number>();
const mutationLogByDoc = new Map<
    string,
    Map<string, { seq: number; item: DocumentAssetDto | null }>
>();
const cacheState = {
    clearGen: 0,
    mutationSeq: 0,
};
const listeners = new Set<(documentId: string) => void>();

function assertCurrentCache(generation: number): void {
    if (generation !== cacheState.clearGen) {
        throw new DOMException("授权状态已变化，请重新打开文档", "AbortError");
    }
}

function recordMutation(
    documentId: string,
    assetId: string,
    item: DocumentAssetDto | null,
): void {
    const seq = ++cacheState.mutationSeq;
    let log = mutationLogByDoc.get(documentId);
    if (!log) {
        log = new Map();
        mutationLogByDoc.set(documentId, log);
    }
    log.set(assetId, { seq, item });
}

export function clearDocumentAssetCache(): void {
    cacheState.clearGen++;
    const docIds = Array.from(cacheByDoc.keys());
    cacheByDoc.clear();
    listSeqByKey.clear();
    mutationLogByDoc.clear();
    for (const docId of docIds) notify(docId);
}

registerDocumentSessionCache("assets", clearDocumentAssetCache);

function notify(documentId: string): void {
    for (const listener of listeners) {
        listener(documentId);
    }
}

export function subscribeDocumentAssetCache(
    listener: (documentId: string) => void,
): () => void {
    listeners.add(listener);
    return () => {
        listeners.delete(listener);
    };
}

export function getCachedDocumentAsset(
    documentId: string,
    assetId: string,
): DocumentAssetDto | undefined {
    return cacheByDoc.get(documentId)?.get(assetId);
}

export function getCachedDocumentAssets(
    documentId: string,
): DocumentAssetDto[] {
    const map = cacheByDoc.get(documentId);
    if (!map) return [];
    return Array.from(map.values());
}

export function setCachedDocumentAsset(asset: DocumentAssetDto): void {
    let map = cacheByDoc.get(asset.documentId);
    if (!map) {
        map = new Map();
        cacheByDoc.set(asset.documentId, map);
    }
    map.set(asset.assetId, asset);
    recordMutation(asset.documentId, asset.assetId, asset);
    notify(asset.documentId);
}

export function replaceCachedDocumentAssets(
    documentId: string,
    items: DocumentAssetDto[],
    kind?: DocumentAssetKind,
    sinceMutationSeq?: number,
): void {
    let map = cacheByDoc.get(documentId);
    if (!map) {
        map = new Map();
        cacheByDoc.set(documentId, map);
    }
    if (kind) {
        for (const [id, existing] of map) {
            if (existing.kind === kind) map.delete(id);
        }
    } else {
        map.clear();
    }
    for (const item of items) {
        map.set(item.assetId, item);
    }
    if (sinceMutationSeq !== undefined) {
        const log = mutationLogByDoc.get(documentId);
        if (log) {
            for (const [assetId, entry] of log) {
                if (entry.seq <= sinceMutationSeq) continue;
                if (entry.item === null) {
                    map.delete(assetId);
                } else if (!kind || entry.item.kind === kind) {
                    map.set(assetId, entry.item);
                }
            }
        }
    }
    notify(documentId);
}

export function removeCachedDocumentAsset(
    documentId: string,
    assetId: string,
): void {
    recordMutation(documentId, assetId, null);
    const map = cacheByDoc.get(documentId);
    if (!map) return;
    if (map.delete(assetId)) {
        notify(documentId);
    }
}

export function buildDocumentAssetUrl(
    documentId: string,
    assetId: string,
    options?: { inline?: boolean },
): string {
    const base = `/api/documents/${encodeURIComponent(documentId)}/assets/${
        encodeURIComponent(assetId)
    }`;
    return options?.inline ? `${base}?disposition=inline` : base;
}

export function triggerDocumentAssetDownload(
    documentId: string,
    assetId: string,
    fileName?: string,
): void {
    if (typeof document === "undefined" || !documentId || !assetId) return;
    const url = buildDocumentAssetUrl(documentId, assetId);
    const link = document.createElement("a");
    link.href = url;
    if (fileName) link.download = fileName;
    link.rel = "noopener";
    link.style.display = "none";
    document.body.appendChild(link);
    link.click();
    link.remove();
}

export async function listDocumentAssets(
    documentId: string,
    kind?: DocumentAssetKind,
    expectedUserId?: string,
): Promise<DocumentAssetDto[]> {
    const key = `${documentId}:${kind ?? "all"}`;
    const seq = (listSeqByKey.get(key) ?? 0) + 1;
    listSeqByKey.set(key, seq);
    const clearGen = cacheState.clearGen;
    const startMutationSeq = cacheState.mutationSeq;
    const qs = kind ? `?kind=${encodeURIComponent(kind)}` : "";
    const result = await api<DocumentAssetListDto>(
        `/api/documents/${encodeURIComponent(documentId)}/assets${qs}`,
        { expectedUserId },
    );
    assertCurrentCache(clearGen);
    if (listSeqByKey.get(key) !== seq) return result.items;
    replaceCachedDocumentAssets(
        documentId,
        result.items,
        kind,
        startMutationSeq,
    );
    if (startMutationSeq !== cacheState.mutationSeq) {
        const current = getCachedDocumentAssets(documentId);
        return kind ? current.filter((item) => item.kind === kind) : current;
    }
    return result.items;
}

export async function uploadDocumentAsset(
    documentId: string,
    file: File,
    kind?: DocumentAssetKind,
    options?: { expectedUserId: string; onStaleUpload: (assetId: string) => void },
): Promise<DocumentAssetDto> {
    const clearGen = cacheState.clearGen;
    const formData = new FormData();
    formData.append("file", file);
    if (kind) formData.append("kind", kind);
    const result = await api<DocumentAssetDto>(
        `/api/documents/${encodeURIComponent(documentId)}/assets`,
        { method: "POST", body: formData, expectedUserId: options?.expectedUserId },
    );
    if (clearGen !== cacheState.clearGen) options?.onStaleUpload(result.assetId);
    assertCurrentCache(clearGen);
    setCachedDocumentAsset(result);
    return result;
}

export async function deleteDocumentAsset(
    documentId: string,
    assetId: string,
    expectedUserId?: string,
): Promise<{ retained: boolean }> {
    const clearGen = cacheState.clearGen;
    const result = await api<{ retained: boolean }>(
        `/api/documents/${encodeURIComponent(documentId)}/assets/${
            encodeURIComponent(assetId)
        }`,
        { method: "DELETE", expectedUserId },
    );
    assertCurrentCache(clearGen);
    removeCachedDocumentAsset(documentId, assetId);
    return result;
}
