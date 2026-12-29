import { test } from "vitest";
import { assert, assertEquals, assertObjectMatch } from "@std/assert";
import {
    DOCUMENT_ASSET_MAX_BYTES,
    DOCUMENT_BODY_MAX_LENGTH,
    DOCUMENT_JSON_MAX_BYTES,
    type DocumentAssetDto,
    type DocumentDto,
    getNotebookPath,
    type DocumentNotebookDto,
    type DocumentPageDto,
    type DocumentSettingsDto,
    type DocumentSnippetLangsDto,
    type DocumentTasksSummaryDto,
    type DocumentVersionDto,
    type HomeOrderDto,
} from "../../shared/documents.ts";
import {
    createTestClock,
    expectEnvelope,
    PNG_HEADER,
} from "../../testing/helpers.ts";
import { type DocsHttpEnv, openDocsHttp } from "./test-helpers.ts";

function createHomeNote(
    env: DocsHttpEnv,
    body: string,
    owner: 0 | 1 = 0,
): Promise<DocumentDto> {
    return env.createDoc({ body, isHomeFixed: true }, owner);
}

test("Documents HTTP: title/body boundaries and exact 8 MiB create/update intake remain isolated", async () => {
    await using env = await openDocsHttp();
    const body = "x".repeat(DOCUMENT_BODY_MAX_LENGTH);
    const doc = await env.createDoc({ title: "t".repeat(200), body });
    assertEquals(doc.body, body);
    assertEquals(doc.title?.length, 200);

    for (const input of [{ title: "t".repeat(201) }, { body: body + "x" }]) {
        assertEquals(await env.status("/api/documents", "POST", input), 400);
        assertEquals(
            await env.status(`/api/documents/${doc.id}`, "PATCH", {
                version: doc.version,
                ...input,
            }),
            400,
        );
    }
    assertEquals(
        await env.status(`/api/documents/${doc.id}`, "PATCH", {
            body: "missing version",
        }),
        400,
    );

    const jsonHeaders = { "content-type": "application/json" };
    for (
        const [path, method, serialized] of [
            [
                "/api/documents",
                "POST",
                JSON.stringify({ body: "large request" }),
            ],
            [
                `/api/documents/${doc.id}`,
                "PATCH",
                JSON.stringify({
                    version: doc.version,
                    body: "patch boundary",
                }),
            ],
        ] as const
    ) {
        const padded = serialized +
            " ".repeat(DOCUMENT_JSON_MAX_BYTES - serialized.length);
        assertEquals(
            (await env.req(path, method, padded, 0, jsonHeaders)).status,
            200,
        );
        assertEquals(
            (await env.req(path, method, padded + " ", 0, jsonHeaders)).status,
            413,
        );
    }
    assertEquals(
        await env.status(`/api/documents/${doc.id}/settings`, "PUT", {
            extra: "x".repeat(70_000),
        }),
        413,
    );
});

test("Documents HTTP: uncategorized scope paginates only the owner's active unfiled documents", async () => {
    await using env = await openDocsHttp();
    const path = "/api/documents?scope=uncategorized";
    assertEquals(await env.ok<DocumentPageDto>(path), {
        items: [],
        nextCursor: null,
    });

    const notebook = await env.createNb("Filed");
    await env.createDoc({ notebookId: notebook.id });
    const first = await env.createDoc({ title: "first" });
    const second = await env.createDoc({ title: "second" });
    const deleted = await env.createDoc({ title: "deleted" });
    assertEquals((await env.deleteDoc(deleted)).status, 200);
    const other = await env.createDoc({ title: "other" }, 1);

    const page1 = await env.ok<DocumentPageDto>(`${path}&limit=1`);
    assert(page1.nextCursor);
    const cursor = encodeURIComponent(page1.nextCursor);
    const page2 = await env.ok<DocumentPageDto>(
        `${path}&limit=1&cursor=${cursor}`,
    );
    assertEquals(
        [...page1.items, ...page2.items].map((i) => i.id).sort(),
        [first.id, second.id].sort(),
    );
    assertEquals(page2.nextCursor, null);
    assertEquals(await env.listIds(path, 1), [other.id]);
    assertEquals(
        await env.status(`${path}&cursor=${cursor}`, "GET", undefined, 1),
        400,
    );
    assertEquals(
        await env.status(`/api/documents?scope=recent&cursor=${cursor}`),
        400,
    );
});

