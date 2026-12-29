import { test } from "vitest";
import { assertEquals, assertRejects } from "@std/assert";
import { okEnvelopeResponse, withMockFetch } from "../../testing/helpers.ts";
import {
    clearDocumentAssetCache,
    deleteDocumentAsset,
    getCachedDocumentAssets,
    listDocumentAssets,
    uploadDocumentAsset,
} from "./document-attachments-api.ts";

const item = {
    documentId: "private",
    assetId: "receipt",
    kind: "file",
    originalName: "receipt.txt",
    byteSize: 4,
    mimeType: "text/plain",
    sha256: "hash",
    createdAt: 1,
};

test("attachments: a late private list or upload cannot repopulate metadata after relock", async () => {
    const list = Promise.withResolvers<Response>();
    const upload = Promise.withResolvers<Response>();
    await withMockFetch(
        (_path, init) =>
            init?.method === "POST" ? upload.promise : list.promise,
        async () => {
            const listing = listDocumentAssets(item.documentId, "file");
            const uploading = uploadDocumentAsset(
                item.documentId,
                new File(["data"], item.originalName),
                "file",
            );
            clearDocumentAssetCache();
            list.resolve(okEnvelopeResponse({ items: [item] }));
            upload.resolve(okEnvelopeResponse(item));
            await Promise.all([
                assertRejects(() => listing, DOMException),
                assertRejects(() => uploading, DOMException),
            ]);
            assertEquals(getCachedDocumentAssets(item.documentId), []);
        },
    );
});

test("attachments: a stale list cannot restore a successfully detached item in the panel", async () => {
    const list = Promise.withResolvers<Response>();
    try {
        await withMockFetch(
            (_path, init) =>
                init?.method === "DELETE"
                    ? Promise.resolve(okEnvelopeResponse({ retained: true }))
                    : list.promise,
            async () => {
                const listing = listDocumentAssets(item.documentId, "file");
                const result = await deleteDocumentAsset(
                    item.documentId,
                    item.assetId,
                );
                assertEquals(result.retained, true);
                list.resolve(okEnvelopeResponse({ items: [item] }));
                assertEquals(await listing, []);
                assertEquals(getCachedDocumentAssets(item.documentId), []);
            },
        );
    } finally {
        clearDocumentAssetCache();
    }
});
