import { test } from "vitest";
import { assertEquals } from "@std/assert";
import type { DocumentAssetDto } from "@shared/documents.ts";
import { makeDocumentDto } from "../../testing/helpers.ts";
import {
    DOCUMENT_LRU_MAX_ENTRIES,
    DocumentLruCache,
} from "./document-cache.ts";

function makeAsset(documentId: string, assetId: string): DocumentAssetDto {
    return {
        assetId,
        documentId,
        kind: "file",
        originalName: `${assetId}.txt`,
        mimeType: "text/plain",
        byteSize: 12,
        sha256: `sha-${assetId}`,
        createdAt: 1000,
    };
}

test("DocumentLruCache: enforces 20-doc capacity and promotes on read", () => {
    const cache = new DocumentLruCache(DOCUMENT_LRU_MAX_ENTRIES);
    for (let i = 1; i <= DOCUMENT_LRU_MAX_ENTRIES; i++) {
        cache.setDocument("u1", makeDocumentDto({ id: `doc-${i}`, title: `T${i}` }));
    }
    assertEquals(cache.size("u1"), 20);

    // Promote doc-1 so doc-2 becomes the least recently used entry.
    assertEquals(cache.getDocument("u1", "doc-1")?.title, "T1");
    cache.setDocument("u1", makeDocumentDto({ id: "doc-21", title: "T21" }));

    assertEquals(cache.size("u1"), 20);
    assertEquals(cache.getDocument("u1", "doc-2"), undefined);
    assertEquals(cache.getDocument("u1", "doc-1")?.title, "T1");
    assertEquals(cache.getDocument("u1", "doc-21")?.title, "T21");
});

test("DocumentLruCache: caches attachments alongside documents and clears on account switch", () => {
    const cache = new DocumentLruCache(20);
    const asset1 = makeAsset("doc-1", "a1");
    const asset2 = makeAsset("doc-1", "a2");

    cache.setDocument("u1", makeDocumentDto({ id: "doc-1", title: "Doc 1" }));
    cache.setAttachments("u1", "doc-1", [asset1]);
    cache.upsertAttachment("u1", "doc-1", asset2);
    assertEquals(
        cache.getAttachments("u1", "doc-1")?.map((a) => a.assetId),
        ["a2", "a1"],
    );

    cache.removeAttachment("u1", "doc-1", "a1");
    assertEquals(
        cache.getAttachments("u1", "doc-1")?.map((a) => a.assetId),
        ["a2"],
    );

    // Accessing or writing under another user clears the previous user's cache completely.
    assertEquals(cache.getDocument("u2", "doc-1"), undefined);
    assertEquals(cache.size("u1"), 0);
    assertEquals(cache.size(), 0);

    cache.setDocument("u2", makeDocumentDto({ id: "doc-2", title: "Doc 2" }));
    cache.deleteDocument("u2", "doc-2");
    assertEquals(cache.size("u2"), 0);

    cache.setDocument("u2", makeDocumentDto({ id: "doc-3", title: "Doc 3" }));
    cache.clearUser("u2");
    assertEquals(cache.size("u2"), 0);
});

test("DocumentLruCache: never caches locked documents and evicts existing plaintext entries", () => {
    const cache = new DocumentLruCache(20);
    cache.setDocument("u1", makeDocumentDto({ id: "secret-1", title: "Secret", body: "plaintext" }));
    assertEquals(cache.getDocument("u1", "secret-1")?.body, "plaintext");

    // Once locked, caching must evict the old plaintext entry and ignore the new one.
    cache.setDocument(
        "u1",
        makeDocumentDto({
            id: "secret-1",
            title: "Secret",
            body: "plaintext",
            isLocked: true,
            locked: false,
        }),
    );
    assertEquals(cache.getDocument("u1", "secret-1"), undefined);

    cache.setDocument(
        "u1",
        makeDocumentDto({
            id: "secret-2",
            title: "Secret 2",
            body: "",
            isLocked: true,
            locked: true,
        }),
    );
    assertEquals(cache.getDocument("u1", "secret-2"), undefined);
});