test("Documents HTTP: notebook library/search, conflict current document and trash restoration are owner-isolated", async () => {
    await using env = await openDocsHttp();
    assertEquals((await env.anon("/api/documents")).status, 401);
    const root = await env.createNb("Root");
    const child = await env.createNb("Child", root.id);
    assertEquals(
        await env.status("/api/document-notebooks", "POST", {
            name: "Too deep",
            parentId: child.id,
        }),
        400,
    );
    assertEquals(
        await env.status(`/api/document-notebooks/${root.id}/move`, "POST", {
            parentId: child.id,
            sourcePath: getNotebookPath([root], root.id),
            targetPath: getNotebookPath([root, child], child.id),
        }),
        400,
    );

    const doc = await env.createDoc({
        title: "Original",
        body: "**crossnotebook** ordinary",
        notebookId: child.id,
    });
    const revisionPath = `/api/documents/${doc.id}/revision`;
    assertEquals(await env.ok(revisionPath), {
        id: doc.id, version: doc.version, positionRevision: doc.positionRevision,
    });
    assertEquals(await env.status(revisionPath, "GET", undefined, 1), 404);
    assertEquals(
        await env.status(`/api/documents/${doc.id}`, "GET", undefined, 1),
        404,
    );
    assertEquals(
        await env.status("/api/documents", "POST", { notebookId: child.id }, 1),
        404,
    );

    const current = await env.patchDoc(doc.id, {
        version: doc.version,
        body: "crossnotebook updated",
        origin: "manual",
    });
    const conflict = await expectEnvelope<{ currentDocument: DocumentDto }>(
        await env.req(`/api/documents/${doc.id}`, "PATCH", {
            version: doc.version,
            body: "stale",
        }),
        409,
    );
    assertEquals(conflict.data?.currentDocument, current);

    const searched = await env.ok<DocumentPageDto>(
        "/api/documents/search?q=crossnotebook&limit=1",
    );
    assertEquals(searched.items.map((i) => i.id), [doc.id]);
    assert(!("body" in searched.items[0]));
    assert(!searched.items[0].snippet.includes("<b>"));

    const listed = await env.ok<DocumentPageDto>(
        `/api/documents?scope=notebook&notebookId=${child.id}`,
    );
    assertEquals(listed.items.map((i) => i.id), [doc.id]);
    assert(!("body" in listed.items[0]));
    assertEquals(await env.status("/api/documents?limit=101"), 400);
    assertEquals(
        await env.ok<DocumentPageDto>("/api/documents/search?q=%20"),
        { items: [], nextCursor: null },
    );

    assertEquals(
        await env.status(
            `/api/documents/${doc.id}/versions/1junk/restore`,
            "POST",
            { version: current.version },
        ),
        400,
    );
    const preview = await env.ok<{ fingerprint: string }>(
        `/api/documents/${doc.id}/versions/1/preview`,
        "POST",
        { version: current.version },
    );
    const restoredVersion = await env.ok<DocumentDto>(
        `/api/documents/${doc.id}/versions/1/restore`,
        "POST",
        { version: current.version, fingerprint: preview.fingerprint },
    );
    assertEquals(restoredVersion.body, doc.body);
    assert(restoredVersion.version > current.version);
    const versions = await env.ok<DocumentVersionDto[]>(
        `/api/documents/${doc.id}/versions`,
    );
    assert(versions.some((v) => v.reason === "restore"));
    const verifyUrl = `/api/documents/${doc.id}/versions/${restoredVersion.version}/writing`;
    assertEquals(await env.status(verifyUrl, "GET", undefined, 1), 404);
    assert((await env.ok<{ current: boolean }>(verifyUrl)).current);
    assertEquals(await env.ok(`/api/documents/${doc.id}/versions/1/writing`), {
        current: false,
    });

    assertEquals(await env.status(`/api/documents/${doc.id}`, "DELETE"), 400);
    assertEquals(
        await env.status(
            `/api/documents/${doc.id}?version=${current.version}`,
            "DELETE",
        ),
        409,
    );
    assertEquals((await env.deleteDoc(restoredVersion)).status, 200);
    assertEquals(await env.status(revisionPath), 404);
    assertEquals(await env.status(`/api/documents/${doc.id}`), 404);
    assertEquals(
        await env.status(`/api/documents/${doc.id}`, "PATCH", {
            version: restoredVersion.version,
            body: "deleted",
        }),
        404,
    );
    assertEquals(
        await env.listIds("/api/documents/search?q=crossnotebook"),
        [],
    );
    assertEquals(await env.listIds("/api/documents/trash"), [doc.id]);

    assertEquals(
        await env.status(`/api/document-notebooks/${root.id}`, "DELETE"),
        200,
    );
    assertEquals(
        (await env.ok<DocumentNotebookDto[]>("/api/document-notebooks"))[0]
            .parentId,
        null,
    );
    assertEquals(
        await env.status(`/api/document-notebooks/${child.id}`, "DELETE"),
        200,
    );
    const restored = await env.ok<DocumentDto>(
        `/api/documents/${doc.id}/restore`,
        "POST",
    );
    assertEquals(restored.notebookId, null);
    assertEquals(
        await env.status(`/api/documents/${doc.id}/permanent`, "DELETE"),
        200,
    );
    assertEquals(await env.status(`/api/documents/${doc.id}`), 404);
});

test("Documents HTTP: review fingerprints reject attachment changes at the same version and missing target bytes", async () => {
    await using env = await openDocsHttp();
    const doc = await env.createDoc({ body: "before" });
    const path = `/api/documents/${doc.id}`;
    const versions = path + "/versions/" + doc.version;
    assertEquals(
        await env.status(versions + "/editing", "GET", undefined, 1),
        404,
    );
    const ai = await env.ok<{ fingerprint: string }>(versions + "/writing");
    const form = new FormData();
    form.set(
        "file",
        new File([PNG_HEADER], "bound.png", { type: "image/png" }),
    );
    const image = await env.ok<DocumentAssetDto>(
        path + "/assets",
        "POST",
        form,
    );
    const change = {
        version: doc.version,
        body: "reviewed",
        reviewFingerprint: ai.fingerprint,
    };
    assertEquals(await env.status(path, "PATCH", change), 409);
    assertEquals((await env.ok<DocumentDto>(path)).body, "before");
    const edited = await env.ok<{ fingerprint: string }>(versions + "/editing");
    assert(edited.fingerprint !== ai.fingerprint);
    assertEquals(
        await env.status(path, "PATCH", {
            ...change,
            reviewFingerprint: edited.fingerprint,
            body: "![missing](asset://not-here)",
        }),
        400,
    );
    assertEquals((await env.ok<DocumentDto>(path)).version, doc.version);
    const body = `![bound](asset://${image.assetId})`;
    const updated = await env.ok<DocumentDto>(path, "PATCH", {
        ...change,
        body,
        reviewFingerprint: edited.fingerprint,
    });
    assertEquals(updated.body, body);
    assertEquals(updated.version, doc.version + 1);
});

test("Documents HTTP: assets bind owner/document, deny referenced deletion and settings expose no presentation state", async () => {
    await using env = await openDocsHttp();
    const doc = await env.createDoc();
    const other = await env.createDoc();
    const uploadForm = (bytes: Uint8Array<ArrayBuffer>, name: string) => {
        const form = new FormData();
        form.set("file", new File([bytes], name, { type: "image/png" }));
        return form;
    };

    const uploaded = await env.ok<DocumentAssetDto>(
        `/api/documents/${doc.id}/assets`,
        "POST",
        uploadForm(PNG_HEADER, "test.png"),
    );
    assert(!("storageRef" in uploaded));

    const assetPath = `/api/documents/${doc.id}/assets/${uploaded.assetId}`;
    const fetched = await env.req(assetPath);
    assertEquals(fetched.status, 200);
    assertEquals(fetched.headers.get("cache-control"), "private, no-cache");
    const etag = fetched.headers.get("etag");
    assert(etag && etag.startsWith('"') && etag.endsWith('"'));
    assertEquals(new Uint8Array(await fetched.arrayBuffer()), PNG_HEADER);

    const notModified = await env.req(assetPath, "GET", undefined, 0, {
        "if-none-match": etag,
    });
    assertEquals(notModified.status, 304);
    assertEquals(notModified.headers.get("cache-control"), "private, no-cache");
    assertEquals(notModified.headers.get("etag"), etag);
    assertEquals((await notModified.arrayBuffer()).byteLength, 0);

    assertEquals((await env.anon(assetPath)).status, 401);
    assertEquals(await env.status(assetPath, "GET", undefined, 1), 404);
    assertEquals(
        (await env.req(assetPath, "GET", undefined, 1, {
            "if-none-match": etag,
        })).status,
        404,
    );
    assertEquals(
        await env.status(
            `/api/documents/${other.id}/assets/${uploaded.assetId}`,
        ),
        404,
    );

    const updated = await env.patchDoc(doc.id, {
        version: doc.version,
        body: `![image](asset://${uploaded.assetId})`,
    });
    assertEquals(await env.status(assetPath, "DELETE"), 400);
    await env.patchDoc(doc.id, {
        version: updated.version,
        body: "unreferenced",
    });
    assertEquals(await env.status(assetPath, "DELETE"), 200);
    assertEquals(await env.status(assetPath), 404);
    assertEquals(
        (await env.req(assetPath, "GET", undefined, 0, {
            "if-none-match": etag,
        })).status,
        404,
    );

    const oversized = new Uint8Array(DOCUMENT_ASSET_MAX_BYTES + 1);
    oversized.set(PNG_HEADER);
    const rejectedStatus = await env.status(
        `/api/documents/${doc.id}/assets`,
        "POST",
        uploadForm(oversized, "oversized.png"),
    );
    assert(rejectedStatus >= 400 && rejectedStatus < 500);

    const settingsPath = `/api/documents/${doc.id}/settings`;
    const settings = await env.ok<DocumentSettingsDto>(settingsPath);
    assertEquals(settings.paperSize, "a4");
    assert(!("preferredView" in settings));

    const input = {
        paperSize: "letter",
        orientation: "landscape",
        marginTopMm: 5,
        marginRightMm: 50,
        marginBottomMm: 5,
        marginLeftMm: 50,
    };
    const saved = await env.ok<DocumentSettingsDto>(settingsPath, "PUT", input);
    assertObjectMatch(saved, { marginRightMm: 50, orientation: "landscape" });
    assertEquals(
        await env.status(settingsPath, "PUT", { ...input, marginTopMm: 4.99 }),
        400,
    );
    assertEquals(await env.status(settingsPath, "GET", undefined, 1), 404);
});

test("Documents HTTP: file attachments enforce safe download headers, inline whitelist, list endpoint, and ownership", async () => {
    await using env = await openDocsHttp();
    const doc = await env.createDoc();

    const pdfBytes = new TextEncoder().encode("%PDF-1.7\n1 0 obj\n<<>>\nendobj\n");
    const zipBytes = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00, 0x00, 0x00]);
    const upload = (bytes: Uint8Array<ArrayBuffer>, name: string, type: string) => {
        const form = new FormData();
        form.set("file", new File([bytes], name, { type }));
        return env.ok<DocumentAssetDto>(`/api/documents/${doc.id}/assets`, "POST", form);
    };

    const pdf = await upload(pdfBytes, "季度复盘.pdf", "application/pdf");
    const zip = await upload(zipBytes, "bundle.zip", "application/zip");
    assertEquals(pdf.kind, "file");
    assertEquals(zip.kind, "file");

    // Default download forces attachment + sandbox CSP + nosniff + RFC 5987 filename
    const pdfDownload = await env.req(`/api/documents/${doc.id}/assets/${pdf.assetId}`);
    assertEquals(pdfDownload.status, 200);
    assertEquals(pdfDownload.headers.get("content-security-policy"), "sandbox");
    assertEquals(pdfDownload.headers.get("x-content-type-options"), "nosniff");
    const cd = pdfDownload.headers.get("content-disposition") ?? "";
    assert(cd.startsWith("attachment;"));
    assert(cd.includes("filename*=UTF-8''"));
    assertEquals(new Uint8Array(await pdfDownload.arrayBuffer()), pdfBytes);

    // Inline allowed for PDF with non-sandbox CSP so Chromium PDF viewer renders
    const pdfInline = await env.req(
        `/api/documents/${doc.id}/assets/${pdf.assetId}?disposition=inline`,
    );
    assertEquals(pdfInline.status, 200);
    assert((pdfInline.headers.get("content-disposition") ?? "").startsWith("inline;"));
    assertEquals(pdfInline.headers.get("content-type"), "application/pdf");
    assertEquals(
        pdfInline.headers.get("content-security-policy"),
        "default-src 'none'; object-src 'self'; frame-ancestors 'self'",
    );
    await pdfInline.arrayBuffer();

    // Inline NOT allowed for ZIP — forced back to attachment with sandbox CSP
    const zipInline = await env.req(
        `/api/documents/${doc.id}/assets/${zip.assetId}?disposition=inline`,
    );
    assertEquals(zipInline.status, 200);
    assert((zipInline.headers.get("content-disposition") ?? "").startsWith("attachment;"));
    assertEquals(zipInline.headers.get("content-type"), "application/octet-stream");
    assertEquals(zipInline.headers.get("content-security-policy"), "sandbox");
    await zipInline.arrayBuffer();

    // List endpoint scoped to owner and filtered by kind
    const listRes = await env.ok<{ items: DocumentAssetDto[] }>(
        `/api/documents/${doc.id}/assets?kind=file`,
    );
    assertEquals(listRes.items.length, 2);
    assertEquals(
        await env.status(`/api/documents/${doc.id}/assets?kind=file`, "GET", undefined, 1),
        404,
    );

    // Attachment link in body blocks deletion
    const patched = await env.patchDoc(doc.id, {
        version: doc.version,
        body: `[季度复盘.pdf](asset://${pdf.assetId} "attachment")`,
    });
    assertEquals(
        await env.status(`/api/documents/${doc.id}/assets/${pdf.assetId}`, "DELETE"),
        400,
    );
    await env.patchDoc(doc.id, { version: patched.version, body: "removed" });
    assertEquals(
        await env.status(`/api/documents/${doc.id}/assets/${pdf.assetId}`, "DELETE"),
        200,
    );
});

test("Documents HTTP: home papers share nullable titles, metadata and account-isolated events", async () => {
    await using env = await openDocsHttp();
    const ownerStream = await env.req("/api/documents/events");
    const otherStream = await env.req(
        "/api/documents/events",
        "GET",
        undefined,
        1,
    );
    const owner = ownerStream.body!.getReader();
    const other = otherStream.body!.getReader();
    const decoder = new TextDecoder();
    const readUntil = async (
        reader: ReadableStreamDefaultReader<Uint8Array>,
        needle: string,
    ) => {
        let chunk = "";
        while (!chunk.includes(needle)) {
            chunk = decoder.decode((await reader.read()).value);
        }
        return chunk;
    };

    try {
        assertEquals(
            ownerStream.headers.get("content-type"),
            "text/event-stream; charset=utf-8",
        );
        assertEquals(
            decoder.decode((await owner.read()).value),
            'event: ready\ndata: {"ok":true}\n\n',
        );
        await other.read();

        const doc = await env.createDoc({
            title: null,
            body: "A single unified note",
            isHomeFixed: true,
            homeSortOrder: 12,
            isFavorite: true,
        });
        assertObjectMatch(doc, {
            title: null,
            displayTitle: "A single unified note",
            isHomeFixed: true,
            homeSortOrder: 12,
            isFavorite: true,
        });
        assertEquals(await env.listIds("/api/documents?scope=home"), [doc.id]);

        const updated = await env.patchDoc(doc.id, {
            version: doc.version,
            body: "Updated across views",
        });
        const event = await readUntil(owner, `"version":${updated.version}`);
        assert(event.startsWith("event: document.updated\n"));
        assert(event.includes(`"documentId":"${doc.id}"`));

        const ownOther = await env.createDoc({ body: "Other account" }, 1);
        await env.patchDoc(
            ownOther.id,
            { version: ownOther.version, body: "Other account updated" },
            1,
        );
        const otherEvent = await readUntil(other, '"version":2');
        assert(otherEvent.includes(`"documentId":"${ownOther.id}"`));
        assert(!otherEvent.includes(doc.id));
    } finally {
        await owner.cancel();
        await other.cancel();
    }
});

test("Documents HTTP: home-order reorders without versioning and pin-to-end appends new pins", async () => {
    const clock = createTestClock(1_000_000);
    await using env = await openDocsHttp(clock.now);

    const first = await createHomeNote(env, "First");
    clock.advance(100);
    const second = await createHomeNote(env, "Second");
    clock.advance(100);
    const unpinned = await env.createDoc({
        body: "Third via pin",
        isHomeFixed: false,
    });
    assertEquals(first.homeSortOrder, 0);
    assertEquals(second.homeSortOrder, 1);
    assertEquals(unpinned.homeSortOrder, 0);

    clock.advance(100);
    const third = await env.patchDoc(unpinned.id, {
        version: unpinned.version,
        isHomeFixed: true,
    });
    assertEquals(third.homeSortOrder, 2);
    assertEquals(await env.listIds("/api/documents?scope=home"), [
        first.id,
        second.id,
        third.id,
    ]);

    clock.advance(500);
    const orderDto = await env.ok<HomeOrderDto>(
        "/api/documents/home-order",
        "PATCH",
        { ids: [third.id, first.id, second.id] },
    );
    assertEquals(orderDto, {
        items: [
            { id: third.id, homeSortOrder: 0 },
            { id: first.id, homeSortOrder: 1 },
            { id: second.id, homeSortOrder: 2 },
        ],
    });
    assertEquals(await env.listIds("/api/documents?scope=home"), [
        third.id,
        first.id,
        second.id,
    ]);

    const afterFirst = await env.ok<DocumentDto>(`/api/documents/${first.id}`);
    assertObjectMatch(afterFirst, {
        version: first.version,
        updatedAt: first.updatedAt,
        homeSortOrder: 1,
    });

    clock.advance(100);
    assertEquals((await createHomeNote(env, "Fourth")).homeSortOrder, 3);
});

test("Documents HTTP: home-order enforces 400/404/409 contracts atomically", async () => {
    await using env = await openDocsHttp();
    const first = await createHomeNote(env, "First");
    const second = await createHomeNote(env, "Second");
    const unpinned = await env.createDoc({
        body: "Unpinned",
        isHomeFixed: false,
    });
    const trashed = await createHomeNote(env, "Trashed");
    assertEquals((await env.deleteDoc(trashed)).status, 200);
    const foreign = await createHomeNote(env, "Foreign", 1);

    const cases: [string[], number][] = [
        [[first.id], 409],
        [[first.id, second.id, unpinned.id], 409],
        [[first.id, unpinned.id], 409],
        [[first.id, second.id, foreign.id], 404],
        [[first.id, second.id, trashed.id], 404],
        [[first.id, second.id, "missing-id"], 404],
        [[], 400],
        [[first.id, first.id], 400],
        [["   "], 400],
        [Array.from({ length: 501 }, (_, i) => `id-${i}`), 400],
    ];
    for (const [ids, expected] of cases) {
        assertEquals(
            await env.status("/api/documents/home-order", "PATCH", { ids }),
            expected,
        );
    }
    assertEquals(await env.listIds("/api/documents?scope=home"), [
        first.id,
        second.id,
    ]);
});

test("Documents HTTP: last opened is owner-isolated, ignores trash and does not edit or emit", async () => {
    const clock = createTestClock(Date.now());
    await using env = await openDocsHttp(clock.now);
    const stream = await env.req("/api/documents/events");
    const reader = stream.body!.getReader();
    try {
        await reader.read();
        const lastOpened = async (owner: 0 | 1 = 0) =>
            (await expectEnvelope<{ id: string } | null>(
                await env.req(
                    "/api/documents/last-opened",
                    "GET",
                    undefined,
                    owner,
                ),
                200,
            )).data;

        assertEquals(await lastOpened(), null);
        const first = await env.createDoc({ title: "first" });
        const second = await env.createDoc({ title: "second" });
        const foreign = await env.createDoc({ title: "foreign" }, 1);
        await reader.read();
        await reader.read();

        clock.advance(1000);
        assertEquals(
            await env.status(`/api/documents/${first.id}/opened`, "PUT"),
            200,
        );
        assertEquals(await lastOpened(), { id: first.id });
        assertEquals(await lastOpened(1), null);

        clock.advance(1000);
        assertEquals(
            await env.status(`/api/documents/${second.id}/opened`, "PUT"),
            200,
        );
        assertEquals(
            await env.status(
                `/api/documents/${foreign.id}/opened`,
                "PUT",
                undefined,
                1,
            ),
            200,
        );
        assertEquals(await lastOpened(), { id: second.id });
        assertEquals(await lastOpened(1), { id: foreign.id });
        assertEquals(
            await env.status(`/api/documents/${foreign.id}/opened`, "PUT"),
            404,
        );
        assertEquals(
            await env.status("/api/documents/missing/opened", "PUT"),
            404,
        );

        const unchanged = await env.ok<DocumentDto>(
            `/api/documents/${second.id}`,
        );
        assertObjectMatch(unchanged, {
            version: second.version,
            updatedAt: second.updatedAt,
        });

        // Next SSE event must be the actual edit, not either opened operation.
        const edited = await env.patchDoc(first.id, {
            version: first.version,
            body: "event sentinel",
        });
        const event = new TextDecoder().decode((await reader.read()).value);
        assert(event.includes(`"documentId":"${first.id}"`));
        assert(event.includes(`"version":${edited.version}`));

        assertEquals((await env.deleteDoc(second)).status, 200);
        assertEquals(
            await env.status(`/api/documents/${second.id}/opened`, "PUT"),
            404,
        );
        assertEquals(await lastOpened(), { id: first.id });

        assertEquals((await env.deleteDoc(edited)).status, 200);
        assertEquals(await lastOpened(), null);
        assertEquals(await lastOpened(1), { id: foreign.id });
    } finally {
        await reader.cancel();
    }
});

test("Documents HTTP: position orders and moves documents without changing their content version", async () => {
    await using env = await openDocsHttp();
    const notebook = await env.createNb("Target");
    const otherNotebook = await env.createNb("Other");
    const foreignNotebook = await env.createNb("Foreign", null, 1);
    const a = await env.createDoc({ title: "a" });
    const b = await env.createDoc({ title: "b" });
    const c = await env.createDoc({ title: "c", notebookId: notebook.id });
    const foreign = await env.createDoc({ title: "foreign" }, 1);

    const root = "/api/documents?scope=uncategorized";
    const target = `/api/documents?scope=notebook&notebookId=${notebook.id}`;
    const position = (
        id: string,
        body: { notebookId?: unknown; beforeId?: string; afterId?: string },
        owner: 0 | 1 = 0,
    ) => {
        const folder = [notebook, otherNotebook].find(
            (n) => n.id === body.notebookId,
        );
        const source = id === a.id ? a : b;
        return env.status(
            `/api/documents/${id}/position`,
            "POST",
            {
                ...body,
                source: {
                    notebookId: source.notebookId,
                    positionRevision: source.positionRevision,
                    path: source.notebookId
                        ? getNotebookPath([notebook], source.notebookId)
                        : [],
                },
                targetPath: folder ? getNotebookPath([folder], folder.id) : [],
                anchorRevision:
                    [a, b, c].find(
                        (d) => d.id === (body.beforeId ?? body.afterId),
                    )?.positionRevision ?? 1,
            },
            owner,
        );
    };

    assertEquals(await env.listIds(root), [b.id, a.id]);

    const stream = await env.req("/api/documents/events");
    const reader = stream.body!.getReader();
    await reader.read();
    assertEquals(
        await position(a.id, { notebookId: null, beforeId: b.id }),
        200,
    );
    const event = new TextDecoder().decode((await reader.read()).value);
    assert(event.includes(`"documentId":"${a.id}"`));
    await reader.cancel();

    a.positionRevision++;
    assertEquals(await env.listIds(root), [a.id, b.id]);
    const page = await env.ok<DocumentPageDto>(`${root}&limit=1`);
    assertEquals(page.items.map((i) => i.id), [a.id]);
    assert(page.nextCursor);
    const next = await env.ok<DocumentPageDto>(
        `${root}&limit=1&cursor=${encodeURIComponent(page.nextCursor)}`,
    );
    assertEquals(next.items.map((i) => i.id), [b.id]);
    assertEquals(next.nextCursor, null);

    assertEquals(
        await position(a.id, { notebookId: notebook.id, afterId: c.id }),
        200,
    );
    assertEquals(await env.listIds(root), [b.id]);
    a.positionRevision++;
    a.notebookId = notebook.id;
    assertEquals(await env.listIds(target), [c.id, a.id]);
    assertEquals(await position(b.id, { notebookId: notebook.id }), 200);
    b.positionRevision++;
    assertEquals(await env.listIds(target), [b.id, c.id, a.id]);

    const moved = await env.ok<DocumentDto>(`/api/documents/${a.id}`);
    assertObjectMatch(moved, {
        notebookId: notebook.id,
        version: a.version,
        updatedAt: a.updatedAt,
    });

    // PATCH may ignore the obsolete field, but must never move a document.
    const patched = await env.patchDoc(a.id, {
        version: moved.version,
        notebookId: null,
        title: "still filed",
    });
    assertEquals(patched.notebookId, notebook.id);
    assertEquals(await env.listIds(target), [b.id, c.id, a.id]);

    for (
        const body of [
            {},
            { notebookId: 123 },
            { notebookId: notebook.id, beforeId: b.id, afterId: c.id },
            { notebookId: notebook.id, beforeId: a.id },
            { notebookId: otherNotebook.id, beforeId: b.id },
        ]
    ) {
        assertEquals(await position(a.id, body), 400);
    }
    for (
        const body of [
            { notebookId: "missing" },
            { notebookId: foreignNotebook.id },
            { notebookId: notebook.id, beforeId: "missing" },
            { notebookId: notebook.id, beforeId: foreign.id },
        ]
    ) {
        assertEquals(await position(a.id, body), 404);
    }
    assertEquals(await position(foreign.id, { notebookId: null }), 404);
    assertEquals(await position(a.id, { notebookId: null }, 1), 404);

    assertEquals((await env.deleteDoc(c)).status, 200);
    assertEquals(
        await position(a.id, { notebookId: notebook.id, beforeId: c.id }),
        404,
    );
    assertEquals(await position(c.id, { notebookId: null }), 404);
    assertEquals(await env.listIds(target), [b.id, a.id]);
});

test("Documents HTTP: notebook move orders siblings and validates anchors", async () => {
    await using env = await openDocsHttp();
    const a = await env.createNb("a");
    const b = await env.createNb("b");
    const c = await env.createNb("c");
    const child = await env.createNb("child", a.id);
    const foreign = await env.createNb("foreign", null, 1);

    const move = async (
        id: string,
        body: { parentId: string | null; beforeId?: string; afterId?: string },
        owner: 0 | 1 = 0,
    ) => {
        const current = await env.ok<DocumentNotebookDto[]>(
            "/api/document-notebooks",
        );
        return env.status(
            `/api/document-notebooks/${id}/move`,
            "POST",
            {
                ...body,
                targetPath: getNotebookPath(current, body.parentId),
                sourcePath: getNotebookPath(current, id),
                anchorRevision: current.find(
                    (n) => n.id === (body.beforeId ?? body.afterId),
                )?.hierarchyRevision,
            },
            owner,
        );
    };
    const siblings = async (parentId: string | null) =>
        (await env.ok<DocumentNotebookDto[]>("/api/document-notebooks"))
            .filter((i) => i.parentId === parentId)
            .map((i) => i.id);

    assertEquals(await move(c.id, { parentId: null, beforeId: a.id }), 200);
    assertEquals(await siblings(null), [c.id, a.id, b.id]);
    assertEquals(await move(c.id, { parentId: null, afterId: a.id }), 200);
    assertEquals(await siblings(null), [a.id, c.id, b.id]);
    assertEquals(await move(c.id, { parentId: a.id, beforeId: child.id }), 200);
    assertEquals(await siblings(a.id), [c.id, child.id]);
    assertEquals(await move(c.id, { parentId: null }), 200);
    assertEquals(await siblings(null), [a.id, b.id, c.id]);

    for (
        const body of [
            { parentId: null, beforeId: a.id, afterId: b.id },
            { parentId: null, beforeId: c.id },
            { parentId: null, beforeId: child.id },
        ]
    ) {
        assertEquals(await move(c.id, body), 400);
    }
    for (
        const [body, owner] of [
            [{ parentId: null, beforeId: foreign.id }, 0],
            [{ parentId: null, afterId: "missing" }, 0],
            [{ parentId: null }, 1],
        ] as const
    ) {
        assertEquals(await move(c.id, body, owner), 404);
    }
    assertEquals(await siblings(null), [a.id, b.id, c.id]);
});

test("Documents HTTP: includeBody=1|true returns body and version while default omits them", async () => {
    await using env = await openDocsHttp();
    const note = await createHomeNote(
        env,
        "# Home Note\n\nFull markdown content for home card",
    );
    const updated = await env.patchDoc(note.id, {
        version: note.version,
        body: "# Home Note\n\nUpdated full markdown content",
    });

    for (
        const query of [
            "/api/documents?scope=home",
            "/api/documents?scope=home&includeBody=0",
        ]
    ) {
        const page = await env.ok<DocumentPageDto>(query);
        assertEquals(page.items.length, 1);
        assertEquals("body" in page.items[0], false);
        assertEquals("version" in page.items[0], false);
    }

    for (
        const query of [
            "/api/documents?scope=home&includeBody=1",
            "/api/documents?scope=home&includeBody=true",
        ]
    ) {
        const withBody = await env.ok<
            { items: DocumentDto[]; nextCursor: string | null }
        >(query);
        assertEquals(withBody.items.length, 1);
        assertObjectMatch(withBody.items[0], {
            id: updated.id,
            body: updated.body,
            version: updated.version,
        });
    }
});

test("Documents HTTP: inbox ensure, quick-add task, tasks overview, snippets scope, and owner 404 isolation", async () => {
    await using env = await openDocsHttp();
    assertEquals(
        (await expectEnvelope<DocumentDto | null>(
            await env.req("/api/documents/inbox"),
            200,
        )).data,
        null,
    );

    // Quick-add without targetDocumentId creates inbox idempotently.
    const added1 = await env.ok<{ document: DocumentDto }>(
        "/api/documents/tasks/quick-add",
        "POST",
        { text: "买咖啡豆" },
    );
    assertEquals(added1.document.kind, "inbox");
    assertEquals(added1.document.body, "- [ ] 买咖啡豆");
    assertEquals(added1.document.openTaskCount, 1);
    assertEquals(added1.document.totalTaskCount, 1);

    const ensured = await env.ok<DocumentDto>(
        "/api/documents/inbox/ensure",
        "POST",
    );
    assertEquals(ensured.id, added1.document.id);

    // Inbox cannot be deleted or moved into a folder or changed in kind.
    assertEquals(
        (await env.req(
            `/api/documents/${ensured.id}?version=${ensured.version}`,
            "DELETE",
        )).status,
        400,
    );
    assertEquals(
        await env.status(`/api/documents/${ensured.id}`, "PATCH", {
            version: ensured.version,
            kind: "doc",
        }),
        400,
    );

    // User 2 cannot quick-add into User 1's inbox or view it.
    assertEquals(
        await env.status(
            "/api/documents/tasks/quick-add",
            "POST",
            { text: "越权待办", targetDocumentId: ensured.id },
            1,
        ),
        404,
    );

    // Create a snippet document and verify scope=snippets and search metadata.
    const snippet = await env.createDoc({
        title: "隧道命令",
        kind: "snippet",
        body: "说明文字\n\n```sh\n# 注释\nssh -L 8080:localhost:8080 host\n```",
    });
    assertEquals(snippet.kind, "snippet");
    assertEquals(snippet.primaryCommandLang, "sh");
    assertEquals(
        snippet.primaryCommand,
        "# 注释\nssh -L 8080:localhost:8080 host",
    );

    const snippetsPage = await env.ok<DocumentPageDto>(
        "/api/documents?scope=snippets",
    );
    assertEquals(snippetsPage.items.map((item) => item.id), [snippet.id]);

    const snippetLangs = await env.ok<DocumentSnippetLangsDto>(
        "/api/documents/snippets/langs",
    );
    assertEquals(snippetLangs, { items: [{ lang: "sh", count: 1 }] });
    assertEquals(
        (await env.ok<DocumentPageDto>("/api/documents?scope=snippets&lang=sh"))
            .items.map((item) => item.id),
        [snippet.id],
    );
    assertEquals(
        (await env.ok<DocumentPageDto>("/api/documents?scope=snippets&lang=py"))
            .items,
        [],
    );
    assertEquals(
        await env.ok<DocumentSnippetLangsDto>(
            "/api/documents/snippets/langs",
            "GET",
            undefined,
            1,
        ),
        { items: [] },
    );

    const summary = await env.ok<DocumentTasksSummaryDto>(
        "/api/documents/tasks/summary",
    );
    assertEquals(summary, {
        inboxId: ensured.id,
        inboxTitle: "待办",
        inboxOpenCount: 1,
        totalOpenCount: 1,
    });
    assertEquals(
        await env.ok<DocumentPageDto>("/api/documents?scope=recent").then(
            (page) => page.items.some((item) => item.id === ensured.id),
        ),
        false,
    );
    assertEquals(
        await env.ok<DocumentTasksSummaryDto>(
            "/api/documents/tasks/summary",
            "GET",
            undefined,
            1,
        ),
        {
            inboxId: null,
            inboxTitle: null,
            inboxOpenCount: 0,
            totalOpenCount: 0,
        },
    );

    const overview = await env.ok<{
        inbox: DocumentDto | null;
        items: DocumentDto[];
    }>("/api/documents/tasks/overview");
    assertEquals(overview.inbox?.id, ensured.id);
    assertEquals(overview.items, []);

    // Check off task then clear completed.
    const checked = await env.patchDoc(ensured.id, {
        version: ensured.version,
        body: "- [x] 买咖啡豆",
    });
    const cleared = await env.ok<DocumentDto>(
        "/api/documents/inbox/clear-completed",
        "POST",
        { version: checked.version },
    );
    assertEquals(cleared.body, "");
    assertEquals(cleared.openTaskCount, 0);
    assertEquals(cleared.totalTaskCount, 0);
});
